import { parseArgs } from "node:util";
import { resolveRef, findDoc, loadDocBlocks, blockRaw, oqxRun, oqxRunAsync, collectSemanticPhrases, type EmbedQuery, type BlockNode } from "@omgbase/core";
import type { Command } from "../commands.js";
import type { Cli } from "../context.js";
import { CliUsageError, EngineErrorLike, renderHelp } from "../output.js";
import { loadEmbedding } from "./_embed.js";
import { renderOqxResult } from "./oqx.js";

// `omg run <locator|path>` (11 §5.3) — evaluate the first ```omg fence in a doc
// (or the fence at a block locator) and print its results. The fence body is an
// OQX source string (the same language `omg query` runs). Strictly read-and-print:
// fences stay INERT in the corpus (ADR-011 §8) — nothing is projected or written.
//
// `omg run <path>#<view>` (spec/cli §6 `run`, 5.7) — evaluate a view the document
// declares (a ```oqx view #<view> fence; spec/surface §1.6) as a top-level query
// and print its result exactly as `omg query` prints that source.

/** `<ref>#<view>`: the part before the last `#` and a view name after it (spec/graph §2.1's grammar), or null. */
function viewRef(ref: string): { head: string; name: string } | null {
  const at = ref.lastIndexOf("#");
  if (at <= 0) return null;
  const name = ref.slice(at + 1);
  return /^[A-Za-z_][A-Za-z0-9_-]*$/.test(name) ? { head: ref.slice(0, at), name } : null;
}

function firstOmgFence(roots: BlockNode[]): BlockNode | null {
  for (const n of roots) {
    if (n.type === "code_fence" && n.attrs.lang === "omg") return n;
    const inner = firstOmgFence(n.children);
    if (inner) return inner;
  }
  return null;
}

// Strip the ``` fences from a code-fence block's raw, returning the body.
function fenceBody(raw: string): string {
  const lines = raw.split("\n");
  if (lines[0]?.trimStart().startsWith("```")) lines.shift();
  while (lines.length && lines[lines.length - 1]!.trim() === "") lines.pop();
  if (lines[lines.length - 1]?.trimStart().startsWith("```")) lines.pop();
  return lines.join("\n");
}

async function runRun(cli: Cli, args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { help: { type: "boolean" } } });
  if (values.help) {
    return renderHelp(cli, {
      name: "run",
      summary: "Evaluate the ```omg fence (an OQX query) at a locator — or the first fence in a document, or a view a document declares — and print its results",
      usage: "run <locator|path|path#view> [--ids|--json|--jsonl]",
      options: [
        ["<locator|path>", "a fence block's locator, or a document whose first ```omg fence is run"],
        ["<path>#<view>", "a view the document declares with a ```oqx view #<view> fence: its query is run"],
      ],
      notes: ["Strictly read-and-print: an ```omg fence stays inert in the corpus, a view is produced when asked for; nothing is written."],
    });
  }
  const ref = positionals[0];
  if (!ref) throw new CliUsageError("run requires a <locator|path>");

  const ws = cli.workspace();
  const repo = cli.repo(ws);

  // `<path>#<view>`: the view's query is the source (its `md:view` node's value).
  const view = viewRef(ref);
  if (view) return runSource(cli, ws, repo.repoId, viewSource(ws.store, repo.repoId, view.head, view.name));

  // A block ref runs that fence; a doc/path ref runs the doc's first omg fence.
  const resolved = resolveRef(ws.store, repo.repoId, ref);
  if (!resolved) throw new EngineErrorLike("doc_missing", `no node ${ref}`);

  let fenceRaw: string | null = null;
  if (resolved.kind === "block") {
    const roots = loadDocBlocks(ws.store, resolved.docId);
    const find = (nodes: BlockNode[]): BlockNode | null => {
      for (const n of nodes) {
        if (n.blockId === resolved.blockId) return n;
        const inner = find(n.children);
        if (inner) return inner;
      }
      return null;
    };
    const node = find(roots);
    if (!node || node.type !== "code_fence") throw new EngineErrorLike("opaque_block", `block ${ref} is not an omg fence`);
    fenceRaw = blockRaw(ws.store, node.blockId);
  } else {
    const info = findDoc(ws.store, { docId: resolved.docId })!;
    void info;
    const fence = firstOmgFence(loadDocBlocks(ws.store, resolved.docId));
    if (!fence) throw new EngineErrorLike("target_missing", `no \`\`\`omg fence in ${ref}`);
    fenceRaw = blockRaw(ws.store, fence.blockId);
  }

  const source = fenceBody(fenceRaw).trim();
  if (!source) throw new EngineErrorLike("target_missing", `the omg fence in ${ref} is empty`);
  return runSource(cli, ws, repo.repoId, source);
}

/**
 * The query of the view `name` that the document `head` names declares. `head`
 * is a document ref (a path in either form, a doc id; a block or node ref
 * names its document). No such document → `doc_missing`; no such view →
 * `target_missing`; the name declared more than once → `ambiguous_target` (a
 * query reads those as one list; `run` runs one query); an empty view →
 * `target_missing`.
 */
function viewSource(store: Parameters<typeof resolveRef>[0], repoId: string, head: string, name: string): string {
  const resolved = resolveRef(store, repoId, head);
  if (!resolved) throw new EngineErrorLike("doc_missing", `no node ${head}`);
  const declared = oqxRun(store, repoId, `nodes { select _value where _kind == "md:view" and _name == ${JSON.stringify(name)} and _doc_id == ${JSON.stringify(resolved.docId)} }`, { limit: 2 }).hits;
  if (declared.length === 0) throw new EngineErrorLike("target_missing", `no view #${name} in ${head}`);
  if (declared.length > 1) throw new EngineErrorLike("ambiguous_target", `more than one view #${name} in ${head}`);
  const source = String(declared[0]!._value ?? "");
  if (!source.trim()) throw new EngineErrorLike("target_missing", `the view #${name} in ${head} is empty`);
  return source;
}

async function runSource(cli: Cli, ws: ReturnType<Cli["workspace"]>, repoId: string, source: string): Promise<number> {
  // Same execution path as `omg query`: load the embedder only when the source uses
  // semantic(...); everything else runs on the sync core.
  const phrases = collectSemanticPhrases(source);
  let result;
  if (phrases.length > 0) {
    const loaded = await loadEmbedding(ws, repoId);
    if (!loaded) {
      throw new EngineErrorLike("provider_unavailable", "semantic(...) needs an embedding provider", {
        hint: "omg config set embedding.provider <command|url>",
      });
    }
    try {
      const embed: EmbedQuery = async (t) => ({ model: loaded.provider.model, vec: await loaded.worker.embedQuery(t) });
      result = await oqxRunAsync(ws.store, repoId, source, {}, embed);
    } finally {
      await loaded.close();
    }
  } else {
    result = oqxRun(ws.store, repoId, source);
  }

  // Same renderer as `omg query`, in every mode: `<_id>  <_path>` lines, or a
  // column table when the source projects (a selected `_text` shows as its first line).
  return renderOqxResult(cli, result);
}

export const cmdRun: Command = { name: "run", summary: "Evaluate an ```omg fence or a document's named view (OQX, read-only)", run: (c, a) => runRun(c, a) };
