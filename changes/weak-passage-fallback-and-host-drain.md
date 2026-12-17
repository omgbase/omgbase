---
npm:
  "@omgbase/core": minor
  omgbase: patch
crates:
  omgbase-search: minor
  omgbase-surface: minor
  omgbase: patch
---
- **A weak passage no longer scores worse than an unembeddable one** (`spec/search` 3.5 §4 step 2). A block that has a vector of its own but is not among the 200 nearest block vectors now takes its document's rank and cosine (`vector_from: "document"`), exactly as a block with no vector does; a block inside the 200 keeps its own rank, even when its document's is better. Since the 8-token floor (3.3) a short definition matched by the query's words had lost the document rank it used to borrow.
- **`omg mcp` drains every repository it serves.** Each tool takes a `repo`, but the host drained only the repository it was started on: the others were never embedded or backfilled by it. Now every repository whose index is not fresh is scheduled at startup (`[mcp] semantic index of <slug> not current — draining in the background`), and a write schedules the repository written; they are drained one after another, and a repository with semantic switched off or another `embedding.provider` than the server's is skipped silently. The mutation hook is told the repository: `ServerContext.onMutation(repoId)`, `Surface::with_mutation_hook(impl FnMut(&str))`; `EmbedDrainer.schedule(repoId?)` and `DrainerOptions.eligible`, `DrainHandle::schedule_repo`.
- **A failed drain is retried**: after 30 s, doubling to a 10 min cap, until one succeeds; a success or the next write resets the delay; the failure is logged once per streak and the recovery once (`DRAIN_RETRY` / `retryDelay`, `DrainerOptions.retry` / `onRecover`; `drain::Backoff`, `Drainer::spawn_with`). `onError` now fires for the first failure of a streak only.
- **Fixed: the Rust `omgbase find` panicked whenever an embedding provider was configured** (`workspace() opened the store`): the provider's name was read from the settings after the store had been moved into the surface. Not new — the released binaries have it.
- A `where` / `--where` predicate that ends too early is reported as `unexpected end of the predicate` instead of the parser's `unexpected '}'`, a brace the caller never wrote (the re-based offset is kept).
- Specs: search 3.5, surface 6.22, cli 5.11.
