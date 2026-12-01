---
npm:
  "@omgbase/core": minor
crates:
  omgbase-surface: minor
---
**Views are part of `_data`** (`spec/surface` 6.13, §1.2 and §1.6). `_data` is the document's data, whatever produced it: the authored values merged with the document's views.

- **`_data.<k>` reads exactly what the bare `<k>` reads from authored values and views**: the authored values first (frontmatter, then inline), then each view named `<k>` in document order — one contribution alone is that value itself, several are one flat list. `_data["<k>"]` is the same read for a name with a hyphen. Through 6.12 `_data.<k>` was the authored value alone, so for a name a view carries **this changes what `_data.<k>` returns**: `_data.status` on a document that authors `status: draft` and declares a view `status` is now the merged list, as the bare `status` always was. `_frontmatter.<k>` and `_inline.<k>` are the authored value of one source, unchanged; `_views.<k>` is the views alone, unchanged.
- **A named fence that is not a view is a definition, not data**: it is no part of `_data`. So `_data.<k>` equals the bare `<k>` except for a name such a fence carries, where the bare name additionally holds the fence's block row. `_named_blocks` stays the handle for definitions.
- **`entries(_data)` and a projected `_data`** list the authored keys and the view names together, in key order, each once, each with its merged value. On a document that declares no view they are what they were.
- **What a read produces.** `_data.<k>` produces the views named `<k>` alone, so a broken sibling view does not raise. The whole `_data` — `entries(_data)`, a projected `_data`, any `_data` that is not followed by a `.name` or a string key — produces every view the document declares, and a view that does not parse or raises makes that read raise, naming the view.
- **Cycles.** A view whose body reads its own name through `_data`, or the whole `_data` (or the whole `_views`) of its own document, is the `circular view` error. In the reference a view that projected a handle of its own document previously carried the unproduced handle out of its evaluation; it is now produced under the view's frame, as in the Rust engine.
- **Pushdown.** The planner declines a query that reads `_data.<k>` for a declared fence name, as it does for the bare name, and declines a query that reads the whole `_data` in a repository that declares any named fence; `_data.<k>` for any other name is still pushed down as the property read. No store index is offered for a path through `_data`.
- **Unknown names.** A declared view name is known under `_data`, as it is bare, and is a candidate of the `_data.<k>` hint; the name of a fence that is not a view is not known under `_data`.
- A projected `_frontmatter` / `_inline` is the record of that source's keys in the reference too (it rendered an internal marker).
- `query_syntax` (the `names`, `docs` and `views` passages) and `docs/query-language.md` state the rule.
