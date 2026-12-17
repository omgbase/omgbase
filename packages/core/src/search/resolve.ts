import type { Store } from "../core/store/store.js";
import { docPropertiesMerged } from "../core/store/properties.js";
import { hybridSearch, type HybridHit, type HybridInput } from "./rrf.js";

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
}

/** resolve: ranked candidates for the thing the caller means. */
export function resolve(store: Store, input: ResolveInput): ResolveHit[] {
  const hi: HybridInput = { repoId: input.repoId, text: input.query, limit: input.limit ?? 10 };
  if (input.vector) hi.vector = input.vector;
  const hits = hybridSearch(store, hi);
  return hits.map((h) => ({ _id: h.blockId, locator: locatorFor(store, h.blockId), preview: previewFor(store, h.blockId), evidence: h.evidence }));
}

/** A `resolve_docs` hit (spec/search §4, 3.2): the document's `_id`, `_path`,
 *  computed `_title` (null when none) and authored `layer` (absent when none),
 *  its best block as a resolve hit, and how many other blocks of it matched. */
export interface ResolveDocHit {
  _id: string;
  _path: string;
  _title: string | null;
  layer?: unknown;
  best: ResolveHit;
  more: number;
}

/**
 * resolve_docs (spec/search §4, 3.2): `hybrid` over the whole candidate set,
 * grouped by document. A document's best block is its first hit in the sorted
 * candidates (so its score is its best passage's, and the documents keep the
 * hybrid order and tie rule); `more` counts its other candidates; `limit`
 * (default 10) counts documents.
 */
export function resolveDocs(store: Store, input: ResolveInput): ResolveDocHit[] {
  const limit = input.limit ?? 10;
  const hi: HybridInput = { repoId: input.repoId, text: input.query, limit: Infinity };
  if (input.vector) hi.vector = input.vector;
  const groups = new Map<string, { best: HybridHit; more: number }>();
  for (const h of hybridSearch(store, hi)) {
    const g = groups.get(h.docId);
    if (g) g.more++;
    else groups.set(h.docId, { best: h, more: 0 });
  }
  const out: ResolveDocHit[] = [];
  for (const [docId, { best, more }] of groups) {
    if (out.length >= limit) break;
    const props = docPropertiesMerged(store.db, docId);
    const layer = props.layer;
    out.push({
      _id: docId,
      _path: best.path,
      _title: typeof props._title === "string" ? props._title : null,
      ...(layer !== undefined && layer !== null ? { layer } : {}),
      best: { _id: best.blockId, locator: locatorFor(store, best.blockId), preview: previewFor(store, best.blockId), evidence: best.evidence },
      more,
    });
  }
  return out;
}
