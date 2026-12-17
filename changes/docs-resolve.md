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
New MCP tool **`docs_resolve`** (spec/surface 6.19, spec/search 3.2 `resolve_docs`, spec/cli 5.8 `find --docs`): "which notes are about X" with one hit per document. `blocks_resolve` ranks passages, so a document with several moderately matching paragraphs could take most of the result slots; `docs_resolve` runs the same hybrid ranking over its whole candidate set, groups it by document and scores each document by its best passage.

- **Hit shape:** `[{ _id, _path, _title, layer?, best: { _id, locator, preview, evidence }, more }]`. `_id`/`_path`/`_title` are the document's (`_title` is the computed title or `null`), `layer` is the authored property and is absent when the document has none, `best` is the best block as a `blocks_resolve` hit, and `more` counts the document's other matching blocks. Arguments are `blocks_resolve`'s (`query`, `limit?`, `repo?`), and `limit` (default 10) counts documents.
- **Catalog:** in the full catalog (48 tools) and in the `minimal` profile, which goes from ten tools to eleven, registered after `blocks_resolve`. The `version` description now says eleven tools.
- **CLI:** `omg find <text> --docs` prints one line per document, `<id>  <path>  <best preview>`, followed by `  (+N more)` when other blocks of the document matched. `-n`, `-1`, `--ids`, `--json`, `--jsonl`, `-v` and `--no-semantic` work as they do for `find`.
- **Library:** `resolveDocs` and `ResolveDocHit` (`@omgbase/core`). In Rust: `Store::resolve_docs`, `SemanticProvider::resolve_docs`, `ResolveDocHit` (`omgbase-store`), and `group_by_document` (`omgbase-search`).
