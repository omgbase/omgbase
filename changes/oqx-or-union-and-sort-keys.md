---
npm:
  "@omgbase/oqx": patch
  "@omgbase/core": patch
crates:
  oqx: patch
  omgbase-surface: patch
---
Three engine changes for nested blocks that correlate on more than one key. Results and errors are unchanged; only the work is. A project rollup of the form `^docs count { where _path == ^_path or project == ^_path }`, sorted by a nested `latest` item, over 1,636 documents and 70 projects went from 16.5 s to 0.25 s on the TypeScript engine and from 4.1 s to 0.1 s on the Rust engine.

- **An `or` of correlated equalities is a union of index probes.** A top-level `where` conjunct that is a disjunction whose every arm is a `local == outer` equality is answered by one index lookup per arm and the union of their buckets, in receiver order, a row two arms select kept once (optimizer rule 1c, `disjunctiveEqualityProbe` / `disjunctive_equality_probe`). It used to scan the whole receiver for every enclosing row. Both engines.
- **`order by` evaluates each row's key once.** The TypeScript engine's comparator evaluated both sides' keys on every comparison, so a key that is itself a nested block ran several times per row. Keys are now read the first time a comparison needs them and kept for the sort. The Rust engine already computed keys once.
- **The store binding prepares each statement once per query and remembers scalar property reads.** A scan that cannot use an index read one property per row with a freshly prepared statement each time. List and object values are still decoded on every read.
