import type { Store } from "../core/store/store.js";
import { sanitizeFtsQuery } from "./fts-query.js";

// text mode query surface (07 task 1.8). Full-text search over block text via
// FTS5, ranked by bm25. Index maintenance lives in core/store/fts.ts and runs
// in the commit transaction; this module only reads.

// A hit is the block row under the surface's row rule (spec/surface §1.2, 5.0;
// spec/search §1.3): `id` the block, `doc_id` its document, `path` the
// document's path (the storage form here; surface-paths.ts roots it).
export interface TextHit {
  _id: string;
  _doc_id: string;
  _path: string;
  _type: string;
  _text: string;
  score: number; // higher is better (negated bm25)
}

export interface TextSearchResult {
  hits: TextHit[];
  truncated: boolean;
}

export function textSearch(
  store: Store,
  repoId: string,
  queryStr: string,
  opts: { limit?: number; within?: ReadonlySet<string> } = {},
): TextSearchResult {
  const limit = opts.limit ?? 50;
  const match = sanitizeFtsQuery(queryStr);
  if (match === "") return { hits: [], truncated: false };
  // `within` (spec/search §4, 3.4): the hits are the best `limit` among the
  // documents in scope — the bm25 order is read whole (a row's score does not
  // depend on the scope) and the scope applied before the cap, never after.
  const scoped = opts.within;
  const all = store.db
    .prepare(
      `SELECT b.block_id AS "_id", b.doc_id AS _doc_id, d.path AS "_path", b.type AS _type,
              b.text AS _text, bm25(blocks_fts) AS score
       FROM blocks_fts
       JOIN blocks b ON b.rowid = blocks_fts.rowid
       JOIN docs d ON d.doc_id = b.doc_id
       WHERE blocks_fts MATCH ? AND b.repo_id = ? AND b.deleted_at IS NULL
       ORDER BY score
       LIMIT ?`,
    )
    .all(match, repoId, scoped ? -1 : limit + 1) as (TextHit & { score: number })[];
  const rows = scoped ? all.filter((r) => scoped.has(r._doc_id)) : all;

  const truncated = rows.length > limit;
  const hits = rows.slice(0, limit).map((r) => ({ ...r, score: -r.score }));
  return { hits, truncated };
}
