# The omgbase properties specification

A document's **properties** are the typed, indexed rows the engine derives
from three authored-or-computed sources — the document's **authored mapping**
(a Markdown document's YAML frontmatter fence; a YAML or JSON document's whole
top-level mapping, since 1.2), what is authored inline in a Markdown body
(`key:: value` fields and, since 2.1, **data fences** — `yaml data` / `json
data` code fences, §3.5), and engine-computed values stored under `_`-prefixed keys (`_title`, `_tags`
— since 2.0 the same names the surface reads them by, `spec/surface` §1.2) — and stores in the `properties` table (`spec/store` §3.1) so that
filters, projections and `docs_read` see one uniform surface. This directory
specifies the mapping from a document's bytes to those rows, and the two read
shapes built from them, so that more than one implementation produces the
same rows from the same document. It is owned by neither implementation.

| Implementation | Where | Role |
| --- | --- | --- |
| `@omgbase/core` (TypeScript, npm) | `packages/core/src/core/store/properties.ts`, the inline/computed parts of `core/ingest.ts`, `core/data-fences.ts` + `core/fences.ts` (`dataFence`, `fenceSource`; §3.5), `format/markdown.ts` (`projectNodes` inline fields, `computeProperties`), `format/yaml.ts` / `format/json.ts` (`extractMetadata`, the whole-document mapping), `graph/extract.ts` (`maskCode`) | **Reference.** Property decisions land here first. |
| `omgbase-properties` (Rust, crates.io) | `crates/omgbase-properties` | Conformance-first port: a pure library, block tree in, rows out. `omgbase-store` calls it in the commit transaction. |

The spec is two artifacts, versioned together by `VERSION`:

- this `README.md` — the sources, the value typing, the row shape, the read
  shapes, the YAML contract, the fixture contract;
- `cases/*.json` — the executable fixtures. **When prose and fixtures
  disagree, the fixtures win**, and the prose gets fixed.

The design rationale (why one table, why `card`, why the computed rows are `_`-keyed) is
`docs/properties-table.md`; this document is the as-built contract.

## Versioning

`VERSION` is `<major>.<minor>`. The `omgbase-properties` crate is
`<major>.<minor>.<patch>`, exactly as the other crates track their specs. A
change to which rows a document yields (a new source, a typing rule, a
computed intrinsic, the YAML resolution) bumps the minor; a change to the row
*shape* (a column's meaning, `prop_id`, the read shapes) bumps the major. A
fixture that pins existing behavior is neither. The reference lives inside
`@omgbase/core`, which has its own version line.

## The rule for changing the properties

**Fixture first, TypeScript (reference) second, Rust third.** Fixture
*inputs* (document sources) are authored by hand; each case's `expect` is
*generated* by the reference (§7) and reviewed as code. A divergence found by
the port is adjudicated by the prose here; when the prose is silent, write
the rule, and fix whichever implementation disagrees with it (§8 records the
reference oddities surfaced and the decisions taken).

## 1. Inputs and output

Input: a document as `spec/format` parses it — the block tree with ids
assigned (for Markdown, the `frontmatter` block, if any, split off; every body
block carrying its `block_id`) — plus the document's `doc_id` and its
**`format`**: `markdown`, `yaml` or `json` (`spec/store` `docs.format`, decided
by the path's extension — `.md`; `.yaml`/`.yml`; `.json`). A Markdown document
yields rows from all three sources (§3.1–§3.3); a YAML or JSON document yields
rows from its whole-document mapping alone (§3.4, since 1.2): no inline rows
(there is no `key:: value` syntax) and no computed rows. The row shape, the
typing, the flattening and the read shapes are the same for every format.

Output: the document's **property rows**, in no particular order (the table
has no sequence; §7 sorts for comparison), each

```text
PropertyRow
  prop_id     "p_" + first 12 hex chars of sha256(doc_id + "|" + source + "|" + key + "|" + ord)
  block_id    the authoring block's id for inline rows (the field's block, or the data fence); null for frontmatter and computed
  source      frontmatter | inline | computed
  key         dotted, flattened key ("layer", "meta.owner"); computed keys carry "_" ("_title")
  card        scalar | list — the authored shape (§2.3)
  ord         position within a multi-value key, from 0; 0 for a scalar
  type        string | number | bool | null | json
  val_text    the string, for type string; else null
  val_num     the number, for type number; else null
  val_bool    1 or 0, for type bool; else null
  val_json    JSON text: the escape-hatch value for type json, or the range
              side channel for a range-shaped string (§2.2); else null
```

plus the two read shapes of §5. `prop_id` is deterministic: a row is
identified by its document, source, key and ordinal, so the same document
yields the same ids. Two rows with the same `(source, key, ord)` collide on
`prop_id`; the reference writes `INSERT OR REPLACE`, so **the later row wins**
(§8).

## 2. Values

### 2.1 Typing a scalar (`typed_value`)

Given a JSON-shaped value as the YAML parser (§4) or the inline coercion
(§3.2) produced it:

| Value | `type` | columns |
| --- | --- | --- |
| null (YAML `null`, `~`, empty) | `null` | all `null` |
| boolean | `bool` | `val_bool` 1/0 |
| number (finite or not, §8) | `number` | `val_num` |
| string that is **range-shaped** (§2.2) | `string` | `val_text` = the string verbatim, `val_json` = the range object |
| any other string | `string` | `val_text` |
| object or array that resisted flattening (§2.3) | `json` | `val_json` = the value as JSON |

`val_json` text is JSON with object keys in the parser's order and numbers
in JavaScript `Number.prototype.toString` form (`1`, not `1.0`; `1e+21`);
runners compare it as parsed JSON, so a port need not reproduce the bytes.

### 2.2 Range-shaped strings (`detect_range`)

A string is range-shaped when it matches `^(.*?)(\.\.\.?)(.*)$` with the
operator a **maximal** run of exactly two or three dots (the left part must
not end in `.`, the right part must not start with `.` — so `1....5` is not a
range and `3.14` has no operator), at least one of the two bounds non-empty,
and the non-empty bounds all in **one** domain:

- **numeric**: `^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$` — bounds become numbers;
- **ISO date/datetime**: `^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$`
  — bounds stay strings (they order lexically = chronologically).

The side channel is `{"__range": true, "lo": <bound|null>, "hi": <bound|null>,
"exclusiveEnd": <three dots>}`. The row stays `type = string` with the
verbatim text, so equality, display and FTS are a string's; the range is
opt-in at query time (`range(prop)`). `a..z`, `1..2026-01-01`, `../foo`,
`..` are not ranges; `1.5...` is (open-ended, exclusive — the left bound
does not end in `.`). Quoting does not defeat detection: `f: "1..5"` gets
the side channel too (`yaml::quoted-scalars-are-strings`). `\d` is ASCII.

### 2.3 Flattening a frontmatter object (`flatten_frontmatter`)

Walk the parsed mapping's entries in parser order, with the dotted `key`
prefix so far (`""` at the top; a nested key is `prefix + "." + k`, so
`meta: {owner: alice}` yields key `meta.owner`, indistinguishable from an
authored `meta.owner: alice` — §8):

- a **mapping** value recurses (its own key emits nothing; an **empty
  mapping emits no rows**);
- an **array** whose elements are all scalars (no mapping, no array among
  them) emits one row per element, `card = list`, `ord` = the index, typed
  per §2.1; an **empty array emits no rows**;
- any **other array** (containing a mapping or an array) emits **one** row,
  `card = list`, `ord = 0`, `type = json`, `val_json` = the whole array;
- a **scalar** emits one row, `card = scalar`, `ord = 0`, typed per §2.1.

Keys are the parser's string keys (§4: a non-string YAML key is stringified;
a `null` key is `""`). Keys are not trimmed or case-folded.

### 2.4 Computed values (`flatten_computed`)

Given the computed object (§3.3): an array value emits `card = list` rows
per element (`ord` = index); anything else one `card = scalar` row. Keys are
stored as given — the computed object's own keys are `_`-prefixed (2.0), and
an AUTHORED key is stored verbatim whatever it begins with, `$` and `_`
included (§2.1).

## 3. Sources

### 3.1 Frontmatter (`source = frontmatter`, `block_id = null`)

The document's frontmatter is the `frontmatter` block of the `spec/format`
tree — the leading `---` fence — and nothing else: a document whose first
block is not `frontmatter` has no frontmatter rows, whatever else its bytes
resemble (§8: the reference also regex-scanned the raw source). Its YAML text
is the block's `raw` with the first line (the opening `---`) and the last
line (the closing `---`, with any trailing whitespace) removed; line endings
may be `\n` or `\r\n`.

Parse that text as YAML per §4. If parsing fails, or the result is not a
mapping (a scalar, a sequence, `null`/empty), the document has **no
frontmatter rows** — frontmatter is queryable metadata, not load-bearing.
Otherwise flatten per §2.3.

### 3.2 Inline fields (`source = inline`, `block_id` = the authoring block)

Walk every body block in pre-order. A `code_fence` block is never scanned
for fields (one that is a data fence contributes rows by §3.5 instead). For
any other block, scan `mask_code(own(raw))`, where **`own(raw)`** is the
block's `raw` with the span of every **direct child** (`child.span.start −
block.span.start` … `child.span.end − block.span.start`, `spec/format` §1)
replaced by spaces of the same length (line endings kept, as `mask_code`
keeps them; `graph/extract.ts` `ownText`) — a container's own text is its
raw minus its children, so every byte of the document belongs to exactly
one block's own text and a field is found by the **innermost** block that
contains it (since 1.1; §8). Block spans are not persisted; an engine
carries them from the parse to the commit. `mask_code` replaces fenced code blocks and
inline code spans by spaces of the same length (`graph/extract.ts` `maskCode`: a fence is ` ``` `/`~~~` of ≥ 3
after any run of spaces and tabs, closed by the same character at ≥ the same
length; a backtick fence whose info string contains a backtick is not a
fence; then code spans of *n* backticks closed by exactly *n*) — with two
regular expressions, in this order, **case-insensitive over ASCII letters
only** (`[a-z]` under the flag means `[A-Za-z]`; a port must not let Unicode
case folding admit `ſ` or `K`), all matches:

1. **Bracketed form**: `[[(]([a-z][a-z0-9_]*)::[ \t]*([^\]\n)]*?)[ \t]*[\])]`
   — `[key:: value]` or `(key:: value)` anywhere in prose; the value runs to
   the closer, trimmed of spaces and tabs; the opener and closer need not
   match.
2. **Line form**:
   `^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?([a-z][a-z0-9_]*)::[ \t]*([^\n]*?)[ \t]*$`
   with multiline anchors — a key at the start of a line (after spaces/tabs,
   and optionally after a list marker `-`/`*`/`+`/`1.`/`1)` and a task
   checkbox, so `- job:: x` and `- [ ] due:: friday` are fields of the item;
   since 1.1), the value to the end of the line, trimmed. A bracketed field
   on its own line is not also a line-form match because `[`/`(` is not
   `[a-z]`.

Each match is one **occurrence** `(key, value, block_id)`, where `key` is
the captured name **as written** (case preserved; the `i` flag only widens
the match) and `block_id` is the id of the block being scanned. Occurrences
are collected in scan order: block pre-order, then within a block all
bracketed matches in position order, then all line-form matches in position
order.

**Containers.** A `list`'s or `blockquote`'s `raw` contains its children's
raws (`spec/format` §3), but `own(raw)` blanks them, so a field inside a
nested block is found once, by the innermost block: `- a\n  job:: x` yields
one `inline` row anchored to the item (or to the item's paragraph child when
the item has children — whichever block's own text holds the line); `- job::
x` yields one row anchored to the item (the marker is allowed by the line
form); `> job:: x` yields one row anchored to the nested paragraph, whose
own `raw` starts at content (`spec/format` §1 inv. 7); `See [k:: v]` inside a
blockquote yields one. A code fence inside a blockquote is masked not by the
fence rule (the `> ` prefix defeats it) but by the code-span rule — three
backticks closed by three
(`inline::fenced-code-inside-blockquote-masked-as-a-code-span`). Before 1.1
containers re-counted their children's fields and a marker-line field never
matched (§8).

**Card and ord.** Count occurrences per `key` across the document. A key
with exactly one occurrence yields a `card = scalar` row, `ord = 0`; a key
with several yields `card = list` rows, `ord` = 0, 1, … in occurrence order.
(A frontmatter row for the same bare key does not change `card`; the
authored-union multiplicity is a query-time gate.) In a document that holds
data fences the count runs over the **inline sequence** of §3.5 — the field
occurrences and the fences' rows together — which is this rule exactly when
there is no data fence.

**Value coercion** (`typed_inline_value`): trim the captured value with the
JavaScript trim set (`spec/format` §4.1 step 4). `true`/`false` (exact,
lower-case) → `bool`. Otherwise, if the string is non-empty and is a
**JavaScript numeric string** that converts to a finite number → `number`
with that value: an optional sign, then a decimal literal (`12`, `1.5`,
`.5`, `5.`, `1e3`, `1E-2`), or — unsigned — a `0x`/`0X` hex, `0o`/`0O`
octal or `0b`/`0B` binary integer; `Infinity` is not finite; `1_000`, `12px`,
`NaN`, `0x` alone are not numeric. Otherwise `string`, and range detection
§2.2 does **not** apply to inline values (§8).

### 3.3 Computed (`source = computed`, `block_id = null`)

The Markdown adapter computes, over the body blocks:

- **`_title`**: the `text` (visible text, `spec/format` §4.1) of the first
  block in **pre-order** with `type = heading` and `attrs.level = 1` whose
  trimmed text is non-empty — nested headings (inside a blockquote or a list
  item) count, in document order. Absent when there is none. A scalar row.
- **`_tags`**: walking blocks in pre-order, skipping `heading` and
  `code_fence` blocks (but **not** skipping containers, nor
  `html_block`/`opaque`), collect every match of
  `(?:^|\s)#([a-zA-Z][\w/-]*)` over the block's **tag text** (`^` is the
  start of the text, `\s` the JavaScript whitespace set, `\w` ASCII
  `[A-Za-z0-9_]`), keeping the first occurrence of each distinct tag in
  encounter order. Absent when empty; otherwise a list.

  The **tag text** of a block is its `raw` (not `text`, not code-masked)
  **with the span of every `heading` and `code_fence` block nested inside
  it, at any depth, replaced by spaces of the same length** (line endings
  kept, as `own(raw)` of §3.2 blanks a child: the nested block sits at
  `nested.span.start − block.span.start` … `nested.span.end −
  block.span.start`). A container's `raw` includes its children's, and
  this is what keeps the two skipped kinds skipped wherever they sit:
  **a heading or a code fence nested in a list item or a blockquote is not
  scanned for hashtags, exactly as a top-level one is not** (2.2). For a
  fence that means the whole block — the info string, so the `#<name>` of a
  named fence (```` ```liquid template #packages ````, ```` ```yaml data
  #rec ````) is never a tag, and the contents, so a `#word` in nested code
  is not one either; an indented code block is a `code_fence` too. Prose in
  the same container, before and after the nested block, is scanned as
  ever, and an inline code span is not a block: a tag inside one still
  counts when whitespace precedes it (§8). A block with no nested heading
  or fence has its `raw` as its tag text, so nothing else changes. Only the
  scan's view changes: the stored `raw` of every block is as before
  (`computed::tags-named-fence-in-list-item`, `::tags-named-fence-in-blockquote`,
  `::tags-named-fence-in-nested-list`, `::tags-fence-in-list-in-blockquote`,
  `::tags-hash-word-in-nested-code`, `::tags-nested-indented-code`,
  `::tags-nested-heading-skipped`, `::tags-top-level-named-fence`,
  `::tags-inline-code-in-a-container-still-counts`).

  `_tags` is written at ingest: a document ingested before 2.2 keeps the
  tags it had until it is next ingested (§6).

Nothing else is computed in this version, and **only the Markdown adapter
computes**: a `yaml` or `json` document has no computed rows (§3.4).

### 3.4 Whole-document mappings (1.2): `format = yaml` and `format = json`

For a document whose `format` is `yaml` or `json`, the document's **authored
mapping is the whole document's top-level mapping**, and it produces property
rows with **`source = frontmatter`**, `block_id = null` — the same source a
Markdown fence uses, because it is the same thing: the authored key/value
mapping of the document. For these formats "frontmatter" names the document's
top-level mapping; every reader of the frontmatter source (`docs_read`'s
`properties.frontmatter`, the `data` and `frontmatter` handles, bare property
keys, `entries(frontmatter)`, the pushdown over `properties` rows) applies
unchanged. There is no fourth `source` value: the `properties` table's CHECK
constraint admits exactly `frontmatter | inline | computed` (`spec/store`
`schema.sql`), and a new value would be a schema major for a distinction no
reader needs.

- **YAML**: the bytes of the whole file are a YAML **stream**; the mapping is
  the stream's **first document**, parsed per §4 — the same YAML 1.2 core
  schema, anchors and aliases resolving, merge keys not. A stream with more
  than one document yields the first document's mapping and ignores the rest
  (a Markdown fence refuses a stream, §4 "Failures"; a whole file may be one).
  Explicit `---` start and `...` end markers around that first document are
  delimiters, not content. If the first document fails to parse (any syntax
  error, a duplicate key, tab indentation), or its root is not a mapping (a
  sequence, a scalar, a comment-only or empty file whose content node is
  null), the document has **no frontmatter rows** — exactly as a malformed
  fence yields none. A lenient parser that recovers a mapping from a document
  with errors must not be followed: an error is a failed parse (§8).
- **JSON**: the whole file is one JSON text; the mapping is its **root
  object**. A root that is not an object (an array, a scalar), a parse error
  (a trailing comma, a comment, a leading BOM — JSON has none of these) or an
  empty file yields **no frontmatter rows**. JSON values map as §2.1 maps the
  YAML parser's: a number is `number` (`1.0` is 1; integers beyond 2⁵³ round
  to the nearest double, as in YAML — §4 "Int"), `true`/`false` → `bool`,
  `null` → `null`, a string → `string` (range-shaped strings get the §2.2
  side channel), an object recurses and an array follows the list rule. A key
  repeated in one object keeps the **last** value (§8).
- **Flattening** is §2.3 verbatim — dotted keys for nested mappings, `card =
  list` rows per scalar element with `ord` = the index, the `json` escape
  hatch for an array holding a mapping or an array, empty containers emit
  nothing — and `prop_id` is derived as §1 derives it.
- **No inline rows**: the formats have no `key:: value` syntax; the body
  blocks (`yaml:mapping_entry`, `json:property`, …) are not scanned.
- **No computed rows**: the computed source derives facts from a Markdown
  body's prose — the first H1, the hashtags — and a mapping has no prose. The
  document's `title` and `tags` keys are authored keys like any other
  (`data.title`, `data.tags`; the surface's bare `tags` reads the authored
  list through its union rule, `spec/surface` §1.2; the surface's bare
  `title` is the computed title and is absent, as it is for a Markdown
  document without an H1). The file's basename is **not** a title: it is
  `path`, not content, and a fallback for one format only would make `title`
  mean two things (Decisions).
- **Writing**: the rows are produced on every path that ingests the document
  — a filesystem observation and an API write (`create`, `set content`) alike,
  `spec/store` §5.4. The frontmatter **effects** (`set`/`unset
  frontmatter.<key>`, `create { frontmatter }`) are Markdown's: on a `yaml`
  or `json` document they are refused with `type_mismatch` (`spec/surface`
  Decisions 2026-10-17; the mapping is edited with `set content`) until a
  later round teaches them these formats.

### 3.5 Data fences (2.1): `source = inline`, `block_id` = the fence

A **data fence** is a `code_fence` block of a Markdown document that holds
authored structured data, and **its contents are properties of the
document** — a visible way to author properties, as frontmatter and inline
fields are. The role is explicit: a `code_fence` is a data fence when its
`attrs.lang` (`spec/format` §3: the info string's first word) is exactly
`yaml` or `json` **and** its `attrs.info` (the rest) is exactly

- `data` — an **unnamed** data fence, or
- `data #<name>` — one space, `#`, a name in the grammar
  `[A-Za-z_][A-Za-z0-9_-]*` — a **named** data fence.

````markdown
```yaml data #employee_record
company: abc corp
start: 2021
```

```json data
{ "team": "platform", "tags": ["a", "b"] }
```
````

Nothing else is one: a fence with no role (`yaml #config`, a plain `yaml`),
another spelling of the language or the role (`yml data #x`, `YAML data
#x`, `yaml Data #x`), `data` on another language (`toml data #x`), a doubled
space (`yaml data  #x`), anything between or after (`yaml data extra #x`,
`yaml data extra`), an indented code block. Such a fence contributes no
rows (`data-fences::near-misses-are-not-data-fences`). The run of spaces and
tabs between the language word and the rest is the format layer's split, so
```` ```yaml   data ```` is a data fence
(`data-fences::whitespace-after-the-language-word`). A YAML or JSON
*document* (§3.4) has no fences and is unaffected.

**The text parsed** is the fence's **contents**: exactly the block's
`_source` (`spec/surface` §1.2; `spec/graph` §2.1 gives the rule) — the lines
between the delimiter lines with every line ending as written, the
blockquote markers of the fence's `blockquote` ancestors removed. A fence in
a list item keeps the item's continuation indentation on its lines, which
YAML reads as one uniformly indented document
(`data-fences::in-a-list-item`, `::in-a-blockquote`); an unclosed fence runs
to the end of the document (`::unterminated-fence`).

**Parsing** is the strict parsing of §3.4, by the fence's language:

- **`yaml`**: the contents are a YAML **stream** and the value is its
  **first document**, parsed per §4 (YAML 1.2 core schema; anchors and
  aliases resolve, merge keys do not); later documents are ignored
  (`data-fences::yaml-multi-document-stream-first-only`). A stream with no
  document — an empty or comment-only fence — is the value **null**. Any
  error in the first document (a syntax error, a duplicate key, tab
  indentation) is a failed parse.
- **`json`**: the contents are one strict JSON text; a trailing comma, a
  comment, single quotes or an empty fence is a failed parse. A repeated key
  keeps its last value (§8).

**The mapping a fence contributes:**

- a **named** fence contributes the one-entry mapping
  **`{ <name>: <value> }`**, whatever the value is — so its parsed value is
  the value of the property `<name>`;
- an **unnamed** fence whose value **is a mapping** contributes that
  mapping: its top-level keys are keys of the document;
- an unnamed fence whose value is **not a mapping** (a sequence, a scalar,
  the null of an empty YAML fence) contributes **nothing** — there is no key
  to put it under;
- a fence whose contents **fail to parse** contributes **nothing**.

**The rows** are that mapping flattened by §2.3, verbatim — in parser order,
nested mappings to dotted keys, a list of scalars to one `card = list` entry
per element, a list holding a mapping or a list to the one `json`
escape-hatch entry, empty containers to nothing — and **typed by §2.1 as
frontmatter values are**, the §2.2 range side channel included (the inline
field coercion of §3.2 does not apply: the values come from a YAML or JSON
parser, not from a line of prose). So for the fences above the keys are
`employee_record.company`, `employee_record.start`, `team` and `tags`; and
for a named fence

| the value is | the fence contributes |
| --- | --- |
| a mapping | `<name>.<key>` … for every flattened key (`data-fences::yaml-named-mapping-nests-under-the-name`, `::json-named-nested`) |
| an **empty** mapping | nothing — as `a: {}` in frontmatter (`::named-empty-mapping-has-no-rows`) |
| a scalar, null included | one entry under `<name>` (`::named-scalar`, `::named-empty-yaml-fence-is-null`) |
| a list of scalars | one `card = list` entry per element under `<name>` (`::named-list`) |
| any other list | the one `json` entry under `<name>` (`::named-list-of-mappings-is-the-json-escape-hatch`) |

Every row has `source = inline` — the data is authored in the body, and
there is no fourth source (§3.4 gives the reason) — and `block_id` = the
fence's block.

**The inline sequence: order, `card` and `ord`.** A document's inline rows
come from **one sequence of entries**, built by walking the body blocks in
**pre-order**:

1. a block that is not a `code_fence` adds its field occurrences in the
   order of §3.2 (its bracketed matches in position order, then its
   line-form matches in position order), each one scalar-shaped entry;
2. a block that is a data fence adds the entries of its mapping in
   flattening order (§2.3), each carrying the shape flattening gave it:
   scalar-shaped for a `card = scalar` row, list-shaped for a `card = list`
   row;
3. then the block's children.

So fields and data fences interleave **by the position of their blocks in
the document**. Then, per `key` over the whole sequence:

- a key with **exactly one entry, and that entry scalar-shaped**, yields one
  row, `card = scalar`, `ord = 0`;
- **otherwise** every entry of the key yields a `card = list` row, and `ord`
  runs 0, 1, 2, … over the key's entries **in sequence order**.

A key defined by a field before a data fence, by the fence, and by a field
after it is therefore three `card = list` rows with `ord` 0, 1, 2 in
document order (`data-fences::order-field-before-and-after-a-fence`); a
fence's list contributes its elements at the fence's position
(`::order-fence-list-between-fields`); a lone one-element list stays `card =
list` and a lone scalar `card = scalar` (`::lone-fence-list-of-one-is-a-list`).
With no data fence in the document this is §3.2's rule unchanged.

**Collisions need no rule of their own.** Two entries of one key are two
values of that key, wherever they come from: two unnamed fences
(`data-fences::two-unnamed-fences-one-key`), a field and a fence
(`::inline-field-and-data-fence`), a named fence `x` and an unnamed fence's
top-level `x` (`::named-fence-and-unnamed-top-level-key`), a named fence and
an unnamed fence's nested mapping of that name
(`::named-mapping-and-unnamed-nested-mapping`), and — inside one fence — an
authored `meta.owner` beside `meta: {owner: …}`, which are two entries of
`meta.owner` in parser order (`::dotted-key-collision-inside-one-fence`;
frontmatter's two such rows collide on `prop_id` instead, §8). A key that
frontmatter **also** defines keeps one row set per source (§8 "`card` is per
source"), and every read merges them frontmatter first, then inline in `ord`
order (§5): a frontmatter `team` beside a fence's `team`
(`::frontmatter-and-data-fence`), a frontmatter nested map beside a named
fence of the same name, whose dotted keys share one key space
(`::frontmatter-nested-map-and-named-fence`).

**What a data fence does not do.** Its text is not scanned for `key::
value` fields or `#tags` — it is a `code_fence`
(`data-fences::hashtag-and-field-text-inside-a-data-fence`). Its **values**,
though, are read for references: a value that names a document asserts a
graph edge on the fence's block, by the rule frontmatter values follow
(`spec/graph` §3.1). The fence stays an ordinary
block: its `raw`, `text` and attrs are untouched, and its text stays
readable whether or not it parses. **The diagnostic** for a fence that
contributes nothing because it does not parse or, unnamed, is not a mapping
is carried by the fence's node as `attrs.error` (`spec/graph` §2.1), not by
a row.

**Writing.** The rows are produced on every path that ingests the document
— a filesystem observation and an API write alike (`spec/store` §5.4) — so
inserting or editing a data fence makes its properties current in the same
commit. Nothing is evaluated when a query runs. A document ingested by an
engine before 2.1 gains the rows the next time it is ingested (§6:
`properties` is rebuilt by re-ingest, never by `rebuild_index`). The
frontmatter effects (`set` / `unset` `_frontmatter.<key>`) write the
frontmatter fence and never a data fence; a data fence is edited as its
block is.

## 4. The YAML contract

Frontmatter is **YAML 1.2, core schema**, parsed as the `yaml` npm package
(v2) parses a single document with default options — a fence's text as one
document, a whole `yaml` file's bytes as a stream whose first document is
taken (§3.4). A port that uses another YAML library must resolve plain
scalars by the core schema and match the failure behavior; the `yaml.json`
suite pins the cases that matter (and `whole-document.json` re-pins the ones
that differ for a stream):

- **Null**: `null`, `Null`, `NULL`, `~`, and an empty value → null.
- **Bool**: only `true|True|TRUE|false|False|FALSE`. `yes`, `no`, `on`,
  `off`, `y`, `n` are **strings** (YAML 1.1 booleans are not core schema).
- **Int**: `[-+]?[0-9]+` decimal (`012` is twelve, not octal), `0o[0-7]+`
  octal, `0x[0-9a-fA-F]+` hex. `1_000` is a **string** (underscores were
  1.1). Integers are IEEE doubles in both hosts: `9007199254740993` reads as
  `9007199254740992`.
- **Float**: `[-+]?(\.[0-9]+|[0-9]+(\.[0-9]*)?)([eE][-+]?[0-9]+)?`; `1.0` and
  `1` are the same number; `.inf`/`-.inf`/`.nan` are the non-finite floats
  (§8 for how they store).
- **Timestamps are strings**: `2026-01-01` and `2026-01-01T10:00:00Z` are
  `type = string` (and range-shaped when joined by `..`).
- **Quoted scalars are strings** (`"1"` → `"1"`), as is anything explicitly
  tagged `!!str`. Other core tags (`!!int`, `!!float`, `!!bool`, `!!null`)
  resolve as tagged **only when the value also matches that tag's own
  format** (`!!int "1"` → 1, `!!float 1.0` → 1, `!!bool "true"` → true,
  `!!null ""` → null); a mismatch (`!!float 1`, `!!int 1.5`, `!!bool yes`,
  `!!null x`) is a failed resolution and yields the **string** of the scalar
  (`yaml::explicit-core-tag-mismatch-is-a-string`). An **unknown tag**
  (`!custom 1`) is a warning, not an error, and always yields the **string
  of the source scalar** — `"1"`, not the number; `!bar` with no value is
  `""`, not null (`yaml::unknown-tag-yields-the-string`).
- **Anchors and aliases** resolve (`a: &x 1` / `b: *x` → both 1). **Merge
  keys do not**: `<<` is an ordinary key (merge is off in 1.2).
- **Block scalars** (`|`, `>`) resolve per YAML (`|` keeps the final line
  break: `"line1\nline2\n"`).
- **Keys** are strings: `1: x` → key `"1"`; `null: x` (or `~: x`) → key `""`.
- **Failures → no rows**: duplicate keys in one mapping, tabs as
  indentation, more than one document, a document that is not a mapping, and
  any syntax error. A `---` line cannot occur *inside* the fence (it closes
  it — `---x: 2` is just a key,
  `frontmatter::yaml-line-starting-with-dashes-is-inside-the-fence`); the
  multi-document failure is reachable through the `...` end marker
  (`yaml::document-end-marker-no-rows`). For a whole `yaml` file (§3.4) the
  stream rule replaces the multi-document failure: the first document is
  taken, `...` and `---` delimit it
  (`whole-document::yaml-multi-document-stream-first-only`,
  `whole-document::yaml-explicit-start-and-end-markers`); every other failure
  is the same.

## 5. Read shapes

Both shapes group the document's rows by `key`. **`shape(rows)`** for one
key: if the group is exactly one row with `card = scalar`, the decoded
scalar (`string` → `val_text`, `number` → `val_num`, `bool` → true/false,
`null` → null, `json` → the parsed `val_json`); otherwise an **array** of the
decoded rows sorted by source rank (`frontmatter` 0, `inline` 1, `computed`
2) then `ord`. So a one-element YAML list reads as a one-element array, a
bare key with a frontmatter row and an inline row reads as a two-element
array, and the json escape-hatch row (`card = list`) reads **wrapped**:
`items: [{a: 1}]` is `[[{"a": 1}]]`
(`shapes::json-escape-hatch-reads-as-nested-array`). This is a storage-shape
fact, not a query-layer bug: OQX's receiver coercion (spec/oqx SEMANTICS §3)
sees the outer array's one element — the real list — as a single row, so
`items { … }` as a nested receiver yields one degenerate row (an array has no
named properties of its own) where `items[0] { … }` reaches the real rows
(`query_syntax`'s "Nested queries & consumers" chapter carries the same note).
Non-finite numbers read
as `Infinity`/`-Infinity`; NaN reads as `null` (its `val_num` is NULL).

- **grouped** (`docs_read.properties`): `{ frontmatter: {key: shape}, inline:
  {…}, computed: {…} }` — each source's rows shaped separately (every
  source present, possibly `{}`). The rows keep their stored keys here, and
  since 2.0 the stored key IS the surfaced name — the computed group is
  `{ _title, _tags }` at the tool boundary with no translation (through 1.2
  the stored keys were `$title`/`$tags` and the surface re-keyed them).
- **merged** (the query layer's bag): `{ key: shape }` over **all** rows of
  the document, authored sources and computed alike, keyed by the stored key
  (`_title` is the stored key).

A range-shaped string decodes as its `val_text` in both shapes.

The shapes do not depend on the document's `format` (1.2): a `yaml`/`json`
document's grouped shape is `{ frontmatter: {…its mapping…}, inline: {},
computed: {} }` and its merged shape is the mapping's flattened keys alone.

## 6. Where the rows are written

`spec/store` §5.4: inside the commit transaction, after the blocks are
refreshed, the document's existing `properties` rows are deleted
(`DELETE … WHERE doc_id = ?`) and the rows of §1 are inserted with
`repo_id`, `doc_id`, `created_commit` = the commit, `deleted_commit = NULL`,
by `INSERT OR REPLACE` on `prop_id`. Rows are written inline first (in the
order of the inline sequence, §3.5), then frontmatter, then computed — which only matters for
the collision rule of §1. `properties` is current-state, rebuilt by
re-ingest, never by `rebuild_index`.

## 7. Fixtures

`cases/<suite>.json`, `suite` = file stem; case ids `<suite>::<name>`.
Suites: `frontmatter.json` (flattening, typing, ranges, collisions),
`yaml.json` (§4 resolution and failures), `inline.json` (both forms,
masking, card/ord, coercion, containers), `computed.json` (`_title`,
`_tags`; 2.2: fences and headings nested in containers), `shapes.json` (grouped/merged), `whole-document.json` (§3.4: `yaml`
and `json` documents — flattening, typing, non-mapping roots, failures, the
stream rule, authored `title`/`tags`, empty files), `data-fences.json`
(§3.5: YAML and JSON, named and unnamed; nested maps, lists, the typing; a
named scalar, list, list of mappings, empty mapping and empty fence; an
unnamed list, scalar and empty fence; malformed YAML and JSON; a
multi-document stream; the info strings that are not data fences; a fence in
a list item, in a blockquote, unterminated, CRLF; a hyphenated name; the
inline sequence — a field before and after a fence, a fence's list between
fields; every collision), plus mixed cases as coverage grows.

```jsonc
{
  "suite": "inline",
  "cases": [
    {
      "name": "lone-field-is-scalar",
      "notes": "optional prose",
      "format": "markdown",                              // optional: markdown (default) | yaml | json
      "source": "---\nlayer: canon\n---\n\n# Title\n\nelement:: fire\n",
      "expect": {                                        // GENERATED
        "rows": [
          { "prop_id": "p_…12 hex…", "block_id": null,  "source": "frontmatter", "key": "layer",   "card": "scalar", "ord": 0, "type": "string", "val_text": "canon", "val_num": null, "val_bool": null, "val_json": null },
          { "prop_id": "p_…",        "block_id": "b_1", "source": "inline",      "key": "element", "card": "scalar", "ord": 0, "type": "string", "val_text": "fire",  "val_num": null, "val_bool": null, "val_json": null },
          { "prop_id": "p_…",        "block_id": null,  "source": "computed",    "key": "_title",  "card": "scalar", "ord": 0, "type": "string", "val_text": "Title", "val_num": null, "val_bool": null, "val_json": null }
        ],
        "grouped": { "frontmatter": { "layer": "canon" }, "inline": { "element": "fire" }, "computed": { "_title": "Title" } },
        "merged":  { "layer": "canon", "element": "fire", "_title": "Title" }
      }
    }
  ]
}
```

**Inputs** (authored): `source` is the exact document; `format` (1.2) is
`markdown` (the default when absent), `yaml` or `json`, and decides the path
the document is ingested at — `a.md`, `a.yaml`, `a.json` — so the engine's
own extension rule picks the adapter. The source is parsed per `spec/format`
for that format, a Markdown `frontmatter` block split off, and body block ids
assigned `b_0`, `b_1`, … in pre-order over the **body** blocks (the
frontmatter block takes no id). The document id is `d_0`.

**Expect** (generated): `rows` sorted by (`source` rank frontmatter <
inline < computed, `key` bytewise, `ord`); `val_json` carried as parsed
JSON (an object, not a string) and compared as such; `val_num` a JSON
number, or the strings `"Infinity"`, `"-Infinity"`, `"NaN"` for the
non-finite values (§8); `grouped` and `merged` as §5, object key order
ignored. Every row carries all eleven fields.

**Runner checks, per case**: every `prop_id` equals the §1 derivation from
the row's own fields; `prop_id`s are unique; the row set, `grouped` and
`merged` deep-equal the fixture.

**Generation.** `packages/core/corpus/properties/spec.test.ts` asserts the
reference reproduces every committed `expect` and, with
`PROPERTIES_SPEC_UPDATE=1`, rewrites each case's `expect` in place from its
`source`. The reference runs the real ingest into a `:memory:` store and
reads the rows back, so the fixtures pin what the engine writes, not a
helper.

**Allowlist (Rust).** `crates/omgbase-properties/tests/spec-passing.txt`,
same mechanism as the other specs (`PROPERTIES_SPEC_UPDATE=1 cargo test -p
omgbase-properties --test spec`).

## 8. Reference oddities surfaced while specifying, and decisions

- **Fixed — frontmatter came from a regex over the raw source.** The
  reference's Markdown `extractMetadata` matched `^---\r?\n([\s\S]*?)\r?\n---`
  against the whole file and only fell back to the `frontmatter` block when
  that failed, so `---\nfoo: 1\n---bar\n` (no frontmatter block: the closing
  fence is invalid) still produced a `foo` row, and `---\na: 1\n---x: 2\n---`
  lost its second key. The Markdown adapter no longer has `extractMetadata`
  (the YAML/JSON adapters keep theirs for whole-document metadata); §3.1
  makes the `frontmatter` block the only source;
  `frontmatter::invalid-closing-fence-has-no-rows` pins it.
- **Pinned — non-finite numbers.** `.inf`/`-.inf` store as `type = number`
  with `val_num` ±Infinity (SQLite REAL holds infinities); `.nan` stores as
  `type = number` with `val_num = NULL`, because SQLite binds NaN as NULL. A
  row with `type = number` and no `val_num` therefore means NaN. Fixtures
  carry these as the strings `"Infinity"`, `"-Infinity"`, `"NaN"` in rows
  (and `Infinity`/`-Infinity` as strings in the read shapes, where NaN is
  `null`).
- **Not pinned — host-specific YAML values.** A flow-sequence key
  (`[1,2]: u`) stringifies as the host prints it (`"[ 1, 2 ]"` in the
  reference); `!!binary` yields a host byte-buffer object in the json
  escape hatch; `!!timestamp`, `!!set` and `!!omap` values become host
  objects (a `Date`, a `Set`, a `Map`) that flatten to nothing; a tab used as
  a key/value separator (`a:\tb`) is accepted by the reference and rejected
  by the Rust parser; the reference keeps the later of `1: a` and `"1": b`
  where the port treats them as duplicates. Fixtures avoid all of these.
- **Port note — the Rust YAML.** `omgbase-properties` uses `saphyr-parser`
  for structure only and resolves every plain scalar itself with the core
  schema test set in the reference's try order; duplicate keys (compared
  after JavaScript number stringification, so `1`, `01` and `1.0` collide),
  multi-document input and tab indentation are rejected by its own checks.
- **Pinned — `prop_id` collisions resolve last-wins.** An authored
  `meta.owner: a` beside `meta: {owner: b}` produces two rows with the same
  `(source, key, ord)`; `INSERT OR REPLACE` keeps the later one in parser
  order. A fixture must not depend on JavaScript's integer-like-keys-first
  object order (`spec/oqx` records the same host fact); the mapping order the
  YAML parser yields is otherwise the authored order.
- **Fixed (1.1) — fields inside containers counted once per nesting level,
  and marker-line fields not at all.** `- a\n  job:: x` yielded two `inline`
  rows for `job` (the list's and the item's) and `- job:: x` none (the `- `
  defeated the line anchor). Now every scanner runs over the block's own
  text (§3.2 `own(raw)`) and the line form admits a list marker and a task
  checkbox, so a field belongs to exactly one block — the innermost — and a
  list of `- key:: value` lines is a list of fields, as authors write it.
  `spec/graph` 1.1 makes the same change for nodes and edges.
- **Pinned — inline values are not range-detected.** `typed_inline_value`
  never calls `detect_range`, so `window:: 1..5` is a plain string with no
  side channel while the same frontmatter value gets one.
- **Pinned — inline coercion is JavaScript `Number()`.** `0x10` → 16,
  `.5` → 0.5, `5.` → 5, `1e3` → 1000, `+5` → 5; `Infinity`/`NaN` and anything
  with letters or underscores stay strings.
- **Pinned — `_tags` scans `raw`, not `text`, and skips only headings and
  code fences.** A `#tag` inside an `html_block` or an `opaque` block counts,
  and so does one inside an inline code span when whitespace precedes it
  (`` `see #inl` ``); `` `#not` `` does not, because a backtick is not `\s`
  (`computed::tags-inline-code-after-whitespace-counts`,
  `computed::tags-after-backtick-does-not-count`). One in a heading does
  not; a tag at the very start of a paragraph counts (`^`), one after
  punctuation (`(#tag)`) does not (`\s`).
- **Pinned — empty containers vanish.** `a: {}` and `a: []` produce no rows,
  so a key that was authored as an empty list is indistinguishable from an
  absent key.
- **Pinned — `card` for a bare key is per source.** A key with one
  frontmatter scalar and one inline occurrence is two `card = scalar` rows;
  the query layer's single-value gate, not the rows, makes it behave as a
  list.
- **Fixed (1.2) — the YAML adapter's whole-document mapping came from a
  lenient parse.** The reference's `format/yaml.ts` `extractMetadata` used
  `parseDocument`, which records errors on the document and still returns its
  contents, so `a: [1, 2\nb: 3` yielded an `a` row and a two-document stream
  yielded the first document by accident of the same leniency. §3.4 makes an
  error a failed parse (no rows) and the first document of a stream the rule;
  the reference now parses the stream (`parseAllDocuments`), takes the first
  document and refuses one with errors
  (`whole-document::yaml-malformed-has-no-rows`,
  `whole-document::yaml-multi-document-stream-first-only`). The rows a
  well-formed YAML or JSON file produced before 1.2 are unchanged — the
  change is that they are now specified, fixtured and the same across
  engines.
- **Fixed (2.2) — a fence or a heading nested in a container was scanned
  for hashtags.** `_tags` skipped `heading` and `code_fence` blocks but
  scanned a container's whole `raw`, which includes its children: a named
  fence inside a list item or a blockquote had its `#<name>` picked up as a
  tag (`- item` holding ```` ```yaml data #rec ```` yielded `rec`), a
  `#word` in nested code was one too, and so was a `#tag` on a heading
  inside a blockquote or a list item — while the same fence or heading at
  the top level yielded none. The scan now reads a container's raw with
  its nested headings and code fences blanked (§3.3), so both kinds are
  skipped wherever they sit. `data-fences::in-a-list-item` lost its `rec`
  tag; no other existing fixture moved.
- **Pinned (2.1) — an empty YAML data fence is null, an empty JSON one a
  failed parse.** A YAML stream with no document is the null document, so
  ```` ```yaml data #x ```` with no contents yields the row `x` = null, as
  `x:` in frontmatter does, and the unnamed form contributes nothing (null
  is not a mapping). JSON has no empty text.
- **Pinned — JSON repeated keys keep the last value.** `JSON.parse` of
  `{"a": 1, "b": 2, "a": 3}` is `{ a: 3, b: 2 }` (the later value at the
  first key's position), so one `a` row with value 3
  (`whole-document::json-duplicate-key-last-wins`). YAML's duplicate key
  stays a failure (§4). The position does not matter to the rows (the table
  has no sequence).
- **Pinned — `title` is not computed for a mapping.** A `yaml`/`json`
  document's `title:` key is a frontmatter row and the surface's bare `title`
  (the computed title) is absent, as for a Markdown document without an H1;
  no basename fallback (§3.4).

## Decisions

- 2026-09-26, properties 1.0 specified as built (one fix: frontmatter from
  the block, not a regex). The store spec excludes this table on purpose;
  this spec owns the rows and `spec/store` §5.4 owns when they are written.
  Next in the same series: graph (nodes, edges), then search.
- 2026-09-26, properties 1.1: scanners run over a block's own text (children
  blanked) and the line form admits a list marker/checkbox — one occurrence
  per field, anchored to the innermost block (least surprising; with graph 1.1).
- 2026-10-17, properties 1.2: YAML and JSON documents join the pipeline
  (§3.4). Querying a YAML/JSON file by its top-level keys was the reason to
  support the formats, and the contract said "later". The whole-document
  mapping is written under **`source = frontmatter`**, not a fourth source:
  it is the same thing (the document's authored mapping), every reader of
  the frontmatter source applies unchanged, and the `properties` CHECK
  constraint would make a new value a store DDL major for a distinction no
  query needs — a reader that must tell the formats apart has `format`. A
  stream's first document is the mapping (a file may legitimately be a
  stream; a fence may not); an error is a failed parse, never a recovered
  mapping. **No computed rows**: `_title`/`_tags` derive from body prose a
  mapping does not have, and the authored `title`/`tags` are reached as any
  key; the basename is `path`, and a fallback for one format would make the
  surface's `title` mean two things. **The write side is deferred**: `set`/
  `unset frontmatter.<key>` and `create { frontmatter }` on a `yaml`/`json`
  document are refused (`type_mismatch`) rather than fencing the file with
  `---`; a later round teaches the effect to edit the mapping by entry (YAML
  via the same per-entry split the fence uses, JSON via a re-serialization
  with its formatting kept) — until then `set content` edits the whole file.
  The Rust twin: `crates/omgbase-properties` (the mapping → rows is
  `flatten_frontmatter`, unchanged), `crates/omgbase-store` observe's
  properties step (take the mapping from `crates/omgbase-format`'s YAML/JSON
  adapters: first document, errors → none, root must be a mapping), and the
  surface's frontmatter-effect refusal.
- 2026-10-27, no version change: **§5's note on the surface boundary was two
  majors stale.** It said the surface re-keys the `computed` group's stored
  `$title`/`$tags` to the bare `title`/`tags` (`spec/surface` §1.2, 3.0). The
  surface 5.0 "underscore = engine" rule made them `_title`/`_tags`, which is
  what both engines have emitted since (`surfaceProperties` in
  `packages/core/src/core/read/document.ts`, `surface_properties` in
  `crates/omgbase-surface/src/read.rs`) and what `docs/properties-table.md`
  and `docs/mcp-api.md` already describe. Nothing in *this* spec changed: the
  stored keys keep their `$` sigil (§3.3) and the `merged` bag is still keyed
  by them. Only the cross-reference was wrong.
- 2026-10-27, **properties 2.0: the computed keys are `_title`/`_tags`, not
  `$title`/`$tags`.** `$` is reserved for OQX's intrinsics, and storage was the
  last place omgbase still spent it: both engines wrote computed rows under
  `$title`/`$tags` and the surface re-keyed them to `_title`/`_tags` at the
  tool boundary. Now the stored key is the surfaced name and that translation
  is gone — one spelling from the row to the result, which is the whole point
  of the surface 5.0 rule. A major rather than a minor because `prop_id`
  hashes the key (§1), so every computed row's identity moves; the DDL does
  not change (`key` carries no CHECK, and §9.2's fingerprint is
  PRAGMA-derived, so its comment is outside it), but existing databases need
  `spec/store` migration 18 to rewrite the rows. **Scoped to
  `source = 'computed'`:** an AUTHORED key beginning with `$` or `_` is the
  user's own and is stored verbatim (§2.1, §2.4) — a blanket rewrite of
  `key LIKE '$%'` would corrupt it. Brendan's decision of 2026-10-27, who
  accepted the storage major to put the surface and the storage in alignment.
- 2026-12-01, **properties 2.1: data fences** (§3.5). A fence in the `data`
  role — `yaml data` / `json data`, named or not — is a second producer of
  `inline` rows. The owner's decisions: the role is explicit (a plain `yaml
  #config` stays an inert named fence); YAML and JSON both; a named fence
  nests under its name and an unnamed one weaves its top-level keys into the
  document; an unnamed fence that is not a mapping contributes nothing (no
  default name is invented); the values are produced at ingest, through this
  pipeline, and read through `_inline` — no new source, no schema change; a
  fence that does not parse contributes nothing and is reported on its node.
  Decided here: a named fence is the mapping `{ <name>: <value> }`, so one
  flattening rule covers a mapping, a scalar and a list; the values are
  typed as frontmatter values are, ranges included, because they come from
  the same parsers; the fields and the fences form one sequence in block
  pre-order and `card`/`ord` are decided over it (§3.2's rule when there is
  no fence); a key that repeats inside one fence is a list rather than a
  `prop_id` collision. A minor: a new producer of rows, no change to the row
  shape, `prop_id` or the read shapes. The Rust twin:
  `crates/omgbase-properties` (`data_fence`, `data_fence_mapping`,
  `inline_entries`, `inline_entry_rows`; `fence_source` lives there now and
  `omgbase-graph` re-exports it).
- 2026-12-02, **properties 2.2: a fence nested in a container is not
  scanned for hashtags** (§3.3). The owner's decision: a named fence's
  `#<name>` must not be picked up as a hashtag. The rule that makes it so
  is the one already stated for the top level — `heading` and `code_fence`
  blocks are skipped — applied wherever the block sits: a container is
  scanned over its raw with the spans of its nested headings and code
  fences blanked. Decided here: the whole fence is excluded, contents as
  well as info string, because "code fences are skipped" is the rule and a
  `#define` in nested code is no more a tag than one in top-level code;
  nested headings are excluded for the same reason (a `#tag` on a heading
  inside a blockquote was a tag, one on a top-level heading was not);
  inline code spans are untouched (§8). A change to which rows a document
  yields: a minor. Existing documents pick the corrected `_tags` up when
  next ingested. The Rust twin: `omgbase_properties::computed::tag_text`.
