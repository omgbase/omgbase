---
npm:
  "@omgbase/core": minor
crates:
  omgbase-mutate: minor
  omgbase-store: patch
---
**A whole-document save keeps block ids when it adds or re-marks a list next to a list** (`spec/mutate` 4.12).

- `docs_update` (`set content`) lowers the proposed content into block ops one at a time. When that left two same-marker lists side by side for a single step — a new list added above an existing one with a paragraph between them, a new list where a moved list stood, two neighbouring lists re-marked in one save — the list being placed was given another bullet, the identity-preserving plan no longer reproduced the content, and the save fell back to a full replace: the bytes were right, but every block of the document got a new id, losing its history and any link to a block.
- In a whole-document save the content is authoritative, so its blocks are now placed exactly as written and the marker disambiguation does not run. The plan converges with no fallback diagnostic and untouched blocks keep their ids.
- Block-level writes (`blocks_insert`, `blocks_update`, `insert` effects) are unchanged: a list placed beside a same-marker list still takes another marker.
