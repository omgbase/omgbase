import type { Store } from "../core/store/store.js";
import { docPropertiesMerged } from "../core/store/properties.js";
import { textSearch } from "./text.js";
import { requireSemantic } from "../core/capabilities/registry.js";

// Hybrid retrieval & ranking (spec/search §4). Reciprocal-rank fusion of the
// FTS and vector rankers, then explainable multiplicative boosts. Every hit
// carries its evidence (ranks, cosine, boost breakdown). No learned ranker
// (ADR-009). Since search 3.1 a candidate block with no vector of its own
// takes its document's vector rank and cosine (`vectorFrom: "document"`), the
// title boost reads the computed `_title` as well as the frontmatter `title`,
// and a block whose normalized text equals the normalized query earns `exact`.

const RRF_K = 60;

export interface Boosts {
  title?: number;
  heading?: number;
  path?: number;
  layer?: number;
  recency?: number;
  /** ×2.0 when the block's normalized text equals the normalized query (search 3.1). */
  exact?: number;
}

export interface HybridHit {
  blockId: string;
  docId: string;
  path: string;
  score: number;
  evidence: {
    ftsRank?: number;
    vectorRank?: number;
    cosine?: number;
    /** `"document"` when `vectorRank`/`cosine` are the block's document's (search 3.1, §4 step 2). */
    vectorFrom?: "document";
    rrf: number;
    boosts: Boosts;
  };
}

export interface HybridInput {
  repoId: string;
  /** FTS query string (optional). */
  text?: string;
  /** query vector + model for the vector ranker (optional). */
  vector?: { model: string; vec: Float32Array };
  /** raw terms for boost matching (title/heading/path). */
  terms?: string[];
  limit?: number;
}

const LAYER_BOOST: Record<string, number> = { canon: 1.3, working: 1.15, proposed: 1.0, draft: 0.85 };
const EXACT_BOOST = 2.0;

/** §4 step 4 (3.1): trim, lower-case, collapse every whitespace run (`\s+`) to one space. */
export function normalizeExact(s: string): string {
  return s.toLowerCase().split(/\s+/).filter(Boolean).join(" ");
}

function computeBoosts(store: Store, docId: string, blockId: string, blockText: string, terms: string[], exactQuery: string): Boosts {
  const boosts: Boosts = {};
  const doc = store.db.prepare("SELECT path FROM docs WHERE doc_id = ?").get(docId) as { path: string } | undefined;
  if (!doc) return boosts;
  const fm = docPropertiesMerged(store.db, docId);
  const lowerTerms = terms.map((t) => t.toLowerCase()).filter(Boolean);

  // title match (3.1): the merged frontmatter `title` (stringified) or the
  // computed `_title` (the first H1, spec/properties §3.3) contains a term.
  const titles = [String(fm.title ?? ""), typeof fm._title === "string" ? fm._title : ""]
    .map((t) => t.toLowerCase())
    .filter(Boolean);
  if (titles.some((title) => lowerTerms.some((t) => title.includes(t)))) boosts.title = 1.25;

  // heading-chain match: any ancestor section heading contains a term
  const headings = store.db.prepare(
    `SELECT hb.text FROM sections s JOIN blocks hb ON hb.block_id = s.heading_block
     JOIN blocks b ON b.doc_id = s.doc_id AND b.ordinal BETWEEN s.first_ordinal AND s.last_ordinal
     WHERE b.block_id = ?`,
  ).all(blockId) as { text: string }[];
  if (headings.some((h) => lowerTerms.some((t) => h.text.toLowerCase().includes(t)))) boosts.heading = 1.15;

  // path segment match
  if (lowerTerms.some((t) => doc.path.toLowerCase().includes(t))) boosts.path = 1.1;

  // epistemic layer
  const layer = String(fm.layer ?? "");
  const layerBoost = LAYER_BOOST[layer];
  if (layerBoost !== undefined && layerBoost !== 1.0) boosts.layer = layerBoost;

  // exact match (3.1): the block's normalized text is the normalized query
  if (exactQuery !== "" && normalizeExact(blockText) === exactQuery) boosts.exact = EXACT_BOOST;

  return boosts;
}

function applyBoosts(base: number, b: Boosts): number {
  return base * (b.title ?? 1) * (b.heading ?? 1) * (b.path ?? 1) * (b.layer ?? 1) * (b.recency ?? 1) * (b.exact ?? 1);
}

/** Hybrid search: RRF-fuse FTS + vector rankings, then multiplicative boosts. */
export function hybridSearch(store: Store, input: HybridInput): HybridHit[] {
  const limit = input.limit ?? 50;
  const terms = input.terms ?? (input.text ? input.text.split(/\s+/).filter(Boolean) : []);
  const exactQuery = input.text ? normalizeExact(input.text) : "";

  const ftsRanks = new Map<string, number>();
  if (input.text) {
    textSearch(store, input.repoId, input.text, { limit: 200 }).hits.forEach((h, i) => {
      if (!ftsRanks.has(h._id)) ftsRanks.set(h._id, i + 1);
    });
  }

  const vecRanks = new Map<string, number>();
  const cosineByBlock = new Map<string, number>();
  /** Every block with a vector of its own under the model (ranked or not). */
  const ownVector = new Set<string>();
  /** The document-vector ranking (§4 step 2, 3.1): doc id → 1-based rank + cosine. */
  const docRanks = new Map<string, { rank: number; cosine: number }>();
  if (input.vector) {
    // The vector leg is the semantic capability's (`SemanticProvider.vectorSearch`,
    // README §6): a caller that supplies a query vector on a store without the
    // module gets `capability_unavailable { semantic, disabled }`; with no
    // vector the ranker is FTS-only on every composition (resolution 13).
    // First occurrence wins, exactly as for FTS (spec/search §4). Since search
    // 1.1 vectorSearch yields one candidate per block, so this is a no-op guard.
    // The search is unlimited so the hits beyond the 200th still say which
    // blocks HAVE a vector (they keep no rank and take no fallback).
    const semantic = requireSemantic(store.db);
    semantic.vectorSearch(input.repoId, input.vector.model, input.vector.vec, { limit: Infinity }).forEach((h, i) => {
      ownVector.add(h.blockId);
      if (i >= 200 || vecRanks.has(h.blockId)) return;
      vecRanks.set(h.blockId, i + 1);
      cosineByBlock.set(h.blockId, h.cosine);
    });
    semantic.docVectorSearch(input.repoId, input.vector.model, input.vector.vec, { limit: 200 }).forEach((h, i) => {
      if (!docRanks.has(h.docId)) docRanks.set(h.docId, { rank: i + 1, cosine: h.cosine });
    });
  }

  // Union of candidate block ids (the document fallback adds none).
  const candidates = new Set<string>([...ftsRanks.keys(), ...vecRanks.keys()]);
  const meta = store.db.prepare("SELECT doc_id, text, (SELECT path FROM docs WHERE doc_id = blocks.doc_id) AS path FROM blocks WHERE block_id = ?");

  const hits: HybridHit[] = [];
  for (const blockId of candidates) {
    const m = meta.get(blockId) as { doc_id: string; text: string; path: string } | undefined;
    if (!m) continue;
    const fr = ftsRanks.get(blockId);
    let vr = vecRanks.get(blockId);
    let cos = cosineByBlock.get(blockId);
    let fromDocument = false;
    if (vr === undefined && input.vector && !ownVector.has(blockId)) {
      // No vector of its own (not embeddable, or no row for the current
      // context under this model): the block takes its document's rank.
      const d = docRanks.get(m.doc_id);
      if (d) {
        vr = d.rank;
        cos = d.cosine;
        fromDocument = true;
      }
    }
    const rrf = (fr ? 1 / (RRF_K + fr) : 0) + (vr ? 1 / (RRF_K + vr) : 0);
    const boosts = computeBoosts(store, m.doc_id, blockId, m.text, terms, exactQuery);
    const evidence: HybridHit["evidence"] = { rrf, boosts };
    if (fr !== undefined) evidence.ftsRank = fr;
    if (vr !== undefined) {
      evidence.vectorRank = vr;
      if (cos !== undefined) evidence.cosine = cos;
      if (fromDocument) evidence.vectorFrom = "document";
    }
    hits.push({ blockId, docId: m.doc_id, path: m.path, score: applyBoosts(rrf, boosts), evidence });
  }

  hits.sort((a, b) => b.score - a.score || (a.blockId < b.blockId ? -1 : 1));
  return hits.slice(0, limit);
}
