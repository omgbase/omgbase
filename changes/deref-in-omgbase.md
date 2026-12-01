---
npm:
  "@omgbase/core": minor
  omgbase: minor
crates:
  omgbase-surface: minor
  omgbase: minor
---
**`@` resolves in omgbase** (`spec/surface` 6.10, §1.7). OQX's dereference operator now has a resolver in both engines' store contexts, so a query follows a reference a property holds, or starts from an address it writes:

```
@"/sales/sales-package-one.md".leads { select _title where customer_status == "former" }
docs { select _path, who: @customer._title }
docs { select name, employers: @jobs { @employer._title values } }
```

- **The rule.** A row (document, block, node, link, revision) comes back unchanged; any other object is nothing. A string is an address, read in this order: a well-formed `d_` / `b_` / `n_` id is the live document, block or node with that id; otherwise a document path in either form (`/a.md`, `a.md`) is the live document there; otherwise `path#fragment` is the block the fragment locates in that document — the heading whose text is exactly the fragment (the match `docs_append`'s `section` uses), or with `#^name` the block carrying that anchor. A number or a boolean is nothing.
- **Nothing is absent**, never the string and never an error: a missing path, id or fragment, a deleted document, a row of another repository. `@x!` requires the target. A fragment that matches more than one block is `filter_invalid` naming the address.
- **A list lifts pointwise**, keeping its length and order; a dangling member is an absent in its place and `@x?` drops them.
- **The rows are the scans' own**: every engine name, relation, handle and view reads on them (`@"/x.md".leads`, `@"/x.md"._views.total`, `@customer.leads`), `@a is @b` holds for two addresses of one row, `distinct` keeps one. A `#name` fragment never names a view; a view is a member of the resolved document.
- **Cost**: one indexed lookup per distinct address per query, misses included.
- It works in a view's body and in the `-> ` expressions of a write effect. The pushdown planner never translates a dereference and declines a `where` that holds one, so a planned query answers as the in-memory one does.
- **Unknown names**: what is navigated from a dereference is not judged, except over a string literal, whose form names the kind (`@"/a.md" { select nope }` is hinted as on `docs`).
- A whole query whose source is one row (`@"/a.md" { select _title }`) is one hit; the Rust runner returned none for that shape.
- `refs(x)` and bracket joins (`^docs[_path == ^company]`) are unchanged. `query_syntax` documents `@` (the `predicates` chapter, with examples).
