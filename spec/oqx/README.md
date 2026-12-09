# The OQX specification

OQX (omgbase Query eXpressions) is a language with more than one implementation.
This directory is the specification both implementations conform to. It is
owned by neither of them.

| Implementation | Where | Role |
| --- | --- | --- |
| `@omgbase/oqx` (TypeScript, npm) | `packages/oqx` | **Reference.** Grammar and semantics decisions land here first. |
| `oqx` (Rust, crates.io) | `crates/oqx` | Conformance-first port. Passes the same fixtures. |

The spec is four artifacts, versioned together by `VERSION`:

- `GRAMMAR.md` — the surface syntax: clause order, keywords, expressions, blocks, `follow`, the 0.17 sugar (implicit `collect`, where-first bodies, brackets, postfix `!`, `is`/`not`), the 0.18 absolute scope references (`0^docs`, `1^$path`), the 0.19 outer-reference destination blocks, and the 0.20 shapes: tuples `(a, b)`, a brace after any `follow` destination opening that destination's block (with `frontier`/`depth` as its clauses; the options block is gone), `frontier` on any body that has a `follow` (its seeds' frontier), `x distinct { … }`, and the receiver-block sugar wherever a value stands; the 0.21 template literals `` `text ${expr}` `` (a backtick string with interpolations, usable wherever a value stands); the 0.22 infix regex operators `~` `~*` `!~` `!~*` (sugar over `matches` at comparison precedence); and the 0.24 grouping clauses `group by <key>, …` / `having <pred>` after `follow` in the fixed order, the aggregate calls (`count()`, `sum(e)`, `collect(distinct e)`, … — reserved free-function names parsing to an `aggregate` node), `rows` as the group's rows, and `count { … }` as a value-position directive; and the 0.25 `flatten <expr> [{ … }] [as <name>]` clause — one or more, after `follow` and before `group by`, the one clause that may repeat — whose block is the receiver-block sugar and whose name defaults to a plain navigation's last segment; and the 0.26 **collection-scoped form** `<collection> [<consumer>] [distinct] { … }` — the source heads the body (the 0.17 receiver block with the implicit `collect`, now the canonical whole-query form and what the printer writes), `from` inside a body is the re-projection, and the clause form `select … from S …` an accepted legacy spelling of the same tree; also 0.26: a consumer word with no block is the directive over the empty block (`people count`, `jobs first`, `_nodes exists`, `jobs count > 1`) and a projection-only block over a lookup is the lookup's projection (`jobs[0] { name }` ≡ `jobs first { name offset 0 }`); and the 0.31 **dereference sigil** `@operand` — a primary, affixed to the primary it resolves (`@"/a.md".leads`, `@customer.name`, `@(customer.path)`, `@jobs { … }`), tighter than every suffix, and a receiver; and the 0.32 **key lookup** `x["name"]` — a bracket whose whole content is one string literal, a postfix suffix and a navigation step (`$it["my-property"]`, `meta["created-by"].name`, `rows["r2"] { name }`), with a bracket holding one template literal reserved (a parse error) for the computed key; and since 0.33 **a key lookup alone is a whole query** — a receiver chain whose last step is a key lookup, with nothing after it, is that receiver with the empty block (`docs["d_14"]` ≡ `docs["d_14"] { }`). Since 0.35 the **list literal** `[e1, e2, …]` where a value or receiver begins (a `[` after a value stays the bracket suffix), the one-element list expression `(e,)`, and a trailing comma in both.
- `SEMANTICS.md` — the scalar and collection rules: scopes (the root scope's row is the host's root object, since 0.18), equality, ordering, absent handling, truthiness, arithmetic, membership, ranges, builtins (including the regex baseline), `distinct`, `limit`/`offset`, consumers; since 0.20 the cardinality rule (one object in row position yields one record, a scalar is an error), tuples, and identity as `$key` (the host's, else structural; projectable); since 0.21 template literals (concatenation over the string form; absent propagates; a list or record is an eval error); since 0.22 the infix regex operators as one desugar each onto `matches` (an absent receiver is false under `~` and true under `!~`); since 0.24 grouping (§24): one group per distinct key tuple compared as identities (absent ≡ null), first-appearance order, the group scope whose row is the key record and whose `rows` are the group's rows, each aggregate's rule (value aggregates see present values only, `sum` of none is `0`, `avg`/`min`/`max`/`first`/`last` of none absent, `any`/`all` test truthiness), `having` after grouping, the default projection keys + `count`; since 0.25 flatten (§25): the value read on each row and split — an array one row per element (none for an empty one), an object one row, absent one row with the name absent, a scalar one row (the §3 softening) — a written block applied first as the `collect` directive, each output row the parent row with the name bound at the same depth (shadowing a same-named property), `$key` the pair `[parent identity, element identity]`, parent order then element order, `group by` over the flattened rows; since 0.31 the dereference (§26): the operand's value handed to the host's resolver, absent for an absent operand or a missing target, an eval error when the context offers no resolver, a list lifted pointwise; and (§17) every `order by` key evaluated once per row before any comparison; since 0.32 the key lookup (§27): over one object the member with that name, exactly what `.name` reads; over a collection the first row whose `$key` equals the string; absent from an absent or a scalar receiver; never an error; since 0.34 a `$key` a block assigns stays with the record (§16): a row's identity is the host's when the data context names the row, else the record's own present `$key` member, else its structural value. Since 0.35 lists and membership: a list expression treats each element as a list and concatenates (§3b; a `null` term adds nothing), a list literal keeps its elements as written (§3c), and `x in y` is collection membership (§9; a scalar or object haystack is one element), with the new `keys(x)` builtin.
- `AST.md` — the abstract syntax tree as a contract (since 0.16): the node and field tables, spans, the JSON shape both implementations produce, the traversal and canonical-printer laws; since 0.23 the `references` static pass (§5b) — every name a query reads from a row, with its clause and the scope it is read in, for a host to judge against its data model; since 0.24 the `groupBy`/`key`/`aggregate` nodes, the `groupBy`/`having` fields and clauses, and the `groupBy` step of a group-scope reference; since 0.25 the `flatten` node and the `flatten` list on every body, the `flatten` clause, the always-written `as` of the printer, and the bound name as a non-reference; since 0.26 the canonical print in the collection-scoped form with `collect` as the bare brace (no node or field changed); since 0.31 the `deref` node (`expr`), printed `@operand`; since 0.32 the `lookup` node (`recv`, `name`), printed `recv["name"]`, a segment of a `references` chain; since 0.33 a lone key lookup as the `query` over the empty block (the tree of `x["k"] { }`, which is also what the printer writes). Since 0.35 the `list` node (`items`), printed `[a, b]`, and a one-item `tuple`, printed `(a,)`.
- `cases/*.json` — the executable fixtures. **When prose and fixtures disagree, the fixtures win**, and the prose gets fixed.

## Versioning: one number for the language

OQX is a language, so its version is the version users care about, and both
implementations share it. `VERSION` holds the language version as
`major.minor`. Every implementation's package version is
`<language major>.<language minor>.<patch>`:

- **A language change** (any fixture added or changed that alters behavior)
  bumps the minor here (pre-1.0) and in every implementation at once, even one
  whose code did not need to change. The `@omgbase/oqx` npm package and the
  `oqx` crate at `0.13.x` both mean "the 0.13 language".
- **The patch digit is per implementation** and free: bug fixes, performance,
  packaging. An implementation at `0.13.3` conforms to language `0.13` exactly
  like one at `0.13.0`.
- Each implementation exports a `LANGUAGE_VERSION` constant equal to `VERSION`
  so a caller can ask.

There is no separate "spec version" and no separate "component version"; the
language version is both.

## The rule for changing the language

1. **Fixture first.** Write the case that expresses the decision. Bump `VERSION` (and every implementation's minor) if behavior changes.
2. **Reference second.** Make it pass in `packages/oqx`.
3. **Rust third**, in the same change when practical. Otherwise the change is not done and must be tracked as an open loop.

A fixture that only one implementation runs is a spec bug. CI checks that every
file under `cases/` was executed by both runners.

## Fixture format

One JSON file per topic under `cases/`. A file is a suite:

```json
{
  "suite": "order-by",
  "cases": [ { ... }, { ... } ]
}
```

A case:

```json
{
  "name": "absent sorts last in both directions",
  "tags": ["order", "absent"],
  "roots": { "docs": [ { "name": "a", "rank": 2 }, { "name": "b" }, { "name": "c", "rank": 1 } ] },
  "query": "docs { name order by rank desc }",
  "expect": { "result": [ { "name": "a" }, { "name": "c" }, { "name": "b" } ] }
}
```

Fields:

- `name` (required) — unique within the file. `<file>::<name>` is the case id used by allowlists and reports.
- `tags` (optional) — free-form strings for filtering.
- `notes` (optional) — why this case exists, if it is not obvious.
- `refs` (optional, since 0.31) — an object mapping **address strings** to JSON values: what the dereference operator `@` resolves (SEMANTICS §26). A case that has `refs` (an empty object counts) runs with the **standard resolver** installed in its data context: a string is looked up in `refs` (nothing when it is not a key); a non-list object is returned unchanged; every other value — a number, a boolean, an inner list — resolves to nothing. **A case without `refs` runs with no resolver**, which is how the "no resolver is an eval error" rule is tested. `refs` is independent of `roots`: an address is not a root name.
- `roots` (optional) — named values that a query's collection (`<name> { … }`, a bare directive receiver, the clause form's `from <name>`) resolves against. Plain JSON; usually arrays, but a root may be any JSON value (an object, scalar, or `null`) when a case pins how a non-collection source is coerced.
- Exactly one of:
  - `query` — the query as a plain string. No interpolations.
  - `template` — a query with bindings, mirroring a JavaScript tagged template exactly: `{ "strings": ["name from ", " where employer == ", ""], "values": [ [...], "Globocorp" ] }`. `strings` has one more element than `values`. A runner parses it with the implementation's template entry point (`parseTemplate` in the reference) so bindings stay typed values, never source text.
- `expect` (required) — exactly one of:
  - `result` — the consumer-shaped result: an array for `collect` over a collection (a record or `null` over one object, SEMANTICS §3), a boolean for `exists`/`none`, a number for `count`, a record or `null` for `first`/`single`.
  - `error` — `{ "stage": "lex" | "parse" | "eval", "includes": ["substring", ...] }`. `stage` must match the implementation's error stage. Every string in `includes` (optional) must appear in the message. Fixtures should assert on stable fragments the spec names (a clause name, an operator, the clause-order sentence), not on full messages.
  - `ast` — the JSON tree of `parse(query)` (or of the template), in the shape `AST.md` defines. A runner serializes its tree (TypeScript: the objects themselves; Rust: serde under the `json` feature), drops every `span`, and compares after the canonicalization below. A case may set `"spans": true` at the top level to compare spans too; such a case keeps its source ASCII-only so the offsets are plainly countable (`cases/ast-spans.json`, and the `spans` case of `cases/references.json`).
  - `references` (since 0.23) — the output of the `references` static pass (`AST.md` §5b) over `parse(query)` (or the template), as a JSON array in source order: one `{ name, clause, scope: { depth, steps: [{ expr, depth }, …] } }` per reference, where each step's `expr` is the **canonical print** of the step's expression — or of the `follow` node, for a walk step (`"follow out_links collect { from dst }"`), or of the `groupBy` node, for a group step (`"group by city: city"`, since 0.24). Spans are dropped unless the case sets `"spans": true`, which adds `span` to every reference. Compared after the canonicalization below (object key order ignored, array order significant).
- `spans` (optional, with `expect.ast` or `expect.references` only) — compare spans verbatim instead of stripping them.

Every case whose query parses (an `ast`/`references`/`result`/`eval`-error case) is also run through the canonical printer's round-trip law, `strip(parse(print(parse(q)))) ≡ strip(parse(q))` (`AST.md` §6), by both runners — no fixture field asks for it.

## Result canonicalization

Results are compared as JSON values after canonicalization, so the fixtures
stay language-neutral:

- A JavaScript `undefined` (Rust `Value::Undefined`) as an **object property is dropped**; as an **array element or a top-level result it becomes `null`**. This is `JSON.stringify` behavior and both runners apply it.
- **Object key order is ignored.** Array order is significant.
- Numbers compare as IEEE doubles. `-0` equals `0`. `NaN` and infinities must not appear in an expected result; a fixture whose result would contain one is a spec bug.
- Range values never appear in results.

## What does not belong in `cases/`

Anything that depends on a host language rather than on OQX:

- the tagged template API surface itself (caching by `strings` identity, the `unwrap` shape of `run`);
- `DataContext` customization (custom `get`, `identityOf`, `isSingle`, `callFunction`, a custom resolver — a host identity for resolved objects, a resolver that raises; the fixtures use only the standard resolver of `refs`);
- host-only collection types (`Set`, `Map`, iterators);
- the SQLite adapter and planner pushdown. (Whether the planned path equals the in-memory path is an *implementation* conformance test; each implementation keeps its own.)

Those stay in each implementation's own test suite.

## Portability rules the fixtures rely on

These are the places a second implementation diverges from JavaScript by
accident. `SEMANTICS.md` states each as a rule; this is the short list.

- **Numbers are doubles.** There is no integer type. Integer-valued doubles print without a fraction.
- **Strings order and measure by Unicode code point**, not UTF-16 code unit and not byte.
- **`matches(pattern, flags?)` compiles the OQX regex baseline** (SEMANTICS §11), a fixed grammar with spec-defined meanings: `\d` `\w` `\b` are ASCII, `\s` is one listed set, the line terminator is `\n` alone, flags are the second argument. Every construct outside it is rejected by name; a fixture relying on an engine's native behavior (Unicode `\d`, inline `(?i)`, lookaround) is a spec bug. The **infix regex operators** (since 0.22) are the same call: `a ~ b` is `a.matches(b)`, `a ~* b` adds the `i` flag, `a !~ b` / `a !~* b` negate — so an absent receiver is false under `~` and **true** under `!~` (OQX's absent, not SQL's NULL), and the tree keeps the operator as written (`binary.op`).
- **Object property order is insertion order**, observed by `entries()` and by projection.
- **Identity is `$key`** (SEMANTICS §16, since 0.20): what `follow` dedup, `distinct` over unprojected rows and `is` compare, and what reading `$key` on a row returns. A row's identity is, in order: the **host's** when the `DataContext` names the row (`identityOf` / `identity` — a context names a row by answering anything other than the row itself); else **the record's own `$key`** (since 0.34) — a non-list object with an own `$key` member whose value is present (not absent, not `null`) is known by that value; else the row's **structural value**. An entry's is its key. A block may project `$key: expr` to give the rows it yields that identity, and since the item is a column of the record it yields, the key **stays with the record**: it is found by a key lookup, and `is`, `distinct`, `follow`, a flattened pair and a `group by` key know it by that key wherever it is later a row. The rule reads the record and nothing else — no implementation may carry a hidden marker — so data whose objects spell a `$key` member is keyed the same way, two records with one `$key` and different contents are the same thing, and a projection that drops the member yields structural records again (`cases/key-persistence.json`). The key is a value compared structurally like every identity (a list element-wise, an object by own keys); it is never looked through. The language never names an `id` property. The reference `DefaultContext` names no identity, so the fixtures project `$key: id` where a walk must recognise plain objects by id.
- **Cardinality** (SEMANTICS §3, since 0.20): in row position an array is a collection and a non-array object is ONE row — a block over it (and a body whose source it is) yields one record or absent, not a one-element list; a scalar is an eval error. A host may say which of its objects are collections (`DataContext.isSingle`); the fixtures assume the reference's rule (every non-array object is one row, `[]`-rooted values are collections).
- **Lists and membership** (GRAMMAR §4, SEMANTICS §3b, §3c, §9; since 0.35): a list expression `(e1, e2, …)` / `(e,)` treats each element as a list (`list(x)`: a collection is itself, absent — `null` or missing alike — is empty, any other value one element) and concatenates them; a list literal `[e1, e2, …]` keeps every element as written, an absent one included (`null` in a result); `x in y` is membership in `list(y)` by `==` (or a range's coverage) — never a substring or a key test, and no implementation may fall back to its host's string `includes` or `in` operator.
- **The root object is host-defined** (SEMANTICS §2, since 0.18): the root scope's row — `$it` there, `^$it` from a top-level row — is whatever the host's `DataContext` returns as its root object; the reference `DefaultContext` returns the roots record, which is what the fixtures assume (`entries(^$it)` lists the roots in insertion order; `^$it.people` is `^people`). Bare names at the root are always `root(name)`, never a property of that object. A host with no root object leaves the root row absent.
- **Canonical print writes `and` / `or`** (AST.md §6, since 0.18); the symbols parse to the same nodes and the JSON operator words stay `&&` / `||`.
- **Template literals** (GRAMMAR §4, SEMANTICS §7b, since 0.21): the text decodes with the string escapes; an interpolated number renders as `+` renders it (no fraction when integer-valued), a boolean as the word; an absent interpolation makes the literal absent; a list, record or range interpolation is an eval error — no implementation may render one. The AST `template.parts` strictly alternates text strings and expressions (AST.md §2).
- **Flatten** (GRAMMAR §3, SEMANTICS §25, since 0.25): the value is split by §3's coercion with one softening — an array one row per element in **collection order** (an empty one yields none), an object one row, **absent one row with the name absent**, a **scalar one row** (not the §3 error) — and output order is parent order then element order, never a hash order. A written block is the `collect` op in `expr` (no block field); `name` is always filled (the default is the navigation's last segment); the printer always writes `as`. A flattened row's `$key` is the two-element list `[parent $key, element identity]`, nested by a chained flatten — compared structurally like every identity; the element's identity is an entry's key, else the identity rule's (an element that carries a `$key` member is known by it, since 0.34). The bound name resolves at step 5 of §2 (with the lifts), so it shadows a same-named property; `$rows` at a group scope re-enters the rows themselves, which carry no binding. The fixtures (`cases/flatten.json`) assume the reference `DefaultContext` (structural identities).
- **Dereference** (GRAMMAR §4, SEMANTICS §26, since 0.31): `@x` evaluates `x` as a value, then asks the data context's **resolver** — and a context with none makes every `@` an **eval error, even over an absent operand**, so the outcome never depends on the data. An absent operand is absent without calling the host; a missing target is absent (never the unresolved string, never an error; `@x!` requires it). A **list lifts pointwise**: same length, same order, duplicates resolved again, an absent left in the position of a missing member, an inner list handed to the host as one value, and a collection-valued target kept as one member — never flattened. The host passes an already-resolved object through unchanged. The fixtures' resolver is the standard one of `refs` (above) over the reference `DefaultContext`, so resolved objects have structural identity.
- **Key lookup** (GRAMMAR §4, SEMANTICS §27, since 0.32): `x["name"]` is decided by the receiver's **value**, per evaluation — over a collection (an array; whatever the host's `DataContext` says is not one row) the **first** row in collection order whose `$key` equals the string under `==`, so only a string identity ever matches (an entry's key, a string element, a host id, a record's own string `$key` — since 0.34, so a list a block keyed with `$key: id` is looked up by id; never a plain object that carries no `$key`, never a number); over any other object the member, through the context's `get`, as `.name`; absent from an absent or scalar receiver, and **never an error**. The row an entry yields is its **value**. An array's index properties are not reachable this way. The fixtures (`cases/key-lookup.json`) assume the reference `DefaultContext` (structural identities, no index offered); the index seam a host may answer the collection case from is each implementation's own test.
- **`order by` evaluates every key eagerly** (SEMANTICS §17, since 0.31): each key expression exactly once for every row that reaches the sort — row by row in input order, key by key within a row — before any comparison. A raising second key raises even with no ties on the first, and a key raises over a single row; an implementation that evaluates keys lazily inside its comparator diverges here.
- **Grouping** (GRAMMAR §3/§4, SEMANTICS §24, since 0.24): key values compare as **identities** (§16 — absent ≡ `null`, the host's for its rows, a record's own `$key`, else structural), groups come in **first-appearance** order of the input rows (never a hash order), the key record holds the **first row's** value of each key, and every value reduction skips absent (`sum` of none is `0`, the others absent; `min`/`max` fold with §6's ordering and leave the extreme unchanged on an unorderable pair). Since **0.29** a reduction is an ordinary collection function (`count($rows)`, `sum(quantity)`), a non-key bare name at the group scope reads its **per-row list**, and `$rows` is the intrinsic — total, so it is `[$it]` in an ungrouped body. The default projection of a grouped body is the parser's (`keys…, count: count()`), so it shows in `expect.ast`. A grouped row carries no host decoration (no `id`/`path` envelope in omgbase).

## Running

- TypeScript: `pnpm --filter @omgbase/oqx test` (the runner is `packages/oqx/test/spec.test.ts`).
- Rust: `cargo test -p oqx` (the runner is `crates/oqx/tests/spec.rs`). While the port is incomplete, `crates/oqx/tests/spec-passing.txt` lists the case ids that must pass; a listed case failing fails the build, and an unlisted case passing also fails the build with a message asking for it to be added. When the list equals the case set, the file is deleted.
