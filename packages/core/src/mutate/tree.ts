import { sha256 } from "../core/hash.js";
import { containerFree, leadOf, type Lead } from "./nested.js";

// Mutable document tree for the kernel. Blocks carry id + raw bytes + trivia so
// the tree can be re-rendered by splice (03 §2.2) after ops. This is the
// working representation an apply() builds, mutates, and renders.

export interface MutBlock {
  id: string;
  type: string;
  raw: string;
  trivia: string; // trailing inter-block trivia (top-level tiling)
  attrs: Record<string, unknown>;
  children: MutBlock[];
  /** true if raw was supplied by an op (serialize as-is; 03 §2.2) */
  dirty?: boolean;
  /**
   * What the lines after the first of `raw` carry of the containers the raw
   * was cut from (spec/mutate §3.1): a loaded block's are its ancestors', a
   * block parsed from op content its ancestors' within that content. Absent or
   * empty: the raw is container-free.
   */
  leads?: Lead[];
  /** a list item whose children changed under it (a block placed in, taken out, replaced): its raw no longer describes them, so it renders from them (§3). */
  rebuild?: boolean;
}

/** Set every block's `leads` from its position: `base` for the blocks given, each container's own lead added for its children. */
export function assignLeads(blocks: MutBlock[], base: Lead[] = []): void {
  for (const b of blocks) {
    b.leads = base;
    if (b.children.length === 0) continue;
    const lead = leadOf(b.type, b.raw);
    assignLeads(b.children, lead === null ? base : [...base, lead]);
  }
}

/**
 * §3.1 for the top-level blocks of a document or of op content: no leads for
 * the blocks themselves; their descendants' begin with the block's own
 * indentation — the spaces before it on its source line, which the format
 * leaves in the trivia before it (`before`, for the first block).
 */
export function assignTopLeads(blocks: MutBlock[], before: string): void {
  let prev = before;
  for (const b of blocks) {
    const tail = prev.slice(prev.lastIndexOf("\n") + 1);
    const base: Lead[] = /^ +$/.test(tail) ? [tail.length] : [];
    b.leads = [];
    const lead = leadOf(b.type, b.raw);
    assignLeads(b.children, lead === null ? base : [...base, lead]);
    prev = b.trivia;
  }
}

/** The block's raw without its containers' prefixes (§3.1). */
function free(b: MutBlock): string {
  return containerFree(b.raw, b.leads);
}

export interface MutDoc {
  docId: string;
  path: string;
  format: string;
  leadingTrivia: string;
  frontmatterRaw: string | null; // incl. fences; rendered verbatim before blocks
  children: MutBlock[];
}

/** The codes spec/mutate §8 lists (2.3 adds `conflicting_effects`, `unsupported_plan_version`, `plan_mismatch`; 3.1 `ambiguous_target`, `selection_too_large` — §11.8); `filter_invalid` is the planner's shape error, spec/surface §4's envelope. */
export type MutationErrorCode =
  | "stale_expectation" | "block_missing" | "target_missing" | "parent_missing" | "doc_missing" | "cycle_move" | "not_contiguous"
  | "type_mismatch" | "path_taken" | "node_not_editable" | "stale_plan" | "plan_not_convergent" | "sync_conflict"
  | "conflicting_effects" | "unsupported_plan_version" | "plan_mismatch"
  | "ambiguous_target" | "selection_too_large"
  | "filter_invalid";

export class MutationError extends Error {
  code: MutationErrorCode | string;
  data: Record<string, unknown>;
  constructor(code: MutationErrorCode | string, message: string, data: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

/** Find a block by id anywhere in the doc; returns the block + its parent list. */
export function locate(doc: MutDoc, blockId: string): { block: MutBlock; siblings: MutBlock[]; index: number } | null {
  const search = (list: MutBlock[]): { block: MutBlock; siblings: MutBlock[]; index: number } | null => {
    for (let i = 0; i < list.length; i++) {
      const b = list[i]!;
      if (b.id === blockId) return { block: b, siblings: list, index: i };
      const found = search(b.children);
      if (found) return found;
    }
    return null;
  };
  return search(doc.children);
}

export function rawHashHex(raw: string): string {
  return sha256(raw).toString("hex");
}

/** The block that owns `children` (by reference identity), or null at top level. */
export function ownerOf(doc: MutDoc, children: MutBlock[]): MutBlock | null {
  if (children === doc.children) return null;
  let found: MutBlock | null = null;
  const walk = (list: MutBlock[]): void => {
    for (const b of list) {
      if (b.children === children) { found = b; return; }
      walk(b.children);
    }
  };
  walk(doc.children);
  return found;
}

/**
 * A container's raw is the authoritative render source (03 §2.2), so a
 * structural change to its children (insert/remove/move) must invalidate the
 * container's cached raw. Mark the owning container dirty so renderBlock
 * reconstructs it from the mutated children rather than emitting the now-stale
 * raw verbatim; ancestors see it via hasDirtyDescendant and reconstruct in turn.
 * Top-level siblings (doc.children) need no marking — renderDoc renders each
 * top-level block directly.
 */
export function markContainerDirty(doc: MutDoc, children: MutBlock[]): void {
  const owner = ownerOf(doc, children);
  if (owner) markChildrenChanged(owner);
}

/** `owner`'s children changed: it is dirty, and — the flag a list item reads, whose own `dirty` means "my raw is exact" — it rebuilds from them. */
export function markChildrenChanged(owner: MutBlock): void {
  owner.dirty = true;
  owner.rebuild = true;
}

// Render the doc by splice (03 §2.2): leading trivia, optional frontmatter, then
// each top-level block + trivia. A block whose subtree contains no dirty node
// emits its retained raw verbatim. When a descendant is dirty, the block is
// re-rendered from its children (indented to their container) so nested edits
// — e.g. a task checkbox toggle inside a list — surface without disturbing
// untouched siblings.
export function renderDoc(doc: MutDoc): string {
  const out: string[] = [doc.leadingTrivia];
  if (doc.frontmatterRaw !== null) out.push(doc.frontmatterRaw);
  for (const b of doc.children) {
    out.push(renderBlock(b, 0));
    out.push(b.trivia);
  }
  return out.join("");
}

export function hasDirtyDescendant(b: MutBlock): boolean {
  if (b.dirty) return true;
  return b.children.some(hasDirtyDescendant);
}

// Render one block. Leaf or fully-clean subtree ⇒ retained raw. Otherwise
// reconstruct from children (a container with a dirty descendant).
function renderBlock(b: MutBlock, depth: number): string {
  // What a container prefixes by its own rule is container-free: a raw cut
  // from inside a container carries that container's prefixes on its
  // continuation lines (§3.1), and prefixing those again would double them.
  if (b.children.length === 0 || !hasDirtyDescendant(b)) return free(b);
  // A list is reconstructed from its items: each item's raw already carries its
  // own marker + nested content (correctly indented), so we re-mark (ordered
  // lists renumber after a reorder/insert) and join with the list's own
  // tight/loose separator. This matches the canonical renderer, which treats a
  // top-level block's raw as the authoritative source for its whole subtree.
  if (b.type === "list") return renderList(b);
  // A blockquote's `> ` markers live only in the container raw, so a rebuild
  // must re-prefix every line of every child (blank separator lines become a
  // bare `>`), or the quote silently degrades to plain paragraphs.
  if (b.type === "blockquote") return renderBlockquote(b, depth);
  // A table's delimiter row (`| --- | --- |`) is not a child node (mdast keeps
  // only header/body rows), so re-insert the retained delimiter line after the
  // header row when rebuilding from rows.
  if (b.type === "table") return renderTable(b, depth);
  // Other containers (a list_item outside a list): fall back to the
  // child-indent rebuild. Lists are the common mutable container.
  const indent = "  ".repeat(depth);
  return b.children.map((c) => indent + renderBlock(c, depth + 1).replace(/\n/g, "\n" + indent)).join("\n");
}

function renderBlockquote(bq: MutBlock, depth: number): string {
  const body = bq.children.map((c) => renderBlock(c, depth + 1)).join("\n\n");
  return body.split("\n").map((ln) => (ln.length ? `> ${ln}` : ">")).join("\n");
}

function renderTable(t: MutBlock, depth: number): string {
  const rows = t.children.map((c) => renderBlock(c, depth + 1));
  const lines = free(t).split("\n");
  const delimiter = lines.length >= 2 && /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/.test(lines[1]!) ? lines[1]! : null;
  if (delimiter !== null && rows.length >= 1) rows.splice(1, 0, delimiter);
  return rows.join("\n");
}

const MARKER_RE = /^(\s*)([-*+]|\d+[.)])(\s+)/;

// Reconstruct a markdown list from its (possibly reordered / edited / added /
// removed) items. Item raws are self-contained (marker + text + nested); we
// only re-derive the leading marker so an ordered list renumbers correctly.
// `attrs.bullet` ("-" default) / `attrs.delim` ("." default) let a caller pick
// a non-default marker — see disambiguateListMarker below.
function renderList(list: MutBlock): string {
  const ordered = Boolean(list.attrs.ordered);
  const start = typeof list.attrs.start === "number" ? list.attrs.start : 1;
  const bullet = typeof list.attrs.bullet === "string" ? list.attrs.bullet : "-";
  const delim = typeof list.attrs.delim === "string" ? list.attrs.delim : ".";
  const sep = free(list).includes("\n\n") ? "\n\n" : "\n";
  return list.children.map((item, i) => renderItem(item, ordered ? `${start + i}${delim} ` : `${bullet} `)).join(sep);
}

const UNORDERED_BULLETS = ["-", "*", "+"] as const;
const ORDERED_DELIMS = [".", ")"] as const;

// The marker a list currently renders with: `attrs.bullet`/`attrs.delim` when
// already chosen (a list this function already disambiguated), else read off
// its first item's own raw bytes (an untouched, parsed-from-source list).
function listMarkerChar(list: MutBlock): string {
  const ordered = Boolean(list.attrs.ordered);
  if (ordered && typeof list.attrs.delim === "string") return list.attrs.delim;
  if (!ordered && typeof list.attrs.bullet === "string") return list.attrs.bullet;
  const first = list.children[0];
  const m = first ? MARKER_RE.exec(first.raw.split("\n")[0] ?? "") : null;
  if (m) return m[2]!.slice(-1);
  return ordered ? "." : "-";
}

/**
 * Would `a` and `b`, rendered adjacent at the top level with only a blank
 * line between them (no other block), be re-parsed by CommonMark as ONE
 * list? True exactly when both are lists, both ordered or both unordered,
 * and they share a marker character — CommonMark starts a new list on any
 * marker change (a different bullet, or a different ordered delimiter), but
 * a blank line ALONE does not split two same-marker lists (they merge into
 * one loose list). This is the hazard the round-trip law (spec/format
 * README, spec/mutate §2.2) needs callers to avoid: parse(render(tree)) must
 * stay structurally identical to the op tree, or the next commit's
 * known-id resolver (positional) misassigns every block from that point on.
 */
export function listsWouldMerge(a: MutBlock, b: MutBlock): boolean {
  if (a.type !== "list" || b.type !== "list") return false;
  return Boolean(a.attrs.ordered) === Boolean(b.attrs.ordered) && listMarkerChar(a) === listMarkerChar(b);
}

/**
 * Force `list` to render with a marker that differs from every list in
 * `neighbors` (its new top-level neighbor(s) post-splice) so it can never
 * re-merge with one of them on reparse. Mutates only `list` (never a
 * neighbor) — the caller picks the NEWLY PLACED list, so an untouched
 * sibling's bytes/id are never disturbed. Marks it dirty: renderBlock then
 * rebuilds it (and only it) via renderList with the chosen marker.
 */
export function disambiguateListMarker(list: MutBlock, neighbors: MutBlock[]): void {
  const ordered = Boolean(list.attrs.ordered);
  const avoid = new Set(neighbors.filter((n) => n.type === "list" && Boolean(n.attrs.ordered) === ordered).map(listMarkerChar));
  const options = ordered ? ORDERED_DELIMS : UNORDERED_BULLETS;
  const choice = options.find((c) => !avoid.has(c)) ?? options[0]!;
  list.attrs = { ...list.attrs, ...(ordered ? { delim: choice } : { bullet: choice }) };
  list.dirty = true;
}

// Render one list item under the given marker. A retained item (no strictly
// deeper change) keeps its raw, only re-marking the first line so ordered
// numbers follow the current position. An item with a dirty descendant is
// rebuilt from its child blocks, marker on the first line and continuations
// indented by the marker width.
function renderItem(item: MutBlock, marker: string): string {
  if ((item.rebuild && item.children.length > 0) || item.children.some(hasDirtyDescendant)) {
    // Tight where the item is tight and the child is a kind that may follow a
    // line directly; a blank line otherwise — before a paragraph always (one
    // line ending would fold it into the block before it), and throughout a
    // loose item.
    const loose = /\n[ \t]*\r?\n/.test(free(item));
    let body = "";
    item.children.forEach((c, i) => {
      if (i > 0) body += !loose && TIGHT_AFTER.has(c.type) && item.children[i - 1]!.type !== "html_block" ? "\n" : "\n\n";
      body += c.type === "list" ? renderList(c) : renderBlock(c, 0);
    });
    // (4.5) A task's checkbox is the ITEM's, not its first child's: the child
    // paragraph's raw is the text after it, so a rebuild from the children
    // must put it back — through 4.4 any write under a task (an insert into
    // its nested list, an edit of a nested item) silently turned `- [ ] x`
    // into `- x`. Taken verbatim from the item's own first line.
    return applyMarker(checkboxOf(item) + body, marker);
  }
  return applyMarker(stripMarker(free(item)), marker);
}

/** The kinds an item's rebuild may put on the line right after the block before them (they start a block where a paragraph line would continue one). */
const TIGHT_AFTER = new Set(["list", "code_fence", "blockquote", "heading", "thematic_break"]);

/** Where a list item's own content starts in its raw: after the marker and, when it has one, the checkbox. */
export function itemBodyOffset(raw: string): number {
  const m = MARKER_RE.exec(raw);
  const at = m ? m[0].length : 0;
  const box = /^\[[ xX]\][ \t]/.exec(raw.slice(at));
  return at + (box ? box[0].length : 0);
}

/** The checkbox a list item's first line carries after its marker — `[ ] `, `[x] `, with the one space after it; `""` when it has none. */
function checkboxOf(item: MutBlock): string {
  const first = item.raw.split("\n")[0] ?? "";
  const m = MARKER_RE.exec(first);
  const box = /^\[[ xX]\][ \t]/.exec(m ? first.slice(m[0].length) : first);
  return box ? box[0] : "";
}

// Remove a leading list marker + its indentation from the first line, and the
// same indent width from continuation lines, yielding the marker-free body.
function stripMarker(raw: string): string {
  const lines = raw.split("\n");
  const m = MARKER_RE.exec(lines[0] ?? "");
  if (!m) return raw;
  const width = m[0].length;
  return lines
    .map((ln, i) => (i === 0 ? ln.slice(width) : ln.slice(0, width).trim() === "" ? ln.slice(width) : ln))
    .join("\n");
}

// Prepend a marker to a marker-free body: marker on the first line, the rest
// indented by the marker width so nested content stays under the item.
function applyMarker(body: string, marker: string): string {
  const pad = " ".repeat(marker.length);
  return body.split("\n").map((ln, i) => (i === 0 ? marker + ln : ln.length ? pad + ln : ln)).join("\n");
}

/** Ordered ids of a parent's direct children (for parent_children_hash CAS). */
export function childIds(list: MutBlock[]): string[] {
  return list.map((b) => b.id);
}

export function parentChildrenHash(list: MutBlock[]): string {
  return sha256(childIds(list).join(",")).toString("hex");
}
