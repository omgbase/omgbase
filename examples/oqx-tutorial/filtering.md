<!-- recital include: ../_fragments/attached-alchemy.md -->

# OQX tutorial · 1. Filtering: the target and `where`

OQX is omgbase's one query language. Every query names a **target** to draw rows
from — the collection that heads the query — and, in the braces after it,
usually a **filter** that keeps some of them:

```
<target> { <filter> }
```

A predicate that leads the body needs no `where` — the keyword is implied when
the first thing in the braces is a comparison, a call, an `in`, a `not` … (the
long form `<target> { where <filter> }` is read too, and `where` is written out
once a projection comes first; see [shaping-results.md](./shaping-results.md)).

`omg query` runs a query (`omg q` is the short alias). In human output each hit
prints as `<id>  <locator>` — a stable id paired with a readable locator. (Ids
are minted per ingest, so yours will differ from the ones shown.)

> Every block on this page is run for real against the alchemy corpus — twenty
> interlinked notes on substances, processes, practitioners, texts, lab
> work and two timeline milestones. See [getting-started.md](../getting-started.md) for what that corpus is.

## Filter on frontmatter

A document's YAML frontmatter keys (`type:`, `layer:`, `era:`, `tags:` …) are
just fields you filter on. The five substances:

```console
$ omg query 'docs { type == "substance" }'
d_0vsapzt  /substances/mercury.md
d_1rren8z  /substances/philosophers-stone.md
d_prj3j7a  /substances/prima-materia.md
d_h73rhv8  /substances/salt.md
d_5zmf9f7  /substances/sulphur.md
```

Hits come back in path order unless you ask for another (see
[shaping-results.md](./shaping-results.md)).

## Numbers compare as numbers

The practitioners carry an `era:` year. Comparisons are numeric, not textual —
so `> 1600` finds the one modern practitioner rather than mis-sorting by digits:

```console
$ omg query 'docs { type == "practitioner" and era > 1600 }'
d_rw4ygr0  /practitioners/newton.md
$ omg query 'docs { era < 1000 }'
d_nzb61j9  /practitioners/jabir-ibn-hayyan.md
d_9px29y1  /practitioners/maria-prophetissa.md
d_wc1napn  /texts/emerald-tablet.md
```

## Ranges

A Ruby-style range tests membership in an interval. `lo..hi` includes both ends;
`lo...hi` (three dots) excludes the high end. So the eras from Jabir (800)
through Newton (1680), inclusive:

```console
$ omg query 'docs { era in 800..1680 }'
d_nzb61j9  /practitioners/jabir-ibn-hayyan.md
d_rw4ygr0  /practitioners/newton.md
d_t5nvj1g  /practitioners/paracelsus.md
d_wc1napn  /texts/emerald-tablet.md
d_f7w5k26  /texts/mutus-liber.md
```

Make the high end exclusive with `...` and Newton (exactly 1680) drops out:

```console
$ omg query 'docs { era in 800...1680 }'
d_nzb61j9  /practitioners/jabir-ibn-hayyan.md
d_t5nvj1g  /practitioners/paracelsus.md
d_wc1napn  /texts/emerald-tablet.md
d_f7w5k26  /texts/mutus-liber.md
```

Either end may be omitted for an open-ended range — `1600..` is "1600 and up",
`..300` is "up to and including 300":

```console
$ omg query 'docs { era in 1600.. }'
d_rw4ygr0  /practitioners/newton.md
d_f7w5k26  /texts/mutus-liber.md
$ omg query 'docs { era in ..300 }'
d_9px29y1  /practitioners/maria-prophetissa.md
```

Ranges order by the same rule as `<`/`<=`, so they work over ISO-8601 date
strings too — `where published in "2026-01-01".."2026-03-31"` selects a quarter.

## A frontmatter value can be a range

The range can also live in the document. A frontmatter value written as a range
— `window: 2026-01-01..2026-01-31`, `stage_range: 1..4` — is stored as text;
wrap it in `range(...)` to read it as an interval and ask which document's range
**contains** a point. The two lab notes carry a monthly `window`:

```console
$ omg query 'docs { "2026-01-15" in range(window) }'
d_labjan1  /lab/2026-01-notes.md
$ omg query 'docs { "2026-02-10" in range(window) }'
d_labfeb1  /lab/2026-02-notes.md
```

It reads as "is this date inside the note's window". Numeric range values work
the same — magnum-opus records `stage_range: 1..4`, so stage 2 is inside it but
stage 5 is past the end:

```console
$ omg query 'docs { 2 in range(stage_range) }'
d_magnop1  /processes/magnum-opus.md
$ omg query 'docs { 5 in range(stage_range) }'
```

`range(...)` is the explicit opt-in: a bare `window` is just its string, so a
value that only looks rangey (`version: "1..4"`) keeps string behavior until you
ask for a range.

## Booleans, and absence

A bare field name is a boolean test; `not` negates it (`!` is accepted too; a
bare name standing alone in the braces would project instead — filter on it with
`is verified` or `where verified`). A **missing** key counts as false, so `not
verified` returns both the documents that set `verified: false` and those that
never mention it:

```console
$ omg query 'docs { not verified }'
d_m67jwv8  /processes/magnum-opus.md
d_1rren8z  /substances/philosophers-stone.md
d_prj3j7a  /substances/prima-materia.md
d_f7w5k26  /texts/mutus-liber.md
d_3n5zn8a  /timeline/review.md
```

## Combine terms

`and`, `or`, and `not` compose the usual way, with `( … )` for grouping. The
symbols `&&`, `||`, `!` are accepted as exact synonyms; the words are the
canonical spelling (and what the engine prints a query back as):

```console
$ omg query 'docs { type == "practitioner" and tradition == "western" and era > 1600 }'
d_rw4ygr0  /practitioners/newton.md
$ omg query 'docs { type == "practitioner" and (tradition == "islamic" or tradition == "alexandrian") }'
d_nzb61j9  /practitioners/jabir-ibn-hayyan.md
d_9px29y1  /practitioners/maria-prophetissa.md
```

## Match on the path

`_path` is the first **engine field** on this page — the underscore rule from
[getting-started](../getting-started.md#one-naming-rule-everywhere): a bare name
is a key you authored, a `_` name is a fact the engine holds about the row. It
is the document's `/`-rooted path (a `path:` key of your own would be the bare
`path`), with the usual string methods:

```console
$ omg query 'docs { _path.startsWith("/practitioners/") }'
d_nzb61j9  /practitioners/jabir-ibn-hayyan.md
d_9px29y1  /practitioners/maria-prophetissa.md
d_rw4ygr0  /practitioners/newton.md
d_t5nvj1g  /practitioners/paracelsus.md
```

Paths on the query surface are **`/`-rooted** — the form a reference is written
in (`[x](/timeline/kickoff.md)`, `before: [/timeline/kickoff.md]`): every path a
query returns starts with `/`, and `_path` is that form. Inputs are forgiving —
a string literal compared with `_path` by `==`/`!=` or passed to its
`startsWith(…)` is rooted before the comparison, so both spellings match:

```console
$ omg query 'docs { _path == "/timeline/kickoff.md" }'
d_q3f4m8t  /timeline/kickoff.md
$ omg query 'docs { _path == "timeline/kickoff.md" }'
d_q3f4m8t  /timeline/kickoff.md
```

Write the rooted form; it is also what a frontmatter reference holds, so the two
compare directly (see [sugar.md](./sugar.md) for `refs()` and
`^_path in list(before)`).

## Lists and membership: `in`, `[…]` and `(…)`

`x in y` asks whether `x` is an **element** of the collection `y`. A field that
holds a single value counts as a one-element list, so the same test works
however a document wrote it. Mercury writes `tags: substance` (a scalar); the
other substances write a list:

```console
$ omg query 'docs { "substance" in tags }'
d_8khm323  /substances/mercury.md
d_n6bxr8g  /substances/philosophers-stone.md
d_ysx2n78  /substances/prima-materia.md
d_ejk8ee5  /substances/salt.md
d_wsaq0n6  /substances/sulphur.md
```

The same holds for **inline fields** — the `key:: value` lines in a document's
body. Only calcination declares `element:: fire`:

```console
$ omg query 'docs { "fire" in element }'
d_vszdsqx  /processes/calcination.md
```

`in` never looks *inside* a string: `"nigr" in stage` asks whether `stage` *is*
`"nigr"`. For a substring or a pattern, say so with `.contains()` or `~`:

```console
$ omg query 'docs { "nigr" in stage }'
  no hits
$ omg query 'docs { stage ~ "^nigr" }'
d_vszdsqx  /processes/calcination.md
d_ttazv6g  /processes/dissolution.md
```

To test against several values, write them as a **list literal** in brackets.
One value in brackets is still a list:

```console
$ omg query 'docs { stage in ["nigredo", "rubedo"] }'
d_vszdsqx  /processes/calcination.md
d_wjzgbqn  /processes/coagulation.md
d_ttazv6g  /processes/dissolution.md
$ omg query 'docs { stage in ["rubedo"] }'
d_wjzgbqn  /processes/coagulation.md
```

A **list expression** in parentheses joins collections instead: each term is
treated as a list and the lists are concatenated. `(tags, tradition)` is one
list of a practitioner's tags followed by their tradition, so a single `in`
searches both fields:

```console
$ omg query 'docs { select t: (tags, tradition) where _path == "/practitioners/jabir-ibn-hayyan.md" }' --jsonl
{"_id":"d_1y71jad","_path":"/practitioners/jabir-ibn-hayyan.md","t":["practitioner","theory","method","islamic"]}
$ omg query 'docs { "islamic" in (tags, tradition) }'
d_1y71jad  /practitioners/jabir-ibn-hayyan.md
d_fy37e2e  /texts/emerald-tablet.md
```

The two spellings differ when an element is itself a list. `[tags]` holds the
list as **one** element; `(tags,)` — the one-element list expression, the comma
is what makes it one — unpacks it, and turns mercury's scalar into a list:

```console
$ omg query 'docs { select one: (tags,), boxed: [tags] where _path in ["/substances/mercury.md", "/substances/salt.md"] }' --jsonl
{"_id":"d_8khm323","_path":"/substances/mercury.md","one":["substance"],"boxed":["substance"]}
{"_id":"d_ejk8ee5","_path":"/substances/salt.md","one":["substance","tria-prima"],"boxed":[["substance","tria-prima"]]}
$ omg query 'docs { "goal" in [tags] }'
  no hits
```

The last query compares `"goal"` with each element of `[tags]` — a whole list —
exactly as JavaScript's `[tags].includes("goal")` or Python's `"goal" in [tags]`
would. (`list(x)` is the function spelling of `(x,)`.)

Membership is about elements, not keys: to ask whether a record has a key, list
its keys with `keys()`:

```console
$ omg query 'docs { select k: keys(_frontmatter) where _path == "/substances/salt.md" }' --jsonl
{"_id":"d_ejk8ee5","_path":"/substances/salt.md","k":["element","layer","slug","tags","tradition","type","verified"]}
```

## `$it` — the current item itself

A list-valued property can be a subquery receiver: `_tags exists { … }` runs the
block once per **element**, and `$it` names that element. `_tags` is the engine's
list (the authored `tags` plus any body `#hashtags`, always a list), where a bare
`tags` reads the authored value as written — a string for mercury's
`tags: substance`, which a subquery refuses to iterate (`tags` is a string, not
a collection). So this is the element-wise spelling of `"tria-prima" in
tags`:

```console
$ omg query 'docs { _tags exists { $it == "tria-prima" } }'
d_h73rhv8  /substances/salt.md
d_5zmf9f7  /substances/sulphur.md
```

In a projection the same idea filters a list in place — each substance's tags
minus the `substance` tag itself (`$it values` makes it a plain array; a
scalar-authored `tags: substance` is one element of `_tags`, so mercury's list
empties):

```console
$ omg query 'docs { select tags: _tags { $it values where $it != "substance" } where type == "substance" }' --jsonl
{"_id":"d_0vsapzt","_path":"/substances/mercury.md","tags":[]}
{"_id":"d_1rren8z","_path":"/substances/philosophers-stone.md","tags":["goal","legendary"]}
{"_id":"d_prj3j7a","_path":"/substances/prima-materia.md","tags":["theory"]}
{"_id":"d_h73rhv8","_path":"/substances/salt.md","tags":["tria-prima"]}
{"_id":"d_5zmf9f7","_path":"/substances/sulphur.md","tags":["tria-prima"]}
```

## `entries()` — a record as rows, with `$key`

`entries(_frontmatter)` turns the whole authored frontmatter bag into a
collection of key/value entries (in key order); inside the block `$key` is the
key and `$it` the value. Salt's frontmatter as `{k, v}` rows — the list key
comes back as an array, exactly as a bare `tags` reads:

```console
$ omg query 'docs { select fm: entries(_frontmatter) { k: $key, v: $it } where _path == "/substances/salt.md" }' --jsonl
{"_id":"d_h73rhv8","_path":"/substances/salt.md","fm":[{"k":"element","v":"salt"},{"k":"layer","v":"canon"},{"k":"slug","v":"salt"},{"k":"tags","v":["substance","tria-prima"]},{"k":"tradition","v":"western"},{"k":"type","v":"substance"},{"k":"verified","v":true}]}
```

Keys are queryable too, so you can filter on a key you name at query time
(here it is the same set as `era > 1600`):

```console
$ omg query 'docs { entries(_frontmatter) exists { $key == "era" and $it > 1600 } }'
d_rw4ygr0  /practitioners/newton.md
d_f7w5k26  /texts/mutus-liber.md
```

`entries(_inline)` does the same for the body's `key:: value` fields (empty for
documents that have none), `entries(_data)` for the merged view of both, and
`entries(_attrs)` works on a block or node's attrs bag.

Next: **[targets.md](./targets.md)** — querying blocks and nodes, not just whole
documents.
