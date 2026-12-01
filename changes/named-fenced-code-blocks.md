---
npm:
  "@omgbase/core": minor
crates:
  omgbase-graph: minor
  omgbase-surface: minor
  omgbase-store: patch
---
**Named fenced code blocks** (`spec/graph` 3.2, `spec/surface` 6.12). A fenced code block whose info string is `<language> #<name>` or `<language> <role> #<name>` is a named fence: an addressable block of its document. Named views are the special case `oqx view #<name>`, and stay exactly as they were; every other named fence is inert, so its source can be read and nothing is run.

````markdown
```liquid #packages
{% for p in packages %}
  <li>{{ p.title }}</li>
{% endfor %}
```
````

- **Reading.** On its document the name reads as the fence's block, an ordinary `blocks` row (the one `_blocks` lists, with the same `_id`): `docs { select _path, src: packages._source where type == "package" }`. From anywhere, through `@`: `@"/sales/sales-package-one.md"._named_blocks.packages { select _name, _source }`.
- **`_named_blocks`**, a new handle on a docs row: `_named_blocks.<name>` is the block of the fence that declares the name (the list of blocks, in document order, when several do), without the authored values. It reads a view's fence as a block too and evaluates nothing, so `_named_blocks.<view>._source` is a view's source even when the view is broken or circular. `entries(_named_blocks)` is every named fence of the document as name → block; a name with a hyphen is not a bare OQX name and is read through a string key, `_named_blocks["open-items"]` (the block alone) or `$it["open-items"]` (what the bare name would read).
- **Two block attributes, derived when read.** `_name` is the name a named fence declares (absent on any other block). `_source` is a code block's authored body: the lines between the fence's delimiter lines exactly as written, with blank lines, indentation, trailing whitespace and line endings kept and the last content line's line ending included. An empty fence is `""`, an unclosed fence runs to the end of its block, an indented code block's source is its raw. `_source` is on every `code_fence` block and absent on every other type; `_text` stays the normalized form.
- **Collisions** follow the frontmatter/inline rule: authored values first (frontmatter, then inline), then each fence that carries the name in document order, a view contributing its rows and any other fence its block. One contribution alone is that value itself. `_data.<name>` stays the authored value alone, `_views.<name>` the views alone.
- **Discovery.** A named fence that is not a view is a node of the new kind `md:named_fence` (`_name`, `_attrs.lang`, `_attrs.role`); `md:view` nodes are unchanged. The kind, and what a fence contributes to its document's members, are decided by one dispatch on the fence's (language, role) pair, whose only evaluating entry is `oqx view`.
- **Existing documents need no edit.** `omg rebuild-index` (the whole rebuild) re-derives the named-fence nodes, `md:view` included, from each live document's stored blocks, so a repository ingested by an older engine gains them without touching a file. Rows that already match are left as they are.
- **The pushdown planner and the store index stand aside** for a bare docs name that any document declares as a named fence, and for `_named_blocks`, so a planned query answers exactly as the in-memory one does; `_name` and `_source` are evaluated in memory beside any pushed conjunct. The unknown-names pass knows a declared fence name, and judges what follows `_named_blocks.<name>` as a block's.
- The engine names of docs gain `_named_blocks` and those of blocks `_name` and `_source`, so the errors that list them are longer; `query_syntax` documents named fences, and its card lists the three names.
