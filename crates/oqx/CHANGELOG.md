# Changelog

All notable changes to `oqx` are recorded here. The format follows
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

## [0.28.1] - 2026-10-26

### Patch
- `cargo publish` verifies a crate with its default features, and `oqx` has none: the five `WORDS` tables on `Consumer`, `RelOp`, `BinaryOp`, `UnaryOp` and `LogicalOp` are read only by the serde `Deserialize` impl behind the `json` feature, so the packaged 0.28.0 build printed five `dead_code` warnings that the workspace gates (`--all-features`, `-D warnings`) never saw. The constants carry `#[cfg_attr(not(feature = "json"), allow(dead_code))]`; `cargo check -p oqx --no-default-features` is warning-free. No behaviour change.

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

## [0.25.1] - 2026-10-20

### Patch
- **Builds on Rust 1.88+ again, and says so.** `omgbase-surface` 5.0.0 did not compile on Rust 1.92 (`error[E0658]: if let guards are experimental`, `query.rs` — the static root-name check in the surface runner used an `if let` MATCH GUARD, which only a newer rustc accepts); the arm is rewritten with the `if let` inside the arm body (equivalent: the arm fell through to `_` either way). The workspace's declared `rust-version` moves from 1.85 to **1.88** — the toolchain that stabilized `if … && let …` chains, which the crates have used since store 16 — so an older toolchain is refused with cargo's clear message instead of a mid-build syntax error. Because clippy reads `rust-version` as its MSRV, the honest value also made `collapsible_if` ask for the let-chain form wherever a nested `if let` sat inside an `if`; `cargo clippy --fix` collapsed them across the workspace (51 files, every crate named above; re-indentation only, no behavior change — the diff is clippy's own rewrite). Verified: `cargo +1.92.0 check --workspace --all-targets --all-features` compiles, `cargo fmt --check`, `cargo clippy --workspace --all-targets --all-features -D warnings` clean on 1.97, and the full `cargo test --workspace` sweep.

## [0.25.0] - 2026-10-17

### Minor
- OQX 0.25 (`spec/oqx` 0.24 → 0.25): **`flatten`** (SEMANTICS §25; new suite `flatten`, 74 cases: 1473 → 1547 fixtures). `flatten <expr> [{ … }] [as <name>]` joins the fixed clause order after `follow` and before `group by` (`select from where frontier follow flatten group by having order by limit offset`; a destination block adds `depth`) and is the ONE clause that may repeat — each fans out the rows the previous produced (a cross product per row; a later one reads the names earlier ones bound: `flatten jobs as j flatten j.tags as t`). The expression is read on each row exactly as `where` is and its value split by §3's coercion with one deliberate softening: an array → one row per element in collection order (an empty one yields NO row for that parent), an object → one row, absent → one row with the name absent (Dataview's rule: a missing field never drops the row), a scalar or a range → one row with the value (`flatten` splits a value, it sources no rows from it — never the §3 eval error; it never raises on the value). Each output row IS the parent row with the name bound at the same scope depth beside the lifts (step 4 of §2: it shadows a same-named property — `flatten tags` rebinds `tags`, `flatten tags as t` keeps the list; `$it`, `^`, `$depth` unchanged), read by a later `flatten`, `group by` (a bound name is a key; an aggregate reads it per row, `rows` re-enters the rows themselves), `having`, the projection, `order by`, a template literal, `^name` from a nested block; `where`/`frontier` run before the fan-out and a select alias is not substituted into the expression. Identity (§16): a flattened row's `$key` is the PAIR `[parent identity, element identity]` (an element's own identity when it is a row or an entry — a literal `entries(x)` yields keyed rows here as in every row position — else its structural value), nested by a chained flatten and never §3b-flattened — what `distinct`, `is` and `follow` compare. Output order is parent order then element order; `order by`, the bounds and every consumer apply to the flattened rows; a single receiver fanned out is plural. The block has NO slot of its own: `flatten tags { where … } as t` is the receiver-block sugar of GRAMMAR §2 (the `collect` op in `expr`), so `distinct` keeps its home on the op and everything a select-position block admits is admitted (a `follow`, a `group by`, a nested `flatten`; a lift is refused by the existing rule). `name` is always filled — a plain navigation's last segment, else `as` is required (`` `flatten size(tags)` needs a name (`flatten size(tags) as <name>`) — only a plain navigation names itself by its last segment ``) — and the printer ALWAYS writes `as`. Grammar: `flatten` is a clause when a value can follow it (an aggregate call included, so `flatten collect(x)` reaches `` `collect(tags)` is an aggregate and cannot be read in `flatten` ``), `as` only after a flatten expression — both contextual words (`select flatten, as from r` works); `duplicate flatten name 't'`; after `as` a keyword (`` expected a name after `as` ``), a literal word (`` `null` is a literal and cannot name a flattened value ``) or a `$`-name (`` a flattened value cannot be bound to a `$`-name ``) is refused; `flatten` alone is the stray-word hint `` unexpected 'flatten' after `from` — `flatten` takes a value to split into rows (`flatten <expr> [{ … }] [as <name>]`) ``; the clause-order sentence names `flatten`.
  - AST (`AST.md` 0.25 row): the `Flatten { expr, name }` node (serialized `kind: "flatten"`), `Query::flatten`/`Subquery::flatten` as `Vec<Flatten>` (`[]` on every body), the node spanning `flatten` through the name (or the expression); `walk::Node::Flatten`, `Clause::Flatten` (visited after `follow` at the row depth; `transform`/`strip_spans` cover it); `print` writes `flatten <expr> as <name>` after `follow` — the round-trip law holds over every fixture; `build::flatten`; `resolve` does not rewrite a flatten expression against the select (like `order by`/`frontier`).
  - `references` (§5b): the expression is a reference in clause `flatten` with the row's steps (a flatten adds NO step — a flattened row is the row); a block receiver is a normal step one deeper; a bound name read after its clause — a later `flatten`, `group by`, `having`, the select, `order by`, `^name` from a block under them — is not a reference (`is_flatten_bound`), in its own expression and before the clause it is the row's.
  - Optimizer: a flattened block is never cardinality-answered (the consumer counts flattened rows); a `flatten` expression counts for scope reads, raise-freedom (the value is coerced without error, so the clause raises only when its expression does) and lifts. No flatten-aware rewrite was needed: `optimized ≡ naive` holds over every fixture as before.
  - Engine: `flatten_scopes`/`flatten_elements` on the top-level, walk and block paths; the exists/none/count short-circuit, the `first` cap and the single-receiver rule step aside under `flatten`. `LANGUAGE_VERSION` 0.25.

## [0.24.0] - 2026-10-15

### Minor
- OQX 0.24 (`spec/oqx` 0.23 → 0.24): **`group by` with aggregates** (SEMANTICS §24; new suite `group-by`, 94 cases: 1379 → 1473 fixtures). `group by <key>, …` and `having <pred>` join the fixed clause order after `follow` and before `order by` (`select from where frontier follow group by having order by limit offset`), and the rows a body yields become ONE row per distinct key tuple. A key is shaped like a select item (`layer`, `meta.region` → `region`, `decade: (age - age % 10) / 10` — an expression key needs its alias; duplicate names refused) and compares as an identity (§16: absent ≡ null, a host row by `DataContext::identity`, else structurally); groups come in first-appearance order of the input rows. A GROUP SCOPE sits where the rows did (same depth, same enclosing scope): its row is the key record (the first row's values), so a bare key name reads the key, `$it` is the record, `$key` its structural identity, `^` the enclosing row, and `rows` — an ordinary identifier with an intrinsic meaning there — is the group's rows, a value and a receiver (`rows collect { select title }`, `rows count { where checked }`, `having rows exists { where !active }`; `^` inside reads the keys). Any other bare name at the group scope is the parse error `` `title` is not a group key or aggregate — … `` (a non-aggregate free call adds `` `median(…)` is not an aggregate — the aggregates are count, sum, … ``). The aggregates `count sum min max avg collect first last any all` are RESERVED free-function names parsing to the new `Expr::Aggregate { name: AggregateName, arg, distinct }` wherever written (never a `Call`; a `DataContext` cannot serve a function by these names), legal only in a select item, `having` or `order by` of a grouped body (anywhere else a parse error naming the clause, judged over the alias-resolved `where`/`select`); `count()` counts the group's rows, every value aggregate sees the PRESENT values of its argument read on each row's scope — `sum` (0 of none; a present non-number is the eval error `` cannot sum `e` over the group: it is a string ("…") — `sum` takes numbers ``), `avg` (absent of none), `min`/`max` (§6 ordering, an unorderable value leaves the running extreme unchanged), `collect`, `first`/`last` — with the SQL-spelled modifier `count(distinct e)` / `collect(distinct e)` (identity dedup; `count(distinct)` reads the field named `distinct`; refused on `any`/`all`); `any(p)`/`all(p)` test truthiness and short-circuit. `having` is alias-resolved like `where`; `order by` reads the group scope and is not rewritten against aliases; `limit`/`offset` bound the groups; every consumer reduces the groups; `follow` + `group by` groups the occurrences; a single receiver grouped is one record; `distinct` with `group by` is the parse error `` `distinct` is redundant with `group by` ``; a grouped body with no `select` carries the SYNTHESIZED projection — one `field` per key and `count: count()`, empty spans — so a key named `count` needs an explicit `select`. **`count { … }` is a value** wherever a value stands (`n: jobs count { }`, `jobs count { } > 2`); `exists`/`none` stay predicates and `where` is unchanged.
  - AST (`AST.md` 0.24 row): `Query::group_by`/`having` and `Subquery::group_by`/`having` (`Option`, serialized `groupBy`/`having` as `null` on every body), the `GroupBy { keys }` and `GroupKey { name, expr }` nodes, `Expr::Aggregate`; `walk::Node::GroupBy`/`Node::Key`, `Clause::GroupBy`/`Clause::Having` (the keys read on the rows, `having` on the groups, both at the row depth); `print` writes every key aliased (`group by city: city, lo: age`) after `follow`, then `having`, and an aggregate as its call — the round-trip law holds over every fixture; `build::aggregate`/`key`/`group_by`.
  - `references` (§5b): `StepExpr::GroupBy(&GroupBy)` — a name read at the group scope carries a `groupBy` step (`{ expr: "group by city: city", depth: d }`; `rows` as a receiver adds `{ expr: "rows", depth: d + 1 }`); a key expression is reported in clause `groupBy` on the rows, an aggregate's argument on the rows; a bare key name at the group scope, `rows`, and `^key` from a nested block are not references; `having` aliases are resolved like `where`'s.
  - Optimizer: a grouped block is never cardinality-answered (the consumer counts groups) and never raise-free; `having` counts for lifts and scope reads; an aggregate's argument reads the group's rows. No grouping-aware rewrite was needed: `optimized ≡ naive` holds over every fixture as before.
  - Engine: `Scope::group` (the key record, the row scopes and the raw rows), grouping on every path (the top level, `follow`, nested blocks, where-position tests — `exists`/`none` over a grouped block materialize, since `having` may empty the groups), `count { … }` as a value. `LANGUAGE_VERSION` 0.24.

## [0.23.0] - 2026-10-13

### Minor
- OQX 0.23 (`spec/oqx` 0.22 → 0.23): **the `references` static pass** (`AST.md` §5b; new suite `references`, 29 cases: 1350 → 1379 fixtures; new fixture kind `expect.references`). `references::references(&query)` lists every **name a query reads from a row** — a bare identifier, a dotted navigation headed by one (one reference, the full path: `doc.layer`, `meta.owner`), an outer reference (`^title`, `1^title`; `$it` heads dropped) — in canonical source order, each as `Reference { name, clause, scope: ReferenceScope { depth, steps }, span }` over nodes borrowed from the tree. `scope.steps` is the row chain producing the scope's rows, root first with the depth each step produces (`ReferenceStep { expr: StepExpr::Expr(&Expr) | StepExpr::Follow(&Follow), depth }`): the source, a body's `from`, a block's receiver (one deeper), a `follow` node (the walk's frontier rows, which destinations are read on); an outer reference's steps are cut at its depth; the empty list is the root scope (the source head `from people` is reported there with depth 0). Not references: `$`-names, bindings, function/method names (the receiver and arguments are), projection keys, a `select` alias where the language substitutes it (the same body's `where`; items to its right — an alias's own name inside its own item is the row field; `order by`/`frontier`/`limit`/`offset`/`from`/`follow` are never rewritten, so a name there is a reference), names a nested block lifts onto the scope, and the trailing members of a navigation headed by a value (`refs(before).title` references `before` only). The pass is host-agnostic and knows no data: a host maps each scope to a row type and judges the name (omgbase's "unknown names" hints and errors, spec/surface 4.6, are built on it). `references_in_subquery(&Subquery)` runs it over a block body. Grammar, semantics and AST shape are unchanged. `LANGUAGE_VERSION` 0.23.
  - `walk::Visitor` gains the tree's lifetime — `Visitor<'a>` with `enter(&mut self, node: Node<'a>, ctx: &VisitContext<'a>)` — so a visitor may keep the nodes it is handed (the pass does). An implementor that keeps nothing writes `impl Visitor<'_> for V` and changes nothing else; `visit` is `visit<'a, V: Visitor<'a>>(root: Node<'a>, &mut V)`. (Pre-1.0: a minor bump may break.)
  - `tests/spec.rs` runs `expect.references` (steps as canonical `print`, a `follow` step as the `follow` clause, spans under `"spans": true`).

## [0.22.0] - 2026-10-13

### Minor
- OQX 0.22 (`spec/oqx` 0.21 → 0.22): **infix regex operators**. `a ~ b` ≡ `a.matches(b)`, `a ~* b` ≡ `a.matches(b, "i")`, `a !~ b` ≡ `!a.matches(b)`, `a !~* b` ≡ `!a.matches(b, "i")` — pure sugar over `matches` at comparison precedence, non-associative, with every `matches` rule intact (unanchored search, the OQX regex baseline, string forms, an absent receiver false — so `absent !~ "x"` is **true**, unlike SQL's NULL). New suite `regex-operators` (40 cases; 1350 fixtures, every one round-tripping through `print`).
  - Lexer: `!~*`, `!~`, `~*`, `~` are `Op` tokens scanned longest first (`TRIPLE_OPS` before `MULTI_OPS` before `SINGLE_OPS`), so `!~` wins over `!` and `~*` over `~`/`*`.
  - AST: `BinaryOp::Match` (`~`), `MatchI` (`~*`), `NotMatch` (`!~`), `NotMatchI` (`!~*`) — the node keeps the operator as written (serde word, `as_str`, `from_word`); `BinaryOp::regex()` yields the `(negated, flags)` of the `matches` call it stands for, `is_regex()` tests for one. `print` writes the operator back at comparison level.
  - Engine: evaluated through `DataContext::call_method("matches", …)`, the same dispatch as the call, so a host's `matches` and `regex_dialect` apply.
  - Planners: never translated to SQL (`SqliteTable` leaves a regex operator residual, like the call) and never raise-free in the optimizer.

## [0.21.0] - 2026-10-13

### Minor
- OQX 0.21 (`spec/oqx` 0.20 → 0.21): **template literals**. A backtick string `` `${title} (${era})` `` is a primary value usable wherever an expression is (`select`, `where`, a call argument, `order by`, a tuple element, a where-first block, a method receiver). Each `${…}` holds one full expression — arithmetic, calls, a `{ … }` block, another template literal — read at the current scope depth; the lexer balances braces, so a block's `}` inside an interpolation stays a brace. Semantics (SEMANTICS §7b) follow the `+` string rule: the text parts and each interpolated value's `string_form` concatenated (a number without a trailing `.0`, `-0` as `0`, booleans as the words); an absent (`undefined`/`null`) interpolation makes the whole literal absent; a list, a record or a range is the eval error `` cannot interpolate `${xs}` in a template literal: it is a list — only a string, a number, a boolean or an absent value has a string form ``. Every interpolation is evaluated, in order. Text decodes with the string literal's escape rule (`\<c>` → `c`, so `` \` ``, `\$`, `\\`, and `\n`/`\t`/`\r`/`\0`); newlines stand verbatim; quotes are text; `${x}` inside a quoted string is still text. Errors: `empty interpolation `${}` in a template literal — an interpolation holds an expression (`${name}`) (at offset N)` (N = the `${`), `expected '}' to close the `${…}` interpolation of a template literal`, the lex errors `unterminated template literal at N` (the open literal's backtick) and `unterminated ${…} interpolation in a template literal at N — expected '}'`; a tagged-template fragment that ends inside a backtick literal is that lex error with ` — a template literal must be complete within one fragment: a ${…} binding cannot stand inside a backtick literal (…)` appended — a bound value is never source text.
  - Lexer: `TokType::TmplStart` / `TmplText` (decoded run) / `TmplInterpStart` / `TmplInterpEnd` / `TmplEnd` (`tmpl_start`, … in `as_str`), a mode stack inside `lex_fragment`.
  - AST: `Expr::Template { parts, span }` with `TemplatePart::Text(String) | Expr(Expr)`; `parts` alternates strictly text, expression, text, … (odd length, a possibly empty text first and last) — the JSON form is `{ "kind": "template", "parts": ["", {…}, " ("], "span": […] }`, a text part the bare string. `Expr::kind()` is `"template"`. `walk::template_exprs(parts)` iterates the interpolations; `visit`/`transform`/`strip_spans`, `resolve_aliases` (an alias referenced inside an interpolation is inlined) and the optimizer's scope analysis see them; a template is raise-free only with no interpolation. `build::template(parts)` normalizes loose parts to the strict alternation; `build::text` / `build::interp`.
  - `print` writes the literal back with the backtick form: `` \` ``, `\\`, `\$` before a `{`, the control characters as in a string; interpolations as `${…}` around the full expression. Primary precedence (no parentheses as an operand or a receiver). The round-trip law holds.
  - Planner: a template is never pushed down (the SQLite adapter leaves it residual); a template receiver of a bracket or a block is "`` ` ``…`` ` `` is a literal, not a collection" like any literal.
  - `LANGUAGE_VERSION` 0.21.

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

## [0.13.1] - 2026-09-27

### Patch
- `version` tool (`spec/surface` §4, 1.4) in the Rust catalog and `omgbase version [--json]` (`spec/cli` §6, 1.1): which engine and which versions — `engine: "rust"`, the binary's own version, `components` (the `omgbase` crate, every `omgbase-*` crate it is built from and `oqx`, keys sorted bytewise), `specs` (each crate's `SPEC_VERSION`, `oqx`'s `LANGUAGE_VERSION`, the binary's new `cli::SPEC_VERSION` pinned to `spec/cli/VERSION`), `schema` (`PRAGMA user_version`, `null` without a database), `mcp: { protocol }` (no SDK), `runtime` (`rustc <version>`), `commit` and `built`. The verb needs no repo, opens the workspace only for `schema`, and with `--server` returns the remote engine's answer — how a user learns whether a remote is the TypeScript or the Rust engine. `--version` is unchanged.
- `omgbase-surface`: `BuildInfo` + `Surface::with_build_info` + `version_info(store, build)`; `MCP_PROTOCOL_VERSION` (`2025-11-25`, what the reference's SDK serves) is now the transport's default at `initialize` (a client's own revision is still echoed).
- `crates/omgbase/build.rs` records `OMGBASE_COMMIT` (`git rev-parse --short HEAD` from a checkout, else the `sha1` of the packaged `.cargo_vcs_info.json`, else unset → `null`), `OMGBASE_BUILT` (RFC 3339, `SOURCE_DATE_EPOCH` honored) and `OMGBASE_RUSTC`.
- Every spec crate and `oqx` gain a `pub const VERSION` (their `CARGO_PKG_VERSION`) so the surface can report component versions.
- Runners: `spec/surface` §6 records a `version` read by shape (leaves → type names, `components` → `"<object>"`, `mcp.sdk` dropped); `spec/cli` §8 applies the same to the `version` verb's stdout (JSON leaves; human value cells; the component lines collapse to `  <object>`).
