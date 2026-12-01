---
npm:
  "@omgbase/oqx": minor
  "@omgbase/oqx-syntax": patch
  "@omgbase/core": patch
crates:
  oqx: minor
  omgbase-surface: patch
---
OQX 0.33: a key lookup alone is a whole query.

- **A receiver chain whose last step is a key lookup, with nothing after it, is that receiver with the empty block** (`spec/oqx` GRAMMAR §2): `docs["d_14"]` is `docs["d_14"] { }`, the implicit `collect`, as `people count` is `people count { }`. Through 0.32 it was the parse error `a query must name its source before its body`. `prefs["theme"]`, `entries(prefs)["theme"]`, `meta["a"]["b"]`, `meta.a["b"]`, `jobs[1]["k"]` and `@"/a.md"["my-key"]` are whole queries.
- **The result follows the cardinality rule**, exactly as the `{ }` spelling does: one record when the key refers to one object, a list when it refers to a list, `[]` when it refers to nothing, and the row-position eval error when it refers to a scalar.
- **Nothing else is widened.** A chain that ends in anything but a key lookup keeps its error: `docs`, `meta.owner`, `docs["a"].title`, `docs["a"]!`, `docs["a"]?`, a bare `@"/a.md"`, a parenthesized `(docs)["a"]`. A token after the lookup that is not a block, a consumer word or a suffix keeps its error too.
- **The tree is unchanged**: the query whose `source` is the `lookup`, whose `consumer` is `collect` and whose clauses are empty — the tree of `x["k"] { }`, which is also what the canonical printer writes. A parser change only, in both implementations.
- **`@omgbase/oqx-syntax`**: `LANGUAGE_VERSION` is `0.33`; no token changed.
- **omgbase** (`@omgbase/core`, `omgbase-surface`): `docs["<id>"]` alone returns that document as the one hit (no hit when there is none), in both engines; `blocks["<id>"]` and `@"/a.md"["a-view"]` likewise. `query_syntax`, `spec/surface` §1.8 and `docs/query-language.md` say so.
