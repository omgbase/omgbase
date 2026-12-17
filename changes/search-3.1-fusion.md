---
npm:
  "@omgbase/core": minor
crates:
  omgbase-search: minor
  omgbase-store: patch
  omgbase-surface: patch
---
Hybrid ranking (`blocks_resolve`, spec/search 3.1) no longer buries short documents:

- **Document-vector fallback.** A candidate block with no vector of its own (under the 24-token embedding threshold, or stale after a context change) now takes its document's rank and cosine from a document-vector search of the same query (limit 200), recorded as `evidence.vectorFrom: "document"`. It adds no new candidates, and a block that has its own vector keeps today's behavior.
- **Title boost reads the computed `_title`.** The ×1.25 title boost now applies when the frontmatter `title` or the computed `_title` (the first H1) contains a query term.
- **New `exact` boost ×2.0** when the block's text equals the query after trimming, lower-casing and collapsing whitespace. It is multiplied last: `rrf × title × heading × path × layer × recency × exact`.

Before this change, a note whose H1 was exactly the query (and had no frontmatter title) scored at most about 0.021 and lost to longer passages that appeared in both rankers (0.024–0.030).
