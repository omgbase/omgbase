---
npm:
  "@omgbase/core": minor
crates:
  omgbase-mutate: minor
  omgbase-store: patch
---
**A write to a list changes the item it names, in the document's own line endings** (`spec/mutate` 4.8). Five places where a write altered bytes it had no business with.

- **Editing or checking one list item no longer rewrites the list.** `blocks_update` on a list item or a task, and `blocks_check`, used to re-mark every item of the list: `*` and `+` bullets became `-`, `1)` became `1.`, a list numbered `1. 1. 1.` was renumbered, extra blanks after a marker were dropped. The item is now replaced in place under the marker it already has; nothing else in the list changes. An update of a task's markdown now behaves as a list item's does.
- **`blocks_update` with `markdown` and `checked` on a task applies both.** Before, the markdown update left a block the check did not recognise as a task, and the check was silently dropped.
- **A rebuilt list keeps its own marker.** Where a list is still rebuilt (an item inserted, removed or moved, or an update that yields several items) it is written with the bullet or ordered delimiter it had, and an item the rebuild would not change keeps its bytes. Ordered lists still renumber.
- **CRLF documents stay CRLF.** Every line ending and block separator a write produces is the document's. Before, a rebuilt quote, list or list item got bare `\n`, a `move` rewrote every top-level `\r\n\r\n` seam of the document to `\n\n`, and a loose CRLF list came back tight.
- **An indented top-level list keeps its indentation** when it is rebuilt; before, every line after the first came back at column 0.
- **A list inserted next to a list stays a separate list in any container.** The marker disambiguation that ran at the top level now runs in list items and blockquotes too, so a list inserted after an item's nested list takes another bullet instead of fusing with it.
- `omgbase-mutate`: new `render_blocks`, `eol_of`, `separator_of`; `render_block` on its own uses the block's line ending.
