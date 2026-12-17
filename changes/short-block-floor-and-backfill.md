---
npm:
  "@omgbase/core": minor
  omgbase: patch
crates:
  omgbase-search: minor
  omgbase-store: patch
  omgbase-surface: minor
  omgbase: patch
---
- **Short blocks embed: the non-heading token floor is 8 (was 24)** — `spec/search` 3.3 §2.1. A one-sentence definition (typically 8 to 23 tokens) now has a vector of its own, so `semantic()` scores it and `vector_search` / `blocks_resolve` can return it; fragments under 8 tokens ("See also", a bare link, a label) stay unembedded. Expect roughly half again as many block vectors. `semantic()` on a block is still pure passage similarity: null means the block has no vector of its own, never a document fallback. `MIN_EMBED_TOKENS` is exported by `@omgbase/core` and is 8 in `omgbase-search`.
- **An eligibility change backfills by itself.** The index identity moves to `chunking: 3`. `omg mcp` now schedules a drain when it opens a repository whose semantic index is not fresh — never drained, built under another identity, or behind the feed head (`omg watch` already did); before, a restarted server waited for an unrelated write, so an upgraded engine served queries without the newly eligible vectors. It says so on stderr: `[mcp] semantic index not current — draining in the background`. `needsDrain` is exported by `@omgbase/core`.
- **The identity-change pass is one rule in both engines** (`spec/search` §2.6 "The index identity"): when only `chunking` differs, every existing block vector is kept (the cache is content-addressed), only the newly eligible blocks are embedded, and the repository's *pooled* document vectors are dropped and re-pooled — they are keyed by the document input, so they looked fresh while averaging the old set of blocks. The reference used to delete and re-embed everything; the port used to keep the stale pooled vectors.
- The order of a document's embeddable blocks is `(path, ordinal, block_id)` in both engines (the reference left equal ordinals to SQLite), which pins the pooling sum.
- `omg embed status` explains an index built under an earlier eligibility rule.
- Specs: search 3.3, surface 6.20 (`semantic()`'s projection/order agreement stated and pinned; the `reads` fixtures gain a `drain` step served by the fixture embedder), cli 5.9.
