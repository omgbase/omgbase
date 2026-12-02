---
npm:
  "@omgbase/core": patch
crates:
  omgbase-properties: minor
---
**`_tags`: a code fence or a heading nested in a container is not scanned for hashtags** (`spec/properties` 2.2). The hashtag scan has always skipped `heading` and `code_fence` blocks, but it read a list item's or a blockquote's whole text, which includes the blocks nested inside it. So a named fence inside a list item or a blockquote had the `#name` of its info string picked up as a tag — ```` ```liquid template #packages ```` under a bullet made `packages` a tag of the document — and so did any `#word` in the nested code, and a `#tag` on a heading inside a blockquote or a list item, while the same fence or heading at the top level yielded none.

- **The rule.** A container is scanned over its text with every heading and code fence nested inside it, at any depth, left out: the info string and the contents of a fence, an indented code block included. Headings and code fences are skipped wherever they sit.
- **What still counts.** A `#tag` in the prose of the same list item or blockquote, before and after the nested block, is a tag as before. An inline code span is not a block: a tag inside one still counts when whitespace precedes it.
- **Nothing stored changes shape.** Blocks, their `raw` and every other property are as before; only which `_tags` rows a document yields.
- **Existing repositories.** `_tags` is written at ingest: a document keeps the tags it had until it is next ingested.
- `omgbase-properties` gains `computed::tag_text`.
