# Changelog

All notable changes to `@omgbase/oqx` are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/) (pre-1.0: a minor bump may break).

## [0.35.0] - 2026-12-09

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

## [0.34.0] - 2026-12-03

### Minor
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
- OQX 0.33: a key lookup alone is a whole query.

  - **A receiver chain whose last step is a key lookup, with nothing after it, is that receiver with the empty block** (`spec/oqx` GRAMMAR §2): `docs["d_14"]` is `docs["d_14"] { }`, the implicit `collect`, as `people count` is `people count { }`. Through 0.32 it was the parse error `a query must name its source before its body`. `prefs["theme"]`, `entries(prefs)["theme"]`, `meta["a"]["b"]`, `meta.a["b"]`, `jobs[1]["k"]` and `@"/a.md"["my-key"]` are whole queries.
  - **The result follows the cardinality rule**, exactly as the `{ }` spelling does: one record when the key refers to one object, a list when it refers to a list, `[]` when it refers to nothing, and the row-position eval error when it refers to a scalar.
  - **Nothing else is widened.** A chain that ends in anything but a key lookup keeps its error: `docs`, `meta.owner`, `docs["a"].title`, `docs["a"]!`, `docs["a"]?`, a bare `@"/a.md"`, a parenthesized `(docs)["a"]`. A token after the lookup that is not a block, a consumer word or a suffix keeps its error too.
  - **The tree is unchanged**: the query whose `source` is the `lookup`, whose `consumer` is `collect` and whose clauses are empty — the tree of `x["k"] { }`, which is also what the canonical printer writes. A parser change only, in both implementations.
  - **`@omgbase/oqx-syntax`**: `LANGUAGE_VERSION` is `0.33`; no token changed.
  - **omgbase** (`@omgbase/core`, `omgbase-surface`): `docs["<id>"]` alone returns that document as the one hit (no hit when there is none), in both engines; `blocks["<id>"]` and `@"/a.md"["a-view"]` likewise. `query_syntax`, `spec/surface` §1.8 and `docs/query-language.md` say so.
- OQX 0.34: a `$key` a block assigns stays with the record — and a view that projects `$key` is looked up by it in omgbase (`spec/surface` 6.14).

  - **A row's identity is now three rules, in order** (`spec/oqx` SEMANTICS §16): the **host's identity**, when the data context names the row (`identityOf` / `identity`, unchanged); otherwise **the record's own `$key`**; otherwise its **structural value** (unchanged). A record "has its own `$key`" when it is a non-list object with an own `$key` member whose value is present — neither absent nor `null`. That is exactly what a `$key: expr` item leaves in the records its body yields, so the naming no longer ends with the block that made it.
  - **What that changes.** Through 0.33 `people { select js: jobs { $key: id, pay }, v: js["r2"] }` left `v` absent: the records were known structurally once yielded. Now the record is known by its key wherever it is later a row — a key lookup over the list finds it (`js["r2"]`), `is` holds across two records with one key, `distinct` over unprojected rows keeps the first record per key, `follow` recognises a revisited record (cycle detection, the per-step union, `follow distinct`) without the walk projecting `$key` again, a flattened row's pair uses it as the element's identity, a `group by` key value is compared by it, and `$key` read on the record returns it.
  - **Consequences to know.** Two records with the same `$key` and different contents are the same thing to `distinct`, `is` and `follow`. **Data that happens to carry a literal `$key` member is keyed** — a root whose JSON objects have a `"$key"` member is known by it, where it used to be known by its whole value (so `$key` read on such a row is now the member, not the object). An absent or `null` `$key` names nothing and the record is known structurally. A projection that does not carry the member (`js { pay }`) yields structural records again, and a later block may project a different `$key`. The key may be any value and compares structurally like every identity (a number is not the string that spells it; a list or object key compares element-wise / by own keys); it is never looked through.
  - **The host still wins.** A row the data context names keeps the host's identity whatever `$key` member it carries. A context names a row by answering anything other than the row itself: `DefaultContext` names nothing, the Rust trait's default `identity` answers the row, and a store-backed context should answer the value itself for a value that is not one of its rows (a record a query projected) — that is what lets such a record be known by its own `$key`. An entry is still known by its key.
  - **No new record shape and no hidden marker**: the rule reads the `$key` member both engines already wrote into a projected record. No change to the grammar, the tree or the printer; the hash-index optimizer never keyed rows by identity and is unchanged; the `["$key"]` index a context may answer a key lookup from is still the host's.
  - **`@omgbase/oqx-syntax`**: `LANGUAGE_VERSION` is `0.34`; no token changed.
  - **omgbase** (`@omgbase/core`, `omgbase-surface`; `spec/surface` §1.1, §1.6, §1.8): both store contexts already named exactly the rows they hand out and answered every other value with itself, so nothing in them changed — a record a query or a view projected is known by its own `$key`, then structurally, identically in both engines, and a store row keeps its id. A view whose body projects `$key` therefore yields rows a string key finds: with a fence `oqx view #people` whose body is `docs { select $key: slug, _title where type == "person" }`, `people["ann"]`, `_views.people["ann"]` and `@"/team.md".people["ann"]` are that record. `query_syntax` says so in the `$key` entry, the key-lookup entry, `is`, and the views passage.

### Patch
- Three engine changes for nested blocks that correlate on more than one key. Results and errors are unchanged; only the work is. A project rollup of the form `^docs count { where _path == ^_path or project == ^_path }`, sorted by a nested `latest` item, over 1,636 documents and 70 projects went from 16.5 s to 0.25 s on the TypeScript engine and from 4.1 s to 0.1 s on the Rust engine.

  - **An `or` of correlated equalities is a union of index probes.** A top-level `where` conjunct that is a disjunction whose every arm is a `local == outer` equality is answered by one index lookup per arm and the union of their buckets, in receiver order, a row two arms select kept once (optimizer rule 1c, `disjunctiveEqualityProbe` / `disjunctive_equality_probe`). It used to scan the whole receiver for every enclosing row. Both engines.
  - **`order by` evaluates each row's key once.** The TypeScript engine's comparator evaluated both sides' keys on every comparison, so a key that is itself a nested block ran several times per row. Keys are now read the first time a comparison needs them and kept for the sort. The Rust engine already computed keys once.
  - **The store binding prepares each statement once per query and remembers scalar property reads.** A scan that cannot use an index read one property per row with a freshly prepared statement each time. List and object values are still decoded on every read.

## [0.30.1] - 2026-11-07

### Patch
- Two conformance fixes to the "did you mean" unknown-name hint mechanism
  (`spec/surface` §1.5), in both engines:

  - **`nodes { select _ordinal }`** (an engine-name error) used to suggest a
    coincidental, wrong authored vocabulary key (`last_ordinal`, a `md:section`
    node's own computed-looking attrs key) instead of a real field. The nearest
    match now also tries an exact reach-through correction first — `_ordinal`
    is a block attribute, reached through `_block` — so the error now reads
    `` …; did you mean `_block._ordinal`? ``, the actually reachable fix.
  - **A `$`-prefixed name that is not one of the language's recognized
    intrinsics** (`$it`, `$key`, `$rows`, `$depth`, `$stop`, `$leaf`,
    `$frontier`, `$ordinal`) — notably the pre-5.0 (in fact pre-3.0) `$`-spelled
    engine attributes (`$path`, `$title`, `$updated_at`, …) and `$value` (which
    `spec/oqx/SEMANTICS.md` §2 already documents as "not an intrinsic... an
    ordinary property name") — used to be silently excluded from the
    `references()` static pass (`@omgbase/oqx` / `oqx`), so a stale 2.x client
    typing `$path` got no diagnostic at all: the projection was just absent and
    `order by $updated_at` silently did nothing. `references()` now treats any
    non-intrinsic `$`-name as an ordinary reference, so the surface's existing
    unknown-bare-name hint machinery judges it the same way it judges a bare
    `path` — `hints` now reads `` no document in this repository carries a
    property `$path`; did you mean `_path`? `` — and the nearest-match
    algorithm treats a leading `$` the same way it already treats a leading `_`
    (both are a stripped "engine declaration" prefix, `$path` being the
    language's own historical spelling of the same field `_path` now names).

  `spec/oqx/AST.md` §5b's "What is not" bullet is corrected to name the actual
  closed set of intrinsics (it previously said "`$`-names ... are the
  language's values", which conflated the closed set with `$value`, already
  documented elsewhere as not one of them) — a conformance fix, not a language
  change, so `spec/oqx/VERSION` does not move.

  Fixtures: `spec/oqx/cases/references.json` (`$value`/`$path` are now ordinary
  references), `spec/surface/cases/query-errors.json` (the reach-through case,
  and `hints` added to `dollar-names-are-not-omgbase-names` /
  `dollar-self-is-not-a-name`), `spec/surface/cases/reads.json` and
  `examples.json` regenerated (`SURFACE_SPEC_UPDATE=1`) for the `query_syntax`
  card/manual text and the one affected `reads` case. `docs/query-language.md`
  and the `query_syntax` text (both engines, byte-identical) updated to match.

## [0.30.0] - 2026-11-03

### Major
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

## [0.29.0] - 2026-11-01

### Major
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

## [0.28.0] - 2026-10-26

### Minor
- OQX 0.28 — comments. `//` runs to the end of the line, `/* … */` across lines (no nesting); both are whitespace to the lexer, so they may stand wherever whitespace may (between tokens, inside a block, inside a template's `${ … }`), are not recognised inside a string literal or a template's text, and are dropped by the canonical printer (the tree records no trivia). An unterminated `/*` is the lex error `unterminated comment at <offset>`; a single `/` is still division; `#` is still a lex error. New fixture suite `spec/oqx/cases/comments.json`; both engines; `@omgbase/oqx-syntax` highlights comments in every grammar and the editor configuration gains the `comments` key (line and block toggling); the `query_syntax` manual notes the syntax.

## [0.27.0] - 2026-10-23

### Minor
- OQX 0.27 — a body's `select` names are the names of its rows everywhere. Through 0.26 only `where`, `having` and the items to an item's right saw a `select` alias; now every clause that reads the rows does — `where`, `having`, `frontier`, a `follow` destination (`follow kids` with `kids: children { where ok }`), `flatten`, a `group by` key, `order by` (`order by decade` with `decade: age / 10`) — and a nested block reads an enclosing body's alias through `^alias` (`^people count { where kind == ^k }` with `k: kind`), the alias's expression inlined shifted to the scope it is read from. An alias shadows a same-named row field wherever it is visible; `$it.name` reads the field. A block alias inlines as a value-position directive inside an expression (`where kids.size() > 1`; an error through 0.26) and still means "non-empty" alone as a leaf. In a grouped body a key that is a bare alias name takes the alias's expression and the post-group clauses read it as the key (`select kk: kind, n: count() … group by kk order by n desc`). Forward references stay errors, `^name` from a block included; `from`, `limit`/`offset` and the source are never rewritten. The tree keeps the surface form; `resolveAliases` / `resolve_aliases` perform the substitution and the `references` pass skips what they substitute. New fixture suite `spec/oqx/cases/alias-scope.json` (21 cases); the fixtures that pinned the old rule are flipped. The `query_syntax` card and manual describe the rule.

## [0.26.0] - 2026-10-22

### Minor
- **OQX 0.26 — collection-scoped queries** (`spec/oqx` 0.25 → 0.26; new suite `collection-scoped`, 28 cases: 1498 → 1526 fixtures). A query names its source as the collection before its body — `modules { select id, name where id == "launch" follow distinct ^modules { where id in ^needs depth 2 } order by $depth, name }` — instead of a `from` clause inside it. The form is the 0.17 receiver block with the implicit `collect`, so it parses to the identical tree and nothing in evaluation, planning, scoping or the AST changed; what moved is what is canonical. GRAMMAR §2 now leads with `<collection> [<consumer>] [distinct] { body }`; a body never names its source (the receiver supplied the rows), so `from E` inside a body keeps its one meaning, the re-projection (`people count { from jobs where !end }`, `follow _out_links { from _dst }`); the clause form `select … from S …` stays an accepted legacy spelling of the same tree and is no longer written anywhere. **The canonical printer** (AST.md §6) writes every query whose source can head a block collection-scoped and `collect` as the bare brace (`x collect { … }` → `x { … }`, `x collect distinct { … }` → `x distinct { … }`, the projection leading without `select`; a `collect` over a directive receiver keeps the word, `jobs first { offset 0 } collect { … }`; a literal, range, operator or aggregate source still prints in the clause form) — so `references` steps print `follow kids { … }`. The source hints were reworded (`a query must name its source before its body: \`<collection> { … }\` …`; the top-level predicate error points at `<collection> { <predicate> }`). Two more sugars desugar in the parser (suite `directive-sugar`, 28 cases): **a consumer word with no block is the directive over the empty block** — `people count`, `jobs first.employer`, `_nodes exists`, `jobs count distinct >= 1`, `follow kids first` — since a consumer word right after a complete receiver can be nothing else (the printer writes the braceless form whenever the word is written and the block is empty; the clause form's top-level `from people count` keeps its whole-query hint); and **a projection-only block over a lookup is the lookup's projection** — `jobs[0] { name }` ≡ `jobs first { name offset 0 }`, `jobs[p] { name }` ≡ `jobs first { name where p }` — refused when the outer block carries a clause of its own (it runs after the pick), when the inner directive is `distinct`, or when an outer alias would shadow a name the inner `where` reads; one consequence: `jobs[0] { name }` over no jobs is now `null` (`first` of none) where the two-directive tree gave `[]`. And **`follow` is legal in every body**: a where-position directive's block yields its walk's occurrences for the consumer to reduce (`children count { follow children } > 2`, `children { ^desc: id follow children }`; `exists`/`none` over a walk are the seeds' existence) — through 0.25 it was the eval error `` `follow` is only valid on a select-position collect ``; both engines route every consumer through one row path, so the walk, `flatten`, `group by`, ordering, `distinct` and the bound apply alike. `LANGUAGE_VERSION` 0.26 in both implementations and in `@omgbase/oqx-syntax` (assets regenerated; no lexical change — `from` stays reserved).

  - omgbase surface (patch, both engines): the `query_syntax` card and manual teach the collection-scoped form (byte-identical in TS and Rust), the tool descriptions' examples and the `omg query` help examples are respelled, the `graph` macro's `queries` text prints collection-scoped (`docs { … follow distinct _out_links { from _dst depth 2 } }`), the selector's root error reads `` `docs { … }`, `blocks { … }` or `nodes { … }` ``, the selector's expression wrapper is `docs { select __omg_x: <e> }` (a malformed slot now reports `unexpected '}'` where the leaked `from` was); `spec/surface` fixtures regenerated (`reads`, `examples`, `interop`, `tool-descriptions`), `spec/cli` `invoke` regenerated. `@omgbase/dataview` emits `<source> { select … }`. Documentation, READMEs and every example converted.

## [0.25.0] - 2026-10-16

### Minor
- **OQX 0.25 — `flatten`** (`spec/oqx` 0.24 → 0.25; new suite `flatten` (74 cases): 1473 → 1547 fixtures; every `expect.ast` body gains `flatten: []`). The clause order gains `flatten <expr> [{ … }] [as <name>]` after `follow` and before `group by` (`select from where frontier follow flatten group by having order by limit offset`) — the one clause that may repeat, each fanning out the rows the previous produced. **Semantics** (SEMANTICS §25): the expression is read on each row like `where` and its value split by §3's coercion with one softening — an array → one row per element in collection order (an empty one yields none), an object → one row, absent → one row with the name absent (Dataview's rule: a missing field never drops the row), a scalar → one row with the scalar (not the §3 error: nothing is sourced from it). A written block is the receiver-block sugar — the `collect` op over the value, applied first (`flatten tags { where $it != "b" } as t`, `flatten jobs distinct { employer values order by pay desc limit 1 } as j`) — so a block that filters every element away yields no row for that parent and everything a select-position block admits is admitted. Each output row IS the parent row with the name bound at the same scope depth beside the lifts (step 4 of §2: it shadows a same-named property; `flatten tags` rebinds `tags`, `flatten tags as t` keeps the list), read by a later `flatten`, `group by` (a bound name is a key), `having`, the projection, `order by`, a template literal, `^name` from a nested block; `where`/`frontier` run before the fan-out and a `select` alias is not substituted into the expression (as into `order by`). Identity (§16): a flattened row's `$key` is the pair `[parent identity, element identity]` (an element's own `$key` when it is a row or an entry, else its structural value), nested by a chained flatten — what `distinct`, `is` and `follow` compare. Output order is parent order then element order; `order by`, the bounds and every consumer apply to the flattened rows; a single receiver fanned out is plural. **Grammar**: `as <name>` is required unless the expression is a plain navigation (its last segment is the name); `flatten`/`as` are contextual words; the parse errors — `` needs a name (`flatten size(tags) as <name>`) ``, `` duplicate flatten name 't' ``, `` expected a name after `as` ``, a literal word / `$`-name after `as`, `` is an aggregate and cannot be read in `flatten` ``, the clause-order sentence naming `flatten`. **AST** (AST.md): the `flatten` node `{ expr, name }` (`name` always filled; no block field — the block is the `op`), `query.flatten`/`subquery.flatten` (`[]` when none), `CHILDREN` visits it after `follow` (clause `flatten`, the row depth); `print` writes every flatten with `as` (`flatten tags as tags`), so the round-trip law holds; `references` (§5b) reports the expression in clause `flatten` on the rows and the names inside a block on the block receiver's step, and treats a bound name read after its clause as an alias (not a reference), like a lift; `build.flatten(expr, name)`. Engine: `flattenScopes` on every path (top level, walks, blocks); the fast paths (`exists`/`count` short-circuit, the `first` cap, cardinality-only blocks) step aside under `flatten`; `optimized ≡ naive` holds over every fixture. `LANGUAGE_VERSION` 0.25.
- `@omgbase/oqx-syntax`: `LANGUAGE_VERSION` 0.25; `flatten` highlighted as a clause when a value can follow, `as` as the binder before a plain name; `flatten`/`as` join the contextual words; assets regenerated; parity over every fixture.

## [0.24.0] - 2026-10-15

### Minor
- **OQX 0.24 — `group by` with aggregates** (`spec/oqx` 0.23 → 0.24; new suite `group-by` (94 cases): 1379 → 1473 fixtures; `projection::projection may not use count` moved to the positive case). The clause order gains `group by <key>, …` and `having <pred>` after `follow` and before `order by` (`select from where frontier follow group by having order by limit offset`; a destination block adds `depth`). **Grouping** (SEMANTICS §24): the rows a body yields become one row per distinct key tuple — key values compare as identities (absent ≡ `null`, a host row by its id, else structurally), groups come in first-appearance order; a key is `name: expr` or an unaliased navigation named by its last segment (an expression key needs the alias); a **group scope** sits where the rows did, its row the key record (one property per key, the first row's value), so a bare key name reads the key, `$it` is the record, `$key` its structural identity, and **`rows`** is the group's rows — a value and a receiver (`rows collect { select title }`, `rows count { where checked }`, `rows first { … }`, `having rows exists { … }`) inside whose block `^` reads the keys. Any other bare name at the group scope is the parse error `` `title` is not a group key or aggregate — … a key (`group by title`), an aggregate over its rows (`collect(title)`), or the rows themselves (`rows collect { select title }`) `` (plus `` `median(…)` is not an aggregate `` inside an unknown free call). **Aggregates** — reserved free-function names `count sum min max avg collect first last any all`, parsing to a new `aggregate` node wherever written (never a `call`; a host cannot serve a function by these names), legal only in a select item, `having` or `order by` of a grouped body (elsewhere a parse error naming the clause, judged over the alias-resolved `where`/`select`; nesting is an error): `count()` counts rows; every value aggregate sees the **present** values of its argument — `count(e)`, `sum(e)` (`0` of none; a non-number is the eval error `cannot sum …`), `avg(e)` (absent of none), `min(e)`/`max(e)` (§6 ordering, an unorderable value leaves the extreme unchanged, absent of none), `collect(e)` (the list in group order), `first(e)`/`last(e)` — with the SQL-spelled modifier `count(distinct e)` / `collect(distinct e)` (identity dedup; `count(distinct)` reads a field named `distinct`; rejected on `any`/`all`); `any(p)`/`all(p)` test truthiness (absent is false) and short-circuit. **`having`** filters the groups and is alias-resolved like `where` (`having n > 1`); `order by` reads the group scope (`order by count() desc`; an alias there is the unknown-name error); `limit`/`offset` bound the groups; every consumer reduces the groups (`docs count { group by layer }`); a `where`-position test may group (`where jobs exists { group by employer having count() > 1 }`); `distinct` with `group by` is the parse error `` `distinct` is redundant with `group by` ``; a grouped body with no `select` projects its keys and `count: count()` (synthesized by the parser; a key named `count` then needs a `select`); `follow` + `group by` groups the occurrences. **`count { … }` is a value** wherever a value stands (`n: jobs count { }`, `jobs count { } > 2`); `exists`/`none` stay predicates. **AST** (AST.md): `query.groupBy`/`having` and `subquery.groupBy`/`having` (materialized `null`), `groupBy { keys }` and `key { name, expr }` nodes, `aggregate { name, arg, distinct }`; `CHILDREN` visits `groupBy`/`having` after `follow` (clauses `groupBy`, `having`); `print` writes every key aliased (`group by city: city`) in clause order and an aggregate as its call; `references` (§5b) reports key expressions in clause `groupBy` on the rows, an aggregate's argument on the rows, and a name read at the group scope with a `groupBy` step (`"group by city: city"`) — a bare key name there, `rows`, and `^key` from a nested block are not references; `build.groupBy`/`key`/`aggregate`; `isAggregateName`/`AGGREGATE_NAMES` exported. Engine: group scopes (`Scope.group`), `rows` resolution, aggregates over the group's row scopes (lifts and walk intrinsics readable); the optimizer never answers a grouped block from cardinality and treats a grouped block as may-raise; `optimized ≡ naive` holds over every fixture. `LANGUAGE_VERSION` 0.24.
- `@omgbase/oqx-syntax`: `LANGUAGE_VERSION` 0.24; `group by` and `having` highlighted as clauses, the aggregates (`AGGREGATES`) as builtin functions before `(`, `rows` (`GROUP_ROWS`) as an intrinsic; `group`/`having` join the contextual words; assets regenerated; parity over every fixture.

## [0.23.0] - 2026-10-13

### Minor
- **OQX 0.23 — the `references` static pass** (`spec/oqx` 0.22 → 0.23; `AST.md` §5b; new suite `references` (27 cases): 1350 → 1377 fixtures; new fixture kind `expect.references`). `references(query)` lists every **name a query reads from a row** — a bare identifier, a dotted navigation headed by one (one reference, the full path: `doc.layer`, `meta.owner`), an outer reference (`^title`, `1^title`; `$it` heads dropped) — in canonical source order, each as `{ name, clause, scope: { depth, steps }, span }`. `scope.steps` is the row chain producing the scope's rows, root first with the depth each step produces: the source, a body's `from`, a block's receiver (one deeper), a `follow` node (the walk's frontier rows, which destinations are read on); an outer reference's steps are cut at its depth; the empty list is the root scope (the source head `from people` is reported there with depth 0). Not references: `$`-names, bindings, function/method names (the receiver and arguments are), projection keys, a `select` alias where the language substitutes it (the same body's `where`; items to its right — an alias's own name inside its own item is the row field; `order by`/`frontier`/`limit`/`offset`/`from`/`follow` are never rewritten, so a name there is a reference), and the trailing members of a navigation headed by a value (`refs(before).title` references `before` only). The pass is host-agnostic and knows no data: a host maps each scope to a row type and judges the name (omgbase's "unknown names" hints and errors, spec/surface 4.6, are built on it). Grammar, semantics and AST shape are unchanged. `LANGUAGE_VERSION` 0.23.
- `@omgbase/oqx-syntax`: `LANGUAGE_VERSION` 0.23 (no lexical change).

## [0.22.0] - 2026-10-13

### Minor
- **OQX 0.22 — infix regex operators** (`spec/oqx` 0.21 → 0.22; new suite `regex-operators` (40 cases): 1310 → 1350 fixtures). Four operators at comparison precedence, pure sugar over `matches` (SEMANTICS §11): `a ~ b` ≡ `a.matches(b)`, `a ~* b` ≡ `a.matches(b, "i")`, `a !~ b` ≡ `!a.matches(b)`, `a !~* b` ≡ `!a.matches(b, "i")` — the PostgreSQL spellings, so `uri ~ "newton"` is no longer `unexpected character "~"`. Every rule of `matches` carries over: unanchored unless the pattern anchors, case-sensitive except under `~*`, string forms for a number receiver or pattern, either side any expression (`title ~ pattern` is field-vs-field), the OQX regex baseline (a construct outside it is rejected by name, a malformed pattern is `invalid regular expression`, raised when evaluated). **Absent follows OQX, not SQL**: `absent ~ "x"` is false, so `absent !~ "x"` is **true** (Postgres would yield NULL for both). Non-associative like the rest of the level (`a ~ b ~ c`, `a ~ b == c` are `comparisons do not chain`); `!`/`not` bind tighter, so `not a ~ b` is `(!a) ~ b` — write `a !~ b` or `not (a ~ b)`. Lexer: `!~*`, `!~`, `~*`, `~` are single tokens scanned longest first (`!~` wins over `!`, so `name!~"B"` is `name !~ "B"`; `~*` wins over `~`, so `x~*y` is `x ~* y`; `*` alone is still multiplication). **AST**: the operators are `binary` nodes carrying the operator as written (`op: "~" | "~*" | "!~" | "!~*"`; `RegexOp`, `REGEX_OPS`, `isRegexOp` exported) — not desugared in the tree, so `print` writes `a ~ b` back and the round-trip law holds over every fixture; evaluation goes through the same method dispatch as `.matches(…)`, so a host's `matches` and its `regexDialect` apply. Planners: a regex operator is never translated to SQL (the SQLite adapter leaves it residual, as it leaves the call) and is never raise-free (`exprRaiseFree`). `LANGUAGE_VERSION` 0.22.

## [0.21.0] - 2026-10-13

### Minor
- **OQX 0.21 — template literals** (`spec/oqx` 0.20 → 0.21; new suite `template-literals` (50 cases) + 2 in `errors-eval`: 1258 → 1310 fixtures). `` `text ${expr} text` `` is a backtick-delimited **string value** with `${…}` interpolations, usable wherever a value stands — a `select` item (`` label: `${title} (${era})` ``), a `where` operand, an `order by` key, a function argument or method receiver, the haystack of `in`, a nested block's item reading the enclosing row (`` jobs collect { label: `${^title}: ${employer}` values } ``). Semantics (SEMANTICS §7b): the text and each interpolated value's **string form** (§7: a number without a fraction when integer-valued, `true`/`false` as the words) concatenated; **absent propagates** — any absent interpolation makes the whole literal absent, as `+` does; **a list, a record or a range cannot be interpolated** — an eval error `cannot interpolate … it is a list / a record / a range` (where `+` leaves such operands unspecified, a template literal refuses them); every interpolation is evaluated, in order, before the result is decided. Lexically (GRAMMAR §1, §4): the text decodes with the **same escapes as a string** (`\n` `\t` `\r` `\0`, `\<c>` for any other `<c>` — so `` \` `` keeps a backtick, `\$` a dollar that opens nothing, `\\` a backslash); **newlines are kept verbatim** (a literal may span lines); a `$` not followed by `{`, braces outside an interpolation and quotes are text; an interpolation holds one full expression with **balanced braces**, so it may hold a `{ … }` block (`` `${jobs single { employer values where primary }}` ``) or another template literal, to any depth, read at the enclosing scope depth (`^`, `N^` as usual). Errors: `unterminated template literal at N` and `` unterminated ${…} interpolation … `` are lex errors; `` empty interpolation `${}` `` (offset of the `${`) and `expected '}' to close the `${…}` interpolation` are parse errors; a template literal is a literal — not a receiver, not a bracket receiver, and an unaliased item needs an alias. **Bindings**: a tagged-template fragment that ends inside a backtick literal is the lex error `unterminated template literal … a ${…} binding cannot stand inside a backtick literal` (fragments lex independently). **AST** (AST.md): new node `template { parts: (string | Expr)[] }` with `parts` strictly alternating decoded text strings and expressions (odd length, text first and last: `` `${a}` `` is `["", a, ""]`); the text parts are plain strings, not nodes — `visit`/`transform` skip them; `CHILDREN.template = [parts]`; `isExpr` true; `build.template(parts)`; a `template` node spans its backticks, each interpolated expression itself. **Printer**: a template literal prints as one, its text escaped (`\\`, `` \` ``, `\$` before a `{`, the control escapes) and each interpolation as `${…}`; round-trip law holds over every fixture. Lexer: new token types `tmpl_start` / `tmpl_text` / `tmpl_interp_start` / `tmpl_interp_end` / `tmpl_end`, a mode stack per fragment; the backtick is no longer an `unexpected character`. Planners: the SQLite adapter leaves a template residual (not translatable); `exprRaiseFree` is false for a literal with an interpolation (the data decides whether it raises). `LANGUAGE_VERSION` 0.21.
- `@omgbase/oqx-syntax`: `LANGUAGE_VERSION` 0.21; new token classes `template` (`string.template.oqx`) and `interpolation` (`punctuation.section.interpolation.oqx`); every grammar enters a template state at the backtick, re-enters the language at `${` and tracks the braces of the interpolation (TextMate begin/end rules `template` / `template-interpolation` / `template-block`, Monarch states `template` / `templateInterpolation` / `templateBlock`, a mode stack in the CodeMirror stream state, a Prism `template` token whose interpolations re-enter the grammar through `rest`, braces balanced to three levels); the backtick left `ILLEGAL_CHARACTERS`; `TEMPLATE` / `TEMPLATE_LITERAL` exported; backtick auto-closing pairs; assets regenerated; parity over every fixture.

## [0.20.0] - 2026-10-11

### Minor
- OQX 0.20 (`spec/oqx` 0.19 → 0.20; 1188 → 1258 fixtures, three new suites `tuples`, `identity`, `cardinality`):

  - **`follow` loses its options block.** A brace after *any* destination opens that destination's block (`follow children { depth 2 }`, `follow a, children { id != "root" }`, `follow entries(kids) { where … }`), with the 0.17 body rules. Two clauses belong to a destination block alone, after `where` in the fixed order: `depth <1..8>` (this destination expands a frontier row only while its `$depth < n`) and `frontier <expr>` (an occurrence reached through this destination for which it holds is a frontier; read with `^` the walk's enclosing scope; seeds are never frontiers). The former `where` option is the block's `where`; `by` is gone. When several destinations reach a row in one step the first governs the occurrence. **The body that carries the `follow` may carry `frontier <expr>` too** (Brendan, 2026-10-11): it applies to the SEEDS — a seed for which it holds (read in the seed's own scope, `^` the enclosing scope, like `where`) is `$stop == "frontier"` and is not expanded, while it stays in the result — so every block that feeds rows into the walk says which of its rows are frontiers, and the frontier relevant to the current `$it` is defined separately from each destination's. The clause order of every body is `select from where frontier follow order by limit offset` (a destination block's adds `depth` after `frontier`); a body-level `frontier` without a `follow` is the parse error `` `frontier` needs a `follow` ``, a body-level `depth` an error naming the destination block; inside a destination block `frontier` is always the destination's. AST: `follow` keeps only `destinations`/`distinct`; `subquery` gains `frontier`/`depth`, `query` gains `frontier`; `print` writes `follow x collect { where … depth 2 }` and a body's `frontier` between `where` and `follow`.
  - **Tuples.** `(e1, e2, …)` with two or more elements is a value and a receiver: the elements concatenated with one level of flattening (a collection contributes its items, a row itself; an absent element nothing, a `null` is kept; duplicates kept). `size((a, b))`, `"x" in (tags, aliases)`, `(mom, dad, siblings) { name values }`, `follow (before, after) { depth 2 }` (one destination over the union). New AST node `tuple { items }`.
  - **Identity is `$key`.** One meaning — the key a row is known by — for `follow` cycle detection, the per-step union, `follow distinct`, `distinct` over unprojected rows, `is`, and reading `$key` on any row. The default is the host's identity through a new `DataContext` seam (TS: optional `identityOf(row)`, replacing the required `identity`, which stays as a deprecated alias for one minor; Rust: `identity` now has a structural default), else the row's structural value; an entry's identity is its key. The language never names an `id` property: the "`id` if present" rule is removed, and the in-memory `DefaultContext` names no identity. A block may project `$key: <expr>` to give the rows it yields that identity (`select name, $key: email from people follow next { $key: email }`); in a destination block `$key:` is not a column. Caveat: identities compare as values across the whole walk, so destinations that can reach the same rows should project the same `$key`.
  - **Result shape by receiver cardinality.** In row position an array is a collection and a non-array object is one row: a `collect` over it — `doc { title }`, `title from doc`, a nested `d: dst { title }` — yields the one record (or absent when filtered out; `doc { status == "active" }` is a conditional reach-through), not a one-element list; `values` the one value; `first`/`single` that object. A scalar in row position is an eval error (`` `s` is a string ("abc"), not a collection or an object ``) instead of a one-row collection — `list(s)` says it explicitly. A `from` re-projection or a `follow` makes the result plural. Hosts say which of their objects are collections through the new optional `DataContext.isSingle` (TS; default: a non-iterable object is one row) / `is_single` (Rust; default `true`). TS `OqxResult` for `collect` gains `single: boolean` (`unwrap` yields the record or `null`); Rust gains `OqxResult::Record(Option<Value>)`.
  - **Sugar closures.** `x { … }` ≡ `x collect { … }` wherever a value is accepted, function arguments included (`size(children { is checked })`); `x distinct { … }` ≡ `x collect distinct { … }`.

  omgbase binding (surface stays 3.0; the dialect follows the language):

  - `DataContext.identityOf` (TS) / `identity` (Rust) answers a store row's id for every kind (`doc_id`, `block_id`, `node_id`, `edge_id`), so `$key` on any hit is its id and walks dedup by it as before; the binding no longer relies on the removed `id`-property rule.
  - The statically single relations `doc`, `block` and `dst` hand out an absent-single marker when they have no row, so `dst { title }` on a link row is one record and, on an external or dangling link, absent — not `[]`; as a value the marker is absent (`dst == null`, `has(dst)`, `dst.title` unchanged). The Rust context's `is_single` marks the lazy root scans as collections.
  - The `graph` tool compiles to `follow distinct <dir>_links collect { from <dst|doc> depth <n> }`; `query_syntax`, the `query` tool description, both help cards, `docs/query-language.md`, `docs/graph-and-query.md`, `docs/mcp-api.md` and the OQX tutorial describe the 0.20 forms (body-level `frontier` included); the planners treat a destination block's `frontier`/`depth` as its own, never push a tuple down, and a body with `frontier` plans like one with a `follow` — in memory (pinned on both sides). `spec/surface` `query-follow::body-frontier-keeps-seeds-unexpanded` walks the processes with the unverified one kept but not expanded.
  - `spec/surface` fixtures using the old options block are rewritten to the destination-block forms (`… collect { from dst depth 2 }`; `by type` → `{ $key: type from dst }`) and regenerated; `spec/cli` and `interop.json` regenerated with them.
  - `@omgbase/oqx-syntax`: `LANGUAGE_VERSION` 0.20; `FOLLOW_OPTIONS` → `DESTINATION_CLAUSES` (`frontier`, `depth`; `by` is no longer a word of the language), assets regenerated.

## [0.19.0] - 2026-10-10

### Minor
- OQX language 0.19 — outer-reference `follow` destinations take the implicit `collect`. A `follow` destination whose receiver is headed by an outer reference (`^docs`, `^^root.rel`, `0^docs`, `^$it.docs`, with any member chain) can never be a plain destination (plain destinations are relations of the current row), so a `{` right after it now opens a **destination block** with the implicit `collect`: `follow refs(before), ^docs { where ^$path in list(after) }` walks `before` references forward and, backward, every document whose `after` names the frontier row — exactly `^docs collect { … }` with the 0.17 body rules (where-first, projections). Until 0.18 that query failed with the outer-reference error, because the 0.17 carve-out reserved a brace after the last destination for the options block. Any other receiver (a bare relation, a call like `refs(before)` or `entries(kids)`, a binding) keeps that reading: a brace after it is the options block when it is the last destination (`follow children { depth 2 }`, `follow a, children { depth 2 }`) and the "a destination block needs its consumer" error when the brace holds a predicate. An options block may still follow a trailing destination block (`follow ^docs { where … } { depth 2 }`). A plain `follow ^children` (no brace, no consumer) is still an error; its message now names both block spellings: `` `follow` takes a relation of the current row (`follow <relation>`); an outer reference walks a root collection only as a destination block — `follow ^docs { where … }` or `follow ^docs collect { … }` ``. Fixtures: 25 new cases across `follow`, `sugar`, `errors-parse` and `ast` (1188 total); the 0.17 sugar case "an outer-reference destination with a brace is the outer-reference error" is replaced by its positive form. `LANGUAGE_VERSION` is 0.19 in both engines and in `@omgbase/oqx-syntax`; the `query_syntax` reference (`@omgbase/core`, `omgbase-surface`) describes the new rule.

## [0.18.0] - 2026-10-10

### Minor
- **OQX 0.17 — join syntax sugar** (`spec/oqx` 0.16 → 0.17; `cases/sugar.json`, 134 new cases, 1131 in all; GRAMMAR §2/§4, SEMANTICS §5b/§14, AST.md). Everything that is pure sugar desugars **in the parser** to existing nodes, so the optimizer, the pushdown planners and `print` see the explicit form; two shapes are new.

  - **A receiver block without a consumer is `collect`**: `x { … }` ≡ `x collect { … }` in select position, where position and as a whole query (`docs { age > 15 }`). Carve-out: after the last `follow` destination a brace is still the options block (`follow children { depth 2 }`); a destination block keeps its consumer.
  - **Where-first bodies**: a block whose leading expression is *syntactically* a predicate (a comparison, `in`, `&&`/`||`, a prefix `!`/`is`/`not`, an infix `is`, a call, a literal, a binding, a parenthesized expression, a postfix `!` or bracket chain, a consumer test — anything that is not a bare name, a dotted navigation or a lift) drops `where`: `people exists { age > 50 }`, `jobs collect { pay > 2 }`. Bare names stay projections (`docs { is active }` is the bare-field filter); `{ name where age >= 18 }` keeps the keyword; `{ age >= 18, name }` is an error suggesting that form. The top level is unchanged: `age > 15 from people` is still the parse error (where would precede from).
  - **Brackets**: `x[p]` → `x first { where p }`; `x[p]!` → `x single { where p }` under a `required` (zero matches is the required error, many the `single` error); `x[n]` / `x[${i}]` → `x first { offset n }` (out of range is absent; a non-integer binding is the `offset` eval error); `x[n]!` → required positional. Chains compose (`refs(company)[0].name`, `jobs[pay > 2][0]`); a negative or fractional literal index is a parse error; `[`/`]` are tokens.
  - **Postfix `!` = required** — new node `{ kind: "required", expr }` / `Expr::Required`: the value, or the eval error `` `<expr>!` is absent `` (`on <id>` when the row has a scalar identity). Never a filter or a coercion (`0!`, `""!` are values); tightest precedence (`refs(c)[0]!.name` vs `refs(c)[0].name!`); a `!` right after a complete operand is postfix, a `!` at operand start is the negation (`!=` stays one token: write `a! == b` with the space).
  - **`is` / `not` / `and` / `or`** become keywords (reserved: `from where select is not and or` + the literal words). Prefix `is x` ≡ `!!x`, `not x` ≡ `!x`. Infix `x is y` / `x is not y` — new `binary` ops `"is"` / `"is not"` (`BinaryOp::Is` / `IsNot`) — compare **identity** per SEMANTICS §16 (a row's `id` when present, else structural), so `$it is ^$it` compares rows and for scalars `is` ≡ `==`; comparison precedence, non-chainable. `and` / `or` are exact synonyms of `&&` / `||` (same nodes, precedence, short-circuit and value semantics; `print` still writes the symbols). `in` over rows is unchanged (deferred).
  - **Alias reuse in `select`**: an item may reference the items to its left (`boss: ^people[id == ^manager], bossName: boss.name`), inlined by `resolveAliases` / `resolve_aliases` like a `where` alias; a reference to an item to the right is a parse error (a cycle when it refers back). **Behavior change:** `a: b, b: a` is now the cycle error (it was a field swap), and `senior: age > 50, s: senior` projects the alias (it was the row field `senior`).
  - **A directive may stand in value position** (`jobs first { }.pay`): this is how `print` writes a bracket chain back; `op` joins the `Expr` family by position (`isExpr` stays false for it; `transform` rebuilds it without handing it to the mapping). AST.md §8 records the additions (minor; nothing renamed or removed).
  - Existing fixtures that turned from error into meaning: `people exists { age > 50 }`-style blocks (`where` ×4, `errors-parse` consumer-after-projection re-queried as `{ name, jobs exists { } }`, `projection` call-in-block re-queried as `{ name, has(budget) }`), the `[` lex-error case (now a token).
  - **omgbase binding**: the pushdown planners decline `is` / `is not` (identity is the engine's structural notion, not SQL's `IS`), `required` and value-position directives (they may raise), so they stay residual; `query_syntax` gains a "Sugar" block; `docs/query-language.md` §3.6. The surface fixture `implicit-where-in-block` re-queried as `{ kind == "md:task", name }` (still the loud error pointing at `where`).
  - `@omgbase/oqx-syntax`: `[`/`]` are bracket punctuation (no longer lex errors), `is`/`not`/`and`/`or` are keywords highlighted as word operators, `LANGUAGE_VERSION` 0.17; assets regenerated.
- **OQX 0.18 — the root scope is a row, absolute scope references, canonical `and`/`or`** (`spec/oqx` 0.17 → 0.18; `cases/absolute-refs.json` new (24), `outer-refs` +6 (the `$it is absent at the root scope` case re-queried as the root-object cases), `limit-offset` +2: 1163 cases in all; GRAMMAR §1/§3/§4/§5/§6, SEMANTICS §2/§8/§18/§19, AST.md §1/§3/§6/§8, README).

  - **The root scope is a row: the host's root object.** SEMANTICS §2 step 1 no longer reads "absent at the root": `$it` at the root scope is the host's root object, so from a top-level row `^$it` is that object, `entries(^$it)` enumerates the named roots in insertion order, `^$it.people` ≡ `^people` (and works as a receiver), `^^$it` from depth two is the same object, and `$it values from $it` is the object as one row. The seam gained **`DataContext.rootObject?(): unknown`** (TypeScript, optional — absent keeps the root row absent) / **`fn root_object(&self) -> Value`** (Rust, provided method defaulting to `Value::Undefined`); `DefaultContext` returns the roots record it was constructed with. Step 5 at the root still reads `ctx.root(name)` — a bare name is never a property of the root object — so hosts with lazy roots are unaffected, and a host-provided root-level name (omgbase will expose the repository id as `$id`, cashing in `$repo.$id` → `^$id` from depth one, `^^$id` from depth two) is readable through `root(name)`. A top-level `limit`/`offset` is evaluated in the root scope *without* its row (SEMANTICS §18): `^$it` reached through a bracket inside the bound is absent, pinned.
  - **`N^name` — absolute scope references.** An unsigned integer literal immediately followed by `^` (no whitespace) names a scope by its syntactic depth (root 0, top-level rows 1, +1 per block body, a destination block's rows one below the frontier row, a follow `where` one deeper than the frontier row — the `visit` depth): `0^docs`, `0^$it`, `1^$path`, `0^$id`, and as a lift target `1^tasks: text`. It **desugars in the parser** to the existing `outer` node (or lift) with `levels = currentDepth − N`; no new AST shape, `print` writes the carets. `N ≥ currentDepth` is the parse error `scope N does not enclose this block (the current scope is depth D)`; `1 ^x` (a space) and `1.0^x` stay the stray-`^` error. Composes with brackets, calls and receivers (`0^docs[0]`, `x[p == 0^flag]`, `entries(0^$it)`, `0^$it.docs collect { … }`, `follow 0^people collect { where manager == 1^id }`, `follow next { where prev == 1^id && 0^k == 2 }`, `limit 1^n`). Both parsers now track the scope depth of every position.
  - **Canonical `print` writes `and` / `or`** for the `where` tree's `and`/`or` nodes and for `logical` expressions (both engines); `!` stays `!`, `is`/`is not` were already words, the JSON `logical.op` stays `"&&"`/`"||"`. Consequence: every query text omgbase's `graph` macro prints flips from `||` to `or` — the pinned `graph` query strings in `spec/surface` (`reads.json`, and the `omgbase-surface` unit test for the multi-root seed) are regenerated; nothing else in the surface fixtures changes.
  - **omgbase binding** (`@omgbase/core` `oqx-js/context.ts`, `omgbase-surface` `context.rs`): the root object is the repository root (`$repo`), so `^$it` from a top-level row is `$repo` and `^$it.docs` the docs scan. The `^docs`/`$repo` redesign and the `$id` root name are a separate change.
  - `@omgbase/oqx-syntax`: the `N^` lexeme highlights as one outer-reference token (`lift`), `LANGUAGE_VERSION` 0.18; assets regenerated.

## [0.16.0] - 2026-10-09

### Minor
- **OQX 0.16 — the AST is a first-class contract** (`spec/oqx/AST.md`, fixtures `cases/ast.json` + `cases/ast-spans.json`, 70 new cases; 959 in all). Both engines now produce one normalized tree a tool can reflect on without re-parsing:

  - **Spans on every node**: `span: [start, end)` in Unicode code points over the raw source (a template's `rawSource`, where a binding occupies its `${n}` marker). The TypeScript lexer counted UTF-16 units; it now counts code points like the Rust one, so the `(at offset N)` of a lex/parse error is the same number in both engines. `toUtf16(span, source)` converts for editors.
  - **Normalized shape**: `kind` on every node (`query`, `subquery`, `follow`, `order` added), optionals materialized (`where`/`limit`/`offset`/`countCmp: null`, `distinct`/`values: false`), operators and consumers serialized as their source words, the never-produced `Expr.index` variant removed. `toJSON(query)` / `ast_to_json(&query)` emit `{ "oqx": "0.16", "kind": "query", … }`; the Rust crate derives serde under the `json` feature (`query_from_json` reads it back).
  - **`where` keeps its surface form**: the parser no longer inlines `select` aliases into `where` (it only validates them — every `errors-parse` fixture is unchanged); the substitution is the exported pure `resolveAliases` / `resolve_aliases`, applied exactly once by the run entry points (`oqx`, `run`, `execute`, `runQuery`; `run_query`, `execute`). **An `Engine.run` now evaluates the query it is given** — code that drives `InMemoryEngine`/`PlannedEngine` directly with a query whose `where` uses aliases must resolve first (resolution is not idempotent: `name: name.upper() … where name`).
  - **Traversal**: `visit(root, { enter, leave })` with `{ path, clause, depth }` (scope depth, 0 = root) and `transform(root, f)`, both driven by one child-key table (`CHILDREN`; Rust `walk::visit`/`transform` with a `Visitor` trait, `Node`, `Clause`); `stripSpans` / `strip_spans`; builders `build.*` / `oqx::build::*` for hand-made nodes (empty span `[0, 0]`).
  - **Canonical printer**: `print(node)` / `print_query` — single spaces, `select` written at the top level, every item aliased, double-quoted strings, minimal parentheses from the precedence table; `printTemplate` → `{ strings, count, indices }` for a tree with bindings (`print` throws, new error stage `print`). Law, enforced by both spec runners over every fixture query: `strip(parse(print(parse(q)))) ≡ strip(parse(q))`.
  - **Migration** for anyone constructing AST literals (after 0.14's `receiver` → `destinations`): add `kind` to `Query`/`Subquery`/`Follow`/`OrderSpec`, `span` to every node, write the materialized fields (`limit: null`, `countCmp: null`, `distinct: false`, `values: false`), drop `index`; or use `build.*`. Rust: struct variants gained `span` (match with `..`), `Expr::Lit(v)` is `Expr::Lit { value, span }`, `Token` gained `end`.
  - **omgbase** (`@omgbase/core`, `omgbase-surface`): the runner's `$self` row-function rewrite is a `transform`, the `semantic("…")` scan a `visit`, aliases are resolved once before the runner's own rewrites; the `graph` macro builds its `follow` walk with the builders and `print`s it instead of splicing strings — the generated query text and every `spec/surface` result are unchanged. `@omgbase/oqx-syntax`'s `LANGUAGE_VERSION` moves to `0.16` (assets regenerated).

## [0.15.0] - 2026-10-09

### Minor
- OQX language **0.15**: the intrinsic naming the current item is **`$it`**; `$value` is no longer an intrinsic and has no synonym. `$it` is the scope's row itself — the top-level row, a nested block's inner item, each element of a scalar collection, the entry's value inside `entries(x)` — absent at the root, with `^$it` the enclosing row, `$it.field` navigation, `$it values`, `$it` as a `follow … { by $it }` identity. A row property literally named `$it` is shadowed by the intrinsic. `$value` is now an ordinary property name under SEMANTICS §2 step 5, exactly like the non-metadata `$` names since 0.13: `{ "$value": 3 }` projects `3`, a row without one reads absent, over scalars it is absent, and inside an `entries()` scope it is a property of the entry's *value*. Why: "self" implies a fixed referent while the row changes per scope; "it" is the pronoun for whatever is being handled; keeping `$value` as a synonym would spell one concept two ways. `$key` is unchanged, and the `{ key, value }` record of `entries(x)` used as a plain value is unchanged (that is a value shape, not the intrinsic). **Migration:** replace `$value` with `$it` in every query (`s/\$value/\$it/g`); nothing else moves. New `intrinsics` fixtures pin the rule; every other fixture query was rewritten with its expectation untouched. omgbase's query surface (`query`, `query_syntax`, the CLI help, `docs/query-language.md`, the tutorial, `spec/surface` fixture queries) follows: a `$value` in an omgbase query now reads a frontmatter/attrs key so named.

## [0.14.1] - 2026-10-09

### Patch
- Relational patterns in nested blocks stop being quadratic. The in-memory engine
  now runs every nested block through an optimizer (`optimize/`: a logical
  `BlockPlan` per block, a `Rule` interface, a fixpoint driver) with four rules,
  each proven unobservable — same rows, lifts and errors as the scan:

  - **Correlated equality → hash probe.** `^customers first { where id ==
    ^customer_id }`, `^orders collect { … where customer_id == ^id }`,
    `^customers exists { where id == ^customer_id }`, `${customers} first { … }`:
    a top-level `&&` conjunct `local == outer` (either side) is answered from a
    hash index on the receiver built once per run (per collection and path),
    with the residual conjuncts evaluated over the bucket in receiver order.
    Multiple equalities intersect smallest-first. The index reproduces §5
    equality exactly (absent ≡ null, `-0` ≡ `0`, `NaN` matches nothing, objects
    by reference). The sound rule: every conjunct left of the equality must be
    raise-free (no call, no `single`, no lift, no bound, no out-of-range binding)
    and the outer side must be raise-free and read nothing from the block's row;
    otherwise the scan runs. A receiver is indexed when it is statically stable
    (reads only the root/bindings) or when the same collection object is probed
    twice; a receiver that yields a fresh value per enclosing row is scanned.
    5k × 5k zip: ~9 ms (the scan: seconds).
  - **Invariant block hoisting.** A block that reads nothing from any enclosing
    row and lifts nothing is evaluated once per run and its value reused.
  - **Semi/anti-join short-circuit** is kept over the probe's bucket (`exists`
    stops at the first bucket row that passes).
  - **Cardinality.** `exists`/`none`/`count` with no residual predicate are
    answered from the bucket (or receiver) size without entering a row.

  `DataContext.indexFor(collection, path)` (TypeScript) / `index_for` (Rust) is
  a new optional seam for pre-built indexes; `IndexedCollection` keys under §5
  equality (it kept `null` and `undefined` apart and matched `NaN` to itself)
  and exposes `context()` (TypeScript) so a residual's nested blocks see the
  root and reuse its indexes. `InMemoryEngine` takes `{ rules, trace }`
  (TypeScript) / `with_rules` (Rust); `rules: []` is the naive scan, and the
  conformance suites prove optimized ≡ naive — result or error, stage and
  message — over every `spec/oqx` fixture. No language change.

  A `RowIndex` may also implement `lookupRows(value)` (TypeScript) /
  `lookup_rows` (Rust): the matching rows themselves, in receiver order. For a
  statically stable receiver the engine asks the context's index **before**
  reading the collection and, when it answers rows, never materializes the
  receiver (one correlation is probed — the first whose outer side is a `^`
  reference rather than a literal — and the other conjuncts, remaining equalities
  included, stay residual in their original order; a `TraceEvent` of kind
  `lookup` reports it). A statically stable receiver is now also read once per
  run when nothing is correlated, instead of once per enclosing row. Rust:
  `index_for` returns `Option<Rc<dyn RowIndex>>` and `lookup` returns
  `Vec<usize>`, so a context can create indexes on demand.

  `DataContext::materialize(value)` (Rust) / `materialize?(value)` (TypeScript)
  is a new optional seam, default identity: a context that hands out a stand-in
  for a collection it has not read yet (a lazy table handle) resolves it here.
  The engine calls it on every value it is about to observe as a value — an
  operand, an argument, a projected item, an `order by`/`distinct` key, a
  `where` scalar, a lift — and never in row position (the source, a receiver, a
  `from`, a `follow` destination), where the value reaches `to_rows`/`index_for`
  as handed out. The Rust engine's execution path was folded to mirror the
  TypeScript one: one `access` for every consumer (the `follow` seeds included),
  `scan`/`materialize`, a `memoized` helper for invariant plans, `outer_value`,
  and `lookup_order`/`residual_without` in `optimize`; optimized ≡ naive over
  every fixture, same perf.

## [0.14.0] - 2026-10-06

### Minor
- OQX language **0.14** (`spec/oqx/VERSION`): `follow` gains correlated successor
  predicates and destination lists.

  - **`^` in the follow `where` is the frontier row.** `follow R { where P }` now
    reads `P` in the candidate's scope whose parent is the row being expanded, so
    `follow doc.in { where before.contains(^$path) }` steps only into rows that
    name the row they were reached from; `^^name` is the walk's enclosing scope.
    Before, `^` skipped the frontier row and read the enclosing scope (the root
    for a top-level walk), so a correlated predicate silently never held.
    `frontier` and `by` are unchanged (`^` there is the enclosing scope).
  - **Destination lists.** `follow a, b, …` walks the union of several
    destinations; each is a relation of the current row or a **destination
    block** — a select-position `collect`/`first`/`single` block re-evaluated per
    frontier row with `^` bound to it (`follow ^people collect { where manager ==
    ^id }`, `follow before, ^docs collect { where after.contains(^$path) }`).
    Within one expansion step the successors are unioned by identity — the
    walk's identity, so `by E` governs it: a relation holding a node twice now
    yields one successor, and under `by type` same-type siblings reached in one
    step are one node (the surface case `query-follow::by-rekeys-identity` goes
    from 8 to 5 hits). `frontier`, `depth`, `where`
    and `by` apply to the whole walk; `$ordinal` stays `(depth, path)`.
  - AST: `Follow.receiver` becomes `Follow.destinations` (TypeScript
    `(Expr | OpNode)[]`; Rust `Vec<FollowDestination>` with `Relation(Expr)` /
    `Block(OpNode)`). omgbase's query rewriters and planners read the new shape;
    `@omgbase/oqx-syntax` pins `LANGUAGE_VERSION` to `0.14`.
  - 27 new fixtures in `spec/oqx/cases/follow.json` (877 cases in 29 files).

## [0.13.0] - 2026-09-26

Language `0.13` (`spec/oqx/VERSION`; `LANGUAGE_VERSION` is `"0.13"`). One
scoping rule changed; the spec now has 850 fixtures in 29 files (15 new, in
`cases/intrinsics.json`; no existing expectation moved).

### Changed (breaking) — semantics
- **Intrinsic names fall through to the row where the scope carries no such
  metadata** (SEMANTICS §2 steps 2–3, §20, §21). `$key` is metadata only in an
  `entries()` scope; `$depth`, `$stop`, `$leaf`, `$frontier`, `$ordinal` only
  on a `follow` occurrence. Anywhere else the six names are ordinary property
  reads of the row (step 5): a plain row `{ "$depth": 3, "$ordinal": 7 }`
  projects `3`/`7` at the top level and inside a nested `collect`; a `where`
  on `$depth` without a `follow` is an ordinary predicate (no seed/post-walk
  split); `order by $ordinal` over rows without the property is unchanged
  (absent sorts last). Inside a nested block within a `follow`, a bare `$depth`
  is now the nested row's own `$depth` property (absent unless the data carries
  one) and `^$depth` is still the occurrence's. Where the metadata exists it
  wins over a same-named row property, so nothing inside a `follow` changes.
  Before, the six names read absent everywhere they were not metadata.
  **Why:** omgbase's blocks carry a `$depth` and `$ordinal` of their own that
  the recursion intrinsics shadowed outside a `follow`; `spec/surface` §9 had
  pinned this as a candidate minor.

### Added
- `DataContext.get` is documented as the host's error channel: a throw (an
  `OqxError` with stage `"eval"`, or any error) rejects the read and is the
  query's error. The behavior is unchanged; the Rust crate's `DataContext::get`
  now returns `Result<Value>` to match.

## [0.12.0] - 2026-09-25

**OQX is now a language with a specification and two implementations.** The
spec lives at `spec/oqx` in the monorepo: `GRAMMAR.md`, `SEMANTICS.md`, and
835 executable fixtures in 28 files that this package and the Rust
crate `oqx` both run. **Versioning changed accordingly:** the language version
is `spec/oqx/VERSION` (`0.12`) and every implementation's version is
`<language>.<patch>`, so `@omgbase/oqx 0.12.x` and the `oqx` crate `0.12.x`
both mean "the 0.12 language"; the patch digit is per implementation. The
package exports `LANGUAGE_VERSION`.

Everything below follows one principle, applied without exception: **least
surprise.** Where the reference behaved by JavaScript accident, it now does
what a careful user would predict.

### Changed (breaking) — semantics
- **Identity is structural.** `distinct` over unprojected rows and `follow`
  cycle detection/dedup use the `id` property when present, else the row's
  structural value (deep equality, key order ignored). Previously identities
  were stringified, so every id-less object collided as `[object Object]`
  (`count distinct { }` over two different objects gave 1; `follow` over
  id-less nodes marked every successor a cycle) and `1` equalled `"1"`.
- **No cross-type ordering.** `<  <=  >  >=` and range coverage order only
  number/number and string/string; every other pair, including booleans and
  anything absent, is false. `1 < "2"` and `"3" in 1..5` were true.
- **Strings order and measure by Unicode code point**, not UTF-16 code unit:
  `"😀".size()` is 1 and astral characters sort after the BMP.
- **Own enumerable properties only.** Property reads (`name`, `.name`,
  `^name`), `has()`, `in` over an object, and `entries()` never see inherited
  members (`has(toString)` is false). Arrays expose only their integer
  indices — `.length` is absent; use `size()`. Primitives have no properties.
- **Absent propagates.** Any arithmetic with an absent operand is absent,
  including `"a" + missing` (was `"aundefined"`) and `null + 1` (was `1`).
  `.lower()` / `.upper()` on absent are absent (were `"undefined"` /
  `"NULL"`).
- **Regex is an OQX concern.** An invalid `matches()` pattern raises
  `OqxError` (`eval`, `invalid regular expression`) instead of a raw
  `SyntaxError`. Lookaround and backreferences are rejected (`not supported in
  OQX`) so the dialect is the portable intersection.
- **Ranges never appear in results.** Projecting a range value is an error
  (`a range … cannot appear in a result`); no range covers an absent value,
  however open.
- **`&&` and `||` evaluate strictly left to right** with short-circuit; the
  engine no longer reorders conjuncts by cost, so `false && bogus()` never
  errors and `true && bogus()` always does.
- **`single` reports the true row count** in its error.
- **`$ordinal` path components compare as values** (numbers numerically,
  before strings), not as text: `[1, 9, 10]`, not `[1, 10, 9]`.
- **Bindings out of range** (`run(query, { values })` with fewer values than
  the query references) raise `OqxError` instead of reading `undefined`.

### Changed (breaking) — grammar
- **`!` has one precedence everywhere:** a prefix operator binding tighter
  than comparison, applied to the operand right after it. `where !a == b` is
  `(!a) == b` (it negated the whole comparison before); `!jobs exists { … }`
  and `!(a == b)` work as written.
- **Parenthesized scalars work in `where`:** `where (a + 1) > 2` was a parse
  error; a group followed by an operator is a scalar.
- **`follow distinct` requires a relation** (`follow distinct { depth 2 }` no
  longer treats `distinct` as the relation name); `follow ^rel` is a clear
  error.
- **Open-ended ranges stop at clause words** (`in ..5 order by a`); a range
  with no bound at all is an error.
- **Duplicate projection names are an error** (`a: 1, a: 2` last-wins is
  gone), including a dotted default key colliding with an alias.
- **Malformed numerals are lex errors:** `1e`, `1e+`, `1.`, `.5`, `xs.0`.
  `1..5`, `1...5`, `..5`, `1..`, `1.5..2.5` are unchanged.
- **Top-level `limit ^n` / `offset ^n`** are parse errors (`no enclosing
  scope`); they were always absent and failed at run time.
- **`true` / `false` / `null` are literals in every position;** as a receiver
  or follow relation they error instead of resolving a root by that name.
- **Lifts (`^name:`) outside a where-position `collect`** are parse errors
  instead of silently doing nothing.
- **Chained comparisons** (`a == b == c`) error clearly; **stray tokens** after
  a query or in a block get a located message; clause words without their
  clause (`order age`, bare `follow`, `limit x`) say what they need.

### Changed (breaking) — regular expressions
- **`matches()` compiles the OQX regex baseline, not a JavaScript `RegExp`.**
  The baseline (SEMANTICS §11) is a fixed grammar — literals and escaped
  metacharacters, `\n \t \r \f \v`, `\uXXXX` / `\u{…}`, the classes
  `\d \D \w \W \s \S` with spec-fixed sets (`\d` = `[0-9]`, `\w` =
  `[A-Za-z0-9_]`, `\s` = one listed set), `\b \B` over that `\w`, bracket
  classes, `.`, `^ $`, the quantifiers and their lazy forms, `|`, `(…)`,
  `(?:…)`, `(?<name>…)` — and the pattern is validated and rewritten before
  `RegExp` sees it (`src/regex.ts`). **The line terminator is `\n` alone**
  for `.` and for `m`-mode anchors (`\r`, U+2028, U+2029 are ordinary
  characters), and `.` consumes a code point. Every construct outside the
  grammar is an eval error naming it (`an inline flag (?i) is not supported in
  OQX regular expressions`): lookaround and backreferences (already rejected),
  now also inline flags `(?i)` / `(?i:…)`, `\p{…}`, `\x..`, `\c.`, octal
  escapes, identity escapes of non-metacharacters, possessive quantifiers,
  atomic and comment groups, `(?P<…>)`, `\A \z \Z \G \K \Q \E`, POSIX and
  nested classes, class set operations, `[\b]`. Malformed patterns that
  `RegExp` tolerated (`a{`, a lone `]`, `a**`, `[]`, `[^]`, `(?<n>…)` twice)
  are `invalid regular expression`.
- **Flags are an explicit second argument**: `matches(pattern, flags)` with
  `flags` a string of distinct letters from `i` (simple case folding, so `é`
  matches `É`), `m`, `s`. Anything else is an eval error: `unknown regex
  flag` (`"g"`, `"I"`, a non-string) or `duplicate regex flag`. There is no
  inline flag syntax.
- **Engine-native dialects are a host opt-in, not query syntax.**
  `DataContext` gains an optional `regexDialect: "oqx" | "native"` (default
  `"oqx"`); `new DefaultContext(roots, { regexDialect: "native" })` hands
  patterns to `RegExp` unvalidated with the `u` flag plus the given flags —
  implementation-defined, not portable, untested by the spec. `DefaultContext`
  answers `matches` itself so it can read the dialect; `BUILTIN_METHODS.matches`
  stays the baseline, and `semantics.regexMatches(recv, args, dialect)` is the
  helper for custom contexts. `compileRegex(pattern, flags?, dialect?)` and the
  `RegexDialect` / `RegexFlags` types are exported.
- Fixtures: the `matches` cases moved from `strings.json` to a new
  `regex.json` (21 moved, 98 added), pinning each baseline construct, the
  `\n`-only line terminator, ASCII `\d \w \b`, the `\s` set, code-point `.`,
  flags, and one rejection per construct.

### Documentation
- Integer-like object keys enumerate first in JavaScript before OQX sees the
  object; this is a host fact the reference cannot undo, and fixtures must not
  depend on the relative order of integer-like and other keys.

## [0.11.0] - 2026-09-24

### Changed (breaking)
- **Clause order is fixed** (omgbase ADR-020). Within one clause body — the
  top level or any consumer block — clauses appear at most once each, in
  exactly this order: `select … from … where … follow … order by … limit N
  offset N`. Every clause is optional except a top-level `from` (the
  `<receiver> <consumer> { … }` form supplies its own source). A clause out
  of order is a parse error that names the order (`` `select` must come
  before `from` — OQX clause order is select, from, where, follow, order by,
  limit, offset ``); a second `from` in one body is a duplicate. The
  order-flexible grammar (`from ${people} select name where …`, `limit 1 name
  from …`, `offset 1 limit 1`) no longer parses.
- **Only `select` may drop its keyword, and only when it is the first clause
  written** (`name, age from people`). Every other clause always carries its
  keyword, so a predicate is never implicit: the `looksLikePredicate` shape
  heuristic is gone. **A block now needs `where`** — `jobs exists { where
  !end }` — and a bare comparison in leading position (`exists { age > 50 }`,
  `age > 50 from people`) is a parse error that points at `where`. A bare name
  in leading position projects, as before (`count { active }` selects
  `active`).
- **The `from docs count` footgun is closed.** A bare run after `from` is an
  error; `from people count` fails at `count` with a hint — write
  `people count { … }` for the whole-query consumer, or `select count from …`
  to project a field named `count`. (Previously it silently projected the
  field.)

### Added
- **`where` may reference the same body's `select` aliases.** Implemented as a
  compile-time inline rewrite (not a second execution pass): after a body is
  parsed, each bare identifier in its `where` that names an alias is replaced
  by the alias's expression, so the engine and any pushdown planner see an
  ordinary predicate. An alias shadows a same-named row field inside `where`;
  an alias's own name inside its own expression is still the field
  (`name: name.upper()` is not recursive); a chain of aliases that returns to
  one being resolved (`a: b, b: a … where a`) is a parse error; an alias whose
  value is a `collect`/`first`/`single { … }` block may stand alone as a
  where leaf (non-empty test) but not inside an expression. Each body rewrites
  only against its own `select` (nested blocks and `follow` blocks are their
  own scopes); `^name` is never an alias. `order by` is unchanged — it reads
  row fields, not aliases.

## [0.10.2] - 2026-09-23

Moved into the omgbase monorepo (`packages/oqx`, via `git subtree` — full
history preserved); package name, API, and zero-dependency boundary unchanged.
`repository`/`homepage`/`bugs` metadata now point at the monorepo. No code
changes beyond dropping one unused import.

## [0.10.1] - 2026-09-23

Metadata and documentation only; no code changes.

### Added
- `LICENSE` file (MIT) — `package.json` previously said ISC with no license text.
- Package metadata: `author`, `repository`, `homepage`, `bugs`, `keywords`,
  `sideEffects: false`, and a single consistent `description`.
- This changelog, shipped in the package.
- GitHub Actions CI (typecheck, test, build on Node 22 and 24).
- README: an "Exports" reference for every public export, the
  `DataContext.callFunction` / `callMethod` extension seam (and the
  "unknown function" pitfall of a context that does not delegate to the
  builtins), `OqxError` and its `stage` discriminator, an `IndexedCollection`
  example, `SqliteTableOptions` fields, string-literal escapes, `has(x)` and
  array `contains`, and a License section.

### Changed
- `engines.node` is now `>=22.13.0` — the floor at which `node:sqlite` (used
  only by the `./sqlite` subpath) is available without a flag. The main entry is
  plain ES2022 ESM and runs on older Node in practice.
- README "Requirements" states the real floors (see above) and that the package
  is ESM-only.

### Fixed
- README referred to `oqx.semantics`; the scalar contract is the named export
  `semantics`.

## [0.10.0] - 2026-09-22

### Added
- `entries(x)` builtin: the explicit bridge from a record to a collection of
  `{ key, value }` entries. Objects yield own enumerable pairs in insertion
  order, arrays yield `(index, element)`, `Map`s yield their entries; absence,
  scalars, and ranges yield nothing. A plain object is still **not** iterable —
  `from ${obj}` is one row.
- `$key` intrinsic: inside an entry scope, the entry's key. The scope's row is
  the property's *value*, so `$value` and bare names read the value.
  `$key` exists only in entry scopes — an array element has no implicit index.
- A free-function call may be a consumer receiver
  (`entries(prefs) exists { … }`) and may be navigated further.
- `semantics`: `makeEntry`, `isEntry`, `entriesOf` (the entry tag is a
  non-enumerable symbol, so `entries(x)` as a plain value reads as an array of
  `{ key, value }` records).

### Changed
- Engine: one `enter(row, parent, extra)` now creates every scope (top level,
  nested blocks, `from` re-projections, follow seeds/occurrences, fast paths).

## [0.9.0] - 2026-09-21

### Added
- `none { … }` consumer — true iff the block yields zero rows; the explicit
  complement of `exists`, and how universal quantification is spelled
  (`members none { where !active }`). Works in `where` position and as a
  whole-query directive (`{ consumer: "none", none }`). Not comparable and not a
  projection.
- `limit N` / `offset N` — bound the row set **after** `where` / `order by` /
  `distinct` and **before** the consumer reduces it, at the top level and in any
  block. `N` is a literal, a `${…}` binding, or an outer reference (`limit ^n`);
  it must be a non-negative integer (eval error otherwise). `limit`/`offset` are
  clause words only when followed by a number, binding, or `^`, so a field with
  that name still reads as a field.

### Changed
- Engine: `exists` / `none` / `count` fast paths stop at the (offset+1)th match;
  `first` / `single` caps grow by the offset; consumer ops share one `opRows`
  pipeline (matched → ordered → distinct → bounded), which also makes
  `collect distinct { ^x: … }` lifts dedup as documented.
- SQLite adapter: no SQL `LIMIT` under `first` / `single` when the query carries
  its own `limit` / `offset` (the residual applies them).

## [0.8.0] - 2026-09-21

### Added
- `$value` intrinsic — the current scope's own row, whatever its type. Absent at
  the root scope. Inside a nested block `$value` is the inner item and `^$value`
  the enclosing row. Never resolved through the `DataContext`.
- `values` projection mode — after a projection of exactly one item, the row's
  result is that value rather than a `{ name: value }` record. Works at the top
  level and inside any `collect` / `first` / `single` block; composes with
  `distinct` (dedup by the bare value). Cannot be combined with a lift.
- An unaliased projection item may be any value expression: a bare or dotted
  navigation keys by its last segment; a call / arithmetic / comparison is legal
  only under `values`, otherwise a clear "needs an alias" parse error.

### Fixed
- `{ has(x) }` used to misparse as select `has` + where `(x)`; it is now the
  alias error above (write `where has(x)`).

## [0.7.0] - 2026-09-19

### Changed
- **BREAKING:** bare names resolve **locally only**. A bare identifier reads the
  current row/scope; an absent local name stays absent and never falls through
  to an enclosing scope. Outer correlation is always the explicit `^name`
  (exactly one scope out per caret; past the root is absent).
- **BREAKING:** `DataContext.has` removed — it existed only to stop the scope
  climb; a computed relation now needs only `get`.
- A consumer receiver may start with `^` (`^people collect { … }`), since a
  named root is reachable from inside a row only as `^root`.
- Planner helpers / SQLite adapter: a bare identifier in a top-level `where` is
  now unambiguously a column of the scanned rows and is safe to push.

## [0.6.0] - 2026-09-17

### Added
- `range(s)` builtin: parse a string (`"1..5"`, `"1...5"`, `"..5"`,
  `"2026-01-01..2026-01-31"`, …) into the range value a `lo..hi` literal
  produces; a range passes through unchanged; anything else yields an absent
  range, so `x in range(bad)` is simply false. Bounds must share a scalar domain
  (numeric or ISO-8601).
- `semantics.parseRangeString`.

## [0.5.0] - 2026-09-16

### Added
- Ruby-style range literals: `lo..hi` (inclusive), `lo...hi` (exclusive high
  end), and open-ended `..hi` / `lo..`. Used mainly as the right side of `in`
  for interval membership; a range is a general value expression. Bounds
  compare via the ordering rules, so ranges work over numbers and ISO-8601
  date/time strings; an absent value is never covered.
- `semantics`: `makeRange`, `isRange`, `rangeCovers`; a `membership` branch for
  ranges.

### Fixed
- Lexer: a decimal point now binds only when a digit follows, so `1..5` no
  longer mis-lexes as `1.` + `.5`.

## [0.4.0] - 2026-09-16

### Added
- `distinct` modifier on consumers (top-level and nested): dedup the rows a
  consumer reduces by their **projected** value, keeping the first per distinct
  projection in order; an empty projection dedups by row identity. Spelled
  `<op> distinct { … }` or `select distinct …` inside the block.

### Fixed
- Parser: `looksLikePredicate` skips nested `{ … }` blocks when scanning for a
  top-level operator and recognizes a consumer directive
  (`… exists { }`, `… count distinct { } == N`) as a where-position predicate.

## [0.3.0] - 2026-09-16

### Changed
- `follow` is now a **per-path** walk: a node reached by N distinct paths yields
  N occurrences (previously collapsed by global identity dedup).
- Cycles are admitted **once** as `$stop == "cycle"` and never re-expanded
  (previously a revisit produced no occurrence).
- `$stop` categories are `interior | leaf | frontier | depth | cycle`
  (precedence cycle > frontier > depth > leaf > interior); only `interior` rows
  expand. The old `"continue"` is renamed `"interior"`.
- `$frontier` covers both frontier and depth cutoffs; `$leaf` stays "no
  successors".

### Added
- `$ordinal` intrinsic: a deterministic 1..N rank over `(depth, path)`.

### Fixed
- `follow distinct` now works: collapse occurrences to the minimal
  `(depth, path)` per identity (`by` key, else `ctx.identity`).

## [0.2.0] - 2026-09-16

### Changed
- Ship a compiled `dist/` (JS + `.d.ts` + source maps) instead of raw `.ts`.
  0.1.0 pointed `main` / `types` / `exports` at `src/*.ts`, which `tsc` rejects
  under `module: NodeNext` and Node refuses to type-strip under `node_modules`.
- Added `tsconfig.build.json` (`rewriteRelativeImportExtensions`) and
  `scripts/fix-dts-extensions.mjs` to rewrite `.ts` specifiers left in emitted
  declarations; `build`, `clean`, and `prepublishOnly` scripts.

### Fixed
- `order by <expr> desc` hoisted rows missing the sort key to the top. Absent
  now sorts last regardless of direction.

## [0.1.0] - 2026-09-14

First public release as `@omgbase/oqx`.

### Added
- The OQX language kernel: lexer, parser, AST; the `oqx` tagged template with
  typed value bindings (prepared-statement semantics); `parse`, `execute`, `run`.
- Projection (optional `select`, aliases, dotted navigation), `where` predicates,
  `order by`, consumers `collect` / `exists` / `count` / `first` / `single`,
  nested consumer directives over relations, lifts (`^name:`) including
  multi-level `^^` / `^^^` with flatten-append accumulation, `^name` outer
  references, and bounded recursion with `follow` and its intrinsics.
- `semantics.ts` — the normative scalar contract every backend must obey
  (typed/strict equality, absent-operand comparisons false, CEL-style `in`,
  absent-last sort), backed by a conformance suite.
- `DataContext` / `DefaultContext` (tier 2), `Engine` / `InMemoryEngine`,
  `QueryPlanner` / `Plan` / `PlannedEngine` (tier 3) with the pushdown helpers
  in `plan.ts`, and two adapters: `IndexedCollection` (hash-index probe) and
  `@omgbase/oqx/sqlite` (`SqliteTable`, real OQX→SQL pushdown over
  `node:sqlite`).

[0.10.2]: https://github.com/omgbase/omgbase/tree/main/packages/oqx
[0.10.1]: https://github.com/omgbase/oqx/compare/v0.10.0...HEAD
[0.10.0]: https://github.com/omgbase/oqx/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/omgbase/oqx/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/omgbase/oqx/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/omgbase/oqx/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/omgbase/oqx/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/omgbase/oqx/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/omgbase/oqx/commits/v0.4.0
[0.3.0]: https://github.com/omgbase/oqx/commit/aca739b
[0.2.0]: https://github.com/omgbase/oqx/commit/82fb99e
[0.1.0]: https://github.com/omgbase/oqx/commit/4552bb5
