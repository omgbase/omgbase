import { parseArgs } from "node:util";
import { resolve as resolveThing, resolveDocs, surfaceResolveHits, surfaceResolveDocHits, type ResolveDocHit, type ResolveInput, type Workspace } from "@omgbase/core";
import type { Command } from "../commands.js";
import type { Cli } from "../context.js";
import { CliUsageError, EXIT_OK, emitMachine, renderHelp } from "../output.js";
import { loadEmbedding } from "./_embed.js";
import { remoteCall } from "./_remote.js";

type FindHit = ReturnType<typeof resolveThing>[number];

// `omg find <text>` (11 §5.2) — resolve: ranked {_id, locator, preview,
// evidence} (spec/surface §4 `blocks_resolve`, 5.0). `-1` prints the top hit's
// id alone (pipe fuel: omg cat $(omg find … -1)). `--docs` (spec/cli 5.8) is
// `docs_resolve`: one hit per document (spec/surface 6.19).

async function runFind(cli: Cli, args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      n: { type: "string", short: "n" },
      one: { type: "boolean", short: "1" },
      verbose: { type: "boolean", short: "v" },
      "no-semantic": { type: "boolean" },
      docs: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    return renderHelp(cli, {
      name: "find",
      summary: "Resolve a name/title/concept to ranked hits — full-text, fused with the embedding index when a provider is configured",
      usage: "find <text> [-n <N>] [-1] [-v] [--docs] [--no-semantic]",
      options: [
        ["-n <N>", "max hits (default 10)"],
        ["--docs", "one hit per document, its best passage (which notes are about <text>; a duplicate check before creating one)"],
        ["-1", `print only the top hit's id (\`${cli.prog} cat $(${cli.prog} find "risks" -1)\`)`],
        ["-v, --verbose", "print per-hit evidence"],
        ["--no-semantic", "full-text only; skip the embedding provider even if one is configured"],
      ],
    });
  }
  const text = positionals.join(" ").trim();
  if (!text) throw new CliUsageError("find requires <text>");

  const limit = values.one ? 1 : values.n ? Number(values.n) : 10;

  if (values.docs) return runFindDocs(cli, text, limit, values);

  let hits: FindHit[];
  if (cli.flags.server) {
    // Remote: the `blocks_resolve` tool does the hybrid ranking server-side (using the
    // server's embedder if configured). Same ranked-hit shape → render unchanged.
    hits = await remoteCall<FindHit[]>(cli, "blocks_resolve", { query: text, limit });
  } else {
    // Hybrid by default: if a provider is configured, fuse the query vector into
    // the ranking (--no-semantic forces FTS-only). resolve() blends when a vector
    // is supplied.
    const ws = cli.workspace();
    hits = surfaceResolveHits(resolveThing(ws.store, await resolveInput(cli, ws, text, limit, values["no-semantic"] === true))); // locators in the reference form
  }
  cli.capture?.(hits); // shell: the ranked hits become the addressable frame

  // -1: bare top id.
  if (values.one) {
    if (hits[0]) cli.io.out(hits[0]._id);
    return EXIT_OK;
  }
  if (cli.flags.mode !== "human") return emitMachine(cli, hits, { items: hits, ids: hits.map((h) => h._id) });

  const { style, io } = cli;
  if (hits.length === 0) {
    io.err(style.dim("  no matches"));
    return EXIT_OK;
  }
  for (const h of hits) {
    io.out(`${style.id(h._id)}  ${style.accent(h.locator)}  ${h.preview}`);
    if (values.verbose) io.err(style.dim(`    ${JSON.stringify(h.evidence)}`));
  }
  return EXIT_OK;
}

/** The local ranking input: the query vector fused when a provider is configured (not with --no-semantic). */
async function resolveInput(cli: Cli, ws: Workspace, text: string, limit: number, noSemantic: boolean): Promise<ResolveInput> {
  const repo = cli.repo(ws);
  const input: ResolveInput = { repoId: repo.repoId, query: text, limit };
  if (!noSemantic) {
    const loaded = await loadEmbedding(ws, repo.repoId);
    if (loaded) {
      try {
        const vec = await loaded.worker.embedQuery(text);
        input.vector = { model: loaded.provider.model, vec };
      } finally {
        await loaded.close();
      }
    }
  }
  return input;
}

/** `find --docs` (spec/cli 5.8): `docs_resolve` — one line per document. */
async function runFindDocs(cli: Cli, text: string, limit: number, values: { one?: boolean; verbose?: boolean; "no-semantic"?: boolean }): Promise<number> {
  let hits: ResolveDocHit[];
  if (cli.flags.server) {
    hits = await remoteCall<ResolveDocHit[]>(cli, "docs_resolve", { query: text, limit });
  } else {
    const ws = cli.workspace();
    hits = surfaceResolveDocHits(resolveDocs(ws.store, await resolveInput(cli, ws, text, limit, values["no-semantic"] === true)));
  }
  cli.capture?.(hits); // shell: the documents become the addressable frame

  if (values.one) {
    if (hits[0]) cli.io.out(hits[0]._id);
    return EXIT_OK;
  }
  if (cli.flags.mode !== "human") return emitMachine(cli, hits, { items: hits, ids: hits.map((h) => h._id) });

  const { style, io } = cli;
  if (hits.length === 0) {
    io.err(style.dim("  no matches"));
    return EXIT_OK;
  }
  for (const h of hits) {
    const more = h.more > 0 ? style.dim(`  (+${h.more} more)`) : "";
    io.out(`${style.id(h._id)}  ${style.accent(h._path)}  ${h.best.preview}${more}`);
    if (values.verbose) io.err(style.dim(`    ${h.best._id}  ${h.best.locator}  ${JSON.stringify(h.best.evidence)}`));
  }
  return EXIT_OK;
}

export const cmdFind: Command = { name: "find", summary: "Ranked hybrid search for the id of a thing", run: (cli, a) => runFind(cli, a) };
