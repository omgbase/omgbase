# Changelog

All notable changes to `@omgbase/dataview` are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/) (pre-1.0: a minor bump may break).

## [1.1.0] - 2026-12-09

### Minor
- OQX 0.35: list literals and collection membership (`spec/oqx` 0.35, `spec/surface` 6.18, `spec/mutate` 4.11).

  - **`[a, b]` is a list literal** where a value or a receiver begins: one element per expression, as written — nothing flattened, an absent element kept (`null` in a result). `[]` is the empty list and a trailing comma is allowed. A `[` after a value keeps its meaning (index, filter, key lookup), so `[10, 20, 30][1]` is `20`. New AST node `list { items }`, printed `[a, b]`.
  - **`(a, b)` is a list expression** (the AST node keeps the name `tuple`): each term is treated as a list (`list(x)`: a collection is itself, absent is empty, anything else one element) and the lists are concatenated. New: the one-element form `(a,)` (printed with its comma) and a trailing comma. **Breaking:** a `null` term now adds nothing, the same as a missing one (through 0.34 it added `null`); write `[null]` for a list holding null.
  - **`x in y` is collection membership only.** **Breaking:** the haystack is treated as a list, so a string, number, boolean or object is ONE element — `"hello" in "hello"` is true, `"ell" in "hello"` is false (a substring is `s.contains(v)` or `s ~ v`), `"k" in obj` is false (a key is `"k" in keys(obj)` or `has(obj["k"])`), and `x in null` is `x in []`, false for every `x`. Ranges keep their coverage meaning. This also fixes a silent wrong answer: `p in ("/projects/a.md")` (grouping, not a list) was a substring test that matched `/a.md` too; it is now equality.
  - **`keys(x)`** is a new builtin: an object's own keys in insertion order (an entry's are `key`, `value`); anything else is `[]`.
  - **omgbase** (`@omgbase/core`, `omgbase-surface`, `omgbase-mutate`): the bracket-list parse error of surface 4.11 — `; a list is written as a tuple: (…)` and a `fix` rewriting `[…]` to `(…)`, on `query` and on a selector — is retired, because `[…]` now parses; an unclosed list is the parser's error with no `fix`. The `query_syntax` card teaches `[…]`, `(a,)`, the membership rule and `keys(x)`, and corrects its truthiness note (`[]` and `{}` have been falsy since OQX 0.30).
  - **`keys()` and `size()` over `_frontmatter` / `_data` / `_inline`** (`@omgbase/core`): both read the property bag (its keys, its key count) in both engines. The reference used to count its lazy handle's own fields, so `size(_frontmatter)` was `3` there whatever the document held, while the Rust engine counted the keys (`query-functions::keys-and-size-of-a-property-bag`).
  - **The OQX tutorial** (`examples/oqx-tutorial/filtering.md`) teaches lists and membership over the corpus: a scalar-or-list field with `in`, no substring through `in`, list literals, `(tags, tradition)`, `(tags,)` against `[tags]`, and `keys()`.
  - **`@omgbase/dataview`**: a Dataview list literal translates to the OQX list literal at every length (`[]` included, which used to be refused; `[a]` used to be `list(a)` and `[a, b]` a flattening tuple).
  - **`@omgbase/oqx-syntax`**: `LANGUAGE_VERSION` is `0.35`; `keys` is a builtin function name.

## [1.0.7] - 2026-12-03

### Patch
- OQX 0.31: `@`, the dereference sigil, and eager `order by` keys.

  - **`@operand` hands the operand's value to the host, which returns what it refers to** (`spec/oqx` GRAMMAR §4, SEMANTICS §26). One mechanism, two uses: an object named by its address (`@"/sales/x.md"`, `@"/sales/x.md".leads`) and a reference held in data (`@customer`, `@customer.name`, `@(customer.path)`, `@jobs { @employer values }`). The sigil is affixed to one primary and binds tighter than every suffix, so `@customer.name` is `(@customer).name` and `@jobs { … }` is a block over the resolved jobs; anything that is not a primary takes parentheses. A dereference is a receiver: it heads a block, a consumer test, a `follow` destination and a whole query. `@` was a lex error through 0.30, so no existing query changes meaning.
  - **Absent, missing and lists.** An absent operand is absent and the host is not asked; a target the host does not find is absent, never the unresolved string and never an error (`@x!` requires it); a list lifts pointwise, keeping its length, order and duplicates, with an absent in the position of a missing member and nothing flattened.
  - **The host seam.** `DataContext.resolve(value)` in `@omgbase/oqx` and `DataContext::resolver()` (a `Resolver`) in the `oqx` crate, both optional. A context that offers no resolver makes every `@` an eval error, even over an absent operand, so a query that depends on resolution never reads strings as objects. `DefaultContext` takes a resolver function (`new DefaultContext(roots, { resolve })`, `DefaultContext::with_resolver`) and passes a non-list object through unchanged; `execute`, `run` and `runQuery` take `resolve`, and the crate gains `execute_with` / `run_query_with` over a context of the caller's.
  - **The tree.** One new expression node, `deref` (`expr`), printed as `@operand` with parentheses exactly when the operand is not a primary operand form; `build.deref` / `build::deref`; `references` reports what the operand reads. `hasDeref` / `has_deref` tells a planner a query holds one, and the shipped planners decline such a query.
  - **`order by` evaluates every key once per row, before any comparison** (SEMANTICS §17): row by row in input order, key by key within a row. A second key that raises now raises even when the first key has no ties, and a key raises over a single row. The TypeScript engine evaluated keys lazily, the first time a comparison needed them; the Rust engine already behaved this way.
  - **Fixtures.** A case may carry `refs`, an address-to-value map that installs the standard resolver; a case without it runs with no resolver. `spec/oqx/cases/deref.json` is new.
  - **`@omgbase/oqx-syntax`** highlights `@` as an operator-class token (`keyword.operator.dereference.oqx`, Monarch `operator.deref`, CodeMirror `derefOperator`, Prism `operator`) in every grammar; it is no longer an illegal character, and `follow`, `having`, `flatten` and `in` stay clause words before it. `LANGUAGE_VERSION` is `0.31`.
  - **`@omgbase/dataview`, `@omgbase/core`, `omgbase-surface`** each name the new node kind in one exhaustive match so they compile against 0.31; the store pushdown planners treat a dereference as raising. omgbase's data context offers no resolver yet, so a query that writes `@` there is the eval error above.
- OQX 0.32: the string-key bracket, `x["name"]` — and it reads hyphenated keys, hyphenated views and rows by id in omgbase (`spec/surface` 6.11).

  - **A bracket whose whole content is one string literal is a key lookup** (`spec/oqx` GRAMMAR §4, SEMANTICS §27). It is how a property whose name is not an identifier is read — `my-property` is a subtraction — and how a row is picked by the key it is known by: `$it["my-property"]`, `meta["created-by"].name`, `prefs["theme"]` (the same as `prefs.theme`), `entries(prefs)["theme"]`, `rows["r2"]`, `x["k"]!`, `x["k"] { name }`. **This changes the meaning of one form**: through 0.31 a lone string in a bracket was the predicate bracket over an always-true `where` (`x first { where "k" }`, the first row). Every other bracket is unchanged — `x[0]`, a bound `x[${n}]` (a bound string is still an index), `x[name == "k"]`, `x["a" == "a"]`.
  - **The receiver's value decides what the key refers to, at run time.** Over one object it is the member with that name, exactly what `.name` reads, through the same data-context `get`. Over a collection it is the first row, in collection order, whose `$key` equals the string — an entry's key, an element of a list of strings, the id a host names for its rows; plain objects have no string identity under the default context, so a lookup over them is absent. An absent or scalar receiver is absent. The lookup never raises.
  - **A postfix suffix and a navigation step.** It chains with every other suffix, takes `!` and `?`, and is a receiver wherever `.name` is one: `prefs["theme"] { … }`, `where $it["line-items"] exists { … }`, `follow $it["next-steps"]`. It is not a directive: a block after it is an ordinary block over the value (`[]` over a missing key), and a lone `x["k"]` is not a whole query — write `x["k"] { }` or `x["k"] first`.
  - **Naming.** An unaliased lookup names its item by its key (`{ $it["my-property"] }` projects `my-property`), and a bare `{ x["k"] }` is a projection, not a filter. A `group by` key and a `flatten` take the key as their name only when it is an identifier; otherwise they need an alias.
  - **A template literal alone in a bracket is reserved** — `` x[`${name}`] `` is a parse error saying so. It is the spelling kept for a computed key, which is not part of this release.
  - **The tree.** One new expression node, `lookup` (`recv`, `name`), printed `recv["name"]`; `build.lookup` / `build::lookup`. The canonical printer writes an item whose name is not an identifier without an alias, and keeps the `select` keyword when such an item leads its body. `references` reports a key as a segment of its chain (`meta["created-by"]` is `meta.created-by`), and each `Reference` now carries its node (`expr`) so a host can tell a key segment from a member segment. `hasLookup` / `has_lookup` tells a planner a query holds one; the shipped planners decline such a query.
  - **The index seam.** Over a collection the lookup scans, unless the data context returns an index that yields rows from `indexFor(collection, ["$key"])` (`index_for`): that path names the rows' identity, never a property spelled `$key`. `IndexedCollection` declines it.
  - **`@omgbase/oqx-syntax`**: `LANGUAGE_VERSION` is `0.32`; a string inside brackets needed no new token.
  - **`@omgbase/dataview`** names the new node kind in its one exhaustive match.
  - **omgbase** (`@omgbase/core`, `omgbase-surface`; `spec/surface` §1.8): `row["name"]` reads any member of a row — a hyphenated frontmatter key (`$it["my-key"]`, `_frontmatter["my-key"]`), a hyphenated view (`_views["active-workstreams"]`, the view alone; `$it["active-workstreams"]`, merged with an authored key of that name), an engine name — and over a root collection the key is the row id: `docs["d_14"] { select _title }`, `^docs["d_14"]._title`. A root lookup is one `_id` probe, not a scan. The pushdown planner never translates the bracket. The unknown-names pass judges a key as the same name read through `.name`, except a key on a relation's rows (a row id) and a key looked up in an authored scalar or list (an element). `query_syntax` documents the form in the `sugar` chapter and the views passage. A view with a hyphenated name was reachable only through `entries(_views)` and `omg run` until now.

## [1.0.6] - 2026-11-07

### Patch
- Dependency pins moved: .

## [1.0.5] - 2026-11-03

### Patch
- OQX 0.30: truthiness is now "absent, or the empty/zero form of its own
  type" — `[]` and `{}` join `false`/`0`/`""` as falsy (through 0.29 an empty
  array or object was truthy). This is a real behavior change to any existing
  `where`/`!`/`&&`/`||` over a collection, not just new syntax.

  New postfix `x?` — the present operator: over an array, the present elements
  (absent when none survive, including an array that started empty — never
  `[]`); over anything else (a scalar, an object, absent itself), unchanged.
  Its point is scope-polymorphism: `weapon?` means the right thing whether
  `weapon` is a row-scope scalar or a group-scope per-row list (§24), so
  `having weapon?` reads "some row in this group has one" with no bespoke
  grammar. Composes transparently with reductions (`count`/`sum`/etc. already
  skip absent elements, so `?` changes nothing for them) and makes `has(x?)`
  finally agree with `!x?`/`where x?` on "did anything survive" — before this,
  `has(x?)` was unconditionally true, since `[]` was present.

  `x?!` ("raise when nothing survives") was designed, then retired before
  shipping: `first(x)!` / `last(x)!` already do that, at either scope, with a
  choice of end — strictly more than a bespoke atom would offer, for zero new
  syntax.

  Also fixed in passing: SEMANTICS §24 claimed a reduction raises "cannot
  reduce … not a collection" for a non-collection argument. Neither engine
  ever implemented that — a reduction's argument is coerced leniently and
  totally (absent → `[]`, anything else → a one-element collection), matching
  §3's own absent-source rule. The prose now matches the already-shipped,
  already cross-engine-consistent behavior; no code changed.

  Ported to both engines in lockstep (TypeScript `@omgbase/oqx`, the `oqx`
  crate), plus the one downstream gap each surfaced: `@omgbase/dataview`'s
  `rebase` (an AST transform) and `omgbase-surface`'s SQL-pushdown
  raise-analysis both had exhaustive matches over `Expr` missing the new
  `present` node — both fixed, confirmed via `cargo build --workspace` /
  `tsc -b` catching every site. `@omgbase/oqx-syntax`'s `LANGUAGE_VERSION`
  bumped to 0.30 and `?` moved from its illegal-character list into its
  operator table (assets regenerated).

## [1.0.4] - 2026-11-01

### Patch
- OQX 0.29: `$rows` is now a proper intrinsic — the group's rows at a group
  scope, and `[$it]` (total, unlike the conditional walk intrinsics) everywhere
  else — replacing the bare `rows` keyword, which collided with a host's own
  `rows` property. `count sum min max avg collect first last any all` are no
  longer a syntactic "aggregate" category: they are ordinary collection
  functions (one argument, legal wherever a call is legal, no arity overload,
  no `distinct` call-modifier — dedupe via the collection's own
  `select distinct`). A non-key bare name at a group scope now reads the list
  of that property's value across the group's rows instead of erroring. The
  staging rule narrowed to what it actually needs to forbid: a pre-group clause
  reading a `select` alias whose definition reads `$rows` (not the token
  itself, which is legal everywhere).

  Ported to both engines (`@omgbase/oqx` and the `oqx` crate) in lockstep.
  `@omgbase/core` and `omgbase-surface` follow: two real bugs found and fixed
  along the way — OQX's own group-vs-row reference classification and
  omgbase's row-kind resolution (used for property-vocabulary hints) had both
  hardcoded the bare `"rows"` string and silently misclassified `$rows`.
  `@omgbase/oqx-syntax`'s `GROUP_ROWS` highlighting rule and export are
  removed (`$rows` is now in `INTRINSICS`); `AGGREGATES` is renamed
  `REDUCTIONS` (old name kept as a deprecated alias in `@omgbase/oqx` and
  `@omgbase/oqx-syntax`, not in the `oqx` crate). `@omgbase/dataview`'s
  `length(rows)` compilation target updated to `count($rows)`.

  Deferred to a follow-up: the `?`/`!`/`?!` operator redefinition, and a
  `distinct` postfix modifier on lists.

## [1.0.3] - 2026-10-26

### Patch
- Dependency pins moved: .

## [1.0.2] - 2026-10-23

### Patch
- Dependency pins moved: .

## [1.0.1] - 2026-10-22

### Patch
- **OQX 0.26 — collection-scoped queries** (`spec/oqx` 0.25 → 0.26; new suite `collection-scoped`, 28 cases: 1498 → 1526 fixtures). A query names its source as the collection before its body — `modules { select id, name where id == "launch" follow distinct ^modules { where id in ^needs depth 2 } order by $depth, name }` — instead of a `from` clause inside it. The form is the 0.17 receiver block with the implicit `collect`, so it parses to the identical tree and nothing in evaluation, planning, scoping or the AST changed; what moved is what is canonical. GRAMMAR §2 now leads with `<collection> [<consumer>] [distinct] { body }`; a body never names its source (the receiver supplied the rows), so `from E` inside a body keeps its one meaning, the re-projection (`people count { from jobs where !end }`, `follow _out_links { from _dst }`); the clause form `select … from S …` stays an accepted legacy spelling of the same tree and is no longer written anywhere. **The canonical printer** (AST.md §6) writes every query whose source can head a block collection-scoped and `collect` as the bare brace (`x collect { … }` → `x { … }`, `x collect distinct { … }` → `x distinct { … }`, the projection leading without `select`; a `collect` over a directive receiver keeps the word, `jobs first { offset 0 } collect { … }`; a literal, range, operator or aggregate source still prints in the clause form) — so `references` steps print `follow kids { … }`. The source hints were reworded (`a query must name its source before its body: \`<collection> { … }\` …`; the top-level predicate error points at `<collection> { <predicate> }`). Two more sugars desugar in the parser (suite `directive-sugar`, 28 cases): **a consumer word with no block is the directive over the empty block** — `people count`, `jobs first.employer`, `_nodes exists`, `jobs count distinct >= 1`, `follow kids first` — since a consumer word right after a complete receiver can be nothing else (the printer writes the braceless form whenever the word is written and the block is empty; the clause form's top-level `from people count` keeps its whole-query hint); and **a projection-only block over a lookup is the lookup's projection** — `jobs[0] { name }` ≡ `jobs first { name offset 0 }`, `jobs[p] { name }` ≡ `jobs first { name where p }` — refused when the outer block carries a clause of its own (it runs after the pick), when the inner directive is `distinct`, or when an outer alias would shadow a name the inner `where` reads; one consequence: `jobs[0] { name }` over no jobs is now `null` (`first` of none) where the two-directive tree gave `[]`. And **`follow` is legal in every body**: a where-position directive's block yields its walk's occurrences for the consumer to reduce (`children count { follow children } > 2`, `children { ^desc: id follow children }`; `exists`/`none` over a walk are the seeds' existence) — through 0.25 it was the eval error `` `follow` is only valid on a select-position collect ``; both engines route every consumer through one row path, so the walk, `flatten`, `group by`, ordering, `distinct` and the bound apply alike. `LANGUAGE_VERSION` 0.26 in both implementations and in `@omgbase/oqx-syntax` (assets regenerated; no lexical change — `from` stays reserved).

  - omgbase surface (patch, both engines): the `query_syntax` card and manual teach the collection-scoped form (byte-identical in TS and Rust), the tool descriptions' examples and the `omg query` help examples are respelled, the `graph` macro's `queries` text prints collection-scoped (`docs { … follow distinct _out_links { from _dst depth 2 } }`), the selector's root error reads `` `docs { … }`, `blocks { … }` or `nodes { … }` ``, the selector's expression wrapper is `docs { select __omg_x: <e> }` (a malformed slot now reports `unexpected '}'` where the leaked `from` was); `spec/surface` fixtures regenerated (`reads`, `examples`, `interop`, `tool-descriptions`), `spec/cli` `invoke` regenerated. `@omgbase/dataview` emits `<source> { select … }`. Documentation, READMEs and every example converted.

## [1.0.0] - 2026-10-20

### Major
- **Surface 5.0 / mutate 4.0 / sync 3.0 / search 3.0 / graph 2.0 / CLI 5.0 — "underscore = engine": on every record kind a BARE name is a user-authored entry and an UNDERSCORE-prefixed name is engine-provided, however derived.** The `_` prefix declares an engine field on a record; the bare namespace is the user's on every record — docs, blocks, nodes, links, revisions and the root row alike, because any record may carry user data later. `$` stays OQX's (`$it $key $depth $stop $leaf $frontier $ordinal`); omgbase adds no `$` names. Collections stay bare (`from docs`, `^docs`, `0^docs`, `docs count { … }`, `entries(^$it)` yields `docs blocks nodes links revisions`) — `from` names a collection, not a row property — and so do the row functions in call position (`text("x")`, `semantic(…)`, `under(…)`, `refs(x)`, …): a call is never an entry read. The self aliases are gone (`doc` on a document, `block` on a block, `section` on a node): `$it` is the self; a bare `doc` is now an authored key like any other. **Arguments and effect targets that address an engine field spell it with the underscore, and there is no tolerance**: a bare `id`/`path`/`ids` argument is an argument error whose message names the `_` spelling and whose `data.fix` is the corrected call. The Rust twin (`omgbase-surface`, `omgbase-mutate`, `omgbase-sync`, `omgbase-search`, `omgbase-graph`, the `omgbase` binary) follows in a separate round: until it lands the Rust spec runners and the cross-engine interop suite (`spec/surface` §7, `interop.json`) are red by design.

  **The language (spec/surface §1.2).** Row names, 4.11 → 5.0:

  | kind | engine names (attributes · handles · relations), 5.0 | bare names |
  | --- | --- | --- |
  | docs | `_id _path _raw _hash _updated_at _created_at _title _tags _format` · `_data _frontmatter _inline` · `_blocks _nodes _out_links _in_links _revisions` | every authored property (frontmatter + inline by the property rule): `title`, `tags`, `id`, `path`, `data`, `doc`, `format` included — nothing is reserved |
  | blocks | `_id _path _doc_id _raw _hash _updated_at _created_at _type _text _attrs _depth _ordinal` · `_doc` · `_children _nodes _out_links _section` | an `attrs` key (`checked`, `level`, `lang`; `_attrs.<k>` ≡ `<k>`) |
  | nodes | `_id _path _doc_id _block_id _kind _name _value _attrs` · `_doc _block` · `_blocks _subsections _children` | an `attrs` key (`checked`, `first_ordinal`, …) |
  | links | `_id _path _doc_id _block_id _via_id _dst_id _dst_path _uri _field _dst_kind _predicate _provenance _anchor` · `_doc _dst _block` · — | none (closed) |
  | revisions | `_id _path _rev _seq _doc_id _commit _ts _origin _actor _reason _hash _is_current _archived` · `_doc` · — | none (closed) |
  | root | `_id` (`^_id`, `0^_id`) · — · the five collections | — |

  `_data.<k>` ≡ `<k>` (the merged authored view; `entries(_data)`), `_frontmatter.<k>` / `_inline.<k>` one source each — and the one way to an authored key that itself begins with `_`. `_tags` = authored `tags` ∪ body `#hashtags`; bare `tags` = the authored key alone. `_title` = the computed title; bare `title` = the authored key. Inside `follow` `$depth`/`$ordinal`/`$stop` are OQX's; a block's own nesting is `_depth`, its sibling position `_ordinal`. The hit envelope is `{ _id, _path, …projection }` (`bare: true` drops it, as today); a row rendered as a value is `{ _id, _path }`; `select _id, _path` collapses onto the envelope and an alias `_id:`/`_path:` on anything else is refused. **Unknown names (§1.5)** are one tier: a bare name no object of the kind carries is a property read that yields absent — `hints` on a read ("no document in this repository carries a property `x`; did you mean `_title`?" — the nearest match drawn from the authored keys and the engine names, so a bare `title`/`id`/`path`/`tags`/`format` is pointed at its `_` spelling), a refusal in a write selector; a bare name on `links` or `revisions` (closed: no authored data reaches them) is `filter_invalid`; a `_x` that is no engine name of the kind is `filter_invalid` naming the kind's engine names (the closed set — the one place a loud error is right). The `data.<k>` suggestions and the engine-attribute confusion tiers are gone.

  **Migration — the language.**

  | 4.11 | 5.0 |
  | --- | --- |
  | `id`, `path`, `raw`, `hash`, `updated_at`, `created_at`, `format` (docs) | `_id`, `_path`, `_raw`, `_hash`, `_updated_at`, `_created_at`, `_format` |
  | `title` (computed), `tags` (authored ∪ hashtags) | `_title`, `_tags`; the authored keys alone are the bare `title`, `tags` |
  | `data.<k>`, `frontmatter.<k>`, `inline.<k>`, `entries(data)` | `_data.<k>` (≡ bare `<k>`), `_frontmatter.<k>`, `_inline.<k>`, `entries(_data)` |
  | `data.path`, `data.title`, `data.tags`, `data.id` (the escape hatch) | the bare `path`, `title`, `tags`, `id` — nothing is reserved |
  | `blocks`, `nodes`, `out_links`, `in_links`, `revisions` on a document | `_blocks`, `_nodes`, `_out_links`, `_in_links`, `_revisions` |
  | `doc` on a document (the self), `block` on a block, `section` on a node | `$it` (a bare `doc`/`block`/`section` is an authored key) |
  | `doc.<x>` on a block, node, link or revision; `block.<x>` on a node or link; `dst.<x>` on a link | `_doc.<x>`, `_block.<x>`, `_dst.<x>` (with `<x>` respelled: `_doc._title`, `_doc.layer`, `_dst._path`) |
  | blocks: `doc_id type text attrs depth ordinal`; `children`, `section` | `_doc_id _type _text _attrs _depth _ordinal`; `_children`, `_section` (`attrs.checked` → `_attrs.checked` ≡ `checked`) |
  | nodes: `doc_id block_id kind name value attrs`; `blocks`, `subsections`, `children` | `_`-prefixed |
  | links: `doc_id block_id via_id dst_id dst_path uri field dst_kind predicate provenance anchor` | `_`-prefixed |
  | revisions: `rev seq doc_id commit ts origin actor reason hash is_current archived` | `_`-prefixed |
  | `^id`, `0^id`, `^$it.id` | `^_id`, `0^_id`, `^$it._id` |
  | `follow out_links collect { from dst }`, `follow in_links collect { from doc }` | `follow _out_links collect { from _dst }`, `follow _in_links collect { from _doc }` |
  | `from docs`, `^docs`, `docs count { }`, `entries(^$it)`; `text("x")`, `under(…)`, `refs(x)` | unchanged |
  | a bare `blocks`/`nodes`/`revisions` inside a block (a relation of some rows) | always the loud bare-target error (`^blocks`): the relations are `_blocks`/`_nodes`/`_revisions` |

  **Tool results (spec/surface §2–§4; spec/mutate §11, spec/sync §6, spec/search §1.3/§4, spec/graph).** Every result key that carries a row attribute is spelled as that attribute; a key naming a role keeps its name.

  | result | 4.11 | 5.0 | kept as roles |
  | --- | --- | --- | --- |
  | `query` hits; rows as values | `{ id, path, … }` | `{ _id, _path, … }` | `truncated cursor consumer count exists none values hints` |
  | `docs_read`, `docs_read_at`, `docs_read_many.items[]` | `{ id, path, rev, properties, raw, ids?, hashes?, parents?, renderedHashMatch? }`, `properties.computed { title, tags }` | `{ _id, _path, rev, properties, _raw, … }`, `properties.computed { _title, _tags }` (the computed rows the attributes read; the authored groups stay bare) | `rev ids hashes parents renderedHashMatch properties errors truncated` |
  | `blocks_read`, `nodes_block_read`, `blocks_read_many.nodes[]` | `{ id, type, label?, text?, raw?, hash?, attrs?, ordinal?, depth?, parent_id?, children? }` | `{ _id, _type, label?, _text?, _raw?, _hash?, _attrs?, _ordinal?, _depth?, parent_id?, _children? }` | `label parent_id nodes truncated unresolved` |
  | `docs_list.items[]`; `docs_tree.entries[]` | `{ id, path, updated_at, blocks }`; `{ id?, path, kind, docs, blocks, updated_at }` | `{ _id, _path, _updated_at, blocks }`; `{ _id?, _path, kind, docs, blocks, _updated_at }` | `blocks docs kind prefix depth total truncated cursor` |
  | `graph` | `documents[] { id, path, degree, frontier, … }`, `links[] { id, doc_id, block_id, via_id, dst_id, dst_path, uri, dst_kind, predicate, provenance, anchor, field }`, `frontier[] { id, path, degree }` | `_`-prefixed row keys | `roots degrees direction degree frontier truncated queries sel_<i>` |
  | `blocks_search.hits[]` | `{ id, doc_id, path, type, text, score }` | `{ _id, _doc_id, _path, _type, _text, score }` | `score truncated` |
  | `blocks_resolve[]` | `{ id, locator, preview, evidence }` | `{ _id, locator, preview, evidence }` | `locator preview evidence` |
  | the Receipt (`apply`, `execute`, every sugar tool) | `revisions: [{ id, path, hash }]` | `revisions: [{ _id, _path, _hash }]` | `plan_id commit new_ids committed summary` |
  | the Plan (`plan`, `execute { plan }`) | `preconditions.docs[{ id, path, base_revision, hash }]`, `preconditions.blocks[{ id, content_hash }]`, `opset.moves[{ id, from, to }]`, `opset.tombstones[{ id, path }]`, `preview.revisions[]` | `preconditions.docs[{ _id, _path, base_revision, _hash }]`, `preconditions.blocks[{ _id, content_hash }]`, `opset.moves[{ _id, from, to }]`, `opset.tombstones[{ _id, _path }]`, `preview.revisions[{ _id, _path, _hash }]` (so every `plan_id` moves) | `effects` (as given), `opset.ops` (the kernel-op grammar), `set_frontmatter[{ doc, raw }]`, `preconditions.parents[{ doc, parent, parent_children_hash }]`, `absent_paths`, `new_ids`, `preview.results/diffs/summary/identity/retarget`, `selection` |
  | `docs_move` | `dangling[{ doc_id, path, block_id, target, anchor, field? }]` | `dangling[{ _doc_id, _path, _block_id, target, _anchor, _field? }]` | `retargeted target` |
  | `links_stale` | `stale[{ doc_id, path, block_id, predicate, provenance, dst_kind, target, authored, anchor, reason }]`, `summary.bySource[{ path, count }]` | `stale[{ _doc_id, _path, _block_id, _predicate, _provenance, _dst_kind, target, authored, _anchor, reason }]`, `bySource[{ _path, count }]` | `target authored reason externalCount totalOpenEdges staleCount byTarget` |
  | `links_retarget`, `links_repair` (and `plan.preview.retarget[].hits`) | `hits[{ id, path, oldRaw, newRaw }]` | `hits[{ _id, _path, oldRaw, newRaw }]` | `pairs oldRaw newRaw` |
  | `observe`, `observe_many[]`, `observe_delete` | `{ id, path, rev, commitId, … }` | `{ _id, _path, rev, commitId, converged, echo, conflicted, dispositions }` / `{ _id, _path, deleted }` | everything else |
  | `docs_diff[]`; `docs_diff_unified` | `{ kind, id, before?, after? }`; `{ id, path, from, to, diff }` | `{ kind, _id, before?, after? }`; `{ _id, _path, from, to, diff }` | `kind before after from to diff` |
  | `docs_history` | `docs[{ id, path, deleted, currentRev, versions[{ rev, seq, commit, updated_at, origin, actor, hash, isCurrent, archived }] }]` | `docs[{ _id, _path, deleted, currentRev, versions[{ _rev, _seq, _commit, _ts, _origin, _actor, _hash, _is_current, _archived }] }]` — a version is a `revisions` row, under the row's names | `deleted currentRev truncated` |
  | `changes_since.digests[]` | `revisions: [{ id, path, hash }]` | `revisions: [{ _id, _path, _hash }]` | `commit seq ts origin actor summary cursor head truncated` (a digest describes a commit, not a row kind) |
  | `repos_status` | `{ id, slug, … }` | `{ _id, slug, … }` (the root row's `_id`) | the rest |
  | `blocks_history[]`, `repos`, `sync_status`, `version`, `docs_outline` | — | unchanged | — |
  | error data | `doc_missing { id?, path? }` (the arguments as given), `block_missing { id }`, `ambiguous_heading.candidates[{ id, doc_id }]`, `parent_missing { section, path, fix }`, `stale_expectation.current { hash, markdown }`, `stale_plan.current { revision, hash }` | `{ _id?, _path? }`, `{ _id }`, `[{ _id, _doc_id }]`, `{ section, _path, fix }`, `current { _hash, markdown }`, `current { revision, _hash }` | `doc rev section fix reason hint expected_revision retriable` |

  **Tool arguments (spec/surface §4 "Arguments").** An argument that addresses a row attribute is spelled as the attribute: `docs_outline docs_read docs_append docs_move docs_delete docs_set_meta docs_update docs_diff docs_diff_unified docs_read_at docs_history` take `_id?` / `_path?` (at least one); `blocks_read blocks_update blocks_split blocks_append blocks_history nodes_block_read nodes_set` take `_id`; `blocks_read_many blocks_check` take `_ids`. Role arguments keep their names: `docs` (a list of refs), `blocks` (an op's operand list), `to`, `at`, `roots`, `select`, `expect`, `effects`, `plan`, `plan_id`, `reason`, `diffs`, `markdown`, `text`, `content`, `frontmatter`, `set`, `unset`, `section`, `checked`, `separator`, `prop`, `value`, `resolution`, `depth`, `limit`, `cursor`, `budget_tokens`, `include_ids`, `include_deleted`, `at` (a revision), `rev`, `from_rev`, `to_rev`, `path_glob`, `docs_tree.path` (a prefix), `docs_create.path` and `to_path` (where to create / move — no row carries the path yet), `observe*.path` / `files[].path` (a file event's path), `from_target`, `to_target`, `repairs`, `q`, `query`, `bare`, `origin`, `degrees`, `direction`, `predicate`, `max_documents`, `summary`, `repo`. **No tolerance**: `{ id }`, `{ path }`, `{ ids }` are `filter_invalid { hint: "arguments", fix }` — "`id` is not an argument — the document's id is `_id` (an engine field: the bare namespace is the user's)", the `fix` the same call respelled; `doc`/`block`/`node` keep their retired-name messages, now pointing at `_id`/`_path`.

  **Effects (spec/mutate 4.0, §11).** Targets `{ kind: "document", _id? | _path? }`, `{ kind: "block", _id }`, `{ kind: "node", _id }` (`{ kind: "section", heading_id }` and the bare forms — a path, a `b_`/`d_`/`n_` id, `$new.n` — are unchanged); fields `_frontmatter.<key>` (set/unset) and `_attrs.checked` (a block's checkbox) beside the role names `content` and `markdown`; a node's field stays its editor's property name (`value`, `name`, `checked`); `expect.content_hash` / `parent_children_hash` / `revision` are roles. A selector's `row` origin and a `-> ` expression's row ref are `{ _id, _path }`. The sugar builders, the fixtures and every `fix` follow.

  **CLI 5.0.** Every verb's `--json`/`--jsonl` carries the tool result verbatim, so the shapes above are the CLI's; the human hit table's envelope columns are `_id` and `_path`; the shell's row ref reads `_id` (label `_path`) and `.field` reads any projected key (`@1._id`, `@t[1]._path`); the `$id`/`id`/`$path`/`path` tolerance of `REF_KEYS` is gone. **Dataview** (`@omgbase/dataview`, major): `file.path` → `_path`, `file.mtime` → `_updated_at`, `file.tags`/`etags` → `_tags`, `file.size` → `size(_raw)`, `file.inlinks`/`outlinks` → `_in_links collect { from _doc }` / `_out_links collect { from _dst }`, `file.tasks`/`lists` → `_blocks collect { where _type == … }`, task `text` → `_text`, `blockId` → `_id`, the page through a task `_doc.<k>`; `checked` and every authored key stay bare. **`@omgbase/oqx-syntax`** lists the 5.0 host vocabulary (roots bare, engine names `_`-prefixed). `@omgbase/sync`'s coordinator reads `_id`/`_path`/`_hash` off a `changes_since` revision.

  **Specs.** `spec/surface` 5.0 (README §1.2 rewritten around the rule, §1.4, §1.5, §2–§4, the Decisions entry of 2026-10-20; every fixture respelled and regenerated — 579 cases, planned ≡ in-memory, no allowlist), `spec/mutate` 4.0, `spec/sync` 3.0, `spec/search` 3.0, `spec/graph` 2.0, `spec/cli` 5.0; `spec/store`, `spec/properties`, `spec/format`, `spec/reconcile`, `spec/oqx` untouched (their rows are not surface rows — the properties table's computed `$title`/`$tags` keys are stored keys, unchanged). `scripts/rename-engine-names.mjs` rewrites a 4.x query to the 5.0 spelling (span-exact, formatting kept) — the tool the fixtures were migrated with, and the one a 4.x user migrates saved queries with.

  **Decisions taken while applying the rule (not settled by the decision text; each follows "a key that carries a row attribute takes the prefix, a role keeps its name").** `blocks_read`'s nested `children` is the relation `_children`; `properties.computed` is `{ _title, _tags }` (the authored groups stay bare); `docs_history` versions are `revisions` rows (`_ts`, `_is_current` — not `updated_at`/`isCurrent`); `repos_status.id` is the root row's `_id`; the `omg links`/`show` rows (`docLinks`, CLI-only) are `{ _predicate, _doc_id, kind, count, samples? | _block_id }`; the effect `field` `attrs.checked` is `_attrs.checked` beside `_frontmatter.<key>` (a block's `markdown`, a document's `content`, a node's `value`/`name`/`checked` are the editor's own words); the internal `$new.n` object form is `{ kind: "symbol", _id }`; the yaml/json frontmatter refusal's data is `{ doc?, _path, _format, field }`; a document move's conflict focus names the field `_path`; `docs_create.path`, `to_path`, `docs_tree.path`, `observe*.path` and the `create` effect's `path` stay bare (no row carries the path yet — a destination is a role); bare names on `links`/`revisions` stay a loud `filter_invalid` (a closed row shape has no authored data to read, and 4.6's silent-column trap is what §1.5 exists for); the nearest-match rule is prefix-blind (`commited` → `_commit`, `titel` → `title` over `_title` by the shorter-candidate tie) with an exact-twin fast path (`id` → `_id`, `_layer` → `layer`). The lower-spec crates (`omgbase-surface`, `-mutate`, `-sync`, `-search`, `-graph`) are listed above ONLY because `pnpm release check` enforces spec tracking both ways (a spec that moved needs a note bumping its crate); their code is unchanged in this round — the Rust twin must land before the release is cut, and `crates/omgbase-surface/src/descriptions.rs` is regenerated then (`scripts/gen-tool-descriptions.mjs`). Not literally "every `plan_id` moves": a plan whose effects name no document target and no `_frontmatter`/`_attrs` field (a pure `insert` into a block) digests as before. **The Rust twin** (the follow-up commit on this branch) respells the six crates and the `omgbase` binary file by file after the TS; `omgbase-store` (patch — spec/store 16.0 is unchanged: the JSON its effect targets, inbound-link rows, plan preconditions and error data render — `{ kind, _id | _path }`, `{ _doc_id, _path, _block_id, _anchor, _field }`, `{ _id?, _path?, _format, field }` — moves to the `_` spelling) and the `omgbase` crate (minor: CLI 5.0 — hit table `_id  _path`, `REF_KEYS` without the `$id`/`id`/`$path`/`path` tolerance, every verb's `_id`/`_path` calls and reads, the help text) join the note's crate list for `release check`. One admission-order fix rides along in `omgbase-mutate`: `Plan::admit` now digests the plan's core AS GIVEN before the entry-level parse, as the reference's `admitPlan` does, so a plan edited after planning (a stray or misspelled key inside `preconditions.docs[]`) is `plan_mismatch`, not `filter_invalid`; and the store's `find_doc_by_ref` reads a path in either form, as the reference's `findDoc` does through `storagePath`.

## [0.2.0] - 2026-10-17

### Minor
- `FLATTEN` is translated (it was the translator's last big refusal): `FLATTEN <expr> [AS name]` becomes OQX 0.25's `flatten <expr> as <name>`, several chaining in order, the name the `AS` or the field path's last segment (`FLATTEN file.tasks` binds `tasks`, Dataview's rule). The implicit fields map to the engine's collections — `file.tasks` / `file.lists` → `flatten blocks collect { where type == "task" | "list_item" } as t` (the task fields read through the bound name: `t.completed` → `t.checked`, `t.blockId` → `t.id`), `file.outlinks` / `file.inlinks` → `out_links collect { from dst }` / `in_links collect { from doc }` (the linked document's fields: `o.file.mtime` → `o.updated_at`), `file.tags` / `file.etags` / `file.aliases` → `tags collect { }` (the block keeps Dataview's "no tags, no row"), an authored field → itself (absent → one null row, as in Dataview). A `WHERE` after a `FLATTEN` is split at its top-level `&` into conjuncts: the page's go to the body `where`, one element's into that flatten's block (`WHERE t.completed` → `blocks collect { where type == "task" and checked }`; on an authored field through `list(…)`, warned), a conjunct mixing the two sides (or two bound names) is `unsupported` — the only split OQX's `where`-before-`flatten` order admits without changing the result. `SORT`, `LIMIT` and `GROUP BY` after a `FLATTEN` act on the flattened rows (`FLATTEN file.tags AS tag GROUP BY tag` is the tag census `flatten tags collect { } as tag group by key: tag`); `FLATTEN` after `GROUP BY` is refused (clause order). A `TASK` query with `FLATTEN file.tasks` is re-rooted at the page (`from docs flatten blocks … as t`, the task shape `path, task_id: t.id, text: t.text, checked: t.checked`; `RenderShape.task` now carries the aliases as strings). New capability flag `capabilities.flatten` (OQX ≥ 0.25, default true). `group by` is now printed through the AST builders too. Golden corpus 181 → 244 cases (64 flatten cases, every emitted query parsed whole by `@omgbase/oqx` 0.25 and round-tripped; every successful one also run against the alchemy corpus through the built CLI).

## [0.1.0] - 2026-10-15

### Minor
- New package `@omgbase/dataview` — its first release (the package starts at 0.0.0 so this minor note mints 0.1.0): a Dataview Query Language (DQL) → OQX translator. `translate(dql, { thisPath, resolveLink, capabilities })` turns a `TABLE` / `LIST` / `TASK` / `CALENDAR` query with `FROM` sources (folders, `#tags` with nested-tag prefixes, `[[links]]`, `outgoing()`, `and`/`or`/`-`), `WHERE`, `SORT`, `LIMIT` and `GROUP BY` into one OQX string plus a render shape (the query type, the columns with the OQX alias to read each under, `WITHOUT ID`, the task row shape) and a list of warnings. Dataview's `file.*` metadata maps onto omgbase's bare attributes (`file.mtime` → `updated_at`, `file.tags` → `tags`, `file.inlinks` → `in_links collect { from doc }`, …; `file.name`/`file.folder` are `path` plus a client-side derivation, rewritten to path tests in predicates); bare date and duration literals become the quoted forms of the surface 4.8 date contract (`date(today)` → `date("today")`, `dur(1 hour)` → `dur("1 hour")`) and date arithmetic the methods (`.plus`, `.minus`, `.until`); `GROUP BY`/`rows`/aggregates become the spec/oqx 0.24 grouping (`group by key: expr`, `collect(x)`, `count()`, `having`). Every construct without an OQX spelling (`FLATTEN`, `regexreplace`, `choice`, `csv()`, `file.ctime`, …) raises `DqlError { code: "unsupported", construct, position }`, never a query that means something else. Pure TypeScript, `@omgbase/oqx` its only dependency; golden corpus of 181 cases (53 of them refusals with positions) plus parser/date tests.
