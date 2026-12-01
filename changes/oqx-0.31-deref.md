---
npm:
  "@omgbase/oqx": minor
  "@omgbase/oqx-syntax": minor
  "@omgbase/dataview": patch
  "@omgbase/core": patch
crates:
  oqx: minor
  omgbase-surface: patch
---
OQX 0.31: `@`, the dereference sigil, and eager `order by` keys.

- **`@operand` hands the operand's value to the host, which returns what it refers to** (`spec/oqx` GRAMMAR §4, SEMANTICS §26). One mechanism, two uses: an object named by its address (`@"/sales/x.md"`, `@"/sales/x.md".leads`) and a reference held in data (`@customer`, `@customer.name`, `@(customer.path)`, `@jobs { @employer values }`). The sigil is affixed to one primary and binds tighter than every suffix, so `@customer.name` is `(@customer).name` and `@jobs { … }` is a block over the resolved jobs; anything that is not a primary takes parentheses. A dereference is a receiver: it heads a block, a consumer test, a `follow` destination and a whole query. `@` was a lex error through 0.30, so no existing query changes meaning.
- **Absent, missing and lists.** An absent operand is absent and the host is not asked; a target the host does not find is absent, never the unresolved string and never an error (`@x!` requires it); a list lifts pointwise, keeping its length, order and duplicates, with an absent in the position of a missing member and nothing flattened.
- **The host seam.** `DataContext.resolve(value)` in `@omgbase/oqx` and `DataContext::resolver()` (a `Resolver`) in the `oqx` crate, both optional. A context that offers no resolver makes every `@` an eval error, even over an absent operand, so a query that depends on resolution never reads strings as objects. `DefaultContext` takes a resolver function (`new DefaultContext(roots, { resolve })`, `DefaultContext::with_resolver`) and passes a non-list object through unchanged; `execute`, `run` and `runQuery` take `resolve`, and the crate gains `execute_with` / `run_query_with` over a context of the caller's.
- **The tree.** One new expression node, `deref` (`expr`), printed as `@operand` with parentheses exactly when the operand is not a primary operand form; `build.deref` / `build::deref`; `references` reports what the operand reads. `hasDeref` / `has_deref` tells a planner a query holds one, and the shipped planners decline such a query.
- **`order by` evaluates every key once per row, before any comparison** (SEMANTICS §17): row by row in input order, key by key within a row. A second key that raises now raises even when the first key has no ties, and a key raises over a single row. The TypeScript engine evaluated keys lazily, the first time a comparison needed them; the Rust engine already behaved this way.
- **Fixtures.** A case may carry `refs`, an address-to-value map that installs the standard resolver; a case without it runs with no resolver. `spec/oqx/cases/deref.json` is new.
- **`@omgbase/oqx-syntax`** highlights `@` as an operator-class token (`keyword.operator.dereference.oqx`, Monarch `operator.deref`, CodeMirror `derefOperator`, Prism `operator`) in every grammar; it is no longer an illegal character, and `follow`, `having`, `flatten` and `in` stay clause words before it. `LANGUAGE_VERSION` is `0.31`.
- **`@omgbase/dataview`, `@omgbase/core`, `omgbase-surface`** each name the new node kind in one exhaustive match so they compile against 0.31; the store pushdown planners treat a dereference as raising. omgbase's data context offers no resolver yet, so a query that writes `@` there is the eval error above.
