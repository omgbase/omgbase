# OQX tutorial

A guided tour of **OQX**, omgbase's query language, over the alchemy corpus.
Every query on every page is run for real against that corpus and its output
verified (these pages are recital sessions), so nothing here can drift from how
the CLI actually behaves.

Read in order:

1. **[filtering.md](./filtering.md)** — `<target> { … }`, and the scalar
   predicate surface: frontmatter, numbers, ranges, booleans, `and`/`or`/`not`,
   `_path` and `/`-rooted paths, lists and membership (`in`, `[…]`, `(…)`,
   `keys()`), `$it`, `entries()`.
2. **[targets.md](./targets.md)** — the three targets `docs` / `blocks` /
   `nodes`, reaching the owning document with `_doc.`, and `--ids`.
3. **[shaping-results.md](./shaping-results.md)** — `select`, `order by`, and
   paging with `-n` / `--cursor`.
4. **[correlated-subqueries.md](./correlated-subqueries.md)** — `exists`,
   `count`, and `collect` over a document's own blocks and nodes.
5. **[joins-and-lifts.md](./joins-and-lifts.md)** — `^name` correlation and
   `^docs` / `^nodes` root scans: lifts, dependent/semi/anti/self joins, `single`;
   the repository as the root row (`^_id`, `0^docs`, `entries(^$it)`).
6. **[aggregates.md](./aggregates.md)** — folding a query to a value
   (`count`/`exists`/`first`/`single`) and full-text `text()`.
7. **[grouping-and-reductions.md](./grouping-and-reductions.md)** — `group
   by`, `$rows`, a non-key name as its per-row list, reductions
   (`count`/`sum`/`collect`/…) as ordinary functions, and the present
   operator `?`.
8. **[graph-traversal.md](./graph-traversal.md)** — `follow` over the link and
   structure graphs, with `$depth` / `$stop` / `$ordinal`, `frontier`, and `$key`.
9. **[sugar.md](./sugar.md)** — the shorthand forms: a block without a consumer
   is `collect`, where-first bodies, brackets `x[p]` / `x[p]!` / `x[n]`, postfix
   `!`, `is` / `is not`, alias reuse; and `refs()` for document references held
   in frontmatter.

New here? Start with **[../getting-started.md](../getting-started.md)** for what
omgbase and the corpus are; the OQX surface is also summarized (as-built) in
`docs/query-language.md`.
