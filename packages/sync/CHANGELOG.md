# Changelog

All notable changes to `@omgbase/sync` are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/) (pre-1.0: a minor bump may break).

## [0.7.13] - 2026-12-17

### Patch
- Dependency pins moved: .

## [0.7.12] - 2026-12-09

### Patch
- Dependency pins moved: .

## [0.7.11] - 2026-12-03

### Patch
- Dependency pins moved: .

## [0.7.10] - 2026-11-19

### Patch
- Dependency pins moved: .

## [0.7.9] - 2026-11-07

### Patch
- Dependency pins moved: .

### Notes
- `spec/surface` 6.7: the `query` MCP tool now accepts `q` as a safe alias for
  its `query` argument. `blocks_search`'s own argument IS named `q`, so an
  agent reaching for that habit on `query` (which takes `query`) was an
  understandable mix-up, not a new argument — and getting a schema error for
  it was an avoidable ergonomics trap. `query { q: "..." }` now runs as
  `query { query: "..." }`, with the result's new `argument_corrections` array
  naming the mistake and asking the caller to use `query` henceforth, the same
  teaching mechanism surface 6.6 introduced for a bare `id`/`path`. Giving
  *both* `q` and `query` in the same call is a real collision, not an obvious
  typo, so it is still refused (`filter_invalid`, `data.fix` the same call
  respelled) rather than silently picking one.

  Implemented through a SEPARATE, small per-tool alias table
  (`TOOL_ARGUMENT_ALIASES` in the TypeScript reference,
  `tool_argument_alias` in the Rust port) rather than an extension of 6.6's
  `_`-prefix bare-engine-argument mechanism — this is a different kind of
  mistake (a name borrowed from another tool), not a `_`-prefix confusion.
  Both engines verified against the shared `spec/surface` fixtures.

  A second reported bug — the `plan` MCP tool's advertised input schema
  including `reason`, which the validator then rejected — was investigated and
  found already resolved in both engines and in `spec/surface/README.md`:
  `plan`'s schema takes `effects`, `select?`, `expect?`, `diffs?` and nothing
  else, so there is nothing to align. No change made for that report.

## [0.7.8] - 2026-11-06

### Patch
- Dependency pins moved: .

### Notes
- `spec/surface` 6.6: a bare `id`/`path`/`ids`/`paths` MCP tool argument (e.g.
  `docs_read { path }` instead of `{ _path }`) now runs as the corrected
  `_`-spelled call instead of being refused outright. The result carries a new
  `argument_corrections` array naming the mistake and asking the caller to use
  the `_` spelling henceforth, so a client that reads results is taught without
  a wasted round trip. The one case still refused exactly as before (surface
  5.0's "no tolerance") is a real collision — the call gives *both* the bare
  and the `_` form — since silently picking one would mean guessing the
  caller's intent rather than fixing an obvious typo. The retired `doc`/`block`/
  `node` arguments are unaffected: still refused, never aliased (ambiguous
  which engine field they'd mean).

  Motivated by repeated real-world agent mistakes against `docs_read`'s
  `_path` argument (the omgbase-notes "OMG MCP complaints" log): the 5.0
  refusal already carried the fix in `data.fix`, but agents kept re-making the
  same mistake across sessions rather than acting on it.

## [0.7.7] - 2026-11-03

### Patch
- Dependency pins moved: .

## [0.7.6] - 2026-11-03

### Patch
- Dependency pins moved: .

## [0.7.5] - 2026-11-01

### Patch
- Dependency pins moved: .

## [0.7.4] - 2026-10-27

### Patch
- Dependency pins moved: .

## [0.7.3] - 2026-10-27

### Patch
- Dependency pins moved: .

## [0.7.2] - 2026-10-26

### Patch
- Dependency pins moved: .

## [0.7.1] - 2026-10-26

### Patch
- Dependency pins moved: .

## [0.7.0] - 2026-10-26

### Minor
- Store 17.0, slice 3a of the modular-core program (TypeScript reference + spec; the Rust twin follows in its own round — a store major ships both engines together, and until it lands a 17.0 database is unreadable by the published Rust binary). The current state is self-contained: `docs.head` is the head token the core mints on every change to a document — content, structure, path or liveness (D1; `current_rev` renamed), `docs.frontmatter_raw` and `blocks.raw`/`trivia` hold the bytes inline (D10: `blobs` is entirely the recorder's; no current read touches it or the delta resolver), `created_at`/`updated_at`/`deleted_at` on `docs` and `blocks` replace the `revisions×commits`/`block_changes×commits` joins and the `created_commit`/`deleted_commit` stamps (D6: `created_at` is the identity's birth, carried through the pool's new `created_at` and across cross-document moves; `updated_at` the entity's own last change), and a `docs_move` is a transition — a new head and, with legacy capture on, a revision of the unchanged tree at the new path; the Receipt and the plan preview list the moved document first (D11). Migration 17 rebuilds `docs`, `blocks` and `resurrection_pool` from the 16.x history tables (the frontmatter resolved once through the recorder, the bytes from `blobs` by hash, the timestamps from the joins). `spec/store` 17.0: the DDL, §3.4 step 17, §5.4 restated as the core's steps plus a capture step 15, §5.6, §6.1, §7, §8 (C1–C7 + H1/H3 — I3 restated as the recorder's capture *agreeing* with the head), `migrations::v16-to-v17-heads-inline-bytes-time`; every store/mutate/sync/surface/cli fixture that projects the renamed columns or gains a revision on a move regenerated. `doctor` renders `head present` / `capture complete`. `HistoryRecorder` gains `frontmatterAtRevision`, loses `currentFrontmatterRaw` and `movePath`; `blockRaw(store, blockId)` takes the block id; `reconstructContent`/`loadMutDoc`/the materializer render from the rows.

  Slice 3b, identity claims (same major — M3/D5): the `id_claims(id, repo_id, prefix, minted_at, holders)` table, written by the core with the row that carries each id it mints (`d`, `b`, `r`, `x`, `e`, `rp`, `src`; `c`/`s` stay claimed by the recorder's own `commits`/`archives` rows, `cp` probes `checkpoints` until D4 retires it) and probed with one statement; `holders` bit 0 the core, bit 1 the recorder (set by its capture — `revisions`/`block_changes` — and released only by `history purge`), a row leaving only when no holder remains. The retention squash deletes every `block_changes` row of a wholly archived commit (the earliest-row rule of 15.0 is retired; `block_changes` is a pure projection and `rebuild-index` re-derives the whole table). `resurrection_pool.deleted_commit` → `deleted_at`, `expires_ts = deleted_at + 30 days` anchored on the row (I6 restated). The claims prune: `omg gc` releases the core's hold on claims older than `identity.claims_retain_days` (a new setting, default null = never) that name no core row and deletes those left with no holder — a pruned id MAY be re-minted on a repository without history, the documented consequence; `GcResult`/`gc --json` gain `claimsReleased` (the human line a `, <n> id claims released` suffix when non-zero); `doctor --size` gains the top-level `id_claims` count and an `id claims  <n> ids claimed` line. Migration 17 extended in place (17.0 is unreleased): the pool rebuild writes `deleted_at`, `id_claims` is created and backfilled from every id the current rows and the history still name (bit 1 where a history row names it); a database a 3a build already moved to 17 finishes the identity half on open. `IdentityClaims` is `claim(prefix, id, repoId, mintedAt)` / `hold(ids)` / `isClaimed` / `prune(now)` / `count()` (`IdClaims` replaces `TableUnionClaims`); `maintainEdges` takes `ts`; `runGc` takes `now`. `spec/store` §2.1 rewritten over the table (+ §3, §5.4, §5.6, §7, new §7.3, §8 C5/C6/H6, §9.4, §10); fixtures: `claims.json` new, every observation case gains an `id_claims` projection, the pool's `deleted_at`, the retention cases' squashed `block_changes` rows, the gc outcome's `claims_released`; `spec/mutate`/`spec/sync` pool rows, `spec/surface`/`spec/cli` squash counts, `spec/cli` `doctor --size` and `gc --json` regenerated. The Rust twin follows in its own round.

  Slice 3c, self-contained recovery payloads (same major — M4): a `pending_materializations` row carries what its replay needs and nothing a history table has to answer — `head` (the token whose bytes it renders; replaces `rev_id`, no foreign key), `rendered_hash`, `prior_hash` (the bytes the engine itself last wrote at the path — the `file_hash` the commit validated the file against, captured at commit time; NULL for a created document) and `created_at`, with `commit_id`'s foreign key gone. The materializer renders from the current rows (`reconstruct`) and recognises the engine's own stale file by `prior_hash` instead of a `revisions` self-join; `recoverRepo` compares the disk to `docs.file_hash` and drops a kept row with the heal (file wins); the retention squash no longer pins a revision for a pending row (spec/store §7.1 rule 2 retired); `HistoryRecorder` loses `renderedHash`/`priorRenderedHash`; `materializeRow` takes no `priorHash` option. Supersession is pinned (spec/store §5.7, `spec/mutate` `materialize.json` +3 cases): a later write to a path that still owes a file replaces the row's target and keeps the earliest `prior_hash`, a rename carries the obligation of a write at `from_path` (that row goes), a remove drops the write; there is no cap on pending rows — unresolved recovery work is never discarded for a storage limit. Migration 17 extended in place: the table is rebuilt with `head = rev_id`, `prior_hash` = the previous revision's `rendered_hash` resolved once from the 16.x history, `created_at` = the commit's `ts`; a 3a/3b database at 17 finishes the step on open. New invariant C8 (a pending row names its document's current head and the bytes it renders to; a `remove` row a tombstoned document). `spec/store` §3.1, §3.4 step 17 (5), §5.4, §5.7, §7.1, §7.3, §8, §9.4, §10; `spec/mutate` §4 step 5, §9; `spec/sync` §4.3; fixtures regenerated (`migrations::v16-to-v17-…` gains two pending rows; the retention case that pinned a pending row's revision now archives it). The Rust twin follows in its own round.

  Slice 3d, the slim feed and the checkpoints collapse (same major — M5/D7, D4; `spec/surface` 6.0, `spec/sync` 4.0): the change feed is the core's. `feed(repo_id, epoch, seq, commit_id, ts, origin, actor, reason, batch_id, plan_id)` and `feed_entries(repo_id, epoch, seq, doc_id, path, head, hash, kind, from_path)` are written in every commit transaction — one slim row per commit, one entry per touched document with its kind (`created` | `changed` | `deleted` | `moved`, `from_path` on a move) — and `changes_since` reads them and never `commits`/`revisions`; the repository EPOCH (`repos.epoch`, an `ep_` id minted with the repo) scopes every `seq`, so a cursor is the pair `(epoch, seq)`: `changes_since { cursor?, epoch?, limit?, origin? }` → `{ digests, cursor, epoch, oldest, head, truncated }`, each digest `{ commit, seq, ts, origin, actor, batch_id, plan_id?, summary, revisions: [{ _id, _path, _hash, kind, from_path? }] }`, and a cursor the feed no longer serves — another epoch, past the head, pruned behind `oldest − 1` — is the new error `expired_cursor { epoch, oldest, head }` (`retriable: false`, the message pinned), after which a consumer runs the rescan procedure of `spec/sync` §6 (`query docs { select _id, _path, _hash }`, reconverge, resume from `head`); `cursor: 0` is always valid and `oldest > 1` shows the gap. The core mints the commit id and claims it (`c` joins the claimed prefixes; `cp` is retired); the recorder's `commits` row — `epoch`, `batch_id`, no `checkpoint_id` — is its twin under the same id and seq (`HistoryRecorder.recordCommit` replaces `newCommit`, `dispositionCounts` replaces `changesSince`); `batch_id` is the first committing member's commit id of an observed batch (`= commit_id` for a batch of one and every api commit); `plan_id` rides the feed row for an effect-driven api commit. Feed retention (`spec/store` §7.4): floors `feed.retain_days` (10) and `feed.retain_entries` (10 000) pruned by `gc` (`GcResult.feedPruned`, `gc --json` `feedPruned`, the human line's `, <n> feed rows pruned`), cap `feed.max_entries` (100 000) enforced at write time — "the feed is catch-up, a rescan is recovery, the log is history". `checkpoints` and `commits.checkpoint_id` are dropped: an observed batch writes the repository's reserved `sync_state (repo_id, '', '')` status row (`last_batch_ts`, `last_batch_id`, `last_batch_files`) with the pool sweep in one transaction, and its result is `{ batchId, ingested, suppressed, deleted, conflicted }` (`BatchResult`; `checkpointId` gone — `omg sync --json` says `batchId`, `null` for an empty sweep). `repos_status` reports `feed: { epoch, oldest, head }` and drops `commits`/`unconverged`; `sync_status` reports `epoch`/`oldest`/`head`, `lastBatch`, `capabilities` (no `lastCommitSeq`/`lastCheckpoint`); `version` gains `epoch`; `omg log` gains `--epoch` and renders the entries' kinds; `omg doctor` drops the identically-true `convergence` check; `doctor --size` files the feed under `sync`. `@omgbase/sync`: `ChangesPage` carries `epoch`/`oldest`, `EngineClient.changesSince(cursor, { epoch, … })`, `listDocs()`, `FeedExpired`; the `Coordinator.syncOut(cursor, epoch)` applies digests by kind, runs the rescan on an expired cursor and returns `{ cursor, epoch, written, removed, rescanned? }`. Migration 17 extended in place: the epoch minted per repository, `feed`/`feed_entries` backfilled from the 16.x `commits`/`revisions` (`created`/`changed` from the revisions, `deleted` from the tombstones, `moved` only from a `move <from> -> <to>` reason — resolution 12), `commits` rebuilt, the status row from the latest checkpoint, `checkpoints` dropped; a 3a–3c database at 17 finishes the step on open. New invariants C4 (the dense feed), F1–F3, H4. `spec/store` §2.1, §3.1, §3.4, §5.4, §5.6, §7, §7.2, §7.4, §8, §9.4, §10; `spec/surface` §3, §4, §6, Decisions (6.0); `spec/sync` §4.1, §4.4, §6, §8, Decisions (4.0); `spec/mutate` §4, §9; `spec/cli` `log`/`gc`/`doctor`/`status`/`sync`. Fixtures: `spec/store/cases/feed.json` new (6), every observation case gains `feed`/`feed_entries` and its `c` claims, `migrations::v16-to-v17-…` extended; `spec/surface` `reads::changes-since-epoch-and-expiry` and `changes-since-kinds-move-and-delete` new; `spec/sync` `protocol::sync-out-expired-cursor-rescans` new, `checkpoint.json` projects `sync_state`; `spec/mutate` and `spec/cli` regenerated. The Rust twin follows in its own round (the Rust surface/sync/store runners and version pins are red until then).

  Slice 3e-i, open-only edges, the D9 drops, the six size categories, the three-file schema and the epoch re-mint (same major — M6, D8, D9; `spec/graph` 3.0): the current state asserts, the recorder remembers. `edges` holds the open relations alone — closing an edge deletes its row; `from_commit`/`to_commit` and `idx_edges_temporal` are gone, `idx_edges_src`/`idx_edges_dst` lose their `WHERE`, `dst_kind` loses `'collection'`, and no reader filters an interval any more (`has_anchor()` included; `reads::has-anchor-open-edges` stays as the pin) — while the interval record is the history bundle's `edge_transitions` (16.x's `edges` row verbatim), written by the recorder from the transition's edge list `maintainEdges` hands it (`HistoryRecorder.recordEdgeTransitions`; `retargetEdges` mirrors phantom adoption and a move's re-phantoming on the open row so the record agrees with the edge it describes); the recorder holds the opened edge's claim. Dropped (D9): `properties.created_commit`/`deleted_commit` with the four partial predicates and every `deleted_commit IS NULL` filter (`writeDocProperties` loses its `createdCommit` argument; no read changed — a property row is live exactly while its document's rows are), `collections`, `inferred_edges`. `schema.sql` is three files (`spec/store/schema.sql` core, `schema-history.sql`, `schema-semantic.sql`; `DDL`, `HISTORY_DDL`, `SEMANTIC_DDL`, `ALL_DDL` in `schema.ts`), all executed on every fresh database through Phase 3; the store runner pins the partition. `doctor --size` renders the six categories (`content`, `identity` — `id_claims`, `resurrection_pool` — `recovery` — `pending_materializations` — `history`, `search`, `sync`) and a `feed  epoch <ep>, <n> entries, seq <oldest>..<head>` line; the JSON gains `feed: { epoch, oldest, head, entries, retain_days, retain_entries, max_entries } | null` (the selected repository's, else the store's only one); `SIZE_CATEGORIES` is the six, `sizeReport(store, { repoId? })`. The epoch re-mint (`spec/store` §7.5): `Store.remintEpoch(repoId, ts)` mints a new `ep`, empties the repository's feed, and the next commit is `seq = 1` — the rule for a restore or a rebuild-from-files, neither of which exists in the reference yet; the `remint_epoch` fixture step pins it. Migration 17 extended in place (a 3a–3d database at 17 finishes on open): `edges` copied into `edge_transitions` and rebuilt open-only, `properties` rebuilt, the two tables dropped, the `e` claims refiled. Spec text: `spec/graph` 3.0 (§3.3, §3.5–§3.6, §6, §7, §8, Decisions; `intervals.json` → `spec/store/cases/history/edge-transitions.json`, `open-edges.json` new, every `edges` projection without the two columns); `spec/store` §3.1–§3.4, §5.4, §7.2, §7.4–§7.5, §8, §9.1, §9.4–§9.5, §10, Decisions; `spec/surface` and `spec/cli` where the interval filter and the four categories were named. Fixtures regenerated: store (`feed::remint-epoch-starts-the-feed-over` new, `migrations::v16-to-v17-…` with edges/properties/the dead tables, `schema::fresh`), graph (columns only, plus the one closed row `resolve::deleted-target-re-extraction-phantoms` projected), surface (the query-syntax card's `_dst_kind`), cli (`doctor-size*`, `gc-vacuum`'s size step, `help-card-doctor`). Not here, by design (3e-ii): the `capabilities` manifest table and report member, the `alerts` table and channel, the interop runner's core-composition mapping. The Rust twin follows in its own round (`omgbase-graph` 3.0 with it).

  Slice 3e-ii, the capability manifest and the alert channel (same major — the last Phase 3 slice; phase-1-contracts §1.5, §1.14, §1.16 step 11, §2.1, §2.3, §2.7, §7 resolutions 1, 17, 18 and the alert channel): two core tables. `capabilities(repo_id, capability, state, interface_v, data_v, config, config_hash, coverage, writer_requires, updated_at)` is the per-repository manifest — written at `ensureRepo` (history `enabled`, interface/data 1, coverage `[{ from: <birth>, to: null }]`, `writer_requires 1`; semantic `enabled` iff `embedding.provider` resolves for the repository, else `disabled` — resolution 1, stored vectors never consulted) and by migration 17 step (13) for every existing repository (the history interval anchored on its first commit's `ts`); until the Phase 4 `history enable|disable|purge` / `embed enable|disable` verbs own it, every settings write re-derives the semantic row (a flip opens or closes a coverage interval, a config change moves the hash alone). `version.capabilities` and `capability_unavailable`'s state are the table's rendering (`sync/capability-state.ts` reads the row; the wire shape `{ history: { state }, semantic: { state } }` is unchanged, so no surface fixture moved); `doctor --size` gains `capabilities: [{ capability, state, coverage_from, config }] | null` and the `history  enabled since <ts>` / `semantic  enabled (<model>)` lines, files both tables under `sync` (the contracts' §7.5 assignment for the manifest; the alerts beside it) and emits the contracts' claims-share advice (`identity claims are <share> of the database: …` past 10 %; the feed-cap line is not emitted — it needs a counter the DDL has no home for). `requireWriter(db, repoId)` is step 0 of every write (observe, api commit, observed tombstone): a writer without the history module on a repository whose manifest requires capture is refused with `capability_unavailable { capability: "history", state: "unavailable" }` (retriable; `HISTORY_WRITER_REQUIRED_MESSAGE` pinned) and raises the `writer_refused` alert — trivially true on every 17.0 composition, pinned by a unit test for Phase 4. `alerts(repo_id, code, severity CHECK info|warning|error, message, since, detail, cleared_at)` is the alert channel: `raiseAlert` (idempotent — message/detail refreshed, `since` kept, nothing written when unchanged), `clearAlert`, `listActiveAlerts`, `activeAlerts` (re-derives the derivable condition on every read); the raisers of 17.0 are the materialization backlog (`materialization_backlog`, warning: pending rows older than `recovery.alert_after_minutes`, a new setting, default 10 — re-derived on every read of the channel and after every replay), a replay that threw (`materialization_failed`, error — the row intact, the error propagating, cleared by the next clean pass; resolution 18) and the writer refusal above. Every MCP tool result that is a JSON object gains a trailing `alerts: [{ code, severity, message, since, detail? }]` member ONLY when the call's repository has an active alert (a quiet repository's results are byte-identical; never on an error envelope or an array result); the CLI prints `alert[<severity>] <code>: <message>` lines to stderr after a verb (not for help, the workspace-less verbs, `mcp`, `shell`, `--server`); `doctor` gains an `alerts` check (`ok` iff none active; the detail names them) and its help summary says so. The interop runner maps the core composition (`OMGBASE_CAPABILITIES=core`): every `provider_unavailable` outcome of a case's expectation becomes `capability_unavailable { semantic, disabled, fix }` in the RUNNER (`coreModeInteropExpect`, keyed on the composition, never in the fixture; the run refuses to regenerate), so `interop::read-query [ts→ts]` is green under core. Migration 17 extended in place (steps (13)–(14): the two tables, the manifest rows per repository; a 3a–3e-i database at 17 finishes on open); the migration fixtures run under the fixture clock `2026-09-27T00:00:00.000Z` (§9.3 — the manifest's `updated_at` is otherwise unprojectable). The recorder-only suites `garbage.json`, `delta.json`, `retention.json` moved under `spec/store/cases/history/` unchanged (§9.5). Spec text: `spec/store` §3.1, §3.4, new §5.8, §7.2, §8 A1, §9.1, §9.3–§9.5, §10, Decisions; `spec/surface` §4 "Alerts" (the envelope member; `version.capabilities` from the manifest), §6 (the `recover` step, `reads::alerts`), §7.3 (the core-composition mapping); `spec/cli` §3.1 (the stderr lines), `doctor` (the check, the size lines and JSON member, the advice), §8 (the `sql` device); `spec/sync` §3 (`recovery.alert_after_minutes`, the settings-write refresh); `docs/data-model.md`, `docs/mcp-api.md`. Fixtures: store `schema::fresh` and every `migrations::` case's `tables` gain the two tables, `migrations::v16-to-v17-…` projects `capabilities` (history enabled from `c_1`'s ts, semantic disabled) and the empty `alerts`; surface `reads::alerts` new, nothing else moved; cli `admin::doctor-alert` new (the failing `alerts` check in both modes and the stderr line after `find`'s `no hits`), `admin::doctor*` gain the `ok alerts` line, `invoke::help-card-doctor` the summary, `admin::doctor-size*` the two file lines and the `capabilities` member. The Rust twin follows in its own round; these fixtures are its contract.

  Release prep (2026-10-26; same major — Brendan's two decisions, fixture first, both engines in one round): **(a) cursor 0 on a pruned feed is expired.** `changes_since` fails `expired_cursor { epoch, oldest, head }` when the epoch is not the repository's, or `cursor > head`, or `cursor < oldest − 1` — for every cursor, 0 included (the slices' rule `0 < cursor < oldest − 1` made cursor 0 always valid, so a consumer with no stored cursor on a pruned feed was silently served from `oldest` and never saw the deletions the pruned rows carried). An empty feed and a feed that still begins at 1 serve cursor 0; a feed pruned to `oldest ≥ 2` expires it and the first-time consumer bootstraps by the `spec/sync` §6 rescan — "a first-time consumer must not silently miss deletions". With it: `omg log --since <an instant before the oldest retained row>` resolves to `oldest − 1` ("everything the feed holds") instead of 0; the semantic drain's watermark rule drops its `> 0` guard (a watermark of 0 on a pruned feed rescans); the `changes_since` tool description says a first read of a pruned feed rescans. Fixtures: `reads::changes-since-epoch-and-expiry`'s `{}` after the gc is now the envelope; `protocol::sync-out-cursor-0-on-a-pruned-feed-rescans` is new (with the coordinator fixtures' `engine { ts, gc: { retain_days, retain_entries } }` step); `spec/surface` §3, `spec/sync` §6/§8, `spec/cli` `log`, `spec/store` §10 record it. **(b) `idx_claims_repo_prefix` is dropped.** The `id_claims` table and its primary key stay; the `(repo_id, prefix, minted_at)` index goes from `schema.sql`/`DDL`, and migration 17 runs `DROP INDEX IF EXISTS idx_claims_repo_prefix` at both entry points (a 3b–3e-ii database at 17 loses it on the next open). About half of the ≈ 130 B per minted id (`docs/modular-core/baseline.md` §2) was this index; the claims prune is gc-time and the size line on demand, both scan, the mint probe is the primary key's; re-adding an index later is additive. Fixtures: `schema::fresh` loses the entry; `spec/cli`'s five size reports lose the index's `sqlite_schema` row (96 → 95). Measured (`baseline.md` §2 "17.0 (release prep)"): `id_claims` bytes roughly halved against the 3e-ii rows at the same 5,715 rows.

## [0.6.4] - 2026-10-23

### Patch
- Dependency pins moved: .

## [0.6.3] - 2026-10-22

### Patch
- Dependency pins moved: .

## [0.6.2] - 2026-10-21

### Patch
- Dependency pins moved: .

## [0.6.1] - 2026-10-21

### Patch
- Dependency pins moved: .

## [0.6.0] - 2026-10-20

### Minor
- **Surface 5.0 / mutate 4.0 / sync 3.0 / search 3.0 / graph 2.0 / CLI 5.0 — "underscore = engine": on every record kind a BARE name is a user-authored entry and an UNDERSCORE-prefixed name is engine-provided, however derived.** The `_` prefix declares an engine field on a record; the bare namespace is the user's on every record — docs, blocks, nodes, links, revisions and the root row alike, because any record may carry user data later. `$` stays OQX's (`$it $key $depth $stop $leaf $frontier $ordinal`); omgbase adds no `$` names. Collections stay bare (`from docs`, `^docs`, `0^docs`, `docs count { … }`, `entries(^$it)` yields `docs blocks nodes links revisions`) — `from` names a collection, not a row property — and so do the row functions in call position (`text("x")`, `semantic(…)`, `under(…)`, `refs(x)`, …): a call is never an entry read. The self aliases are gone (`doc` on a document, `block` on a block, `section` on a node): `$it` is the self; a bare `doc` is now an authored key like any other. **Arguments and effect targets that address an engine field spell it with the underscore, and there is no tolerance**: a bare `id`/`path`/`ids` argument is an argument error whose message names the `_` spelling and whose `data.fix` is the corrected call. The Rust twin (`omgbase-surface`, `omgbase-mutate`, `omgbase-sync`, `omgbase-search`, `omgbase-graph`, the `omgbase` binary) follows in a separate round: until it lands the Rust spec runners and the cross-engine interop suite (`spec/surface` §7, `interop.json`) are red by design.

  **The language (spec/surface §1.2).** Row names, 4.11 → 5.0:

  | kind | engine names (attributes · handles · relations), 5.0 | bare names |
  | --- | --- | --- |
  | docs | `_id _path _raw _hash _updated_at _created_at _title _tags _format` · `_data _frontmatter _inline` · `_blocks _nodes _out_links _in_links _revisions` | every authored property (frontmatter + inline by the property rule): `title`, `tags`, `id`, `path`, `data`, `doc`, `format` included — nothing is reserved |
  | blocks | `_id _path _doc_id _raw _hash _updated_at _created_at _type _text _attrs _depth _ordinal` · `_doc` · `_children _nodes _out_links _section` | an `attrs` key (`checked`, `level`, `lang`; `_attrs.<k>` ≡ `<k>`) |
  | nodes | `_id _path _doc_id _block_id _kind _name _value _attrs` · `_doc _block` · `_blocks _subsections _children` | an `attrs` key (`checked`, `first_ordinal`, …) |
  | links | `_id _path _doc_id _block_id _via_id _dst_id _dst_path _uri _field _dst_kind _predicate _provenance _anchor` · `_doc _dst _block` · — | none (closed) |
  | revisions | `_id _path _rev _seq _doc_id _commit _ts _origin _actor _reason _hash _is_current _archived` · `_doc` · — | none (closed) |
  | root | `_id` (`^_id`, `0^_id`) · — · the five collections | — |

  `_data.<k>` ≡ `<k>` (the merged authored view; `entries(_data)`), `_frontmatter.<k>` / `_inline.<k>` one source each — and the one way to an authored key that itself begins with `_`. `_tags` = authored `tags` ∪ body `#hashtags`; bare `tags` = the authored key alone. `_title` = the computed title; bare `title` = the authored key. Inside `follow` `$depth`/`$ordinal`/`$stop` are OQX's; a block's own nesting is `_depth`, its sibling position `_ordinal`. The hit envelope is `{ _id, _path, …projection }` (`bare: true` drops it, as today); a row rendered as a value is `{ _id, _path }`; `select _id, _path` collapses onto the envelope and an alias `_id:`/`_path:` on anything else is refused. **Unknown names (§1.5)** are one tier: a bare name no object of the kind carries is a property read that yields absent — `hints` on a read ("no document in this repository carries a property `x`; did you mean `_title`?" — the nearest match drawn from the authored keys and the engine names, so a bare `title`/`id`/`path`/`tags`/`format` is pointed at its `_` spelling), a refusal in a write selector; a bare name on `links` or `revisions` (closed: no authored data reaches them) is `filter_invalid`; a `_x` that is no engine name of the kind is `filter_invalid` naming the kind's engine names (the closed set — the one place a loud error is right). The `data.<k>` suggestions and the engine-attribute confusion tiers are gone.

  **Migration — the language.**

  | 4.11 | 5.0 |
  | --- | --- |
  | `id`, `path`, `raw`, `hash`, `updated_at`, `created_at`, `format` (docs) | `_id`, `_path`, `_raw`, `_hash`, `_updated_at`, `_created_at`, `_format` |
  | `title` (computed), `tags` (authored ∪ hashtags) | `_title`, `_tags`; the authored keys alone are the bare `title`, `tags` |
  | `data.<k>`, `frontmatter.<k>`, `inline.<k>`, `entries(data)` | `_data.<k>` (≡ bare `<k>`), `_frontmatter.<k>`, `_inline.<k>`, `entries(_data)` |
  | `data.path`, `data.title`, `data.tags`, `data.id` (the escape hatch) | the bare `path`, `title`, `tags`, `id` — nothing is reserved |
  | `blocks`, `nodes`, `out_links`, `in_links`, `revisions` on a document | `_blocks`, `_nodes`, `_out_links`, `_in_links`, `_revisions` |
  | `doc` on a document (the self), `block` on a block, `section` on a node | `$it` (a bare `doc`/`block`/`section` is an authored key) |
  | `doc.<x>` on a block, node, link or revision; `block.<x>` on a node or link; `dst.<x>` on a link | `_doc.<x>`, `_block.<x>`, `_dst.<x>` (with `<x>` respelled: `_doc._title`, `_doc.layer`, `_dst._path`) |
  | blocks: `doc_id type text attrs depth ordinal`; `children`, `section` | `_doc_id _type _text _attrs _depth _ordinal`; `_children`, `_section` (`attrs.checked` → `_attrs.checked` ≡ `checked`) |
  | nodes: `doc_id block_id kind name value attrs`; `blocks`, `subsections`, `children` | `_`-prefixed |
  | links: `doc_id block_id via_id dst_id dst_path uri field dst_kind predicate provenance anchor` | `_`-prefixed |
  | revisions: `rev seq doc_id commit ts origin actor reason hash is_current archived` | `_`-prefixed |
  | `^id`, `0^id`, `^$it.id` | `^_id`, `0^_id`, `^$it._id` |
  | `follow out_links collect { from dst }`, `follow in_links collect { from doc }` | `follow _out_links collect { from _dst }`, `follow _in_links collect { from _doc }` |
  | `from docs`, `^docs`, `docs count { }`, `entries(^$it)`; `text("x")`, `under(…)`, `refs(x)` | unchanged |
  | a bare `blocks`/`nodes`/`revisions` inside a block (a relation of some rows) | always the loud bare-target error (`^blocks`): the relations are `_blocks`/`_nodes`/`_revisions` |

  **Tool results (spec/surface §2–§4; spec/mutate §11, spec/sync §6, spec/search §1.3/§4, spec/graph).** Every result key that carries a row attribute is spelled as that attribute; a key naming a role keeps its name.

  | result | 4.11 | 5.0 | kept as roles |
  | --- | --- | --- | --- |
  | `query` hits; rows as values | `{ id, path, … }` | `{ _id, _path, … }` | `truncated cursor consumer count exists none values hints` |
  | `docs_read`, `docs_read_at`, `docs_read_many.items[]` | `{ id, path, rev, properties, raw, ids?, hashes?, parents?, renderedHashMatch? }`, `properties.computed { title, tags }` | `{ _id, _path, rev, properties, _raw, … }`, `properties.computed { _title, _tags }` (the computed rows the attributes read; the authored groups stay bare) | `rev ids hashes parents renderedHashMatch properties errors truncated` |
  | `blocks_read`, `nodes_block_read`, `blocks_read_many.nodes[]` | `{ id, type, label?, text?, raw?, hash?, attrs?, ordinal?, depth?, parent_id?, children? }` | `{ _id, _type, label?, _text?, _raw?, _hash?, _attrs?, _ordinal?, _depth?, parent_id?, _children? }` | `label parent_id nodes truncated unresolved` |
  | `docs_list.items[]`; `docs_tree.entries[]` | `{ id, path, updated_at, blocks }`; `{ id?, path, kind, docs, blocks, updated_at }` | `{ _id, _path, _updated_at, blocks }`; `{ _id?, _path, kind, docs, blocks, _updated_at }` | `blocks docs kind prefix depth total truncated cursor` |
  | `graph` | `documents[] { id, path, degree, frontier, … }`, `links[] { id, doc_id, block_id, via_id, dst_id, dst_path, uri, dst_kind, predicate, provenance, anchor, field }`, `frontier[] { id, path, degree }` | `_`-prefixed row keys | `roots degrees direction degree frontier truncated queries sel_<i>` |
  | `blocks_search.hits[]` | `{ id, doc_id, path, type, text, score }` | `{ _id, _doc_id, _path, _type, _text, score }` | `score truncated` |
  | `blocks_resolve[]` | `{ id, locator, preview, evidence }` | `{ _id, locator, preview, evidence }` | `locator preview evidence` |
  | the Receipt (`apply`, `execute`, every sugar tool) | `revisions: [{ id, path, hash }]` | `revisions: [{ _id, _path, _hash }]` | `plan_id commit new_ids committed summary` |
  | the Plan (`plan`, `execute { plan }`) | `preconditions.docs[{ id, path, base_revision, hash }]`, `preconditions.blocks[{ id, content_hash }]`, `opset.moves[{ id, from, to }]`, `opset.tombstones[{ id, path }]`, `preview.revisions[]` | `preconditions.docs[{ _id, _path, base_revision, _hash }]`, `preconditions.blocks[{ _id, content_hash }]`, `opset.moves[{ _id, from, to }]`, `opset.tombstones[{ _id, _path }]`, `preview.revisions[{ _id, _path, _hash }]` (so every `plan_id` moves) | `effects` (as given), `opset.ops` (the kernel-op grammar), `set_frontmatter[{ doc, raw }]`, `preconditions.parents[{ doc, parent, parent_children_hash }]`, `absent_paths`, `new_ids`, `preview.results/diffs/summary/identity/retarget`, `selection` |
  | `docs_move` | `dangling[{ doc_id, path, block_id, target, anchor, field? }]` | `dangling[{ _doc_id, _path, _block_id, target, _anchor, _field? }]` | `retargeted target` |
  | `links_stale` | `stale[{ doc_id, path, block_id, predicate, provenance, dst_kind, target, authored, anchor, reason }]`, `summary.bySource[{ path, count }]` | `stale[{ _doc_id, _path, _block_id, _predicate, _provenance, _dst_kind, target, authored, _anchor, reason }]`, `bySource[{ _path, count }]` | `target authored reason externalCount totalOpenEdges staleCount byTarget` |
  | `links_retarget`, `links_repair` (and `plan.preview.retarget[].hits`) | `hits[{ id, path, oldRaw, newRaw }]` | `hits[{ _id, _path, oldRaw, newRaw }]` | `pairs oldRaw newRaw` |
  | `observe`, `observe_many[]`, `observe_delete` | `{ id, path, rev, commitId, … }` | `{ _id, _path, rev, commitId, converged, echo, conflicted, dispositions }` / `{ _id, _path, deleted }` | everything else |
  | `docs_diff[]`; `docs_diff_unified` | `{ kind, id, before?, after? }`; `{ id, path, from, to, diff }` | `{ kind, _id, before?, after? }`; `{ _id, _path, from, to, diff }` | `kind before after from to diff` |
  | `docs_history` | `docs[{ id, path, deleted, currentRev, versions[{ rev, seq, commit, updated_at, origin, actor, hash, isCurrent, archived }] }]` | `docs[{ _id, _path, deleted, currentRev, versions[{ _rev, _seq, _commit, _ts, _origin, _actor, _hash, _is_current, _archived }] }]` — a version is a `revisions` row, under the row's names | `deleted currentRev truncated` |
  | `changes_since.digests[]` | `revisions: [{ id, path, hash }]` | `revisions: [{ _id, _path, _hash }]` | `commit seq ts origin actor summary cursor head truncated` (a digest describes a commit, not a row kind) |
  | `repos_status` | `{ id, slug, … }` | `{ _id, slug, … }` (the root row's `_id`) | the rest |
  | `blocks_history[]`, `repos`, `sync_status`, `version`, `docs_outline` | — | unchanged | — |
  | error data | `doc_missing { id?, path? }` (the arguments as given), `block_missing { id }`, `ambiguous_heading.candidates[{ id, doc_id }]`, `parent_missing { section, path, fix }`, `stale_expectation.current { hash, markdown }`, `stale_plan.current { revision, hash }` | `{ _id?, _path? }`, `{ _id }`, `[{ _id, _doc_id }]`, `{ section, _path, fix }`, `current { _hash, markdown }`, `current { revision, _hash }` | `doc rev section fix reason hint expected_revision retriable` |

  **Tool arguments (spec/surface §4 "Arguments").** An argument that addresses a row attribute is spelled as the attribute: `docs_outline docs_read docs_append docs_move docs_delete docs_set_meta docs_update docs_diff docs_diff_unified docs_read_at docs_history` take `_id?` / `_path?` (at least one); `blocks_read blocks_update blocks_split blocks_append blocks_history nodes_block_read nodes_set` take `_id`; `blocks_read_many blocks_check` take `_ids`. Role arguments keep their names: `docs` (a list of refs), `blocks` (an op's operand list), `to`, `at`, `roots`, `select`, `expect`, `effects`, `plan`, `plan_id`, `reason`, `diffs`, `markdown`, `text`, `content`, `frontmatter`, `set`, `unset`, `section`, `checked`, `separator`, `prop`, `value`, `resolution`, `depth`, `limit`, `cursor`, `budget_tokens`, `include_ids`, `include_deleted`, `at` (a revision), `rev`, `from_rev`, `to_rev`, `path_glob`, `docs_tree.path` (a prefix), `docs_create.path` and `to_path` (where to create / move — no row carries the path yet), `observe*.path` / `files[].path` (a file event's path), `from_target`, `to_target`, `repairs`, `q`, `query`, `bare`, `origin`, `degrees`, `direction`, `predicate`, `max_documents`, `summary`, `repo`. **No tolerance**: `{ id }`, `{ path }`, `{ ids }` are `filter_invalid { hint: "arguments", fix }` — "`id` is not an argument — the document's id is `_id` (an engine field: the bare namespace is the user's)", the `fix` the same call respelled; `doc`/`block`/`node` keep their retired-name messages, now pointing at `_id`/`_path`.

  **Effects (spec/mutate 4.0, §11).** Targets `{ kind: "document", _id? | _path? }`, `{ kind: "block", _id }`, `{ kind: "node", _id }` (`{ kind: "section", heading_id }` and the bare forms — a path, a `b_`/`d_`/`n_` id, `$new.n` — are unchanged); fields `_frontmatter.<key>` (set/unset) and `_attrs.checked` (a block's checkbox) beside the role names `content` and `markdown`; a node's field stays its editor's property name (`value`, `name`, `checked`); `expect.content_hash` / `parent_children_hash` / `revision` are roles. A selector's `row` origin and a `-> ` expression's row ref are `{ _id, _path }`. The sugar builders, the fixtures and every `fix` follow.

  **CLI 5.0.** Every verb's `--json`/`--jsonl` carries the tool result verbatim, so the shapes above are the CLI's; the human hit table's envelope columns are `_id` and `_path`; the shell's row ref reads `_id` (label `_path`) and `.field` reads any projected key (`@1._id`, `@t[1]._path`); the `$id`/`id`/`$path`/`path` tolerance of `REF_KEYS` is gone. **Dataview** (`@omgbase/dataview`, major): `file.path` → `_path`, `file.mtime` → `_updated_at`, `file.tags`/`etags` → `_tags`, `file.size` → `size(_raw)`, `file.inlinks`/`outlinks` → `_in_links collect { from _doc }` / `_out_links collect { from _dst }`, `file.tasks`/`lists` → `_blocks collect { where _type == … }`, task `text` → `_text`, `blockId` → `_id`, the page through a task `_doc.<k>`; `checked` and every authored key stay bare. **`@omgbase/oqx-syntax`** lists the 5.0 host vocabulary (roots bare, engine names `_`-prefixed). `@omgbase/sync`'s coordinator reads `_id`/`_path`/`_hash` off a `changes_since` revision.

  **Specs.** `spec/surface` 5.0 (README §1.2 rewritten around the rule, §1.4, §1.5, §2–§4, the Decisions entry of 2026-10-20; every fixture respelled and regenerated — 579 cases, planned ≡ in-memory, no allowlist), `spec/mutate` 4.0, `spec/sync` 3.0, `spec/search` 3.0, `spec/graph` 2.0, `spec/cli` 5.0; `spec/store`, `spec/properties`, `spec/format`, `spec/reconcile`, `spec/oqx` untouched (their rows are not surface rows — the properties table's computed `$title`/`$tags` keys are stored keys, unchanged). `scripts/rename-engine-names.mjs` rewrites a 4.x query to the 5.0 spelling (span-exact, formatting kept) — the tool the fixtures were migrated with, and the one a 4.x user migrates saved queries with.

  **Decisions taken while applying the rule (not settled by the decision text; each follows "a key that carries a row attribute takes the prefix, a role keeps its name").** `blocks_read`'s nested `children` is the relation `_children`; `properties.computed` is `{ _title, _tags }` (the authored groups stay bare); `docs_history` versions are `revisions` rows (`_ts`, `_is_current` — not `updated_at`/`isCurrent`); `repos_status.id` is the root row's `_id`; the `omg links`/`show` rows (`docLinks`, CLI-only) are `{ _predicate, _doc_id, kind, count, samples? | _block_id }`; the effect `field` `attrs.checked` is `_attrs.checked` beside `_frontmatter.<key>` (a block's `markdown`, a document's `content`, a node's `value`/`name`/`checked` are the editor's own words); the internal `$new.n` object form is `{ kind: "symbol", _id }`; the yaml/json frontmatter refusal's data is `{ doc?, _path, _format, field }`; a document move's conflict focus names the field `_path`; `docs_create.path`, `to_path`, `docs_tree.path`, `observe*.path` and the `create` effect's `path` stay bare (no row carries the path yet — a destination is a role); bare names on `links`/`revisions` stay a loud `filter_invalid` (a closed row shape has no authored data to read, and 4.6's silent-column trap is what §1.5 exists for); the nearest-match rule is prefix-blind (`commited` → `_commit`, `titel` → `title` over `_title` by the shorter-candidate tie) with an exact-twin fast path (`id` → `_id`, `_layer` → `layer`). The lower-spec crates (`omgbase-surface`, `-mutate`, `-sync`, `-search`, `-graph`) are listed above ONLY because `pnpm release check` enforces spec tracking both ways (a spec that moved needs a note bumping its crate); their code is unchanged in this round — the Rust twin must land before the release is cut, and `crates/omgbase-surface/src/descriptions.rs` is regenerated then (`scripts/gen-tool-descriptions.mjs`). Not literally "every `plan_id` moves": a plan whose effects name no document target and no `_frontmatter`/`_attrs` field (a pure `insert` into a block) digests as before. **The Rust twin** (the follow-up commit on this branch) respells the six crates and the `omgbase` binary file by file after the TS; `omgbase-store` (patch — spec/store 16.0 is unchanged: the JSON its effect targets, inbound-link rows, plan preconditions and error data render — `{ kind, _id | _path }`, `{ _doc_id, _path, _block_id, _anchor, _field }`, `{ _id?, _path?, _format, field }` — moves to the `_` spelling) and the `omgbase` crate (minor: CLI 5.0 — hit table `_id  _path`, `REF_KEYS` without the `$id`/`id`/`$path`/`path` tolerance, every verb's `_id`/`_path` calls and reads, the help text) join the note's crate list for `release check`. One admission-order fix rides along in `omgbase-mutate`: `Plan::admit` now digests the plan's core AS GIVEN before the entry-level parse, as the reference's `admitPlan` does, so a plan edited after planning (a stray or misspelled key inside `preconditions.docs[]`) is `plan_mismatch`, not `filter_invalid`; and the store's `find_doc_by_ref` reads a path in either form, as the reference's `findDoc` does through `storagePath`.

## [0.5.21] - 2026-10-19

### Patch
- Dependency pins moved: .

## [0.5.20] - 2026-10-17

### Patch
- Dependency pins moved: .

### Notes
- Delta tree nodes (spec/store 16.0, §4.1 "Delta nodes", §4.4 "Checkpoints"). A revision's body root, a container's children and its frontmatter may be stored as a **delta against the same list of the document's previous revision** (`seq − 1`, the base implicit) — `tree_nodes.entries` `{"d":[["=",n],["~",<entry>],["+",<entry>],["-"]]}` and a frontmatter blob `{"f":[["=",n],["~","<line>"],…]}`, told apart from the 15.x full forms by the first byte (`[`/`-` vs `{`), the ops Myers' shortest edit script grouped (the same algorithm `docs_diff_unified` pins). A revision is a **checkpoint** (every list full and self-contained, the frontmatter raw) at `(seq − 1) % 16 == 0`, when it has no live predecessor, and per list whenever the delta would not be strictly smaller. A reader resolves a `{`-form by walking back at most 15 revisions; the GC mark is explicit (a node marks what it names; the base revision marks the rest) under the **base-liveness** rule — the retention squash re-writes a kept revision in checkpoint form before archiving its predecessor (`squashed.checkpointed`), and archive segments hold checkpoint forms only. **Migration 16 is empty**: every 15.x node and raw frontmatter blob already is a checkpoint form, so the step only moves `user_version` — a major because a 15.x engine cannot read a `{`-form node. Measured (`core/store/delta.test.ts`, spec §10): a six-key frontmatter edit 44–63 B per revision against 99–103 B monolithic (blob references instead of inlined lines: 107–126 B — not chosen); a 40-block journal logline 379 B of nodes against 6.8–7.2 KB; a six-key YAML file edit 145–154 B against 738 B; twenty edits of a ten-paragraph document 5.5 KB of nodes against 38 KB; a 15-delta reconstruct 0.5 ms. Rust twin (`crates/omgbase-store`): `edit_script.rs` (the Myers script, now the store's — `omgbase-surface`'s `history.rs` re-exports it, patch), `delta.rs` (encodings, parsers, `TreeResolver`, `checkpoint_form`), `writers.rs` (`TreeWriteContext`, `write_block_tree_in`, `write_frontmatter_blob`, `previous_revision`), `observe.rs` step 0, `read.rs`/`mutate.rs` resolved frontmatter, `derived.rs`/`retention.rs` explicit mark, `archive.rs` (`checkpoint_bodies`, segments in checkpoint form, `checkpoint_dependents`, `SquashResult.checkpointed`), `schema.rs` 16; the `omgbase` CLI's `history export --json` carries `checkpointed`.

## [0.5.19] - 2026-10-17

### Patch
- Dependency pins moved: .

## [0.5.18] - 2026-10-17

### Patch
- Dependency pins moved: .

## [0.5.17] - 2026-10-17

### Patch
- Dependency pins moved: .

## [0.5.16] - 2026-10-15

### Patch
- History retention (spec/store 14.2 → 15.0, spec/surface 4.8 → 4.9, spec/cli 4.5 → 4.6): `omg history plan | export [--prune] | attach | detach | list`. A retention policy (`history.retention` settings: `keep_days`, a `ladder` of `one per day|week|month|year` rungs, `per_doc_max`, `keep_origins`, per-glob `overrides`) selects the revisions whose bodies move to an **archive segment** — one new SQLite file per export under `.omgbase/archives/` (`spec/store/archive.sql`, with a manifest) — and `--prune` squashes the store in one transaction: an archived revision keeps its `revisions`/`commits` rows (the `revisions` target, `docs_history` and `changes_since` keep listing it) and loses `root_tree`/`frontmatter_blob`, gaining `archive`; wholly archived commits' dispositions go, their block changes go except each block's earliest row (the mint oracle's); GC sweeps the bodies; the segment is recorded in the new `archives` table. Reads at an archived revision (`docs_read { at }`, `docs_read_at`, `docs_diff`, `docs_diff_unified`, `omg diff`) go through the attached segment byte for byte, or fail with the new `revision_archived { rev, archive, path? }`; the `revisions` target and `docs_history` gain `archived`. Schema v15 migration rebuilds `revisions` (nullable body columns, `archive`) and creates `archives`; `doctor --size` gains `archived` and the retention advice. Fixtures: new `spec/store/cases/retention.json`, `reads::archived`, `spec/cli` `history.json` 42 → 70; every store/mutate/sync projection gained `archive: null` / `archives: []`.

## [0.5.15] - 2026-10-15

### Patch
- Dependency pins moved: .

## [0.5.14] - 2026-10-14

### Patch
- Dependency pins moved: .

## [0.5.13] - 2026-10-13

### Patch
- Dependency pins moved: .

## [0.5.12] - 2026-10-13

### Patch
- Dependency pins moved: .

## [0.5.11] - 2026-10-13

### Patch
- Minimal MCP tools profile (spec/surface 4.3, spec/cli 4.2). `omg mcp --tools <full|minimal>` (or the `mcp.tools` setting; a bad flag value is a usage error, a bad setting value is warned and `full` served) chooses which tools the server LISTS and ACCEPTS: `minimal` is ten tools — `docs_read`, `docs_tree`, `query_syntax`, `query`, `blocks_resolve`, `apply`, `plan`, `execute`, `changes_since`, `version` — and calling an unlisted one is the JSON-RPC error `-32602 unknown tool <name>`; semantics, schemas and fixtures are the profile-independent full catalog, filtered in registration order (`spec/surface/cases/profiles.json` pins both lists). `version` gains a last `profile` key (`"full"`/`"minimal"`; the CLI prints a `profile` line). The ten descriptions are rewritten as example ladders — a one-line summary, literal JSON rungs with a trailing comment, a last line naming `query_syntax` — and every rung is executed against the alchemy corpus by the new `spec/surface/cases/examples.json` suite, which a bytewise drift gate regenerates from the description text (`SURFACE_SPEC_UPDATE=1`), so a description cannot drift from what the engine does; `query`'s long-form prose moved into the `query_syntax` reference. Interop cases may carry `server_args` (reader only) and `{ method: "tools/list" }` steps, and record JSON-RPC errors as `{ rpc_error: { code, message } }` (`profile-minimal` is the 29th case, green in all four pairings). `omg --server` sugar verbs fall back to `apply { effects }` when the remote server does not list the sugar tool (a `#` locator among the refs is a usage error there, since resolution needs `blocks_resolve`); `@omgbase/sync`'s MCP engine client lists tools once per connection (`hasTool`).

## [0.5.10] - 2026-10-12

### Patch
- Dependency pins moved: .

## [0.5.9] - 2026-10-12

### Patch
- Dependency pins moved: .

## [0.5.8] - 2026-10-12

### Patch
- Dependency pins moved: .

## [0.5.7] - 2026-10-12

### Patch
- Dependency pins moved: .

## [0.5.6] - 2026-10-12

### Patch
- Dependency pins moved: .

## [0.5.5] - 2026-10-12

### Patch
- Dependency pins moved: .

## [0.5.4] - 2026-10-12

### Patch
- Dependency pins moved: .

## [0.5.3] - 2026-10-12

### Patch
- Dependency pins moved: .

## [0.5.2] - 2026-10-12

### Patch
- Dependency pins moved: .

## [0.5.1] - 2026-10-12

### Patch
- Dependency pins moved: .

## [0.5.0] - 2026-10-11

### Minor
- **Surface 3.0 / CLI 3.0 — one name for every value: engine attributes are bare and win on collision, `$` belongs to OQX, user data that collides is reached through a handle, and every tool result spells a row the way the language does.** The rule (`spec/surface` §1.2, normative): `$it $key $depth $stop $leaf $frontier $ordinal` are values the LANGUAGE injects into a scope and omgbase adds **no `$` names** — a `$id` or `$path` in a query is now an unknown OQX identifier (absent). Every engine attribute is a bare snake_case name that **wins on collision**, the convention the relations (`children`, `blocks`, `out_links`, `doc`, `frontmatter`) always followed: docs `id path raw hash updated_at title tags format`, blocks `id path raw hash updated_at doc_id type text attrs depth ordinal`, nodes `id path doc_id block_id kind name value attrs`, links `id path doc_id block_id via_id dst_id dst_path uri field dst_kind predicate provenance anchor`, the root row `^id` (the repository). User data is bare too; where an authored key collides with an engine name it is reached through a **source handle** — `data` (NEW: the merged authored view, frontmatter + inline by the property rule, exactly the read a bare non-colliding key performs), `frontmatter`, `inline` — so `data.path` is the author's `path:` key, `data.tags` the authored list, `data.title` the authored title, and `entries(data)` lists every authored top-level key (frontmatter ∪ inline, key order). The loud-error set is **gone**: a bare `id`/`path`/`updated_at`/`hash`/`raw` is simply the attribute (2.x refused it with "did you mean `$path`?"). `title` is the computed title (the first H1, `spec/properties` §3.3); **`tags` is the union of the authored tags and the body `#hashtags`** (deduped, authored first, then hashtags in document order; null when both are absent) — the stored computed `$tags` row is unchanged, the surface changes the attribute, so `spec/properties` did not move. Handle reads **push down**: `data.<k>` is the bare property's SQL, `frontmatter.<k>`/`inline.<k>` the same single-scalar-row subquery scoped by `p.source` (before, every handle member fell back to in-memory evaluation while the bare key was pushed); `entries(<handle>)` and a whole-handle reference stay residual. Contextual words (`limit order offset follow collect count first distinct desc by in`) parse as fields in expression position; `select from where is not and or true false null` never do.

  **Results — same value, same name, everywhere.** A query hit is `{ id, path, …projection }` (the 2.x spelling) and a row surfacing as a value `{ id, path }`; **a projection may not overwrite the envelope** — `select id, path` is simply the envelope (no duplicate columns), and any other projection whose output key would be `id` or `path` (`select data.path`, `select path: doc.layer`) is `filter_invalid` "projection `path` collides with the hit envelope — alias it (`p: data.path`)" (`values` mode has no envelope and is exempt). Every tool result that renders a document, block, node or edge row names it the same way (`spec/surface` §2–§4): `docs_read`/`docs_read_at`/`docs_read_many.items[]` `{ id, path, rev, properties, raw, ids?, hashes?, parents? }` with `properties.computed` keyed `title`/`tags`; `blocks_read`/`blocks_read_many` `{ id, type, text, raw, hash, attrs, label, ordinal, depth, parent_id, children }`; `graph.documents[]`/`frontier[]` `{ id, path, degree, frontier, …select }` (an `id`/`path` selection collapses onto the envelope, any other bare name is its own column, an expression is `sel_<i>`), `graph.links[]` `{ id, doc_id, block_id, via_id, dst_id, dst_path, uri, dst_kind, predicate, provenance, anchor, field }`; `blocks_search.hits[]` `{ id, doc_id, path, type, text, score }`; `blocks_resolve[]` `{ id, locator, preview, evidence }`; `docs_list.items[]` and `docs_tree` doc entries `{ id, path, updated_at, blocks }` (dir entries `{ path, kind, docs, blocks, updated_at }`); every `revisions[]` (`apply`, the mutating tools, `changes_since` digests) `{ id, path, hash }`; `docs_history` `{ id, path, deleted, currentRev, versions: [{ rev, seq, commit, updated_at, origin, actor, hash, isCurrent }] }`; `docs_create`/`docs_move`/`docs_delete`/`docs_set_meta`/`observe`/`observe_many[]`/`observe_delete` `{ id, path, … }`; `docs_move.dangling[]` and `links_stale.stale[]` as link rows `{ doc_id, path, block_id, … }` (`links_stale.summary.bySource[].path`); `docs_diff[]` `{ kind, id, before?, after? }`; `docs_diff_unified` `{ id, path, from, to, diff }`; `links_retarget`/`links_repair` `hits[]` `{ id, path, oldRaw, newRaw }`; `blocks_update` `{ id, ids, … }`; `docs_update` opset `target: { id, path }`, `precondition: { id, path, baseRevision, hash }`; `repos_status` `{ id, slug, … }`; error data `stale_expectation.current { hash, markdown }`, `stale_plan.current { revision, hash }`, `ambiguous_heading.candidates[{ id, doc_id }]`. Role keys keep their names (`rev`, `from`/`to`, `before`/`after`, `locator`, `baseRevision`, `cursor`, `expected_content_hash`). Unchanged: `blocks_history[]`, `results[].ids/removed/mergedInto`, `graph.roots[]`, `blocks_read_many.unresolved[]`, `docs_read_many.errors[].ref`, `retargeted{}`, the `diffs{}` keys, every cursor (the keyset carries values, so a 2.x cursor stays valid), `version`, `repos`, `sync_status`, and `spec/store`'s own observe outcome `{ doc, commit, rev }`.

  **Language renames from 2.x (both engines, byte-identical):** `$id`→`id`, `$path`→`path`, `$updated_at`→`updated_at`, `$title`→`title` (computed; `data.title` for the authored key), `$tags`→`tags` (now authored ∪ hashtags; `data.tags` for the authored list), `^$id`→`^id`; `$body` → `raw` (a block's `raw` is its raw source bytes, not its text — `text` stays a field), `$content_hash` → `hash`; blocks `$doc` → `doc_id`, `$ordinal`/`$depth` → `ordinal`/`depth` (they collided with the `follow` recursion intrinsics; inside a `follow` `$depth` is always the walk's); nodes `$doc_id`/`$block_id` → `doc_id`/`block_id`, the `$node_id` synonym dropped; links (the `edges` target, renamed below) `$src` → `doc_id`, `$src_block` → `block_id`, `$via` → `via_id`, `$dst` → `dst_id`, `$dst_path` → `dst_path`, `$dst_uri` → `uri`, `src_field` → `field`, `$from_commit` removed (a query sees open links only; the commit is history). **Foreign-key elimination** in both planners: `doc.id`/`doc.path` on a block, node or link and `block.id`/`block.path`/`block.doc_id` on a node read the row's own FK column (or the scan's joined column) with no owner lookup — in SQL `b.doc_id`/`e.src_doc`/`n.block_id` — so `doc.id` and `doc_id` cost the same statement. The `query_syntax` text, both attribute switches and both translators carry the rule as a comment.

  **Arguments (`spec/surface` §4 "Arguments", normative) and the catalog:** a tool's prefix names the row kind it addresses and `id` / `path` in its arguments are that kind's attributes — every `docs_*` tool that took `doc` (id-or-path) and/or `path` takes `id?` / `path?` (at least one; both must name the same document, else `filter_invalid` "id "…" and path "…" name different documents"); `blocks_update.block`, `blocks_split.block`, `node_set.node` → `id`; list and role arguments keep their names (`ids`, `docs`, `roots`, `to`, `blocks`, `at`, `docs_tree.path`, `*.path_glob`, `docs_create.path`, the `observe*` file paths); no tool refers to a document of another kind (the name pass below made `diff`/`diff_unified` `docs_*` tools); the kernel-op grammar (`apply.ops[].block/blocks/to/at/expect`) is spec/mutate's and is unchanged; the bare argument name `doc` no longer exists. Every call is shape-checked ahead of its handler, in both engines alike: an unknown name gets the nearest valid one ("unknown argument `q`; did you mean `query`?"; the retired names name their replacement — "`doc` is no longer an argument — pass `id` or `path`", `block`/`node` → `id`, `heading` → `section`, `markdown` → `text`), a missing one "`query` is required", a mistyped one "`limit` must be an integer", each followed by the tool's shape; `data: { reason, hint: "arguments" }`. Errors spell the attribute: `doc_missing` "no document with id or path "<value>"", `block_missing` "no block with id "…"", a node "no node with id …"; a `docs_*` call with neither locator is `filter_invalid` "pass id or path". **Fossil renames** (blocks used to be called nodes in the read tools): `nodes_get { doc?, path?, id, resolution? }` → `blocks_read { id, resolution? }`, `nodes_get_many { doc?, path?, ids, … }` → `blocks_read_many { ids, … }` (the document scope arguments are dropped — a block id is global), `history_node { id, limit? }` → `blocks_history { id, limit? }`. **The append fold:** `sections_append` is removed — `docs_append { id? | path?, text, section?, dry_run? }` appends at the document's end or, with `section` (a heading's TEXT, resolved inside the named document; none → `parent_missing`, several → `ambiguous_heading` with `candidates[{ id, doc_id }]`), at the end of that section; the new `blocks_append { id, text, dry_run? }` appends INTO a block by what it is — a heading → the end of its section, a container → the end of its children, a leaf → `block_not_container` (`data: { id, type }`). `omg append <block>` renders `blocks_append`. **Loud `semantic()`:** `semantic_unavailable` is `provider_unavailable` at the surface and in `omg query`/`run`; a configured provider whose model has embedded nothing in the repository is `provider_unavailable` too (`data: { provider, model }`) instead of path-ordered rows with no score. **Description parity:** `spec/surface/tool-descriptions.json` is the one source of the 45 tool descriptions; `scripts/gen-tool-descriptions.mjs` generates `crates/omgbase-surface/src/descriptions.rs` from it and both spec runners pin it.

  **The tool-name pass (`spec/surface` §4 "Names and arguments", normative; §9 Decisions).** A tool's prefix names the row kind it addresses — `docs_`, `blocks_`, `nodes_`, `links_` — and `id`/`path` in its arguments are that kind's attributes; the repo-level operations carry no prefix (`query`, `query_syntax`, `graph`, `changes_since`, `apply`, `observe*`, `repos*`, `sync_status`, `version`); one verb returns the row: **`read`**. **The row kind `edges` is `links`** at the surface: `from links` (`from edges` is refused, naming the new spelling — and any other unknown top-level source is now a loud error instead of an empty result), the doc and block relations `out_links`/`in_links`, the root collection `^links`, `entries(^$it)` → `docs blocks nodes links`, the `graph` result's `links[]`; the attributes on the kind are unchanged, and the `md:link` NODE (a link's occurrence in the text, `via_id` points at it) is kept apart from the `links` ROW (the relation; a frontmatter link has a row and no node). The storage table and `spec/graph`/`spec/store` still say `edges` (`omg rebuild-index --edges` names the table). **Renamed tools** (46 → 44): `diff` → `docs_diff { id?, path?, from_rev, to_rev }`, `diff_unified` → `docs_diff_unified { id?, path?, from_rev?, to_rev? }` (the `doc_id`/`doc_path` foreign keys of batch 2 are gone — a diff is a document operation), `blocks_get` → `blocks_read` (its `id` is a BLOCK id — an `n_` node id is `block_missing` naming `nodes_block_read`, below), `blocks_get_many` → `blocks_read_many`, `docs_get_many` → `docs_read_many`, `node_set` → `nodes_set`, `text_search` → `blocks_search`, `resolve` → `blocks_resolve`, `tasks_complete { blocks }` → `blocks_check { ids }`. **Removed**: `read_ref` (ids carry their kind and a path is a document — call `docs_read { id | path }`, `blocks_read { id }` or, for an `n_` id, `nodes_block_read { id }`; `omg cat`/`show` dispatch client-side on the ref's shape, `show --json` still prints `{ kind: "document", ...docs_read }`) and `docs_plan_update` (`docs_update { dry_run: true }` is the plan-only call, `{ opset, plan, result: null }`). The final catalog (45 tools), in registration order: `docs_outline docs_read docs_read_many blocks_read nodes_block_read blocks_read_many docs_tree docs_list query_syntax query graph blocks_search blocks_resolve apply blocks_insert blocks_update blocks_move blocks_remove blocks_split blocks_merge blocks_check nodes_set blocks_append docs_append links_retarget links_stale links_repair docs_create docs_move docs_delete docs_set_meta docs_update observe observe_many observe_delete blocks_history docs_diff docs_diff_unified docs_read_at docs_history changes_since repos_status sync_status repos version`. The `query_syntax` text, both CLIs' help cards and verb→tool mappings (`cat`/`show`/`diff`/`find`/`done`/`node set`/`update --dry-run`), `@omgbase/oqx-syntax`'s host vocabulary (`links`, `out_links`, `in_links`), the docs, the OQX tutorial and both demos (which switch the names by the server's surface version) follow; `spec/surface/cases/query-edges.json` is `query-links.json`.

  **CLI 3.0:** every verb's `--json`/`--jsonl` carries the tool result verbatim, so the shapes above are the CLI's; `ls --ids` prints the ids (was the paths), `find -1`/`--ids` read `id`; the shell's row ref for `ls` is the `id` (label `path`), for `links` the far node's `doc_id`; the `show` card's link section is labelled `out links` (`links` out/in rows `{ predicate, doc_id, kind, count, samples? | block_id }`); `.field` reads any projected key. Human renderings are unchanged.

  **Lower specs that own a renamed shape take a major:** `spec/search` 2.0 (`text_search`/`resolve` hits — the layer's operation names; the tools are `blocks_search`/`blocks_resolve`), `spec/mutate` 2.0 (`revisions: [{ id, path, hash }]`, the opset `target`/`precondition`, `stale_expectation`/`stale_plan` `current.hash`), `spec/sync` 2.0 (the change-feed revision `{ id, path, hash }`; `@omgbase/sync` and `omgbase-sync`'s `McpEngineClient` read the new keys). `spec/store`, `spec/graph` and `spec/properties` are unchanged (the graph fixtures pin the `edges` table — `src_field` stays the column; the properties table keeps its computed `$title`/`$tags` rows, re-keyed only at the surface). `omgbase-store` is patched for the shapes it renders for the mutate and search layers. `@omgbase/oqx-syntax`'s omgbase host vocabulary lists the roots (`docs blocks nodes links`), the relations and the bare attributes per kind (for completion providers; its `$`-highlighting is OQX's own `$it`/`$key`/… only).

  **The follow-up to the name pass (`spec/surface` §1.2, §2, §4, §9 Decisions 2026-10-11; Brendan's three decisions).** **(1) `nodes_block_read { id, resolution? }`** (44 → 45 tools): `id` is a NODE id (`n_…`); it dereferences to the node's owning block and returns exactly what `blocks_read` returns for that block (same shape, same `resolution` default `full`). `blocks_read`'s `id` is a block id only — an `n_` id is `block_missing` "no block with id … (an n_ id names a node — nodes_block_read reads its block)"; an unknown node is `block_missing` "no node with id …", a block-less node "node … has no block". Each tool's `id` is unambiguously its namespace's kind; `omg cat`/`show` send an `n_` ref to `nodes_block_read`. **(2) The doc relations `out` and `in` are dropped** (the distinct linked / linking documents): docs relations are `blocks nodes out_links in_links`, and `out`/`in` on a doc reads an undefined property like any other unknown name. `in`/`out` were non-descript, `in` doubles as the contextual `in` keyword, and the link rows express both with `distinct`: the linked documents are `out_links collect distinct { from dst }`, the backlinks `in_links collect distinct { from doc }`, the citation walk `follow out_links collect { from dst }` / `follow in_links collect { from doc }` with the options in a second brace (`… { from dst } { depth 2 }`) and a predicate restriction inside the block (`follow out_links collect { from dst where predicate == "depends_on" }`); `from` over an absent `dst` (an external link, a dangling `[[wikilink]]`) contributes no successor. The `graph` tool compiles to those destination blocks; every `query-follow` fixture respelled with byte-identical expectations. **(3) `dst` on link rows**: a reach-through to the destination DOCUMENT row when `dst_kind == "document"` and the document exists (resolved by `dst_id`, which `dst_path` already names), absent for a `block` or `external` destination and for a phantom — it never reaches into a block; `doc` on a link row (the source) is unchanged. `dst.title`, `dst { title }` (a one-element list or empty), `dst values` (`{ id, path }` or null), `where out_links exists { where dst.layer == "draft" }`; `dst.<k>` pushes down like `doc.<k>` in both translators (the destination's properties by the row's own `dst_node`; `dst.id`/`dst.path`/`dst.hash`/`dst.updated_at`/`dst.format` a primary-key probe of the destination, NULL wherever `dst` is absent), and a literal compared with `dst.path` is rooted like one compared with `dst_path`. `query_syntax`, the §1.2 table (links relations `doc`, `dst`), `@omgbase/oqx-syntax`'s vocabulary (`dst` in, `out`/`in` out), the docs, the OQX tutorial and the graph-ui demo follow.

  **Migration from 2.x.**

  | 2.x | 3.0 |
  | --- | --- |
  | `$id`, `$path`, `$updated_at` in a query | `id`, `path`, `updated_at` |
  | `$title`, `$tags` | `title` (computed), `tags` (authored ∪ hashtags); the authored keys alone: `data.title`, `data.tags` |
  | `$body` (docs) / `$body` (blocks, the text) / `$content_hash` | `raw` / `text` / `hash` |
  | `$doc`, `$ordinal`, `$depth` on blocks | `doc_id`, `ordinal`, `depth` |
  | `$doc_id`, `$block_id`, `$node_id` on nodes | `doc_id`, `block_id`, `id` |
  | `from edges`, `out_edges`/`in_edges`, `^edges`, `entries(^$it)` → `edges`, `graph.edges[]` | `from links`, `out_links`/`in_links`, `^links`, `links`, `graph.links[]` (`from edges` is an error naming the new spelling; the storage table is still `edges`) |
  | `$src`, `$src_block`, `$via`, `$dst`, `$dst_path`, `$dst_uri`, `src_field`, `$from_commit` on edges | `doc_id`, `block_id`, `via_id`, `dst_id`, `dst_path`, `uri`, `field`, — (removed) — on `links` |
  | `^$id` / `0^$id` | `^id` / `0^id` |
  | a bare `id`/`path` was "did you mean `$path`?" | the attribute; the author's key is `data.path` |
  | `frontmatter.path` to force an authored key | still works; `data.path` is the merged read; all three handles now push down |
  | `select $path` (duplicate `path` column) / `select id: …` overwriting the envelope | `select path` is the envelope; `select path: …`/`select data.path` must be aliased (`p: …`) |
  | result readers: `docId`/`doc`/`blockId`/`repoId` → … | `id`; `path`/`srcPath` → `path`; `content`/`raw` → `raw`; `contentHash`/`content_hash`/`baseContentHash` → `hash`; `ts` on a doc row or version → `updated_at`; `placement.{parent,ordinal,depth}` → `parent_id`/`ordinal`/`depth`; `srcDoc`/`src` → `doc_id`, `srcBlock`/`block` → `block_id`, `dst` → `dst_id`, `dst_uri` → `uri`, `src_field` → `field`, `node` (CLI `links`) → `doc_id`; `properties.computed.$title/$tags` → `title`/`tags` |
  | inputs: `doc: <ref>` on `docs_*`, `diff`, `diff_unified` | `id: <d_ id>` or `path: <path>`; `block`/`node` → `id` on `blocks_update`/`blocks_split`/`nodes_set` |
  | `nodes_get` / `nodes_get_many` / `history_node` | `blocks_read` / `blocks_read_many` / `blocks_history` (drop the `doc`/`path` scope) |
  | `docs_get_many` | `docs_read_many` |
  | `diff { doc, from_rev, to_rev }` / `diff_unified { doc, … }` | `docs_diff { id \| path, … }` / `docs_diff_unified { id \| path, … }` |
  | `text_search { q }` / `resolve { query }` | `blocks_search { q }` / `blocks_resolve { query }` (same hits) |
  | `tasks_complete { blocks }` / `node_set { node }` | `blocks_check { ids }` / `nodes_set { id }` |
  | `read_ref { ref }` | `docs_read { id \| path }` for a `d_` id or a path, `blocks_read { id }` for a `b_` id, `nodes_block_read { id }` for an `n_` id (the node's block, in `blocks_read`'s shape; no result has a `kind`) |
  | `doc.out` / `doc.in` (the linked / linking documents) | `out_links collect distinct { from dst }` / `in_links collect distinct { from doc }` (no `out`/`in` relation: a bare `out`/`in` on a doc is an absent property) |
  | `follow doc.out` / `follow doc.in` (`{ depth n }` after the relation) | `follow out_links collect { from dst }` / `follow in_links collect { from doc }` (the options in a second brace: `… { from dst } { depth n }`) |
  | a link row's destination document (a second query by `dst_id`) | `dst` on the row — `dst.title`, `dst { title }`, `dst values`; absent for external/block destinations and dangling targets |
  | `docs_plan_update { id \| path, content }` | `docs_update { id \| path, content, dry_run: true }` → `{ opset, plan, result: null }` |
  | `sections_append { heading: <id>, markdown }` / `{ heading: <text>, doc\|path, markdown }` | `blocks_append { id, text }` / `docs_append { id\|path, section: <text>, text }` |
  | `semantic_unavailable` | `provider_unavailable` |
  | `ls --ids` consumers that wanted paths | `--jsonl` and read `path` |
  | cursors | nothing |

  The graph-ui and live-tail demos read both generations and send both argument spellings and tool names (`from links`/`from edges`, `docs_diff_unified`/`diff_unified`, `graph.links[]`/`edges[]`) by the server's `specs.surface`.

## [0.4.12] - 2026-10-10

### Patch
- Dependency pins moved: .

## [0.4.11] - 2026-10-10

### Patch
- Dependency pins moved: .

## [0.4.10] - 2026-10-10

### Patch
- **Paths on the surface are `/`-rooted** (`spec/surface` 2.0, `spec/cli` 2.0; Brendan's decision of 2026-10-10). omgbase has two path forms — storage (`docs.path`, the adapters, every store/sync spec) uses git's repo-relative form (`projects/oqx.md`), while every reference an author writes is root-absolute (`/projects/oqx.md`). The surface now speaks the reference form: every path a query, an MCP tool or an `omg` verb **returns** is rooted — `$path`/`$dst_path`, every hit's `path`, rows rendered as `{ id, path }`, `docs_list`/`docs_tree` (the tree's `prefix` is `/` for the root), `docs_read`/`docs_read_at`/`docs_get_many`/`read_ref`, `docs_history`, `diff_unified`, `changes_since` (revisions, deletions, moves and the `summary`), `links_stale`/`links_repair`/`links_retarget`, `text_search`, `resolve` locators, `graph`, `docs_create`/`docs_move`/`docs_delete`/`docs_set_meta` (incl. `dangling[].path` and the dry-run `diffs` keys), `apply`, `docs_update`/`docs_plan_update` opsets, `observe*`, and the CLI's `ls`/`query`/`outline`/`show`/`new`/`mv`/`rm --doc`/`meta`/`log`/`find`/`sync`/`retarget` renderings — and every path they **accept** tolerates both forms (a missing leading `/` is added, an extra one stripped). A string literal compared with `$path`/`$dst_path` by `==`/`!=`, or passed to their `startsWith`, is rooted before evaluation, so `$path == "a.md"` keeps matching; nothing else is rewritten (a property's value is the author's: `where ^$path in list(after)` replaces `"/" + ^$path`). The keyset cursor carries the rooted path; a cursor from a 1.x surface is refused as `filter_invalid` naming the cause. Storage is unchanged — no migration.

  Both engines: one normalization module each (`packages/core/src/core/paths.ts` + `surface-paths.ts` for the other-spec result shapes; `omgbase_surface::paths`), the SQL translator renders `$path` as `'/' || d.path` with an indexed fast path for a rooted equality literal, the store-index probes de-root their value, and the conformance suites, the surface fixtures (new `path-*`, `dst-path-*`, `refs-both-forms-resolve`, `reverse-reference-by-path-membership`, `cursor-from-1x-rejected` cases, `reads::alchemy` steps) and the interop suite prove the two agree byte for byte. `@omgbase/sync` / `omgbase-sync`: the coordinator de-roots the engine's paths before handing them to a source (`sync_out`, the reconcile summary). Rust `omgbase-sync` is otherwise untouched; `spec/sync` does not move.

  **Migration:** add the slash — `$path.startsWith("projects/")` → `"/projects/"`, `$path.matches("^texts/")` → `"^/texts/"`, `"/" + ^$path` → `^$path`; a `links_stale` `target` is now paste-ready as a repair `from`; a client parsing `docs_tree`'s `prefix` reads `/` for the root; discard stored cursors (`query`, `docs_list`, `docs_tree`) and start the page sequence again.

## [0.4.9] - 2026-10-09

### Patch
- Dependency pins moved: .

## [0.4.8] - 2026-10-09

### Patch
- Dependency pins moved: .

## [0.4.7] - 2026-10-09

### Patch
- Dependency pins moved: .

## [0.4.6] - 2026-10-09

### Patch
- Dependency pins moved: .

## [0.4.5] - 2026-10-06

### Patch
- Dependency pins moved: .

## [0.4.4] - 2026-10-01

### Patch
- Dependency pins moved: .

## [0.4.3] - 2026-09-28

### Patch
- Dependency pins moved: .

## [0.4.2] - 2026-09-27

### Patch
- Dependency pins moved: .

## [0.4.1] - 2026-09-27

### Patch
- What 0.4.1 carries over the published 0.4.0 (waves 3c–4d; the crates shipped
  each step and are already current on crates.io).

  - **cli 1.0** (`spec/cli`) — the reference `omg` brought to the spec's decided
    rules: usage errors exit 2 with `usage:`, engine error codes kept on the
    wire, `--version` from the package, `--dry-run` on the document verbs
    (`new`/`mv`/`rm --doc`/`meta`) via surface 1.3 `dry_run`, `node set` fixed,
    `done` checks the node type, `retarget` prints a unified diff, one
    machine-mode rule, tool-shaped `--json`, `embedQueue` = the stale count,
    `doctor` counts live leaves; every verb honors the `OMGBASE_SPEC_MINTER` /
    `OMGBASE_SPEC_CLOCK` seams.
  - **store 13.5** collision-safe minting: a production mint never returns an
    id already in use (a 3,000-document ingest had collided at 360k blocks).
  - **mutate 1.2** — the destination parent of insert/move must be a container;
    a leaf is `type_mismatch`. An insert into a heading had silently destroyed
    it (both kernels and the cross-document move path).
  - **surface 1.3** — `dry_run` on the docs tools (`docs_create` / `docs_move` /
    `docs_delete` / `docs_set_meta`); typed pushes in the pushdown planner
    (bool/number literals against attrs and property reads push with
    `json_type` / `properties.type`).
  - `@omgbase/sync`: a sourceless write throws the typed `repo_not_found` the
    server emits; the shared embedding provider between the query path and the
    drain.
