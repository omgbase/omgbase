---
npm:
  "@omgbase/core": minor
crates:
  omgbase-properties: minor
  omgbase-graph: minor
  omgbase-surface: minor
  omgbase-store: patch
---
**Data fences: a code fence in the `data` role holds authored data, and its contents are properties of the document** (`spec/properties` 2.1, `spec/graph` 3.4, `spec/surface` 6.16). A data fence is a visible way to author properties, as frontmatter and inline fields are.

- **The role is explicit.** A Markdown code fence is a data fence when its language word is exactly `yaml` or `json` and its role word is exactly `data`: `yaml data #<name>`, `json data #<name>`, and the unnamed forms `yaml data` and `json data`. A plain `yaml #config` stays an inert named fence; `data` on any other language is an inert named fence, or nothing when it has no name.
- **A named data fence nests under its name**: its parsed value is the value of the property `<name>`. With a fence `yaml data #employee_record` holding `company: abc corp`, `employee_record.company` is `"abc corp"`, `employee_record` is the object, and `_data.employee_record.company` reads the same. A value that is a scalar or a list is that scalar or list.
- **An unnamed data fence weaves its top-level keys into the document**: a `json data` fence holding `{ "team": "platform" }` makes `team` `"platform"`. An unnamed fence whose contents are not a mapping contributes nothing.
- **The values are properties, produced at ingest.** The contents are parsed when the document is ingested — strict YAML (the first document of the stream, YAML 1.2 core schema) or strict JSON — then flattened and typed exactly as frontmatter values are, and stored as `inline` property rows anchored to the fence's block. Nothing is evaluated when a query runs, there is no new property source and no schema change. They read through `_inline` (and `_data`, and the bare name), filter, order and group like any property, and are planned, pushed down and indexed.
- **Order and collisions follow the property rule.** A document's inline values come in document order, `key:: value` fields and data fences interleaved by the position of their blocks; a key with exactly one scalar value is a scalar, anything else a list. A key that frontmatter also defines reads frontmatter first, then the inline values. A frontmatter nested map and a named data fence of the same name are one object.
- **Nodes.** A named data fence is a named fence: it keeps its `md:named_fence` node (`_attrs.role` `"data"`, `_value` its text) and is in `_fences`, but it contributes nothing to the bare name and `_data` beyond its properties, so `employee_record` is the data and `_fences.employee_record` the node. An unnamed data fence is a node of the new kind `md:data`: `nodes { _kind == "md:data" }` lists them.
- **Diagnostics.** A data fence that contributes no properties says why on its node as `_attrs.error` — `"does not parse as YAML"`, `"does not parse as JSON"`, or `"not a mapping"` for an unnamed fence whose contents are a list, a scalar or empty — so `nodes { where has(_attrs.error) }` finds them. Its text stays readable through the node and the block.
- **The planner** stands aside only for names a view or a plain named fence declares. A name declared by data fences alone is an ordinary property name.
- **Writes.** Editing a data fence is editing its block; the properties are current in the commit that writes it. `set` / `unset` `_frontmatter.<key>` never touch a data fence.
- **Existing repositories.** A document gains its data fences' properties the next time it is ingested. `omg rebuild-index` re-derives the nodes (`md:data`, `_attrs.error`) from stored blocks, not the properties.
- **Fixed: the values of one key read frontmatter first, then inline.** A query read ordered the rows of a key by position alone, so a frontmatter value and an inline value of one key came out inline first, and a nested map's list (`meta: { tags: [a, b] }`) read `meta.tags` as its last element. Both now follow the documented order, and a nested leaf is valued as a read of its full key is: one scalar row the scalar, otherwise the list.
- `omgbase-properties` gains `data_fence`, `data_fence_mapping`, `inline_entries` and `inline_entry_rows`, and now defines `fence_source` (`omgbase-graph` re-exports it); `omgbase-graph` gains `NodeKind::Data`, `FenceEvaluator::Data` and `data_fence_node_attrs`; `omgbase-surface` gains `FenceNames` and `declared_fence_sets`.
- `query_syntax` (the docs and nodes passages and the examples), `docs/query-language.md` and `docs/properties-table.md` state the rules.
