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
  /** The documents in scope (spec/search §4 `within`, 3.4): when present, every
   *  ranker — FTS, block vectors, document vectors — takes its top hits among
   *  these documents only (the scope applies before each cap, not after). */
  within?: ReadonlySet<string>;
}

/** A document's signal in the document-vector ranking (§4, 3.4): its 1-based
 *  rank, its cosine, and the document-level boosts of its document-only score
 *  `1 / (60 + rank) × title × path × layer`. */
export interface DocumentSignal {
  rank: number;
  cosine: number;
  boosts: Boosts;
}

/** Everything `hybrid` computed (§4 steps 1–5), for the callers that rank more than blocks. */
export interface HybridRanking {
  /** Every candidate, scored and sorted (§4 step 5), not limited. */
  hits: HybridHit[];
  /** The document ranks (§4 step 1): doc id → rank and cosine, in rank order. */
  docRanks: Map<string, { rank: number; cosine: number }>;
  /** Every block with a vector of its own, in `vector_search` order (cosine descending, then id): its document and cosine. */
  ownVectors: { blockId: string; docId: string; cosine: number }[];
  /** The lower-cased boost terms (§4 step 4). */
  terms: string[];
}

const LAYER_BOOST: Record<string, number> = { canon: 1.3, working: 1.15, proposed: 1.0, draft: 0.85 };
const EXACT_BOOST = 2.0;

/** §4 step 4 (3.1): trim, lower-case, collapse every whitespace run (`\s+`) to one space. */
export function normalizeExact(s: string): string {
  return s.toLowerCase().split(/\s+/).filter(Boolean).join(" ");
}

/**
 * The document-level boosts (§4 step 4): **title**, **path** and **layer** —
 * the ones that are facts of the document, shared by every block of it and by
 * its document-only score (§4 `resolve_docs`, 3.4). `lowerTerms` are the
 * lower-cased boost terms.
 */
export function documentBoosts(store: Store, docId: string, lowerTerms: string[]): Boosts {
  const boosts: Boosts = {};
  const doc = store.db.prepare("SELECT path FROM docs WHERE doc_id = ?").get(docId) as { path: string } | undefined;
  if (!doc) return boosts;
  const fm = docPropertiesMerged(store.db, docId);

  // title match (3.1): the merged frontmatter `title` (stringified) or the
  // computed `_title` (the first H1, spec/properties §3.3) contains a term.
  const titles = [String(fm.title ?? ""), typeof fm._title === "string" ? fm._title : ""]
    .map((t) => t.toLowerCase())
    .filter(Boolean);
  if (titles.some((title) => lowerTerms.some((t) => title.includes(t)))) boosts.title = 1.25;

  // path segment match
  if (lowerTerms.some((t) => doc.path.toLowerCase().includes(t))) boosts.path = 1.1;

  // epistemic layer
  const layer = String(fm.layer ?? "");
  const layerBoost = LAYER_BOOST[layer];
  if (layerBoost !== undefined && layerBoost !== 1.0) boosts.layer = layerBoost;

  return boosts;
}

function computeBoosts(store: Store, docId: string, blockId: string, blockText: string, lowerTerms: string[], exactQuery: string): Boosts {
  // The document-level facts first, then the block's own; the keys are laid
  // down in §4 step 5's order (title, heading, path, layer, exact).
  const doc = documentBoosts(store, docId, lowerTerms);
  const boosts: Boosts = {};
  if (doc.title !== undefined) boosts.title = doc.title;

  // heading-chain match: any ancestor section heading contains a term
  const headings = store.db.prepare(
    `SELECT hb.text FROM sections s JOIN blocks hb ON hb.block_id = s.heading_block
     JOIN blocks b ON b.doc_id = s.doc_id AND b.ordinal BETWEEN s.first_ordinal AND s.last_ordinal
     WHERE b.block_id = ?`,
  ).all(blockId) as { text: string }[];
  if (headings.some((h) => lowerTerms.some((t) => h.text.toLowerCase().includes(t)))) boosts.heading = 1.15;
  if (doc.path !== undefined) boosts.path = doc.path;
  if (doc.layer !== undefined) boosts.layer = doc.layer;

  // exact match (3.1): the block's normalized text is the normalized query
  if (exactQuery !== "" && normalizeExact(blockText) === exactQuery) boosts.exact = EXACT_BOOST;

  return boosts;
}

/** §4 step 5: `base × title × heading × path × layer × recency × exact`, left to right. */
export function applyBoosts(base: number, b: Boosts): number {
  return base * (b.title ?? 1) * (b.heading ?? 1) * (b.path ?? 1) * (b.layer ?? 1) * (b.recency ?? 1) * (b.exact ?? 1);
}

/** §4 step 3's term for one rank: `1 / (60 + rank)`. */
export function rrfTerm(rank: number): number {
  return 1 / (RRF_K + rank);
}

/** Hybrid search: RRF-fuse FTS + vector rankings, then multiplicative boosts. */
export function hybridSearch(store: Store, input: HybridInput): HybridHit[] {
  return hybridRanking(store, input).hits.slice(0, input.limit ?? 50);
}

/** `hybrid` without its limit, with the rankings it was computed from (§4 steps 1–5). */
export function hybridRanking(store: Store, input: HybridInput): HybridRanking {
  const terms = (input.terms ?? (input.text ? input.text.split(/\s+/).filter(Boolean) : [])).map((t) => t.toLowerCase()).filter(Boolean);
  const exactQuery = input.text ? normalizeExact(input.text) : "";
  const scope = input.within !== undefined ? { within: input.within } : {};

  const ftsRanks = new Map<string, number>();
  if (input.text) {
    textSearch(store, input.repoId, input.text, { limit: 200, ...scope }).hits.forEach((h, i) => {
      if (!ftsRanks.has(h._id)) ftsRanks.set(h._id, i + 1);
    });
  }

  const vecRanks = new Map<string, number>();
  const cosineByBlock = new Map<string, number>();
  /** Every block with a vector of its own under the model (ranked or not). */
  const ownVector = new Set<string>();
  const ownVectors: HybridRanking["ownVectors"] = [];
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
    semantic.vectorSearch(input.repoId, input.vector.model, input.vector.vec, { limit: Infinity, ...scope }).forEach((h, i) => {
      if (!ownVector.has(h.blockId)) ownVectors.push({ blockId: h.blockId, docId: h.docId, cosine: h.cosine });
      ownVector.add(h.blockId);
      if (i >= 200 || vecRanks.has(h.blockId)) return;
      vecRanks.set(h.blockId, i + 1);
      cosineByBlock.set(h.blockId, h.cosine);
    });
    semantic.docVectorSearch(input.repoId, input.vector.model, input.vector.vec, { limit: 200, ...scope }).forEach((h, i) => {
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
    if (vr === undefined && input.vector) {
      // No vector RANK of its own — it has no vector (not embeddable, or no
      // row for the current context under this model) or, since 3.5, its
      // vector is beyond the 200 nearest: the block takes its document's
      // rank. A weak passage must not score worse than an unembeddable one.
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
  return { hits, docRanks, ownVectors, terms };
}
