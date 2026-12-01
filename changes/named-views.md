---
npm:
  "@omgbase/core": minor
  omgbase: minor
crates:
  omgbase-graph: minor
  omgbase-surface: minor
  omgbase: minor
---
**Named views in documents** (`spec/graph` 3.1, `spec/surface` 6.9, `spec/cli` 5.7). A fenced code block whose info string is `oqx view #<name>` declares a view on its document: the name reads, on that document, as the result of running the fence's body as an OQX query. The value is produced when the name is read and is never stored; nothing is cached across queries, materialized or refreshed.

````markdown
```oqx view #leads
docs { where type == "contact" and ^docs exists { where type == "contact-form-submission" and contact == ^_path and "classes" in interests } }
```
````

- **Reading.** `docs { select _path, n: leads count where _path == "/sales/sales-package-one.md" }`, or from any row `^docs[_path == "/sales/sales-package-one.md"].leads { select _title where customer_status == "former" }`. A collection query is its rows (the engine's own rows when the body has no `select`, the projected records with one), `count` a number, `exists`/`none` a boolean, `first`/`single` a record or null. The view runs as a top-level query over the repository, sees no row and takes no parameters, and is bounded only by its own `limit`.
- **Collisions** follow the frontmatter/inline rule: a name only the view defines is the view's value; a name an authored key also defines is one flat list, authored values first, then the view's rows; two views of one name contribute in document order.
- **`_views`**, a new handle on a docs row: `_views.<name>` is that view alone, `entries(_views)` every view of the document as name → value. `_data.<name>` stays the authored value alone. A name with a hyphen is declared and listed but is not a bare OQX name; reach it through `entries(_views)` or `omg run`.
- **Errors are raised by the read**: a view that does not parse, or raises, is `view /path.md#name: <message>`; a view that reads itself, directly or through other views, is `circular view: /a.md#x -> /b.md#y -> /a.md#x`; more than 8 views under evaluation at once is refused.
- **Discovery.** Every view is a node of the new kind `md:view` (`_name` the view, `_value` its query, `_block_id` the fence): `nodes { _kind == "md:view" }` lists them, duplicates included. The fence stays an ordinary `code_fence` block. A document ingested before this version gains its nodes the next time it is ingested.
- **The pushdown planner and the store index stand aside** for a bare docs name that any document declares as a view, so a planned query answers exactly as the in-memory one does. The unknown-names pass knows a declared view name.
- **`omg run <path>#<view>`** evaluates a view by name and prints it as `omg query` would. `omg run <path>` and the `omg` fence are unchanged.
- The engine names of docs gain `_views`, so the error that lists them is one name longer; `query_syntax` documents views.
