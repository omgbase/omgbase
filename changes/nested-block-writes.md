---
npm:
  "@omgbase/core": minor
crates:
  omgbase-mutate: minor
  omgbase-store: patch
---
**A write to a block inside a list item or a blockquote lands where the block stands** (`spec/mutate` 4.7). Two defects surfaced by `docs_move` were the mutation kernel's, and every write path over a nested block shared them.

- **A write inside a list item was committed and not rendered.** An `update` of a list item's child block, an `insert` or `move` into an item, a `remove` from one: the changeset committed and answered its ids, and the file and the store kept the old bytes. On a document move this showed as a link listed in `retargeted.blocks` whose file still named the old path. Now the item renders from its children whenever they changed. A list item that is one paragraph has no child for its own text, so placing a block into it un-folds it first: its text becomes its paragraph child.
- **A rebuilt blockquote doubled its markers, and `update` could not read a nested block's own text.** A nested block's raw is a slice of the file, so its lines after the first carry `> ` or the item's indentation. A blockquote rebuilt from its children wrote the marker again on those lines (`> a\n> b` became `> a\n> > b`) after any change beside them, and content written the way the engine hands it out (`current.markdown`, a read) was parsed as if it carried no markers: the second line of a quoted paragraph became a nested quote, and a two-line list item inside a quote failed `type_mismatch`, which failed a whole document move.
- **What changed.** `update.markdown` for a nested block may be written as the block's raw is, or without the containers' prefixes: it is read as the former when every line after the first carries them. An update that stays one block replaces that block's bytes in place, so nothing else in the container changes, not its spacing, markers or lazy lines. A structural change still rebuilds the container by rule, from children made container-free first; an item's children are separated by a blank line unless the item is tight and the child can follow a line directly.
- **Data fences.** A data fence inside a blockquote is rewritten on a move like any other; the exception that listed its links in `dangling` is gone.
- **Affected callers.** `docs_move` and the `move` effect's inbound retarget, `set markdown` / `blocks_update`, `nodes_set`, `blocks_check` on a task inside a quote, and `insert` / `move` / `remove` whose parent is a list item or a quote with a multi-line child. `links_repair` / `links_retarget` rewrite top-level blocks and were not affected.
- `omgbase-mutate`: `MutBlock` gains `leads` and `rebuild`; `op_move`, `cross_doc_move` and `MutDoc::move_blocks` take a minter (a move mints when its destination un-folds); new `nested` module, `assign_leads`, `Lead`.
- The fixture runners of both engines fail a move that reports a block in `retargeted.blocks` whose raw did not change.
