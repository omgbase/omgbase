# OQX semantics

The evaluation rules of OQX, as built in the reference implementation
(`packages/oqx/src/semantics.ts`, `engine.ts`, `context.ts`). Each section
states its rule and names the fixture file under `cases/` that pins it. Where
this prose and a fixture disagree, the fixture wins.

Portability rules — the places a second implementation would diverge from
JavaScript by accident — are marked **(portability)**. Every rule here is pinned
by a fixture; the reference has no known deviations. The governing principle is
**least surprise**: where the host language would supply a hidden coercion or a
leaked host detail, OQX instead follows the rule a careful user would predict.

## 1. Values

OQX evaluates over plain data: **absent**, booleans, numbers, strings, arrays,
objects, plus two engine-internal value kinds (ranges, entries).

- **Numbers are IEEE-754 doubles** (portability). There is no integer type;
  `1 == 1.0`, `0 == -0`. Integer-valued doubles render without a fraction
  (`"n" + 2.0` is `"n2"`). Number literals: `1`, `2.5`, `1e3`, `25e-1`.
  [`arithmetic`, `scalar-equality`]
- **Strings are sequences of Unicode code points** (portability): they order by
  code point and `.size()` counts code points. Literals may use either quote and
  the escapes in GRAMMAR §1; a **template literal** `` `…${e}…` `` is a string
  built by interpolation (§7b, since 0.21). [`strings`, `scalar-ordering`,
  `template-literals`]
- **Objects keep insertion order** (portability), observed by `entries()` and
  by projection. Property lookup is by exact key on the object's **own**
  properties only (§2). [`entries`, `properties`]
- **Absent** is one value with two host spellings (`null` and JavaScript
  `undefined`). Every rule below treats them identically; results canonicalize
  them per the README (a property is dropped; an element or a top-level result
  is `null`). [`projection`, `values`]
- **Ranges** (`lo..hi`) and **entries** (from `entries(x)`) are values that
  exist during evaluation. A range **never appears in a result**: projecting one
  (as an item, under `values`, or inside a list) is an **eval error** (`a range
  … cannot appear in a result`). An entry appears as a `{ key, value }` record
  when used as a plain value. [`ranges`, `entries`]

## 2. Scopes and names

Evaluation proceeds in a chain of **scopes**. The **root scope**'s row is the
**host's root object** (since 0.18; before, the root had no row) and its bare
names are the named roots. Every row under evaluation gets a child scope whose
parent is the scope that produced it (the root for top-level rows; the enclosing
row's scope for a nested block's rows).

A **bare identifier** resolves against exactly **one** scope — the current one —
and never climbs:

1. `$it` — the scope's row itself (at the root, the host's root object).
   Unconditional: a row property literally named `$it` is unreachable by bare
   name, and so is a named root called `$it`.
2. `$key` — the row's **identity** (§16; since 0.20 on every row): an entry's
   key (§21), a walk occurrence's identity (§20), a projected `$key:` (§16),
   else the host's identity of the row, else the record's own `$key` member
   when it carries a present one (since 0.34), else its structural value.
   Unconditional like `$it`: the bare name is always the identity, never a
   property read — a row's `$key` member is what it reads only by rule 2 of
   §16 (so not on a row the host names, and not when the member is `null`);
   `$it["$key"]` reads the member as such (§27).
3. `$rows` — the group's rows at a **group scope**, and `[$it]` everywhere
   else (§24, since 0.24; the intrinsic since 0.29 — bare `rows` through 0.28).
   **Total, and unconditional like `$it`/`$key`**: unlike step 4 below, it never
   falls through to a property read when the scope carries no group — a row
   property literally named `$rows` is unreachable by bare name.
4. `$depth`, `$stop`, `$leaf`, `$frontier`, `$ordinal` — the recursion
   intrinsics, on a `follow` occurrence (§20).
5. a value **lifted** into this scope by a `^name:` item (§19), or **bound**
   into it by a `flatten … as name` (§25, since 0.25) — so a bound name
   shadows a same-named row property.
6. at the root scope: the named root; elsewhere: the row's own property.

Step 4 applies only where the scope **carries** that metadata: a walk
occurrence. Anywhere else the name is an ordinary property read (step 6), so a
host whose rows carry a `$depth` or `$ordinal` of their own (omgbase's blocks
do) exposes it outside a `follow`, and a plain-JSON row `{ "$depth": 3 }`
projects `3`. Since 0.13; before, the six names read absent everywhere they
were not metadata, shadowing the row. (`$key` left this rule in 0.20, and
`$rows` never had it, since 0.29: both are identities/collections, never a
property.) **`$value` is not an intrinsic** (since 0.15, when the current item
was renamed from `$value` to `$it` with no synonym): it is an ordinary property
read under step 6 everywhere — at the top level, in a nested block, and in an
entry scope (where it is a property of the entry's *value*) — so
`{ "$value": 3 }` projects `3` and a row without it reads absent.
[`intrinsics`]

**The root object** (since 0.18). The root scope is a row like any other: its
row is a value the host defines — `DataContext.rootObject()` in the reference,
`DataContext::root_object()` in the Rust crate — and the reference
`DefaultContext` returns the **roots record** it was constructed with (`{
people, orders }`). So from a top-level row `^$it` is that record,
`entries(^$it)` enumerates the named roots in insertion order, `^$it.people`
is `^people` (a property read through `get`, usable as a receiver too), and
`$it` at the root itself (`from $it`) is the record coerced to one row. Step 5
at the root is unchanged — a bare name there is `root(name)`, **never** a
property of the root object — so a host whose roots are lazy handles is
unaffected by what its root object holds, and a host may answer a root-level
name of its own from `root(name)` (omgbase exposes the repository id as `$id`)
to make it readable as `^$id` from depth one and `^^$id` from depth two. A host
without a root object leaves the root row absent, the pre-0.18 reading. The
root object is host-defined and not portable; the fixtures assume only the
reference's roots record. [`outer-refs`, `absolute-refs`]

A name the scope lacks is **absent**. Present-but-falsy values are ordinary
values. `^name` reads from exactly one scope out per caret; past the root it is
absent. `.name` navigates the value to its left; navigating from absent yields
absent, never an error (`a.b.c` on `{}` is absent). `x["name"]` over one
object is the same read by a name written as a string (§27, since 0.32). `^$it` is the enclosing
row; `^people` from a top-level row is the named root `people`.
[`outer-refs`, `projection`]

**Absolute scope references** (since 0.18). Scopes have a syntactic **depth**:
the root is 0, a top-level row 1, a block's rows one deeper than the block's
receiver, a `follow` destination block's rows one below the frontier row, a
follow `where` one deeper than the frontier row. `N^name` names the scope at
depth N instead of counting carets: it is the outer reference with `levels =
currentDepth − N`, desugared by the parser (GRAMMAR §4), so `0^docs` from any
depth is the named root `docs`, `0^$it` the root object, `1^$path` the
top-level row's `$path`, and `1^tasks: text` the lift into the top-level row.
`N ≥ currentDepth` is a parse error. [`absolute-refs`]

**Properties are own properties** (portability). Every property read — a bare
identifier, `.field`, `^field`, `has(x)`, `keys(obj)`, `entries(obj)`, a lift
name, a named root, a builtin name — consults only the object's **own
enumerable keys**. A host prototype chain is invisible: `has(toString)` is
false on `{}`, `keys(x)` of an empty object is `[]` (no `constructor`), `x.constructor()` is an unknown
method, `from toString` is an unknown root. A plain object may of course own a
key spelled `toString`, and then it is an ordinary property. An **array's** only
properties are its integer indices (`"0"`, `"1"`, …); `xs.length` is absent —
`size(xs)` measures it. **Primitives** (strings, numbers, booleans) have no
properties at all: `s.length` is absent, `from strs where length == 3` matches
nothing. [`properties`, `builtins`, `membership`]

## 3. Collections and coercion

Wherever rows are needed — a source, a directive receiver, a `follow`
destination, a `from` re-projection — a value is coerced to rows (a
dereference in one of those positions is the value the host resolved, §26), and the value
decides the **cardinality** of what the rows become (since 0.20):

- **absent** → no rows: a collection with none (`[]` from a `collect`). An
  unknown root is absent and therefore empty.
- an **array** → its elements: a collection. A `collect` over it is a list.
- an **object** → **one row**, that object, and the receiver is **single**: a
  `collect` over it is **one record** (the projection, or the object itself
  with no projection) — or **absent** when the row fails the `where` or the
  bound excludes it — never a one-element list; `values` is the one value;
  `first`/`single` are that object as always; `exists`/`none`/`count` are
  unchanged. So `doc { title }` is a record, `doc { status == "active" }` is the
  object or absent (a conditional reach-through), `docs { title }` a list. A
  plain object never iterates; `entries(obj)` is the explicit bridge (§21),
  `list(obj)` the explicit one-element collection.
- a **scalar** (a string, a number, a boolean) or a range → an **eval error**
  (`` `s` is a string ("abc"), not a collection or an object — rows come from
  a collection (a list) or one object (a record) ``). Before 0.20 a scalar was a
  one-row collection; `list(s)` says that explicitly.

A `from` re-projection fans a single receiver out — `doc { from tags }` is a
list — and so do a `follow` and a `flatten` (§25, whose own coercion softens
the scalar rule: a scalar in `flatten` position is one row, not an error — it
sources no rows). The two spellings of a query are one tree (AST.md §2,
GRAMMAR §2), so `title from doc` is the record `doc { title }` is; `$it { }` at
the root (or `from $it`) is the root object as one record.

**Host relations are statically single or plural; data decides at run time.**
A host may say which of the objects it hands out are collections rather than
rows (the reference's `DataContext.isSingle`, the Rust `is_single` — a lazy
table handle is an object but a collection); without that, every non-array
object is one row and every array a collection (the reference also treats host
iterables such as `Set`/`Map` as collections). A host that knows an absent
relation is single may mark it so and get **absent** from a block over it
instead of `[]`; the in-memory context cannot tell and yields `[]`. The fixtures
assume the reference's rule. [`cardinality`, `consumers`, `entries`]

## 3b. List expressions

A **list expression** — `(e1, e2, …)` or `(e,)`, a comma after the first
expression in parentheses (GRAMMAR §4; the AST node is `tuple`) — evaluates its
elements in source order, **treats each value as a list** exactly as `list(x)`
does (§11), and **concatenates** the lists: a collection contributes its items;
**absent** (a missing property, `null`, JavaScript `undefined`, Rust
`Undefined`) contributes nothing; any other value — a row, an object, a scalar,
a range — contributes itself; duplicates are kept. So `(1, [2, 3], 4)` is
`[1, 2, 3, 4]`, `(1, null)` is `[1]`, `(null,)` is `[]` and `(a,)` is `list(a)`.
Only one level is unpacked: a list inside a collection term stays a list
(`([1], [[2]])` is `[1, [2]]`), and a nested list expression is a collection
like any other (`(a, (b, c))` is `[a, b…, c…]`). Through 0.34 a `null` term
contributed `null` (the one place the two spellings of absent differed); since
0.35 absent is one value here too. The result is a collection: a list
expression is a value (`size((a, b))`, `"x" in (tags, aliases)`) and a receiver
(`(mom, dad, siblings) { name values }`, `follow (before, after) { depth 2 }` —
one destination over the concatenation, §20). [`tuples`]

## 3c. List literals

A **list literal** `[e1, e2, …]` (GRAMMAR §4, since 0.35) evaluates its
elements in source order and is the list of their values **as they are**: one
element per expression, nothing flattened, nothing dropped — an absent element
is kept (and is `null` in a result). So `[]` is the empty list, `[xs, ys]` has
two elements whatever they hold, and `[a, nope]` has two (`[1, null]`). It is a
value and a receiver like any collection (`[mom, dad] { name }` yields a row
for each element, an absent one included). Contrast the list expression (§3b):
`"x" in [tags, aliases]` compares `"x"` against the two lists (as `includes`
does in JavaScript and `in` in Python), while `"x" in (tags, aliases)` is
membership in either collection. [`list-literals`]

## 4. Truthiness

`where <scalar>`, `!x`, and the operands of `&&`/`||` use truthiness. **Falsy:
absent, or the empty/zero form of its own type** — `false`, `0`, `-0`, `""`,
**`[]`, `{}`** (since 0.30; through 0.29 an empty array or object was truthy).
Everything else is truthy. The two new members are tested exactly as `size()`
tests them (string/array/object), **not** by a bare `size(x) == 0`: `size`'s
own table (§11) falls back to `0` for "absent or any scalar", so a literal
`size(x) == 0` would wrongly call `5` and `true` falsy too. Numbers and
booleans keep their own, separate zero/false rule; only the string, array and
object branches are new. An object's emptiness is its **own-key count** (§2),
so `{ a: null }` — a key present whose value is absent — is **not** empty: it
has one key, regardless of what it points to. [`where`, `builtins`]

## 5. Equality (`==`, `!=`)

Equality is **typed and strict**: no cross-type coercion (`5 == "5"`,
`0 == false`, `"" == false` are all false). Numbers compare as doubles, strings
by code point (case-sensitive), booleans by value. **Two absent values are
equal** (`nope == null` is true), and absent equals nothing else. `!=` is the
exact negation, so `nope != 5` is true and `nope != null` is false.
Equality between two arrays or two objects is **not specified** (the reference
uses host reference identity; fixtures do not rely on it) — compare them with
`is` (§5b). [`scalar-equality`]

### 5b. Identity comparison (`is`, `is not`) and the required value (`x!`)

(since 0.17) `x is y` is true iff the two operands have the **same identity**
as §16 defines it — the notion `distinct` and `follow` already use: each side
is taken through the three rules of §16 — the **host's** identity
(`DataContext.identityOf` / `identity`), else the record's own `$key` (since
0.34), else the value itself — and the two identities
compare **structurally** (absent ≡ `null`; numbers as doubles; strings by code
point; arrays element-wise; objects by own keys, order ignored; types never
conflated). `x is not y` is the exact negation. Consequences: for scalars `is`
and `==` coincide (`1 is 1`, `"a" is "a"`, `1 is "1"` is false, `nope is null`
is true and `nope is not null` false); two rows a host knows by one id are the
same whatever else they hold, and so are two records that carry the same
`$key` (one a block projected, or one the data spells); under the structural
default rows are the same iff
structurally equal, in both implementations (so `$it is ^$it` compares rows,
which `==` leaves unspecified). `is` compares its operands as **values**: a
`$key:` item names the records its body yields, not the rows that body is
reading, so inside the body `$it is ^$it` still compares the rows as they
arrived. `is` is at comparison precedence and does not chain. The prefix
forms are sugar: `is x` ≡ `!!x` (truthiness, §4), `not x` ≡ `!x`. Whether `in`
over rows should compare identities is **deferred** — it still uses `==` (§9).
[`sugar`]

`x!` — the **required** value — is `x` when `x` is present, and an **eval
error** when `x` is absent (`null` or missing), whose message is
`` `<x>!` is absent `` with `<x>` the canonical print of the expression
(AST.md §6) and, when the current scope's row has a **scalar `$key`** (§16: a
host identity, an entry's key, a projected `$key:` once the row is kept, a
record's own `$key` member), the
suffix `` on <identity> `` (`on 7`, `on "d_1"`); under the structural default a
plain object that carries no `$key` has none. It is never a
filter and never a coercion: `0!`, `""!` and `false!` are the values. It binds
tightest (`-a!` is `-(a!)`, `!a!` is `!(a!)`, `a!.b` requires `a`, `a.b!`
requires `a.b`). Over a bracket lookup, `x[n]!` requires the positional row and
`x[p]!` requires exactly one match (GRAMMAR §4): zero is this error over the
`single` directive, many is the `single` error. [`sugar`, `errors-eval`]

### 5c. Postfix `?` — present (since 0.30)

`x?` dispatches on what `x` is, and it is total — never an error, never a
filter in the sense of dropping the whole value:

- **absent → absent.** No-op.
- **an array → the present elements**, in order (absent ones dropped, same
  test as `has()`, §2). **Absent when none survive** — including an array
  that started empty, since there is no way to tell "filtered down to
  nothing" from "had nothing to begin with" apart, and no reason to. Never
  `[]`.
- **anything else (a scalar, an object) → itself, unchanged.** There is
  nothing inside a single value for `?` to filter.

The array case is the only one that does anything; the other two exist so
`x?` can be written **once** and mean the right thing whether `x` happens to
be a row-scope scalar or a group-scope per-row list (§24) — the same text,
reused, rather than two queries that differ only in whether `group by` is
present. `weapon?` on a row where `weapon` is present is `weapon`, unchanged;
at a group scope where some rows lack it, it is the list of the rows that
have it; where no row has it, it is absent — so `having weapon?` reads "some
row in this group has a weapon" with no bespoke grammar for that question.

`has(x?)` and `!x?`/`where x?` now agree: both say "nothing survived"
exactly when the other does, because the empty case is absent on both tests,
not truthy-`[]` against absent-`has`. (Before this rule existed as `x?`'s own
output, `[]` was truthy — see §4's `since 0.30` note — so this agreement is a
property of `?` and §4 moving together, not either alone.)

Nothing here needs null and absent (§1) told apart — `?` only distinguishes
absent from present, never asks which spelling of absent it was given. No
interaction with `!`: `(x?)!` is vacuous (`x?` is always present, even when
`[]` would have been — `!` never fires), which is exactly why `x?!` was
considered as its own atom and then retired (GRAMMAR §4's postfix `?`
section): `first(x)!` / `last(x)!` already raise when nothing present
survives, at either scope, with a choice of which end — strictly more than a
bespoke `?!` offered, for zero new syntax.

Deliberately out of scope: a nested empty array/object *element* (`tags?`
where one row's own `tags` is `[]`) is **not** additionally collapsed to
absent by this rule — `?` tests presence (`has`), not emptiness, for each
element. Recursing emptiness into elements is a different, bigger question
(a possible future `??`), not this operator. [`sugar`, `present`]

## 6. Ordering comparisons (`<`, `<=`, `>`, `>=`)

- If either operand is absent the result is **false**, for every operator and
  both operand positions (so `!(age > 0)` keeps rows lacking `age`).
- Two numbers order numerically; two strings order by **Unicode code point**
  (portability, not UTF-16 code unit: `"～" < "😀"` since U+FF5E < U+1F600):
  `"B" < "a"`, `"ab" < "abc"`, `"10" < "9"`. ISO-8601 date strings therefore
  order chronologically.
- **Any other pairing does not order**: false for all four operators. There is
  no cross-type coercion — `1 < "2"`, `1 <= "1"`, `"2" > 1` are false — and
  booleans, arrays, and objects order against nothing (`true < 2`,
  `false < true` are false). [`scalar-ordering`]

## 7. Arithmetic and string forms

`+ - * / %` on two numbers are IEEE double operations; `%` is the truncated
remainder and takes the dividend's sign (`-7 % 3` is `-1`). Unary `-` negates
a number.

**Absent propagates**: any arithmetic operator (`+ - * / %`, unary `-`) with an
absent operand yields **absent** (`null` in a result), on either side, and even
when the other side is a string — `"a" + nope` is absent, not `"aundefined"`.
Absent has no string form. So `nope + 1 == null` is true and `nope + 1 < 5` is
false. [`arithmetic`]

`+` with **either operand a string** (and neither absent) concatenates the two
operands' **string forms**: a string is itself; a number renders as a double
with no fraction when integer-valued (`2.0` → `"2"`, `2.5` → `"2.5"`, `-3` →
`"-3"`, `-0` → `"0"`); `true`/`false` render as those words. Concatenation is
left-associative (`"n:" + 1 + 2` is `"n:12"`).

Arithmetic on other operand kinds (booleans, non-numeric strings, arrays,
objects), division by zero, and the string form of very large or very small
magnitudes are **not specified**; a result that would be NaN or infinite must
not appear in a fixture. [`arithmetic`]

### 7b. Template literals (since 0.21)

`` `text ${e1} text ${e2} …` `` (GRAMMAR §4) evaluates to a **string**: the text
parts verbatim (already decoded, newlines included) and, in place of each
interpolation, the **string form** of its value as §7 defines it — a string is
itself, a number renders as a double with no fraction when integer-valued (`-0`
is `"0"`, `2.0` is `"2"`, `25e-1` is `"2.5"`), `true`/`false` are the words —
concatenated in source order. A literal with no interpolation is its text; the
empty literal `` `` `` is `""`.

- **Absent propagates**, as in `+`: when any interpolated value is absent the
  whole literal is **absent** (never `"undefined"`, `"null"` or the text around
  it), so `` `${nope} x` `` is absent, `` `${nope}` == null `` is true, and an
  absent literal is a dropped property in a record.
- **A list, a record or a range cannot be interpolated**: it is an **eval
  error** whose message includes `cannot interpolate` and names the kind (`it is
  a list` / `a record` / `a range`). The language does not stringify a
  collection silently — where `+` leaves such operands unspecified (§7), a
  template literal refuses them. An entry value (§21) is a record here.
- **Every interpolation is evaluated**, left to right, before the result is
  decided: an error in a later interpolation is raised even when an earlier one
  was absent (`` `${nope}${tags}` `` with `tags` a list is the error, not
  absent), and an unknown function in any interpolation is its usual error.
- An interpolation is any value expression, read in the **same scope** as the
  literal: a bare name is the current row's property, `^name` the enclosing
  row's, `N^name` the scope at depth N, a block its own rows (`` `${jobs single
  { employer values where primary }}` ``), a nested template literal the same.

A template literal is a value everywhere a value stands — a `select` item, a
`where` operand (`` `${title}!` == "Alpha!" ``), an `order by` key, a function
argument or a method receiver (`` `${title}`.size() `` counts code points like
any string), the haystack of `in` — and is never a receiver or a source (it is a
literal: GRAMMAR §4). [`template-literals`, `errors-eval`]

## 8. Logical operators in value position

Outside the `where` tree, `&&` and `||` are value-producing: `a && b` yields
`a` when `a` is falsy, else `b`; `a || b` yields `a` when `a` is truthy, else
`b`. The words `and` / `or` are exact synonyms of the symbols (since 0.17) —
one operator each, so `title or $path` coalesces; the canonical printer writes
the words (AST.md §6, since 0.18). `!x` yields a boolean. Evaluation is **strictly left to right and
short-circuits**: the right operand is never evaluated when the left decides,
so `false && foo()` is `false` even though `foo` is unknown. [`projection`,
`logical`]

## 9. Membership (`in`)

`x in H` is **collection membership** (since 0.35): `H` is treated as a list
exactly as `list(H)` does (§11) — a collection is itself, **absent** (`null` or
missing) is the empty list, and **any other value is one element**, a string,
a number, a boolean and an object included — and `x in H` is true iff some
element `== x` (§5: strict and typed; an absent `x` matches a `null` element).
A **range** is the one other haystack: `x in lo..hi` is coverage (§10).

So `"hello" in "hello"` is true and `"ell" in "hello"` false, `1 in "1"` is
false, `"k" in obj` compares `"k"` with the object (false), `x in null` is
`x in []` (false for every `x`, `null` included), and `null in [1, null]` is
true. Through 0.34 a string haystack was a substring test and an object
haystack a test of its own keys; write `s.contains(v)` or `s ~ v` for a
substring and `"k" in keys(obj)` (or `has(obj["k"])`, which is false for a key
holding `null`) for a key. [`membership`]

## 10. Ranges

`lo..hi` is inclusive at both ends; `lo...hi` excludes `hi`; either bound may
be omitted (`..hi`, `lo..`). Coverage of `x` requires `x` to be a **number or a
string**, then `lo <= x` (when `lo` is present) and `x <= hi` or `x < hi` (when
`hi` is present), each through the ordering rules of §6 — so **an absent `x` is
covered by no range**, however open its ends (`nope in ..5`, `nope in 1..` are
false), a boolean is never covered, and a value that does not order against a
bound is not covered (`"3" in 1..5` is false). Bounds may be any expressions
(fields, bindings, arithmetic). Ranges work over numbers and over ISO-8601
strings alike. A range is an evaluation-time value only; see §1 for the result
rule.

`range(s)` reads a string as a range: `lo`, a maximal run of 2 or 3 dots, `hi`;
the present bounds must be **all numeric** (`-?\d+(\.\d+)?([eE][+-]?\d+)?`) or
**all ISO-8601** (`YYYY-MM-DD`, optionally `[T ]hh:mm[:ss[.fff]][Z|±hh:mm]`).
Anything else (`"hello"`, `"a..z"`, mixed domains, a non-maximal dot run such as
`"../foo"`, a non-string argument) yields absent, so `x in range(bad)` is false.
A range passed to `range()` is returned unchanged. [`ranges`]

## 11. Built-in functions and methods

Free functions:

| Function | Result |
| --- | --- |
| `list(x)` | absent → `[]`; an array → itself; anything else → `[x]` (an object is one element, not iterated) — the rule a list expression (§3b) and `in` (§9) apply |
| `keys(x)` | an object's **own** keys (§2) as strings, in insertion order (a key holding `null` included; an entry is the object `{ key, value }`, so `["key", "value"]`, as `size` counts it); anything else → `[]` (since 0.35) |
| `size(x)` | string → **code-point** count (`size("😀")` is 1); array → length; object → own-key count; absent or any scalar → `0` |
| `has(x)` | `true` iff `x` is not absent (`has(0)`, `has("")`, `has(false)` are true; `has(toString)` on `{}` is false, §2) |
| `range(s)` | §10 |
| `entries(x)` | §21 |

Methods:

| Method | Result |
| --- | --- |
| `s.lower()` / `s.upper()` | case-mapped string form of the receiver (a number or boolean receiver is rendered as in §7); an **absent receiver yields absent** |
| `s.contains(v)` | string receiver: substring of `v`'s string form; array receiver: some element `== v`; anything else → false |
| `s.startsWith(v)` / `s.endsWith(v)` | string receiver only; anything else → false |
| `s.matches(re, flags?)` | absent receiver → false; otherwise the receiver's string form is searched (unanchored unless the pattern anchors) with `re`'s string form compiled in the OQX regex baseline below, under the given flags |
| `x.size()` | as `size(x)` |

**Infix regex operators** (since 0.22). Four operators at comparison precedence
(GRAMMAR §4) are **pure sugar over `matches`** — one desugar each, no semantics
of their own:

| Spelling | Means | So |
| --- | --- | --- |
| `a ~ b` | `a.matches(b)` | true iff `b`'s string form, compiled in the baseline below with no flags, matches somewhere in `a`'s string form |
| `a ~* b` | `a.matches(b, "i")` | the same under the `i` flag (case-insensitive by simple case folding, so `"É" ~* "é"`) |
| `a !~ b` | `!a.matches(b)` | the exact negation of `a ~ b` |
| `a !~* b` | `!a.matches(b, "i")` | the exact negation of `a ~* b` |

Every rule of `matches` carries over unchanged: the search is **unanchored**
unless the pattern anchors (`title ~ "ngin"` matches `Engineer`; `"^Eng"`,
`"or$"` anchor); it is **case-sensitive** except under `~*`; a number receiver
or pattern is taken by its **string form** (`42 ~ "^4"`, `"a1b" ~ 1`); either
side is any expression (`title ~ pattern` compares two fields, `s ~ "^" + head`
builds the pattern); the pattern is compiled in the **OQX regex baseline**
below, so a construct outside it is rejected **by name** (`"A" ~ "(?i)a"` is
the eval error `… an inline flag (?i) … not supported in OQX regular
expressions`) and a malformed pattern is `invalid regular expression`, raised
when the operator is evaluated (an empty source never evaluates it). An
implementation evaluates the operator through the same method dispatch as the
call, so a host that overrides `matches` or chooses the native dialect sees the
operators behave as its `matches` does.

**Absent operands follow OQX, not SQL.** `matches` on an absent receiver is
**false**, so `absent ~ "x"` is false — and `absent !~ "x"`, its exact
negation, is **true**: a row lacking the field matches nothing, so it fails to
match everything. This differs from PostgreSQL, where `NULL ~ 'x'` and
`NULL !~ 'x'` are both NULL and the row drops out of either filter; in OQX
`where nickname !~ "."` keeps every row with no `nickname`, exactly as
`where !nickname.matches(".")` does and as `nope != 5` is true (§5). Write
`has(nickname) && nickname !~ "."` to exclude the absent rows.
[`regex-operators`]

**Regular expressions** (portability). `matches(pattern, flags?)` compiles
`pattern` in the **OQX regex baseline**: a fixed grammar in which every
construct has one spec-defined meaning, so a pattern that compiles in one
implementation matches the same strings in every other. Regex is an OQX
concern, not the host's: the implementation parses the pattern before any host
engine sees it, and every failure is an **eval error**, never a host exception,
raised when the call is evaluated (an empty source never evaluates it).

The baseline grammar (whitespace is literal, never ignored):

```text
Pattern     ::= Alternative ( "|" Alternative )*
Alternative ::= Term*
Term        ::= Assertion | Atom Quantifier?
Assertion   ::= "^" | "$" | "\b" | "\B"
Quantifier  ::= ( "*" | "+" | "?" | "{" n "}" | "{" n "," "}" | "{" n "," m "}" ) "?"?
Atom        ::= Literal | "." | Escape | ClassEscape | Class | Group
Group       ::= "(" Pattern ")" | "(?:" Pattern ")" | "(?<" Name ">" Pattern ")"
Class       ::= "[" "^"? ClassItem+ "]"
ClassItem   ::= ClassAtom ( "-" ClassAtom )? | ClassEscape
ClassAtom   ::= ClassLiteral | Escape
Escape      ::= "\" MetaChar | "\n" | "\t" | "\r" | "\f" | "\v" | "\u" Hex Hex Hex Hex | "\u{" Hex{1,6} "}"
ClassEscape ::= "\d" | "\D" | "\w" | "\W" | "\s" | "\S"
MetaChar    ::= one of   . * + ? ( ) [ ] { } | ^ $ \ / -
Name        ::= [A-Za-z_] [A-Za-z0-9_]*
n, m        ::= decimal digits, with m ≥ n
Literal     ::= any code point that is not a MetaChar
ClassLiteral ::= any code point other than "\", "[", "]", and a range-forming "-"
```

Inside a class `^` negates only as the first item, `-` is literal first or
last (`[-a]`, `[a-]`), every other metacharacter is literal (`[.+]`), and both
range endpoints must be single code points (`[\d-z]` is invalid). The empty
classes `[]` and `[^]` do not exist: write `\]` for a literal bracket and
`[\s\S]` for any character. `{` `}` `]` are metacharacters everywhere outside a
class and must be escaped when literal. A `Name` is unique within the pattern.

Semantics, fixed by the spec rather than inherited from a host engine:

- Matching is over **code points**: `.` and a class consume one code point
  (`"😀".matches("^.$")`); `[\u{1F600}-\u{1F64F}]` is a code-point range.
- `\d` is `[0-9]`; `\w` is `[A-Za-z0-9_]`; `\D` and `\W` are their
  complements over all code points (`\W` matches `é`; `\d` does not match `٣`).
- `\s` is exactly U+0009–U+000D, U+0020, U+00A0, U+1680, U+2000–U+200A,
  U+2028, U+2029, U+202F, U+205F, U+3000, U+FEFF (JavaScript's WhiteSpace ∪
  LineTerminator — notably **not** U+0085); `\S` is its complement.
- `\b` is a position between a `\w` code point and a non-`\w` code point or
  a string edge, with `\w` as defined above (`é|a` is a boundary); `\B` is
  any other position (including inside `éé` and in the empty string).
- **The line terminator is `\n` alone.** `.` matches any code point except
  `\n` (`\r`, U+2028, U+2029 are ordinary characters); under flag `s` it also
  matches `\n`. `^` and `$` match at the string's start and end; under flag
  `m` they also match immediately after, respectively before, a `\n` — and
  only a `\n` (`"a\r\nb".matches("a$", "m")` is false).
- Quantifiers are greedy; a trailing `?` makes them lazy (unobservable to a
  boolean `matches`, accepted so patterns stay portable).
- An escape denotes exactly one code point: `\uXXXX` takes exactly four hex
  digits (a BMP code point; `\u00411` is `A` then `1`), `\u{X…}` one to six
  (any code point ≤ U+10FFFF). A surrogate code point (U+D800–U+DFFF) is
  invalid — strings are code points, so `😀` is `\u{1F600}`, never a pair.
- **Flags** are the optional second argument: a string of distinct letters from
  `i` (case-insensitive by simple case folding, so `é` matches `É`), `m`, and
  `s`, in any order. Any other character (`"g"`, `"I"`), a repeated letter, or
  a non-string is an eval error whose message includes `unknown regex flag`
  (or `duplicate regex flag`). An absent second argument means no flags. There
  is **no inline flag syntax**: `(?i)` is a rejected construct.

Everything outside the grammar is rejected before matching with an eval error
whose message includes `not supported in OQX regular expressions` and names
the construct: lookahead and lookbehind (`(?=` `(?!` `(?<=` `(?<!`);
backreferences (`\1`…`\9`, `\k<name>`); inline flags and modifier groups
(`(?i)`, `(?i:…)`, `(?-i)`); `\p{…}` / `\P{…}`; `\x..`; `\c.`; octal
escapes (`\0`, and `\1`…`\9` inside a class); identity escapes of
non-metacharacters (`\q`, `\ `); possessive quantifiers (`*+`, `{n,m}+`);
atomic groups `(?>…)`; comment groups `(?#…)`; the `(?P<name>…)` spelling;
`\A \z \Z \G \K \Q \E`; POSIX classes `[[:alpha:]]`; nested classes
`[a[b]]` and class set operations (`&&`, `~~`); the backspace escape `[\b]`.
A pattern that is syntactically invalid within the grammar — unbalanced
parentheses, an unterminated class or group, a reversed range, a quantifier
with nothing to repeat (`*a`, `a**`, `^*`, `\b+`) or with `m < n`, a lone `{`
`}` `]`, a trailing backslash, a malformed or out-of-range `\u`, an invalid
or duplicate group name — is an eval error whose message includes `invalid
regular expression`. The scan honors escapes and classes: `\(\?=` and `[(]\?=`
are literals, not lookahead. An implementation may additionally reject, with
`invalid regular expression`, a pattern whose compiled form exceeds its
engine's size limit; that bound is implementation-defined.

An implementation may let a **host** opt into its engine's **native dialect**
(the reference: `DataContext.regexDialect = "native"`; the Rust crate:
`DataContext::regex_dialect()` returning `Native`). Under it the pattern is
handed to the engine unvalidated with the flags mapped, an invalid pattern is
still an eval error, and nothing else is promised: the native dialect is
implementation-defined and not portable. The fixtures exercise only the
baseline. [`regex`]

Calling a name not in these tables is an **eval error** (`unknown function
'f(…)'` / `unknown method '.m(…)'`), raised when the call is evaluated (an empty
source never evaluates it). A free-function call may be a source or a receiver.
The **reduction names** `count sum min max avg collect first last any all` are
the language's, not this table's and not a host's: since 0.29 a free call by one
of them is an ordinary **collection function** (§24, GRAMMAR §4) — one argument,
the collection, legal wherever a call is — and a host cannot serve a function
under one of these names. Through 0.28 such a call was an `aggregate` node,
legal only after a `group by`. [`builtins`, `strings`, `regex`, `group-by`]

## 12. Projection and records

Each kept row projects to:

- with **no** projection: the row itself;
- in **`values`** mode: the single item's value;
- otherwise: a record with one property per item, in item order (insertion
  order), keyed by the alias or the navigation's last segment.

An item whose value is absent produces an absent property — dropped in canonical
form. A nested `collect` item yields an array over a collection receiver and a
record (or absent) over one object (§3); `first`/`single` a record (or its
`values` value) or `null`; `count` (a value since 0.24) the number of rows the
block yields. A `$key: expr` item is projected like any other and
names the rows' identity (§16): the record carries the member `$key`, and is
known by it wherever it is later a row (since 0.34). A body with `group by` projects each **group**
(§24): with no projection written, the keys by name and then `count: count()`
— the parser writes those items (GRAMMAR §3), so "the row itself" never arises
for a group. [`projection`, `values`, `consumers`, `cardinality`, `identity`,
`group-by`]

## 13. `where`

The where tree evaluates to a boolean: `&&`/`||` short-circuit, `!` negates, a
scalar leaf is truthiness (§4), and a consumer test is:

- `R exists { B }` — B yields at least one row over receiver R;
- `R none { B }` — B yields no rows (exactly `!R exists { B }`);
- `R count { B } <op> n` — the number of rows compared to the integer `n`;
  without a comparison, `R count { B }` is truthy when the count is non-zero;
- `R collect { ^lifts… }` — non-empty, and binds its lifts (§19).

The rows a test sees are the receiver's rows (§3), re-projected by the block's
`from`, filtered by its `where`, ordered, deduped by `distinct`, and bounded by
`limit`/`offset` (§18) — so `exists { offset 1 }` asks for a second row.

**`&&` and `||` (`and` / `or`) evaluate strictly left to right and
short-circuit**, in `where` exactly as in value position (§8). The engine never reorders conjuncts — not
even to run a cheap scalar before a consumer test — because evaluation order is
observable through errors: `false && foo(1)` is false, `xs none { } && foo(1)`
is false when `xs` has rows, and `true && foo(1)` raises `unknown function`. A
query may therefore guard an operand by position (`has(s) && s.matches(re)`).
[`where`, `logical`, `consumers`, `limit-offset`]

## 14. Select aliases: the names of a body's rows

A body's `select` names are names of that body's rows for **every clause that
reads the rows** and for the nested blocks under it (since 0.27; through 0.26
only `where`, `having` and the items to an item's right saw them). A bare
identifier that names an alias of the same body's `select` — in `where`,
`having`, `frontier`, a `follow` destination (the receiver, or the head of a
navigation; a destination block's receiver likewise), `flatten`, a `group by`
key, `order by`, or a `select` item **to the alias's right** — is replaced by
that alias's expression before evaluation. A nested block reads an enclosing
body's alias through an outer reference (`^name` one scope out, `^^name` two,
`N^name` by depth): the alias's expression is inlined **shifted** by that many
scopes, so what it read on the enclosing row it still reads there (`^k` with
`k: kind` is `^kind`; with `k: kids { where ok }` it is `^kids { where ok }`,
the block re-read on the enclosing row). Items resolve left to right, each
against the already-resolved items before it; a reference to an item to its
right — bare, or `^name` from one of the item's own blocks — is a parse error
(`… is used before it is defined …`), as is a chain that returns to an item.
The parser keeps the identifier in the tree and only validates the reference
(AST.md §2); the substitution is the pure function `resolveAliases` /
`resolve_aliases`, which the run entry points apply exactly once (it is not
idempotent: `name: name.upper() … where name` resolves to `name.upper()`, whose
`name` is the row field). An engine evaluates the query it is given. Rules:

- an alias **shadows** a same-named row field wherever it is visible; `$it.name`
  reads the row's property regardless (`select age: 0 … order by $it.age`);
- an unaliased dotted item is an alias for its key (`meta.slug` → `slug`);
- inside an alias's own expression — and inside its own nested blocks — its
  name is the row field (not recursion); a chain of aliases that returns to one
  being resolved is a parse error, and so is a reference to an item to its right;
- an alias whose value is a `collect`/`first`/`single`/`count` block inlines as
  a **value-position directive** wherever it is read (`kids.size()`, `follow
  kids`, `where ^kids exists { … }` from a nested block); alone as a `where` /
  `having` leaf it means "non-empty" (through 0.26 a block alias inside an
  expression was a parse error);
- in a **grouped body** a `group by` key that is a bare alias name takes the
  alias's expression as its key, named by the alias, and that alias's item —
  and `having` and `order by` — then read the **key**: `select kk: kind, n:
  count() … group by kk order by kk` groups by `kind` and projects it as `kk`
  (a key naming an unaliased item, `city` with `select city`, is the row field
  it always was); `order by n` with `n: count()` is `order by count()`;
- `from` (it produces the rows the `select` reads), `limit`/`offset` (bounds of
  the scope, not of a row) and the source are **never** rewritten: a bare alias
  name there is the row field, or the enclosing scope's name.
[`aliases`, `alias-scope`]

## 15. Consumers and result shapes

| Consumer | Result | Notes |
| --- | --- | --- |
| `collect` | array of projected rows — or, over a **single** receiver (one object, §3), the one record or absent | the body form's consumer |
| `exists` | boolean | true iff at least one row |
| `none` | boolean | true iff no rows |
| `count` | number | rows after where/distinct/bounds |
| `first` | projected row or `null` | the first row in result order |
| `single` | projected row or `null` | **eval error** when more than one row remains; the message reports the **true** number of rows after bounds (`matched 3 rows`), so `single` always materializes |

The same six shapes apply to nested directives, except that only
`collect`/`first`/`single`/`count` are legal in a projection (and anywhere a
value stands — `count { … }` is a value since 0.24, the number after
where/distinct/bounds, exactly the where-position count without a comparison)
and only `exists`/`none`/`count`/`collect`(lifts) in `where`. With `group by`
(§24) every consumer reduces the **groups**: `docs count { group by layer }` is
the number of groups, `first` the first group's record, `exists` whether any
group survives `having`. [`consumers`, `cardinality`, `group-by`]

## 16. `distinct`

`distinct` — spelled `select distinct …`, `<consumer> distinct { … }`, `x
distinct { … }` (≡ `x collect distinct { … }`, since 0.20), or `follow distinct`
(§20) — keeps the **first** row per distinct **projected value**, preserving
order, before bounds are applied. Projections compare structurally with absent ≡
`null`, key order ignored. With an **empty projection** (`count distinct { }`)
rows dedup by **identity** — `$key`, below.

### Identity: `$key` (since 0.20)

Every row is known by one **identity**, `$key`: what `follow` uses for cycle
detection, the per-step union and `follow distinct` (§20), what `distinct` over
unprojected rows dedups by, what `is` compares (§5b), and what reading `$key` on
the row returns (§2). One meaning — "the key by which this item is known". The
language never names an `id` property; a host does, if it has one.

**The identity of a row** is, in order (rule 2 since 0.34; through 0.33 a row
the host did not name was always known structurally):

1. **The host's identity**, if the data context names the row. A `DataContext`
   may name a row's identity (the reference's optional `identityOf(row)`, the
   Rust trait's `identity`): a store answers its row id. A context names a row
   by answering **anything other than the row itself**; one that answers the
   row itself — the Rust default, a store asked about a value that is not one
   of its rows — or that has no such member (the reference `DefaultContext`)
   does not name it. (Any other answer is the row's identity as given, an
   absent one included.) A host that names a row always wins: its row keeps
   its id whatever `$key` member it carries.
2. Otherwise **the record's own `$key`**, if a block gave it one: a non-list
   object with an own member spelled `$key` whose value is **present** (neither
   absent nor `null`) is known by that value. This is exactly what a `$key:
   expr` item leaves in the records its body yields (§12: the item is a column
   of the record), so **a `$key` a block assigns stays with the record** — the
   record is known by it wherever it is later a row: to a key lookup over a
   list of such records (§27), to `is` (§5b), to `distinct` over unprojected
   rows, to `follow` (cycle detection, the per-step union, `follow distinct`),
   as the element of a flattened pair (§25), as a `group by` key value (§24),
   and when `$key` is read on it. The rule reads the record and nothing else
   (there is no hidden marker), with three consequences:
   - **two records with the same `$key` and different contents are the same
     thing** to `distinct`, `is` and `follow`; `distinct` keeps the first;
   - **data that carries a literal `$key` member is keyed**: a root whose JSON
     objects have a `"$key"` member is known by it exactly as a projected
     record is;
   - a projection that **does not carry the member** — `js { pay }` over
     records `js { $key: id, pay }` yielded — yields records with none, known
     structurally again; a block may also project a **different** `$key`.

   An absent or `null` `$key` names nothing: the record falls through to rule
   3, the whole record (its `null` member included). The key may be any value
   and compares as every identity does — structurally, as rule 3 states it: a
   number is not the string that spells it, a list key compares element-wise,
   an object key by own keys with order ignored. The key is a **value**, not a
   row: a key that is itself a record with a `$key` member is compared whole,
   never looked through.
3. Otherwise its **structural value** (portability): absent ≡ `null`; numbers
   as doubles; strings by code point; arrays element-wise; objects by own keys,
   **order ignored**; types never conflated — `1`, `"1"`, and `true` are three
   identities, `{}` and `[]` two more; `{a:1}` and `{a:2}` differ, so `[{a:1},
   {a:2}] count distinct { }` is 2. A list and a scalar have no members, so
   they are always known this way. Implementations key identities with a
   canonical, type-tagged serialization (the reference's `canonicalKey`); hosts
   with cyclic object graphs supply an identity rather than rely on the
   structural default.

These rules say what a **value** is known by when it stands as a row. Some
rows carry an identity of their own, which comes first:

- **An entry's identity is its key** (§21) — the same `$key`, whatever its
  value carries.
- **A flattened row's identity is the pair** `[parent identity, element
  identity]` (§25, since 0.25): the parent row's `$key` and the element's —
  an entry's key, else the element's identity by rules 1–3 above (the host's
  id, the record's own `$key`, its structural value) — as a two-element list,
  nested again by a chained `flatten`
  (`[["x", 1], "a"]`, never flattened, so a list element stays apart from a
  chain). So `distinct` over unprojected flattened rows, `follow` dedup and
  `is` tell `(doc, "a")` from `(doc, "b")` and collapse two flattened rows
  over equal elements of one parent.
- **A row whose body projects `$key`.** A block — a `follow` destination block
  or the body's own `select` — may project **`$key: <expr>`**; the rows it
  yields carry that identity. `select name, $key: email from people follow next
  { $key: email }` walks `people` knowing every row by its email: the body's
  item names the seeds, the destination block's item its successors. In a body
  the `$key` item is also a column of the record (`{ name, $key }`) — which is
  how the key stays with the record (rule 2) — is read as the identity by
  `order by $key` and by `^$key` from a nested block, and — like any alias —
  may be named in `where`. Inside that body the item names the rows whatever
  its value: an absent one is an absent identity there, while the record it
  yields, carrying no present `$key`, is known structurally afterwards. In a
  **destination block** `$key:` names the identity of the successors it yields
  and is **not** a column: the rows keep the shape of the block's other items
  (its raw rows when `$key` is the only item), so `follow next { $key: email }`
  yields the `next` rows themselves, known by email for that walk — and, the
  rows being unchanged, by rules 1–3 once the walk has yielded them.
- **Caveat.** Identities are compared as values across the whole walk, whichever
  destination produced them: destinations that can reach the same rows should
  project the same `$key`, or a cycle through both may run to the depth cap.

The in-memory `DefaultContext` names no identity, so over plain JSON the
fixtures project `$key: id` wherever a walk must recognise objects by an id —
in the walk's own blocks, or once in a block upstream of it, since the records
that block yields keep the key.
[`distinct`, `identity`, `follow`, `key-persistence`]

## 17. `order by`

Rows sort by each key in turn; ties fall through to the next key; the sort is
**stable** (equal rows keep source order). Within a key, present values order
by §6 (numbers numerically, strings by **code point**: `"a"`, `"～"`, `"😀"`)
and `desc` reverses that order of present values only: **absent sorts last in
both directions**. Keys are arbitrary expressions read in the row's scope
(fields, `$it`, intrinsics, `^outer`); they are not rewritten against
aliases. In a body with `group by` the rows are the groups and the sort
expressions read the group scope — a key, a non-key property as its per-row
list, a reduction (`order by count($rows) desc`), `$rows` (§24). Ordering of mixed-type or boolean keys is not specified.

**When the keys are evaluated** (since 0.31). Every key expression is evaluated
**exactly once for every row that reaches the sort**, before any comparison:
row by row in input order, and key by key in writing order within a row. The
sort then compares the values it has. So a key that raises raises the query
whatever the data: a second key raises even when the first key has no ties
(`order by a, boom(a)` over rows with distinct `a`), and a key raises over a
single row, which no comparison would ever have asked for; the error reported
is that of the first row, and within it the first key, that raises. An empty
row set evaluates no key. (Through 0.30 this was unspecified and the two
implementations differed: one evaluated a row's key the first time a comparison
needed it.) The rows that reach the sort are those left after `where`, the
walk, `flatten`, grouping and `having`, and before `distinct` and the bounds.
[`order-by`, `group-by`]

## 18. `limit` / `offset`

The bound applies **after** `where`, `group by`/`having` (§24 — the bound
counts groups), `order by`, and `distinct` and **before**
the consumer reduces the rows: `count { limit 2 }` ≤ 2, `first { offset 1 }` is
the second row, `exists { offset 2 }` needs a third row, `none { limit 0 }` is
true. The operand is evaluated in a row-less scope inside the block — a literal
or binding is itself, `^n` is the enclosing row's `n` — and must be a
**non-negative integer**, else an eval error (`limit must be a non-negative
integer …`), raised even when the block has no rows. A **top-level** bound is
evaluated in the root scope **without its row** (since 0.18 the root has one,
§2): its bare names are still the named roots, but `$it` there — reachable
only through a bracket inside the bound, `limit ${xs}[^$it == null]` — is
absent, not the root object, because the bound is read "inside the block" like
every other. [`limit-offset`, `errors-eval`]

## 19. Outer references and lifts

`^name` **reads** exactly N scopes out (§2). A `^name: expr` item inside a
`collect { … }` in `where` **binds**: for every matched row the value of `expr`
is appended to a list named `name` in the scope N carets out (`^` = the row the
`where` belongs to; `1^name: expr` names that scope by depth instead, §2),
flatten-appending as intermediate blocks fan out. The bound
name is then read there like a row property (`name, currentEmployers from …`).
A where-position `collect` with no matches is false, so the row is filtered out
rather than receiving an empty list. An unaliased `^name` item lifts the field
`name`. A lift binds a **list** onto the row; its one-to-many sibling is
`flatten` (§25), which splits a value — a lifted list included (`where kids
collect { ^o: name } flatten o`) — into rows. [`lifts`, `outer-refs`]

## 20. `follow`

`follow D` turns a body into a bounded, **per-path**, depth-first walk over one
or more comma-separated **destinations** `D1, …, Dn`. The body's `where` is
split: conjuncts that mention no recursion intrinsic select the **seeds**;
conjuncts that do are applied to the walked occurrences afterwards (seed
predicates never prune the walk). From each seed the destinations are followed,
visiting successors in order.

A row's **successors** are, per destination in source order, the rows that
destination yields (coerced per §3; a row lacking a relation contributes
nothing), concatenated and then **unioned by identity** (§16): an identity that
recurs within one step is kept once, at its first position, and the destination
that reached it first governs the occurrence (its `frontier`, below). A row with
no successors is a leaf.

- A **plain destination** (`children`, `doc.out`, `entries(kids)`, a list expression
  `(before, after)` — one destination over the union of its elements, §3b) is
  read in the row's own scope, like a body-level `from`; its rows are known by
  the host's identity.
- A **destination block** (`children { depth 2 }`, `^people { where manager ==
  ^id }`, `(before, after) { where id != 3 }`, `^people collect { … }`, `kids
  first { … }` — GRAMMAR §`follow`) is evaluated as a select-position directive
  **in the row's scope**: its receiver is read there (so `^people` from a
  top-level walk is the named root), and inside the block `^` reads the
  **frontier row** — the row being expanded — exactly as `^` reads the enclosing
  row in any nested block: `follow next { where prev == ^id }` steps only into
  rows that name the row they were reached from, `^^name` is the walk's
  enclosing scope. Its rows are the block's result: the raw rows under an empty
  projection, projected records otherwise (a projection shapes what gets
  expanded next), bare values under `values`; `first`/`single` yield at most
  one; a block over a single receiver (§3) yields its one record as one
  successor (or none). The block may order, bound and `distinct` its rows like
  any block. Its `$key: expr` item names the successors' identity and is not a
  column (§16).
- Two clauses of a destination block (since 0.20; they were options of the
  whole `follow` before): **`depth n`** — the destination expands a frontier
  row only while that row's `$depth < n` (so its successors have `$depth ≤ n`;
  1–8; a clause of a destination block alone); **`frontier P`** — an occurrence
  reached **through this destination** for which `P` holds is a frontier
  (`$stop == "frontier"`, not expanded). `P` is read in the occurrence's own
  scope with `^` the **walk's enclosing scope** (not the frontier row), as the
  body is read; seeds are reached through no destination and are never
  frontiers by this rule. The hard cap **8** is every destination's ceiling and
  the default.
- **The body's own `frontier P`** (since 0.20): the body that carries the
  `follow` — the top level, or a select-position block — may carry `frontier P`
  too, and it applies to the **seeds**: a seed for which `P` holds is a frontier
  (`$stop == "frontier"`, `$frontier` true, `$leaf` false) and is not expanded,
  while it stays in the result. `P` is read in the seed's own scope with `^` the
  enclosing scope, exactly as the body's `where` is (select aliases are not
  substituted, as in `order by`). Every block that feeds rows into the walk thus
  says which of its rows are frontiers, and the author defines the frontier
  relevant to the current `$it` separately from each destination's: the body's
  `frontier` never applies to an occurrence reached through a destination, a
  destination's never to a seed. Inside a destination block `frontier` is always
  the destination's clause, so a `follow` nested in a destination block has no
  seed frontier.

Each occurrence carries intrinsics:

- `$depth` — 1 for a seed;
- `$stop` — `cycle` > `frontier` > `depth` > `leaf` > `interior` (first that
  applies): the row's identity is already on the current path; the body (for a
  seed) or the destination that reached it (for an occurrence) marks it a
  frontier; the row has no successors and some
  destination **declined** to expand it by its `depth` (or `$depth` is 8); the
  row has no successors and nothing declined; otherwise interior. Only
  `interior` rows expand;
- `$leaf` = `$stop == "leaf"`; `$frontier` = `$stop` is `frontier` or `depth`;
- `$key` — the occurrence's identity (§16);
- `$ordinal` — a 1-based rank over all occurrences ordered by `$depth`, then
  by **path**, the sequence of identities from the seed to the occurrence,
  compared **component-wise as values**: two numbers numerically, two strings
  by code point (so `9` precedes `10`, never `"10" < "9"` as text); a number
  component precedes a string component; any other pairing orders by kind then
  by canonical serialization (the reference's `comparePath`). Which destination
  reached a row plays no part.

**Identity** is `$key` (§16): a seed's is the body's `$key:` item read in the
seed's scope, else the row's identity by §16's three rules — the host's, else
the record's own `$key`, else its structural value (so over plain
JSON two objects with the same `id` are two nodes unless `$key: id` says
otherwise — in the walk, or in a block that yielded the records the walk
reads, since 0.34); a successor's is its destination block's `$key:` item, else the
identity of the row yielded by the same rules. A revisit of an identity on the current path
is admitted **once** as `$stop == "cycle"` and not expanded, so cycles
terminate. A node reached by N distinct paths yields N occurrences; `follow
distinct` keeps the minimal `(depth, path)` occurrence per identity. Intrinsics
belong to the occurrence's scope: inside a nested block `$depth` is the nested
row's own `$depth` property (absent unless the host provides one, §2) and
`^$depth` is the occurrence's. **`follow` is legal in every body** (since
0.26; through 0.25 a where-position directive refused it): the top level, a
select-position block, a destination block, a `flatten` block, and a
where-position directive, whose block yields its walk's occurrences for the
consumer to reduce — `children count { follow children } > 2` counts the
descendants, `children { ^desc: id follow children }` lifts every descendant's
id; `exists`/`none` over a walk are the seeds' existence, since the seeds are
occurrences too. A walk is always plural (§3). [`follow`, `identity`, `tuples`]

## 21. `entries()` and `$key`

`entries(x)` converts an object into a collection of its **own** entries in
insertion order (portability), an array into `(index, element)` entries, and
absent or any scalar into nothing.

**Integer-like keys** (host data model). The reference runs on JavaScript,
whose objects enumerate integer-like keys (`"0"`, `"42"`) first, in numeric
order, before the other keys in insertion order; other hosts keep pure insertion
order. This is a fact about the data a host hands OQX, not about OQX, and no
implementation undoes it. Fixtures therefore **must not depend on the relative
order of integer-like and non-integer-like keys** in one object (`{ "b":1,
"2":2, "a":3 }` yields `["2","b","a"]` in the reference and `["b","2","a"]`
elsewhere); an object with only one kind of key is safe. When an entry becomes a scope's row, the scope's row is
the property's **value** (`$it`, bare names, navigation) and `$key` is the
property's key — the entry's **identity** (§16; since 0.20 `$key` is the
identity on every row, so an ordinary row's `$key` is the host's identity, its
own `$key` member or its structural value rather than absent; an entry's is
its key whatever `$key` member its value carries). Entries flow through every place a row does:
sources (the collection before a body), `from` re-projections, nested receivers, `follow` seeds (which keep
their `$key`). As a plain value, `entries(x)` is an array of `{ key, value }`
records. [`entries`, `identity`]

## 22. Bindings

A bound value is exactly the value it was given: a collection heading a body
(`${rows} { … }`), in receiver or in `from` position is the rows; a scalar in a predicate is compared with the §5/§6
rules; an array is a valid right side of `in`; a number is a valid `limit`; a
`null` binding is absent. A bound string is never source text (GRAMMAR §1).
Running a query with **fewer values than it references** is an **eval error**
(`binding … out of range`), never a silent absent; the template form checks
arity at parse time, so this is reachable only through a host `run` API and is
pinned by the reference's own tests. [`bindings`]

## 23. Errors

Every failure is an `OqxError` whose `stage` is `lex`, `parse`, or `eval`
(GRAMMAR §6); a host exception never escapes. Eval errors: unknown function or
method; `single` with more than one row; a required value that is absent
(§5b); an invalid `limit`/`offset` value (a bracket index is an `offset`);
`follow` in a where-position directive; an invalid or unsupported regex or
regex flag (§11); a scalar in row position (§3); a list, record or range
interpolated into a template literal (§7b);
a range in a result (§1); a binding out of range (§22); `sum`/`avg` over a
present non-number (§24); a dereference under a data context that offers no
resolver (§26), and whatever a host's resolver raises for a target it
considers ambiguous or malformed. A `flatten` never raises on the value it splits
(§25), and a key lookup never raises of itself (§27). Evaluation is otherwise
total: absent navigation, arithmetic over absent, comparisons over absent or
mismatched types, membership in a non-container, and `range()` of a bad string
all yield a value (absent or `false`), never an error.
[`errors-lex`, `errors-parse`, `errors-eval`, `logical`, `regex`, `cardinality`,
`group-by`, `deref`, `key-lookup`]

## 24. Grouping and reductions (since 0.24; reductions became ordinary collection functions in 0.29)

`group by k1, …, kn` (GRAMMAR §3) turns the rows a body yields into **one row
per distinct key tuple** — a **group** — and the body's post-group clauses (the
projection, `having`, `order by`, `limit`/`offset`, the consumer) then see the
groups. The order of operations in a body is the clause order: the rows are
coerced (§3) and re-projected by `from`, filtered by `where` **per row**, walked
by `follow` (the occurrences are what is grouped), **grouped**, filtered by
`having` **per group**, ordered, bounded, reduced by the consumer. With a
`flatten` (§25) the **flattened** rows are what is grouped, and a bound name is
a legal key (`flatten tags as t group by t`); the bound name reads as its
per-row list at the group scope (`collect(t)` reduces the same list), while
`$rows` re-enters the rows themselves, which carry no binding.

**Keys.** Each key expression is read in the row's scope exactly as `where` is
(bare names are the row's properties, `^` the enclosing row, `$depth` an
occurrence's). A key's **value** is compared as an identity (§16): absent ≡
`null`, so rows lacking the key and rows holding `null` are one group; a host
row by the host's identity; a record that carries its own `$key` by that key
(since 0.34: two such records with one `$key` are one group, and the key
record holds the first); anything else structurally (two objects with the
same own keys and values are one group). The tuple is compared element-wise.
Groups appear in the order of their **first row** in input order, whatever
pushdown or index served the rows, so the result is deterministic.

**The group scope.** A group is evaluated in a scope that sits where the rows
did — the same depth, the same enclosing scope — whose **row is the key
record**: one property per key, in key order, holding the key's value on the
group's first row (`{ city: "NYC" }`; a key absent on that row is an absent
property). So at the group scope a bare key name reads the key, `$it` is the
record, `$key` is the record's identity by §16 (no host names it: the record
itself, structurally), `^name` reads the
enclosing row as everywhere, and **`$rows`** is the group's **rows** — the rows
the body kept, in input order (the raw rows: an entry stays an entry) — a value
(`select city, $rows`) and a receiver (`$rows collect { select title }`, `$rows
count { where checked }`, `$rows first { name values order by age }`, `$rows
single { … }`, `having $rows exists { where !active }`), inside whose block `^`
reads the group's keys.

**A non-key bare name is its per-row list** (0.29). Any other property name at
the group scope reads the **list of that property's value across the group's
rows**, in input order, one element per row — so a two-row group reads `product`
as `["baseball", "mitt"]`. A property that is itself list-valued reads as a
**list of lists**: each row contributes its value, whatever shape that value
has, and nothing is flattened (`$rows { tags values }` is the same list of
lists; use `flatten` to spread it). This is what makes a reduction an ordinary
function — `sum(quantity)` works because `quantity` **is** the list — and it
gives OQX a defined answer where SQL rejects the query: a non-aggregated column
of a grouped select is neither an error nor an arbitrary row's value, it is all
of them. Through 0.28 such a name was a parse error and a grouped body could not
read a row field at all. The bare name is **the host's** at a group scope exactly
as everywhere else in the language; only `$it`, `$key` and `$rows` are the
engine's.

**Reductions.** A reduction (GRAMMAR §4) is an ordinary function of **one
collection**, in the family of `size` and `list`. It reduces whatever collection
it is given, wherever it is written: `count($rows)` the group's rows,
`count(quantity)` the per-row list of a non-key property, `sum($rows { quantity
* price values })` a per-row expression the list alone cannot express. The
argument is an ordinary expression evaluated in the scope the reduction stands
in; it is the `$rows { … }` receiver, not the function, that re-enters the row
scopes (in group order — the scope the body's `where` saw, so lifts and walk
intrinsics are readable there). The evaluated argument is then read as a
collection, **leniently and totally**: absent is the empty collection, an
array is itself, anything else (a scalar, an object) is a **one-element**
collection holding it — so `sum(5)` is `5` and `sum(nope)` is `0`, neither an
error (this is `toList`, not §3's receiver coercion, which errors on a bare
scalar; a reduction's argument is never opened as a receiver). Every **value
reduction** sees only the
**present** elements (absent is skipped, never counted, summed, collected or
returned) — the 0.24 rule, unchanged, so no query's arithmetic moves.
Deduplication is the collection's `distinct`, not a call modifier:
`count($rows { select distinct e values })`.

Through 0.28 these were **aggregates**, a syntactic category: the argument was
read per row by the *function*, arity was overloaded (`count()` rows,
`count(e)` present values), `distinct` was a call modifier, they could not nest,
and they were legal only in a select item, `having` or `order by` of a grouped
body. All of that is gone — the behaviour that remains is the arithmetic.

| Reduction | Result |
| --- | --- |
| `count(c)` | the number of **present** elements of `c`; `count($rows)` is the number of the group's rows, `count(quantity)` the rows whose `quantity` is present |
| `sum(e)` | the sum of the present values; **`0` when there is none** (the additive identity — a census sums to zero, it does not go blank); a present value that is not a number is the **eval error** `` cannot sum `e`: it is a string ("…") — `sum` takes numbers `` |
| `avg(e)` | the sum divided by the count of the present values; **absent when there is none** (no mean exists); a non-number is the error above (`cannot average`) |
| `min(e)` / `max(e)` | the least / greatest present value by the ordering of §6: the first value is the running extreme, each later value replaces it when it orders strictly below (`min`) / above (`max`); a value that does not order against the extreme (a mixed kind) leaves it unchanged; absent when there is none |
| `collect(e)` | the list of the present values in input order (`[]` when none); dedupe with the collection's own `select distinct` (`collect($rows { select distinct e values })`) — `collect(distinct e)` was the 0.24–0.28 call-modifier spelling |
| `first(e)` / `last(e)` | the first / last present value; absent when none |
| `any(c)` / `all(c)` | **truthiness** (§4) of the elements of `c` — the one pair that does **not** skip absent, since absent is false: `any` is true iff some element is truthy, `all` iff every one is; evaluated in order and short-circuiting at the first element that decides, like `||`/`&&` (§13). A predicate over the rows is `any($rows { p values })`. |

Reductions **nest** and stand **wherever a call stands** (GRAMMAR §4) — nothing
about them is special any more. What governs where one may be *read* is not the
function but its collection: see "Staging" below. There is no "not a
collection" eval error — `toList` (above) is total, so `sum("abc")` is not a
shape error, it is the present-value type error of `sum`/`avg` (the table
above): `cannot sum \`"abc"\`: it is a string ("abc") — \`sum\` takes
numbers`. This composes with `x?` (§5c): since `?` collapses an all-absent
array to absent rather than `[]`, and `toList` already treats absent the same
as `[]`, `sum(weapon?)`/`count(weapon?)`/`collect(weapon?)` answer exactly as
`sum(weapon)`/`count(weapon)`/`collect(weapon)` already did — `?` changes
nothing for a reduction, because the present-filtering it does was already
the reduction's own job.

**`having P`** evaluates the `where` tree `P` (§13) on each group scope and
keeps the groups for which it holds. Like `where`, it is rewritten against the
body's `select` aliases (§14: `select n: count($rows) … having n > 1`), may test
`$rows` with a consumer (`having $rows exists { … }`), and may read the keys and
reductions directly (`having count($rows) > 1`, `having has(city)`).

**`$rows` is total** (0.29). In a body **without** `group by`, `$rows` is
**`[$it]`** — the one row it is read on, a group of one — so a reduction is
well-formed in an ungrouped body and means the per-row thing: `select r:
sum($rows { quantity * price values })` gives each row its own figure, and `where
sum($rows { quantity values }) > 500` is an ordinary per-row predicate. It is
emphatically **not** the whole result: `$rows` never reaches beyond the row or
group it is read on, and the whole-result reduction stays the consumer form
(`docs count { … }`). Totality is what removes the 0.28 trap in which `sum($rows
{ … })` parsed, found `$rows` an unknown identifier at row scope, and silently
reduced to `sum`'s additive identity `0`.

**Staging.** `$rows` means the group's rows only **after** `group by`; before it
(`where`, `from`, `frontier`, a group key, a bound, `flatten`) the rows are not
grouped and `$rows` is `[$it]`. The two readings are stratified by the clause
order and neither depends on the other — there is **no circularity**, and the
token is legal in every clause.

What is refused is the **alias indirection**, and it is the alias that is
judged, never the reduction. A pre-group clause may not read a `select` alias
whose definition contains `$rows`: that item was written for the group scope, and
§14's inlining would evaluate it pre-group where `$rows` is `[$it]`, reducing a
one-element collection and answering the same thing for every row. So `select n:
count($rows) … where n > 1` inlines to `count([$it])` — `1` of every row — and
is the parse error `` `n` reads `$rows` after grouping, but `where` runs before
`group by` — move it to `having` `` (GRAMMAR §4). The **same text written
directly** in `where` is accepted, because written there it plainly means the
per-row thing: `where sum($rows { quantity values }) > 500` filters each row by
its own figure. Silently answering `1` for every row is worse than a refusal;
spelling it out is not. Through 0.28 the same staging was expressed as "an aggregate
cannot be read in `where`", triggered by the function's name rather than by what
its collection is.

**Projection.** Each kept group projects as §12 says: a record over the items
(a key by name, a non-key property as its per-row list, a reduction, a
`$rows`-derived value, `$it`, `$key`), or under
`values` the single item's value per group (`select city values`, `select
count() values`). Without a `select`, the keys and `count: count()`. A nested
grouped block (`jobs collect { employer, total: sum(pay) group by employer }`)
yields that list; over a single receiver (§3) the one row is one group, so
`person { group by city }` is one record. `distinct` with `group by` is a parse
error (redundant). `order by`, `limit` and `offset` apply to the groups (§17,
§18); the consumer reduces the groups (§15) — `docs count { group by layer }`
counts them. In a `where`-position test the block's rows are the groups, after
`having` (`where jobs exists { group by employer having count() > 1 }`).

A grouped row is a value the language built, not a row of the host's data: a
host that decorates its rows (omgbase's `id`/`path` hit envelope) does not
decorate groups — the group record is the result as projected (spec/surface
§1.4). [`group-by`]

## 25. Flatten (since 0.25)

`flatten <expr> [{ … }] [as <name>]` (GRAMMAR §3) splits one value into rows:
the rows a body has at that point — after `where` **per row** and after
`follow`, before `group by` — each become one or more **flattened rows**, the
parent row with `name` bound. One or more `flatten` clauses chain in writing
order, each fanning out the rows the previous one produced (a cross product per
row; a later one may read the names earlier ones bound: `flatten jobs as j
flatten j.tags as t`). The Dataview `FLATTEN`, with its rules.

**The value.** `expr` is read in the row's scope exactly as `where` is (bare
names are the row's properties and the names earlier flattens bound, `^` the
enclosing row, `$depth` an occurrence's), then split by §3's coercion with
**one deliberate softening**:

- an **array** (a host collection) → one row per element, in collection order;
  a collection with **no** elements yields **no row** for that parent;
- an **object** → one row, the object;
- **absent** (a missing property, `null`) → **one row with the name absent** —
  Dataview's rule: a missing field never drops the row;
- a **scalar** (a string, a number, a boolean) or a range → one row with the
  value. `flatten` splits a value; it does not source rows from it, so a scalar
  is **not** the §3 eval error (`list(s)` is still how a scalar becomes a
  one-row collection elsewhere). `flatten` never raises on the value it splits.

**The block.** A written block is the implicit `collect` directive over the
value (GRAMMAR §2) and is applied **first**: its `where` filters the elements,
its projection shapes each (`select` turns an element into a record, `values`
into a bare value), `order by`/`limit`/`offset`/`distinct` bound them; the
directive's result is then split by the rule above. So a block over a
collection yields an array — empty when every element was filtered away, and
**no row** for that parent (Dataview's `FLATTEN … WHERE`); a block over an
absent value is `[]` (§3) and yields no row either — a block makes the value a
collection; a block over a **single object** (§3) yields the record, or absent
when the object fails its `where` — one row either way. Everything a
select-position block admits is admitted (a `follow`, a `group by`, a nested
`flatten`); with no projection the block yields its rows themselves, so a name
bound inside it is not a property of what gets bound.

**The flattened row.** Each output row **is the parent row** with `name` bound
as step 5 of §2 — beside the lifts, at the **same scope depth**: `$it` is the
row, bare names its properties, `^` reads the enclosing scope, a walk's
`$depth`/`$stop`/`$ordinal` are the occurrence's, and a host's row decoration
(omgbase's `id`/`path` envelope) applies as to any row, repeating per element.
The bound name **shadows** a same-named row property for the rest of the body
(the default name rebinds the property it was read from: `flatten tags` makes
`tags` each element, `flatten tags as t` keeps the list readable as `tags`) and
is read like any property: by the projection, `order by`, a later `flatten`, a
`group by` key, `having`, a template literal, `^name` from a nested block.
`where` and `frontier` run **before** the fan-out and never see it. A `select`
alias is not substituted into a `flatten` expression (as into `order by` and
`frontier`, §14).

**Identity.** A flattened row's `$key` (§16) is the pair `[parent identity,
element identity]`: the parent row's `$key` and the element's own — an
entry's key (§21), else what §16's three rules give the element: the host's
identity, the element's own `$key` member (since 0.34 — one its data spells,
or one the flatten block projected: `flatten members { $key: id, n } as m`),
its structural value — a two-element list, nested again by a chained flatten. `distinct` over
unprojected flattened rows, `follow` dedup and `is` compare it, so two
flattened rows over equal elements of one parent collapse and `(doc, "a")`
differs from `(doc, "b")`.

**Order.** Output order is parent order, then element order — deterministic
whatever served the rows. `order by`, `limit` and `offset` apply to the
flattened rows; so does every consumer (`count` counts them, `first` is the
first of them, `exists` is false when every parent fanned out to nothing), and
a single receiver fanned out is plural (§3). `group by` groups the flattened
rows (§24); the bound name is a legal key and reads as its per-row list at the
group scope (`collect(t)` reduces that list), while `$rows` re-enters the rows
themselves.

**Errors** are parse errors (GRAMMAR §3): an expression that is not a plain
navigation with no `as`, a duplicate name, a keyword, literal word or `$`-name
after `as`, `flatten` out of order. A reduction in a flatten expression is legal
since 0.29 unless it reads the post-group `$rows` (the staging error, §24).
[`flatten`]

## 26. Dereference: `@` (since 0.31)

`@x` hands the **value** of `x` to the host, which finds and returns what that
value refers to (GRAMMAR §4). The language owns the syntax, the binding
strength, absent handling and the lifting over lists; the host owns what an
address means, through one optional member of the data-context seam — the
**resolver** (the reference's `DataContext.resolve`, the Rust
`DataContext::resolver`). The rules, in order:

1. **The operand is evaluated as a value**, in the scope the `@` stands in, so
   its own errors come first (`@(boom(x))` raises `boom`'s error under any
   context).
2. **No resolver is an error.** If the data context offers no resolver, the
   dereference is the eval error `` `@` cannot dereference `<x>`: this data
   context has no resolver … `` (`<x>` the canonical print of the operand). This
   holds **even when the operand is absent**, so the outcome never depends on
   the data: a query that depends on resolution cannot silently read strings as
   objects, and cannot pass over rows that happen to lack the reference.
3. **An absent operand is absent** (missing or `null`); the host is not called.
4. **A list lifts pointwise.** A list operand yields a list of the **same
   length**: each member, in order, is absent when it is absent, and otherwise
   the host's answer for that member — absent when the host finds nothing.
   Each member is resolved once per occurrence: members are **not
   deduplicated**, and an absent stays in the position of a member whose
   target is missing. Only the top level is lifted: an **inner list is a
   member**, handed to the host as one value. The results are not recursed
   into and **not flattened** — an address that resolves to a collection
   contributes that collection as one member (`@("/a", "/b")` over two
   collections is a list of two lists; a list expression, §3b, would concatenate them).
5. **Any other value is handed to the host once**; the result is the host's
   answer, absent when it finds nothing.
6. **The host contract.** Given one present, non-list value, the resolver
   returns what it refers to, or nothing. A value that is already an object the
   host would resolve to comes back unchanged (**pass-through**), so `@` over
   an already-resolved object, and `@@x` over an address, are the object; a
   host with no richer notion returns any non-list object unchanged. The result
   may be any value, including a collection. A host may raise for a target it
   considers ambiguous or malformed; that is the host's eval error.
7. **In row or receiver position** the result is coerced by the cardinality
   rule (§3): a list is a collection, an object one row, absent yields no rows,
   a scalar is the usual eval error. So `@jobs { name }` over a list of
   addresses is a list, `@customer { name }` one record, and a block over a
   missing target `[]`. A lifted list is a list like any other there: a member
   whose target is missing is an **element whose value is absent**, and it is
   a row as a `null` element of any list is (`@jobs { title values }` holds a
   `null` in its position, `@jobs count` counts it); `@jobs? { … }` is the
   block over the members that resolved (§5c).
8. **A resolved value is a value like any other**: identity (§16), `distinct`,
   equality (§5) and `is` (§5b) see what the host returned, exactly as they see
   a value read from a row — two addresses that resolve to one object are that
   object twice, `distinct` over them keeps one, and `@a is @b` holds.

**Missing or unresolvable is absent**, never the unresolved string and never
an error: `@"/nope.md"` is absent, `@"/nope.md".title` is absent (§2: navigating
from absent), and `@x!` makes the target required with the existing postfix `!`
(§5b: `` `@x!` is absent ``). `@x?` drops the missing members of a lifted list
(§5c).

The operand is an expression like any other: a `select` alias named inside
it is substituted before evaluation (§14: `addr: employer, co: @addr.name`
resolves the row's `employer`), and an alias whose value is a dereference is
read wherever aliases are (`co: @employer … where co.city == "Paris"`).

A dereference is evaluated where it is written, once per evaluation of the
expression that holds it: per row in a `where`, a `select` item, an `order by`
key (§17: once per row), a `group by` key or a `flatten`; once per frontier row
as a `follow` destination; once as the source of a query.

**(portability)** The fixtures install one **standard resolver** when a case
has `refs` (README): a string is looked up in `refs` (nothing when it is not a
key), a non-list object is returned unchanged, and every other value — a
number, a boolean, an inner list — resolves to nothing. A case without `refs`
runs under a context with **no resolver** (rule 2). [`deref`]

## 27. Key lookup: `x["name"]` (since 0.32)

`x["name"]` — a bracket whose whole content is one string literal (GRAMMAR §4)
— reads **what the string refers to in the value of `x`**. The syntax decides
that it is a key lookup; the receiver's value decides, at run time, what the
key refers to, by the cardinality rule of §3 (in row position a list is a
collection, any other object is one row). The rules, in order:

1. **The receiver is evaluated** in the scope the lookup stands in, so its own
   errors come first.
2. **An absent receiver is absent** (missing or `null`), as navigating from
   absent is (§2).
3. **Over one object: the member with that name.** Exactly what `.name` reads
   — an own property (§2), through the same data-context `get` — so
   `prefs["theme"]` is `prefs.theme` and `$it["my-property"]` is the property
   no identifier can spell. A missing member is absent. The string is the
   whole name: `x["a.b"]` reads the one property `a.b`, never `x.a.b`. Like
   `.name`, it reads the object and nothing else: `$it["n"]` is the row's own
   property `n`, not a lift, a `flatten` binding or an intrinsic of the scope
   (§2 steps 2–5 belong to the bare name).
4. **Over a collection: the row the string refers to** — the **first** row, in
   collection order, whose `$key` (§16: an entry's key, the host's identity
   for its rows, else the record's own `$key` member, else the row's
   structural value) **equals the string under
   `==`** (§5); absent when no row has it. That is `x first { where $key ==
   "name" }`, and the result is the row as a block's `$it` would be: an
   entry's **value** (§21), so `entries(prefs)["theme"]` is the value
   `prefs.theme` holds; an element of a list of strings equal to the key
   (`tags["b"]` is `"b"` or absent — a string's structural identity is
   itself); the host's row known by that id. Equality is typed (§5), so only a
   **string** identity matches: over plain objects with no host identity —
   whose `$key` is the object itself — and over rows known by a number, a key
   lookup is absent. A record that carries its own `$key` is known by it
   (§16 rule 2, since 0.34), so a lookup finds a row of a list a block keyed:
   with `js: jobs { $key: id, pay }`, `js["r2"]` is the record whose `id`
   was `"r2"` — and so it is over data whose objects spell a `$key` member.
   (Through 0.33 the records a `$key:` projection yielded were known
   structurally and the lookup was absent.) When two rows share the key, the
   first wins.
5. **A scalar receiver is absent** — a string, a number, a boolean has no
   members (§2), exactly as `.name` on a scalar is absent. It is **not** the
   §3 "scalar in row position" error: a key lookup navigates a value, it does
   not source rows from it.
6. **The result is a value like any other.** It may be navigated (`x["k"].n`),
   looked up again (`x["a"]["b"]`), required with the postfix `!` (§5b:
   `` `x["k"]!` is absent ``), filtered with `?` (§5c), and in row or receiver
   position it is coerced by §3: `x["k"] { name }` is one record over an
   object, a list over a list, `[]` over an absent one, and the scalar error
   over a scalar — what a block over `x.k` is. **A whole query that is a
   chain ending in a key lookup** (since 0.33, GRAMMAR §2) is that receiver
   with the empty block, so its result is this same coercion: `prefs["theme"]`
   alone is the record `prefs.theme` holds, `entries(prefs)["theme"]` alone
   the row found, `[]` when the key refers to nothing.

The lookup is **total**: it never raises of itself (§23). Which of rules 3 and
4 applies is decided per evaluation by the value, never by the syntax, so one
query text may read a member on one row and pick a row on another. A host says
which of its objects are collections (§3, `DataContext.isSingle`); under the
reference `DefaultContext` every array is a collection and every other object
one row, so an **array's own index properties are not reachable by a key
lookup** (`xs["0"]` looks for a row whose `$key` is `"0"`; `xs[0]` is the
positional bracket).

**Cost** (portability, not semantics). Over a collection the lookup is a scan
in collection order unless the host can answer it: an implementation asks the
data context for an equality index on the rows' **identity** — the existing
index seam, on the one-segment path `$key` (the reference's
`indexFor(collection, ["$key"])`, the Rust `index_for`) — and, when the context
returns one that yields rows, takes the first row it yields. A context that
offers none is scanned. The path `$key` names the identity — the host's, for
the rows of a collection the host serves — never an index over a property
spelled `$key`; a list of records keyed by their own `$key` member is not a
host collection and is scanned.

A **computed key is not part of the language** (0.32): the key is a literal.
The spelling reserved for it is a template literal alone in the bracket
(`` x[`${name}`] ``), a parse error today (GRAMMAR §4). [`key-lookup`]
