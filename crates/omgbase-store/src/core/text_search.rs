//! `spec/search` §1.3 `text_search`: the FTS5 index over the live leaves is
//! current state (search 1.2), so the text search is the core's — and so is
//! the §4 fusion (`fuse_and_boost`, `resolve`) over an FTS ranking and a
//! vector ranking **handed in**: the core never reads a vector; the semantic
//! extension (`semantic::search`) computes the vector half through its own
//! cache and calls down here, and `blocks_resolve` without a provider is
//! this module alone. The embedding half of the search module is
//! `semantic::search`, which re-exports these names under their old path.

use std::collections::{HashMap, HashSet};

use omgbase_search::{
    BoostFacts, Boosts, DocumentSignal, Evidence, HYBRID_PASS_LIMIT, RESOLVE_DEFAULT_LIMIT,
    VectorRanking, apply_boosts, compute_boosts, default_terms, document_boosts, document_score,
    fuse, locator, lower_terms, normalize_exact, preview, property_to_string, sanitize_fts_query,
    split_ws,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value as Json;

use crate::Store;
use crate::core::properties;
use crate::core::semantic_shapes::{HybridHit, ResolveDocHit, ResolveHit};
use crate::error::Result;

/// §1.3 / §4: the default `limit`.
pub const DEFAULT_LIMIT: usize = 50;

// ---- text search (§1.3) --------------------------------------------------------------

/// One `text_search` hit; `score = −bm25` (higher is better). On the wire
/// (`blocks_search`) it is the block row under its engine names — `{ _id,
/// _doc_id, _path, _type, _text, score }` (`spec/surface` §1.2, 5.0).
#[derive(Clone, Debug, PartialEq)]
pub struct TextHit {
    pub block_id: String,
    pub doc_id: String,
    pub path: String,
    pub block_type: String,
    pub text: String,
    pub score: f64,
}

/// `text_search`'s result.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct TextSearchResult {
    pub hits: Vec<TextHit>,
    /// More than `limit` blocks matched.
    pub truncated: bool,
}

/// §1.3: the live blocks of the repo whose FTS row matches the sanitized
/// query, by `bm25(blocks_fts)` ascending, limited; no hits when the query
/// sanitizes to nothing.
pub fn text_search(
    conn: &Connection,
    repo_id: &str,
    query: &str,
    limit: usize,
) -> Result<TextSearchResult> {
    text_search_within(conn, repo_id, query, limit, None)
}

/// [`text_search`] among the documents in scope (§4 `within`, 3.4): the hits
/// are the best `limit` of `within`'s documents — the bm25 order is read
/// whole (a row's score does not depend on the scope) and the scope applied
/// before the cap, never after. `None` is the whole repository.
pub fn text_search_within(
    conn: &Connection,
    repo_id: &str,
    query: &str,
    limit: usize,
    within: Option<&HashSet<String>>,
) -> Result<TextSearchResult> {
    let m = sanitize_fts_query(query);
    if m.is_empty() {
        return Ok(TextSearchResult::default());
    }
    let mut stmt = conn.prepare_cached(
        "SELECT b.block_id, b.doc_id, d.path, b.type, b.text, bm25(blocks_fts) AS score
         FROM blocks_fts
         JOIN blocks b ON b.rowid = blocks_fts.rowid
         JOIN docs d ON d.doc_id = b.doc_id
         WHERE blocks_fts MATCH ?1 AND b.repo_id = ?2 AND b.deleted_at IS NULL
         ORDER BY score
         LIMIT ?3",
    )?;
    let cap: i64 = match within {
        Some(_) => -1,
        None => i64::try_from(limit.saturating_add(1)).unwrap_or(i64::MAX),
    };
    let rows = stmt.query_map(params![m, repo_id, cap], |r| {
        Ok(TextHit {
            block_id: r.get(0)?,
            doc_id: r.get(1)?,
            path: r.get(2)?,
            block_type: r.get(3)?,
            text: r.get(4)?,
            score: -r.get::<_, f64>(5)?,
        })
    })?;
    let mut hits = rows.collect::<std::result::Result<Vec<_>, _>>()?;
    if let Some(within) = within {
        hits.retain(|h| within.contains(&h.doc_id));
    }
    let truncated = hits.len() > limit;
    hits.truncate(limit);
    Ok(TextSearchResult { hits, truncated })
}

// ---- fusion and resolve (§4) — the FTS half ---------------------------------------------

/// §4 step 4's document-level facts (title, computed title, layer, path):
/// what [`document_boosts`] reads.
fn doc_boost_facts(conn: &Connection, doc_id: &str, path: &str) -> Result<BoostFacts> {
    let props = omgbase_properties::merged(&properties::read_doc_properties(conn, doc_id)?);
    Ok(BoostFacts {
        title: property_to_string(props.get("title")),
        computed_title: match props.get("_title") {
            Some(Json::String(t)) => t.clone(),
            _ => String::new(),
        },
        layer: property_to_string(props.get("layer")),
        path: path.to_owned(),
        headings: Vec::new(),
        text: String::new(),
    })
}

/// §4 step 4's facts for one block.
fn boost_facts(
    conn: &Connection,
    doc_id: &str,
    block_id: &str,
    path: &str,
    text: String,
) -> Result<BoostFacts> {
    let headings: Vec<String> = {
        let mut stmt = conn.prepare_cached(
            "SELECT hb.text FROM sections s JOIN blocks hb ON hb.block_id = s.heading_block
             JOIN blocks b ON b.doc_id = s.doc_id AND b.ordinal BETWEEN s.first_ordinal AND s.last_ordinal
             WHERE b.block_id = ?1",
        )?;
        let it = stmt.query_map(params![block_id], |r| r.get(0))?;
        it.collect::<std::result::Result<Vec<_>, _>>()?
    };
    Ok(BoostFacts {
        headings,
        text,
        ..doc_boost_facts(conn, doc_id, path)?
    })
}

/// §4: RRF-fuse the FTS ranking of `text` (capped at 200) with the vector
/// ranking — block hits in rank order (already capped by whoever scored
/// them), the blocks that have a vector of their own, and the document ranks
/// a vector-less block falls back to (3.1) — drop candidates whose block no
/// longer exists, apply the boosts (`terms`, default `text` split on
/// whitespace; `exact` against `text`), sort by score then `block_id`, limit.
/// `within` (3.4) is the scope of the FTS pass; the vector ranking handed in
/// was computed under the same scope by whoever scored it.
/// The core's half of `hybrid_search`: it reads no vector.
pub fn fuse_and_boost(
    conn: &Connection,
    repo_id: &str,
    text: Option<&str>,
    vectors: &VectorRanking,
    terms: Option<&[String]>,
    limit: usize,
    within: Option<&HashSet<String>>,
) -> Result<Vec<HybridHit>> {
    let terms = lower_terms(&terms.map_or_else(|| default_terms(text), <[String]>::to_vec));
    let exact_query = text.map(normalize_exact).unwrap_or_default();
    let fts_ids: Vec<String> = match text.filter(|t| !t.is_empty()) {
        Some(text) => text_search_within(conn, repo_id, text, HYBRID_PASS_LIMIT, within)?
            .hits
            .into_iter()
            .map(|h| h.block_id)
            .collect(),
        None => Vec::new(),
    };
    let mut meta = conn.prepare_cached(
        "SELECT doc_id, (SELECT path FROM docs WHERE doc_id = blocks.doc_id), text FROM blocks WHERE block_id = ?1",
    )?;
    let mut hits = Vec::new();
    for mut c in fuse(&fts_ids, &vectors.blocks) {
        let m: Option<(String, Option<String>, String)> = meta
            .query_row(params![c.block_id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .optional()?;
        let Some((doc_id, path, block_text)) = m else {
            continue;
        };
        vectors.document_fallback(&mut c, &doc_id);
        let path = path.unwrap_or_default();
        let facts = boost_facts(conn, &doc_id, &c.block_id, &path, block_text)?;
        let boosts = compute_boosts(&facts, &terms, &exact_query);
        let evidence = Evidence {
            fts_rank: c.fts_rank,
            vector_rank: c.vector_rank,
            cosine: c.cosine,
            vector_from: c.vector_from,
            rrf: c.rrf,
            boosts,
        };
        hits.push(HybridHit {
            block_id: c.block_id,
            doc_id,
            path,
            score: apply_boosts(c.rrf, &boosts),
            evidence,
        });
    }
    omgbase_search::sort_by_score(&mut hits, |h| h.score, |h| &h.block_id);
    hits.truncate(limit);
    Ok(hits)
}

/// §4 `resolve`: [`fuse_and_boost`] over `query` and the vector ranking
/// handed in (empty for the FTS-only form), limit default 10, reshaped to
/// `{ _id, locator, preview, evidence }` (`id` is the block's `_id` on the
/// wire — `spec/surface` §1.2, 5.0; the role keys stay bare).
pub fn resolve(
    conn: &Connection,
    repo_id: &str,
    query: &str,
    vectors: &VectorRanking,
    limit: Option<usize>,
    within: Option<&HashSet<String>>,
) -> Result<Vec<ResolveHit>> {
    let hits = fuse_and_boost(
        conn,
        repo_id,
        Some(query),
        vectors,
        None,
        limit.unwrap_or(RESOLVE_DEFAULT_LIMIT),
        within,
    )?;
    hits.into_iter()
        .map(|h| resolve_hit(conn, h.block_id, h.evidence))
        .collect()
}

/// A block and its evidence reshaped to `{ _id, locator, preview, evidence }` (§4).
fn resolve_hit(conn: &Connection, block_id: String, evidence: Evidence) -> Result<ResolveHit> {
    let mut row = conn.prepare_cached(
        "SELECT d.path, b.ordinal, b.type, b.text FROM blocks b JOIN docs d ON d.doc_id = b.doc_id
         WHERE b.block_id = ?1",
    )?;
    let r: Option<(String, i64, String, String)> = row
        .query_row(params![block_id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })
        .optional()?;
    let (loc, prev) = match r {
        Some((path, ordinal, ty, text)) => (
            locator(&path, &ty, ordinal),
            preview(&text, omgbase_search::PREVIEW_WORDS),
        ),
        None => (block_id.clone(), String::new()),
    };
    Ok(ResolveHit {
        id: block_id,
        locator: loc,
        preview: prev,
        evidence,
    })
}

/// The live blocks of a document in document order — a depth-first walk of
/// the tree, siblings by `order_key` — as `(block_id, type, text, is_leaf)`.
fn blocks_in_document_order(
    conn: &Connection,
    doc_id: &str,
) -> Result<Vec<(String, String, String, bool)>> {
    let mut stmt = conn.prepare_cached(
        "SELECT block_id, parent_block, type, text FROM blocks
         WHERE doc_id = ?1 AND deleted_at IS NULL ORDER BY order_key, block_id",
    )?;
    let rows: Vec<(String, Option<String>, String, String)> = stmt
        .query_map(params![doc_id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let mut children: HashMap<Option<&str>, Vec<usize>> = HashMap::new();
    for (i, row) in rows.iter().enumerate() {
        children.entry(row.1.as_deref()).or_default().push(i);
    }
    let mut out = Vec::with_capacity(rows.len());
    // Depth-first, without recursion: the stack holds the rows still to
    // visit, the next sibling on top.
    let mut stack: Vec<usize> = children
        .get(&None)
        .map(|c| c.iter().rev().copied().collect())
        .unwrap_or_default();
    while let Some(i) = stack.pop() {
        let (id, _, ty, text) = &rows[i];
        let kids = children.get(&Some(id.as_str()));
        out.push((id.clone(), ty.clone(), text.clone(), kids.is_none()));
        if let Some(kids) = kids {
            stack.extend(kids.iter().rev().copied());
        }
    }
    Ok(out)
}

/// The representative passage of a document that entered through its vector
/// alone (§4 `resolve_docs`, 3.4): its block with the highest own-vector
/// cosine when any of its blocks has a vector; else its first non-heading
/// leaf with text in document order; else its first block. Its evidence says
/// it earned nothing in the fusion (`rrf: 0`, no boosts) and carries its own
/// cosine when it has a vector. `None` for a document with no live block.
fn representative_passage(
    conn: &Connection,
    vectors: &VectorRanking,
    doc_id: &str,
) -> Result<Option<ResolveHit>> {
    let evidence = |cosine: Option<f64>| Evidence {
        fts_rank: None,
        vector_rank: None,
        cosine,
        vector_from: None,
        rrf: 0.0,
        boosts: Boosts::default(),
    };
    // `own_vectors` is already cosine-descending, then `block_id`.
    if let Some(v) = vectors.own_vectors.iter().find(|v| v.doc_id == doc_id) {
        return resolve_hit(conn, v.block_id.clone(), evidence(Some(v.cosine))).map(Some);
    }
    let blocks = blocks_in_document_order(conn, doc_id)?;
    let pick = blocks
        .iter()
        .find(|(_, ty, text, leaf)| {
            *leaf && ty != omgbase_search::HEADING_TYPE && split_ws(text).next().is_some()
        })
        .or_else(|| blocks.first());
    match pick {
        Some((id, ..)) => resolve_hit(conn, id.clone(), evidence(None)).map(Some),
        None => Ok(None),
    }
}

/// §4 `resolve_docs` (documents first-class since 3.4): [`fuse_and_boost`]
/// over `query` and the vector ranking handed in, over the whole candidate
/// set (no limit on the hybrid pass), grouped by document; the candidates
/// are the documents owning a candidate block AND the documents of the
/// document-vector ranking. A document's score is the larger of its best
/// passage's fused score and its document-only score ([`document_score`]:
/// never the sum); sorted by score, then document id; the first `limit`
/// documents (default 10), each with its computed `_title`, merged `layer`,
/// `by` and its `document` signal.
pub fn resolve_docs(
    conn: &Connection,
    repo_id: &str,
    query: &str,
    vectors: &VectorRanking,
    limit: Option<usize>,
    within: Option<&HashSet<String>>,
) -> Result<Vec<ResolveDocHit>> {
    /// One candidate document: its winning score, which one it was, its
    /// document signal, and its `(best, more)` group among the block hits.
    struct Candidate {
        doc_id: String,
        path: String,
        score: f64,
        by: omgbase_search::RankedBy,
        document: Option<DocumentSignal>,
        group: Option<(usize, usize)>,
    }
    let terms = lower_terms(&default_terms(Some(query)));
    let hits = fuse_and_boost(
        conn,
        repo_id,
        Some(query),
        vectors,
        None,
        usize::MAX,
        within,
    )?;
    let signal = |doc_id: &str, path: &str| -> Result<Option<DocumentSignal>> {
        let Some(&(rank, cosine)) = vectors.documents.get(doc_id) else {
            return Ok(None);
        };
        let boosts = document_boosts(&doc_boost_facts(conn, doc_id, path)?, &terms);
        Ok(Some(DocumentSignal {
            rank,
            cosine,
            boosts,
        }))
    };
    let mut candidates: Vec<Candidate> = Vec::new();
    let mut seen: HashSet<&str> = HashSet::new();
    for (best, more) in omgbase_search::group_by_document(&hits, |h| &h.doc_id) {
        let h = &hits[best];
        let document = signal(&h.doc_id, &h.path)?;
        // A passage score is always a score: the `else` is unreachable.
        let Some((score, by)) = document_score(Some(h.score), document.map(|d| d.score())) else {
            continue;
        };
        seen.insert(&h.doc_id);
        candidates.push(Candidate {
            doc_id: h.doc_id.clone(),
            path: h.path.clone(),
            score,
            by,
            document,
            group: Some((best, more)),
        });
    }
    let mut doc_path = conn.prepare_cached("SELECT path FROM docs WHERE doc_id = ?1")?;
    for doc_id in vectors.documents.keys() {
        if seen.contains(doc_id.as_str()) {
            continue;
        }
        let path: String = doc_path
            .query_row(params![doc_id], |r| r.get(0))
            .optional()?
            .unwrap_or_default();
        let document = signal(doc_id, &path)?;
        if let Some((score, by)) = document_score(None, document.map(|d| d.score())) {
            candidates.push(Candidate {
                doc_id: doc_id.clone(),
                path,
                score,
                by,
                document,
                group: None,
            });
        }
    }
    omgbase_search::sort_by_score(&mut candidates, |c| c.score, |c| &c.doc_id);

    let limit = limit.unwrap_or(RESOLVE_DEFAULT_LIMIT);
    let mut out = Vec::new();
    for c in candidates {
        if out.len() >= limit {
            break;
        }
        let (best, more) = match c.group {
            Some((best, more)) => {
                let h = hits[best].clone();
                (Some(resolve_hit(conn, h.block_id, h.evidence)?), more)
            }
            None => (representative_passage(conn, vectors, &c.doc_id)?, 0),
        };
        // A document with no live block has no passage to show: not a hit.
        let Some(best) = best else {
            continue;
        };
        let props = omgbase_properties::merged(&properties::read_doc_properties(conn, &c.doc_id)?);
        let title = match props.get("_title") {
            Some(Json::String(t)) => Some(t.clone()),
            _ => None,
        };
        let layer = props.get("layer").filter(|v| !v.is_null()).cloned();
        out.push(ResolveDocHit {
            id: c.doc_id,
            path: c.path,
            title,
            layer,
            best,
            more,
            by: c.by,
            document: c.document,
        });
    }
    Ok(out)
}

impl Store {
    /// `spec/search` §1.3.
    pub fn text_search(
        &self,
        repo_id: &str,
        query: &str,
        limit: usize,
    ) -> Result<TextSearchResult> {
        text_search(&self.conn, repo_id, query, limit)
    }

    /// `spec/search` §4 `resolve`, the FTS-only form (`blocks_resolve` with
    /// no provider; `find --no-semantic`). The form with a query vector is
    /// the semantic capability's
    /// ([`SemanticProvider::resolve`](crate::core::capabilities::SemanticProvider::resolve)).
    pub fn resolve(
        &self,
        repo_id: &str,
        query: &str,
        limit: Option<usize>,
        within: Option<&HashSet<String>>,
    ) -> Result<Vec<ResolveHit>> {
        resolve(
            &self.conn,
            repo_id,
            query,
            &VectorRanking::default(),
            limit,
            within,
        )
    }

    /// `spec/search` §4 `resolve_docs` (3.2), the FTS-only form
    /// (`docs_resolve` with no provider; `find --docs --no-semantic`). The
    /// form with a query vector is the semantic capability's
    /// ([`SemanticProvider::resolve_docs`](crate::core::capabilities::SemanticProvider::resolve_docs)).
    pub fn resolve_docs(
        &self,
        repo_id: &str,
        query: &str,
        limit: Option<usize>,
        within: Option<&HashSet<String>>,
    ) -> Result<Vec<ResolveDocHit>> {
        resolve_docs(
            &self.conn,
            repo_id,
            query,
            &VectorRanking::default(),
            limit,
            within,
        )
    }
}
