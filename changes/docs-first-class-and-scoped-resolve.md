---
npm:
  "@omgbase/core": minor
  omgbase: minor
crates:
  omgbase-search: minor
  omgbase-store: patch
  omgbase-surface: minor
  omgbase: minor
---
- **`docs_resolve` finds a document through its document vector, not only through its blocks** (`spec/search` 3.4 §4). The documents of the document-vector ranking are candidates in their own right, scored `1 / (60 + doc_rank)` × the title, path and layer boosts; a document takes the larger of that and its best passage's fused score — never the sum, since a block without a vector already borrows the document's rank. Before, a short note whose `semantic()` score was the highest in the repository could be absent from `docs_resolve` for the same query, because no single block of it held every query term. Each hit now says which score ranked it — `by: "passage" | "document"` — and carries `document { rank, cosine, boosts }` when it has a document vector in the ranks; for a document that entered only through its vector, `best` is a representative passage whose evidence is `{ rrf: 0, boosts: {}, cosine? }`. Documents tie-break by `_id`. `blocks_resolve` is unchanged: it ranks passages and gets no document-only candidates.
- **Scoped resolve: `where`** on `blocks_resolve` and `docs_resolve`, `--where <predicate>` on `omg find` (with or without `--docs`). The value is an OQX predicate over the document, exactly as the body of `docs { where … }` — path prefix, layer, type, a project association, exclusions — evaluated by the query runner, not a second evaluator. The scope is applied before truncation: FTS, the block vectors and the document vectors each take their top 200 among the documents in scope. An invalid predicate is `filter_invalid` (message prefixed `where: `), with `data.fix` when the value merely repeats the `where` keyword; a name no document carries is refused rather than hinted.
- Library: `@omgbase/core` exports `docsWhere`, `hybridRanking`, `DocumentSignal`; `ResolveInput` / `HybridInput` / `textSearch` / `vectorSearch` / `docVectorSearch` take `within`; `ResolveDocHit` gains `by` and `document`. Rust: `omgbase-search` adds `OwnVector`, `RankedBy`, `DocumentSignal`, `document_boosts`, `document_score`, and `VectorRanking::new` takes `OwnVector`s (it keeps them in `own_vectors`); `omgbase-store`'s `Store::resolve` / `resolve_docs`, the `SemanticProvider` methods of the same names and `fuse_and_boost` / `resolve` / `resolve_docs` take `within: Option<&HashSet<String>>`, `HybridQuery` gains `within`, `ResolveDocHit` gains `by` and `document`, and `text_search_within` / `vector_search_within` / `doc_vector_search_within` are new; `omgbase-surface` adds `query::docs_where`.
- `omg find --docs -v` appends `by <by>` and the document signal to its evidence line.
- Specs: search 3.4, surface 6.21, cli 5.10.
