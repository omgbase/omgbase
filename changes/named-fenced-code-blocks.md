---
npm:
  "@omgbase/core": minor
crates:
  omgbase-graph: minor
  omgbase-surface: minor
  omgbase-store: patch
---
**Named fenced code blocks** (`spec/graph` 3.2, `spec/surface` 6.12). A fenced code block whose info string is `<language> #<name>` or `<language> <role> #<name>` is a named fence: an addressable part of its document. Named views are the special case `oqx view #<name>`; every other named fence is inert, so its source can be read and nothing is run. (How a named fence is read — as a node that carries its contents, through `_fences` — is in the "Fences are nodes" entry of this release.)

````markdown
```liquid #packages
{% for p in packages %}
  <li>{{ p.title }}</li>
{% endfor %}
```
````

- **Reading.** On its document the name reads as the fence: `docs { select _path, src: packages._value where type == "package" }`. From anywhere, through `@`: `@"/sales/sales-package-one.md"._fences.packages { select _name, _value }`. A name with a hyphen is not a bare OQX name and is read through a string key, `_fences["open-items"]` (the fence alone) or `$it["open-items"]` (what the bare name would read).
- **Two block attributes, derived when read.** `_name` is the name a named fence declares (absent on any other block). `_source` is a code block's authored body: the lines between the fence's delimiter lines exactly as written, with blank lines, indentation, trailing whitespace and line endings kept and the last content line's line ending included. An empty fence is `""`, an unclosed fence runs to the end of its block, an indented code block's source is its raw. `_source` is on every `code_fence` block and absent on every other type; `_text` stays the normalized form.
- **Collisions** follow the frontmatter/inline rule: authored values first (frontmatter, then inline), then each fence that carries the name in document order, a view contributing its rows and any other fence its node. One contribution alone is that value itself. `_views.<name>` is the views alone.
- **Discovery.** A named fence that is not a view is a node of the new kind `md:named_fence` (`_name`, `_attrs.lang`, `_attrs.role`, `_value`); `nodes { _kind == "md:view" }` still lists exactly the views. The kind, and what a fence contributes to its document's members, are decided by one dispatch on the fence's (language, role) pair, whose only evaluating entry is `oqx view`.
- **Existing documents need no edit.** `omg rebuild-index` (the whole rebuild) re-derives the named-fence nodes, `md:view` included, from each live document's stored blocks, so a repository ingested by an older engine gains them without touching a file. Rows that already match are left as they are.
- **The pushdown planner and the store index stand aside** for a bare docs name that any document declares as a named fence, and for `_fences`, so a planned query answers exactly as the in-memory one does; `_name` and `_source` are evaluated in memory beside any pushed conjunct. The unknown-names pass knows a declared fence name, and judges what follows `_fences.<name>` as a node's.
- The engine names of docs gain `_fences` and those of blocks `_name` and `_source`, so the errors that list them are longer; `query_syntax` documents named fences, and its card lists the three names.
