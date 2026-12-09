# OQX grammar

The surface syntax of OQX, as built in the reference implementation
(`packages/oqx/src/lexer.ts`, `parser.ts`). Where this prose and a fixture under
`cases/` disagree, the fixture wins. Fixture files that pin each area are named
in brackets.

## 1. Lexical structure

Whitespace is space, tab, newline, and carriage return; it separates tokens and
is otherwise insignificant [`clause-order`]. **Comments** (since 0.28) are
whitespace too: `//` runs to the end of the line (the newline ends it), `/* … */`
runs to the first `*/` across lines and does not nest; either may stand wherever
whitespace may — between any two tokens, inside a block, inside a template's
`${ … }` interpolation — and neither is recognised inside a string literal or a
template's text. An unterminated `/*` is the lex error `unterminated comment at
<offset>`. A single `/` is the division operator. `#` is not a comment: it is a
lex error, as are `=`, `&`, `|`, `;`, `\` [`comments`, `errors-lex`].
The tree records no trivia (AST.md §2), so the canonical printer drops comments.

Tokens:

| Token | Form |
| --- | --- |
| identifier | `[A-Za-z_$][A-Za-z0-9_$]*` — `$it`, `$key`, `$depth` are ordinary identifiers with intrinsic meaning |
| keyword | `from`, `where`, `select`, `is`, `not`, `and`, `or` — **reserved**; never usable as a bare field name (`select where from r` is a parse error). `is`, `not`, `and`, `or` are operators (§4, since 0.17) |
| number | `digits [ "." digits ] [ ("e"\|"E") ["+"\|"-"] digits ]`. A `.` is a decimal point only when a digit follows, so `1..5` lexes as `1`, `..`, `5` and `1.5..2` as `1.5`, `..`, `2`. A **malformed number is a lex error** whose message names `malformed number`: a trailing decimal point (`1.`, `1.x`), an exponent without digits (`1e`, `1e+`), and a leading-dot numeral (`.5` — write `0.5`; `xs.0` is the same error, since a property name cannot be a digit and there is no index access) [`errors-lex`, `lexing`]. A digits-only number **immediately** followed by `^` (no whitespace) heads an absolute scope reference (`0^docs`, §4; since 0.18) |
| string | `"…"` or `'…'`, the two quotes interchangeable. Escapes: `\n` `\t` `\r` `\0` and `\<c>` for any other character `<c>` itself (`\"`, `\'`, `\\`). An unterminated string is a lex error |
| template literal | `` `…` `` — a backtick-delimited string with **interpolations** `${expr}` (since 0.21, §4). The text between the backticks and the interpolations is decoded with the **same escapes as a string** (`\n` `\t` `\r` `\0`, `\<c>` for any other `<c>` itself), so `` \` `` keeps a backtick, `\$` a dollar that no longer opens an interpolation (`\${` is text), `\\` a backslash; **newlines are kept verbatim** (a literal may span lines). A `$` not followed by `{`, a `{` or `}` outside an interpolation, and quotes are ordinary text. An interpolation holds one full value expression — braces inside it are balanced, so it may hold a `{ … }` block or another template literal — and is lexed as ordinary source until the `}` that closes it. An unterminated literal (`unterminated template literal at N`) and an unterminated interpolation (`unterminated ${…} interpolation …`) are lex errors; an empty interpolation `${}` is a parse error naming its offset |
| punctuation | `(` `)` `{` `}` `[` `]` `,` `:` `.` `^` — `[`/`]` since 0.17 (brackets, §4; where a value begins, a list literal since 0.35; a bracket holding one string literal is a key lookup since 0.32, which is how a property whose name is not an identifier — `my-property` is a subtraction — is named: `$it["my-property"]`; since 0.33 a chain ending in one is a whole query, §2); `^` is the outer-reference / lift marker, relative (`^^name`) or, after an integer, absolute (`0^name`, §4) |
| range | `..` (inclusive) and `...` (exclusive high end), scanned before `.` |
| operator | `==` `!=` `<=` `>=` `<` `>` `&&` `\|\|` `!` `?` `+` `-` `*` `/` `%` and the regex operators `~` `~*` `!~` `!~*` (since 0.22, §4) — scanned **longest first**, so each is one token: `!=` is one token, so `a! == b` (a required value compared) needs the space (`a!==b` lexes as `a`, `!=`, `=`); `!~` and `!~*` win over `!`, so `name!~"B"` is `name !~ "B"` and not a required `name!` (write `name! ~ "B"` for that); `~*` wins over `~`, so `x~*y` is `x ~* y`, while `*` alone is still multiplication (`x*y`) [`regex-operators`]. `?` (since 0.30) competes with nothing — it was a lex error through 0.29, so no existing text changes meaning |
| binding | a `${…}` interpolation of the tagged-template form; index `n` names the n-th bound value |
| dereference sigil | `@` (since 0.31, §4) — one token, **affixed** to the operand it resolves: no whitespace and no comment may stand between `@` and the token after it (`@customer`, `@"/a.md"`, `@(a.b)`; `@ x` is a parse error). It was a lex error through 0.30, so no existing text changes meaning; inside a string or a template's text it is an ordinary character |

Any other character (`=`, `&`, `\|`, `;`, `#`, …) is a lex error
`unexpected character …` [`errors-lex`]. (The backtick is no longer one since
0.21: it opens a template literal; `@` is no longer one since 0.31: it is the
dereference sigil.)

Keywords and identifiers are **case-sensitive**; `FROM` is an identifier
[`clause-order`].

**Contextual words** are identifiers that act as syntax only in position:
`collect exists none count first single order by asc desc follow distinct
frontier depth in values limit offset group having flatten as`. Outside that position they are field
names (`limit from r`, `order from r`, `select follow from r`, `select group,
having from r`, `select flatten, as from r`; `depth` is a
clause only inside a `follow` destination block and `frontier` only in a body
that has a `follow` — the destination block's own, or any body's for its seeds —
§`follow`; both are field names everywhere else; `group` is a clause only as
the two-word `group by` and `having` only when a predicate follows it, §`group
by` — since 0.24; `flatten` is a clause only when a value can follow it and
`as` only after a `flatten` expression, §`flatten` — since 0.25). A contextual
word that starts a clause but does
not complete it is an error naming what the clause needs (`order age` → `order
by <expr>`; `follow` alone → a relation; `limit x` → a number, binding, or
`^name`; `where x depth 2` outside a destination block → names the block;
`group` without `by` → `group by <key>`; `flatten` alone → `flatten <expr> [{
… }] [as <name>]`)
[`clause-order`, `limit-offset`, `follow`, `group-by`, `flatten`].

**Reserved function names** (since 0.24; **the reduction names since 0.29**):
`count sum min max avg collect first last any all` are the language's wherever a
free call is written (`count($rows)`, `sum(pay)`), so a host cannot serve a
function by one of these names. Since 0.29 they are ordinary **collection
functions** (§4 "Reductions") in the family of `size` and `list`, not a
parse-time category of their own: they take a collection and reduce it, and they
are legal wherever a call is. The words are not reserved as field names (`select
count from r` is a field; `$rows count { … }` is still the consumer directive).
**`$rows`** (0.29) is an intrinsic like `$it` and `$key`, not a bare name: at a
group scope it is the group's rows, and **in an ungrouped body it is `[$it]`** —
a row is a group of one (SEMANTICS §24). Through 0.28 it was spelled **`rows`**,
a bare identifier with an intrinsic meaning in that one position; the host's own
`rows` key and the intrinsic shared a slot, so `group by rows` was accepted with
no diagnostic and the winner was unspecified. The sigil is what the rest of the
language already uses to keep the two apart. [`group-by`]

`true`, `false`, and `null` are **literals in every position**: a value, and
never a receiver or relation (`true exists { … }`, `follow null` are parse
errors `… is a literal, not a collection`). A row property literally named
`true`/`false`/`null` is unreachable by name [`errors-parse`].

**Reserved words** (the one list): the keywords `from where select is not and
or` and the literal words `true false null`. A row property with one of these
names is unreachable by bare name. Every other word — including the contextual
`in` (a row may own a relation named `in`: `follow in`, `in exists { }`), `limit`
and `order` (`select limit, order from r`) and the consumer words — is a field
name outside its position. [`sugar`, `clause-order`]

### Bindings

A query may be given as a tagged template: a list of string fragments with a
bound value between each adjacent pair. Each fragment is lexed independently and
a `binding` token is inserted between fragments. A bound value therefore never
becomes source text: it cannot supply an identifier, a keyword, an operator, or
close a block [`bindings`]. A binding is legal wherever a primary value, a
source, or a receiver is legal. Because fragments are lexed independently, a
fragment that ends inside a backtick template literal (§4) — in its text or in
one of its interpolations — is the lex error `unterminated template literal`:
a bound value never stands inside a template literal; interpolate a name, or
bind the whole string [`template-literals`].

## 2. Query structure

A query names its **source** — the collection — before its body (since 0.26
the canonical form; it is the directive form of 0.17 with the implicit
`collect`):

```
query      = receiver [ consumer ] [ "distinct" ] "{" body "}"   ; collection-scoped: the receiver is the source
           | receiver consumer [ "distinct" ]                     ; the block omitted: the empty block (`people count`, `people first`; 0.26)
           | receiver bracket                                     ; `people[age > 40]` ≡ people first { where age > 40 }   (0.17)
           | receiver keylookup                                   ; a chain that ENDS in a key lookup: the empty block, `docs["d_14"]` ≡ docs["d_14"] { }   (0.33)
           | body                                                 ; the clause form — the body's `from` is the source, the consumer `collect`; accepted, never printed
```

```
modules {
  select id, name, status, depth: $depth
  where id == "launch"
  follow distinct ^modules { where id in ^needs depth 2 }
  order by $depth, name
}
```

`<collection> { … }` reads the collection and shapes its rows with the body's
clauses (§3), each clause with its keyword in the fixed order below. A
**consumer word** between the receiver and the brace — `modules count { … }`,
`modules first { … }`, `exists`, `none`, `single` — consumes the whole query
with that consumer; without one the consumer is `collect`. `distinct` after the
receiver or after the consumer word is the body's `distinct` (`modules distinct
{ status }`). **A consumer word may stand without a block** (since 0.26): the
omitted block is the empty block, so `people count` ≡ `people count { }`,
`people first` ≡ `people first { }`, `people exists`, `people count distinct` —
a consumer word right after a complete receiver can be nothing else, since OQX
never places two operands side by side; the bare brace is what makes a
`collect`, so `people collect` is spelled `people { }`. **Nothing may follow
the closing brace** (`unexpected 'order' after the top-level directive`), and
nothing follows a whole-query bare consumer (`people count > 1` is the same
error: the `count { … } <relop> N` comparison is a `where` test, §3). **A key
lookup alone is a whole query** (since 0.33): a receiver chain whose **last
step is a key lookup** (§4), with nothing after it, is that receiver with the
empty block — `docs["d_14"]` ≡ `docs["d_14"] { }`, the implicit `collect`, as
`people count` is `people count { }`. The result is therefore shaped by the
cardinality rule (SEMANTICS §3): one record when the key refers to one object,
a list when it refers to a list, `[]` when it refers to nothing, and the
row-position error when it refers to a scalar. `prefs["theme"]`,
`entries(prefs)["theme"]`, `meta["a"]["b"]`, `meta.a["b"]`, `jobs[1]["k"]` and
`@"/a.md"["my-key"]` are whole queries. Only the lookup earns this — it names
one thing, so asking for it needs no body: a chain that ends in anything else
keeps the errors it had (`docs`, `meta.owner` and `docs["a"].title` are `a
query must name its source …`; so are `docs["a"]!` and `docs["a"]?`, whose
last step is the suffix; `@"/a.md"` alone and a parenthesized `(docs)["a"]` are
not receiver chains), and a token after the lookup that is not a block, a
consumer word or a suffix keeps its error (`docs["a"] 1`) [`key-lookup`]. The receiver is a §5 receiver — a bare name, a
dotted navigation (`cfg.items { … }`), a free-function call (`entries(cfg) { …
}`), a binding, a list expression, a list literal (since 0.35), a dereference (`@"/sales/x.md".leads { where … }`,
since 0.31) — or a postfix chain headed by one (`modules[id == "x"]
{ name }` reads the one row the lookup yields). A literal cannot head a body
(`"abc" { }` is `` `"abc"` is a literal, not a collection ``).

**Inside a body the collection is implicit**: the receiver supplied the rows,
so a body never names its source — a nested block's receiver is its source
(`people { name, js: jobs { employer } }`), exactly as the whole query's is, and
`^` reaches the enclosing rows and the named roots as it always did (§4,
SEMANTICS §2). The one clause that still spells `from` is the **re-projection**
(§3 `from`): `from E` inside a body fans each of the receiver's rows out through
`E`.

**The clause form** `select … from S …` (`name, id from people where …`) is the
pre-0.26 spelling of `S { select name, id where … }` and parses to the identical
tree (AST.md §2: nothing records which was written). It stays accepted so
existing queries keep working; the canonical printer never writes it (AST.md
§6) and the documentation teaches the collection-scoped form. A query that
neither heads its body with a collection nor writes `from` — and is not a
chain ending in a key lookup (above) — is the parse error
`` a query must name its source before its body: `<collection> { … }` (or
`<collection> <consumer> { … }`; the clause form `select … from <collection> …`
is still read) `` [`collection-scoped`, `clause-order`].

**A receiver block without a consumer is `collect`** (since 0.17): `x { … }` ≡
`x collect { … }` **wherever a value expression is accepted** (since 0.20 without
exception) — the top-level directive form (`docs { age > 15 }` as a whole
query), select position (`js: jobs { employer }`), where position (`where jobs {
^e: employer }`), a `follow` destination (`follow children { depth 2 }`, §`follow`),
a function argument (`size(children { is checked })`, `refs(out_links { dst_id
values })`), an operand (`kids { ok }.size() > 1`). `x distinct { … }` ≡ `x collect
distinct { … }` (since 0.20). The former carve-out — a brace after a `follow`
destination opening an options block — is gone with the options block (§`follow`).
A bracket chain (§4) whose outermost node is a directive may also be the whole
query: `people[age > 40]` is `people first { where age > 40 }`. [`sugar`, `ast`,
`follow`]

### The fixed clause order (ADR-020)

A body is a sequence of clauses. Each appears **at most once**, in exactly this
order:

```
select  from  where  [ frontier ]  [ depth ]  follow  flatten…  group by  having  order by  limit  offset
```

`frontier` is a clause of **any body that has a `follow`** (since 0.20): in a
`follow` destination block it marks the occurrences reached through that
destination; in any other body — the top level, a select-position block — it
marks the body's own rows, the walk's **seeds** (§`follow`, SEMANTICS §20). In a
body without a `follow` it is the parse error `` `frontier` needs a `follow` ``.
`depth` is a clause of a **`follow` destination block only**. Both sit after
`where`. `flatten` (since 0.25, §`flatten`) sits after `follow` and is the **one
clause that may repeat**: each `flatten` fans out the rows the previous one
produced — the walk's occurrences, when the body has one. `group by` and
`having` (since 0.24, §`group by`) sit after it: the rows a body yields, fanned
out, are what is grouped, and `order by` and the bounds then apply to the
groups. So the order of every body is `select from where frontier follow
flatten group by having order by limit offset`, a destination block's `select
from where frontier depth follow flatten group by having order by limit offset`.

- A clause out of order is a parse error naming both clauses and the order:
  `` `select` must come before `from` — OQX clause order is select, from, where, frontier, follow, flatten, group by, having, order by, limit, offset `` (inside a destination block the sentence
  also names `depth`: `… where, frontier, depth, follow, …`).
- A repeated clause is `` duplicate `<clause>` clause `` — except `flatten`,
  which may repeat (each binds its own name).
- Every clause is optional. A body whose receiver supplied the rows — every
  block, and so the top level of a collection-scoped query — never names its
  source: there `from E` **re-projects** each of the receiver's rows through
  `E` (a flatMap, §3 `from`). Only the clause form's top-level body must have
  `from` (`a query must name its source …`).
- **Only `select` may drop its keyword, and only when it is the first clause
  written.** `people { name, id }` ≡ `people { select name, id }` (and `name, id
  from people` ≡ `select name, id from people`). After any clause, a
  keyword-less run is an error: there is **no implicit `where` after a
  clause** (`people { from jobs active }`, `people exists { name age > 50 }`,
  `from people active` are parse errors whose message says to write `where`).
- **A where-first body** (since 0.17; every body with a receiver): a body whose
  **leading expression is syntactically a predicate** drops the `where` keyword
  instead — `people { age > 50 }` ≡ `people { where age > 50 }`, `people exists
  { age > 50 }` ≡ `people exists { where age > 50 }`,
  `jobs collect { pay > 2 }` ≡ `jobs collect { where pay > 2 }`. Such a body has
  **no `select` and no `from`** (a `from`/`select` after it is the ordinary
  clause-order error) and may continue with `follow`, `order by`, `limit`,
  `offset`. *Syntactically a predicate* is decided by shape, never by type: a
  comparison or `in`, `&&`/`||`, a prefix `!`/`is`/`not`, an infix `is`/`is not`,
  a call (free or method), a literal, a binding, a parenthesized expression, a
  postfix `!` or a bracket chain, a consumer test (`jobs exists { }`) — anything
  that is **not** a bare name, a dotted navigation (`a.b.c`), or a `^`-lift
  (`^name`, `^name: expr`). A **dereference of a navigation** counts as the
  navigation it resolves (since 0.31): `{ @customer }`, `{ @customer.name }` and
  `{ @(meta.owner) }` are projections, keyed as §3 `select` says, while a
  dereference of anything else (`{ @"/a.md" }`, `{ @(a, b) }`) is a predicate
  like the literal or list it holds. A **key lookup** is a navigation step
  (since 0.32): `{ $it["my-property"] }` and `{ meta["created-by"].name }` are
  projections, while one over anything that is not a navigation
  (`{ jobs[0]["k"] }`) is a predicate, as `{ jobs[0].pay }` is. A bare name stays a projection
  (`jobs collect { employer }` is unchanged; the bare-field filter is
  `docs { is active }`), and so does the single item of a `values` projection
  whatever its shape (`{ n * 2 values }`, `{ true values }`). Projection plus
  filter keeps the keyword: `docs { name where age >= 18 }`. A comma after the
  leading predicate (`{ age >= 18, name }`) is a parse error whose message
  suggests `{ <projection> where age >= 18 }`.
- **The clause form's top level has no implicit `where`**: `age > 15 from
  people` stays the parse error it was (`… needs an alias … write `<collection>
  { <predicate> }` … at the top level of the clause form a predicate is never
  implicit`), because a predicate there would be a `where` written *before*
  `from`, which the clause order forbids; the projection is that form's only
  keyword-less clause. The collection-scoped `people { age > 15 }` is the
  filter. [`sugar`, `errors-parse`, `collection-scoped`]
- A consumer word directly after `from` gets a specific hint
  (`` unexpected `count` after `from` — a whole-query consumer is written `<collection> count { … }` … ``).
- **Only `}` ends a block, and only the end of input ends the query.** A stray
  punctuation mark, operator, or literal after a complete clause is reported
  where the body ends: at the top level `unexpected ')' after the query`, inside
  a block `unexpected ')' in the count { … } block — expected … or '}'`. (A stray
  `,` after `from` keeps the "a projection goes before `from`" hint.) A word
  there still gets the no-implicit-`where` message above.

[`clause-order`, `where`, `errors-parse`]

## 3. Clauses

### `select` — projection

```
projection = item { "," item } [ "values" ]
item       = [ scoperef ] ident ":" ( directive | expr )   ; alias (a scope reference = lift)
           | [ scoperef ] expr                            ; unaliased
scoperef   = "^" { "^" }                                  ; relative: one scope out per caret
           | integer "^"                                  ; absolute: scope N (§4, since 0.18)
```

- An unaliased item must be a plain navigation (`name`, `meta.slug`, `$it`),
  optionally required (`name!`, `jobs[0].employer`, §4); its key is the **last
  segment** of the navigation. A **dereference** (since 0.31, §4) is keyed by
  the navigation it resolves — `@customer` is `customer`, `@(meta.owner)` is
  `owner`, `@customer.name` is `name` as any navigation is — and the same rule
  names a `group by` key and a `flatten` (`flatten @jobs` binds `jobs`); a
  dereference of a literal, a template, a binding, a list expression or a list literal has no key and
  needs an alias. A **key lookup** (since 0.32, §4) is keyed by its key, as a
  navigation is by its last segment: `$it["my-property"]` projects
  `my-property`, `prefs["theme"]` projects `theme`, `meta["created-by"].name`
  projects `name`. A select item takes any key; a `group by` key and a
  `flatten` take it only when it is spelled as an identifier and is not a
  reserved word (`group by prefs["theme"]`, `flatten $it["tags"]`), because
  the name they bind is read back as a bare name by the clauses after them —
  `group by $it["my-key"]` and `flatten $it["my-tags"]` are the parse errors
  `… needs an alias …` / `… needs a name …` (write `group by k:
  $it["my-key"]`, `flatten $it["my-tags"] as t`). (An unaliased item that *begins* with a scope
  reference is a lift, below — `x: ^name` / `x: 0^name` is how an outer
  reference is projected.) Any other unaliased expression (a call,
  arithmetic, a comparison, a bare bracket lookup `jobs[0]`) is a parse error
  `… needs an alias …` unless the projection is in `values` mode.
- **An item may reference the aliases of the items to its left** (since 0.17):
  `boss: ^people[id == ^manager], bossName: boss.name`. The reference is inlined
  by `resolveAliases` exactly as a `where` alias is (SEMANTICS §14): an alias
  shadows a same-named row field in the items after it; inside its own
  expression an alias's name is the row field; a reference to an item **to its
  right** — bare, or `^name` from one of the item's nested blocks (0.27) — is a
  parse error (`… is used before it is defined — a select item may reference
  only the items to its left`), and a chain of references that returns to an
  item is the alias-cycle error. Since 0.27 the aliases are visible to every
  clause that reads the body's rows (`where`, `having`, `frontier`, `follow`,
  `flatten`, `group by`, `order by`) and, through `^name`, to the nested blocks
  (SEMANTICS §14). The tree keeps the surface form.
  [`sugar`, `aliases`, `alias-scope`]
- `select distinct …` marks the body distinct (see SEMANTICS §distinct).
- `values` after the list requires **exactly one** item and turns off record
  wrapping; an alias is accepted and ignored; a lift is rejected.
- An aliased item may be a **nested directive** `name: receiver (collect|first|single|count) [distinct] { body }`
  — or its sugar `name: receiver { body }` (collect), `name: receiver[…]` (§4);
  `exists`/`none` are rejected there (`… must use collect/first/single/count,
  not exists`); **`count { … }` is a value since 0.24** — the number of rows the
  block yields (SEMANTICS §15) — so `n: jobs count { where pay > 1 }` and `big:
  jobs count { } > 2` are items. An item whose value is exactly a
  directive is the `collect` item kind (AST.md); a directive navigated or
  operated on further (`jobs[0].pay`, `jobs[0]!`) is an ordinary `field`.
- In a body with **`group by`** (§`group by`, since 0.24) every item is read at
  the **group scope**, where `$it` is the key record, `$key` its identity and
  `$rows` the group's rows. **Since 0.29 a bare name is always the host's**, as
  everywhere else in the language: a key name reads the key (one value — the
  group is defined by it), an alias of an item to its left reads that item, and
  **any other property name reads the LIST of its value across the group's
  rows**, in input order, one element per row (`product` over a two-row group is
  `["baseball", "mitt"]`). A property that is itself list-valued therefore reads
  as a list of lists — each row contributes its value, whatever shape it has.
  Through 0.28 a non-key bare name was instead the parse error `` `title` is not
  a group key or aggregate ``; a grouped body could not read a row field at all,
  and the group's rows were reached only through an aggregate's argument or the
  bare `rows`. A grouped body with **no `select`** projects its keys by name and
  then `count: count($rows)` (the parser synthesizes the items, AST.md §2); a key
  named `count` therefore needs an explicit `select`. [`group-by`]
- **Projection names are unique** within one `select`. `a: 1, a: 2`,
  `name, name`, and a dotted default colliding with an alias (`meta.slug, slug: x`)
  are parse errors `duplicate projection name '<name>'` — the record would
  silently keep one value. (Lifts are keyed per depth: `^x` and `^^x` bind
  different rows and do not collide.)
- A leading scope reference on an item makes it a **lift** (`^name: expr`,
  `^^name: expr`, or unaliased `^name`; the absolute `1^name: expr` lifts into
  scope 1, §4). A lift is **legal only in the `select` of a
  `collect { … }` in where position** (see SEMANTICS §lifts); at the top level,
  in a select-position block, in a whole-query directive, or in an
  `exists`/`none`/`count` block it is a parse error (`a lift (^x) … is only valid
  in a collect { … } in where position`) rather than a silent no-op. A lift's
  value must be a scalar expression, not a block.

[`projection`, `values`, `lifts`, `aliases`]

### `from` — re-projection

`from expr` inside a body: any value expression, read in the row's scope and
coerced to rows (SEMANTICS §3) — each of the body's rows is replaced by the rows
`expr` yields on it (a flatMap). `people { select employer from jobs }` is every
job's employer across all people; omgbase's `follow _out_links { from _dst }`
walks a link row to the document at its other end. Typically a relation name, a
dotted navigation, a binding, or a function call (`entries(x)`, `list(x)`). A
body never names its source with `from` — the collection before the body is the
source (§2); only in the **clause form** (§2) does the top-level `from` name the
source instead (`select name from people`, evaluated at the root scope).

### `where` — predicate

`where` owns the boolean structure so that consumer directives compose with
scalar predicates:

```
where    = or
or       = and { ("||" | "or") and }
and      = primary { ("&&" | "and") primary }
primary  = { "!" } group
         | { "!" } receiver consumer [ "distinct" ] [ "{" body "}" ] [ relop integer ]   ; consumer test (the block omitted ≡ `{ }`, 0.26: `jobs exists`, `jobs count > 1`)
         | cmp                                                                    ; a scalar leaf (its own `!` is unary, §4)
group    = "(" where ")"                       ; a predicate group …
         | "(" where ")" scalar-tail           ; … or, when a scalar operator follows, a scalar operand
```

- A scalar leaf is a `cmp`-level expression (§4): it may contain arithmetic,
  `in`, ranges, and a single comparison, but its own `&&`/`||` belong to the
  where tree.
- **`!` has one precedence everywhere**: it is a prefix unary operator binding
  tighter than comparison, exactly as in value position and in the C family. In
  `where` it applies to the operand right after it — a consumer test (including
  its `count { … } <op> N` comparison: `!jobs count { } > 1` negates the whole
  test), a parenthesized group, or a scalar primary — **never to a whole
  comparison**: `!a == b` is `(!a) == b`; write `!(a == b)` to negate the
  comparison. `!(a) == false` is `(!a) == false`.
- **Parentheses in `where` group either a predicate or a scalar**, decided by
  the token after the `)`: a comparison, arithmetic, `in`, a range operator, or
  `.`-navigation makes the group a scalar operand (`(a + 1) > 2`,
  `(a || b) == 5` — `||` yields an operand, SEMANTICS §8 — `(name).size() > 3`);
  anything else makes it a predicate group (`(a > 1) && (b < 2)`, `((a))`,
  `(jobs exists { }) && a`). A group containing a consumer test can only be a
  predicate: `(xs count { }) > 1` is a parse error (`… is a predicate, not a
  value …`; write `xs count { } > 1` without the parentheses).
- Consumer tests: `exists`, `none`, `count` are legal; `collect` is legal only
  when every item it projects is a lift. Only `count { … }` may be followed by a
  comparison, and the right side must be a non-negative **integer literal**.
  A `first`/`single` directive (or its bracket sugar, §4) is a **value**, never
  a test: as a bare leaf — alone, or under `!` — it is the parse error
  `… is a select-position lookup …` (write `exists`), while followed by a
  scalar continuation (`.name`, `[…]`, `!`, a comparison, arithmetic, `in`, a
  range) it is a scalar operand: `where jobs[0].pay > 2`,
  `where jobs first { }.pay > 2`, `where jobs[0]!`.
- Aliases: a bare identifier in `where` may name an alias of the same body's
  `select` (SEMANTICS §14), as may one in any other clause that reads the rows
  (0.27); a `select` item may likewise name the items to its left (§`select`).
  A block alias inlines as a value-position directive (`where kids.size() > 1`;
  alone as a leaf, "non-empty"). The parser validates the reference — an alias
  cycle or a forward reference is a parse error — but keeps the identifier in
  the tree (AST.md §2); `resolveAliases` substitutes it before evaluation.

[`where`, `consumers`, `aliases`, `alias-scope`]

### `follow` — recursion

```
follow         = "follow" [ "distinct" ] destination { "," destination }
destination    = receiver                                                   ; a plain destination: a relation of the current row (never headed by an outer reference)
               | receiver [ "distinct" ] "{" body "}"                       ; a destination block, ≡ receiver collect [distinct] { body }
               | receiver ("collect" | "first" | "single") [ "distinct" ] "{" body "}"   ; a destination block with its consumer
```

`follow` is a clause when an identifier, a binding, a scope reference (`^`,
`0^`), a list expression's `(` or a dereference's `@` (since 0.31) follows the word; otherwise it is a field name (`select
follow from r`). After `follow`, **`distinct` is a keyword**: `follow distinct
<relation>` sets the flag, and `follow distinct {` or `follow distinct` at the
end of the input is a parse error `` expected a relation after `follow
distinct` ``. A relation literally named `distinct` is therefore not supported.

**Destinations** (since 0.14) are one or more, comma-separated; the walk is
their union (SEMANTICS §20). A **plain destination** is a relation **of the
current row** — a receiver (§5): a dotted name, a free-function call
(`entries(kids)`), a binding, a list expression `(before, after)` (one destination over
the union of its elements, §4), or a dereference (`follow @next` walks to what
each row's `next` refers to, since 0.31). An outer reference with no block (`follow ^rel`,
`follow children, ^others`) is a parse error — `` `follow` takes a relation of
the current row (`follow <relation>`); an outer reference walks a root
collection only as a destination block — `follow ^docs { where … }` or `follow
^docs collect { … }` `` — and so is a literal word (`follow null`). A comma not
followed by a destination is a parse error (`` expected a relation after ',' ``).

**A brace after ANY destination opens that destination's block** (since 0.20;
there is no options block any more): `follow children { depth 2 }`, `follow a,
children { id != "root" }`, `follow entries(kids) { where id != "a" }`, `follow
^docs { where ^path in list(after) }`, `follow (before, after) { depth 2 }`. A
**destination block** is `receiver [distinct] { body }` — the implicit `collect`
of §2 — or `receiver collect|first|single [distinct] { body }`: an ordinary
select-position block (§`select`) with the 0.17 body rules (a leading
predicate is its `where`: `follow children { id > 1 }`; a projection shapes the
rows it yields), re-read per frontier row with `^` bound to that row. Its
receiver **may** be an outer reference — `follow ^people { where manager == ^id
}` (or `follow 0^people { … }`, §4) reads the named root `people` from a
top-level walk — since the block, not the receiver, is what varies per row.
`exists`, `none` and `count` are not destinations, with or without a caret (`` a
follow destination must use collect/first/single, not `exists` … ``).

A destination block's body admits, in the fixed order after `where` (§2),
**`frontier <expr>`** — the occurrences reached through this destination for
which it holds are frontiers — and **`depth <integer>`**, each at most once
(`` duplicate `depth` clause ``). `depth` must be an integer literal in 1..8
(`follow depth must be an integer between 1 and 8`) and is a clause of a
destination block alone: elsewhere it is a field name (`select depth from r`),
and `where x depth 2` is a parse error naming the destination block.
`frontier` takes any value expression and is a clause of **every body that has
a `follow`**: the body that carries the `follow` — the top level, or a
select-position block — may write `frontier <expr>` after its `where` and
before its `follow` to mark which of its own rows, the walk's **seeds**, are
frontiers (`id from t frontier !active follow kids { depth 2 }`; read in the
seed's scope like `where`, SEMANTICS §20). Inside a destination block `frontier`
is always the destination's clause, even when that block carries a `follow` of
its own. A body-level `frontier` without a `follow` is the parse error
`` `frontier` needs a `follow` ``; without a value after it the word is a stray
field name. The former options `where P` is simply the block's `where`; the
former `by E` is gone — identity is `$key` (SEMANTICS §16), projected as
`{ $key: expr }` when a block needs to name it.
[`follow`, `clause-order`, `sugar`, `ast`, `errors-parse`]

### `flatten` (since 0.25)

```
flatten  = "flatten" expr [ "as" ident ]       ; one or more, in writing order; `expr` may end in a
                                               ; receiver block — `tags { where … }` is the collect op (§2)
```

`flatten <expr>` splits one value into rows (SEMANTICS §25): the body's rows
at that point — after `where` per row and after `follow` — each become one row
per element of the value, the parent row with **`name`** bound beside its own
properties. `flatten` is a clause when a value can follow the word (a value
start, or a reduction whose name is a consumer word — so `flatten
collect(x)` parses as the clause); otherwise it is a field name
(`select flatten from r`). `as` is a clause word only after a flatten
expression (`select as from r` is a field).

- **The name.** `as <name>` is **required** unless `expr` is a plain
  navigation — a bare name, a dotted path, an outer reference, under any `!` —
  which binds its **last segment** (`flatten tags` rebinds `tags` to each
  element; `flatten meta.tags` binds `tags`), the rule of a select item and a
  group key. Any other expression — a call, a list, a block, arithmetic — is
  the parse error `` `flatten size(tags)` needs a name (`flatten size(tags) as
  <name>`) — only a plain navigation names itself by its last segment ``.
  After `as` the token must be an identifier (`expected a name after `as``);
  a literal word (`` `null` is a literal ``) and a `$`-name (`` cannot be bound
  to a `$`-name `` — `$` belongs to the language) are refused. Names are
  unique within one body: a second `flatten` binding one already bound is ``
  duplicate flatten name 't' `` (`flatten tags flatten tags` likewise).
- **The block.** A brace after a receiver is the receiver-block sugar of §2 —
  `flatten tags { where $it != "b" } as t` is `flatten tags collect { where $it
  != "b" } as t`, a value-position `collect` directive — so a flattened value
  may be filtered, projected, ordered, bounded and `distinct`ed exactly as any
  block does (`flatten jobs distinct { employer values order by pay desc limit
  1 } as t`), and everything legal in a select-position block is legal there
  (a `follow`, a `group by`, a nested `flatten`); a lift is not (not a
  where-position `collect`). There is no block slot of its own: the tree holds
  the `op` (AST.md). A value with a block is not a plain navigation and needs
  `as`.
- **Where it reads.** The expression is read in the row's scope exactly as
  `where` is; a later `flatten` reads the names earlier ones bound (`flatten
  jobs as j flatten j.tags as t`). Since 0.29 a reduction is legal here —
  `flatten collect(…)` splits the list it returns — unless it reads the
  post-group `$rows`, which is the staging error (§4 "Reductions"): `flatten`
  runs before `group by`. Through 0.28 any aggregate in it was the parse error ``
  `collect(tags)` is an aggregate and cannot be read in `flatten` ``.
- `flatten` with nothing after it is a stray field name: `` unexpected
  'flatten' after `from` — `flatten` takes a value to split into rows (`flatten
  <expr> [{ … }] [as <name>]`) ``.

[`flatten`, `clause-order`]

### `group by` / `having` (since 0.24)

```
groupby  = "group" "by" key { "," key }
key      = ident ":" expr                 ; an expression key, read by its alias
         | expr                           ; a plain navigation, keyed by its last segment (as a select item)
having   = "having" where                 ; a predicate over each GROUP (the `where` grammar of §3)
```

`group by` is recognized only as the two-word sequence (a field named `group`
is a name elsewhere). A **key** is shaped like a select item: an unaliased key
must be a plain navigation (`layer`, `meta.region`, `^k`) and is named by its
last segment; any other expression needs an alias (`decade: (age - age % 10) /
10`), because the alias is the name the post-group clauses read it by — an
unaliased expression key is the parse error `` … needs an alias (`group by key:
<expr>`) ``. Key names are unique (`duplicate group key 'city'`). A key is read
on each row, like `where` (SEMANTICS §24); a key that reads the post-group
`$rows` is the staging error (§4 "Reductions") — the key decides the grouping, so
it cannot read the grouping's result. `group by` with nothing after it is `expected a group key`.

`having` is a clause when a predicate can follow the word — anything that
begins a value, or a reduction whose name is a consumer word (`having
count($rows) > 1`); otherwise it is a field name. Its body is the full `where`
grammar read at the group scope (consumer tests over `$rows` included: `having
$rows exists { where !active }`), and like `where` it may name the body's
`select` aliases (SEMANTICS §14). `having` without a `group by` is the parse
error `` `having` needs a `group by` ``.

With `group by`, **`distinct`** on the body (`select distinct …`) or on its
directive (`x collect distinct { group by k }`) is the parse error `` `distinct`
is redundant with `group by` ``: a grouped body already yields one row per
distinct key tuple. `order by`, `limit` and `offset` apply to the groups; `order
by` reads the group scope (a key, a reduction, `$rows`, or a non-key property as
its per-row list) through the body's aliases (0.27): `order by n` with
`n: count($rows)` is `order by count($rows)`, and a
key that is a bare alias name (`group by kk` with `kk: kind`) is the alias's
expression, which `having kk` and `order by kk` then read as the key
(SEMANTICS §14). [`group-by`, `clause-order`, `alias-scope`]

### `order by`

```
orderby  = "order" "by" spec { "," spec }
spec     = expr [ "asc" | "desc" ]
```

Recognized only as the two-word sequence. [`order-by`]

### `limit` / `offset`

```
bound    = ( "limit" | "offset" ) ( number | binding | scoperef ident )
```

The word is a bound only when followed by a number literal, a binding, or an
outer reference (`^n`, `1^n`); otherwise it is an ordinary identifier (so `limit -1`
and `limit x` are parse errors that read `limit` as a stray name and say what a
bound may be). **At the top level `^n` is a parse error** (`… has no enclosing
scope`): a top-level bound is evaluated at the root scope itself, so there is
nothing for `^` to reach — unlike a top-level `where`/`select`, where a row's
enclosing scope is the root scope and `^k` reads the named root `k`
[`outer-refs`]; for the same reason `limit 0^n` there is the absolute
reference's own error (`scope 0 does not enclose this block (the current scope
is depth 0)`, §4) [`absolute-refs`]. Inside a block `^n` reads the enclosing
row (the block's own depth is the bound's: `limit 1^n` in a block under a
top-level row is `limit ^n`). The value is checked at evaluation time
(SEMANTICS §bounds). [`limit-offset`]

## 4. Expressions

Value position (`select`, `order by`, `from`, function arguments, a destination
block's `frontier`, a template literal's `${…}` interpolation) accepts the full
grammar; the collection before a body is a receiver (§5), not a value. Precedence, loosest to tightest:

| Level | Operators | Notes |
| --- | --- | --- |
| or | `\|\|` `or` | left-assoc; yields an operand (SEMANTICS §logical). `or` is an exact synonym of `\|\|` (since 0.17): the same node, the same short-circuit, the same value (`title or $path` coalesces); `print` writes `or` (since 0.18) |
| and | `&&` `and` | left-assoc; `and` is an exact synonym of `&&` (since 0.17); `print` writes `and` (since 0.18) |
| cmp | `== != < <= > >=` `in` `is` `is not` `~ ~* !~ !~*` | **non-associative**: a second comparison in a row is a parse error `comparisons do not chain` (`a == b == c`, `a == b in c`, `a is b is c`, `a ~ b ~ c`, `a ~ b == c`). `x is y` is identity, `x is not y` its negation (SEMANTICS §5; since 0.17). The **regex operators** (since 0.22) are sugar over `matches` at this level: `a ~ b` ≡ `a.matches(b)`, `a ~* b` ≡ `a.matches(b, "i")`, `a !~ b` ≡ `!a.matches(b)`, `a !~* b` ≡ `!a.matches(b, "i")` (SEMANTICS §11). Either side is any expression at this level (`title ~ pattern`, `s ~ "^" + head`); the right side is the pattern, taken by its string form exactly as `matches` takes it. Because `!`/`not` bind tighter than every comparison (§3), `not a ~ b` is `(!a) ~ b` just as `not a == b` is `(!a) == b` — negate a match with `a !~ b` or `not (a ~ b)`. The tree keeps the operator as written: a `binary` node with `op` `"~"`, `"~*"`, `"!~"` or `"!~*"` (AST.md §2) [`regex-operators`] |
| range | `lo..hi` `lo...hi` `..hi` `lo..` | binds looser than arithmetic, tighter than comparison: `n in 1+1..2*3` is `n in (2..6)`. At least one bound is required |
| add | `+ -` | left-assoc |
| mul | `* / %` | left-assoc |
| unary | `!` `-` `is` `not` | prefix, right-assoc (`--5`); `!` has this same precedence in `where` (§3). `is x` ≡ `!!x`, `not x` ≡ `!x` — pure sugar, desugared in the parser (since 0.17) |
| postfix | `.name` `x["name"]` `.name(args)` `name(args)` `x!` `x?` `x[…]` `x <consumer> { … }` `x { … }` `x distinct { … }` | navigation, a **key lookup** (`x["name"]`, since 0.32, below), method call, free-function call (a **reduction** call when the name is one of `count sum min max avg collect first last any all` — ordinary calls since 0.29, below), the required operator, the **present** operator (`x?`, since 0.30, below), a bracket lookup, a value-position directive (`collect`/`first`/`single`, and since 0.24 `count`; the bare brace is the implicit `collect`, since 0.20 in every value position) — left to right, tightest of all: `refs(c)[0]!.name` requires the lookup, `refs(c)[0].name!` the name |
| primary | literal, template literal, identifier, `^…name`, `N^name`, binding, `( expr )`, `( expr, … )`, `( expr, )`, `[ expr, … ]`, `@operand` | `@operand` is a **dereference** (below; since 0.31): the sigil binds to the primary it is affixed to, tighter than every suffix; `N^name` is the absolute spelling of an outer reference (below; since 0.18); expressions in parentheses with a comma after the first are a **list expression** (below; since 0.20, the one-element `(e,)` since 0.35), one with no comma is grouping; expressions in brackets are a **list literal** (below; since 0.35); a template literal `` `…${expr}…` `` is a string value (below; since 0.21) |

```
expr     = or
or       = and { ("||" | "or") and }
and      = cmp { ("&&" | "and") cmp }
cmp      = range [ relop range | "in" range | "is" [ "not" ] range | regexop range ]
relop    = "==" | "!=" | "<" | "<=" | ">" | ">="
regexop  = "~" | "~*" | "!~" | "!~*"                 ; sugar over matches (0.22)
range    = ( ".." | "..." ) add                     ; open low end; the high bound is required
         | add [ ( ".." | "..." ) [ add ] ]          ; the high bound is omitted when the next
                                                     ; token cannot start a value (clause words included)
add      = mul { ("+" | "-") mul }
mul      = unary { ("*" | "/" | "%") unary }
unary    = "!" unary | "-" unary | "is" unary | "not" unary | postfix
postfix  = head { suffix }
head     = primary | ident "(" args ")"                     ; a free-function call, including a reduction (0.29)
redname  = "count" | "sum" | "min" | "max" | "avg" | "collect" | "first" | "last" | "any" | "all"
                                                            ; reserved (§1); one argument, the collection
suffix   = "." ident [ "(" args ")" ]                       ; navigation, method call
         | keylookup                                         ; key lookup (0.32)
         | "!"                                               ; required (0.17)
         | "?"                                                ; present (0.30)
         | bracket                                           ; lookup (0.17)
         | ("collect" | "first" | "single" | "count") [ "distinct" ] [ "{" body "}" ]   ; value-position directive (0.17; `count` 0.24; the block omitted ≡ `{ }`, 0.26: `jobs first.pay`, `n: jobs count`)
         | [ "distinct" ] "{" body "}"                        ; ≡ collect [distinct] { body }   (0.20)
keylookup = "[" string "]"                                 ; the WHOLE content is ONE string literal, either quote (0.32)
bracket  = "[" ( integer | binding ) "]" [ "!" ]            ; positional
         | "[" where "]" [ "!" ]                             ; predicate — any content that is not one lone string or template literal
                                                             ; "[" template "]" is RESERVED: a parse error (the computed key, below)
primary  = number | string | "true" | "false" | "null"
         | template                                  ; a template literal (0.21)
         | ident                                     ; a property of the CURRENT scope only
         | scoperef ident                            ; an outer reference: `^^name` exactly N scopes out,
                                                     ; `N^name` the scope at depth N (below)
         | binding
         | "(" expr ")"                              ; grouping — no node
         | "(" expr "," [ expr { "," expr } [ "," ] ] ")"   ; a list expression (0.20; `(e,)` and a trailing comma 0.35)
         | "[" [ expr { "," expr } [ "," ] ] "]"     ; a list literal (0.35)
         | deref                                     ; a dereference (0.31)
deref    = "@" operand                               ; AFFIXED: no whitespace or comment between them
operand  = string | template | ident | scoperef ident | binding
         | "(" expr ")"                              ; any expression, grouped — no node
         | "(" expr "," [ expr { "," expr } [ "," ] ] ")"   ; a list expression
         | "[" [ expr { "," expr } [ "," ] ] "]"     ; a list literal
         | deref                                     ; `@@x` resolves twice
args     = [ expr { "," expr } ]
template = "`" { text | "${" expr "}" } "`"          ; text: any run of characters other than "`" and "${",
                                                     ; with the string escapes decoded (§1)
```

A range bound is a value; an open end stops at any token that cannot begin a
value. The contextual clause words (`order`, `by`, `asc`, `desc`, `follow`,
`distinct`, consumers, `limit`, `offset`, `in`, `values`, …) and the keywords do
not begin a value, so `where age in 18.. order by name` parses as intended and
`where n in .. order by a` — a range with **no** bound at all — is a parse error
(`a range needs at least one bound`) rather than a range up to `order`.
[`ranges`, `where`]

There is no object literal. Collections enter a query through bound values
(bindings), named roots, list expressions and (since 0.35) list literals.

### Reductions (since 0.24; ordinary collection functions since 0.29)

A **reduction** is a free call whose name is one of `count sum min max avg
collect first last any all` — ordinary call syntax, a reserved name (§1). Since
0.29 it is an ordinary **collection function**, in the family of `size` and
`list`: it takes a collection and reduces it to one value, and it is legal
**wherever a call is legal**. There is no `aggregate` node and no clause
restriction; `sum(…)` in a `where` of an ungrouped body is as well-formed as one
in a `select` of a grouped body, because `$rows` is total (§1, SEMANTICS §24).

Arity is one argument, the collection: `count($rows)` counts rows,
`count(quantity)` counts the present values of the list `quantity`, and
`sum($rows { quantity * price values })` reduces a per-row expression. `count()`
with no argument is the parse error `` `count()` needs its collection — the
group's rows are `count($rows)` `` (through 0.28 the bare form counted rows); a
second argument is `` `sum(…)` takes one argument ``. Reductions **nest**, since
nothing about them is special: `sum(collect(…))` is well-formed, and through 0.28
`sum(count())` was the parse error `an aggregate cannot nest`.

`distinct` is **not** a call modifier (0.29). It belongs to the collection:
`count($rows { select distinct e values })`, reusing the `distinct` the language
already has (§`select`). Through 0.28 it stood after the opening parenthesis in
the SQL spelling — `count(distinct e)` — and was rejected on `any`/`all`.

**The staging rule.** `$rows` is legal in every clause — it is `[$it]` before
`group by` and the group's rows after, each well-defined, so there is no
circularity and nothing to forbid about the token itself. `where sum($rows {
quantity values }) > 500` is legal and **per-row**.

What is refused is the **alias indirection**: a clause that runs before
`group by` (`where`, `from`, `frontier`, a group key, a bound, `flatten`) may
not read a `select` **alias whose definition contains `$rows`**, because that
item was written for the group scope and §14's inlining would evaluate it
pre-group, where `$rows` is `[$it]` — reducing a one-element collection and
yielding the same answer for every row. `select n: count($rows) … where n > 1`
is therefore the parse error `` `n` reads `$rows` after grouping, but `where`
runs before `group by` — move it to `having` ``, and it is **the alias, not the
reduction, that is judged**: the same text written directly in `where` is
accepted, because written there it means the per-row thing and says so. Silently
answering `1` for every row is worse than a refusal; writing it out is not.
Evaluation: SEMANTICS §24. [`group-by`]

### Dereference: `@` (since 0.31)

`@operand` hands the **value** of its operand to the host, which finds and
returns what that value refers to (SEMANTICS §26). One mechanism, two uses:
pointing at a specific object by its address, and traversing the named
references data holds.

```
@"/sales/sales-package-one.md"              the object at that address
@"/sales/sales-package-one.md".leads        resolve, then read a member of the result
@customer                                   resolve the value of the row's `customer` property
@customer.name                              (@customer).name
@(customer.path)                            resolve a nested property's value
@jobs { @employer values }                  a block over the resolved jobs; each row resolves its employer
docs { select name, employers: @jobs { @employer values } }
```

**The sigil is affixed.** No whitespace and no comment may stand between `@`
and its operand: `@ x` is the parse error `` `@` is affixed to its operand … ``,
and an `@` with nothing after it is `` expected an operand after `@` ``.

**The operand is a primary** — a string, a template literal, a bare name, an
outer reference (`@^owner`, `@0^owner`), a binding, a parenthesized expression,
a list expression, a list literal (since 0.35; `@["/a", "/b"]`), or another
dereference (`@@x` resolves twice). A number and the literal words are not
operands (`@5`, `@true`, `@null`: `` `@` takes a string, a template literal, a
name, an outer reference, a binding, a parenthesized expression, a list
expression or a list ``), and neither is a keyword. A call is a head, not a
primary, so `@` never reaches across a call's parentheses: `@name(args)` is the
parse error `` `@` binds to the name alone … write `@(name(args))` ``.

**Binding strength.** `@` binds to the primary it is affixed to — tighter than
member access, than every other postfix suffix, and than a block. So a
dereference is itself a primary and every suffix applies **after** it:
`@"/a.md".leads` is `(@"/a.md").leads`, `@customer.name` is `(@customer).name`,
`@x!` requires the resolved value, `@x?` keeps the present members of a
resolved list, `@jobs[0]` is the first of the resolved jobs, `@jobs count` their
number and `@jobs { … }` a block whose receiver is the resolved jobs. Resolving
anything that is not a primary is written with parentheses: `@(customer.path)`,
`@(a or b)`, `@(first(refs))`. Prefix operators apply to the whole chain as
they do to any postfix chain: `!@x` negates, `-@x.n` negates the member.

A dereference stands wherever a value does, and it is a **receiver** (§5): the
head of a block or a consumer test (`where @jobs exists { pay > 2 }`), a
`follow` destination, and the collection that heads a whole query
(`@"/sales/x.md".leads { where status == "open" }`). In naming positions it is
keyed by the navigation it resolves (§3 `select`): `@customer` projects as
`customer`. The AST node is `deref` (AST.md); `print` writes `@` and the
operand, with parentheses exactly when the operand is not one of the primary
forms above. [`deref`]

### Template literals (since 0.21)

`` `text ${expr} text` `` is a **string value**: a backtick-delimited literal whose
`${…}` **interpolations** each hold one full value expression (§1 for the lexical
rule). It is a primary and stands wherever a value does — a `select` item (`label:
`${title} (${era})``), a `where` operand (`` where `${title}!` == "Alpha!" ``), an
`order by` key, a function argument or method receiver (`` size(`${a}${b}`) ``,
`` `${title}`.lower() ``), the haystack of `in`, a nested block's item reading the
enclosing row (`` jobs collect { label: `${^title}: ${employer}` values } ``). Its
value is the concatenation of the text and the interpolated values' string forms
(SEMANTICS §7b): absent anywhere makes the whole literal absent; a list or a
record is an eval error.

The text between the backticks is decoded with the **string escapes** (§1): `\n`,
`\t`, `\r`, `\0`, and `\<c>` for any other character — so `` \` `` is a backtick,
`\${` the two characters `${` (the escaped `$` opens nothing), `\\` a backslash;
every other character, newlines included, is itself. A `$` not followed by `{`,
a `{` or `}` outside an interpolation, `"` and `'` are ordinary text (`` `$ {y}
cost: $${n}` ``). Inside an interpolation the source is ordinary OQX again:
braces are **balanced**, so it may hold a `{ … }` block (`` `${jobs single {
employer values where primary }}` `` — the first `}` closes the block, the second
the interpolation) or another template literal (`` `a ${ `b ${n}` } c` ``), to
any depth. An interpolation is read at the current scope depth (`^` and `N^`
work as in the enclosing expression).

Errors: an unterminated literal and an unterminated interpolation are **lex**
errors (`unterminated template literal at N`, `` unterminated ${…} interpolation
in a template literal at N ``, `N` the offset of the opening backtick or `${`);
an empty interpolation `${}` is a **parse** error (`` empty interpolation `${}` in
a template literal … (at offset N) `` with `N` the offset of the `${`); an
interpolation holding more than one expression is `expected '}' to close the
`${…}` interpolation`. A template literal is a literal: it is not a receiver
(`` `x` collect { } `` and `` `${t}`[0] `` are `… is a literal, not a collection`)
and an unaliased item needs an alias. The AST node is `template` (AST.md);
`print` writes the literal back with the escapes it needs. [`template-literals`,
`errors-eval`]

### List expressions (since 0.20) and list literals (since 0.35)

`(e1, e2, …)` — expressions in parentheses with a comma after the first — is a
**list expression**: a value whose elements are each expression's value treated
as a list, concatenated (SEMANTICS §3b), and a receiver (§5): `(mom, dad,
siblings) { name values }`, `"x" in (tags, aliases)`, `size((a, b))`, `follow
(before, after) { depth 2 }`, `where (a, b) count { } == 2`, `where (tags,
aliases).size() > 1`. Since 0.35 the **one-element form** is `(e,)` (`"x" in
(tags,)` reads a property that is a scalar on some rows and a list on others as
a list) and a **trailing comma** is allowed (`(a, b,)`). One expression in
parentheses with no comma is grouping and leaves no node (`(a)` is `a`,
`size((xs))` is `size(xs)`); `()` is a parse error. A list expression that is not
closed is a parse error `` expected ')' to close the tuple ``. The AST node keeps
its 0.20 name, `tuple` (AST.md); `print` keeps the parentheses and writes the
one-element form with its comma, `(a,)`. [`tuples`, `ast`]

`[e1, e2, …]` where a value or a receiver **begins** is a **list literal**
(since 0.35): zero or more comma-separated expressions, a trailing comma
allowed, one element per expression as written — nothing flattened, an absent
element kept (SEMANTICS §3c): `[]`, `p in ["/a.md", "/b.md"]`, `[mom, dad] {
name }`, `size([xs, ys])`. A `[` **after** a value is the bracket suffix (§4: an
index, a filter or a key lookup), as in JavaScript, so `[10, 20, 30][1]` is
`20`. A list literal that is not closed is a parse error `` expected ']' to
close the list ``. The AST node is `list` (AST.md); `print` writes `[a, b]`.
[`list-literals`, `ast`]

### Outer references: relative `^…name` and absolute `N^name` (since 0.18)

An outer reference names a scope other than the current one (SEMANTICS §2).
The relative form counts carets: `^name` reads one scope out, `^^name` two.
The absolute form names the scope by its **depth**: `N^name` is an unsigned
integer literal (digits only) **immediately** followed by `^` — no whitespace —
and then the name. Scope depth is syntactic: the root scope is 0, a top-level
row 1, a block's rows one deeper than the block's receiver, a `follow`
destination block's rows one below the frontier row, and a follow `where` one
deeper than the frontier row it tests successors of — exactly the `depth` the
`visit` traversal computes (AST.md §5).

```
scoperef = "^" { "^" }          ; relative: levels = the caret count
         | integer "^"          ; absolute: levels = currentDepth − N
```

`N^name` **desugars in the parser** to the `outer` node of the relative form
with `levels = currentDepth − N` (and `N^name:` at a select item's head to the
lift with that many carets); there is no new AST node and `print` writes the
carets. So from a top-level row `0^docs` is `^docs` and `0^$it` is `^$it` (the
root object, SEMANTICS §2); inside a block under it `1^$path` is `^$path` and
`0^docs` is `^^docs`; as a lift target `1^tasks: text` is `^tasks: text`; as a
destination block's receiver `follow 0^people collect { … }` is `follow ^people
collect { … }`. It composes with everything a caret form does: `x[0^y]`,
`0^docs[0]`, `entries(0^$it)`, `0^$it.docs collect { … }`.

`N ≥ currentDepth` is a parse error: `scope N does not enclose this block (the
current scope is depth D)` — `1^k` in a top-level `where` (depth 1), `from
0^docs` or `limit 0^n` at the top level (depth 0). The integer and the caret
must touch and the integer must be digits only: `1 ^k` and `1.0^k` are the
stray-token parse error the `^` was before. [`absolute-refs`]

### Postfix `!` — required (since 0.17)

`x!` is `x`, or an eval error when `x` is absent (SEMANTICS §5b). **A `!` token
that immediately follows a complete postfix chain** — a head and any run of
suffixes (`.name`, `.name(args)`, `[…]`, `!`, a value-position directive) — **is
the postfix required operator; a `!` anywhere else is the prefix negation.** The
two never compete: a `!` can only begin an operand where an operand can begin
(after an operator, a keyword, `(`, `[`, `,`, a range operator, or at the start
of a clause), and OQX never places two operands side by side, so a `!` after an
operand cannot start one. Hence `age! - 1` is `(age!) - 1`, `-a!` is `-(a!)`,
`!a!` is `!(a!)`, `a!.b` requires `a` and `a.b!` requires `a.b`, and `!=` stays
one token (`a! == b` needs its space). In `where`, a `!` before a consumer test or
a group is still the predicate negation (`!jobs exists { }`, `!(a > 1)`); `x[p]!`
is the bracket's own `!` (below). Precedence: postfix, tightest of all.

### Postfix `?` — present (since 0.30)

`x?` is `x` unchanged over a scalar or an object; over an **array** it is the
**present elements**, in order — **absent when none survive**, including an
array that started empty (SEMANTICS §5c). It competes with nothing (`?` was a
lex error through 0.29, §1), so it is simply postfix, tightest of all, exactly
like `!`: `-a?` is `-(a?)`, `a.b?` navigates then filters. Retired from the
design before it shipped: `x?!` as its own atom
("raise when nothing survives") — `first(x)!` / `last(x)!` already say that,
more capably (a choice of end), with zero new syntax (SEMANTICS §5c).

### Brackets (since 0.17)

A bracket suffix applies to any postfix chain — a bare name, a dotted navigation,
a free-function call, an outer reference, a binding, a required value, and the
result of a prior bracket or navigation (`refs(company)[0].name`,
`jobs[pay > 2][0]`) — but not to a literal (`true[0]` is `… is a literal, not a
collection`). What is inside decides the form, **syntactically**:

| Written | Means | |
| --- | --- | --- |
| `x["name"]`, one string literal and nothing else | the **key lookup** | since 0.32, below; its own node, not sugar |
| `` x[`…`] ``, one template literal and nothing else | a parse error | **reserved** for the computed key (since 0.32, below) |
| `x[n]`, `n` an integer literal or a `${…}` binding | `x first { offset n }` | positional; out of range is absent; a binding must evaluate to a non-negative integer, else the `offset` eval error |
| `x[n]!` | `(x first { offset n })!` | required positional |
| `x[p]`, anything else | `x first { where p }` | the first match or absent; `p` is a full `where` tree (consumer tests, `!`, groups), read in the rows' scope with `^` the enclosing row — exactly the block it desugars to |
| `x[p]!` | `(x single { where p })!` | exactly one match: many is the `single` eval error, none the required error |

A negative literal (`x[-1]`) is a parse error (`negative indices are not
supported`), and so is a non-integer one (`x[1.5]`: `an index is a non-negative
integer literal or a binding`). Every positional and predicate bracket
desugars in the parser to the directive it means (AST.md §2): there is no
bracket node for them, `print` writes the directive, and the directive's span
covers the sugar as written.

**The key lookup** (since 0.32). A bracket whose **whole content is one string
literal** — either quote style, the escapes of §1 decoded — is a key lookup:

```
$it["my-property"]            the hyphenated property of the current row
meta["created-by"].name       navigate on from it
prefs["theme"]                the same as prefs.theme
entries(prefs)["theme"]       the entry whose key is "theme"
rows["r2"]                    the row whose $key is "r2"
x["k"]!                       required
x["k"] { name }               a block over what the key refers to
```

The form is decided by the syntax alone and the meaning by the **receiver's
value**, at run time (SEMANTICS §27): over one object it is the member with
that name — exactly what `.name` reads, so `prefs["theme"]` is `prefs.theme`,
and it is how a name that is not an identifier is written (`my-property` is a
subtraction; a keyword or a literal word is not a name) — and over a collection
it is the first row whose `$key` is the string. Every other bracket keeps its
meaning: `x["a" == "a"]`, `x[name == "k"]`, `x[0]`, `x[${binding}]`, and a bound
string (`x[${s}]` is positional; a binding is never source text, §1). Through
0.31 a lone string in a bracket was the predicate bracket over an always-true
`where` (`x first { where "k" }`, the first row).

It is a **postfix suffix** and a **navigation step**: it chains with every
other suffix (`a["b"]["c"]`, `a["b"].c`, `a.b["c"]`, `a["k"][0]`, `a[0]["k"]`,
`refs(x)["k"]`, `@addr["k"]`), takes the postfix `!` and `?` (`x["k"]!` is the
generic required value — an eval error when the lookup is absent — not the
predicate bracket's `single`), and stands wherever `.name` does, a receiver
included (§5): `prefs["theme"] { name }`, `where $it["line-items"] exists { qty
> 1 }`, `follow $it["next-steps"]`, `x["k"] count`, `x["k"] first`. It is **not
a directive**, so the 0.26 merge below never applies to it: a block after it is
an ordinary block over the value the key refers to, shaped by that value's
cardinality (SEMANTICS §3) — one record over an object, a list over a list,
`[]` over an absent one — exactly as a block after `x.k` is. **Alone, a chain
that ends in a key lookup is a whole query** (since 0.33, §2): `x["k"]` is
`x["k"] { }`, that same ordinary block left empty — the one place a lookup
stands for a block; in every value position `x["k"]` stays the value. Like every bracket it
does not apply to a literal (`"abc"["k"]` is `… is a literal, not a collection`).
The AST node is `lookup` (AST.md); `print` writes `recv["name"]`.

**The computed key is reserved** (since 0.32). A bracket whose whole content is
one **template literal** — `` x[`${name}`] ``, `` x[`k`] `` — is the parse error
`` a template-literal key (`x[`…`]`) is reserved for computed keys … a literal
key is written with quotes: `x["name"]` ``. It is the spelling kept for a key
computed from the row, and refusing it now means that giving it that meaning
later changes no query that runs today (through 0.31 it was the always-true
predicate, like the lone string). A template literal that is not alone in the
bracket is an ordinary predicate operand (`` x[`a` == name] ``). [`key-lookup`]

**A projection block over a lookup is the lookup's projection** (since 0.26).
`jobs[0] { name }` ≡ `jobs first { name offset 0 }`, `jobs[p] { name, pay }` ≡
`jobs first { name, pay where p }`, `jobs[0] { }` ≡ `jobs[0]`: a block that
holds nothing but a projection (`select`, with or without `values`), written
over a `collect`/`first`/`single` directive whose own block projects nothing,
merges into that directive — the items read the very rows the inner block
filtered, at the same depth, so the two spellings are one tree. The merge is
refused, and the two directives stay (`jobs first { offset 0 } collect { … }`),
when the outer block carries any clause of its own (those run **after** the
pick: `jobs[0] { name where pay > 2 }` is the first job, kept only if it pays),
when the inner directive is `distinct` (it compares whole rows; the merged form
would compare projections), or when an outer alias would shadow a bare name the
inner `where` reads (`jobs[pay > 2] { pay: employer }`; a self-projection
`pay: pay` shadows nothing). A consequence of the merge: `jobs[0] { name }` over
a row with no jobs is **absent** (`first` of none), where the two-directive tree
of 0.25 yielded `[]` (a `collect` over an absent receiver, SEMANTICS §3).
[`directive-sugar`]

### Value-position directives (since 0.17)

`recv first { … }`, `recv single { … }` and `recv collect { … }` — and the
implicit forms `recv { … }` / `recv distinct { … }` (since 0.20) — may stand
where a value stands — as the receiver of a navigation (`jobs first { }.pay`), an
operand (`jobs first { }.pay > 2`), a required value (`jobs single { }!`), a
function argument (`size(children { is checked })`) — and may themselves be
navigated or bracketed further. This is how the canonical
printer writes a bracket chain back (`jobs[0].pay` prints as
`jobs first { offset 0 }.pay`). **`recv count { … }` is a value too since 0.24**
— the number of rows the block yields (`n: jobs count { }`, `jobs count { } > 2`,
`$rows count { where checked }` at a group scope) — while `exists`/`none` stay
predicates with no value form. In `where` the rules of §3 are unchanged: `count
{ … }` is the consumer test (with its optional `<relop> N`), and a value-position
directive is a scalar operand only with a continuation. [`sugar`, `ast`,
`group-by`]

## 5. Receivers

A receiver (the left side of a consumer directive, or a `follow` destination)
is deliberately narrower than an expression:

```
receiver = binding
         | [ scoperef ] ident [ "(" args ")" ] { step }
         | "(" expr "," [ expr { "," expr } [ "," ] ] ")"     ; a list expression (0.20)
         | "[" [ expr { "," expr } [ "," ] ] "]"              ; a list literal (0.35)
         | deref { step }                                      ; a dereference, navigated (0.31)
step     = "." ident | keylookup                               ; a key lookup is a navigation step (0.32)
```

That is: a binding; a dotted navigation whose head is a bare name, an outer
reference (`^people`, `^^root.rel`, `0^people`, `0^$it.docs`), or a
free-function call (`entries(prefs)`); a list expression (`(mom, dad) { name }`, §4) or a list literal (`[mom, dad] { name }`, since 0.35); or
a dereference, optionally navigated (`@jobs { … }`, `@"/a.md".leads count { … }`,
`follow @next`, §4; since 0.31). A **key lookup** is a navigation step in any of
them (since 0.32): `prefs["theme"] { c }`, `$it["line-items"] count { }`,
`entries(prefs)["theme"] { c }`, `@addr["leads"] { name }`, `follow
$it["next-steps"]`. Method calls, operators, and the literal words `true`/`false`/`null` are not
receivers. A directive is recognized when the receiver is immediately followed
by `{`, `distinct {`, or a consumer word — with `{` / `distinct {` after it, or
alone (since 0.26 the omitted block is the empty block: `jobs first`, `jobs
count distinct`); otherwise the tokens are re-read as an ordinary expression.
The one place a bare consumer word is not read as a directive is the clause
form's top-level `from` expression, where `from people count` keeps the
whole-query hint (`` unexpected `count` after `from` — a whole-query consumer is
written `<collection> count { … }` ``): a count is never a source. A dangling `.` in a receiver or a value
is the same parse error (`expected a property name after '.'`).
[`consumers`, `outer-refs`, `entries`, `errors-parse`]

## 6. Error stages

Every failure is an `OqxError` with a `stage`:

- `lex` — an unexpected character, an unterminated string, an unterminated
  template literal or interpolation (since 0.21), or a malformed number.
- `parse` — everything the grammar above rejects, including clause order,
  a whole-query bare consumer followed by anything (`people count > 1`),
  duplicates, missing `where`, projection naming (unnamed and duplicate items),
  a comma after a where-first predicate, misplaced lifts, alias cycles and
  forward references, a `depth` clause outside a destination block or out of
  range, a `frontier` clause in a body without a `follow`, an unclosed list expression or list literal,
  an empty `${}` interpolation or one holding more than one expression (since
  0.21), chained comparisons, a top-level
  `limit ^n`, an absolute reference to a scope that does not enclose the
  block (`scope N does not enclose this block …`), `count` comparisons, a
  negative or fractional index, a bare `first`/`single` in `where`, and (since
  0.24) the grouping errors of §3/§4: an unaliased expression key, a duplicate
  key, `having` without `group by`, `distinct` with `group by`, a key named
  `count` without a `select`, a reduction that reads the post-group `$rows` from
  a pre-group clause (§4 "Reductions" — the staging error), `count()` with no
  collection, a wrong reduction arity; and (since 0.25) the `flatten` errors of
  §3: an expression with no `as`, a duplicate name, a reserved, literal or
  `$`-name after `as`; and (since 0.31) the dereference errors of §4: a
  detached `@`, an `@` with no operand, a number, literal word or keyword as
  its operand, `@name(args)`; and (since 0.32) the reserved template-literal
  key `` x[`…`] `` of §4. **Retired in 0.29** with the aggregate category: a bare
  row field at the group scope (now its per-row list), an aggregate outside the
  post-group clauses or in an ungrouped body, a nested aggregate, `distinct` on
  `any`/`all`, and an aggregate in a `flatten`.
- `eval` — unknown functions/methods, `single` matching several rows, a required
  value that is absent (`` `x!` is absent ``), an invalid `limit`/`offset` value
  (including a bracket index binding), a scalar in row position (`` `s` is a string ("abc"), not a
  collection or an object ``, SEMANTICS §3), a list, record or range interpolated
  into a template literal (`cannot interpolate …`, SEMANTICS §7b; since 0.21),
  `sum`/`avg` over a present non-number (`cannot sum …`, SEMANTICS §24; since
  0.24), a dereference `@` under a data context that offers no resolver
  (SEMANTICS §26; since 0.31).

Messages carry a `(at offset N)` suffix for lex/parse errors; `N` counts
Unicode code points over the raw source, the unit of every AST span (AST.md
§3). Fixtures assert only on stable fragments, never on offsets or whole
messages. A fourth stage, `print`, is raised by the canonical printer when a
tree holds a binding (AST.md §6); no fixture expects it.
[`errors-lex`, `errors-parse`, `errors-eval`]
