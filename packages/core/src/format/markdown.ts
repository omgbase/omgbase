// Markdown format adapter — wraps existing parse/render/extract modules.

import { AdapterCapability, type FormatAdapter, type AdapterEdge, type ProjectedNode, type ReconcileHints, type NodeEditors } from "./adapter.js";
import type { BlockTree, RawBlock } from "../core/parse/types.js";
import { parseTree, assertFullCoverage } from "../core/parse/tree.js";
import { render } from "../core/parse/render.js";
import { extractFromBlock, extractFromDataFence, extractFromFrontmatter, ownText, rawWithout, scanText, INLINE_FIELD_BRACKETED, INLINE_FIELD_LINE, type ExtractedEdge } from "../graph/extract.js";
import { DATA_KIND, dataFence, fenceNodeAttrs, fenceNodeKind, fenceSource, namedFence } from "../graph/views.js";
import { dataFenceValue } from "../core/data-fences.js";

export const MARKDOWN_FORMAT = "markdown";

/**
 * The Markdown block kinds whose `children` the parser produces (spec/format;
 * `core/parse/parse.ts` CONTAINER_TYPES on the mdast side: list → list_item /
 * task, blockquote, table → table_row). Every other kind is a leaf: its raw IS
 * its whole content, so nothing may be placed inside it (spec/mutate §1.1).
 */
export const MARKDOWN_CONTAINER_KINDS: ReadonlySet<string> = new Set(["list", "list_item", "task", "blockquote", "table"]);

/** The block kinds the `_tags` scan never reads, wherever they sit (spec/properties §3.3). */
const TAGLESS_KINDS: ReadonlySet<string> = new Set(["heading", "code_fence"]);

function toAdapterEdge(e: ExtractedEdge): AdapterEdge {
  return {
    srcBlock: e.srcBlock,
    srcField: e.srcField,
    predicate: e.predicate,
    dstKind: e.dstKind,
    target: e.target,
    anchor: e.anchor,
    provenance: e.provenance,
  };
}

export const markdownAdapter: FormatAdapter = {
  format: MARKDOWN_FORMAT,
  extensions: [".md", ".markdown"],
  capabilities: new Set([
    AdapterCapability.Parse,
    AdapterCapability.Render,
    AdapterCapability.ExtractEdges,
    AdapterCapability.ComputeProperties,
    AdapterCapability.StructuralMutation,
    AdapterCapability.ProjectNodes,
  ]),

  parse(source: string): BlockTree {
    return parseTree(source);
  },

  render(tree: BlockTree): string {
    return render(tree);
  },

  extractEdges(blocks: RawBlock[], metadata?: Record<string, unknown>): AdapterEdge[] {
    const edges: AdapterEdge[] = [];
    // Walk every block (recursing into list/blockquote/table nesting) and scan
    // its OWN text for links (spec/graph §1: the raw with the children blanked,
    // so a link in an item is the item's edge only). srcBlock is the block's
    // OWN assigned id — the caller passes id-assigned blocks (blockId zipped
    // on), mirroring projectNodes; a block-grain edge without it is useless, so
    // fall back to "" only for the pre-identity callers. extractFromBlock
    // returns [] for link-free blocks, so no per-block gate is needed.
    //
    // A data fence (spec/graph §3.1, 3.5) is the one `code_fence` that asserts
    // edges: the values it contributes as properties are relations by the
    // frontmatter value rule, on the fence's own block.
    const walk = (list: RawBlock[], quoteDepth: number): void => {
      for (const block of list) {
        const found = block.type === "code_fence"
          ? extractFromDataFence(block.blockId ?? "", block.attrs, block.raw, quoteDepth)
          : extractFromBlock(block.blockId ?? "", block.type, ownText(block));
        for (const e of found) edges.push(toAdapterEdge(e));
        if (block.children.length > 0) walk(block.children, block.type === "blockquote" ? quoteDepth + 1 : quoteDepth);
      }
    };
    walk(blocks, 0);
    if (metadata) {
      for (const e of extractFromFrontmatter(metadata)) edges.push(toAdapterEdge(e));
    }
    return edges;
  },

  // No `extractMetadata`: Markdown frontmatter is the `frontmatter` block of the
  // parsed tree and nothing else (spec/properties §3.1), so ingest parses that
  // block's YAML itself. The regex-over-the-source form this adapter used to
  // carry disagreed with the block model — `---\nfoo: 1\n---bar\n` has no
  // frontmatter block yet matched, and a fence containing a line that starts
  // with `---` was cut short (spec/properties §8 "Fixed").

  projectNodes(blocks: RawBlock[]): ProjectedNode[] {
    const nodes: ProjectedNode[] = [];
    // Span of a regex match within the block's raw, as string indices (ingest
    // converts to bytes at the store boundary — spec/graph §2.3). It locates the
    // feature inside its block and disambiguates same-kind nodes (13/nodes).
    const span = (m: RegExpMatchArray): { spanStart: number; spanEnd: number } => ({
      spanStart: m.index ?? 0,
      spanEnd: (m.index ?? 0) + m[0].length,
    });
    const walk = (list: RawBlock[], parentId: string, quoteDepth: number): void => {
      for (const b of list) {
        // Anchor to the block's OWN assigned id (zipped on by ingest); fall back
        // to the parent's id, then "root", for pre-identity/parse-time callers.
        const id = b.blockId || parentId || "root";
        // The block's own text (spec/graph §1): children blanked, so a feature
        // belongs to the innermost block only; then code masked — a code_fence
        // block projects no link/anchor/field nodes, and inline code spans are
        // blanked (extraction_version x2). Same rule as graph/extract.ts so the
        // md:link / md:wikilink nodes and the `references` edges agree. Both
        // masks are length-preserving, so spans still index the ORIGINAL raw.
        const scan = scanText(b);
        // Links: [text](target)
        for (const m of scan.matchAll(/\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
          nodes.push({ kind: "md:link", name: m[1], value: m[2], blockId: id, ...span(m) });
        }
        // Wikilinks: [[target]]
        for (const m of scan.matchAll(/\[\[([^\]]+)\]\]/g)) {
          nodes.push({ kind: "md:wikilink", value: m[1], blockId: id, ...span(m) });
        }
        // Tasks: checkbox items (the whole block; span covers its raw)
        if (b.type === "task") {
          const checked = b.attrs.checked === true;
          nodes.push({ kind: "md:task", value: b.text, blockId: id, attrs: { checked }, spanStart: 0, spanEnd: b.raw.length });
        }
        // Anchors: ^ref
        const anchorRe = /\^([a-zA-Z0-9_-]+)/g;
        for (const m of scan.matchAll(anchorRe)) {
          nodes.push({ kind: "md:anchor", name: m[1], blockId: id, ...span(m) });
        }
        // Inline fields (dataview forms; the patterns are spec/properties §3.2's,
        // shared with the properties scanner). Two shapes, so a multi-word value
        // is captured whole instead of truncated at the first space:
        //   line form  `key:: value`  — key at line start (after blanks and, since
        //              1.1, an optional list marker + task checkbox), value to
        //              end of line; span from the key to the trimmed value's end
        //   bracketed  `[key:: value]` / `(key:: value)` — value ends at closer
        // Bracketed matches first; a `[key:: …]`/`(key:: …)` sitting on its own
        // line is not double-counted (a bracket is not `[a-z]`).
        for (const m of scan.matchAll(INLINE_FIELD_BRACKETED)) {
          nodes.push({ kind: "md:inline_field", name: m[1], value: m[2], blockId: id, ...span(m) });
        }
        for (const m of scan.matchAll(INLINE_FIELD_LINE)) {
          const start = (m.index ?? 0) + m[1]!.length;
          const end = (m.index ?? 0) + m[0].replace(/[ \t]+$/, "").length;
          nodes.push({ kind: "md:inline_field", name: m[2], value: m[3], blockId: id, spanStart: start, spanEnd: end });
        }
        // Named fences (spec/graph §2.1): a fence whose info string is
        // `<language> #<name>` or `<language> <role> #<name>` declares a named
        // fence. A view (the one pair that evaluates, `oqx view`) projects an
        // `md:view` node, every other named fence an `md:named_fence` node,
        // and both carry the same things: `name`, `attrs` its language and
        // role, `value` the fence's contents — exactly the block's `_source`
        // (every line ending as written, the last content line's included).
        // The span is the whole block.
        //
        // Data fences (spec/graph §2.1, 3.4): `yaml data` / `json data`, named
        // or not. A named one is a named fence like any other (`md:named_fence`
        // with `role: "data"`); an unnamed one has no name and projects an
        // `md:data` node. Either carries `attrs.error` when its contents
        // contribute no properties (spec/properties §3.5): they do not parse,
        // or — unnamed — they are not a mapping. Every other fence projects
        // nothing.
        if (b.type === "code_fence") {
          const fence = namedFence(b.attrs);
          const data = dataFence(b.attrs);
          if (fence !== null || data !== null) {
            const value = fenceSource(b.raw, quoteDepth);
            const attrs: Record<string, unknown> = fence !== null ? fenceNodeAttrs(fence) : { lang: data!.lang, role: "data" };
            const error = data !== null ? dataFenceValue(data, value).error : undefined;
            if (error !== undefined) attrs.error = error;
            nodes.push({
              kind: fence !== null ? fenceNodeKind(fence) : DATA_KIND, ...(fence !== null ? { name: fence.name } : {}), value, blockId: id,
              spanStart: 0, spanEnd: b.raw.length, attrs,
            });
          }
        }
        if (b.children.length > 0) walk(b.children, id, b.type === "blockquote" ? quoteDepth + 1 : quoteDepth);
      }
    };
    walk(blocks, "", 0);
    return nodes;
  },

  // Editable node properties (node-editability). Each editor rewrites ONLY the
  // node's own span within the block's raw bytes, then returns a block `update`
  // (markdown or attrs). The span pins the exact occurrence, so editing the
  // first of several same-kind nodes in one block is unambiguous.
  nodeEditors: {
    "md:link": {
      // Retype the link text: [OLD](target) → [NEW](target), this occurrence only.
      name: ({ blockRaw, span, node }, newValue) => {
        if (!span) throw new Error("md:link.name requires a recorded span");
        const seg = blockRaw.slice(span.start, span.end);
        const rebuilt = seg.replace(/^\[[^\]]*\]/, `[${newValue}]`);
        if (rebuilt === seg) throw new Error(`could not locate link text in ${JSON.stringify(seg)}`);
        void node;
        return { markdown: blockRaw.slice(0, span.start) + rebuilt + blockRaw.slice(span.end) };
      },
      // Retarget the link: [text](OLD) → [text](NEW), this occurrence only.
      value: ({ blockRaw, span }, newValue) => {
        if (!span) throw new Error("md:link.value requires a recorded span");
        const seg = blockRaw.slice(span.start, span.end);
        const rebuilt = seg.replace(/\]\(([^)\s]+)(\s+"[^"]*")?\)$/, (_m, _url, title) => `](${newValue}${title ?? ""})`);
        if (rebuilt === seg) throw new Error(`could not locate link target in ${JSON.stringify(seg)}`);
        return { markdown: blockRaw.slice(0, span.start) + rebuilt + blockRaw.slice(span.end) };
      },
    },
    "md:task": {
      // A task's checkbox is a typed block attribute, not a byte edit.
      checked: (_ctx, newValue) => ({ attrs: { checked: newValue === "true" || newValue === "1" } }),
    },
  } as NodeEditors,

  // Computed properties, keyed as the engine names that read them (spec/
  // properties 2.0: `_`-prefixed in storage too, so the stored key IS the
  // surfaced name). Engine-derived; they never claim the authored
  // `title`/`tags` keys, which stay bare and the author's.
  //   _title — text of the first level-1 heading
  //   _tags  — distinct #hashtags found in body text (order-preserving)
  computeProperties(blocks: RawBlock[]): Record<string, unknown> {
    const out: Record<string, unknown> = {};

    const findH1 = (list: RawBlock[]): string | undefined => {
      for (const b of list) {
        if (b.type === "heading" && b.attrs.level === 1 && b.text.trim()) return b.text.trim();
        const nested = findH1(b.children);
        if (nested) return nested;
      }
      return undefined;
    };
    const title = findH1(blocks);
    if (title) out._title = title;

    const tags: string[] = [];
    const seen = new Set<string>();
    const scan = (list: RawBlock[]): void => {
      for (const b of list) {
        // #tag — a hash followed by a word char, not inside a heading or a
        // code fence. Matches Obsidian-style inline tags in prose. A
        // container's raw includes its children's, so the headings and code
        // fences nested inside it — at any depth — are blanked out of what is
        // scanned (spec/properties §3.3, 2.2): a fence in a list item is
        // skipped as a top-level one is, info string (`#name`) and contents.
        if (!TAGLESS_KINDS.has(b.type)) {
          for (const m of rawWithout(b, TAGLESS_KINDS).matchAll(/(?:^|\s)#([a-zA-Z][\w/-]*)/g)) {
            const t = m[1]!;
            if (!seen.has(t)) { seen.add(t); tags.push(t); }
          }
        }
        scan(b.children);
      }
    };
    scan(blocks);
    if (tags.length > 0) out._tags = tags;

    return out;
  },

  reconcileHints(): ReconcileHints {
    return {
      anchorEvidenceKeys: ["lang", "info"],
      smallBlockTokens: 8,
    };
  },
};

export { assertFullCoverage };
