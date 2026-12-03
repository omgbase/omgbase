---
npm:
  "@omgbase/core": minor
crates:
  omgbase-format: minor
  omgbase-mutate: minor
  omgbase-store: patch
---
**Four more places where a write or a parse disagreed with the file** (`spec/mutate` 4.9, `spec/format` 0.3).

- **A block's span ends at the end of a line** (`spec/format` 0.3). For a list directly followed by another list inside a blockquote (`> - a`, `>`, `> * b`) the reference gave the first list the `>` prefix of the second list's line, so its raw ended mid-line (`- a\n>\n> `) and differed from the Rust engine's (`- a\n>`). The reference now drops that partial line; the two engines store the same raw and hash. A document holding that shape gets the new raw the next time it is ingested.
- **A single-block update that makes a list beside a same-marker list keeps the two apart.** `blocks_update` turning a paragraph into `- x` right before or after a `-` list wrote it verbatim, and the two lists merged on the next parse. The updated block now takes another marker, as an inserted list already did.
- **The blanks after a list marker are the item's.** In a list that is rebuilt (an item inserted, removed or moved), an item that is only renumbered, re-bulleted or moved keeps the spacing it was written with (`1.  one` stays `1.  one`); a new item takes the list's spacing, which is its first item's. Before, every re-marked item got one space.
- **Composed frontmatter follows the body's line ending.** `docs_create` with frontmatter, and the first `set` of a frontmatter key on a document that had none, wrote the fence, the YAML lines and the blank line with `\n` even when the body's lines ended `\r\n`. They now end as the body's lines do. Content a caller supplies is written as supplied.
- `omgbase-store`: new `docs_ops::line_ending_in`.
