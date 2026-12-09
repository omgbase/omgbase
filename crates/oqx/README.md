# oqx

**OQX (omgbase Query eXpressions) — Rust implementation.**

OQX is a small query language for querying JSON-shaped collections — arrays of
records, nested relations, recursive trees — with a readable, declarative
syntax:

```text
people {
  select name, id, title
  where jobs exists { employer == "Globocorp" and not end_date }
}
```

The collection heads the body (since 0.26 the canonical form, GRAMMAR §2): a
consumer word may stand before the brace (`people count { … }`), nothing follows
the closing brace, and `from E` *inside* a body is the re-projection (a flatMap),
never the source. The clause form `select name, id, title from people where …`
is the pre-0.26 spelling — still parsed to the identical tree, no longer written
by the printer.

The connectives are the words `and` / `or` / `not` (`&&` / `||` / `!` are
accepted synonyms; the canonical printer writes the words). Since 0.17 the
language carries sugar that desugars in the parser — a receiver block without a
consumer is `collect` (`jobs { pay > 2 }`), a block may lead with a predicate
(bare names still project), brackets `x[p]` / `x[p]!` / `x[n]` (first match /
exactly one, required / positional), postfix `x!` (required), `is x` / `not x`,
`x is y` / `x is not y` (identity; `x is null` is absence), and a `select` item
may use the items to its left. Since 0.18 the root scope
is a row (`^$it` from a top-level row is the host's root object) and `N^name` is
an absolute outer reference (`0^people`). Since 0.20 a brace after any follow
destination is that destination's block with the implicit `collect` (`follow
children { depth 2 }`, `follow ^docs { where … }`). Since 0.31 `@x` is the
**dereference**: the value of `x` handed to the host, which returns what it
refers to — `@"/sales/x.md".leads`, `@customer.name`, `@(customer.path)`,
`@jobs { @employer values }` (below). Since 0.32 a bracket whose whole content
is one string literal is the **key lookup** — `$it["my-property"]`,
`meta["created-by"].name`, `rows["r2"] { name }` (below). The TypeScript README's tutorial (§10 "Sugar") and `spec/oqx`
(`GRAMMAR.md` §4, `SEMANTICS.md`) are the full account; both implementations
run the same fixtures.

This crate is the second implementation of the language. The reference
implementation is the TypeScript package
[`@omgbase/oqx`](https://github.com/omgbase/omgbase/tree/main/packages/oqx).
Both conform to the language-neutral specification and fixtures at
[`spec/oqx`](https://github.com/omgbase/omgbase/tree/main/spec/oqx) in the same
repository, and each reports the spec version it conforms to.

## Status

Conformance-first, and conformant: `tests/spec.rs` runs every fixture in
`spec/oqx/cases` (1188 cases in 33 files at language version 0.19) and all of them
pass, so `cargo test -p oqx` requires every case to pass. Published on crates.io
as `oqx`.

The runner keeps an allowlist mechanism for the periods when the spec runs
ahead of the port (from `spec/oqx/README.md`): if `tests/spec-passing.txt`
exists, it names the case ids (`<file-stem>::<name>`, one per line) that must
pass; a listed case that fails fails the build, an unlisted case that passes
fails the build with a message asking for it to be added, and a listed id that
no longer exists is an error too. When the file is absent — the current state —
every case must pass. `cargo test -p oqx` prints `spec: N passed, M failed, K
listed` on stderr and, on failure, the offending case ids grouped by fixture
file with a one-line reason each.

To (re)generate the allowlist from the currently passing set — for example
after new fixtures land in `spec/oqx/cases` before the port catches up — run:

```sh
OQX_SPEC_UPDATE=1 cargo test -p oqx --test spec
```

This writes the list (and prints any listed case that now fails, so nothing is
blessed silently), or deletes the file once every case passes.

## Layering

Mirrors the reference so the two can be read side by side:

- `lexer` / `parser` → `ast` — the fixed clause order (`select, from, where,
  frontier, follow, group by, having, order by, limit, offset`; only a leading
  `select` may drop its keyword) and the expression grammar. Since 0.16 the tree is a language-level
  contract (`spec/oqx/AST.md`, below): every node carries a `Span`, every
  optional field is materialized, and `where` keeps its surface form. `follow` takes a comma-separated list
  of destinations (`Follow.destinations`, since 0.14): a relation of the
  current row, or a destination block — `^people { manager == ^id }`,
  the `collect` implicit (`^people collect { … }` spells it out) — a
  select-position directive re-read per frontier row with
  `^` bound to that row; the walk is their union, successors unioned by
  identity within a step, and the follow `where` reads the frontier row through
  `^`.
- `semantics` — the scalar contract every backend obeys: typed equality with no
  coercion, absent-aware ordering (absent sorts last both ways), membership,
  ranges, arithmetic, builtins.
- `regex_dialect` — `matches()`: the spec's regex baseline parsed and rewritten
  for the `regex` crate (`\d`→`[0-9]`, `\b`→`(?-u:\b)`, `\s`→one listed set,
  flags→`(?ims)`), so a pattern means the same here as in the reference;
  `DataContext::regex_dialect()` / `DefaultContext::with_regex_dialect` opt a
  host into the crate's native syntax instead (not portable).
- `resolve` — `resolve_aliases`: the `select`-alias substitution in every
  clause that reads a body's rows and, through `^alias`, in its nested blocks
  (SEMANTICS §14, 0.27), applied exactly once by the entry points `run_query` /
  `execute` before the engine sees the query (an `Engine::run` evaluates the
  query it is given).
- `walk` — `visit` with a `Visitor` (enter/leave; the context carries the path,
  the `Clause` and the scope depth), `transform` (rebuild with every expression
  mapped, children first), `strip_spans`; `Node` is the borrowed any-node enum.
- `print` — the canonical printer: `print_query` / `print` (a `Node`), and
  `print_template` for a tree with bindings (`Template { strings, count,
  indices }`); the round-trip law `strip(parse(print(parse(q)))) ≡
  strip(parse(q))` is checked over every spec fixture by `tests/spec.rs`.
- `build` — node builders (`build::query`, `build::op`, `build::subquery`,
  `build::field`, `build::ident`, `build::lit`, …) producing `Span::EMPTY`
  nodes that print like parsed ones.
- `engine` — the in-memory engine over a `DataContext` (the seam that binds the
  language to a data model; the default context is plain `Value`s). Every
  `order by` key is evaluated once per row, row by row and key by key, before
  any comparison (SEMANTICS §17).
- `optimize` — the nested-block optimizer (below).
- `planner` — the seam for pushing work into a store and finishing the residual
  in memory.

## Performance: relational patterns

A nested block runs once per enclosing row, so `^customers first { id ==
^customer_id }`, `^orders { … where customer_id == ^id }` and
`^customers exists { id == ^customer_id }` would be quadratic if the block
scanned its receiver each time. `optimize` gives every block a `BlockPlan` and
applies `Rule`s (`fn(&BlockPlan, &RuleContext) -> Option<BlockPlan>`, a fixpoint
over `DEFAULT_RULES`), each proven unobservable — same rows, lifts and errors as
the scan:

- **Correlated equality → hash probe.** A top-level `and` conjunct `local ==
  outer` (`local` an identifier/member chain on the block's row, `outer`
  reading nothing from it and raise-free) is answered from a `HashIndex` on the
  receiver built once per run (keys reproduce `==`: absent ≡ null, `-0` ≡ `0`,
  `NaN` matches nothing, arrays/objects structurally as this crate's `equals`
  is); the residual conjuncts run over the bucket in receiver order; several
  equalities intersect smallest first.
- **An `or` of correlated equalities → a union of probes.** A top-level
  conjunct that is a disjunction whose every arm is such an equality (`where
  path == ^path or project == ^path`) is one index lookup per arm and the
  union of their buckets, in receiver order, each row once; the whole `where`
  still runs over the united rows.
- **Invariant blocks run once** (nothing read from any enclosing row, no lifts).
- **`exists`/`none` stop at the first bucket row** that passes the residual.
- **`exists`/`none`/`count` with no residual** are answered from the bucket's
  size after the bound.

The sound rule: an equality is hoisted only when every conjunct to its left is
raise-free (no call, no `single`, no lift, no bound, no out-of-range binding)
and its outer side is; a `where` with a lift anywhere is never probed. Property
reads are treated as total (SEMANTICS §23); an `Err` from `DataContext::get`
while an index is built or a probe value evaluated falls back to the scan.

Unlike the reference, a `Value` has no identity, so the engine builds its own
index only over a receiver that is *statically* stable — it reads only the
root scope and bindings (`^customers` from a top-level block, a `${…}`
binding); such a receiver is also read once per run, with or without a
correlation. A per-row relation is scanned. `DataContext::index_for(collection,
path)` lets a context hand the engine a pre-built `Rc<dyn RowIndex>`
(`lookup` → positions); `IndexedCollection::context(extra_roots)` does so for
its fields. A `RowIndex` may also implement `lookup_rows` (the matching rows,
in receiver order): the engine then probes it **before** reading the
collection — for a stable receiver and for any receiver it is offered when
something is correlated — so a store-backed context (a lazy table marker, an
index on a column) answers with one indexed lookup and the table is never
materialized; one correlation is probed (the first whose outer side is a `^`
reference rather than a literal) and the other conjuncts, remaining equalities
included, stay residual in their original order. Such a marker is resolved by
`DataContext::materialize(value)` (default: identity) wherever the engine is
about to observe the value AS A VALUE — an operand, an argument, a projected
item, an `order by`/`distinct` key, a `where` scalar, a lift — and never in row
position (the source, a receiver, a `from`, a `follow` destination), where it
reaches `to_rows` / `index_for` as handed out; so the language never sees the
stand-in, and `^docs == ^docs`, `"x" in ^docs`, `entries(^docs)` (omgbase's
root-row collections) behave as they do over the reference's lazy array. The
TypeScript package has the same optional `materialize` hook.
`InMemoryEngine::with_rules(&[])` is the naive engine;
`tests/spec.rs` proves optimized ≡ naive (result, or error stage and message)
over every spec fixture, and `tests/optimize.rs` covers the rules.

## Dereference: `@` and the resolver

`@x` (since 0.31, GRAMMAR §4, SEMANTICS §26) evaluates `x` and hands its value
to the host, which finds and returns what it refers to: an object named by its
address (`@"/sales/x.md"`), or a reference held in data (`@customer`). The sigil
is affixed to one primary and binds tighter than every suffix —
`@customer.name` is `(@customer).name`, `@jobs { … }` a block over the resolved
jobs, `@(customer.path)` resolves a nested property's value. An absent operand
is absent, a target the host does not find is absent (`@x!` requires it), and a
list lifts pointwise: same length, same order, an absent in the position of a
missing member, nothing flattened.

The host's side is one optional member of the seam, `DataContext::resolver`,
returning an `Option<&dyn Resolver>`:

```rust
use oqx::{DataContext, DefaultContext, Object, Resolver, Result, Value, execute_with};

// The default context takes a function: one present, non-list value in, what
// it refers to out — `Ok(Value::Undefined)` for nothing, `Err` for a target the
// host considers ambiguous or malformed.
let mut roots = Object::new();
roots.insert("r".to_string(), Value::Array(vec![Value::Object(Object::new())]));
let ctx = DefaultContext::new(roots).with_resolver(|address| {
    Ok(match address {
        Value::Str(s) if s == "/co/acme.md" => Value::Str("Acme".into()),
        _ => Value::Undefined,
    })
});
assert_eq!(
    execute_with(r#"r { @"/co/acme.md" values }"#, ctx)?,
    Value::Array(vec![Value::Str("Acme".into())])
);

// A context of your own implements `Resolver` and hands itself out.
struct Store;
impl Resolver for Store {
    fn resolve(&self, value: &Value) -> Result<Value> {
        Ok(match value {
            Value::Object(_) => value.clone(), // already a row: pass it through
            _ => Value::Undefined,             // look the address up here
        })
    }
}
impl DataContext for Store {
    fn root(&self, _name: &str) -> Value { Value::Undefined }
    fn get(&self, row: &Value, key: &str) -> Result<Value> { Ok(DefaultContext::read(row, key)) }
    fn to_rows(&self, value: &Value) -> Vec<Value> { DefaultContext::default().to_rows(value) }
    fn resolver(&self) -> Option<&dyn Resolver> { Some(self) }
}
```

`resolver()` returning `None` — the default — means the context **offers no
resolver**, which is different from resolving to nothing: every `@` under it is
an eval error, even over an absent operand, so a query that depends on
resolution never reads strings as objects. The engine never asks about an
absent value and calls the resolver once per present member of a list, in
order; a value that is already an object the context would resolve to comes
back unchanged (`DefaultContext` applies that pass-through itself, so its
function sees only addresses). `run_query_with` / `execute_with` are
`run_query` / `execute` over a context you built. The planners decline a query
that holds a dereference (`plan::has_deref`), so it is always answered in memory
under the fallback context, which has the resolver.

## Lists and membership (0.35)

`[a, b]` is a list literal: one element per expression, as written, nothing
flattened, absent kept (`Value::Null`); `[]` is the empty list (`Expr::List`).
`(a, b)` and `(a,)` are list expressions (`Expr::Tuple`): each term treated as
a list (`list(x)`: absent, `Null` included, is empty) and the lists
concatenated. `x in y` is collection membership: some element of `list(y)`
equals `x`, so a string, number or object haystack is one element (`"ell" in
"hello"` is false; a substring is `.contains()` or `~`, a key `"k" in
keys(obj)`). A range keeps its coverage meaning.

## Key lookup: `x["name"]`

`x["name"]` (since 0.32, GRAMMAR §4, SEMANTICS §27) — a bracket holding exactly
one string literal — reads what the string refers to in the value of `x`. It is
how a property whose name is not an identifier is read (`my-property` is a
subtraction): `$it["my-property"]`, `meta["created-by"].name`. The syntax
decides the form; the receiver's **value** decides the meaning, per evaluation:

- over **one object** it is the member with that name, exactly what `.name`
  reads, through `DataContext::get` — `prefs["theme"]` is `prefs.theme`;
- over a **collection** (an array, or an object for which
  `DataContext::is_single` is `false`) it is the **first** row, in collection
  order, whose `$key` equals the string: an entry's key
  (`entries(prefs)["theme"]`, the entry's value), an element of a list of
  strings, the id `DataContext::identity` names for the context's rows, or the
  `$key` a record carries — so a list a block keyed is looked up by that key
  (`js: jobs { $key: id, pay }` makes `js["r2"]` the record whose `id` was
  `"r2"`; see Identity below). Plain objects that carry no `$key` are known by
  their structural value under `DefaultContext`, so a lookup over them is
  absent;
- an **absent or scalar** receiver is absent. It never raises.

Every other bracket keeps its meaning (`x[0]`, `x[name == "k"]`, a bound
`x[${n}]`). The lookup is a postfix suffix and a navigation step: it chains,
takes `!` and `?`, and is a receiver wherever `.name` is (`prefs["theme"] { … }`,
`where $it["line-items"] exists { … }`, `follow $it["next-steps"]`). **Alone it
is a whole query** (since 0.33, GRAMMAR §2): a receiver chain whose last step
is a key lookup, with nothing after it, is that receiver with the empty block
— `docs["d_14"]` parses to the tree of `docs["d_14"] { }`, so the result is one
record over an object, a list over a list and `[]` when the key refers to
nothing. A chain that ends in anything else (`docs`, `meta.owner`) is still
the parse error it was. An unaliased lookup names its item by its key; a `group by` key
and a `flatten` take that name only when it is an identifier. A template
literal alone in a bracket (`` x[`${name}`] ``) is a parse error, reserved for
a computed key. The node is `Expr::Lookup { recv, name }`
(`build::lookup`), printed `recv["name"]`.

Over a collection the lookup scans, unless the context offers an index on its
rows' identity: `index_for(collection, &["$key"])` returning a `RowIndex` that
implements `lookup_rows`. That one path names the identity, never a property
spelled `$key`, so a context indexing property paths generically returns `None`
for it. The planners decline a query that holds a key lookup
(`plan::has_lookup`).

## Identity: `$key`

Every row is known by one identity, `$key` (SEMANTICS §16): what `follow` uses
for cycle detection, the per-step union and `follow distinct`, what `distinct`
over unprojected rows dedups by, what `is` compares, what a key lookup over a
collection matches, and what reading `$key` on the row returns. A row's
identity is, in order:

1. **the host's**, when the data context names the row —
   `DataContext::identity(row)`. A context names a row by answering anything
   other than the row itself; the trait's default answers the row, and a
   store-backed context does the same for a value that is not one of its rows;
2. otherwise **the record's own `$key`** — a `Value::Object` with a `$key`
   member whose value is present (neither `Undefined` nor `Null`) is known by
   that value;
3. otherwise the row's **structural value**.

An entry (`entries(x)`) is known by its key, before any of these.

A block may project `$key: expr` to give the rows it yields that identity. In a
body the item is a column of the record, and rule 2 reads that column, so **a
`$key` a block assigns stays with the record** (since 0.34) — it is known by
its key wherever it is later a row:

```text
co { js: jobs { $key: id, pay }, v: js["r2"] }            v is the record keyed "r2"
co { js: jobs { $key: id, pay }, ks: js { $key values } } the ids
co { js: jobs { $key: id, pay }, d: js distinct { } }     the first record per id
co { js: jobs { $key: id, pay }, same: js[0] is js[2] }   true when both carry one id
co { js: jobs { $key: id, pay }, p: js { pay }, v: p["r2"] }   v is absent: the projection dropped the key
```

The rule reads the record and nothing else. Two records with the same `$key`
and different contents are the same thing to `distinct`, `is` and `follow`;
data whose objects carry a literal `$key` member is keyed the same way; an
absent or `null` `$key` names nothing; a projection without the member yields
structural records again, and a later block may project a different `$key`.
The key is a value compared structurally like any identity — a number is not
the string that spells it, a list or object key compares element-wise / by own
keys with order ignored — and is never looked through. A row the host names
keeps the host's id whatever `$key` member it carries.

## The AST as a contract

```rust
use oqx::walk::{Node, VisitContext, Visitor};
use oqx::{parse_string, print, print_query, visit};

let q = parse_string("people { select name, n: jobs { employer } where jobs exists { !end } }")?;

// every consumer directive, with the clause it sits in and the scope depth it is evaluated at
struct Relations(Vec<(String, String, usize)>);
impl Visitor for Relations {
    fn enter(&mut self, node: Node<'_>, ctx: &VisitContext<'_>) -> bool {
        if let Node::Op(op) = node {
            let clause = ctx.clause.map_or("", |c| c.as_str()).to_owned();
            self.0.push((print(Node::Expr(&op.receiver)).unwrap(), clause, ctx.depth));
        }
        true
    }
}
let mut rels = Relations(Vec::new());
visit(Node::Query(&q), &mut rels);
// [("jobs", "select", 1), ("jobs", "where", 1)]

print_query(&q)?; // the canonical source — collection-scoped, `collect` as the bare brace (0.26);
                  // `print` fails (stage `Print`) on a binding — use `print_template`
```

Spans are `[start, end)` in Unicode code points over the raw source (a
template's `raw_source`, where a binding occupies its `${n}` marker), the unit
every offset in a lex/parse error uses too. Nodes a tool builds (`build::*`)
carry `Span::EMPTY`; `strip_spans` normalizes a parsed tree for comparisons.

## Features

- `json` — `From`/`Into` between `oqx::Value` and `serde_json::Value`, plus the
  AST's `Serialize`/`Deserialize` in the exact JSON shape the reference produces
  (`kind`-tagged, camelCase, explicit nulls, operators as source words — proven
  equal by `spec/oqx/cases/ast.json`), `ast_to_json(&query)` (stamped with
  `"oqx": LANGUAGE_VERSION`) and `query_from_json`.
- `sqlite` — `adapters::sqlite::SqliteTable`, a `QueryPlanner` that pushes the
  flat query core (scan + translatable conjunctive predicates, `LIMIT` for
  unordered `first`/`single`) into SQL over a bundled SQLite via `rusqlite`,
  leaving the rest to the in-memory residual. Implies `json`.

## License

MIT
