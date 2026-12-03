import { mintId } from "../core/ids.js";
import { parseTree } from "../core/parse/tree.js";
import { adapterForFormat, isContainerBlock } from "../format/index.js";
import { codeUnitIndexOf } from "../core/utf8.js";
import { MutationError, locate, rawHashHex, parentChildrenHash, markContainerDirty, markChildrenChanged, ownerOf, listsWouldMerge, disambiguateListMarker, assignLeads, assignTopLeads, hasDirtyDescendant, itemBodyOffset, eolOf, MARKER_RE, stripMarker, applyMarker, type MutBlock, type MutDoc } from "./tree.js";
import { continuationOf, leadOf, nestedContent, reprefix, type Lead } from "./nested.js";

// Kernel ops (04 §1). Six operations over a MutDoc. Ops mutate the tree in
// place and return minted ids where relevant. Placement addressing per §1.1.

export type At = "start" | "end" | { before: string } | { after: string };
export interface To {
  parent: string | { doc: true } | { heading: string; scope: "section" };
  at: At;
}

export interface Expect {
  content_hash?: string;
  parent_children_hash?: string;
}

function defaultTrivia(format: string): string {
  if (format === "json") return ",\n";
  if (format === "yaml") return "\n";
  return "\n\n";
}

/** The separator an op writes between two blocks of `doc` (§2.1): for Markdown a blank line in the document's own line ending (4.8). */
export function separatorOf(doc: MutDoc): string {
  if (doc.format !== "markdown") return defaultTrivia(doc.format);
  const eol = eolOf(doc);
  return eol + eol;
}

// Parse op-supplied content into MutBlocks (ids minted). Uses the format's
// adapter when available; falls back to markdown. The parsed blocks are CLEAN:
// a freshly parsed block's raw is the byte-exact source for its whole subtree,
// so renderDoc must emit it verbatim. Marking it dirty would make renderBlock
// rebuild the container from its children, which cannot reproduce a blockquote
// (`> ` markers live only in the container raw) or a table (the delimiter row
// is not a child node) — the op that splices these blocks in is responsible
// for invalidating the CONTAINER it lands in (markContainerDirty).
function parseContentToBlocks(content: string, doc: MutDoc): MutBlock[] {
  const format = doc.format;
  const adapter = adapterForFormat(format);
  // (4.8) The line ending the content lacks, and the separator a parsed block
  // without trivia gets, are the document's.
  const eol = format === "markdown" ? eolOf(doc) : "\n";
  const normalized = content.endsWith("\n") ? content : content + eol;
  const tree = adapter ? adapter.parse(normalized) : parseTree(normalized);
  const trivia = separatorOf(doc);
  const toMut = (b: { type: string; raw: string; trivia: string; attrs: Record<string, unknown>; children: unknown[] }): MutBlock => ({
    id: mintId("b"),
    type: b.type,
    raw: b.raw,
    trivia: b.trivia || trivia,
    attrs: b.attrs,
    children: (b.children as typeof b[]).map(toMut),
    dirty: false,
  });
  const blocks: MutBlock[] = tree.children.filter((b) => b.type !== "frontmatter").map(toMut as never);
  // §3.1: each parsed block's raw carries the prefixes of its containers WITHIN
  // this content, and none of the place it is headed for.
  if (format === "markdown") assignTopLeads(blocks, tree.leadingTrivia);
  return blocks;
}

/**
 * spec/mutate §1.1 "Into a folded item": a list item whose only content is one
 * paragraph has no children — the format folds the paragraph into the item
 * (`spec/format` §3). Placing a block into such an item un-folds it first: the
 * item's text becomes its paragraph child (a fresh id), so the item can render
 * from its children without losing its own line.
 */
export function unfoldItem(doc: MutDoc, siblings: MutBlock[]): boolean {
  if (doc.format !== "markdown" || siblings.length > 0) return false;
  const owner = ownerOf(doc, siblings);
  if (!owner || (owner.type !== "list_item" && owner.type !== "task")) return false;
  const body = owner.raw.slice(itemBodyOffset(owner.raw));
  if (!/[^ \t\r\n]/.test(body)) return false;
  const lead = leadOf(owner.type, owner.raw);
  siblings.push({ id: mintId("b"), type: "paragraph", raw: body, trivia: "", attrs: {}, children: [], dirty: false, leads: [...(owner.leads ?? []), ...(lead === null ? [] : [lead])] });
  return true;
}

/** §3.2: each ancestor's raw takes `text` where the block's old `length` bytes were. */
function spliceUp(place: Place, length: number, text: string): void {
  for (let k = place.path.length - 2; k >= 0; k--) {
    const parent = place.path[k]!;
    const next = parent.raw.slice(0, place.at[k]!) + text + parent.raw.slice(place.at[k]! + length);
    length = parent.raw.length;
    parent.raw = next;
    text = next;
  }
}

/**
 * §3.2: the block and its re-parsed subtree take the place's prefix on their
 * continuation lines (their raws are slices of the source again) and the
 * block's former leads before their own; each ancestor's raw takes the block's
 * new bytes. Nothing goes dirty: every raw is exact.
 */
function settleInPlace(block: MutBlock, place: Place, oldLength: number, oldLeads: Lead[]): void {
  const settle = (b: MutBlock): void => {
    b.raw = reprefix(b.raw, place.prefix);
    b.leads = [...oldLeads, ...(b.leads ?? [])];
    b.children.forEach(settle);
  };
  settle(block);
  spliceUp(place, oldLength, block.raw);
}

/**
 * Re-mark a list item whose raw an op supplied (§3.2): its marker stripped and
 * `marker` — marker text and blanks — applied, and every line after the first
 * of every block under it trading the old marker's width for the new one's.
 * The subtree's leads are those of §3.1 under the re-marked raw. False, and
 * nothing changed, when the raw does not begin with a marker on its first line.
 */
function remarkItem(item: MutBlock, marker: string): boolean {
  const m = MARKER_RE.exec(item.raw);
  if (!m || m[3]!.includes("\n")) return false;
  if (m[0] === marker) return true;
  const from = m[0].length;
  const pad = " ".repeat(marker.length);
  const shift = (b: MutBlock): void => {
    b.raw = b.raw.split("\n").map((ln, i) => (i === 0 || ln === "" || ln === "\r" ? ln : pad + (ln.slice(0, from).trim() === "" ? ln.slice(from) : ln))).join("\n");
    b.children.forEach(shift);
  };
  item.children.forEach(shift);
  item.raw = applyMarker(stripMarker(item.raw), marker);
  const lead = leadOf(item.type, item.raw);
  assignLeads(item.children, lead === null ? [] : [lead]);
  return true;
}

/**
 * The blanks an item placed at `index` of a list takes after its marker
 * (§2.1 "The list's spacing", 4.10): those of its nearest neighbor as the list
 * stands — the item right before it, or, placed first, the item right after
 * it; one space when the list has no other item or the neighbor shows none.
 */
function listSpacing(items: MutBlock[], index: number): string {
  const neighbor = index > 0 ? items[index - 1] : items[index];
  const m = neighbor ? MARKER_RE.exec(neighbor.raw) : null;
  return m && !m[3]!.includes("\n") ? m[3]! : " ";
}

/** A new item takes the list's spacing after its own marker (§2.1, 4.9). */
function respaceItem(item: MutBlock, blanks: string): void {
  const m = MARKER_RE.exec(item.raw);
  if (m && !m[3]!.includes("\n") && m[3] !== blanks) remarkItem(item, m[2]! + blanks);
}

/** The blocks from a top-level block down to `target`, or null. */
function pathTo(list: MutBlock[], target: MutBlock): MutBlock[] | null {
  for (const b of list) {
    if (b === target) return [b];
    const below = pathTo(b.children, target);
    if (below) return [b, ...below];
  }
  return null;
}

/**
 * Where `child`'s raw starts in `parent`'s raw (§3.2): the children are found
 * in order, each at the first occurrence of its raw after the one before it
 * (after the marker and checkbox, for an item's first child), and only across
 * a gap of blanks, line endings and quote markers. Null when that fails — a
 * raw that is itself only such characters, a table's delimiter row in the gap,
 * a raw that is not a slice of its parent's.
 */
function childOffset(parent: MutBlock, child: MutBlock): number | null {
  let cursor = parent.type === "list_item" || parent.type === "task" ? itemBodyOffset(parent.raw) : 0;
  for (const c of parent.children) {
    if (!/[^ \t\r\n>]/.test(c.raw)) return null;
    const at = parent.raw.indexOf(c.raw, cursor);
    if (at < 0 || /[^ \t\r\n>]/.test(parent.raw.slice(cursor, at))) return null;
    if (c === child) return at;
    cursor = at + c.raw.length;
  }
  return null;
}

/**
 * §3.2: where a nested block's bytes sit in each of its ancestors' raws, and
 * the prefix its continuation lines take there. Null when the block cannot be
 * replaced in place — a block of its top-level ancestor's subtree is already
 * dirty (the raws no longer tile), or a child cannot be found.
 */
interface Place { path: MutBlock[]; at: number[]; prefix: string }

function nestedPlace(doc: MutDoc, block: MutBlock, item = false): Place | null {
  const path = pathTo(doc.children, block);
  if (!path || path.length < 2 || hasDirtyDescendant(path[0]!)) return null;
  // A list's children are its items: only an item's own update or check asks
  // for one (`item`), and re-marks what it places.
  if ((path[path.length - 2]!.type === "list") !== item) return null;
  // What precedes the top-level block on its own line: its indentation, which
  // the format leaves in the trivia before it.
  const i = doc.children.indexOf(path[0]!);
  const before = i > 0 ? doc.children[i - 1]!.trivia : doc.leadingTrivia + (doc.frontmatterRaw ?? "");
  const tail = before.slice(before.lastIndexOf("\n") + 1);
  let head = /^[ \t]*$/.test(tail) ? tail : "";
  const at: number[] = [];
  for (let k = 0; k + 1 < path.length; k++) {
    const parent = path[k]!;
    const p = childOffset(parent, path[k + 1]!);
    if (p === null) return null;
    const lineStart = p === 0 ? 0 : parent.raw.lastIndexOf("\n", p - 1) + 1;
    head = (lineStart === 0 ? head : "") + parent.raw.slice(lineStart, p);
    at.push(p);
  }
  return { path, at, prefix: continuationOf(head) };
}

// Resolve a To into a target sibling list + insertion index (spec/mutate §1.1).
// Shared by insert, move and the destination `parent_children_hash` CAS, so the
// container rule below is seen by all three.
function resolveTarget(doc: MutDoc, to: To, opIndex: number): { siblings: MutBlock[]; index: number } {
  let siblings: MutBlock[];
  if (to.parent === null || (typeof to.parent === "object" && "doc" in to.parent)) {
    siblings = doc.children;
  } else if (typeof to.parent === "object" && "heading" in to.parent) {
    // scope:section — resolve the section's range at top level: insert before
    // the next peer/higher heading (04 §1.1). Section blocks live at top level.
    return resolveSection(doc, to.parent.heading, to.at, opIndex);
  } else {
    const parentId = to.parent as string;
    const found = locate(doc, parentId);
    if (!found) throw new MutationError("parent_missing", `parent ${parentId} not found`);
    // §1.1 (since 1.2): `parent: <id>` must name a CONTAINER. A leaf's `children`
    // is empty by construction, not by content — placing a block there marked
    // the leaf dirty, renderBlock rebuilt it from its children, and the leaf's
    // own text (a heading's line) vanished from the file. The error carries the
    // two ways to say what the caller meant: next to it, or into its section.
    if (!isContainerBlock(doc.format, found.block)) {
      throw new MutationError(
        "type_mismatch",
        `${parentId} is a ${found.block.type}, not a container; place relative to it with at.before/at.after or append to its section`,
        { op_index: opIndex, block: parentId, type: found.block.type },
      );
    }
    siblings = found.block.children;
  }
  return { siblings, index: resolveIndex(siblings, to.at) };
}

function resolveIndex(siblings: MutBlock[], at: At): number {
  if (at === "start") return 0;
  if (at === "end") return siblings.length;
  if ("before" in at) {
    const i = siblings.findIndex((b) => b.id === at.before);
    if (i < 0) throw new MutationError("target_missing", `anchor ${at.before} not found`);
    return i;
  }
  const i = siblings.findIndex((b) => b.id === at.after);
  if (i < 0) throw new MutationError("target_missing", `anchor ${at.after} not found`);
  return i + 1;
}

// A section runs from its heading to the block before the next heading of equal
// or higher level. Blocks are top-level (flat containment, 01 §3.2).
function resolveSection(doc: MutDoc, headingId: string, at: At, opIndex: number): { siblings: MutBlock[]; index: number } {
  const hIdx = doc.children.findIndex((b) => b.id === headingId);
  if (hIdx < 0) throw new MutationError("target_missing", `heading ${headingId} not found`);
  const headingBlock = doc.children[hIdx]!;
  // §1.1: a section target's heading_id must resolve to a HEADING block — else
  // a non-heading block (a paragraph, a list…) would be silently treated as the
  // section's heading, its own text reported as the section's name (04 §10).
  if (headingBlock.type !== "heading") {
    throw new MutationError(
      "type_mismatch",
      `${headingId} is a ${headingBlock.type}, not a heading; a section target's heading_id must name a heading block`,
      { op_index: opIndex, block: headingId, type: headingBlock.type },
    );
  }
  const level = Number(headingBlock.attrs.level ?? 1);
  let end = doc.children.length;
  for (let i = hIdx + 1; i < doc.children.length; i++) {
    const b = doc.children[i]!;
    if (b.type === "heading" && Number(b.attrs.level ?? 1) <= level) { end = i; break; }
  }
  if (at === "end") return { siblings: doc.children, index: end };
  if (at === "start") return { siblings: doc.children, index: hIdx + 1 };
  return { siblings: doc.children, index: resolveIndex(doc.children, at) };
}

function checkContentHash(block: MutBlock, expect: Expect | undefined, opIndex: number): void {
  if (!expect?.content_hash) {
    // Hand back the current hash + bytes so the caller can retry immediately
    // (same actionable shape as a hash MISMATCH below) instead of a separate
    // hydration read — an agent may hold fresh ids yet lack the CAS token.
    throw new MutationError("stale_expectation", "expect.content_hash required", {
      op_index: opIndex,
      block: block.id,
      current: { _hash: rawHashHex(block.raw), markdown: block.raw },
      retriable: true,
    });
  }
  const current = rawHashHex(block.raw);
  if (current !== expect.content_hash) {
    throw new MutationError("stale_expectation", "content hash mismatch", {
      op_index: opIndex,
      block: block.id,
      expected_content_hash: expect.content_hash,
      current: { _hash: current, markdown: block.raw },
      retriable: true,
    });
  }
}

// §1.2 `check_parent_children_hash`: when the expectation carries a
// `parent_children_hash`, the LIVE direct children of the sibling list it names
// (the document top level for `doc.children`) must hash to it. Which list is the
// op's business: update/split/remove/merge pass the block's current sibling list,
// insert/move the destination's (resolved as the op resolves `to`). Always after
// the content CAS and before the tree is touched, so a stale order never lands.
export function checkParentChildrenHash(siblings: MutBlock[], expect: Expect | undefined, opIndex: number): void {
  if (expect?.parent_children_hash === undefined) return;
  const current = parentChildrenHash(siblings);
  if (current !== expect.parent_children_hash) {
    throw new MutationError("stale_expectation", "parent_children_hash mismatch", { op_index: opIndex, current: { parent_children_hash: current }, retriable: true });
  }
}

// Assign known ids onto a freshly-parsed subtree by positional key (parentKey +
// '/' + index), the same convention flatten()/known-ids use. Keys absent from
// the map leave the block's minted id in place (a genuinely new child).
function assignChildIds(children: MutBlock[], childIds: Record<string, string>, parentKey: string): void {
  children.forEach((c, i) => {
    const key = `${parentKey}/${i}`;
    const id = childIds[key];
    if (id) c.id = id;
    if (c.children.length > 0) assignChildIds(c.children, childIds, key);
  });
}

// Wrap a non-list parsed block as a list_item (marker prepended) so it can be
// inserted into a list. The marker is normalized on render (renderItem strips
// and re-applies it, renumbering ordered lists), so `- ` here is just a seed.
function wrapAsItem(b: MutBlock): MutBlock {
  return { id: mintId("b"), type: "list_item", raw: `- ${b.raw}`, trivia: "", attrs: {}, children: [], dirty: true };
}

// Mark a block and its whole subtree clean (dirty=false), so renderDoc emits the
// block's retained raw verbatim rather than rebuilding it from children.
function markSubtreeClean(b: MutBlock): void {
  b.dirty = false;
  b.rebuild = false;
  for (const c of b.children) markSubtreeClean(c);
}

// ---- the six ops ------------------------------------------------------------

export function opInsert(doc: MutDoc, to: To, markdown: string, expect?: Expect, opIndex = 0, priorIds?: Set<string>): { ids: string[] } {
  const target = resolveTarget(doc, to, opIndex);
  const siblings = target.siblings;
  let index = target.index;
  // §1.2: the destination parent's order CAS — `siblings` IS the resolved parent
  // list (a section scope or a `{ doc: true }` anchor both name the top level).
  checkParentChildrenHash(siblings, expect, opIndex);
  let blocks = parseContentToBlocks(markdown, doc);
  // Inserting into a list: the content must land as list ITEMS, not a nested
  // list. Markdown `- x` parses to a `list` wrapping a `list_item`; unwrap it to
  // its items (a bare block is wrapped as one item). Then mark the list dirty so
  // it re-renders from its new items. (04 §1 / lists_insert_item.)
  const container = ownerOf(doc, siblings);
  if (container?.type === "list" && doc.format === "markdown") {
    blocks = blocks.flatMap((b) => (b.type === "list" ? b.children : [wrapAsItem(b)]));
    // (4.10) Each new item takes the spacing of the nearest existing item —
    // every item of the run the same; the marker itself is the list rule's
    // (§3).
    const blanks = listSpacing(siblings, index);
    for (const b of blocks) respaceItem(b, blanks);
    siblings.splice(index, 0, ...blocks);
    container.dirty = true;
    return { ids: blocks.map((b) => b.id) };
  }
  // Trivia is document tiling rendered independently of a block's raw, so the
  // separators fixed up here set no `dirty` flag — no block content changed.
  // Only the top-level list is rendered from trivia (nested containers are
  // re-emitted from children with single-newline joins, so their trivia is
  // inert); confine separator normalization to that list.
  if (siblings === doc.children) {
    const sep = separatorOf(doc);
    // Separator BEFORE the run: the block now preceding it must end at a real
    // block boundary, or the two render jammed together — e.g. appending a
    // heading at the end of a section whose last paragraph carried only a
    // single trailing "\n" glued "…text\n## Heading" with no blank line.
    if (index > 0) {
      const prev = siblings[index - 1]!;
      if (!separatesBlocks(prev.trivia, doc.format)) prev.trivia = sep;
    }
    // Separator AFTER the run: a mid-document insert leaves a following block,
    // and the parsed run's last block ends in a lone "\n" — bump it too.
    if (blocks.length > 0 && index < siblings.length) {
      const last = blocks[blocks.length - 1]!;
      if (!separatesBlocks(last.trivia, doc.format)) last.trivia = sep;
    }
    // A blank line is a block boundary for EVERY pair except two lists that
    // share a marker — CommonMark re-merges those into one list on reparse
    // regardless of blank lines between them (listsWouldMerge). Left alone,
    // the next commit's known-id resolver would positionally misassign every
    // block from the merge point on (the reported bug: an inserted list
    // right after a heading absorbed the section's existing list, and every
    // id after it shifted). Disambiguate the NEW edge list(s) only, and only
    // against a neighbor that PRE-EXISTED this changeset (`priorIds`, threaded
    // from ChangesetPlanner) — the untouched neighbor's bytes/id never change.
    // A neighbor minted earlier THIS changeset (absent from priorIds, e.g. a
    // prior insert effect's own list — the row-template "rollup" pattern,
    // spec/mutate §11.8) is intentionally left free to merge: both sides are
    // new, so there is no carried identity to lose. `priorIds === undefined`
    // (bare kernel calls with no changeset context) defaults to protecting
    // every existing neighbor, the conservative choice.
  }
  // (4.8) In EVERY sibling list, not only the top level: two same-marker lists
  // side by side in a list item or a quote re-merge exactly as two at the top
  // level do.
  if (doc.format === "markdown" && blocks.length > 0) {
    const isPrior = (b: MutBlock): boolean => priorIds === undefined || priorIds.has(b.id);
    const prevList = index > 0 && isPrior(siblings[index - 1]!) ? siblings[index - 1]! : null;
    const nextList = index < siblings.length && isPrior(siblings[index]!) ? siblings[index]! : null;
    const first = blocks[0]!;
    const last = blocks[blocks.length - 1]!;
    if (first === last) {
      const against = [prevList, nextList].filter((n): n is MutBlock => n !== null && listsWouldMerge(first, n));
      if (against.length > 0) disambiguateListMarker(first, against);
    } else {
      if (prevList && listsWouldMerge(first, prevList)) disambiguateListMarker(first, [prevList]);
      if (nextList && listsWouldMerge(last, nextList)) disambiguateListMarker(last, [nextList]);
    }
  }
  // §1.1: a folded item un-folds before it takes a block (after the content
  // was parsed, so the inserted blocks keep the ids they would have had).
  if (blocks.length > 0 && unfoldItem(doc, siblings)) index = resolveIndex(siblings, to.at);
  siblings.splice(index, 0, ...blocks);
  // A nested insert (into a blockquote/table/list item) changes the owning
  // container's children, so its cached raw is stale — rebuild it from children.
  if (siblings !== doc.children) markContainerDirty(doc, siblings);
  return { ids: blocks.map((b) => b.id) };
}

// Does this trailing trivia hold a real block boundary? Markdown block-level
// content needs a blank line between blocks (a lone "\n" renders as a soft
// continuation, jamming an ATX heading onto the previous paragraph); other
// formats only need the separator to be non-empty.
function separatesBlocks(trivia: string, format: string): boolean {
  return format === "markdown" ? /\n\r?\n/.test(trivia) : trivia !== "";
}

/** The siblings right before and right after a block that existed before this changeset (`priorIds`; all of them when there is no changeset context). */
function edgeNeighbors(found: { siblings: MutBlock[]; index: number }, priorIds: Set<string> | undefined): MutBlock[] {
  const isPrior = (b: MutBlock): boolean => priorIds === undefined || priorIds.has(b.id);
  return [found.siblings[found.index - 1], found.siblings[found.index + 1]].filter((b): b is MutBlock => b !== undefined && isPrior(b));
}

export function opUpdate(doc: MutDoc, blockId: string, opIndex: number, markdown?: string, attrs?: Record<string, unknown>, expect?: Expect, trivia?: string, childIds?: Record<string, string>, priorIds?: Set<string>): { ids: string[] } {
  const found = locate(doc, blockId);
  if (!found) throw new MutationError("block_missing", `block ${blockId} not found`, { op_index: opIndex, block: blockId });
  // Content CAS is required only for a content edit (`markdown`). Attr- and
  // trivia-only updates change no block content, so they follow the placement
  // convention (no content CAS); a supplied `expect.content_hash` is still
  // honored when present (CAS honesty, README invariant 6). This lets the
  // whole-doc planner set exact trailing trivia after structural ops without
  // juggling post-op content hashes across the changeset.
  if (markdown !== undefined || expect?.content_hash !== undefined) checkContentHash(found.block, expect, opIndex);
  // §1.2: the block's CURRENT parent, after the content CAS.
  checkParentChildrenHash(found.siblings, expect, opIndex);
  // Blocks minted from MULTI-block content: the target takes the first parsed
  // block (keeping its id); the rest become fresh siblings right after it.
  const extra: MutBlock[] = [];
  // §2.2 "Nested content": the content may be written as the block's raw is —
  // with its containers' prefixes on the lines after the first.
  if (markdown !== undefined && doc.format === "markdown") markdown = nestedContent(markdown, found.block.leads, found.block.raw);
  if (markdown !== undefined) {
    if (doc.format === "markdown" && (found.block.type === "list_item" || found.block.type === "task")) {
      // A list item can't be re-parsed as a standalone block (`- x` parses to a
      // list, `x` loses the marker). Unwrap: accept a list (its first item
      // replaces this one, further items become following siblings) or a bare
      // block (wrap it), keep this block a list_item, and mark the containing
      // list dirty so it re-renders from its items.
      const parsed = parseContentToBlocks(markdown, doc);
      if (parsed.length !== 1) {
        throw new MutationError("type_mismatch", "list-item update content must be ONE list (`- a\\n- b`: first item replaces, the rest follow as siblings) or ONE bare block", {
          op_index: opIndex, block: blockId, hint: "to put mixed content under an item, update the item then blocks_insert the rest with `to` = the item",
        });
      }
      const only = parsed[0]!;
      if (only.type === "list" && only.children.length === 0) throw new MutationError("type_mismatch", "list-item update must yield at least one item", { op_index: opIndex, block: blockId });
      // §3.2 (4.8): an item that stays one item is replaced IN PLACE, under
      // the marker it already has — its list keeps its markers, numbering and
      // spacing. Resolved before the tree changes.
      const oneItem = only.type !== "list" || only.children.length === 1;
      const oldMarker = MARKER_RE.exec(found.block.raw);
      const place = oneItem && oldMarker && oldMarker[1] === "" && !oldMarker[3]!.includes("\n") ? nestedPlace(doc, found.block, true) : null;
      const oldLength = found.block.raw.length;
      const oldLeads = found.block.leads ?? [];
      if (only.type === "list") {
        found.block.raw = only.children[0]!.raw;
        found.block.children = only.children[0]!.children;
        extra.push(...only.children.slice(1));
      } else {
        found.block.raw = `- ${only.raw}`;
        found.block.children = [];
      }
      // The raw is the op's: container-free, and exact for its children.
      found.block.leads = [];
      found.block.rebuild = false;
      if (place && remarkItem(found.block, oldMarker![0])) {
        // Re-marked under the marker it had; in place.
        markSubtreeClean(found.block);
        settleInPlace(found.block, place, oldLength, oldLeads);
      } else {
        // (4.10) The list rebuilds: the item keeps the blanks it had after its
        // marker, and the items that follow it — whose nearest neighbor it
        // is — take the same (one space when it showed none).
        const kept = oldMarker && oldMarker[1] === "" && !oldMarker[3]!.includes("\n") ? oldMarker[3]! : null;
        if (kept !== null) respaceItem(found.block, kept);
        for (const b of extra) respaceItem(b, kept ?? " ");
        found.block.dirty = true;
        markContainerDirty(doc, found.siblings);
      }
    } else if (doc.format === "markdown") {
      const parsed = parseContentToBlocks(markdown, doc);
      if (parsed.length === 0) throw new MutationError("type_mismatch", "update content must contain at least one block", { op_index: opIndex, block: blockId });
      if (parsed.length > 1 && childIds !== undefined) throw new MutationError("type_mismatch", "update with childIds must be a single block", { op_index: opIndex, block: blockId });
      extra.push(...parsed.slice(1));
      const nb = parsed[0]!;
      // §3.2: a nested block that stays one block is replaced IN PLACE — its
      // new bytes, prefixed as the lines around it are, take the old ones'
      // place in every ancestor's raw, so nothing else in the container moves.
      // Resolved before the tree changes; null leaves the container to rebuild
      // from its children by rule (§3).
      // (4.9) A block that becomes a list beside a same-marker list is not
      // placed verbatim: it takes another marker (below), by rule.
      const collides = extra.length === 0 && edgeNeighbors(found, priorIds).some((n) => listsWouldMerge(nb, n));
      const place = extra.length === 0 && !collides && found.siblings !== doc.children ? nestedPlace(doc, found.block) : null;
      const oldLength = found.block.raw.length;
      const oldLeads = found.block.leads ?? [];
      found.block.raw = nb.raw;
      found.block.type = nb.type;
      found.block.attrs = nb.attrs;
      found.block.children = nb.children;
      found.block.leads = [];
      // Thread known child identities onto the re-parsed subtree, positionally
      // (mirroring flatten()/known-ids keys, relative to this block's children).
      // A whole-container update (e.g. a list) re-parses its children, minting
      // fresh ids by default; supplying childIds lets the whole-document update
      // planner preserve reconcile-carried identity for the container's items
      // (nested identity) — the commit re-parse threads exactly these ids.
      if (childIds !== undefined && found.block.children.length > 0) {
        assignChildIds(found.block.children, childIds, "");
      }
      // Render the block VERBATIM from its op-supplied raw (the exact target
      // bytes) rather than rebuilding from children — the splice renderer's
      // child rebuild can't reproduce nested/loose list formatting, blockquote
      // markers, or a table's delimiter row. The re-parsed children remain
      // (clean) only to carry ids for the commit re-parse. The block's OWN raw
      // is fresh, so it is not dirty; what is stale is the raw of the container
      // it lives in (a nested update), which is invalidated instead.
      markSubtreeClean(found.block);
      if (place) {
        settleInPlace(found.block, place, oldLength, oldLeads);
      } else {
        markContainerDirty(doc, found.siblings);
      }
      // (4.9) The single-block twin of the extra-sibling disambiguation below:
      // one block, so one marker distinct from both neighbors.
      if (collides) disambiguateListMarker(found.block, edgeNeighbors(found, priorIds).filter((n) => listsWouldMerge(found.block, n)));
    } else {
      // Non-markdown: raw swap preserves the block's type and attrs. Fragments
      // like JSON properties aren't valid standalone documents, so re-parsing
      // would corrupt the block kind (e.g. json:property → json:scalar).
      found.block.raw = markdown;
      found.block.children = [];
      found.block.dirty = true;
    }
  }
  if (attrs) {
    found.block.attrs = { ...found.block.attrs, ...attrs };
    // attr-only edits (e.g. task checkbox) re-render the marker: mark dirty and
    // rewrite the raw checkbox if present.
    if ("checked" in attrs && (found.block.type === "task" || found.block.type === "list_item")) {
      // (4.8) In place when the item's raw still tiles its ancestors': the
      // three bytes of the checkbox change and nothing else of the list.
      const place = nestedPlace(doc, found.block, true);
      const oldLength = found.block.raw.length;
      found.block.raw = found.block.raw.replace(/\[[ xX]\]/, attrs.checked ? "[x]" : "[ ]");
      found.block.type = "task";
      if (place) spliceUp(place, oldLength, found.block.raw);
      else found.block.dirty = true;
    }
  }
  // Trailing trivia (positional tiling): set verbatim. No content change, no
  // dirty flag — renderDoc emits a top-level block's trivia unconditionally.
  if (trivia !== undefined) found.block.trivia = trivia;
  if (extra.length > 0) {
    // Splice the surplus blocks in after the target. The target's trailing
    // trivia is the document's tiling AFTER the whole run, so it moves to the
    // last new block; every seam inside the run must separate blocks (top level
    // only — nested containers re-render from their children).
    const tail = found.block.trivia;
    if (found.siblings === doc.children) {
      const sep = separatorOf(doc);
      if (!separatesBlocks(found.block.trivia, doc.format)) found.block.trivia = sep;
      for (const b of extra.slice(0, -1)) if (!separatesBlocks(b.trivia, doc.format)) b.trivia = sep;
    }
    {
      // Same list-merge hazard opInsert guards against: the run's two outer
      // edges (the retargeted block, now possibly a list, and the run's last
      // new sibling) must not share a marker with a neighbor that PRE-EXISTED
      // this changeset, or that untouched neighbor re-merges with this run on
      // the next reparse (listsWouldMerge; spec/mutate round-trip law). A
      // neighbor minted this same changeset is left free to merge (opInsert's
      // `isPrior` rationale).
      if (doc.format === "markdown") {
        const isPrior = (b: MutBlock): boolean => priorIds === undefined || priorIds.has(b.id);
        const prevSibling = found.index > 0 && isPrior(found.siblings[found.index - 1]!) ? found.siblings[found.index - 1]! : null;
        // pre-splice: the block `extra` will now precede.
        const nextSibling = found.siblings[found.index + 1] && isPrior(found.siblings[found.index + 1]!) ? found.siblings[found.index + 1]! : null;
        if (prevSibling && listsWouldMerge(found.block, prevSibling)) disambiguateListMarker(found.block, [prevSibling]);
        const lastNew = extra[extra.length - 1]!;
        if (nextSibling && listsWouldMerge(lastNew, nextSibling)) disambiguateListMarker(lastNew, [nextSibling]);
      }
    }
    extra[extra.length - 1]!.trivia = tail;
    found.siblings.splice(found.index + 1, 0, ...extra);
    markContainerDirty(doc, found.siblings);
  }
  return { ids: [blockId, ...extra.map((b) => b.id)] };
}

export function opMove(doc: MutDoc, blockIds: string[], to: To, opIndex: number, expect?: Expect): { ids: string[] } {
  if (blockIds.length === 0) throw new MutationError("not_contiguous", "move requires ≥1 block");
  // Locate all; assert contiguous siblings.
  const located = blockIds.map((id) => {
    const f = locate(doc, id);
    if (!f) throw new MutationError("block_missing", `block ${id} not found`, { op_index: opIndex, block: id });
    return f;
  });
  const siblings = located[0]!.siblings;
  const indices = located.map((l) => l.index).sort((a, b) => a - b);
  for (let i = 1; i < indices.length; i++) {
    if (located[i]!.siblings !== siblings || indices[i]! !== indices[i - 1]! + 1) {
      throw new MutationError("not_contiguous", "move blocks must be a contiguous sibling run", { op_index: opIndex });
    }
  }
  // cycle_move: target parent must not be inside the moved subtree.
  const movedIds = new Set<string>();
  const collect = (b: MutBlock): void => { movedIds.add(b.id); b.children.forEach(collect); };
  located.forEach((l) => collect(l.block));
  if (typeof to.parent === "string" && movedIds.has(to.parent)) {
    throw new MutationError("cycle_move", "target is inside the moved subtree", { op_index: opIndex });
  }
  // Resolve the destination on the PRE-removal tree first: §1.1's container rule
  // and a missing parent/anchor fail before anything moves, and §1.2's
  // DESTINATION-parent order CAS is checked once for the whole run against the
  // children as they stand. When source and destination are one list this is the
  // "same siblings reordered under me" guard: the hash covers the moved blocks'
  // current positions too. The index is re-resolved after extraction below.
  checkParentChildrenHash(resolveTarget(doc, to, opIndex).siblings, expect, opIndex);

  // Extract (preserve order) then re-insert at the target.
  const moving = located.map((l) => l.block);
  for (const m of moving) {
    const idx = siblings.indexOf(m);
    if (idx >= 0) siblings.splice(idx, 1);
  }
  const dst = resolveTarget(doc, to, opIndex);
  const dstSiblings = dst.siblings;
  // §1.1: a folded item un-folds before it takes a block.
  const index = unfoldItem(doc, dstSiblings) ? resolveIndex(dstSiblings, to.at) : dst.index;
  dstSiblings.splice(index, 0, ...moving);
  // A move within/into a nested container invalidates that container's cached
  // raw (and the source's) — mark them so they re-render from children. No-op
  // for the top-level list, which renders directly and is healed below.
  markContainerDirty(doc, siblings);
  markContainerDirty(doc, dstSiblings);
  // Heal top-level seams so relocated blocks never render jammed together.
  // Trivia is positional tiling (03 §2.2), not owned by the block: a block that
  // was last in the source list carried a lone "\n" that, once interior, would
  // soft-merge with its new neighbour (two paragraphs → one). Both the source
  // gap and the destination seam are re-tiled. Only the top-level list renders
  // from trivia (nested containers re-emit from children), so confine to it.
  if (siblings === doc.children) healTopLevelSeams(doc);
  if (dstSiblings === doc.children && dstSiblings !== siblings) healTopLevelSeams(doc);
  return { ids: blockIds };
}

// Ensure every non-last top-level block ends at a real block boundary. Leaves
// already-separating trivia untouched (idempotent, byte-preserving where the
// document is already well-formed) and never touches the last block's trailing
// trivia (that is the document's trailing bytes). Exact target trivia is the
// planner's job via `update { trivia }`; this only guarantees well-formedness.
export function healTopLevelSeams(doc: MutDoc): void {
  const { children, format } = doc;
  const sep = separatorOf(doc);
  for (let i = 0; i < children.length - 1; i++) {
    const b = children[i]!;
    if (!separatesBlocks(b.trivia, format)) b.trivia = sep;
  }
}

export function opRemove(doc: MutDoc, blockIds: string[], opIndex: number, expectPer?: Record<string, Expect>): { ids: string[]; removed: string[] } {
  // Pass 1 — validate while every block is still in place: a genuinely unknown
  // id is block_missing, and each CAS expectation is checked against the block's
  // current bytes. Then collapse the set to its TOP-MOST members: a block whose
  // ancestor is also being removed goes with that ancestor's subtree. A caller
  // holding a flat id list (docs_read include_ids) can hand over a container
  // and its children together without the child's lookup failing after the
  // container has already taken it. Duplicates collapse too.
  const set = new Set(blockIds);
  const tops: string[] = [];
  const seen = new Set<string>();
  for (const id of blockIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const found = locate(doc, id);
    if (!found) {
      throw new MutationError("block_missing", `block ${id} not found in this document`, {
        op_index: opIndex,
        block: id,
        hint: "the id is not a live block of the targeted document — it may have been removed by an earlier op in this changeset (removing a block removes its whole subtree), or never existed",
      });
    }
    const e = expectPer?.[id];
    if (e) {
      checkContentHash(found.block, e, opIndex);
      checkParentChildrenHash(found.siblings, e, opIndex); // §1.2: its current parent
    }
    if (!hasAncestorIn(doc, found.siblings, set)) tops.push(id);
  }
  // Pass 2 — remove the top-most blocks; `removed` reports every block that
  // actually left the tree (each subtree walked), so the caller sees the
  // collapsed descendants too.
  const removed: string[] = [];
  for (const id of tops) {
    const found = locate(doc, id)!;
    const collect = (b: MutBlock): void => { removed.push(b.id); b.children.forEach(collect); };
    collect(found.block);
    found.siblings.splice(found.index, 1);
    // Removing a nested block invalidates its container's cached raw; a container
    // emptied by the removal is itself removed (an empty list would render blank).
    pruneOrDirty(doc, found.siblings);
  }
  return { ids: blockIds, removed };
}

// Does any block owning `siblings` (walking up to the document root) have an id
// in `set`? I.e. is a block found in `siblings` a descendant of a block in `set`.
function hasAncestorIn(doc: MutDoc, siblings: MutBlock[], set: Set<string>): boolean {
  let cur = siblings;
  for (;;) {
    const owner = ownerOf(doc, cur);
    if (!owner) return false;
    if (set.has(owner.id)) return true;
    const f = locate(doc, owner.id);
    if (!f) return false;
    cur = f.siblings;
  }
}

// After removing from `siblings`: if that list is now empty, remove the empty
// container from its own parent (recursing); otherwise mark it dirty so it
// re-renders from its remaining children.
function pruneOrDirty(doc: MutDoc, siblings: MutBlock[]): void {
  const owner = ownerOf(doc, siblings);
  if (!owner) return; // top-level list: renderDoc renders it directly
  if (owner.children.length === 0) {
    const f = locate(doc, owner.id);
    if (f) { f.siblings.splice(f.index, 1); pruneOrDirty(doc, f.siblings); }
  } else {
    markChildrenChanged(owner);
  }
}

export function opSplit(doc: MutDoc, blockId: string, at: number[], opIndex: number, expect?: Expect): { ids: string[] } {
  const found = locate(doc, blockId);
  if (!found) throw new MutationError("block_missing", `block ${blockId} not found`, { op_index: opIndex, block: blockId });
  checkContentHash(found.block, expect, opIndex);
  checkParentChildrenHash(found.siblings, expect, opIndex); // §1.2: its current parent
  const raw = found.block.raw;
  // `at` are UTF-8 byte offsets into the raw (spec/mutate §2.5) — the same
  // language-neutral unit every persisted span uses. A JavaScript string slices
  // at UTF-16 code units, so convert each cut first; an offset inside a
  // multi-byte sequence rounds down to that character's start, one past the end
  // clamps (core/utf8.ts).
  const cuts = [0, ...at.map((b) => codeUnitIndexOf(raw, b)), raw.length].sort((a, b) => a - b);
  const pieces: string[] = [];
  for (let i = 1; i < cuts.length; i++) pieces.push(raw.slice(cuts[i - 1]!, cuts[i]!));
  const nonEmpty = trimCutEdges(pieces).filter((p) => p.trim().length > 0);
  if (nonEmpty.length < 2) throw new MutationError("type_mismatch", "split must yield ≥2 non-empty fragments");

  // First fragment carries the id (authored intent, 04 §1); rest minted.
  found.block.raw = nonEmpty[0]!;
  found.block.dirty = true;
  const sep = separatorOf(doc);
  const newBlocks: MutBlock[] = nonEmpty.slice(1).map((p) => ({
    // A piece is a slice of the block's raw: it carries the same prefixes.
    id: mintId("b"), type: found.block.type, raw: p, trivia: doc.format === "markdown" ? sep : "\n\n", attrs: { ...found.block.attrs }, children: [], dirty: true, leads: found.block.leads ?? [],
  }));
  // Seams exactly as opUpdate's extra-sibling path (spec/mutate §2.5): the
  // target's trailing trivia is the document's tiling AFTER the whole run, so it
  // moves to the last piece; at the top level every earlier piece (the first
  // included) must separate blocks — a last block's lone "\n" would otherwise
  // soft-join the pieces into one paragraph and lose the minted ids.
  const tail = found.block.trivia;
  if (found.siblings === doc.children) {
    if (!separatesBlocks(found.block.trivia, doc.format)) found.block.trivia = sep;
    for (const b of newBlocks.slice(0, -1)) if (!separatesBlocks(b.trivia, doc.format)) b.trivia = sep;
  }
  newBlocks[newBlocks.length - 1]!.trivia = tail;
  found.siblings.splice(found.index + 1, 0, ...newBlocks);
  markContainerDirty(doc, found.siblings);
  return { ids: [blockId, ...newBlocks.map((b) => b.id)] };
}

// spec/mutate §2.5 (3.5): the pieces of a split are trimmed at the CUT edges
// only — every piece but the last loses its trailing whitespace, every piece
// but the first its leading whitespace — so an offset on either side of a
// space (or inside the run, a `\n`, a hard break's `  \n`) yields the same
// pieces and no piece ends in a stray space. The raw's own start and end are
// not cut edges and stay as authored (a last piece keeps the raw's trailing
// spaces). The whitespace set is the format's trim set (`spec/format` §4.1
// step 4) — exactly what JavaScript's `trimStart`/`trimEnd` remove.
export function trimCutEdges(pieces: readonly string[]): string[] {
  const last = pieces.length - 1;
  return pieces.map((p, i) => {
    let out = p;
    if (i < last) out = out.trimEnd();
    if (i > 0) out = out.trimStart();
    return out;
  });
}

export function opMerge(doc: MutDoc, blockIds: string[], opIndex: number, separator = " ", expectPer?: Record<string, Expect>): { ids: string[]; mergedInto: string[] } {
  if (blockIds.length < 2) throw new MutationError("not_contiguous", "merge requires ≥2 blocks");
  const located = blockIds.map((id) => {
    const f = locate(doc, id);
    if (!f) throw new MutationError("block_missing", `block ${id} not found`, { op_index: opIndex, block: id });
    return f;
  });
  const siblings = located[0]!.siblings;
  const type = located[0]!.block.type;
  const indices = located.map((l) => l.index).sort((a, b) => a - b);
  for (let i = 0; i < located.length; i++) {
    if (located[i]!.siblings !== siblings) throw new MutationError("not_contiguous", "merge blocks must share a parent", { op_index: opIndex });
    if (located[i]!.block.type !== type) throw new MutationError("type_mismatch", "merge blocks must share a type", { op_index: opIndex });
    const e = expectPer?.[blockIds[i]!];
    if (e) {
      checkContentHash(located[i]!.block, e, opIndex);
      checkParentChildrenHash(located[i]!.siblings, e, opIndex); // §1.2: its current parent
    }
  }
  for (let i = 1; i < indices.length; i++) if (indices[i]! !== indices[i - 1]! + 1) throw new MutationError("not_contiguous", "merge blocks must be contiguous", { op_index: opIndex });

  const ordered = indices.map((i) => siblings[i]!);
  const first = ordered[0]!;
  first.raw = ordered.map((b) => b.raw).join(separator);
  first.dirty = true;
  const mergedInto = ordered.slice(1).map((b) => b.id);
  // remove the others (highest index first)
  for (let i = indices.length - 1; i >= 1; i--) siblings.splice(indices[i]!, 1);
  return { ids: [first.id], mergedInto };
}
