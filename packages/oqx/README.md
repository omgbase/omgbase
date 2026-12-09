# @omgbase/oqx

**Generic Object Query eXpression engine for JavaScript.**

OQX is a small query language for querying ordinary in-memory JavaScript objects
and collections — arrays of records, nested relations, recursive trees — with a
readable, declarative syntax. This package is the **generic collection kernel**:
the OQX language semantics separated from any particular data model, exposed as a
JavaScript tagged template.

> **Where this lives.** `@omgbase/oqx` is part of the
> [omgbase monorepo](https://github.com/omgbase/omgbase) at `packages/oqx`, but it
> is published independently under its own version line and has **zero runtime
> dependencies** — it is usable without omgbase, and omgbase code is never
> imported here (omgbase binds it from the outside via the `DataContext` seam).
> OQX is a language with more than one implementation; the specification is
> [`spec/oqx`](https://github.com/omgbase/omgbase/tree/main/spec/oqx). The
> language version is the package version's `major.minor` (`LANGUAGE_VERSION`,
> `"0.34"`); the patch digit is this implementation's own.
> Requirements: Node ≥ 22.13 for `@omgbase/oqx/sqlite`; Node ≥ 22.18 to run the
> test suite (see [Requirements](#requirements)).

```js
import { oqx } from "@omgbase/oqx";

const people = [
  { name: "Bob", id: 124, title: "Engineer",
    jobs: [{ employer: "Globocorp", start_date: "1984/05/01", end_date: "1990/01/01" },
           { employer: "Globocorp", start_date: "2001/03/01" }] },
  // …
];
const company = "Globocorp";

const employees = oqx`
  ${people} {
    select name, id, title
    where jobs exists { employer == ${company} and not end_date }
  }
`;
// → [{ name: "Bob", id: 124, title: "Engineer" }, …]  (current Globocorp employees)
```

## Why a tagged template

Interpolations cross the host/OQX boundary as **typed value bindings, never as
source text** — prepared-statement semantics. A `${…}` heading the body
(`${people} { … }`) is the collection being queried; a `${…}` in a predicate is an ordinary host value.
Because values are never spliced into the query text, they cannot alter the
grammar and there is no injection surface. The compiled query is cached by the
template's identity and re-runs with fresh bindings each call.

## Language tutorial

A query names its **source collection** and then, in braces, its **body** — a
list of clauses in a **fixed order**. Each clause appears at most once, and
every one is optional. Comments are JavaScript's (0.28): `// to the end of the
line` and `/* across lines */`, whitespace anywhere between tokens — handy for
disabling a clause while refining a query — and never inside a string or a
template's text; the canonical printer drops them.

```
<collection> { … }           ${people} { … }        (a binding, a named root, a navigation or a call may head the body)
<collection> count { … }     a consumer word before the brace reduces the whole query (count, exists, none, first, single)

  [ [select] projection ]    name, id, title: label        (or: select distinct …, … values)
  [ from <expr> ]            from jobs                     (re-projection: each row replaced by the rows `jobs` yields — never the source)
  [ where <predicate> ]      where age >= 18 and jobs exists { not end }
  [ follow <dest>, … ]       follow children { depth 4 }     (or: follow before, after; follow ^people { where … })
  [ flatten <expr> … ]       flatten tags as t               (0.25; the one clause that may repeat)
  [ group by <key>, … ]      group by city, decade: (age - age % 10) / 10     (0.24; then select reads keys, aggregates, rows)
  [ having <predicate> ]     having count() > 1
  [ order by <expr> … ]      order by age desc, name
  [ limit N ]                limit 10
  [ offset N ]               offset 20
```

**The collection heads the body, and nothing follows the closing brace.** The
collection before the brace supplies the rows, so a body never names its
source; the one clause that still spells `from` is the **re-projection** —
`${people} { from jobs where !end }` is every current job across all people.
The same body grammar applies inside every nested block (`jobs { … }`, `jobs
exists { … }`, …): a block's receiver is its source exactly as the whole
query's is.

**`select` is the only keyword you may drop, and only when the projection comes
first** (`${people} { name, id }`). Every other clause always carries its
keyword — with one piece of sugar (0.17): a body whose leading expression
is syntactically a predicate is a `where`-first body (`${people} { age > 40 }` ≡
`${people} { where age > 40 }`, `jobs exists { !end }` ≡ `jobs exists { where
!end }`; a bare name still projects, so `${people} { active }` selects the field
`active` and `${people} { is active }` — or `{ where active }` — filters; see
§10). A consumer is a word before the brace, never a projection: `${people}
count { … }` counts, `${people} { count }` projects a field called `count`.
Writing a clause out of order is a parse error that names the order (`` `select`
must come before `from` — OQX clause order is select, from, where, frontier,
follow, flatten, group by, having, order by, limit, offset ``).

**The clause form** — `select name, id from ${people} where …`, the source
written as a `from` clause — is the pre-0.26 spelling. It is still accepted and
parses to the identical tree, so existing queries keep working; `print` no
longer writes it (it renders every query collection-scoped), and this README
teaches the collection-scoped form throughout. In that form the top-level
`from` is required, a predicate there always needs `where` (`age > 15 from
${people}` is an error, because `where` would precede `from`), and `from
${people} count` is an error that points at `${people} count { … }`.

The examples below all use this dataset:

```js
const people = [
  { name: "Bob",   id: 124, title: "Engineer", active: true,  age: 41, city: "NYC",
    jobs: [{ employer: "Globocorp", start: "1984", end: "1990" },
           { employer: "Globocorp", start: "2001" }] },
  { name: "Alice", id: 7,   title: "Director", active: true,  age: 52, city: "SF",
    jobs: [{ employer: "Initech",   start: "1999", end: "2005" },
           { employer: "Globocorp", start: "2010", end: "2015" }] },
  { name: "Carol", id: 55,  title: "Analyst",  active: false, age: 29, city: "NYC",
    jobs: [{ employer: "Globocorp", start: "2020" }] },
];
```

### 1. Source: the collection before the brace

Every query reads from a source collection, written before its body. In the
tagged template the source is normally an interpolated value; it may also be a
named root, a navigation or a free-function call (see
[data context](#data-context-string-queries-and-named-roots)).

```js
oqx`${people} { select name }`;
// [{ name: "Bob" }, { name: "Alice" }, { name: "Carol" }]
```

### 2. Projection (select)

List the fields to keep. With **no** projection you get the raw rows unchanged.

```js
oqx`${people} { select name, id }`;
// [{ name: "Bob", id: 124 }, { name: "Alice", id: 7 }, { name: "Carol", id: 55 }]

oqx`${people} { where active }`;                  // no projection → whole objects
// [ <Bob>, <Alice> ]
```

A projection item can be:

- a **bare field** — `name`;
- a **dotted navigation**, keyed by its last segment — `meta.slug` produces
  `{ slug: … }`;
- an **alias / value expression** — `label: name`, `decade: age / 10`;
- a **nested collection** — `current: jobs { … }` (see §6).

```js
oqx`${people} { select label: name, decade: age / 10 where name == "Bob" }`;
// [{ label: "Bob", decade: 4.1 }]
```

An item that is not a plain navigation — a call, arithmetic, a comparison — has
no natural key, so it must be aliased (`n: size(jobs)`), unless the projection is
in `values` mode (next).

The `select` keyword may be dropped when the projection is the first clause —
`${people} { select name }` is identical to `${people} { name }`. The keyword
form hosts `select distinct` (§6), and is the only way to write a projection
whose first item would otherwise be read as a predicate (§10; there is no other
keyword-less clause). The projection always comes *first* in a body:
`${people} { where active select name }` is an ordering error.

**`values` — scalar projection.** Ordinarily every row projects to a record. Add
`values` after a projection of exactly **one** item to get the value itself:

```js
oqx`${people} { select name values }`;                        // ["Bob", "Alice", "Carol"]
oqx`${people} { select name.upper() values where age < 30 }`;  // ["CAROL"]  (no alias needed)
oqx`${people} first { name values where age > 50 }`;           // "Alice"
```

`values` is a result-shape mode, not a consumer: it works in the top-level
projection and inside any `collect` / `first` / `single` block, and composes with
`distinct` (`${jobs} { select distinct employer values }` is the distinct set of
employers as strings, not `{ employer }` records). An alias, if present, is
ignored; a lift (`^name:`) cannot be combined with it.

**`$it` — the current item.** Every scope has a current value; `$it` is
that exact value, whatever its type (an object row or a plain scalar). Bare names
still navigate it (`name` ≡ `$it.name`), so `$it` matters exactly where
there is nothing to navigate: collections of numbers or strings, or handing the
whole row somewhere. Together with `values` this makes scalar collections
first-class:

```js
const scores = [10, 60, 70, 45];
oqx`${scores} { select $it values where $it > 50 }`;        // [60, 70]
oqx`${scores} { select $it values order by $it desc }`;     // [70, 60, 45, 10]

const players = [{ name: "Ann", scores: [10, 60, 70] }, { name: "Ben", scores: [45] }];
oqx`${players} { select name, big: scores { $it values where $it > 50 } }`;
// [{ name: "Ann", big: [60, 70] }, { name: "Ben", big: [] }]

oqx`${people} { select employee: $it where name == "Bob" }`;   // [{ employee: <Bob> }]
```

Inside a nested block `$it` is the inner item; the enclosing row is `^$it`
(§3). At the root scope `$it` is the context's **root object** (language 0.18;
`DataContext.rootObject()` — `DefaultContext` returns the roots record, so
`^$it` from a top-level row is `{ people, … }` and `entries(^$it)` lists the
named roots). `$it` is the only name
for the current item (language 0.15; through 0.14 it was spelled `$value`, and
there is no synonym): `$value` is now an ordinary property read, like any other
non-metadata `$name` — a row `{ "$value": 3 }` projects `3`, a row without one
reads absent. A row that itself owns a `$it` property is shadowed by the
intrinsic; reach it with `^` from a nested scope or rename it upstream.

**`entries(x)` and `$key` — records to collections, explicitly.** A plain object
is **not** iterable: `${obj} { … }` is one row (the object). `entries(obj)`
converts it into a collection of entries, and inside such a scope the current
item is the property's **value** — `$it` and bare names read it — while
**`$key`** is the property's key:

```js
const settings = { theme: "dark", fontSize: 14, autosave: true };
oqx`entries(${settings}) { select key: $key, value: $it }`;
// [{ key: "theme", value: "dark" }, { key: "fontSize", value: 14 }, { key: "autosave", value: true }]
oqx`entries(${settings}) { select $key values where $it != "dark" }`;   // ["fontSize", "autosave"]

const flags = { beta: { on: true }, legacy: { on: false } };
oqx`entries(${flags}) { select $key values where on }`;                 // ["beta"]  (bare `on` reads the value)

oqx`${users} { select name, on: entries(prefs) { $key values where $it } }`;   // as a nested receiver
oqx`${users} { select name where entries(prefs) exists { $key == "dark" and $it } }`;
```

`entries(array)` yields numeric index keys, a `Map` yields its entries, and
absence/scalars yield nothing. An entry's `$key` is its key — and since
language 0.20 `$key` is the **identity** every row is known by (§9): an
ordinary row's `$key` is the host's identity, else the record's own `$key`
member, else structurally the row itself; an array element has no implicit index — `entries(arr)` is how you
ask for one. As a plain value (not a source) `entries(x)` is an array of
`{ key, value }` records.

### 3. Predicates (where)

`where` filters rows. The predicate language has comparisons (`== != < <= > >=`),
boolean operators — the words `and`, `or`, `not`; the symbols `&& || !` are
accepted synonyms — with grouping `( )`, membership (`in`), arithmetic
(`+ - * / %`), and bare truthiness. With a projection the `where` keyword is
written (`{ name where age >= 18 }`); a body that is *only* a predicate may lead
with it (`${people} { age >= 18 }`, §10) — but a leading bare name is a
projection, so the bare-field filter is `{ is active }` or `{ where active }`.

```js
const min = 40;
oqx`${people} { select name where age >= ${min} }`;         // → Bob, Alice
oqx`${people} { select name where city in ${["SF", "LA"]} }`; // → Alice
oqx`${people} { select name where !active }`;               // → Carol
```

Equality is **typed and strict** (`5 == "5"` is false); a comparison against an
absent (`null`/`undefined`) field is simply false rather than an error.

**String literals** may be double- or single-quoted (`"NYC"` / `'NYC'`) and
support backslash escapes: `\n`, `\t`, `\r`, `\0`, and `\<any other char>`
for that character itself (`\"`, `\'`, `\\`). An unterminated string is a lex
error. Note that inside the `oqx` tagged template JavaScript resolves its own
escapes first (the template's cooked strings are what OQX lexes), so `\\n` in
your source reaches OQX as `\n`. Usually you don't need any of this —
interpolate the host value instead (`where name == ${name}`).

**Ranges.** A Ruby-style range `lo..hi` (inclusive) or `lo...hi` (exclusive high
end) is a value, used most often as the right side of `in`. Either bound may be
omitted for an open-ended range (`..hi`, `lo..`). Bounds compare with the same
ordering rules as `<`/`<=`, so ranges work over numbers and over ISO-8601
date/time strings alike:

```js
oqx`${people} { select name where age in 40..50 }`;   // 40 ≤ age ≤ 50
oqx`${people} { select name where age in 40...50 }`;  // 40 ≤ age < 50 (excludes 50)
oqx`${people} { select name where age in 40.. }`;     // 40 and up
oqx`${people} { select name where age in ..29 }`;     // up to and including 29
oqx`${events} { select label where on in "2026-01-01".."2026-03-31" }`;   // dates in Q1
```

Bounds may be interpolated (`where age in ${lo}..${hi}`). A range membership is
not pushed into a storage backend — it is finished in-memory over the rows the
backend returns — so it always evaluates by the rules above.

When a range arrives as string **data** rather than as a literal, `range(s)`
coerces it: `where "2026-02-14" in range(window)` reads `window`'s string
(`"2026-01-01..2026-01-31"`) as a range and tests coverage. A bare field stays a
plain string (`window == "…"` compares text) — `range(...)` is the explicit
opt-in, so a value that merely looks rangey is never silently reinterpreted. A
non-range string yields an absent range, so `x in range(bad)` is just false.

**Interpolations are always values, never syntax.** `where name == ${x}` compares
against the value of `x`; a string in `x` can't inject operators or identifiers.

**The `select` names are the names of the rows.** A name defined in a body's
projection may be used in every clause of that body that reads its rows —
`where`, `having`, `frontier`, a `follow` destination, `flatten`, a `group by`
key, `order by` — and in the items to its right (0.27; through 0.26 only
`where` and the later items saw it). An alias shadows a same-named field
wherever it is visible; `$it.name` reads the field regardless. The alias's
expression is substituted inline before evaluation (`resolveAliases`, applied
once by the run entry points — the parsed tree keeps what you wrote), so it
costs nothing at run time and a storage planner still sees ordinary clauses:

```js
oqx`${people} { select name, adult: age >= 18 where adult }`;        // ≡ where age >= 18
oqx`${people} { select name, active: age > 50 where active }`;       // the ALIAS, not the field → Alice
oqx`${people} { select name, decade: age / 10 order by decade }`;    // ≡ order by age / 10
oqx`${people} { select name, current: jobs { employer where !end } where current }`;
// a collect alias in predicate position means "non-empty" → Bob, Carol
oqx`${people} { select name, current: jobs { employer where !end } where current.size() > 1 }`;
// … and inside an expression it is the block itself
oqx`${people} { select id, kids: children { where ok } where id == 1 follow kids }`;  // walk the alias
```

A nested block reads the enclosing body's aliases through `^`, the way it reads
the enclosing row: `^k` is the alias `k` of the body one scope out, its
expression re-read on that row (`k: kind` → `^kind`; `kids: children { where
ok }` → `^children { where ok }`):

```js
oqx`${people} { select k: kind, peers: ^people count { where kind == ^k } }`;
```

Inside an alias's own expression (its nested blocks included) its name is still
the field (`name: name.upper()` is not recursive); a chain of aliases that comes
back to itself (`a: b, b: a … where a`) is a parse error, and so is naming an
item to the right (bare, or `^name` from a block). In a grouped body a key that
is a bare alias name takes the alias's expression (`select kk: kind, n: count()
… group by kk order by kk`: grouped by `kind`, projected as `kk`). `from`,
`limit`/`offset` and the source are never rewritten.

**Scoping: bare names are local, `^` reaches out.** A bare identifier resolves
against the **current row only**. If the row lacks that property the value is
absent — it never falls through to an enclosing row. To correlate with an
enclosing scope you say so explicitly with `^name` ("exactly one scope out";
`^^name` for two, and so on) — or by **depth** with `N^name` (language 0.18):
`0^people` is the root scope's `people` from any depth, `1^name` the top-level
row's `name`, `0^$it` the root object. `N^` is an integer touching a caret
(`1 ^x` is not one); it is pure sugar for the caret form with `levels = depth −
N`, and `N ≥ the current depth` is a parse error.

```js
const accounts = [
  { owner: "x", budget: 100, orders: [{ amount: 50 }, { amount: 150 }] },
  { owner: "y", budget: 200, orders: [{ amount: 250 }] },
];
oqx`${accounts} { select owner where orders exists { amount > ^budget } }`;
// [{ owner: "x" }, { owner: "y" }]   — `^budget` is the enclosing account's budget

oqx`${accounts} { select owner where orders exists { amount > budget } }`;
// []   — a bare `budget` is the ORDER's own budget: absent, so `>` is false
```

Every reference is therefore decidable from the query text alone. Adding a
`budget` field to the order rows later cannot change what `^budget` means, and a
typo can't silently capture an outer field. Present-but-falsy values (`null`,
`false`, `0`, `""`) are read like any other local value — there is no "absent, so
look outward" rule to trip over — and `^` always reads *exactly* N scopes out
(one past the root is absent, not the nearest match).

A `.member` access always navigates the value on its left. Named roots (see
[data context](#data-context-string-queries-and-named-roots)) live on the
*root* scope, one out from a top-level row: `^people` from a person row, `^^people`
from a row nested one level deeper. A receiver may start with `^` too, which is
how a nested consumer runs over a named root or an enclosing row's relation:

```js
execute("people { select name, peers: ^people { name where city == ^city and name != ^name } }", { people });
```

**Correlated subqueries.** Because inner and outer rows often share names, the
explicit `^` is what makes correlation unambiguous — e.g. each person's
siblings, where both the person and the candidates have a `parent`:

```js
const family = [
  { name: "Ada", parent: "Pat" },
  { name: "Ben", parent: "Pat" },
  { name: "Cy",  parent: "Sam" },
];
oqx`
  ${family} {
    select name,
           siblings: ${family} { name where parent == ^parent and name != ^name }
  }
`;
// [{ name: "Ada", siblings: [{ name: "Ben" }] },
//  { name: "Ben", siblings: [{ name: "Ada" }] },
//  { name: "Cy",  siblings: [] }]
```

Here `parent` is the inner candidate's parent while `^parent` is the outer
person's. (`^` in an expression *reads* one scope out; the same `^` as a
select-item prefix — `^name: …` in §7 — *binds* one scope out. Both mean "one
scope out.") A value bound into a scope by a lift is read there as a bare name,
like a row property.

### 4. Built-in functions

Methods on a value: `contains`, `startsWith`, `endsWith`, `matches` (regex),
`size`, `lower`, `upper`. Free functions: `list(x)` (coerce to an array), `size(x)`,
`has(x)`, `range(s)` (§3), `entries(x)` (§2).

```js
oqx`${people} { select name where title.startsWith("Eng") }`;      // → Bob
oqx`${people} { select name where title.lower() == "director" }`;  // → Alice
oqx`${people} { select name where has(age) and not has(nickname) }`;   // present vs absent
oqx`${people} { select name where tags.contains("admin") }`;       // array membership
```

- `has(x)` is true when `x` is **present** — anything other than `null` /
  `undefined`. `has(0)`, `has("")`, `has(false)`, `has([])` and `has({})` are
  all true; use bare truthiness (`where active`) when you mean truthy.
- **Truthiness** (0.30): falsy is absent, or the empty/zero form of its own
  type — `false`, `0`, `""`, `[]`, `{}` (through 0.29 an empty array or
  object was truthy); everything else is truthy.
- `.contains(v)` works on strings (substring) **and arrays** (an element equal
  to `v` under OQX's strict equality); on anything else it is false.
- `.size()` / `size(x)` is the length of a string or array, the key count of
  an object, and 0 for absent.
- `.matches(re, flags?)` searches the receiver's text for a regular expression
  written in the **OQX regex baseline** (below), unanchored unless the pattern
  anchors. `flags` is an optional string of `i` (case-insensitive), `m` (`^`/`$`
  also at newlines), `s` (`.` also matches `\n`); an absent receiver is `false`.
- The **infix regex operators** (0.22) are sugar over `matches` at comparison
  precedence: `a ~ b` is `a.matches(b)`, `a ~* b` is `a.matches(b, "i")`,
  `a !~ b` and `a !~* b` are their negations. Either side is any expression
  (`title ~ pattern`). An absent receiver is `false` under `~` and therefore
  `true` under `!~` — OQX's absent, not SQL's NULL. `!`/`not` bind tighter
  (`not a ~ b` is `(!a) ~ b`; write `a !~ b` or `not (a ~ b)`).

  ```js
  oqx`${people} { select name where title ~ "^Eng" }`;          // → Bob
  oqx`${people} { select name where title ~* "director" }`;     // → Alice
  oqx`${people} { select name where title !~ "Eng" }`;          // → Alice, Carol
  ```

Anything not in these tables is an **eval error** (`unknown function 'f(…)'` /
`unknown method '.m(…)'`) — see [custom functions](#custom-functions-and-methods)
for adding your own.

#### The regex baseline

OQX is a language with more than one implementation, so `matches()` does not
expose the host's `RegExp`. It compiles a fixed, portable dialect whose every
construct has one spec-defined meaning (`spec/oqx/SEMANTICS.md` §11):

- literals; escaped metacharacters `\. \* \+ \? \( \) \[ \] \{ \} \| \^ \$ \\ \/ \-`;
  `\n \t \r \f \v`; `\uXXXX` (four hex digits) and `\u{X…}` (any code point);
- `\d` = `[0-9]`, `\w` = `[A-Za-z0-9_]`, `\s` = JavaScript's white space (one
  listed set), `\D \W \S` their complements, `\b \B` word boundaries over that
  `\w`; bracket classes `[…]` / `[^…]` with ranges;
- `.` = any code point except `\n` (the line terminator is `\n` alone — `\r`
  is an ordinary character); anchors `^ $`; quantifiers `* + ? {n} {n,} {n,m}`
  and their lazy `?` forms; alternation `|`; groups `(…)`, `(?:…)`, `(?<name>…)`.

Everything else — lookaround, backreferences, inline flags `(?i)`, `\p{…}`,
`\x..`, octal, possessive quantifiers, POSIX classes, `\A \z` … — is an
`OqxError` (stage `eval`) naming the construct: `an inline flag (?i) is not
supported in OQX regular expressions`. A pattern that is malformed within the
baseline is `invalid regular expression …`; a bad flag is `unknown regex flag`
/ `duplicate regex flag`. The pattern is validated and rewritten before
`RegExp` sees it (`src/regex.ts`), so JavaScript-only behavior never leaks.

```js
oqx`${people} { select name where title.matches("^(eng|dir)", "i") }`;   // Bob, Alice
oqx`${one} { select x: "a\nb".matches("a.b") }`;                         // false: . stops at \n
oqx`${one} { select x: "a\nb".matches("a.b", "s") }`;                    // true
oqx`${one} { select x: "٣".matches(${"\\d"}) }`;                         // false: \d is ASCII
oqx`${one} { select x: "é".matches(${"^\\u{e9}$"}) }`;                   // true
```

A pattern with backslashes is easiest to pass as a binding (`${"\\d"}`): the
template's own escaping and the OQX string literal's `\<c>` escape would each
consume one level otherwise (`"\\\\d"` in the template is `\d` to the regex).

A host that wants JavaScript's own dialect can opt in per context:
`new DefaultContext(roots, { regexDialect: "native" })` hands patterns to
`RegExp` unvalidated (with the `u` flag plus the given flags). That is
implementation-defined and not portable to the Rust implementation.

### 5. Consumers

A consumer shapes a result set. There are six:

| Consumer  | Returns                        |
| --------- | ------------------------------ |
| `collect` | an array (the default)         |
| `exists`  | a boolean — one or more rows   |
| `none`    | a boolean — zero rows (the complement of `exists`) |
| `count`   | a number                       |
| `first`   | one record, or `null`          |
| `single`  | one record, or `null`; throws if more than one matches |

A bare `${people} { … }` is always `collect`. To reduce the **whole** query with
a different consumer, put the consumer word between the collection and the brace
— `<source> <consumer> { <body> }` — note this is *not* SQL: `${people} { count }`
projects a field called `count` (and in the clause form `from people count` is a
parse error that points here). A real reduction is a directive:

```js
oqx`${people} exists { where active }`;            // true
oqx`${people} count { where active }`;             // 2
oqx`${people} first { name where age > 50 }`;      // { name: "Alice" }
```

(A consumer block follows the same clause grammar as every body — the receiver
supplies the rows, so a `from` inside it re-projects rather than naming a
source. A leading bare identifier **projects** — `count { active }` selects a
field named `active`; write `count { where active }` or `count { is active }` to
filter. A leading predicate-shaped expression is the filter without the
keyword: `exists { !end }` ≡ `exists { where !end }`, §10.)

### 6. Nested collections and relations

The same consumers work as **postfix directives** over a relation of the current
row — `<relation> <consumer> { <body> }` — both in `where` and in a projection.

In `where`, an `exists { … }` tests non-emptiness and `count { … } <op> N` compares
cardinality:

```js
oqx`${people} { select name where jobs exists { !end } }`;   // has a current job → Bob, Carol
oqx`${people} { select name where jobs count >= 2 }`;     // ≥2 jobs → Bob, Alice
oqx`${people} { select name where jobs none { where end } }`; // no past job → Carol
```

`none { … }` is exactly `!… exists { … }`, kept as its own word because the
cardinality is the point. It is also how you say "every": *all* members active is
`members none { !active }` — there is deliberately no `all { … }`, whose
block would have to mean something different from every other consumer's.

In a projection, a bare block (`collect`) yields a nested array; `first` /
`single` yield one nested record:

```js
oqx`${people} { select name, current: jobs { employer where !end } where name == "Bob" }`;
// [{ name: "Bob", current: [{ employer: "Globocorp" }] }]

oqx`${people} { select name, firstJob: jobs first { employer } where name == "Alice" }`;
// [{ name: "Alice", firstJob: { employer: "Initech" } }]
```

A relation is just an expression evaluated on the row and coerced to a collection,
so nested blocks compose to any depth and can navigate dotted paths
(`author.books { … }`).

**`distinct`** dedups the rows a consumer sees by their **projected value**, so
counts and collections are over distinct projections rather than raw rows. Spell
it after the consumer (`count distinct { … }`, `jobs distinct { … }` for a
`collect`) or inside via `select distinct`:

```js
oqx`${jobs} { select distinct employer }`;             // distinct employers
oqx`${people} { select n: jobs distinct { select employer } }`;   // per person, unique employers
oqx`${people} { select name where jobs count distinct { select employer } == 1 }`; // worked at exactly one employer
```

An empty projection dedups by row identity (`count distinct { }` = distinct rows).

### 7. Lifts (`^`)

Sometimes you want to filter by a nested collection *and* keep a value from it.
A `^name:` item inside a `{ … }` block (a `collect`) that sits directly in the
top-level `where` does both: it filters (non-empty) and binds `name` into the outer
projection as a per-row array.

```js
oqx`
  ${people} {
    select name, currentEmployers
    where jobs { ^currentEmployers: employer where !end }
  }
`;
// [{ name: "Bob", currentEmployers: ["Globocorp"] },
//  { name: "Carol", currentEmployers: ["Globocorp"] }]
```

**Multi-level lifts (`^^`, `^^^`).** The caret count is how many scopes the value
binds *out* — `^` to the immediate enclosing projection, `^^` two out, and so on
(the mirror image of the `^`-read in §3). When a deeper lift fires repeatedly as
an intermediate collection fans out, its values **flatten-append** into one flat
list at the target scope — "every matching value from the subtree, N scopes out":

```js
const departments = [
  { name: "Eng",   teams: [{ id: "t1", members: [{ name: "Ada" }, { name: "Ben" }] },
                           { id: "t2", members: [{ name: "Cy" }] }] },
  { name: "Sales", teams: [{ id: "t3", members: [{ name: "Dee" }] }] },
];
oqx`
  ${departments} {
    select name, teamIds, allMembers
    where teams { ^teamIds: id where members { ^^allMembers: name } }
  }
`;
// [{ name: "Eng",   teamIds: ["t1", "t2"], allMembers: ["Ada", "Ben", "Cy"] },
//  { name: "Sales", teamIds: ["t3"],       allMembers: ["Dee"] }]
```

`^teamIds` (one out) and `^^allMembers` (two out) bind to the same department row
at once. Because accumulation happens as each intermediate collection is
iterated, the intermediate scopes must be `collect`/`count` bodies (which iterate
fully), not a short-circuiting `exists`.

### 8. Ordering

`order by <expr> [asc|desc]`, comma-separated for tie-breaks. Absent values sort
last. The sort expression reads the row (fields, `$it`, recursion
intrinsics) through the body's `select` aliases (0.27): `order by decade` with
`decade: age / 10` sorts by `age / 10`; `order by $it.decade` sorts by the field.

**Every key is evaluated once for every row, before any comparison** (0.31,
SEMANTICS §17): row by row in input order, key by key within a row. A key that
raises therefore raises whatever the data — `order by a, boom(a)` fails even
when no two rows tie on `a`, and a key fails over a single row — and a key
that is itself a nested query runs once per row, not once per comparison.

```js
oqx`${people} { select name where city == "NYC" order by age desc }`;
// [{ name: "Bob" }, { name: "Carol" }]
```

### 8b. Bounding: `limit` / `offset`

`limit N` and `offset N` bound the row set **after** `where`, `order by`, and
`distinct`, and **before** the consumer reduces it — so they mean the same thing
under every consumer: `count { … limit 5 }` is at most 5, `first { … offset 1 }`
is the second row, `exists { offset 2 }` asks for a third. They work at the top
level and inside any block, and `N` may be a literal, a `${…}` binding, or an
outer reference — `limit ^n` reads the enclosing row's `n`, as `^` does everywhere
inside `{ … }`; it must be a non-negative integer.

```js
oqx`${people} { select name values order by age desc limit 2 }`;            // ["Alice", "Bob"]
oqx`${people} { select name values order by age desc limit 1 offset 1 }`;   // ["Bob"]
oqx`${people} { select name, latest: jobs { employer values order by start desc limit 1 } }`;
oqx`${people} { select name where jobs exists { offset 1 } }`;              // has a second job
```

A storage adapter that pushes the whole query may translate them to SQL
`LIMIT`/`OFFSET`; the shipped `SqliteTable` leaves them to the residual.

### 8c. Grouping and reductions (0.24; `$rows` and reductions as ordinary functions since 0.29)

`group by <key>, …` — after `where`/`follow`, before `order by` — turns the rows
a body yields into **one row per distinct key tuple**. A key is a bare name
(`city`), a dotted navigation named by its last segment (`meta.region`), or an
aliased expression (`decade: (age - age % 10) / 10`); key values compare as
identities (absent ≡ `null`), groups come in first-appearance order. After the
grouping the body reads the **group**: `$it` is the key record, `$key` its
identity, and **`$rows`** is the group's rows — a value and a receiver
(`$rows { name values }`, `$rows count { where active }`, `$rows first { … }`).
A key name reads the key; **any other bare name reads the list of that
property's value across the group's rows** (0.29) — `product` over a two-row
group is `["baseball", "mitt"]` — which is what makes a reduction an ordinary
function: `sum(pay)` works because `pay` **is** the list. Through 0.28 a
non-key bare name was a parse error and the group's rows were reached only
through `rows` (bare, no `$`) or an aggregate's argument. Without a `select`
the projection is the keys plus `count: count($rows)`.

```js
oqx`${people} { group by city }`;
// [{ city: "NYC", count: 2 }, { city: "SF", count: 1 }]
oqx`${people} { select city, n: count($rows), oldest: max(age), names: collect(name) group by city order by count($rows) desc }`;
oqx`${people} { select city, active: $rows count { where active } group by city having count($rows) > 1 }`;
oqx`${people} { select decade, n: count($rows) group by decade: (age - age % 10) / 10 order by decade }`;
oqx`${people} count { group by city }`;   // the number of groups
```

**Reductions** (0.24; ordinary collection functions since 0.29) — `count sum
min max avg collect first last any all` — are reserved free-function names,
but no longer a syntactic category: each takes **one collection** and is legal
**wherever a call is legal**, grouped or not. `count($rows)` counts rows;
`count(pay)` counts the present values of the per-row list `pay`. Every value
reduction sees only the **present** elements of its argument — `sum(e)` (`0`
of none; a non-number is an eval error), `avg(e)`, `min(e)`, `max(e)` (OQX
ordering; absent of none), `collect(e)` (the present values, in order), `first(e)`,
`last(e)`; `any(p)` / `all(p)` test truthiness over the elements (absent is
false). Reductions **nest** (`sum(collect(…))`) and **`$rows` is total**
(0.29): in an ungrouped body `$rows` is `[$it]` — a row is a group of one —
so `sum($rows { quantity * price values })` is an ordinary per-row
expression even with no `group by` at all. `distinct` is not a call modifier:
dedupe with the collection's own `select distinct`
(`count($rows { select distinct e values })` — through 0.28 this was
`count(distinct e)`).

`having` is the post-group `where` (it may name a select alias: `having n >
1`); `order by` reads the group scope, aliases included (`order by n` with
`n: count($rows)` is `order by count($rows)`; 0.27); `limit`/`offset` bound
the groups; `distinct` with `group by` is an error (redundant). `count { … }`
is a value wherever a value stands (`n: jobs count { pay > 1 }`), in or out
of a group. A nested block may group too (`jobs { employer, total:
sum(pay) group by employer }`), and every consumer reduces the groups (`jobs
count { group by employer }`). One staging rule: `$rows` is legal in every
clause (it's `[$it]` before `group by`, the group's rows after), but a
pre-group clause (`where`, a group key, …) may not read a **select alias**
whose definition reads `$rows` — that item was written for the group scope,
and inlining it pre-group would silently answer the same thing for every row
(`select n: count($rows) … where n > 1` names the fix: move it to `having`).
Spec: `spec/oqx/SEMANTICS.md` §24.

### 8d. Flatten (0.25)

`flatten <expr> [{ … }] [as <name>]` — after `follow`, before `group by`; one or
more — splits one value into rows: each row becomes one row per element of the
value, the **parent row with `name` bound** beside its own properties at the
same depth (`$it`, `^` and a walk's intrinsics unchanged). An array → one row
per element (an empty list yields none); an object → one row; **absent → one
row with the name absent** (a missing field never drops the row); a scalar →
one row with the scalar (not the §3 error — nothing is sourced from it). A plain
navigation names itself by its last segment (`flatten tags` rebinds `tags`;
`flatten tags as t` keeps the list readable); anything else needs `as`. The
block is the receiver block over the elements, applied first (`flatten tags { $it
!= "b" } as t`; `flatten jobs { employer values order by pay desc limit
1 } as j`). Flattens chain (`flatten jobs as j flatten j.tags as t`), `where`
runs before them, `group by` groups the flattened rows (a bound name is a key),
`order by`/`limit` and every consumer apply to them, and a flattened row's
`$key` is the pair `[parent, element]`, so `distinct`/`is`/`follow` tell
`(doc, "a")` from `(doc, "b")`.

```js
oqx`${people} { select name, tags flatten tags }`;
// [{ name: "Bob", tags: "a" }, { name: "Bob", tags: "b" }, { name: "Carol" }]   (Carol has no tags)
oqx`${people} { select name, t flatten tags { $it != "b" } as t }`;
oqx`${people} { select t, n: count($rows) flatten tags as t group by t order by count($rows) desc }`;
oqx`${people} count { flatten tags as t }`;   // the number of (person, tag) rows
```

Spec: `spec/oqx/SEMANTICS.md` §25.

### 8e. The present operator `?` (0.30)

`x?` is postfix, tightest of all (like `!`): over an **array** it is the
**present elements**, in order — **absent when none survive**, including an
array that started empty (never `[]`); over anything else (a scalar, an
object, absent itself) it is unchanged. Its job is letting one expression
mean the right thing whether a name is a row-scope scalar or a group-scope
per-row list (§8c): `weapon?` is just `weapon` at row scope, and the
present-filtered list at group scope.

```js
oqx`${characters} { select name, weapon? }`;                      // row scope: weapon unchanged
oqx`${characters} { select city, weapon? group by city }`;        // group scope: the present weapons
oqx`${characters} { select city group by city having weapon? }`;  // "some row in this group has one"
```

Because `[]` is now falsy (0.30, §4 below), `has(x?)` finally agrees with
`!x?` / `where x?` on "did anything survive" — before 0.30, `has(x?)` was
unconditionally true, since an empty array was present. Reductions are
unaffected: `count`/`sum`/`collect`/etc. already skip absent elements, so
`count(weapon?)` and `count(weapon)` agree. There is no `x?!` ("raise when
nothing survives") — `first(x)!` / `last(x)!` already say that, with a
choice of end. Spec: `spec/oqx/SEMANTICS.md` §5c.

### 8f. Dereference `@` (0.31)

`@x` hands the **value** of `x` to the host, which finds and returns what it
refers to. One mechanism, two uses: pointing at an object by its address, and
traversing the references data holds.

```js
const docs = {
  "/co/acme.md":   { name: "Acme",   city: "Paris" },
  "/co/globex.md": { name: "Globex", city: "Oslo" },
  "/jobs/1":       { title: "dev", employer: "/co/acme.md" },
  "/jobs/2":       { title: "ops", employer: "/co/globex.md" },
};
const people = [{ name: "ann", employer: "/co/acme.md", jobs: ["/jobs/1", "/jobs/2"] }, { name: "cy" }];
const resolve = (address) => docs[address];           // undefined = nothing there
const q = (source) => execute(source, { people }, { resolve });

q('people first { hq: @"/co/acme.md".city }');        // { hq: "Paris" } — the object at that address, then a member
q("people { name, co: @employer.name }");             // [{ name: "ann", co: "Acme" }, { name: "cy" }]
q("people { name, employers: @jobs { @employer values } }");
// [{ name: "ann", employers: [{ name: "Acme", … }, { name: "Globex", … }] }, { name: "cy", employers: [] }]
q('@"/jobs/1" { title }');                            // { title: "dev" } — a dereference heads a whole query
```

- **The sigil is affixed and binds to one primary**, tighter than every suffix:
  `@customer.name` is `(@customer).name`, `@"/a.md".leads` reads `leads` of the
  resolved object, `@x!` requires the resolved value, `@jobs { … }` is a block
  over the resolved jobs. The operand is a string, a template literal
  (`` @`/co/${slug}.md` ``), a name, an outer reference (`@^owner`), a binding
  (`@${address}`), a parenthesized expression, a list expression or a list literal, or another dereference
  (`@@x`). Anything else takes parentheses: `@(customer.path)`,
  `@(first(refs))`. `@ x`, `@5`, `@true` and `@f(x)` are parse errors.
- **Missing is absent.** An absent operand is absent (the host is not asked),
  and a target the host does not find is absent — never the unresolved string,
  never an error. `@x!` makes it required.
- **A list lifts pointwise**: `@jobs` over a list of addresses is a list of the
  same length, in order, duplicates resolved again, an absent in the position of
  a member whose target is missing (`@jobs?` drops those). An inner list is
  handed to the host as one value, and an address that resolves to a collection
  contributes that collection as one member — nothing is flattened.
- **In row position** the result is coerced like any value (§9b): a list is a
  collection, an object one row, absent no rows. So a dereference is a block
  receiver, a consumer-test receiver (`where @jobs exists { … }`), a `follow`
  destination (`follow @next`) and the source of a query.
- **Naming.** A dereference of a navigation is keyed by it: `people { @employer }`
  projects `employer`, `flatten @jobs` binds `jobs`, `group by @employer` is the
  key `employer`.
- **The host decides what an address means** — `DataContext.resolve` (see
  [Tier 2](#tier-2--a-custom-datacontext-bind-any-data-model)); `execute`, `run`
  and `runQuery` take a `resolve` function for the default context. **Without a
  resolver every `@` is an eval error**, even over an absent operand, so a
  query that depends on resolution never silently reads strings as objects.

### 8g. Key lookup `x["name"]` (0.32)

A bracket whose **whole content is one string literal** is a key lookup. It is
how a property whose name is not an identifier is read — `my-property` is a
subtraction, `from` a keyword — and how a row is picked by the key it is known
by.

```js
const people = [{
  name: "ann", "employee-id": 7,
  meta: { "created-by": { name: "Bo" } },
  prefs: { theme: "dark", "font-size": 12 },
  tags: ["x", "y"],
}];
const q = (source) => execute(source, { people });

q('people { id: $it["employee-id"], by: meta["created-by"].name }');   // [{ id: 7, by: "Bo" }]
q('people { a: prefs["theme"], b: prefs.theme }');                     // [{ a: "dark", b: "dark" }] — the same read
q('people { $it["employee-id"] }');                                    // [{ "employee-id": 7 }] — named by its key
q('people { size: entries(prefs)["font-size"], tag: tags["y"] }');     // [{ size: 12, tag: "y" }] — a row by its $key
q('people { v: prefs["nope"], w: name["k"] }');                        // [{}] — a missing key, a scalar receiver: absent
q('people { who: meta["created-by"] { name } }');                      // [{ who: { name: "Bo" } }] — a block over it
execute('prefs["theme"]', { prefs: { theme: { name: "dark" } } });     // { name: "dark" } — a lookup alone is a whole query (0.33)
```

- **The syntax decides the form, the receiver's value decides the meaning**, at
  run time, by the cardinality rule (§9b):
  - over **one object** it is the member with that name — exactly what `.name`
    reads, through the same `DataContext.get` — so `prefs["theme"]` is
    `prefs.theme`;
  - over a **collection** it is the **first** row, in collection order, whose
    `$key` equals the string: an entry's key (`entries(prefs)["theme"]`, the
    entry's value), an element of a list of strings, or the id a host names for
    its rows (`identityOf`), or the `$key` a record carries — so a list a
    block keyed is looked up by that key (`js: jobs { $key: id, pay }` makes
    `js["r2"]` the record whose `id` was `"r2"`, §9). Plain objects that carry
    no `$key` have no string identity under the default context, so
    `jobs["r2"]` over them is absent — `jobs[id == "r2"]` is the predicate
    bracket;
  - an **absent or scalar** receiver is absent. It never raises.
- **Every other bracket is unchanged**: `x[0]`, `x[${n}]` (a bound string is
  still an index, never a key), `x[name == "k"]`, `x["a" == "a"]`.
- **A postfix suffix and a navigation step.** It chains (`a["b"]["c"]`,
  `a["b"].c`, `a[0]["k"]`, `a["k"][0]`), takes `!` and `?` (`x["k"]!` is the
  generic required value), and is a receiver wherever `.name` is one:
  `prefs["theme"] { … }`, `where $it["line-items"] exists { qty > 1 }`,
  `follow $it["next-steps"]`, `x["k"] count`. It is not a directive, so a block
  after it is an ordinary block over the value (`[]` over a missing key, where
  `jobs[0] { name }` is absent). **Alone it is a whole query** (0.33): a
  receiver chain whose last step is a key lookup, with nothing after it, is
  that receiver with the empty block — `docs["d_14"]` is `docs["d_14"] { }`
  (one record over an object, a list over a list, `[]` when the key refers to
  nothing). A chain ending in anything else (`docs`, `meta.owner`) is still a
  parse error.
- **Naming.** An unaliased lookup is keyed by its key: `people {
  $it["employee-id"] }` projects `employee-id`, `meta["created-by"].name`
  projects `name`. A `group by` key and a `flatten` take the key as their name
  only when it is an identifier (`group by prefs["theme"]`); otherwise they need
  an alias (`group by k: $it["my-key"]`, `flatten $it["my-tags"] as t`).
- **A computed key is not part of the language.** The spelling kept for it — a
  template literal alone in the bracket, `` x[`${name}`] `` — is a parse error
  today.
- **Cost.** Over a collection the lookup scans, unless the context offers an
  index on its rows' identity: `indexFor(collection, ["$key"])` returning a
  `RowIndex` with `lookupRows` (see [Tier 2](#tier-2--a-custom-datacontext-bind-any-data-model)).

Spec: `spec/oqx/GRAMMAR.md` §4, `SEMANTICS.md` §27.

Spec: `spec/oqx/GRAMMAR.md` §4, `SEMANTICS.md` §26.

### 9. Recursion: `follow`

`follow <destination>, …` turns a query into a bounded recursive traversal: the
`where` selects the seed rows, and `follow` walks one or more **destinations**
from each reached row. It's fully duck-typed — a relation is any expression
yielding successors; a row that lacks it is simply a leaf.

```js
const tree = [{ id: "root", children: [
  { id: "a", children: [{ id: "a1", children: [] }] },
  { id: "b", children: [] },
]}];

oqx`${tree} { select id, depth: $depth follow children order by $depth, id }`;
// [{ id: "root", depth: 1 }, { id: "a", depth: 2 }, { id: "b", depth: 2 }, { id: "a1", depth: 3 }]
```

Reached rows expose recursion **intrinsics** in `select` / `order by`:
`$depth` (1-based), `$leaf` (no successors), `$frontier` (there is unfollowed
graph beyond — a boundary or the depth cap), `$ordinal` (a deterministic 1..N
rank over the walk, ordered by depth then path), and `$stop`
(`"interior"` / `"leaf"` / `"frontier"` / `"depth"` / `"cycle"`, precedence
cycle > frontier > depth > leaf > interior — only `interior` rows expand). A
brace after a destination opens that destination's **block** (language 0.20),
whose body has two clauses of its own after `where`: `depth <n>` and
`frontier <pred>`:

```js
oqx`${tree} { select id, stop: $stop follow children { depth 2 } order by $ordinal }`;
// a1 is never reached; a and b report stop:"depth"
```

The intrinsics belong to the reached row's own scope like any other name: inside
a nested block (`kids: children { … }`) a bare `$depth` is the nested
row's own `$depth` property (absent unless the data carries one), and the
occurrence's depth is `^$depth`. The same holds everywhere the metadata is not
present — outside a `follow`, `$depth`/`$ordinal`/`$stop`/`$leaf`/`$frontier`
are ordinary property reads (a row `{ "$depth": 3 }` projects `3`). `$key` is
the exception: it is the row's identity everywhere (below). Where the metadata
exists it wins over a same-named property (language 0.13; before, the six names
read absent everywhere they were not metadata).

The walk is **per-path**: a node reached by N distinct paths yields N
occurrences, and revisiting an identity already on the current path is admitted
**once** as `$stop == "cycle"` and never re-expanded, so cycles terminate without
runaway. `follow distinct` collapses occurrences to reached nodes (the minimal
`(depth, path)` per identity).

**Destinations** (language 0.14) are comma-separated; the walk is their union.
A **plain destination** is a relation of the current row (`children`, `doc.out`,
`entries(kids)`, a tuple `(before, after)` — one destination over the union of
its elements; an outer reference `^rel` on its own or a literal is a parse
error). A **destination block** is a receiver followed by a block — `children {
depth 2 }`, `^people { manager == ^id }`, `(before, after) { depth 2 }`,
or with its consumer, `^chain first distinct { … }` — the same directive you
would write in `select`, re-evaluated per frontier row with `^` bound to that
row. Its receiver *may* be an outer reference, so a walk can compute successors
from a named root. Since language 0.20 **a brace after any destination opens
that destination's block** (there is no options block any more):

```js
const people = [{ id: 1, manager: null }, { id: 2, manager: 1 }, { id: 3, manager: 1 }, { id: 4, manager: 2 }];
oqx`${people} { select id values where id == 1 follow ^people { manager == ^id } order by $ordinal }`;
// [1, 2, 3, 4] — the reporting tree under person 1 (`^people` names the root from a top-level walk)
oqx`${people} { select id values where id == 1 follow ^people { manager == ^id depth 2 } order by $ordinal }`;
// [1, 2, 3] — `depth` is a clause of the destination block, after its `where`

const chain = [{ id: "a" }, { id: "b", prev: "a" }, { id: "c", prev: "b" }];
oqx`${chain} { select id values where id == "b" follow distinct ^chain { id == ^prev }, ^chain { prev == ^id } order by $ordinal }`;
// ["b", "a", "c"] — both directions of a chain; a block may order, bound and `distinct` its rows
```

A row's successors are, per destination in order, that destination's rows
(shaped by the block's projection, if any), then **unioned by identity within
the step**: a node reached by two destinations (or twice by one relation) in the
same step is a single successor, and the destination that reached it first
governs it. `exists`/`none`/`count` are not destinations (they are
where-position tests).

A destination block's body is an ordinary block — `where <succ>` (which
successors keep participating), a projection, `order by`, `limit`/`offset`,
`distinct` — plus two clauses after `where`: `frontier <pred>` (an occurrence
this destination reached for which it holds is a frontier — cut, not expanded)
and `depth <n>` (1–8: this destination expands a frontier row only while its
`$depth < n`; a destination block's clause alone). The block's `where` is **correlated**: it reads
the candidate successor's scope whose parent is the frontier row's — a bare name
is the candidate's own property, `^name` is the row being expanded, `^^name` the
walk's enclosing scope (language 0.14; before, `^` skipped the frontier row). So
`follow doc.in { before.contains(^$path) }` steps only into rows that
name the row they were reached from. `frontier` is not correlated: it reads the
occurrence with `^` the enclosing scope, as the body does; seeds are reached
through no destination and are never frontiers by a destination's rule. **The
body that carries the `follow` may write `frontier <pred>` too**, after its
`where` and before `follow`: it applies to the seeds — a matching seed stays in
the result with `$stop == "frontier"` and is not expanded (`tree { id frontier
!active follow children { depth 2 } }`); read in the seed's scope like the body's
`where`. Each destination's `frontier` is its own; without a `follow`, a
body-level `frontier` is a parse error.

**Identity is `$key`** (language 0.20). Cycle detection, the per-step union,
`follow distinct`, `distinct` over unprojected rows and `is` all compare one
thing — the identity a row is known by — and reading `$key` on any row returns
it. A row's identity is, in order:

1. **the host's**, when the data context names the row
   (`DataContext.identityOf`; a context names a row by answering anything
   other than the row itself);
2. otherwise **the record's own `$key`** — a non-list object with an own
   `$key` member whose value is present (not absent, not `null`) is known by
   that value;
3. otherwise the row's **structural value**.

`DefaultContext` names none, so over plain objects two objects with the same
`id` are two nodes. A block may project `$key: <expr>` to give the rows it
yields that identity — the body's `select` names the seeds, a destination block
its successors (where `$key:` is not a column; the rows keep their shape):

```js
const n1 = { id: 1 }, n2 = { id: 2, next: [n1] }; n1.next = [n2];   // a cyclic graph of fresh references
oqx`${[n1]} { select id, stop: $stop, $key: id follow next { $key: id } order by $ordinal }`;
// [{ id: 1, stop: "interior", $key: 1 }, { id: 2, stop: "interior", $key: 2 }, { id: 1, stop: "cycle", $key: 1 }]
oqx`${people} { select name, $key: email follow next { $key: email } }`;   // known by email at every step
```

Identities are compared as values across the whole walk, so destinations that
can reach the same rows should project the same `$key`, or a cycle through both
may run to the depth cap. Give a cyclic graph of fresh objects a `$key` (or a
context with `identityOf`) rather than rely on the structural default.

**A `$key` a block assigns stays with the record** (language 0.34). In a body
the `$key:` item is a column of the record it yields, and rule 2 reads that
column — so the record is known by its key wherever it is later a row: a key
lookup finds it, and `is`, `distinct` over unprojected rows, `follow`, a
flattened pair and a `group by` key compare it by that key.

```js
const co = { jobs: [{ id: "r1", pay: 1 }, { id: "r2", pay: 5 }, { id: "r1", pay: 9 }] };
const q = (src) => execute(src, { co });
q('co { js: jobs { $key: id, pay }, v: js["r2"] }').v;                  // { $key: "r2", pay: 5 }
q('co { js: jobs { $key: id, pay }, ks: js { $key values } }').ks;      // ["r1", "r2", "r1"]
q('co { js: jobs { $key: id, pay }, d: js distinct { } }').d;           // [{ $key: "r1", pay: 1 }, { $key: "r2", pay: 5 }] — the first per key
q('co { js: jobs { $key: id, pay }, same: js[0] is js[2] }').same;      // true — one key, different contents
q('co { js: jobs { $key: id, pay }, plain: js { pay }, v: plain["r2"] }').v;   // undefined — the projection dropped the key
```

The rule reads the record and nothing else, so:

- two records with the same `$key` and different contents are the same thing
  to `distinct`, `is` and `follow`;
- data whose objects carry a literal `$key` member is keyed the same way;
- an absent or `null` `$key` names nothing (the record is known structurally),
  a projection without the member yields structural records again, and a later
  block may project a different `$key`;
- the key is a value compared structurally like any identity — a number is not
  the string that spells it, a list or object key compares element-wise / by
  own keys — and is never looked through;
- a row the host names keeps the host's id whatever `$key` member it carries,
  and an entry is known by its key.

### 9b. Cardinality, list expressions and list literals (0.20, 0.35)

In row position an **array** is a collection and a non-array **object** is one
row: a block over it yields **one record** (or absent, when the row is filtered
out) rather than a one-element list, `values` the one value, `first`/`single`
that object — `doc { title }` is `{ title }`, `doc { status == "active" }` is the
object or absent (a conditional reach-through) — at the top level exactly as in
a nested block.
A scalar in row position is an eval error (`list(s)` says "one element"
explicitly); a `from` re-projection or a `follow` is plural. A host says which
of its objects are collections through `DataContext.isSingle` (a lazy handle);
by default a non-iterable object is one row.

```js
oqx`${settings} { theme }`;             // { theme: "dark" }      (one object → one record)
oqx`${[settings]} { theme }`;           // [{ theme: "dark" }]    (a collection → a list)
oqx`list(${settings}) { }`;             // [settings]             (the explicit one-element collection)
```

A **list expression** `(e1, e2, …)` or `(e,)` — a comma after the first
expression in parentheses — is a value and a receiver: each element treated as
a list (`list(x)`: a collection is itself, absent — `null` or missing — is
empty, anything else one element) and the lists concatenated, duplicates kept.
`(a,)` is the one-element form; a trailing comma is allowed. One parenthesized
expression with no comma is grouping.

A **list literal** `[e1, e2, …]` (0.35) is a plain list: one element per
expression, as written, nothing flattened, absent kept. `[]` is the empty list.
A `[` after a value is still the index/filter bracket.

`x in y` (0.35) is **collection membership**: some element of `list(y)` equals
`x`. A string, number or object haystack is one element, so `"ell" in "hello"`
is false (use `.contains()` or `~`) and `"k" in obj` is false (use
`"k" in keys(obj)`); `x in null` is false.

```js
oqx`${people} { select n: size((tags, aliases)) }`;                 // one count over both lists
oqx`${people} { select name where "x" in (tags, aliases) }`;        // membership in either list
oqx`${people} { select name where "x" in (tags,) }`;                // tags may be a scalar or a list
oqx`${docs} { select path where path in ["/a.md", "/b.md"] }`;      // a list literal
oqx`${people} { select n: (mom, dad, siblings) { name values } }`;  // one block over the concatenation
oqx`${g} { select id follow (before, after) { depth 2 } }`;         // one destination over the concatenation
```

### 9c. Template literals (0.21)

`` `text ${expr} text` `` is a string value: the text and each interpolated
value's **string form** (numbers without a fraction when integer-valued,
booleans as the words) concatenated. It stands wherever a value does — a
`select` item, a `where` operand, an `order by` key, a function argument, a
method receiver. The text decodes with the same escapes as a string (`` \` ``
keeps a backtick, `\$` a dollar that opens nothing); newlines are kept, so a
literal may span lines. An interpolation holds any expression with balanced
braces — a `{ … }` block or another template literal included.

```js
oqx`${docs} { select label: \`\${title} (\${era})\` }`;                             // "Alpha (3)"
oqx`${docs} { select x: \`\${jobs single { employer values where primary }}\` }`;  // the block's one value
oqx`${docs} { select title where \`\${title}!\` == "Alpha!" }`;
oqx`${docs} { select x: jobs { label: \`\${^title}: \${employer}\` values } }`;  // `^` reads the enclosing row
```

Two rules keep it honest: **absent propagates** — any absent interpolation makes
the whole literal absent (as `+` does), never `"undefined"` — and **a list, a
record or a range cannot be interpolated**: that is an eval error (`cannot
interpolate …`), not a silent `[object Object]`. Inside a JavaScript tagged
template write the backticks and `${` escaped as above (`` \` ``, `\${`), or
pass the whole query as a string: a `${…}` *binding* can stand beside a template
literal but never inside one (a fragment that ends inside the literal is an
unterminated-literal error).

### 10. Sugar (0.17)

Every form below is shorthand for an explicit directive — it **desugars in the
parser** to the nodes you already know (`print` writes the explicit form, the
optimizer and any pushdown planner see it), so nothing here has semantics of its
own except the postfix `!` and `?` (§8e) and the infix `is`. (`print` writes the explicit
form — `where` for a leading predicate, `first { offset 0 }` for `[0]` — except
that `collect` itself prints as the bare brace, 0.26.)

```js
// A receiver block without a consumer is `collect` — wherever a value stands
// (language 0.20): the whole query, a select item, a where leaf, a follow
// destination, a call argument; `x distinct { … }` is `x collect distinct { … }`.
// A block whose LEADING expression is syntactically a predicate drops `where`.
oqx`${people} { name, current: jobs { !end_date } }`
//   ≡ ${people} collect { select name, current: jobs collect { where !end_date } }
oqx`${people} { age > 40 }`                  // ≡ ${people} collect { where age > 40 }
oqx`${people} { n: size(jobs { !end_date }) }`   // a block as a call argument
oqx`${people} distinct { city }`             // ≡ ${people} collect distinct { city }
oqx`${people} count { jobs exists }`         // a consumer test is predicate-shaped too (a consumer word alone is the empty block, 0.26)
oqx`${people} first { name }`                // a bare name still projects — unchanged
oqx`${people} first { is active }`           // the bare-field filter: `is x` ≡ `!!x`, `not x` ≡ `!x`

// Brackets: `[p]` is `first { where p }`, `[n]` is `first { offset n }`;
// a trailing `!` requires the result (and makes the predicate form `single`).
oqx`${people} { name, boss: ^people[id == ^manager].name }`   // the first match, navigated
oqx`${people} { name, first_job: jobs[0], primary: jobs[pay > 2]! }`
//   jobs[0]          ≡ jobs first { offset 0 }        (out of range ⇒ absent)
//   jobs[pay > 2]!   ≡ jobs single { where pay > 2 }!  (zero or many matches ⇒ an eval error)

// A bracket holding one string literal is the key lookup (0.32, §8g): a member
// of one object, or the row of a collection known by that `$key`.
oqx`${people} { id: $it["employee-id"], theme: prefs["theme"] }`

// Postfix `!` — required: the value, or an eval error naming the expression
// (and the row's `$key` when scalar). Never a filter, never a coercion: 0! and ""! are values.
oqx`${docs} { select id!, title }`            // insist on an identity before a write
// Tightest precedence: `refs(c)[0]!.name` requires the lookup, `refs(c)[0].name!` the name.

// Postfix `?` (0.30) — present: an array's present elements (absent, never [],
// when none survive); unchanged otherwise. Scope-polymorphic: `weapon?` is a
// no-op at row scope, the present per-row list at group scope (§8c, §8e).
oqx`${people} { select city group by city having weapon? }`  // "some row in this group has one"

// `is` / `is not` compare IDENTITY (`$key`: the host's, else the record's own `$key`, else structural — §9):
oqx`${people} { name where manager is null }`             // absent (same as == null)
oqx`${people} count { ^people exists { $it is ^$it } }`   // rows compare; `==` leaves that unspecified
// `and` / `or` / `not` are the canonical connectives; `&&` / `||` / `!` are exact
// synonyms (`title or path` coalesces). `print` writes the words (language 0.18); `!` stays `!`.

// A select item may use the items to its left (inlined like a `where` alias):
oqx`${people} { boss: ^people[id == ^manager], bossName: boss.name }`
```

Reserved words, never a bare field name: `from where select is not and or` and
the literal words `true false null`. The clause form's top level is unchanged —
`age > 15 from ${people}` stays an error, because `where` would precede `from`;
the collection-scoped `${people} { age > 15 }` is the filter. A brace after
*any* `follow` destination opens that destination's block with the implicit
`collect` (`follow children { depth 2 }`, `follow ^people { where … }`; the
options block of 0.19 is gone since language 0.20).

### Cheat-sheet

```
${source} { … }  /  ${source} count { … }      a query: the collection heads the body; a consumer word may stand before the brace; nothing follows it
select … from … where … follow … flatten … group by … having … order by … limit N offset N   the fixed clause order inside a body (each at most once)
name, alias: expr, nested: rel { … }            projection (`select` may be dropped only here, in first position)
from rel                                        re-projection: each row replaced by the rows `rel` yields (flatMap) — a body never names its source
select name from ${source} where …              the clause form (pre-0.26): still read, same tree, no longer printed
where a == b and rel exists { where … } or not c  predicate tree + nested ops (`&&`/`||`/`!` are accepted synonyms)
rel { pay > 2 }  /  rel { employer }            a block without a consumer is collect; a leading predicate is where-first, a bare name projects
rel[p]  /  rel[p]!  /  rel[0]  /  rel[0]!       first match / exactly one (required) / positional / required positional
x["name"]  /  $it["my-key"]  /  rows["r2"]      key lookup: the member of one object (≡ x.name), or the first row of a collection whose $key is the string; absent otherwise (0.32); alone it is a whole query, x["k"] ≡ x["k"] { } (0.33)
x!                                               required: the value, or an error when absent (tightest; `a!.b` vs `a.b!`)
@x  /  @"/a.md".leads  /  @(a.b)  /  @rel { … }  dereference: the host resolves the value (a missing target is absent; a list lifts pointwise; no resolver → error) (0.31)
is x / not x  /  x is y / x is not y             truthiness (≡ !!x / !x) / identity ($key: the host's, else the record's own $key, else structural; absent ≡ null)
where alias  /  order by alias  /  a: expr, b: a    every row-reading clause and the later items may use this body's select aliases (resolved before evaluation; an alias shadows a field; `^alias` from a nested block)
where rel none { … }                             zero rows (≡ !rel exists { … }; "all" = none over the complement)
where x in lo..hi / lo...hi / ..hi / lo..        range membership (incl. / excl. / open-ended)
where x in range(field)                          coerce a string field to a range, then test coverage
name                                             the CURRENT row's field only (never climbs)
$it                                              the current item itself (a scalar row, or the whole object)
entries(obj) { … $key / $it }                   a record's properties as a collection (key + value; bare names read the value)
<expr> values                                    scalar projection: the value, not a { name: value } record
^name / ^^name                                   read an enclosing row's field (exactly N scopes out); ^$it = the enclosing row
^name: expr  /  ^^name: expr                     lift/export a value N scopes out (flatten-append)
^rel { … }  /  ^^root exists { … }               nested consumer over an enclosing row's relation / a named root
entries(rel) exists { … }                        a free-function call may be a receiver
order by expr desc, expr2                        ordering
limit n / offset n                               bound the row set (after where/order/distinct, before the consumer)
follow rel { where … frontier … depth n }       recursion ($depth/$stop/$leaf/$frontier/$key); the brace is the destination's block, `^name` in its where the frontier row
follow before, after  /  follow (before, after)  several destinations: the union of their rows (per step, by identity) / one list-expression destination
follow ^people { manager == ^id }               a destination block: successors computed per frontier row (`^` = that row; `collect` implicit, 0.20)
$key  /  $key: expr                              the identity a row is known by (the host's, else the record's own $key, else structural) / give the rows a block yields that identity — it stays with the record (0.34)
(a, b)  /  (a,)  /  [a, b]                      a list expression (each term as a list, concatenated) / its one-element form / a list literal (as written; 0.35)
rel distinct { … }                              collect distinct (0.20)
`${title} (${era})`                             a template literal: text + string forms; absent anywhere → absent; a list/record → error (0.21)
obj { title }                                   one object → one record (or absent); a collection → a list; a scalar → an error (0.20)
${source} <collect|exists|none|count|first|single> { … }   whole-query consumer
```

## The AST: reflecting on a query

`parse(source)` returns the query's abstract syntax tree, and since language
0.16 that tree is a **public contract** shared by both implementations
([`spec/oqx/AST.md`](https://github.com/omgbase/omgbase/tree/main/spec/oqx/AST.md)):
a tool reflects on a query — which relations it names, which clauses it has,
where in the text each piece sits — without re-parsing. The objects are plain
data (no parent pointers, no methods) and *are* the JSON shape.

- **Every node has `kind` and `span`.** `span` is `[start, end)` in Unicode
  **code points** over the raw source (for a template, `rawSource(strings)`,
  where a binding occupies its `${n}` marker); `toUtf16(span, source)` converts
  for an editor that counts UTF-16 units. A parenthesized operand spans its
  parentheses; a block (`subquery`) spans its braces.
- **Optionals are materialized** — `where: null`, `limit: null`, `countCmp: null`,
  `distinct: false`, `values: false` — so nothing has to be defaulted.
- **`where` keeps its surface form.** A `select` alias used in `where` stays an
  `ident` in the tree; `resolveAliases(query)` is the pure substitution the run
  entry points (`oqx`, `run`, `execute`, `runQuery`) apply exactly once before
  evaluation. An `Engine.run` evaluates the query it is given — if you drive an
  engine yourself, resolve first.

```js
import { parse, visit, transform, print, printTemplate, toJSON, stripSpans, build } from "@omgbase/oqx";

const q = parse('people { select name, n: jobs { employer } where jobs exists { !end } }');

// visit: every node, with its ancestors, the clause it sits in, and the scope depth
const relations = [];
visit(q, {
  enter(node, { clause, depth }) {
    if (node.kind === "op") relations.push({ relation: print(node.receiver), clause, depth });
  },
});
// → [{ relation: "jobs", clause: "select", depth: 1 }, { relation: "jobs", clause: "where", depth: 1 }]

// transform: rebuild with every expression mapped (children first; untouched nodes keep identity + spans)
const rewritten = transform(q, (e) => (e.kind === "ident" && e.name === "name" ? build.member(build.ident("person"), "name") : e));

// print: the canonical source — collection-scoped, single spaces, the projection leading
// without `select`, every item aliased, `collect` as the bare brace, minimal parentheses
print(rewritten);
// 'people { name: person.name, n: jobs { employer: employer } where jobs exists { where !end } }'

toJSON(q);        // { oqx: "0.28", kind: "query", span: [0, 71], … } — the shared JSON document
stripSpans(q);    // the same tree without spans, for shape comparisons
```

`visit(root, { enter?, leave? })` walks depth-first in canonical source order;
`enter` may return `false` to skip a subtree. Its context is `{ path, clause,
depth }` — the ancestors, the clause (`source` · `from` · `where` · `select` ·
`orderBy` · `limit` · `offset` · `follow` · `follow.destination` · `follow.where`
· `follow.frontier` · `follow.by`; `null` at the root) and the **scope depth**
the node is evaluated at (0 = the root scope: a top-level source or bound; 1 =
a top-level row; a block's body is one deeper than its receiver). Both walks
are driven by one child-key table, `CHILDREN`, so a future field is added in one
place.

`print(node)` is canonical, and the law `stripSpans(parse(print(parse(q))))`
≡ `stripSpans(parse(q))` holds for every spec fixture (both runners check it);
`print(parse(q)) === q` is *not* a law — spelling is normalized. A binding is a
value, never source text: `print` throws (`OqxError`, stage `"print"`) on one,
and `printTemplate(node)` returns `{ strings, count, indices }` — the fragments
around each binding and the binding each gap stands for (the canonical form
can move one past another: the clause form `select x: ${1} from ${0}` prints as
`${0} { x: ${1} }`, `indices = [1, 0]`), to re-run with `parseTemplate(strings,
count)` and the values permuted by `indices`.

`build.*` constructs nodes with the empty span `[0, 0]` and the materialized
defaults (`build.query(source, { select, where, … })`, `build.op(receiver,
"collect", build.subquery({ … }))`, `build.field`, `build.collect`,
`build.follow`, `build.ident`, `build.lit`, `build.binary`, `build.and`, …), so
a tree you assemble prints with `print` and has the shape of a parsed one.

`references(query)` (0.23, `spec/oqx/AST.md` §5b) lists every **name the query
reads from a row**, in source order, with the clause it stands in and the scope
it is read from — so a host that knows what rows an expression yields can say
which names exist there:

```ts
references(parse('docs { select title, age where blocks exists { text == ^titel } }'));
// [ { name: "title", clause: "select", scope: { depth: 1, steps: [{ expr: <docs>, depth: 1 }] }, span: [14, 19] },
//   { name: "age",   clause: "select", scope: { depth: 1, steps: [<docs>@1] }, … },
//   { name: "docs",  clause: "source", scope: { depth: 0, steps: [] }, … },          // a root name
//   { name: "blocks", clause: "where", scope: { depth: 1, steps: [<docs>@1] }, … },
//   { name: "text",  clause: "where", scope: { depth: 2, steps: [<docs>@1, <blocks>@2] }, … },
//   { name: "titel", clause: "where", scope: { depth: 1, steps: [<docs>@1] }, … } ]  // ^titel: the enclosing row
```

A dotted navigation headed by a name is one reference with its full path
(`meta.owner`, `doc.layer`); `$it.x` is `x`; a `follow` node is a step (the
walk's frontier rows). Not references: `$`-names, bindings, function and
method names (their receiver and arguments are), an item's alias where the
language substitutes it (the same body's `where`, later items), and the members
of a navigation headed by a value (`refs(before).title` references `before`
alone).

## Data context: string queries and named roots

When you don't need interpolation, `execute` runs a plain string query against a
**data context** of named roots:

```js
import { execute } from "@omgbase/oqx";

execute("people { select name where age >= 18 }", { people });
// the collection `people` resolves the root of that name
```

`parse(source)` returns a reusable AST and `run(query, { values, roots })` returns
the full discriminated result (`{ consumer, … }`).

Both take the options of the default context they build: `execute(source,
roots, { resolve })` and `run(query, { roots, resolve })` install the resolver
the dereference operator `@` asks (§8f) — a function from one address to what it
refers to, or `undefined`. Without it `@` is an eval error.

## Architecture: adapting to other storage & query systems

OQX is layered so it can be the front-end for query systems far beyond in-memory
objects. The parsed `Query` AST is the host-agnostic contract (above); execution
is pluggable.

```
Query AST  ─┬─ InMemoryEngine(DataContext)     tier 1/2 — drive any data model
            └─ PlannedEngine(QueryPlanner)      tier 3   — push work into a store
                   └─ finishes the residual on the in-memory engine
```

**Everything obeys one scalar-semantics contract** (the `semantics` export): typed/strict
equality (`5 == "5"` is false), absent operands make ordering comparisons false,
CEL-style `in`, absent-last sort order. Any backend that can't reproduce a rule
in its native language must leave that fragment as an in-memory *residual* rather
than approximate it. The conformance suite verifies this.

### Tier 2 — a custom `DataContext` (bind any data model)

The engine never touches host objects directly; it asks a `DataContext` to
resolve named roots, read properties/relations, coerce results to rows, and
optionally to name a row's identity (`identityOf` — `$key`; a row the context
does not name is known by its own `$key` member, else by its structural value), to say which of its objects are collections rather
than one row (`isSingle`; by default a non-iterable object is one row, so a
block over it is one record), and to supply a `rootObject()` — the root
scope's row, what `$it` is at the root and `^$it` from a top-level row; without
one the root row is absent. Implement it to query an ORM graph, a remote API,
or lazily loaded relations — the query *semantics* stay in OQX. Name resolution is simple
for a context: a bare `field`, a `.field` segment, and a `^field` outer
reference each become one `get(row, key)` against exactly the row of the scope
they name, so a computed relation only needs `get` to know about it:

```js
import { parse, run } from "@omgbase/oqx";

const graph = {
  root: (name) => name === "tree" ? [nodes.get(1)] : undefined,
  get:  (row, key) => key === "children" ? row.childIds.map(id => nodes.get(id)) : row[key],
  toRows: (v) => v == null ? [] : Array.isArray(v) ? v : [v],
  identityOf: (row) => row.id,                              // `$key`: for follow dedup, distinct, `is` (optional; answer the row itself for a value that is not yours)
};
run(parse("tree { select id, depth: $depth follow children }"), { context: graph });
```

#### Custom functions and methods

`DataContext` has two optional hooks, `callFunction(name, args)` for free
functions (`f(x)`) and `callMethod(name, recv, args)` for methods (`x.m()`).
Each returns a `CallResult`: `{ handled: true, value }` to answer, or
`{ handled: false }` to decline. **The engine does not consult the builtin
table itself** — `DefaultContext` is what does that. So a context that omits
these hooks, or handles only its own names without deferring, loses
`entries()`, `size()`, `has()`, `range()`, `.contains()`, and the rest: the
engine throws `OqxError("unknown function 'size(…)'", "eval")`. (The `graph`
context above has exactly this limitation.) Delegate whatever you don't
recognize:

```js
import { DefaultContext, parse, run } from "@omgbase/oqx";

const builtins = new DefaultContext();          // or: semantics.BUILTIN_FUNCTIONS[name]
const ctx = {
  ...graph,
  callFunction(name, args) {
    if (name === "age") return { handled: true, value: yearsSince(args[0]) };
    return builtins.callFunction(name, args);   // entries/size/has/range keep working
  },
  callMethod(name, recv, args) {
    if (name === "slug") return { handled: true, value: slugify(recv) };
    return builtins.callMethod(name, recv, args);
  },
};
run(parse("tree { select id where age(born) > 18 and title.slug() == 'x' }"), { context: ctx });
```

#### Resolving addresses: `resolve`

`resolve(value)` is the optional member behind the dereference operator `@`
(§8f). It is given **one present, non-list value** — an address a query wrote
(`@"/sales/x.md"`) or a reference held in data (`@customer`) — and returns what
it refers to, or `undefined` for nothing. The engine owns the rest: it
evaluates the operand, never asks about an absent value, and lifts a list by
calling `resolve` once per present member, in order.

```js
const ctx = {
  ...graph,
  resolve(value) {
    if (typeof value === "number") return nodes.get(value);   // an id → its row (undefined when there is none)
    if (typeof value === "object" && !Array.isArray(value)) return value; // already a row: pass it through
    return undefined;
  },
};
run(parse("tree { select id, parent: @parentId.id }"), { context: ctx });
```

The contract: a value that is already an object the context would resolve to
comes back **unchanged**, so `@` over a resolved row is that row; the result may
be any value, a collection included; a **missing** target is `undefined`, and a
throw is reserved for a target the host considers ambiguous or malformed (it
becomes the query's error). A context **without** `resolve` offers no resolver,
and every `@` under it is an eval error. `DefaultContext` takes the function as
an option — `new DefaultContext(roots, { resolve })` — and applies the
pass-through itself, so the function sees only addresses. The shipped planners
decline a query that holds a dereference (`hasDeref(query)`), so it is always
answered in memory under the context that has the resolver.

The **key lookup** `x["name"]` (§8g) needs no new member: over one object it
reads through `get`, and over a collection it compares each row's `$key` —
`identityOf(row)` when the context names the row, else the record's own `$key`
member — with the string. `isSingle` is
what tells it a lazy handle is a collection. To answer the collection case
without a scan, return a `RowIndex` with `lookupRows` from
`indexFor(collection, ["$key"])`: that one path names the rows' **identity**,
never a property spelled `$key`, so a context that indexes property paths
generically must return `undefined` for it. The shipped planners decline a
query that holds a key lookup (`hasLookup(query)`).

The simplest route is to `extends DefaultContext` and `super.callFunction(...)`
in the fallthrough. Custom calls are never pushed down by the shipped planners;
they always run in the residual.

### Tier 3 — a `QueryPlanner` (pushdown + planning)

A planner translates as much of a query as it can into its store's native query
and returns the produced rows plus a **residual** `Query` for the rest. The
in-memory engine finishes the residual, so a planner can be as partial as it
likes and stay correct. Two adapters ship:

- `IndexedCollection` — hash-indexes a collection and answers equality predicates
  from the index instead of scanning, leaving other predicates as residual.
- `@omgbase/oqx/sqlite` — real pushdown to a `node:sqlite` database: the flat query core
  (scan + translatable conjunctive predicates, `LIMIT` for unordered
  `first`/`single`) becomes SQL; `matches()`, nested consumer ops, `follow`, etc.
  fall back to the in-memory residual.

```js
import { parse, PlannedEngine } from "@omgbase/oqx";
import { SqliteTable } from "@omgbase/oqx/sqlite";

const planner = new SqliteTable(db, "emp", { columns: ["id", "name", "dept", "level"] });
new PlannedEngine(planner).run(parse('emp { select name where dept == "eng" and level >= 5 }'), []);
// → `dept`/`level` pushed to SQL; anything untranslatable finishes in-memory
```

This is the seam an omgbase adapter uses: its existing OQX→SQL compiler (docs/
blocks/nodes, the relations table, `$` intrinsics, `WITH RECURSIVE` for `follow`)
becomes a `QueryPlanner`, while oqx contributes the parser, IR, semantics
contract, and residual executor.

## Performance: relational patterns

A nested block runs once per enclosing row, so the natural way to join two
collections —

```js
oqx`${orders} { select id, total, customer: ${customers} first { id == ^customer_id } }`;
oqx`${customers} { select name, orders: ${orders} { id, total where customer_id == ^id } }`;
oqx`${orders} { select id where ${customers} exists { id == ^customer_id } }`;
```

— would be quadratic if the block scanned its receiver each time. It does not:
the in-memory engine runs every nested block through an **optimizer**
(`src/optimize/`), a small logical plan per block plus rules that rewrite it,
each with a proof that the rewrite is unobservable — same rows in the same
order, same lifts, same error (same message) at the same point. The planned
engine and the naive engine (`new InMemoryEngine(ctx, { rules: [] })`) are run
over every `spec/oqx` fixture by `test/conformance.test.ts` and must agree on
results and on errors.

**What is optimized**

- **Correlated equality → hash probe.** A top-level `and` conjunct of the block's
  `where` of the form `local == outer` (either side) — `local` a bare identifier
  or member chain on the block's row (`customer_id`, `meta.id`, `$it`),
  `outer` anything that reads nothing from that row (`^customer_id`, `^^x.id`,
  a `${…}` binding, a literal, arithmetic over them) — is answered from a hash
  index on the receiver built **once per run** per collection and path. The
  remaining conjuncts run over the bucket only, in receiver order; several
  equalities intersect their buckets smallest first. The index keys are exactly
  `==` (SEMANTICS §5): absent ≡ `null`, `-0` ≡ `0`, `NaN` matches nothing,
  objects and arrays by reference. 5 000 orders × 5 000 customers zip in a few
  milliseconds; the scan takes seconds.
- **An `or` of correlated equalities → a union of probes.** A top-level
  conjunct that is a disjunction whose every arm is such an equality — `where
  path == ^path or project == ^path` — is answered by one index lookup per arm
  and the union of their buckets, in receiver order, a row two arms select
  kept once. The whole `where` still runs over the united rows, so the other
  conjuncts behave exactly as in the scan. It applies when the conjunction has
  no equality of its own to probe; an arm that is anything else (`!=`, a call,
  a nested `and`) leaves the block to the scan.
- **Sort keys are evaluated once per row.** `order by` reads each row's key the
  first time a comparison needs it and keeps it for the rest of the sort, so a
  key that is itself a nested block (`order by latest`, with `latest` a `first {
  … }` item) runs once per row, not once per comparison.
- **Invariant blocks run once.** A block that reads nothing from any enclosing
  row (`^customers { name values }` from a top-level row) and lifts
  nothing is evaluated the first time it is reached and its value reused for
  every other row (the same array/record by reference).
- **Semi/anti-join short-circuit.** `exists` and `none` stop at the first bucket
  row that passes the residual, as they stop at the first matching row of a scan.
- **Cardinality only.** `exists` / `none` / `count` with nothing left to check
  per row (no `where`, or every conjunct correlated; no `distinct`, no `order
  by`) are answered from the bucket's size after the bound without entering a
  row.

**The sound rule.** `and` is strictly left to right and short-circuiting (§13),
so a probe may skip a row only if everything the scan would have evaluated for
it could neither raise nor bind: an equality is hoisted only when **every
conjunct to its left is raise-free** — no function or method call, no `single`,
no lift, no `limit`/`offset`, no out-of-range `${…}`, only `exists`/`none`/
`count` blocks that are themselves raise-free — and its outer side is raise-free
too. A conjunct that could raise *right* of the equality is simply evaluated
over the bucket, where the scan would have evaluated it on the same rows. A
block whose `where` lifts anywhere is never probed (a lift could change what
the outer side reads between rows). Otherwise the block scans as before, so
`where nope(x) and id == ^id` still raises `unknown function`.

Property reads are treated as total (§23: evaluation is otherwise total). A
`DataContext.get` that throws is caught where the engine relies on reads it
would not otherwise perform — building an index, evaluating the probe value —
and the block falls back to the scan, which raises or not in its own order.

**Which receivers are indexed.** A receiver that reads only the root scope and
bindings (`^customers`, `${customers}`, `^^config.items`) is evaluated once per
run — its rows are read once and reused across the enclosing rows, with or
without a correlation — and indexed once per path even if the context hands out
a fresh array per read. Any other receiver is indexed the second time the
**same object** is probed, so a per-row relation (`lines { … where cid ==
^id }` with a different `lines` array per row) is scanned, not indexed. A
scalar receiver is one row.

**Pre-built indexes.** `DataContext.indexFor(collection, path)` is an optional
seam: return a `RowIndex` (`lookup(value) → ascending positions into
toRows(collection)`) for a collection you have already indexed, or `undefined`
to let the engine build one. A `RowIndex` may also implement
`lookupRows(value) → the matching rows, in receiver order`: for a stable
receiver the engine then probes it **before** reading the collection, so a
context backed by a store (a lazy handle for a table, an index on a column)
answers the probe with one indexed lookup and the table is never materialized.
One correlation is probed this way — the first whose outer side is a `^`
reference rather than a literal — and the other conjuncts, remaining
equalities included, are evaluated per selected row in their original order.

**Lazy handles.** A context that hands out a stand-in for a collection it has
not read yet may also implement `materialize(value)`: the engine calls it on
every value it is about to observe *as a value* (an operand of `==`/`in`/
arithmetic, a function or method argument, a projected item, an `order by` or
`distinct` key, a `where` scalar, a lift) and never on a value in *row
position* (the source, a block receiver, a body-level `from`, a `follow`
destination), which reaches `toRows` / `indexFor` as handed out. So the probe
above never reads the table, and the language never sees the stand-in. A
handle that already behaves as the collection (a `Proxy` over an array, as
omgbase's does) needs no `materialize`; the Rust crate's `DataContext::
materialize` is the same seam for a `Value` that cannot be lazy on its own.
`IndexedCollection` does the positional form for its fields:

```js
import { parse, run, IndexedCollection } from "@omgbase/oqx";
const orders = new IndexedCollection("orders", orderRows, ["customer_id"]);
run(parse("customers { select name, o: ^orders { id values where customer_id == ^id } }"),
    { context: orders.context({ customers }) });   // probes the pre-built index
```

**Still a scan.** A block with a `from` re-projection or a `follow`; a `where`
whose equality sits right of a conjunct that could raise; inequalities,
`in`, `contains()` and other non-equality correlations; `order by … limit N`
(sorted in full, then bounded); `distinct` (hashes projections, not an index);
top-level queries (a `QueryPlanner` is the seam for those). `trace` in
`InMemoryEngine`'s options receives one event per index built, probe, direct
lookup, memo hit, cardinality answer or fallback, if you want to see what a
query did.

## Exports

Everything below is exported from `@omgbase/oqx` (`src/index.ts`); the SQLite
adapter lives on the `@omgbase/oqx/sqlite` subpath.

**Running queries**

- `oqx` (default export **and** named) — the tagged template. Returns the
  consumer-shaped value: an array for `collect`, a boolean for `exists` / `none`,
  a number for `count`, a record or `null` for `first` / `single`.
- `parse(source)` — a query string → reusable `Query` AST (an `OqxError` with
  `stage: "lex" | "parse"` on bad input); `parseTemplate(strings, count)` the
  tagged-template form, with `binding` nodes for the `${…}` slots.
- `execute(source, roots?, options?)` — parse and run a string against named roots
  (`{ people }`), returning the consumer-shaped value. `options` are the
  `DefaultContext`'s (`{ resolve?, regexDialect? }`): `resolve` is the resolver
  the dereference operator `@` asks (§8f).
- `run(query, opts?)` — run a parsed `Query`, returning the full `OqxResult`.
  `opts.values` are the positional `${…}` bindings; then exactly one of
  `opts.engine` (any `Engine`, e.g. a `PlannedEngine`), `opts.context` (a
  `DataContext`, run on the in-memory engine), or `opts.roots` (plain-object
  named roots → `DefaultContext`, built with `opts.resolve` / `opts.regexDialect`
  when given). Default: an empty `DefaultContext`.
- `runQuery(query, values, roots, options?)` — the lower-level call `oqx` /
  `execute` use: in-memory over a `DefaultContext(roots, options)` (`roots` may
  be `undefined`).
- `OqxResult` — the discriminated result `run` returns:

  ```ts
  type OqxResult =
    | { consumer: "collect"; rows: unknown[] }
    | { consumer: "exists";  exists: boolean }
    | { consumer: "none";    none: boolean }
    | { consumer: "count";   count: number }
    | { consumer: "first";   row: unknown | null }
    | { consumer: "single";  row: unknown | null };
  ```

**Errors**

- `OqxError` — the one error class for every failure. `error.stage` is
  `"lex" | "parse" | "eval"` so you can branch without matching messages;
  `error.message` carries the detail (position for lex/parse errors, the
  offending name or count for eval errors). Eval errors include: unknown
  function/method, a non-integer or negative `limit` / `offset`, and
  `single { … }` matching **more than one** row (zero rows is `null`, not an
  error — use `first` when zero-or-one is expected and you don't care to assert).

**Engines and contexts**

- `Engine` — `{ run(query, bindings): OqxResult }`; what `run({ engine })` accepts.
- `InMemoryEngine` — `new InMemoryEngine(context?, options?)`; the reference
  engine over a `DataContext` (tier 1/2). `InMemoryEngineOptions`: `rules`
  (the optimizer rules for nested blocks, default `DEFAULT_RULES`; `[]` is the
  naive scan) and `trace` (a `(event: TraceEvent) => void` sink for index /
  probe / memo / cardinality / fallback events). See [Performance](#performance-relational-patterns).
- `DataContext` — the tier-2 interface: `root`, `get`, `toRows`, `identityOf`, `isSingle`,
  plus optional `callFunction` / `callMethod` (above), an optional
  `indexFor(collection, path)` returning a `RowIndex` for a pre-built equality
  index (`lookup` → positions; optionally `lookupRows` → rows, probed without
  materializing the collection), an optional `materialize(value)` resolving a
  lazy handle the engine is about to observe as a value (see
  [Performance](#performance-relational-patterns)), and an optional
  `regexDialect` (`"oqx"` default | `"native"`). The engine dispatches
  `matches` through `callMethod`, so a custom context that wants the native
  dialect answers `matches` itself with `semantics.regexMatches(recv, args,
  "native")`; `BUILTIN_METHODS.matches` is always the baseline. An optional
  `resolve(value)` is the resolver behind `@` (§8f, [Tier 2](#resolving-addresses-resolve)):
  one present, non-list value in, what it refers to (or `undefined`) out; a
  context without it makes every `@` an eval error.
- `CallResult` — `{ handled: boolean; value?: unknown }`, returned by those hooks.
- `DefaultContext` — `new DefaultContext(roots?, options?)`; plain-object
  access, no identity of its own (`$key` is the record's own `$key` member when it carries one, else the row itself), and the builtin function/method tables. `options`:
  `{ regexDialect?: RegexDialect; resolve?: (value) => unknown }` (see the regex
  baseline, §4; `resolve` is the resolver behind `@`, with the pass-through of a
  non-list object applied for you — omitted, the context offers no resolver).
- `compileRegex(pattern, flags?, dialect?)` — the `matches()` compiler: a
  `RegExp`, or an `OqxError` for a bad pattern/flag. `RegexDialect` /
  `RegexFlags` are the types.
- `semantics` — the scalar-contract module (`equals`, `relate`, `arith`,
  `membership`, `truthy`, `compareForSort`, `sizeOf`, `toList`,
  `coerceCollection`, ranges: `makeRange` / `isRange` / `rangeCovers` /
  `parseRangeString`, entries: `makeEntry` / `isEntry` / `entriesOf`, regex:
  `compileRegex` / `regexMatches` / `parseRegexFlags`, and the
  `BUILTIN_FUNCTIONS` / `BUILTIN_METHODS` tables). A backend reproducing a rule
  natively must match these.

**Planning (tier 3)**

- `QueryPlanner` — `{ plan(query, params): Plan | null }`. Return `null` to
  decline a query entirely (full in-memory fallback).
- `Plan` — `{ rows(): Iterable; residual: Query; context?: DataContext }`: the
  rows the store produced, the query to finish over them, and optionally a
  context for navigating those rows' relations.
- `PlannedEngine` — `new PlannedEngine(planner, fallbackContext?)`; an `Engine`
  that runs the planner and finishes `plan.residual` on the in-memory engine
  over `plan.rows()` (exposed as the `ROWS_ROOT` root).
- Planner helpers, used together inside `plan()`: `partitionPushable(where,
  canPush)` splits the top-level `where` conjunction into `pushed` expressions
  (those your `canPush` accepts) and a `residual` where-tree; `asEquality(expr)`
  recognizes `field == const` (either order) as `{ field, value }`;
  `isConst(expr)` / `constValue(expr, params)` tell a literal-or-binding from a
  row-dependent expression and evaluate it against the query bindings;
  `hasDeref(query)` says whether a dereference `@` occurs anywhere in the query
  — a planner declines such a query (returns `null`), since only the fallback
  context knows what an address means; `hasLookup(query)` says the same of a
  key lookup `x["name"]`, whose collection case compares the context's row
  identities; and
  `residualQuery(query, residualWhere)` rebuilds the query to scan `ROWS_ROOT`
  with the pushed predicates dropped and projection / order / consumer / bounds
  intact. A planner typically: checks `query.source` names its table (and
  declines `from` / `follow`), partitions the `where`, translates `pushed` into
  its native query using `constValue` for parameters, then returns
  `{ rows, residual: residualQuery(query, residual) }`.
- `IndexedCollection` — `new IndexedCollection(rootName, rows, indexFields)`; a
  `QueryPlanner` that hash-indexes `rows` on `indexFields` (under `==`: absent ≡
  null, `NaN` matches nothing) and answers `field == value` predicates on them
  from the index, leaving the rest residual. `indexFor(collection, path)` serves
  the same indexes to the engine's correlated probes and `context(extraRoots?)`
  is a `DataContext` that resolves the root and wires `indexFor` up; the plans
  it returns carry that context, so a residual's nested blocks see the root.

  ```js
  import { parse, run, IndexedCollection, PlannedEngine } from "@omgbase/oqx";
  const planner = new IndexedCollection("people", people, ["city", "title"]);
  const engine = new PlannedEngine(planner, planner.context());
  run(parse('people { select name where city == "NYC" and age > 30 }'), { engine });
  // city probe from the index; `age > 30` finished in-memory over the candidates
  ```

**Optimizer (nested blocks)**

- `DEFAULT_RULES`, `correlatedEqualityProbe`, `stableReceiver`, `invariantBlock`,
  `cardinalityOnly` — the shipped `Rule`s (`(plan: BlockPlan, ctx: RuleContext)
  => BlockPlan | null`); `logicalBlock(op, depth)` is the unoptimized plan of a
  block and `optimizeBlock(op, depth, ctx, rules)` runs rules to a fixpoint.
  `BlockPlan` / `Correlation` / `RuleContext` are the types; `HashIndex` is the
  engine's `RowIndex` implementation (`add(value, position)`, `lookup(value)`),
  reusable by a context implementing `indexFor`.

- `SqliteTable` (from `@omgbase/oqx/sqlite`) —
  `new SqliteTable(db, tableName, options)` over a `node:sqlite` `DatabaseSync`.
  `SqliteTableOptions`:
  - `columns: string[]` — the columns that map to bare OQX fields; only these
    are pushable (any other identifier stays residual).
  - `jsonColumns?: string[]` — columns whose stored text is `JSON.parse`d back
    into the row (for nested relations kept as JSON).
  - `map?: (raw) => row` — a custom raw-SQL-row → query-row mapper (overrides
    `jsonColumns`).

**The AST** (see [above](#the-ast-reflecting-on-a-query); `spec/oqx/AST.md` is normative)

- `visit(root, { enter?, leave? })` / `transform(root, f)` — the generic walks
  (`Visitor`, `VisitContext`, `Clause` are the types); `CHILDREN` — the
  child-key table per node kind that drives them.
- `print(node)` / `printTemplate(node)` — the canonical printer (`Template` is
  `{ strings, count, indices }`); it writes the collection-scoped form
  `S [consumer] [distinct] { … }` (0.26) and never the clause form.
- `resolveAliases(query)` — the `select`-alias substitution the entry points
  apply before evaluation (SEMANTICS §14).
- `references(query)` — every name the query reads from a row, with its
  clause and scope (`Reference`, `ReferenceScope`, `ReferenceStep`; AST.md §5b).
- `toJSON(query)` — the tree stamped with `oqx: LANGUAGE_VERSION`; `stripSpans(node)`
  — the tree without spans (`Stripped<T>`); `toUtf16(span, source)` and
  `codePointLength(s)` — code-point ↔ UTF-16 offsets; `rawSource(strings)` —
  the display source of a template.
- `build` — the node builders (`build.query`, `build.op`, `build.subquery`,
  `build.field`, `build.ident`, `build.deref`, `build.lookup`, …).
- `LANGUAGE_VERSION` — the `spec/oqx/VERSION` this implementation conforms to (`"0.34"`).

**Types**

- Every AST node type from `src/ast.ts` is re-exported (`Query`, `Subquery`,
  `Where`, `Expr`, `OpNode`, `SelectItem`, `OrderSpec`, `Follow`,
  `AstNode`, `AstKind`, `Span`, …) for tools that reflect on queries and
  planners that walk the tree; `isExpr(node)` tells an expression from the
  structural nodes.

## Requirements

No runtime dependencies. The package is **ESM-only** (there is no `require`
condition in `exports`; Node 22.12+ can `require()` an ES module natively).

- **Main entry** (`@omgbase/oqx`): compiled ES2022 ESM. `engines.node` says
  `>=22.13.0`, but nothing in the main entry needs it — Node 18+ works in
  practice.
- **`@omgbase/oqx/sqlite`**: imports `node:sqlite`, which is available without
  a flag from Node 22.13 (behind `--experimental-sqlite` in 22.5–22.12). This is
  the reason for the `engines` floor.
- **Developing the package** (in the omgbase monorepo, `packages/oqx`): `pnpm
  test` runs the `.ts` suite directly through Node's type stripping, unflagged
  from Node 22.18 (and all of 24). `pnpm typecheck` typechecks; `pnpm build`
  emits `dist/`; `pnpm lint` runs the workspace eslint baseline.

## Relationship to omgbase

This is tier 1 (the in-memory object/collection interpreter) of the OQX
implementation tiers. The language kernel here is host-agnostic; richer hosts
(e.g. omgbase's docs/blocks/nodes with index pushdown) layer data-model
vocabulary and execution capabilities on top of the same surface syntax.

## License

[MIT](./LICENSE). Release history is in the [CHANGELOG](./CHANGELOG.md).
