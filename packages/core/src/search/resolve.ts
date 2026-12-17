import type { Store } from "../core/store/store.js";
import { docPropertiesMerged } from "../core/store/properties.js";
import { applyBoosts, documentBoosts, hybridRanking, hybridSearch, rrfTerm, type DocumentSignal, type HybridHit, type HybridInput, type HybridRanking } from "./rrf.js";

// resolve (05 §7, 06 §3): hybrid search specialized for "give me the ID of the
// thing I mean".

/** A resolve hit (spec/search §4): the block's `_id` (spec/surface §1.2, 5.0),
 *  its `locator`, a `preview` and the fusion `evidence`. */
export interface ResolveHit {
  _id: string;
  locator: string;
  preview: string;
  evidence: unknown;
}

function locatorFor(store: Store, blockId: string): string {
  const row = store.db.prepare(
    "SELECT d.path AS path, b.ordinal AS ordinal, b.type AS type FROM blocks b JOIN docs d ON d.doc_id = b.doc_id WHERE b.block_id = ?",
  ).get(blockId) as { path: string; ordinal: number; type: string } | undefined;
  if (!row) return blockId;
  return `${row.path}#${row.type}[${row.ordinal}]`;
}
function previewFor(store: Store, blockId: string, words = 12): string {
  const row = store.db.prepare("SELECT text FROM blocks WHERE block_id = ?").get(blockId) as { text: string } | undefined;
  if (!row) return "";
  const w = row.text.split(/\s+/).filter(Boolean);
  return w.length <= words ? w.join(" ") : w.slice(0, words).join(" ") + "…";
}

export interface ResolveInput {
  repoId: string;
  query: string;
  vector?: { model: string; vec: Float32Array };
  limit?: number;
  /** The documents in scope (spec/search §4 `within`, 3.4); absent ⇒ the whole repository. */
  within?: ReadonlySet<string>;
}

function hybridInput(input: ResolveInput): HybridInput {
  const hi: HybridInput = { repoId: input.repoId, text: input.query };
  if (input.vector) hi.vector = input.vector;
  if (input.within) hi.within = input.within;
  return hi;
}

/** resolve: ranked candidates for the thing the caller means. */
export function resolve(store: Store, input: ResolveInput): ResolveHit[] {
  const hits = hybridSearch(store, { ...hybridInput(input), limit: input.limit ?? 10 });
  return hits.map((h) => ({ _id: h.blockId, locator: locatorFor(store, h.blockId), preview: previewFor(store, h.blockId), evidence: h.evidence }));
}

/**
 * A `resolve_docs` hit (spec/search §4; `by`/`document` since 3.4): the
 * document's `_id`, `_path`, computed `_title` (null when none) and authored
 * `layer` (absent when none); `best`, a passage of it as a resolve hit; `more`,
 * how many other blocks of it are candidates; `by`, which of its two scores
 * ranked it — `"passage"` (the fused score of `best`, which `best.evidence`
 * explains) or `"document"` (its document-only score, which `document`
 * explains: `best` is then only a representative passage); and `document`, its
 * signal in the document-vector ranking, present whenever it has one.
 */
export interface ResolveDocHit {
  _id: string;
  _path: string;
  _title: string | null;
  layer?: unknown;
  best: ResolveHit;
  more: number;
  by: "passage" | "document";
  document?: DocumentSignal;
}

/**
 * The live blocks of a document in document order (a depth-first walk of the
 * tree, siblings by `order_key`), each with whether it is a leaf.
 */
function blocksInDocumentOrder(store: Store, docId: string): { block_id: string; type: string; text: string; leaf: boolean }[] {
  const rows = store.db
    .prepare("SELECT block_id, parent_block, type, text FROM blocks WHERE doc_id = ? AND deleted_at IS NULL ORDER BY order_key, block_id")
    .all(docId) as { block_id: string; parent_block: string | null; type: string; text: string }[];
  const children = new Map<string | null, typeof rows>();
  for (const r of rows) (children.get(r.parent_block) ?? children.set(r.parent_block, []).get(r.parent_block)!).push(r);
  const out: { block_id: string; type: string; text: string; leaf: boolean }[] = [];
  const walk = (parent: string | null): void => {
    for (const r of children.get(parent) ?? []) {
      out.push({ block_id: r.block_id, type: r.type, text: r.text, leaf: !children.has(r.block_id) });
      walk(r.block_id);
    }
  };
  walk(null);
  return out;
}

/**
 * The representative passage of a document that entered through its vector
 * alone (§4 `resolve_docs`, 3.4): its block with the highest own-vector cosine
 * when any of its blocks has a vector; else its first non-heading leaf with
 * text in document order; else its first block. Its evidence says it earned
 * nothing in the fusion (`rrf: 0`, no boosts) and carries its own cosine when
 * it has a vector. Null for a document with no live block.
 */
function representativePassage(store: Store, docId: string, ownVectors: HybridRanking["ownVectors"]): ResolveHit | null {
  const own = ownVectors.find((v) => v.docId === docId); // already cosine-descending, then id
  const hit = (blockId: string, cosine?: number): ResolveHit => ({
    _id: blockId,
    locator: locatorFor(store, blockId),
    preview: previewFor(store, blockId),
    evidence: { rrf: 0, boosts: {}, ...(cosine !== undefined ? { cosine } : {}) } satisfies HybridHit["evidence"],
  });
  if (own) return hit(own.blockId, own.cosine);
  const blocks = blocksInDocumentOrder(store, docId);
  const pick = blocks.find((b) => b.leaf && b.type !== "heading" && /\S/.test(b.text)) ?? blocks[0];
  return pick ? hit(pick.block_id) : null;
}

/**
 * resolve_docs (spec/search §4; documents first-class since 3.4). Candidates
 * are the documents owning a `hybrid` candidate block and the documents of the
 * document-vector ranking. A document's score is the LARGER of its best
 * passage's fused score and its document-only score `1 / (60 + doc_rank) ×
 * title × path × layer` — never the sum: a passage with no vector of its own
 * already borrows the document's rank, and the two are the same vector. Sorted
 * by score descending, then document id; `limit` (default 10) counts documents.
 */
export function resolveDocs(store: Store, input: ResolveInput): ResolveDocHit[] {
  const limit = input.limit ?? 10;
  const ranking = hybridRanking(store, hybridInput(input));
  const groups = new Map<string, { best: HybridHit; more: number }>();
  for (const h of ranking.hits) {
    const g = groups.get(h.docId);
    if (g) g.more++;
    else groups.set(h.docId, { best: h, more: 0 });
  }
  const candidates: { docId: string; score: number; by: "passage" | "document"; document?: DocumentSignal }[] = [];
  for (const docId of new Set([...groups.keys(), ...ranking.docRanks.keys()])) {
    const passage = groups.get(docId)?.best.score;
    const rank = ranking.docRanks.get(docId);
    const document: DocumentSignal | undefined = rank ? { rank: rank.rank, cosine: rank.cosine, boosts: documentBoosts(store, docId, ranking.terms) } : undefined;
    const documentScore = document ? applyBoosts(rrfTerm(document.rank), document.boosts) : undefined;
    // The passage wins a tie: its evidence is the more specific explanation.
    const by = passage !== undefined && (documentScore === undefined || passage >= documentScore) ? "passage" : "document";
    candidates.push({ docId, score: by === "passage" ? passage! : documentScore!, by, ...(document ? { document } : {}) });
  }
  candidates.sort((a, b) => b.score - a.score || (a.docId < b.docId ? -1 : 1));

  const pathOf = store.db.prepare("SELECT path FROM docs WHERE doc_id = ?");
  const out: ResolveDocHit[] = [];
  for (const c of candidates) {
    if (out.length >= limit) break;
    const g = groups.get(c.docId);
    const best = g
      ? { _id: g.best.blockId, locator: locatorFor(store, g.best.blockId), preview: previewFor(store, g.best.blockId), evidence: g.best.evidence }
      : representativePassage(store, c.docId, ranking.ownVectors);
    if (!best) continue; // a document with no live block has no passage to show: not a hit
    const props = docPropertiesMerged(store.db, c.docId);
    const layer = props.layer;
    out.push({
      _id: c.docId,
      _path: g ? g.best.path : ((pathOf.get(c.docId) as { path: string } | undefined)?.path ?? ""),
      _title: typeof props._title === "string" ? props._title : null,
      ...(layer !== undefined && layer !== null ? { layer } : {}),
      best,
      more: g ? g.more : 0,
      by: c.by,
      ...(c.document ? { document: c.document } : {}),
    });
  }
  return out;
}
