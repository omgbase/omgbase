// Edge extraction, extraction_version x2 (05 §2). A pure function of
// (block content, frontmatter). Produces edge descriptors; the store layer
// resolves targets to node ids and maintains intervals. No identity is
// inherited here — extraction is recomputed fresh at every revision.
//
// x2: code is not prose. `code_fence` blocks yield no edges, and inline code
// spans (`` `…` ``, any backtick-run length) are masked before scanning, so a
// backticked `[[wikilink]]` example, a placeholder `[t](/path)` in a fence, or
// a regex fragment with square brackets no longer mints a `references` edge
// (and links_stale no longer reports them as dangling). There is no persisted
// extraction version — an existing repo re-extracts a document the next time
// that document is ingested (checkpoint/observe/apply), not via rebuild-index.
//
// spec/properties 1.1 + spec/graph 1.1: every scanner runs over the block's
// OWN text — `maskCode(ownText(block))`, the raw with each direct child's span
// blanked — so a feature inside a list item belongs to the item (the innermost
// block that contains it), never also to the list; and the inline-field line
// form admits a list marker and a task checkbox (`- key:: v`, `- [ ] due:: x`).

import { dataFenceValue } from "../core/data-fences.js";
import { dataFence, fenceSource } from "../core/fences.js";
import { flattenFrontmatter } from "../core/store/properties.js";

export const EXTRACTION_VERSION = "x2";

export type DstKind = "document" | "block" | "external";
export type Provenance = "link" | "frontmatter" | "inline_field";

export interface ExtractedEdge {
  srcBlock: string | null; // null ⇒ frontmatter-origin
  srcField: string | null; // frontmatter key or inline-field key
  predicate: string; // 'references' | 'embeds' | freeform snake_case
  dstKind: DstKind;
  /** raw target string: a repo path, wikilink name, or URL (store resolves) */
  target: string;
  anchor: string | null; // #Heading or ^ref fragment
  provenance: Provenance;
}

// --- link/inline scanners (operate on a block's raw markdown) ----------------

const MD_LINK = /(!?)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g; // [t](dest) / ![alt](dest)
const WIKILINK = /(!?)\[\[([^\]]+)\]\]/g; // [[note]] / [[note#H]] / [[note^ref]]
const BARE_URL = /(?<![("[])\bhttps?:\/\/[^\s)>\]]+/g;
const AUTOLINK = /<(https?:\/\/[^>]+)>/g;
const INLINE_FIELD = /(?:^|\s)([a-z][a-z0-9_]*)::\s*(\[\[[^\]]+\]\]|\/[^\s]+|https?:\/\/[^\s]+)/gi;

// --- inline-field forms (spec/properties §3.2; shared with md:inline_field) ---

/** Bracketed form: `[key:: value]` / `(key:: value)` anywhere in prose; the value
 *  runs to the first closer (either bracket), trimmed of spaces and tabs. */
export const INLINE_FIELD_BRACKETED = /[[(]([a-z][a-z0-9_]*)::[ \t]*([^\]\n)]*?)[ \t]*[\])]/gi;

/** Line form (1.1): a key at the start of a line — after blanks and optionally
 *  a list marker (`-`/`*`/`+`/`1.`/`1)`) and a task checkbox — with the value
 *  to the end of the line, trimmed. Group 1 is the prefix (so a span can start
 *  at the key), 2 the key as written, 3 the trimmed value. A bracketed field on
 *  its own line is not also a line-form match: `[`/`(` is not `[a-z]`. */
export const INLINE_FIELD_LINE =
  /^([ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?)([a-z][a-z0-9_]*)::[ \t]*([^\n]*?)[ \t]*$/gim;

// --- own text (spec/properties §3.2 `own(raw)`) --------------------------------

interface SpannedBlock {
  raw: string;
  span: { start: number; end: number };
  children: SpannedBlock[];
}

/**
 * A block's own text: its `raw` with the span of every DIRECT child blanked to
 * spaces (newlines kept, like `maskCode`, so line structure survives). A child
 * sits at `child.span.start - block.span.start` in the parent's raw (spans are
 * source offsets; spec/format §1 inv. 3 puts a child inside its parent). That
 * offset is trusted only when the parent's raw actually reads `child.raw`
 * there; otherwise — callers that hand in blocks without real spans (a tree
 * rebuilt from store rows carries `{0,0}`), which the invariant makes impossible
 * for a parsed tree — the child is located as the first occurrence of its raw
 * at or after the previous child's end, and skipped when not found. Length-
 * preserving: offsets into the result are offsets into `raw`.
 */
export function ownText(block: SpannedBlock): string {
  if (block.children.length === 0) return block.raw;
  const raw = block.raw;
  let out = raw;
  let cursor = 0;
  for (const child of block.children) {
    const len = child.raw.length;
    if (len === 0) continue;
    let at = child.span.start - block.span.start;
    if (!(at >= cursor && at + len <= raw.length && raw.startsWith(child.raw, at))) {
      at = raw.indexOf(child.raw, cursor);
      if (at < 0) continue;
    }
    out = out.slice(0, at) + blank(child.raw) + out.slice(at + len);
    cursor = at + len;
  }
  return out;
}

/**
 * A block's `raw` with the span of every DESCENDANT block — at any depth —
 * whose type `excluded` names blanked to spaces (newlines kept), found as
 * `ownText` finds a child: a block inside an excluded block goes with it, a
 * block inside any other child is looked for in that child. Length-preserving.
 * The `_tags` scan (spec/properties §3.3) reads a container this way, so a
 * `code_fence` or a `heading` nested in a list item or a blockquote is skipped
 * as a top-level one is. Nothing stored changes: this is a view of `raw`.
 */
export function rawWithout(block: SpannedBlock & { type: string }, excluded: ReadonlySet<string>): string {
  if (block.children.length === 0) return block.raw;
  const raw = block.raw;
  let out = raw;
  let cursor = 0;
  for (const child of block.children as (SpannedBlock & { type: string })[]) {
    const len = child.raw.length;
    if (len === 0) continue;
    let at = child.span.start - block.span.start;
    if (!(at >= cursor && at + len <= raw.length && raw.startsWith(child.raw, at))) {
      at = raw.indexOf(child.raw, cursor);
      if (at < 0) continue;
    }
    const seen = excluded.has(child.type) ? blank(child.raw) : rawWithout(child, excluded);
    if (seen !== child.raw) out = out.slice(0, at) + seen + out.slice(at + len);
    cursor = at + len;
  }
  return out;
}

/** What the scanners see for a block: nothing for a `code_fence`, else
 *  `maskCode(ownText(block))` — own text first (a child's fence is blanked
 *  either way), code second. Same length as `raw`. */
export function scanText(block: SpannedBlock & { type: string }): string {
  return block.type === "code_fence" ? "" : maskCode(ownText(block));
}

function splitAnchor(target: string): { path: string; anchor: string | null; anchorKind: "heading" | "ref" | null } {
  const hashIdx = target.indexOf("#");
  const caretIdx = target.indexOf("^");
  if (caretIdx >= 0 && (hashIdx < 0 || caretIdx < hashIdx)) {
    return { path: target.slice(0, caretIdx), anchor: target.slice(caretIdx + 1), anchorKind: "ref" };
  }
  if (hashIdx >= 0) {
    return { path: target.slice(0, hashIdx), anchor: target.slice(hashIdx + 1), anchorKind: "heading" };
  }
  return { path: target, anchor: null, anchorKind: null };
}

/**
 * Resolve a `./foo` / `../bar` destination against the source document's
 * directory (`docDir` = path with the filename stripped, e.g. "a/b/" or "").
 * Any other destination is returned as-is (root-relative). The ONE resolution
 * rule shared by edge extraction (sync/reconciling-ingest.ts) and docs_move's
 * inbound-link scan (graph/inbound-links.ts) so they agree on what a link
 * points at.
 */
export function resolveRelativePath(target: string, docDir: string): string {
  if (!target.startsWith("./") && !target.startsWith("../")) return target;
  const parts = (docDir + target).split("/");
  const resolved: string[] = [];
  for (const p of parts) {
    if (p === "." || p === "") continue;
    if (p === "..") { resolved.pop(); continue; }
    resolved.push(p);
  }
  return resolved.join("/");
}

function isExternal(dest: string): boolean {
  return /^https?:\/\//.test(dest) || /^[a-z][a-z0-9+.-]*:/i.test(dest) === true && !dest.startsWith("/");
}

function classifyTarget(dest: string): { dstKind: DstKind; target: string; anchor: string | null } {
  if (/^https?:\/\//.test(dest)) return { dstKind: "external", target: normalizeUri(dest), anchor: null };
  const { path, anchor, anchorKind } = splitAnchor(dest);
  // A pure fragment link (#H or ^ref) with empty path targets the same doc; we
  // still emit a document edge with the anchor (store resolves to self).
  const dstKind: DstKind = anchorKind === "ref" ? "block" : "document";
  return { dstKind, target: path, anchor };
}

export function normalizeUri(uri: string): string {
  try {
    const u = new URL(uri);
    u.hash = "";
    u.protocol = u.protocol.toLowerCase();
    u.hostname = u.hostname.toLowerCase();
    if ((u.protocol === "http:" && u.port === "80") || (u.protocol === "https:" && u.port === "443")) u.port = "";
    return u.toString().replace(/\/$/, "");
  } catch {
    return uri;
  }
}

// --- code masking -------------------------------------------------------------

const FENCE_OPEN = /^[ \t]*(`{3,}|~{3,})/;
const FENCE_CLOSE = /^[ \t]*(`{3,}|~{3,})[ \t]*$/;

// Blank out every non-newline character of `s` so offsets are preserved (node
// projection records spans into the ORIGINAL raw; a length-preserving mask keeps
// those spans valid).
function blank(s: string): string {
  return s.replace(/[^\n]/g, " ");
}

/**
 * Mask code in a block's raw markdown — fenced code (``` / ~~~, incl. the fence
 * lines, closed by a same-char fence at least as long, or running to the end)
 * and inline code spans (a backtick run of length n closed by the next run of
 * EXACTLY n; an unmatched run stays literal, per CommonMark). Length-preserving:
 * masked characters become spaces, newlines are kept. Container blocks (list,
 * list_item, blockquote) carry their children's raw, so a fence nested in a
 * list item is masked here too. Shared by edge extraction and md:* node
 * projection so nodes and edges agree on what counts as a link.
 */
export function maskCode(raw: string): string {
  if (!raw.includes("`") && !raw.includes("~~~")) return raw;

  // 1. Fenced code blocks, line by line.
  const lines = raw.split("\n");
  let open: { ch: string; len: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (open) {
      const m = FENCE_CLOSE.exec(line);
      lines[i] = blank(line);
      if (m && m[1]![0] === open.ch && m[1]!.length >= open.len) open = null;
      continue;
    }
    const m = FENCE_OPEN.exec(line);
    if (m) {
      const fence = m[1]!;
      // A backtick fence's info string may not contain a backtick.
      if (fence[0] === "`" && line.slice(m[0].length).includes("`")) continue;
      open = { ch: fence[0]!, len: fence.length };
      lines[i] = blank(line);
    }
  }
  let out = lines.join("\n");

  // 2. Inline code spans over what remains.
  let i = 0;
  while (i < out.length) {
    if (out[i] !== "`") { i++; continue; }
    let j = i;
    while (j < out.length && out[j] === "`") j++;
    const n = j - i;
    // Find the next backtick run of exactly n.
    let k = j;
    let close = -1;
    while (k < out.length) {
      if (out[k] !== "`") { k++; continue; }
      let e = k;
      while (e < out.length && out[e] === "`") e++;
      if (e - k === n) { close = k; break; }
      k = e;
    }
    if (close < 0) { i = j; continue; }
    out = out.slice(0, i) + blank(out.slice(i, close + n)) + out.slice(close + n);
    i = close + n;
  }
  return out;
}

/** Extract edges from a single block's raw markdown. Code is skipped: a
 *  `code_fence` block yields nothing, and inline code spans are masked. Pass the
 *  block's own text (`ownText`) for a container so its children's features are
 *  not counted again here — the adapter does; a caller with only a stored raw
 *  (no children) passes it as is. */
export function extractFromBlock(blockId: string, blockType: string, rawInput: string): ExtractedEdge[] {
  const edges: ExtractedEdge[] = [];
  if (blockType === "code_fence") return edges;
  const raw = maskCode(rawInput);
  const seen = new Set<string>();
  const push = (e: ExtractedEdge): void => {
    const k = `${e.predicate}|${e.target}|${e.anchor ?? ""}|${e.srcField ?? ""}`;
    if (seen.has(k)) return;
    seen.add(k);
    edges.push(e);
  };

  // Inline fields first (so their targets aren't double-counted as plain links).
  const inlineTargets = new Set<string>();
  for (const m of raw.matchAll(INLINE_FIELD)) {
    const key = m[1]!.toLowerCase();
    const rawTarget = m[2]!;
    inlineTargets.add(rawTarget);
    const wl = /^\[\[([^\]]+)\]\]$/.exec(rawTarget);
    const dest = wl ? wl[1]! : rawTarget;
    const c = classifyTarget(dest);
    push({ srcBlock: blockId, srcField: key, predicate: key, dstKind: c.dstKind, target: c.target, anchor: c.anchor, provenance: "inline_field" });
  }

  // Markdown links and images.
  for (const m of raw.matchAll(MD_LINK)) {
    const isImg = m[1] === "!";
    const dest = m[2]!;
    if (inlineTargets.has(dest)) continue;
    const c = classifyTarget(dest);
    push({ srcBlock: blockId, srcField: null, predicate: isImg ? "embeds" : "references", dstKind: c.dstKind, target: c.target, anchor: c.anchor, provenance: "link" });
  }

  // Wikilinks.
  for (const m of raw.matchAll(WIKILINK)) {
    const isImg = m[1] === "!";
    const inner = m[2]!;
    if (inlineTargets.has(`[[${inner}]]`)) continue;
    const c = classifyTarget(inner);
    push({ srcBlock: blockId, srcField: null, predicate: isImg ? "embeds" : "references", dstKind: c.dstKind, target: c.target, anchor: c.anchor, provenance: "link" });
  }

  // Autolinks + bare URLs → external.
  for (const m of raw.matchAll(AUTOLINK)) push({ srcBlock: blockId, srcField: null, predicate: "references", dstKind: "external", target: normalizeUri(m[1]!), anchor: null, provenance: "link" });
  for (const m of raw.matchAll(BARE_URL)) push({ srcBlock: blockId, srcField: null, predicate: "references", dstKind: "external", target: normalizeUri(m[0]), anchor: null, provenance: "link" });

  void isExternal;
  return edges;
}

// --- frontmatter relation fields --------------------------------------------

/** The destination a property value names, when it is a relation (spec/graph
 *  §3.1): a string that is exactly `[[…]]` names its inner text, a string that
 *  starts with `/` names itself; anything else is no relation. The ONE value
 *  rule of frontmatter relations and data-fence relations. */
export function relationDest(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const wl = /^\[\[([^\]]+)\]\]$/.exec(value);
  if (wl) return wl[1]!;
  return value.startsWith("/") ? value : null;
}

// Repo-path or wikilink values under a frontmatter key → doc-grain edges.
export function extractFromFrontmatter(fm: Record<string, unknown>): ExtractedEdge[] {
  const edges: ExtractedEdge[] = [];
  const consider = (key: string, value: unknown): void => {
    const dest = relationDest(value);
    if (dest === null) return;
    const c = classifyTarget(dest);
    edges.push({ srcBlock: null, srcField: key, predicate: key, dstKind: c.dstKind, target: c.target, anchor: c.anchor, provenance: "frontmatter" });
  };
  for (const [key, value] of Object.entries(fm)) {
    if (Array.isArray(value)) for (const v of value) consider(key, v);
    else consider(key, value);
  }
  return edges;
}

// --- data-fence relations (spec/graph §3.1, 3.5) ------------------------------

/** One relation a data fence asserts: the property key that holds it, the
 *  string value as the parser produced it, and the destination it names. */
export interface DataFenceRelation {
  key: string;
  value: string;
  dest: string;
}

/**
 * The relations of a data fence (spec/graph §3.1): its property rows
 * (spec/properties §3.5 — the fence's mapping flattened, so a named fence's
 * keys carry the `<name>.` prefix, a nested mapping's are dotted and a list's
 * elements share the list's key), in row order, each `string` row whose value
 * names a destination by the frontmatter value rule. A block that is not a
 * data fence, a fence that does not parse and an unnamed fence that is not a
 * mapping have no rows, hence no relations. `quoteDepth` is the number of
 * `blockquote` ancestors of the block (the fence's contents drop their
 * markers).
 */
export function dataFenceRelations(attrs: Record<string, unknown>, raw: string, quoteDepth: number): DataFenceRelation[] {
  const fence = dataFence(attrs);
  if (fence === null) return [];
  const data = dataFenceValue(fence, fenceSource(raw, quoteDepth));
  if (data.mapping === undefined) return [];
  const out: DataFenceRelation[] = [];
  for (const r of flattenFrontmatter(data.mapping)) {
    if (r.type !== "string" || r.valText === null) continue;
    const dest = relationDest(r.valText);
    if (dest !== null) out.push({ key: r.key, value: r.valText, dest });
  }
  return out;
}

/** The edges a data fence block asserts (spec/graph §3.1): one per relation,
 *  `src_block` the fence's block, `src_field = predicate` = the property key
 *  (case preserved), `provenance = inline_field` — a relation authored in the
 *  body, as an inline field's is. */
export function extractFromDataFence(blockId: string, attrs: Record<string, unknown>, raw: string, quoteDepth: number): ExtractedEdge[] {
  return dataFenceRelations(attrs, raw, quoteDepth).map((r) => {
    const c = classifyTarget(r.dest);
    return { srcBlock: blockId, srcField: r.key, predicate: r.key, dstKind: c.dstKind, target: c.target, anchor: c.anchor, provenance: "inline_field" as const };
  });
}
