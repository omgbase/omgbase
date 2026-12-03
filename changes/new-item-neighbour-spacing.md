---
npm:
  "@omgbase/core": minor
crates:
  omgbase-mutate: minor
---
**A new list item takes its nearest neighbour's spacing** (`spec/mutate` 4.10).

- An item an insert places in a list, or an extra item a list item's update yields, takes the blanks after the marker of the item immediately before it; placed first, of the item immediately after it; one space when the list has no other item or that neighbour shows none (an empty item). Several items placed by one op all take the same spacing. In a list written `-   wide` then `- narrow`, an appended item is now `- new`, not `-   new`. Existing items keep their own spacing, as before.
- **An empty list item survives a rebuild of its list.** An item whose first line is its marker alone (`-`, or content starting on the next line) was re-marked as if it had no marker, so inserting or moving an item in its list turned `-` into `- -`. It now keeps its bytes.
