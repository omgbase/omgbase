---
npm:
  "@omgbase/core": minor
crates:
  omgbase-graph: minor
  omgbase-mutate: minor
  omgbase-surface: minor
  omgbase-store: patch
---
**A reference in a data fence is a link** (`spec/graph` 3.5, `spec/mutate` 4.6, `spec/surface` 6.17). A value such as `"[[people/ann.md]]"` or `/people/ann.md` in a `yaml data` / `json data` fence asserts a graph edge, exactly as the same value in frontmatter does.

- **The rule is frontmatter's value rule, applied to every property the fence contributes.** A string that is exactly `[[…]]` names its inner text; a string that starts with `/` names itself; anything else — a Markdown link, a URL, a relative path, a wikilink inside a longer string — is no reference. YAML and JSON, named and unnamed fences, nested mappings at any depth and the elements of a list of scalars are all read. A list holding a mapping or a list is one JSON value and asserts nothing; a fence that does not parse, and an unnamed fence that is not a mapping, contribute no properties and therefore no links.
- **The link's attributes.** `_field` and `_predicate` are the property key as the property is read: `owner` for a top-level key of an unnamed fence, `project.lead` under a named fence `#project`, a dotted key for a nested mapping, the list's key for each element of a list. `_block_id` is the fence's block. `_provenance` is `inline_field`, the value for a relation authored in the body. A dangling target is a phantom until the document exists.
- **Queries.** The link is a row of `links`, of the document's and the fence block's `_out_links` and of the target's `_in_links`; `follow` crosses it. `refs(<key>)` over a data-fence property resolves a path value as it does for a frontmatter property.
- **Moves.** `docs_move` (and the `move` effect) treats a data fence as an inbound source: with the default `retarget_inbound` it rewrites each value where the fence's text holds it literally as a scalar, keeping the author's quoting and layout; a value written with an escape is left as it is, and a data fence inside a blockquote is not rewritten — its links are reported in `dangling`. `links_repair` / `links_retarget` still visit no code fence.
- **Existing repositories.** Edges are written at ingest: a document gains its data fences' links the next time it is ingested.
- `omgbase-graph` gains `relation_dest`, `data_fence_relations`, `DataFenceRelation` and `extract_data_fence_edges`; `omgbase-store` gains `links::retarget_data_fence_raw`, `links::quote_depth_of` and `links::fence_words`.
- `query_syntax`, `docs/graph-and-query.md`, `docs/query-language.md`, `docs/mcp-api.md` and `docs/object-model.md` state the rule.
