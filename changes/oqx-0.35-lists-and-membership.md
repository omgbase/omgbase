---
npm:
  "@omgbase/oqx": minor
  "@omgbase/oqx-syntax": patch
  "@omgbase/core": minor
  "@omgbase/dataview": minor
crates:
  oqx: minor
  omgbase-surface: minor
  omgbase-mutate: minor
---
OQX 0.35: list literals and collection membership (`spec/oqx` 0.35, `spec/surface` 6.18, `spec/mutate` 4.11).

- **`[a, b]` is a list literal** where a value or a receiver begins: one element per expression, as written — nothing flattened, an absent element kept (`null` in a result). `[]` is the empty list and a trailing comma is allowed. A `[` after a value keeps its meaning (index, filter, key lookup), so `[10, 20, 30][1]` is `20`. New AST node `list { items }`, printed `[a, b]`.
- **`(a, b)` is a list expression** (the AST node keeps the name `tuple`): each term is treated as a list (`list(x)`: a collection is itself, absent is empty, anything else one element) and the lists are concatenated. New: the one-element form `(a,)` (printed with its comma) and a trailing comma. **Breaking:** a `null` term now adds nothing, the same as a missing one (through 0.34 it added `null`); write `[null]` for a list holding null.
- **`x in y` is collection membership only.** **Breaking:** the haystack is treated as a list, so a string, number, boolean or object is ONE element — `"hello" in "hello"` is true, `"ell" in "hello"` is false (a substring is `s.contains(v)` or `s ~ v`), `"k" in obj` is false (a key is `"k" in keys(obj)` or `has(obj["k"])`), and `x in null` is `x in []`, false for every `x`. Ranges keep their coverage meaning. This also fixes a silent wrong answer: `p in ("/projects/a.md")` (grouping, not a list) was a substring test that matched `/a.md` too; it is now equality.
- **`keys(x)`** is a new builtin: an object's own keys in insertion order (an entry's are `key`, `value`); anything else is `[]`.
- **omgbase** (`@omgbase/core`, `omgbase-surface`, `omgbase-mutate`): the bracket-list parse error of surface 4.11 — `; a list is written as a tuple: (…)` and a `fix` rewriting `[…]` to `(…)`, on `query` and on a selector — is retired, because `[…]` now parses; an unclosed list is the parser's error with no `fix`. The `query_syntax` card teaches `[…]`, `(a,)`, the membership rule and `keys(x)`, and corrects its truthiness note (`[]` and `{}` have been falsy since OQX 0.30).
- **`keys()` and `size()` over `_frontmatter` / `_data` / `_inline`** (`@omgbase/core`): both read the property bag (its keys, its key count) in both engines. The reference used to count its lazy handle's own fields, so `size(_frontmatter)` was `3` there whatever the document held, while the Rust engine counted the keys (`query-functions::keys-and-size-of-a-property-bag`).
- **The OQX tutorial** (`examples/oqx-tutorial/filtering.md`) teaches lists and membership over the corpus: a scalar-or-list field with `in`, no substring through `in`, list literals, `(tags, tradition)`, `(tags,)` against `[tags]`, and `keys()`.
- **`@omgbase/dataview`**: a Dataview list literal translates to the OQX list literal at every length (`[]` included, which used to be refused; `[a]` used to be `list(a)` and `[a, b]` a flattening tuple).
- **`@omgbase/oqx-syntax`**: `LANGUAGE_VERSION` is `0.35`; `keys` is a builtin function name.
