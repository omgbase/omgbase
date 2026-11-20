# Changelog

All notable changes to `@omgbase/core` are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/) (pre-1.0: a minor bump may break).

## [0.38.0] - 2026-11-19

### Minor
- The write surface is discoverable from the tools alone (`spec/surface` 6.8, `spec/mutate` 4.5). An agent on the minimal MCP profile can now build write effects from the tool descriptions and `query_syntax`, with no outside documentation.

  - **A write chapter in `query_syntax`.** `query_syntax { section: "effects" }` covers the three verbs, every effect op with its required and optional keys, every target form, what `into` admits, every `at` form, the fields of `set` / `unset`, `expect`, the queries that find the ids a write needs, and one working example per op. The card (`query_syntax {}`) points at it. The chapter is pinned to the vocabulary block of `spec/mutate` and to the key table the shape check itself reads, and both engines run its examples.
  - **`apply` and `plan` descriptions.** Both show a `create` with frontmatter and an insert after a nested block, and both end by naming the write chapter. The `set content` example says the document must already exist. That example used to target a path the examples corpus does not have, so its recorded result was `doc_missing`; a published example that is refused now fails the suite.
  - **Errors that teach.** Every shape error about an effect carries `data.valid_keys`, the keys the object at fault takes. Near misses carry the corrected call in `data.fix`: `content` (and `body`, `text`, `raw`, `value`, `source`) for `markdown` on a `create` or an `insert`, and `after: <id>` / `before: <id>` written as a key for `at: { after: <id> }` on an `insert` or a block `move`. `doc_missing` on a `set` of `content` carries the `create` it meant. An `at` anchor that is a block but not a child of `into` is `target_missing { anchor, parent }`, naming the real parent, with `into` corrected in the fix.
  - **`plan` takes `reason`.** It is returned on the Plan (outside the digest) and remembered with it, so `execute { plan_id }` commits under it unless `execute` gives its own; the plan form reads the Plan's `reason` member.
  - **A nested anchor under a document `into` resolves on its own.** `{ into: "/a.md", at: { after: X } }` lands right after X at any depth, lowering to the same op as `{ into: <X's parent>, at: { after: X } }`, which stays valid. A block or section `into` still requires the anchor to be one of its children. One behavior changed with it: a block `move` into a document whose anchor is a block of another document is now refused, where it used to follow the anchor while its summary named the `into`.
  - **Fixed: a write beneath a task no longer strips the parent's checkbox.** Inserting into a task's nested list, or editing a nested item, rebuilt `- [ ] parent` as `- parent`. The rebuilt item keeps its own checkbox.

## [0.37.0] - 2026-11-07

### Minor
- Fix a structural-corruption bug: `insert`/`update` landing new content right
  next to an existing top-level list of the same marker (e.g. `blocks_insert`
  at `{ after: <heading> }` with that heading's existing list right after it,
  or `blocks_append`/`docs_append`/CLI `append` into a section that already
  ends in a list) rendered the new list directly against the old one with
  nothing but a blank line between them. CommonMark does not split two
  adjacent `-`/`*`/`+` (or ordered) lists that share a marker just because a
  blank line sits between them, so the next commit's reparse read them as ONE
  list — and the known-id resolver, which assigns ids by position on the
  assumption that `parse(render(tree))` stays structurally identical to the op
  tree, then misassigned every id from the merge point on: the untouched
  list's items absorbed the new content under one id, and every block after it
  (a following heading included) silently inherited an id that used to belong
  to its next sibling. Confirmed independently in the existing fixture corpus,
  not just a constructed repro — `spec/surface`'s `reads::diff-unified-list-
  append` / `reads::append-into-blocks` and `spec/cli`'s `mutate::append-stdin`
  all already exercised this path and had the corruption baked into their
  `expect` until this fix's regeneration.

  `insert` (and `update`'s extra-sibling path) now give the newly inserted
  edge list a different marker (`-`/`*`/`+`, or `.`/`)`  for ordered lists)
  whenever it would otherwise merge with a neighbor that existed before the
  changeset — the untouched neighbor's bytes and id are never touched. A
  neighbor minted earlier in the SAME changeset (the row-template "rollup"
  insert pattern) is left free to merge, since both sides are new. `spec/mutate`
  4.2 → 4.3 (§2.1 disambiguation rule, §3 `attrs.bullet`/`attrs.delim`
  override, §10 write-up — stacked on 4.2's section-target fix);
  `spec/reconcile` is unaffected — `docs_update`'s
  probabilistic matcher degrades gracefully on an already-merged list and was
  never exposed, which is why "docs_update the whole note" was a working
  workaround in the original report.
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
- Replacing a document's whole body with `set { field: "content" }` is, by
  spec, a complete-document write — frontmatter fence included — so a value
  with no fence silently clears whatever frontmatter the document currently
  carries. That behavior was already correct; the only real gap was that
  nothing *said* so at the moment of the mistake.

  Two fixes, in both engines:

  - The shape-check refusal for an invalid `set`/`unset` `field` on a document
    now spells out what `content` means: `` …or `content` (the complete
    document, frontmatter included)`` — previously it just said `` …or
    `content` ``, which read as "a frontmatter half and a body half" rather
    than "the whole file."
  - `plan`/`apply`/`execute` (and the `docs_update` sugar built on them) now
    carry a `frontmatter_dropped: [{ effect_index, _id, _path }]` advisory on
    the Plan's preview and the Receipt: present whenever a `set content`
    effect's value has no frontmatter fence while the target document's
    current frontmatter is non-empty. This is advisory, not a refusal — a
    deliberate frontmatter-clearing replacement still commits — but an agent
    now sees the consequence before (via `plan`) or at (via the Receipt)
    commit time instead of discovering it afterward.

  `spec/mutate` moves to 4.4 (additive: one new Plan/Receipt field — stacked
  on 4.2's section-target fix and 4.3's list-marker disambiguation). The
  `apply`/`plan`/`docs_update` tool descriptions also gained a compact
  side-by-side example: a document's `set content` with a `---` fence next to
  the existing block `set markdown` contrast, so the two mutation vocabularies
  read as distinct at a glance.
- A `{ kind: "section", heading_id }` effect target did not check that
  `heading_id` resolved to a HEADING block. `resolveSection`/`resolve_section`
  computed the section's range from whatever top-level block the id named,
  defaulting its level to 1 when the block had no `attrs.level` — which every
  non-heading block lacks — so a stale or re-targeted `heading_id` that later
  pointed at a paragraph or a list was silently accepted as "the section": its
  own text was reported as the section's name in `preview.summary` and the
  Receipt, and the insert landed relative to it rather than to the heading the
  caller meant (observed in the field: a journal's Log heading id resolved,
  after other edits, to the log list itself; a companion sibling insert then
  landed after the list instead of before the heading).

  `insert`/`move` into a section whose `heading_id` names a non-heading block
  now refuses with `type_mismatch { op_index, block, type }` — the sibling of
  1.2's "the destination parent of `insert`/`move` must be a container" rule,
  naming the block's real type instead of treating its text as a section name.
  Fixed in both engines (`packages/core/src/mutate/ops.ts`,
  `crates/omgbase-mutate/src/ops.rs`); `spec/mutate` 4.2 (§1.1, Decisions) —
  a behavior change (a `heading_id` that used to be silently accepted now
  errors), so a minor, not a conformance patch: the prior spec text computed
  the section's level generically ("`attrs.level` or 1") without requiring the
  resolved block's kind to be `heading`, so the gap was in the spec's own
  wording, not only the implementation. New fixture:
  `spec/mutate/cases/ops.json` `insert-into-section-heading-not-a-heading`.

### Patch
- Two conformance fixes to the "did you mean" unknown-name hint mechanism
  (`spec/surface` §1.5), in both engines:

  - **`nodes { select _ordinal }`** (an engine-name error) used to suggest a
    coincidental, wrong authored vocabulary key (`last_ordinal`, a `md:section`
    node's own computed-looking attrs key) instead of a real field. The nearest
    match now also tries an exact reach-through correction first — `_ordinal`
    is a block attribute, reached through `_block` — so the error now reads
    `` …; did you mean `_block._ordinal`? ``, the actually reachable fix.
  - **A `$`-prefixed name that is not one of the language's recognized
    intrinsics** (`$it`, `$key`, `$rows`, `$depth`, `$stop`, `$leaf`,
    `$frontier`, `$ordinal`) — notably the pre-5.0 (in fact pre-3.0) `$`-spelled
    engine attributes (`$path`, `$title`, `$updated_at`, …) and `$value` (which
    `spec/oqx/SEMANTICS.md` §2 already documents as "not an intrinsic... an
    ordinary property name") — used to be silently excluded from the
    `references()` static pass (`@omgbase/oqx` / `oqx`), so a stale 2.x client
    typing `$path` got no diagnostic at all: the projection was just absent and
    `order by $updated_at` silently did nothing. `references()` now treats any
    non-intrinsic `$`-name as an ordinary reference, so the surface's existing
    unknown-bare-name hint machinery judges it the same way it judges a bare
    `path` — `hints` now reads `` no document in this repository carries a
    property `$path`; did you mean `_path`? `` — and the nearest-match
    algorithm treats a leading `$` the same way it already treats a leading `_`
    (both are a stripped "engine declaration" prefix, `$path` being the
    language's own historical spelling of the same field `_path` now names).

  `spec/oqx/AST.md` §5b's "What is not" bullet is corrected to name the actual
  closed set of intrinsics (it previously said "`$`-names ... are the
  language's values", which conflated the closed set with `$value`, already
  documented elsewhere as not one of them) — a conformance fix, not a language
  change, so `spec/oqx/VERSION` does not move.

  Fixtures: `spec/oqx/cases/references.json` (`$value`/`$path` are now ordinary
  references), `spec/surface/cases/query-errors.json` (the reach-through case,
  and `hints` added to `dollar-names-are-not-omgbase-names` /
  `dollar-self-is-not-a-name`), `spec/surface/cases/reads.json` and
  `examples.json` regenerated (`SURFACE_SPEC_UPDATE=1`) for the `query_syntax`
  card/manual text and the one affected `reads` case. `docs/query-language.md`
  and the `query_syntax` text (both engines, byte-identical) updated to match.

### Notes
- Investigated a report that `docs_read.properties.frontmatter.<list-of-mappings>`
  comes back double-wrapped (`[[{…}, …]]`) and that using such a property as a
  nested-query receiver (`people { select name where active == true }`) then
  matches nothing, while `people[0] { … }` "fixes" it.

  Confirmed this is working as designed, reproduced identically in both engines
  (TypeScript `@omgbase/core` and the Rust `omgbase`/`omgbase-surface` binary):
  a frontmatter list whose elements are mappings or lists is the properties
  layer's named json-escape-hatch shape (`spec/properties` §5,
  `shapes::json-escape-hatch-reads-as-nested-array`) — it is stored as one row
  and its read shape wraps it in an extra array. OQX's receiver coercion then
  sees that outer array's one element (the real list) as a single row; since an
  array has no named properties of its own (`spec/oqx` SEMANTICS §1/§3), a
  projection off it is absent, and `prop[0]` (a lookup, not special indexing)
  is what reaches the real rows. Both the reference TypeScript engine and the
  Rust twin behave identically, as expected from the shared spec.

  No behavior changed. Added a clarifying `NOTE:` to the `query_syntax` tool's
  "Nested queries & consumers" chapter (`packages/core/src/mcp/reference.ts`,
  mirrored byte-for-byte in `crates/omgbase-surface/src/reference.rs`) and a
  cross-reference from `spec/properties/README.md` §5 to the query-layer
  consequence, so the next person hitting this does not mistake it for a bug.
- Wording-only fixes from the "OMG MCP complaints" friction log, no behavior or
  argument-shape changes:

  - The `query` tool's own description said its result was "rows"; the wire
    envelope is `hits` (`{ hits, truncated, cursor, consumer }`). Fixed to say
    "hits" so a client reading the tool description doesn't look for
    `result.rows` and come up empty.
  - The `query_syntax` reference (both the full manual and the compact card) now
    states explicitly that `exists`/`none` are WHERE-position tests only — never
    a `select` projection — while `collect`/`first`/`single`/`count` project in
    `select` (`count` has been a value there since oqx 0.24), with a worked
    example (`docs { select n: _nodes count { _kind == "md:task" } }`).
    Previously the consumers were listed generically, which made a scalar
    computed-field projection with `count` look unsupported (or, going the other
    way, made `exists`/`none` look select-safe when they are not).
  - The `query_syntax` reference's membership section now shows a literal-tuple
    example (`docs { type in ("lab-note", "hub") }`) alongside the existing
    authored-array membership examples, so `in [...]` (brackets — refused) isn't
    the first thing an agent reaches for; tuples are `(a, b)`, never `[a, b]`.
  - The `apply` tool's one `insert` example previously showed only
    `at: "end"`; its comment now also names the `{before|after: "<id>"}` forms
    so position-before-a-heading isn't trial-and-error. (The client-portability
    budget on minimal-tool descriptions — 900 chars — left no room for a second
    full JSON rung; the existing rung's comment was extended instead, and a
    neighboring rung's comment was tightened to make space. `plan`'s ladder
    has the same `at` grammar via `blocks_insert`'s fuller description and
    `docs/mcp-api.md`, which already worked examples for `at.before`/`at.after`.)

  Checked and found already correct (no change made): the `select`-before-`where`
  clause order is documented consistently everywhere a caller would read it as a
  template (the collection-heads-the-body braces form, `docs { select … where … }`,
  is canonical throughout `reference.ts`, `docs/query-language.md`, `docs/cli.md`
  and `docs/decisions.md`; no surviving example shows the rejected
  `from … where … select` order). `docs/mcp-api.md` already says "hits" for the
  `query` tool's result shape and already documents `at: {before|after}` with a
  worked example in its effects section. The `content`-vs-`markdown`
  (document-vs-block) side-by-side example was left for the sibling change
  covering that diagnostic/behavior work, to avoid a collision in the same
  ladder text.

  `spec/surface/cases/examples.json`, `reads.json` and `tool-descriptions.json`
  regenerated (`SURFACE_SPEC_UPDATE=1` + `node scripts/gen-tool-descriptions.mjs`)
  to match; `crates/omgbase-surface/src/reference.rs` hand-mirrored to stay byte
  for byte with `packages/core/src/mcp/reference.ts` (its own test enforces this).

## [0.36.0] - 2026-11-06

### Minor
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

## [0.35.2] - 2026-11-03

### Patch
- `omg query '<grouped query>'` (no `--bare`, no `--json`) crashed on **every**
  grouped query since `group by` shipped (oqx 0.24) — the default human-table
  renderer unconditionally assumed the store envelope (`_id`/`_path`), which a
  grouped row never carries (spec/surface §1.4: "a grouped row is not a store
  row"). Found while writing the first tutorial page to actually exercise a
  grouped query through the plain CLI path rather than `--json`/`--bare`/the
  library directly.

  Fixed: the default renderer now detects the missing envelope and falls back
  to the same envelope-free table `--bare` already rendered correctly; `--ids`
  and the JSON Lines `ids` field are correspondingly omitted for a grouped
  result instead of filling in `undefined`. `HitLike._id`/`_path` are now
  typed optional, matching reality.

  Also fixed in `@omgbase/core`: `oqx-js/planner.ts`'s SQL-pushdown
  raise-analysis (`exprMayRaise`) was missing a case for OQX 0.30's `present`
  node, caught by `tsc`'s exhaustiveness check once the switch's fallback
  path was exercised — mirrors the same gap already fixed in
  `omgbase-surface`'s Rust twin when `?` shipped.

## [0.35.1] - 2026-11-03

### Patch
- Dependency pins moved: .

## [0.35.0] - 2026-11-01

### Minor
- OQX 0.29: `$rows` is now a proper intrinsic — the group's rows at a group
  scope, and `[$it]` (total, unlike the conditional walk intrinsics) everywhere
  else — replacing the bare `rows` keyword, which collided with a host's own
  `rows` property. `count sum min max avg collect first last any all` are no
  longer a syntactic "aggregate" category: they are ordinary collection
  functions (one argument, legal wherever a call is legal, no arity overload,
  no `distinct` call-modifier — dedupe via the collection's own
  `select distinct`). A non-key bare name at a group scope now reads the list
  of that property's value across the group's rows instead of erroring. The
  staging rule narrowed to what it actually needs to forbid: a pre-group clause
  reading a `select` alias whose definition reads `$rows` (not the token
  itself, which is legal everywhere).

  Ported to both engines (`@omgbase/oqx` and the `oqx` crate) in lockstep.
  `@omgbase/core` and `omgbase-surface` follow: two real bugs found and fixed
  along the way — OQX's own group-vs-row reference classification and
  omgbase's row-kind resolution (used for property-vocabulary hints) had both
  hardcoded the bare `"rows"` string and silently misclassified `$rows`.
  `@omgbase/oqx-syntax`'s `GROUP_ROWS` highlighting rule and export are
  removed (`$rows` is now in `INTRINSICS`); `AGGREGATES` is renamed
  `REDUCTIONS` (old name kept as a deprecated alias in `@omgbase/oqx` and
  `@omgbase/oqx-syntax`, not in the `oqx` crate). `@omgbase/dataview`'s
  `length(rows)` compilation target updated to `count($rows)`.

  Deferred to a follow-up: the `?`/`!`/`?!` operator redefinition, and a
  `distinct` postfix modifier on lists.

### Patch
- Finished an in-progress edit to the `plan`/`apply` tool descriptions: a new
  example rung demonstrating `set { field: "content" }` (replacing the whole
  document, frontmatter fence included — spec/mutate §11.2) had pushed both
  descriptions over the 900-character portability budget (`mcp/examples.test.ts`),
  which was failing the drift gate (`example_ladders_are_well_formed_and_match_the_suite_bytewise`
  in both engines). Trimmed comments throughout `apply`'s ladder to fit its new
  4th rung; for `plan`, swapped the new rung in for the existing "no target: the
  hit" rung rather than appending a 6th line — that pattern stays demonstrated
  by `apply`'s bulk-check-off rung, which also omits `target`. No digest-pinned
  rung's effects JSON changed. `spec/surface/cases/examples.json` and
  `crates/omgbase-surface/src/descriptions.rs` regenerated from the new
  descriptions via their documented hooks.

## [0.34.0] - 2026-10-27

### Minor
- **The stored computed property keys lose the `$` sigil: `$title`/`$tags` become
  `_title`/`_tags`** (`spec/properties` 2.0, `spec/store` 18.0). `$` is reserved
  for OQX's intrinsics, and storage was the last place omgbase still spent it —
  both engines wrote `source = 'computed'` rows keyed `$title`/`$tags` and the
  surface re-keyed them to `_title`/`_tags` at the tool boundary. Now the stored
  key is the surfaced name and that translation is gone, so a computed property is
  spelled one way from the row to the result.

  A major rather than a minor because `prop_id` hashes the key
  (`spec/properties` §1), so every computed row's identity moves with it. The DDL
  does **not** change: `properties.key` carries no CHECK and the schema
  fingerprint is PRAGMA-derived, so the column's comment lies outside it.

  - **Migration 18** (`spec/store` §3.4 step 18) rewrites the rows of an existing
    database and re-derives each `prop_id`. It is programmatic, since stock SQLite
    has no `sha256`, and idempotent. **Scoped to `source = 'computed'` alone:** an
    authored key beginning with `$` is the user's own and is stored verbatim
    (reached as `_frontmatter.$x`), so a blanket `key LIKE '$%'` rewrite would
    corrupt it — `spec/store/cases/migrations.json`'s
    `v17-to-v18-computed-keys-lose-the-sigil` pins both halves: the computed rows
    re-keyed with new ids, and authored `$title`/`_title`/`title` rows untouched,
    key and `prop_id` alike.
  - **The boundary re-keying is deleted** in both engines (`surfaceProperties` /
    `surface_properties`); `docs_read`'s `properties.computed` is the grouped shape
    verbatim. The surface's output is byte-identical, so `spec/surface` does not
    move.
  - **Fixed, caught by `spec/cli`:** `omg show` subtracted the computed rows from
    the merged properties bag with a `!k.startsWith("$")` filter, which the rename
    silently defeated — `_title` was rendered twice, once under `properties` and
    again under `computed`. Both engines now subtract them by name, from the
    `properties.computed` group itself.
  - `@omgbase/core`'s exported `docPropertiesMerged` returns the stored keys, so
    its computed entries are now `_title`/`_tags` — a breaking change for a
    library caller that reads them.
  - Also corrected while here: `spec/properties`' header still claimed the surface
    reads the computed rows as the **bare** `title`/`tags`, a spelling two majors
    out of date, and the `newer-version-is-refused` migration fixture was pinned
    to `user_version: 18`, which the bump would have turned from a refusal into a
    successful open — it is now 19.

## [0.33.0] - 2026-10-27

### Minor
- Modular-core Phase 6a — **the Git-backed history provider** (spec/store 17.5 §5.12, spec/surface 6.4, spec/cli 5.5, spec/sync 4.5): a repository's history may be kept by a bare Git repository at `.omgbase/git` instead of the recorder's tables. The core gains the `HistoryReader` seam (the read half of `HistoryRecorder`), the `HistoryProvider` seam and its registry (`registerHistoryProvider`), the fifth composition `OMGBASE_CAPABILITIES=git`, provider-aware manifest reads (`historyReaderFor`, `captureFor` null on a provider row, `requireWriter`, `anyHistoryEnabled` native-only), `history enable --provider git [--branch] [--cadence]`, `history checkpoint`, `history purge` on a git repository, the `git.commit` fault site, the `history_provider_unavailable` alert and the `unsupported` read state; `version.capabilities.history` gains `provider` and `completeness` (every `version`/`sync_status` fixture moved by the two keys). The new private package `@omgbase/git-adapter` holds the checkpoint worker (commits built from the rows over the change feed, replay trailers `omgbase-seq`/`-ts`/`-commit`/`-origin`/`-actor`/`-plan`/`-doc`/`-rescan`, cadence `every` | `{ debounce_ms }`), the `GitHistoryReader` and the git plumbing wrapper; the `omgbase` CLI registers it and renders the verbs; `doctor` reads the provider. The Rust crates track the spec bumps; their twin follows as a separate task with the fixtures (`spec/store/cases/history/git.json`, `reads::git-history`, the seven CLI cases) as its contract.
- Modular-core Phase 6b — **the remote half of the Git-backed history provider** (spec/store 17.6 §5.12, spec/surface 6.5, spec/cli 5.6, spec/sync 4.6). The manifest's `remote` member becomes the binding `{ name, url, branch, push: off | on-checkpoint | periodic, fetch: off | periodic | webhook }` — nothing automatic until configured, credentials refused; `omg history remote set|unset|status`, `omg history push` (the branch and the ids ref, never `--force`; a rejected push raises `git_remote_diverged`), `omg history fetch` (a fast-forward whose tree changes enter the vault through the source boundary as external edits; a three-way merge at the tree level when both sides moved — one merge commit with `omgbase-merge`; conflicts keep both versions, the remote's as `<stem>.remote-<sha>.md`, with `git_merge_conflict` raised until `omg history remote resolve <path> --ours|--theirs`), a rewritten remote detected, stopped and alerted with push and fetch paused and the explicit remediations `omg history remote reconcile --rebase|--merge|--adopt|--fork` (backup refs, never a force-push). The worker writes the identity record's second half — `refs/omgbase/ids`, one canonical-JSON id map per document, carried by push and fetch — and gains the no-op and resume rules; the debounce cadence gets its timer in the MCP host's mutation hook (`every` runs the worker synchronously after each write). The core gains the `HistoryVaultSink` seam, `remoteSummary`/`remoteSync` on `HistoryProvider`, `updateHistoryProviderConfig`, the freshness sweep's steps 7–8 and `fsVaultSink`, the error codes `git_remote_diverged`/`git_merge_conflict`; `version.capabilities.history` gains `remote` (every `version`/`sync_status` fixture moved by the one key). The Rust crates track the spec bumps; their twin follows as a separate task with `spec/store/cases/history/git-remote.json`, `reads::git-remote` and the six `history::history-git-remote-*` CLI cases as its contract.

## [0.32.0] - 2026-10-26

### Minor
- Modular core Phase 5a-ii — what the Phase 5 qualification found on copies of two real 16.x workspaces, fixed in the TypeScript reference (`spec/store` 17.4, `spec/sync` 4.4, `spec/cli` 5.4; the Rust twin follows):

  - **Legacy bytes (F1).** A document ingested before the store kept block trivia (schema v6) has rows that do not reproduce its file — the 16.x reader already served it without the newlines between its blocks while the file and `docs.file_hash` were right, and migration 17 copied the rows as they were. The migration now runs a fidelity check (`sha256(reconstruct) == file_hash` per live document — in full at the 16 → 17 entry point, behind a cheap signature of legacy rows on every later open) and names the documents in a new `legacy_bytes` alert (`warning`; `<n> document(s) carry bytes the engine cannot reproduce from its rows (imported before block trivia was stored); omg sync repairs them from the files`; detail `{ docs, sample }`). `omg doctor` gains the check `bytes reproducible` and re-derives the alert; **`omg sync` repairs** every named document whose file is present and hashes to `file_hash` — the separator columns rewritten from the file's parse, every block keeps its id, the head stays, no commit, no revision — and reports them as `repaired` (the sweep result's new member; the `sync` human output's `repaired` line). A document whose file is gone stays listed. No new column (`spec/store` §5.11, §8 C9).
  - **FTS orphans (F2).** The 16 → 17 migration rebuilds the FTS index over the new rows (a 16.x index may hold every block), and the 17.x finish step that deletes a 17.0–17.2 database's tombstoned `blocks` rows first purges the index entries it actually holds, so `doctor`'s `fts rows == live leaf blocks` is green on a migrated database.
  - **`scripts/qualify/migrate-copy.mjs`**: the `--before-bin` refusal is recognised by its message whatever the exit status (omgbase 0.27.3 exits 0 under `--json`); a database without a `docs` table is reported `{ ok: false, reason }` with exit 2; the copy's `fs` sources are re-pointed at the copied tree (`--with-files` copies an outside root; every `omg` runs `--stale`) so nothing reaches the original directory; `--repair` runs `omg sync` on the copy and reports `repair: { legacy_bytes_before, repaired, remaining }`; the composition pass no longer counts AFTER's own `bytes_hash` as a composition difference.
- Modular core Phase 5a — the qualification tooling (spec/store 17.3, surface 6.3, sync 4.3, cli 5.3, mutate 4.1). **D2 step two:** a tombstone DELETES the document's `blocks` rows in both tombstone paths (the observed deletion and `docs_delete`) — the recorder's last captured revision holds the deleted content, the pool and the claims carry revival and identity; a 17.0–17.2 database's tombstoned rows leave on its first open (a 17.x finish step after the claims backfill). **The four compositions:** `OMGBASE_CAPABILITIES` accepts `core | history | semantic | full` (`historyCapabilities`, `semanticCapabilities`, `envComposition`), every fixture runner (store, mutate, surface, graph, sync, search, cli, interop) runs under all four with per-composition compare/map/skip rules and one ledger line, and `pnpm conformance` (`scripts/conformance.mjs`) prints the suite × composition matrix. **Fault injection:** `OMGBASE_FAULT=<site>[:<nth>]` at `recorder.capture`, `feed.append`, `commit.after-commit`, `materialize.before-write`, `materialize.after-write` (`InjectedFault`; `fault-injection.test.ts` pins the acceptance-matrix outcomes). **The qualification script** `scripts/qualify/migrate-copy.mjs` copies a workspace (the original never opened), snapshots BEFORE/AFTER, migrates, diffs the §7 step-4 invariants, runs CAS and recovery, checks compatible-open with the Rust binary and an older `--before-bin`, and sizes the four compositions (`docs/modular-core/migration-runbook.md`). The Rust crates are named for the spec minors; their twin mirrors the tombstone DELETE, the finish step, the compositions and the fault sites.

## [0.31.0] - 2026-10-26

### Minor
- History capture is optional (modular-core Phase 4a — `spec/store` 17.1, `spec/surface` 6.1, `spec/sync` 4.1, `spec/cli` 5.1). The history bundle's DDL follows the manifest: a fresh database holds the core and semantic bundles alone and the history tables appear when a repository's `history` row becomes `enabled` (`ensure_repo` with the recorder, `omg history enable`); a commit hands the recorder its rows only while the repository's row is `enabled` (`captureFor`), so a disabled repository writes the feed, heads, claims, pool and edges and no history row. New verbs `omg history enable [--best-effort]` / `omg history disable` (`spec/store` §5.9 — `enable` writes the contracts' baseline: one `import` feed row with a `changed` entry per live document under its existing head, a checkpoint revision for every head the recorder does not hold, the edge record reconciled; `disable` closes the coverage interval and leaves the rows), `omg source add --no-history`. `writer_requires` is reachable: a composition without the history module (`OMGBASE_CAPABILITIES=core`, now a test-only override that drops the recorder too) refuses a write on an enabled repository that requires capture, outside the transaction, under the `writer_refused` alert. A capture that throws rolls the member back (resolution 18): `capture_failed` alert and envelope, the batch goes on, the next sweep retries (`BatchResult.failed`). `version.capabilities` gains `history.coverage_from`/`writer_requires` and `semantic.model`; `docs_read { at: <current head> }` is served from the rows whatever the capture state (resolution 11) and the history tools raise `capability_unavailable { history, disabled | unavailable }`; the `revisions` root carries a capability hint when capture is off. No SQL outside the history bundle names a history table (the recorder's writers and collection moved to `core/store/history-writers.ts` / `history-gc.ts`; `dependency-direction.test.ts` enforces it). Fixtures: `spec/store` `schema::fresh` and five migration cases moved, `cases/history/capture.json` new; `spec/surface` `reads::orientation`, `changes-since-epoch-and-expiry`, `examples::ladders` moved, `reads::history-disabled` new; `spec/cli` the `status`/`sync` JSON cases and the `history`/`source` cards moved, six cases new. The Rust twin follows as its own change.
- History purge, the coverage-aware read states, the semantic lifecycle verbs and the feed-cap alert (modular-core Phase 4b — `spec/store` 17.2, `spec/surface` 6.2, `spec/cli` 5.2, `spec/sync` 4.2). **The read states** (`spec/surface` §3's decision table, D3): `docs_read { at }`, `docs_read_at`, `docs_diff`, `docs_diff_unified` and the CLI `diff` answer a revision token the recorder does not hold by the token's claim (`id_claims.minted_at`) and the repository's coverage intervals — `capability_unavailable { history, outside_coverage, rev, coverage_from, fix? }` for a token minted while capture was off, `{ history, pruned, rev, fix? }` for one minted inside coverage whose row was purged, `disabled`/`unavailable` as 4a, `target_missing` for a token nobody minted or another document's; `docs_history` always lists the current head with `retained: true|false` and carries the repository's `coverage` (resolution 11; never `disabled`); the `_revisions` relation and `^revisions` carry the capability hint. **`omg history purge [--before <ts>]`** (`spec/store` §7.6): the recorder's rows leave per commit — a live head's revision stays while capture is on, the first retained revision after a cut is re-checkpointed, open edge intervals are re-anchored at the earliest retained commit, the recorder's id holds are released on what nothing names (the live set keeps them while capture is on), and the bundle's tables are dropped automatically when no repository is enabled and nothing is left; coverage is NOT rewritten (it is the record `pruned` rests on); receipt `{ purged: { <table>: n }, claims_released, coverage, tables_dropped }`. **`omg embed enable [--provider <p>] | disable`** (`spec/store` §5.10) own the semantic manifest row; a settings write re-derives the row only when the effective `embedding.provider` CHANGED, so a `disable` is sticky across unrelated writes (through 17.1 every settings write re-derived it, and `ensureRepo` re-derived it on every open); a repository switched off with a provider configured refuses `semantic()`, `blocks_resolve`'s vector leg and `embed status|drain` with `capability_unavailable { semantic, disabled, fix: "omg embed enable" }` while `find` is FTS-only. **`feed_capped`** (`spec/store` §5.8): the write-time cap raises it with `{ pruned, oldest, head }`, a gc whose cap pass prunes nothing clears it; `doctor --size` prints the feed-cap advice from the alert. The TS sync runner compares its checkpoint cases with the history tables emptied under `OMGBASE_CAPABILITIES=core` (`spec/sync` §8). New `scripts/baseline/real-corpus.mjs` measures a real directory under the four compositions (`docs/modular-core/baseline.md` §3). Fixtures: `spec/store` `cases/history/purge.json` new; `spec/surface` seven `reads` cases and ten `interop` cases moved by the `docs_history` shape, `reads::history-coverage`/`semantic-switched-off`/`feed-capped` new; `spec/cli` the `history`/`embed` cards and `history-unknown-sub` moved, five cases new. The Rust twin follows as its own change.

## [0.30.0] - 2026-10-26

### Minor
- Modular core, Phase 2 (TypeScript half): the semantic layer is extracted behind `SemanticProvider`.

  - **Layout.** The semantic bundle moves from `search/` to `src/semantic/` (`embeddings`, `tasks`, `vector`, `drain`, `external`, `provider`, the new `indexer`, `cache`, `advice`, `vec`); `search/` keeps the lexical FTS parts (`text`, `fts-query`) and the fusion ranker (`rrf`, `resolve`), whose vector leg now goes through the capability. The `cosine` SQL function is registered by the provider, not the store; the size report's vector advice, `semantic()` / `order by semantic(…)`, `blocks_resolve`'s hybrid leg, `omg status`'s queue depth and the drain all go through `SemanticProvider`. The dependency-direction test and the eslint rule bite on the whole of `semantic/**` for `core/**`, `mutate/**`, `sync/**`, `oqx-js/**`, `reconcile/**`, `mcp/**`, `search/**`, `graph/**` and `format/**`, and a new check proves no SQL outside the bundle names `embeddings`/`doc_embeddings`.
  - **Compositions.** `coreCapabilities` (recorder + claims, no semantic module) beside `defaultCapabilities`; `envCapabilities()` selects by `OMGBASE_CAPABILITIES=core|full`, and both `Store` (when no factory is named) and `Workspace` use it — so every fixture suite and every `omg` verb can run core-only. A new `CapabilityUnavailable` error renders as `capability_unavailable { capability: "semantic", state: "disabled" | "unavailable", fix?, provider?, reason? }` (retriable only for `unavailable`): raised by `semantic()`, the ranker's vector leg, the `query`/`graph`/`blocks_resolve` tools and the `embed` verb when the store has no semantic module (`disabled`), and by the MCP server when the host reports a configured embedder it could not start (`ServerContext.semanticUnavailable`, `unavailable`). The full composition with no provider configured keeps the spec-pinned `provider_unavailable`.
  - **Discovery.** `version` gains `capabilities: { history: { state }, semantic: { state } }` after `profile`; the semantic state is derived from the repository's `embedding.provider` setting (`enabled` iff configured; `unavailable` when configured but failed to start; `disabled` otherwise, a module-less store included) — never from stored vectors. `capabilityStates`/`semanticState` are exported.
  - **Indexer.** The drain is a feed consumer with an explicit watermark (`sync_state` row under the `$semantic` sentinel source: index identity `{ model, dims, chunking }` + `processed_seq`): bootstrap from a consistent snapshot when there is none, catch-up (document pass restricted to the documents the feed names plus those whose blocks were re-embedded) from it, full rescan + cleanup on an identity change, an expired cursor, no feed, or `--prune`. A tombstoned document's vectors are pruned on every pass; a late result is never published (the worker compares the block's / document's current hash before writing; `EmbedResult.stale`). `SemanticProvider.drain/freshness/staleCount/scorer/sizeAdvice` are new; `omg embed status` reports the watermark; `omg embed drain` runs the indexer.
- Store 17.0, slice 3a of the modular-core program (TypeScript reference + spec; the Rust twin follows in its own round — a store major ships both engines together, and until it lands a 17.0 database is unreadable by the published Rust binary). The current state is self-contained: `docs.head` is the head token the core mints on every change to a document — content, structure, path or liveness (D1; `current_rev` renamed), `docs.frontmatter_raw` and `blocks.raw`/`trivia` hold the bytes inline (D10: `blobs` is entirely the recorder's; no current read touches it or the delta resolver), `created_at`/`updated_at`/`deleted_at` on `docs` and `blocks` replace the `revisions×commits`/`block_changes×commits` joins and the `created_commit`/`deleted_commit` stamps (D6: `created_at` is the identity's birth, carried through the pool's new `created_at` and across cross-document moves; `updated_at` the entity's own last change), and a `docs_move` is a transition — a new head and, with legacy capture on, a revision of the unchanged tree at the new path; the Receipt and the plan preview list the moved document first (D11). Migration 17 rebuilds `docs`, `blocks` and `resurrection_pool` from the 16.x history tables (the frontmatter resolved once through the recorder, the bytes from `blobs` by hash, the timestamps from the joins). `spec/store` 17.0: the DDL, §3.4 step 17, §5.4 restated as the core's steps plus a capture step 15, §5.6, §6.1, §7, §8 (C1–C7 + H1/H3 — I3 restated as the recorder's capture *agreeing* with the head), `migrations::v16-to-v17-heads-inline-bytes-time`; every store/mutate/sync/surface/cli fixture that projects the renamed columns or gains a revision on a move regenerated. `doctor` renders `head present` / `capture complete`. `HistoryRecorder` gains `frontmatterAtRevision`, loses `currentFrontmatterRaw` and `movePath`; `blockRaw(store, blockId)` takes the block id; `reconstructContent`/`loadMutDoc`/the materializer render from the rows.

  Slice 3b, identity claims (same major — M3/D5): the `id_claims(id, repo_id, prefix, minted_at, holders)` table, written by the core with the row that carries each id it mints (`d`, `b`, `r`, `x`, `e`, `rp`, `src`; `c`/`s` stay claimed by the recorder's own `commits`/`archives` rows, `cp` probes `checkpoints` until D4 retires it) and probed with one statement; `holders` bit 0 the core, bit 1 the recorder (set by its capture — `revisions`/`block_changes` — and released only by `history purge`), a row leaving only when no holder remains. The retention squash deletes every `block_changes` row of a wholly archived commit (the earliest-row rule of 15.0 is retired; `block_changes` is a pure projection and `rebuild-index` re-derives the whole table). `resurrection_pool.deleted_commit` → `deleted_at`, `expires_ts = deleted_at + 30 days` anchored on the row (I6 restated). The claims prune: `omg gc` releases the core's hold on claims older than `identity.claims_retain_days` (a new setting, default null = never) that name no core row and deletes those left with no holder — a pruned id MAY be re-minted on a repository without history, the documented consequence; `GcResult`/`gc --json` gain `claimsReleased` (the human line a `, <n> id claims released` suffix when non-zero); `doctor --size` gains the top-level `id_claims` count and an `id claims  <n> ids claimed` line. Migration 17 extended in place (17.0 is unreleased): the pool rebuild writes `deleted_at`, `id_claims` is created and backfilled from every id the current rows and the history still name (bit 1 where a history row names it); a database a 3a build already moved to 17 finishes the identity half on open. `IdentityClaims` is `claim(prefix, id, repoId, mintedAt)` / `hold(ids)` / `isClaimed` / `prune(now)` / `count()` (`IdClaims` replaces `TableUnionClaims`); `maintainEdges` takes `ts`; `runGc` takes `now`. `spec/store` §2.1 rewritten over the table (+ §3, §5.4, §5.6, §7, new §7.3, §8 C5/C6/H6, §9.4, §10); fixtures: `claims.json` new, every observation case gains an `id_claims` projection, the pool's `deleted_at`, the retention cases' squashed `block_changes` rows, the gc outcome's `claims_released`; `spec/mutate`/`spec/sync` pool rows, `spec/surface`/`spec/cli` squash counts, `spec/cli` `doctor --size` and `gc --json` regenerated. The Rust twin follows in its own round.

  Slice 3c, self-contained recovery payloads (same major — M4): a `pending_materializations` row carries what its replay needs and nothing a history table has to answer — `head` (the token whose bytes it renders; replaces `rev_id`, no foreign key), `rendered_hash`, `prior_hash` (the bytes the engine itself last wrote at the path — the `file_hash` the commit validated the file against, captured at commit time; NULL for a created document) and `created_at`, with `commit_id`'s foreign key gone. The materializer renders from the current rows (`reconstruct`) and recognises the engine's own stale file by `prior_hash` instead of a `revisions` self-join; `recoverRepo` compares the disk to `docs.file_hash` and drops a kept row with the heal (file wins); the retention squash no longer pins a revision for a pending row (spec/store §7.1 rule 2 retired); `HistoryRecorder` loses `renderedHash`/`priorRenderedHash`; `materializeRow` takes no `priorHash` option. Supersession is pinned (spec/store §5.7, `spec/mutate` `materialize.json` +3 cases): a later write to a path that still owes a file replaces the row's target and keeps the earliest `prior_hash`, a rename carries the obligation of a write at `from_path` (that row goes), a remove drops the write; there is no cap on pending rows — unresolved recovery work is never discarded for a storage limit. Migration 17 extended in place: the table is rebuilt with `head = rev_id`, `prior_hash` = the previous revision's `rendered_hash` resolved once from the 16.x history, `created_at` = the commit's `ts`; a 3a/3b database at 17 finishes the step on open. New invariant C8 (a pending row names its document's current head and the bytes it renders to; a `remove` row a tombstoned document). `spec/store` §3.1, §3.4 step 17 (5), §5.4, §5.7, §7.1, §7.3, §8, §9.4, §10; `spec/mutate` §4 step 5, §9; `spec/sync` §4.3; fixtures regenerated (`migrations::v16-to-v17-…` gains two pending rows; the retention case that pinned a pending row's revision now archives it). The Rust twin follows in its own round.

  Slice 3d, the slim feed and the checkpoints collapse (same major — M5/D7, D4; `spec/surface` 6.0, `spec/sync` 4.0): the change feed is the core's. `feed(repo_id, epoch, seq, commit_id, ts, origin, actor, reason, batch_id, plan_id)` and `feed_entries(repo_id, epoch, seq, doc_id, path, head, hash, kind, from_path)` are written in every commit transaction — one slim row per commit, one entry per touched document with its kind (`created` | `changed` | `deleted` | `moved`, `from_path` on a move) — and `changes_since` reads them and never `commits`/`revisions`; the repository EPOCH (`repos.epoch`, an `ep_` id minted with the repo) scopes every `seq`, so a cursor is the pair `(epoch, seq)`: `changes_since { cursor?, epoch?, limit?, origin? }` → `{ digests, cursor, epoch, oldest, head, truncated }`, each digest `{ commit, seq, ts, origin, actor, batch_id, plan_id?, summary, revisions: [{ _id, _path, _hash, kind, from_path? }] }`, and a cursor the feed no longer serves — another epoch, past the head, pruned behind `oldest − 1` — is the new error `expired_cursor { epoch, oldest, head }` (`retriable: false`, the message pinned), after which a consumer runs the rescan procedure of `spec/sync` §6 (`query docs { select _id, _path, _hash }`, reconverge, resume from `head`); `cursor: 0` is always valid and `oldest > 1` shows the gap. The core mints the commit id and claims it (`c` joins the claimed prefixes; `cp` is retired); the recorder's `commits` row — `epoch`, `batch_id`, no `checkpoint_id` — is its twin under the same id and seq (`HistoryRecorder.recordCommit` replaces `newCommit`, `dispositionCounts` replaces `changesSince`); `batch_id` is the first committing member's commit id of an observed batch (`= commit_id` for a batch of one and every api commit); `plan_id` rides the feed row for an effect-driven api commit. Feed retention (`spec/store` §7.4): floors `feed.retain_days` (10) and `feed.retain_entries` (10 000) pruned by `gc` (`GcResult.feedPruned`, `gc --json` `feedPruned`, the human line's `, <n> feed rows pruned`), cap `feed.max_entries` (100 000) enforced at write time — "the feed is catch-up, a rescan is recovery, the log is history". `checkpoints` and `commits.checkpoint_id` are dropped: an observed batch writes the repository's reserved `sync_state (repo_id, '', '')` status row (`last_batch_ts`, `last_batch_id`, `last_batch_files`) with the pool sweep in one transaction, and its result is `{ batchId, ingested, suppressed, deleted, conflicted }` (`BatchResult`; `checkpointId` gone — `omg sync --json` says `batchId`, `null` for an empty sweep). `repos_status` reports `feed: { epoch, oldest, head }` and drops `commits`/`unconverged`; `sync_status` reports `epoch`/`oldest`/`head`, `lastBatch`, `capabilities` (no `lastCommitSeq`/`lastCheckpoint`); `version` gains `epoch`; `omg log` gains `--epoch` and renders the entries' kinds; `omg doctor` drops the identically-true `convergence` check; `doctor --size` files the feed under `sync`. `@omgbase/sync`: `ChangesPage` carries `epoch`/`oldest`, `EngineClient.changesSince(cursor, { epoch, … })`, `listDocs()`, `FeedExpired`; the `Coordinator.syncOut(cursor, epoch)` applies digests by kind, runs the rescan on an expired cursor and returns `{ cursor, epoch, written, removed, rescanned? }`. Migration 17 extended in place: the epoch minted per repository, `feed`/`feed_entries` backfilled from the 16.x `commits`/`revisions` (`created`/`changed` from the revisions, `deleted` from the tombstones, `moved` only from a `move <from> -> <to>` reason — resolution 12), `commits` rebuilt, the status row from the latest checkpoint, `checkpoints` dropped; a 3a–3c database at 17 finishes the step on open. New invariants C4 (the dense feed), F1–F3, H4. `spec/store` §2.1, §3.1, §3.4, §5.4, §5.6, §7, §7.2, §7.4, §8, §9.4, §10; `spec/surface` §3, §4, §6, Decisions (6.0); `spec/sync` §4.1, §4.4, §6, §8, Decisions (4.0); `spec/mutate` §4, §9; `spec/cli` `log`/`gc`/`doctor`/`status`/`sync`. Fixtures: `spec/store/cases/feed.json` new (6), every observation case gains `feed`/`feed_entries` and its `c` claims, `migrations::v16-to-v17-…` extended; `spec/surface` `reads::changes-since-epoch-and-expiry` and `changes-since-kinds-move-and-delete` new; `spec/sync` `protocol::sync-out-expired-cursor-rescans` new, `checkpoint.json` projects `sync_state`; `spec/mutate` and `spec/cli` regenerated. The Rust twin follows in its own round (the Rust surface/sync/store runners and version pins are red until then).

  Slice 3e-i, open-only edges, the D9 drops, the six size categories, the three-file schema and the epoch re-mint (same major — M6, D8, D9; `spec/graph` 3.0): the current state asserts, the recorder remembers. `edges` holds the open relations alone — closing an edge deletes its row; `from_commit`/`to_commit` and `idx_edges_temporal` are gone, `idx_edges_src`/`idx_edges_dst` lose their `WHERE`, `dst_kind` loses `'collection'`, and no reader filters an interval any more (`has_anchor()` included; `reads::has-anchor-open-edges` stays as the pin) — while the interval record is the history bundle's `edge_transitions` (16.x's `edges` row verbatim), written by the recorder from the transition's edge list `maintainEdges` hands it (`HistoryRecorder.recordEdgeTransitions`; `retargetEdges` mirrors phantom adoption and a move's re-phantoming on the open row so the record agrees with the edge it describes); the recorder holds the opened edge's claim. Dropped (D9): `properties.created_commit`/`deleted_commit` with the four partial predicates and every `deleted_commit IS NULL` filter (`writeDocProperties` loses its `createdCommit` argument; no read changed — a property row is live exactly while its document's rows are), `collections`, `inferred_edges`. `schema.sql` is three files (`spec/store/schema.sql` core, `schema-history.sql`, `schema-semantic.sql`; `DDL`, `HISTORY_DDL`, `SEMANTIC_DDL`, `ALL_DDL` in `schema.ts`), all executed on every fresh database through Phase 3; the store runner pins the partition. `doctor --size` renders the six categories (`content`, `identity` — `id_claims`, `resurrection_pool` — `recovery` — `pending_materializations` — `history`, `search`, `sync`) and a `feed  epoch <ep>, <n> entries, seq <oldest>..<head>` line; the JSON gains `feed: { epoch, oldest, head, entries, retain_days, retain_entries, max_entries } | null` (the selected repository's, else the store's only one); `SIZE_CATEGORIES` is the six, `sizeReport(store, { repoId? })`. The epoch re-mint (`spec/store` §7.5): `Store.remintEpoch(repoId, ts)` mints a new `ep`, empties the repository's feed, and the next commit is `seq = 1` — the rule for a restore or a rebuild-from-files, neither of which exists in the reference yet; the `remint_epoch` fixture step pins it. Migration 17 extended in place (a 3a–3d database at 17 finishes on open): `edges` copied into `edge_transitions` and rebuilt open-only, `properties` rebuilt, the two tables dropped, the `e` claims refiled. Spec text: `spec/graph` 3.0 (§3.3, §3.5–§3.6, §6, §7, §8, Decisions; `intervals.json` → `spec/store/cases/history/edge-transitions.json`, `open-edges.json` new, every `edges` projection without the two columns); `spec/store` §3.1–§3.4, §5.4, §7.2, §7.4–§7.5, §8, §9.1, §9.4–§9.5, §10, Decisions; `spec/surface` and `spec/cli` where the interval filter and the four categories were named. Fixtures regenerated: store (`feed::remint-epoch-starts-the-feed-over` new, `migrations::v16-to-v17-…` with edges/properties/the dead tables, `schema::fresh`), graph (columns only, plus the one closed row `resolve::deleted-target-re-extraction-phantoms` projected), surface (the query-syntax card's `_dst_kind`), cli (`doctor-size*`, `gc-vacuum`'s size step, `help-card-doctor`). Not here, by design (3e-ii): the `capabilities` manifest table and report member, the `alerts` table and channel, the interop runner's core-composition mapping. The Rust twin follows in its own round (`omgbase-graph` 3.0 with it).

  Slice 3e-ii, the capability manifest and the alert channel (same major — the last Phase 3 slice; phase-1-contracts §1.5, §1.14, §1.16 step 11, §2.1, §2.3, §2.7, §7 resolutions 1, 17, 18 and the alert channel): two core tables. `capabilities(repo_id, capability, state, interface_v, data_v, config, config_hash, coverage, writer_requires, updated_at)` is the per-repository manifest — written at `ensureRepo` (history `enabled`, interface/data 1, coverage `[{ from: <birth>, to: null }]`, `writer_requires 1`; semantic `enabled` iff `embedding.provider` resolves for the repository, else `disabled` — resolution 1, stored vectors never consulted) and by migration 17 step (13) for every existing repository (the history interval anchored on its first commit's `ts`); until the Phase 4 `history enable|disable|purge` / `embed enable|disable` verbs own it, every settings write re-derives the semantic row (a flip opens or closes a coverage interval, a config change moves the hash alone). `version.capabilities` and `capability_unavailable`'s state are the table's rendering (`sync/capability-state.ts` reads the row; the wire shape `{ history: { state }, semantic: { state } }` is unchanged, so no surface fixture moved); `doctor --size` gains `capabilities: [{ capability, state, coverage_from, config }] | null` and the `history  enabled since <ts>` / `semantic  enabled (<model>)` lines, files both tables under `sync` (the contracts' §7.5 assignment for the manifest; the alerts beside it) and emits the contracts' claims-share advice (`identity claims are <share> of the database: …` past 10 %; the feed-cap line is not emitted — it needs a counter the DDL has no home for). `requireWriter(db, repoId)` is step 0 of every write (observe, api commit, observed tombstone): a writer without the history module on a repository whose manifest requires capture is refused with `capability_unavailable { capability: "history", state: "unavailable" }` (retriable; `HISTORY_WRITER_REQUIRED_MESSAGE` pinned) and raises the `writer_refused` alert — trivially true on every 17.0 composition, pinned by a unit test for Phase 4. `alerts(repo_id, code, severity CHECK info|warning|error, message, since, detail, cleared_at)` is the alert channel: `raiseAlert` (idempotent — message/detail refreshed, `since` kept, nothing written when unchanged), `clearAlert`, `listActiveAlerts`, `activeAlerts` (re-derives the derivable condition on every read); the raisers of 17.0 are the materialization backlog (`materialization_backlog`, warning: pending rows older than `recovery.alert_after_minutes`, a new setting, default 10 — re-derived on every read of the channel and after every replay), a replay that threw (`materialization_failed`, error — the row intact, the error propagating, cleared by the next clean pass; resolution 18) and the writer refusal above. Every MCP tool result that is a JSON object gains a trailing `alerts: [{ code, severity, message, since, detail? }]` member ONLY when the call's repository has an active alert (a quiet repository's results are byte-identical; never on an error envelope or an array result); the CLI prints `alert[<severity>] <code>: <message>` lines to stderr after a verb (not for help, the workspace-less verbs, `mcp`, `shell`, `--server`); `doctor` gains an `alerts` check (`ok` iff none active; the detail names them) and its help summary says so. The interop runner maps the core composition (`OMGBASE_CAPABILITIES=core`): every `provider_unavailable` outcome of a case's expectation becomes `capability_unavailable { semantic, disabled, fix }` in the RUNNER (`coreModeInteropExpect`, keyed on the composition, never in the fixture; the run refuses to regenerate), so `interop::read-query [ts→ts]` is green under core. Migration 17 extended in place (steps (13)–(14): the two tables, the manifest rows per repository; a 3a–3e-i database at 17 finishes on open); the migration fixtures run under the fixture clock `2026-09-27T00:00:00.000Z` (§9.3 — the manifest's `updated_at` is otherwise unprojectable). The recorder-only suites `garbage.json`, `delta.json`, `retention.json` moved under `spec/store/cases/history/` unchanged (§9.5). Spec text: `spec/store` §3.1, §3.4, new §5.8, §7.2, §8 A1, §9.1, §9.3–§9.5, §10, Decisions; `spec/surface` §4 "Alerts" (the envelope member; `version.capabilities` from the manifest), §6 (the `recover` step, `reads::alerts`), §7.3 (the core-composition mapping); `spec/cli` §3.1 (the stderr lines), `doctor` (the check, the size lines and JSON member, the advice), §8 (the `sql` device); `spec/sync` §3 (`recovery.alert_after_minutes`, the settings-write refresh); `docs/data-model.md`, `docs/mcp-api.md`. Fixtures: store `schema::fresh` and every `migrations::` case's `tables` gain the two tables, `migrations::v16-to-v17-…` projects `capabilities` (history enabled from `c_1`'s ts, semantic disabled) and the empty `alerts`; surface `reads::alerts` new, nothing else moved; cli `admin::doctor-alert` new (the failing `alerts` check in both modes and the stderr line after `find`'s `no hits`), `admin::doctor*` gain the `ok alerts` line, `invoke::help-card-doctor` the summary, `admin::doctor-size*` the two file lines and the `capabilities` member. The Rust twin follows in its own round; these fixtures are its contract.

  Release prep (2026-10-26; same major — Brendan's two decisions, fixture first, both engines in one round): **(a) cursor 0 on a pruned feed is expired.** `changes_since` fails `expired_cursor { epoch, oldest, head }` when the epoch is not the repository's, or `cursor > head`, or `cursor < oldest − 1` — for every cursor, 0 included (the slices' rule `0 < cursor < oldest − 1` made cursor 0 always valid, so a consumer with no stored cursor on a pruned feed was silently served from `oldest` and never saw the deletions the pruned rows carried). An empty feed and a feed that still begins at 1 serve cursor 0; a feed pruned to `oldest ≥ 2` expires it and the first-time consumer bootstraps by the `spec/sync` §6 rescan — "a first-time consumer must not silently miss deletions". With it: `omg log --since <an instant before the oldest retained row>` resolves to `oldest − 1` ("everything the feed holds") instead of 0; the semantic drain's watermark rule drops its `> 0` guard (a watermark of 0 on a pruned feed rescans); the `changes_since` tool description says a first read of a pruned feed rescans. Fixtures: `reads::changes-since-epoch-and-expiry`'s `{}` after the gc is now the envelope; `protocol::sync-out-cursor-0-on-a-pruned-feed-rescans` is new (with the coordinator fixtures' `engine { ts, gc: { retain_days, retain_entries } }` step); `spec/surface` §3, `spec/sync` §6/§8, `spec/cli` `log`, `spec/store` §10 record it. **(b) `idx_claims_repo_prefix` is dropped.** The `id_claims` table and its primary key stay; the `(repo_id, prefix, minted_at)` index goes from `schema.sql`/`DDL`, and migration 17 runs `DROP INDEX IF EXISTS idx_claims_repo_prefix` at both entry points (a 3b–3e-ii database at 17 loses it on the next open). About half of the ≈ 130 B per minted id (`docs/modular-core/baseline.md` §2) was this index; the claims prune is gc-time and the size line on demand, both scan, the mint probe is the primary key's; re-adding an index later is additive. Fixtures: `schema::fresh` loses the entry; `spec/cli`'s five size reports lose the index's `sqlite_schema` row (96 → 95). Measured (`baseline.md` §2 "17.0 (release prep)"): `id_claims` bytes roughly halved against the 3e-ii rows at the same 5,715 rows.

### Patch
- `has_anchor()` (OQX row method on blocks) answered true for a block whose anchored link had been edited away: both engines probed `edges` for `src_block = ? AND anchor IS NOT NULL` without the `to_commit IS NULL` filter every other edges reader applies, so a closed edge row still counted. Now `AND to_commit IS NULL`, byte for byte in both engines, pinned by `spec/surface` `reads::has-anchor-open-edges` (two anchored paragraphs, one rewritten without its link; `has_anchor()` names the other alone, agreeing with the open `links` rows). No shape changed; spec/surface 5.1 README §1.3 and §9 note it.
- Modular-core Phase 1, the TypeScript half (docs/modular-core/README.md §5 "Dependency-direction check", §6 "Phase 2 opener"): the history and semantic behaviour wrapped behind interfaces with today's code as the one implementation, and a dependency-direction check so no new import reaches a concrete history/semantic module from the current-state layers. No behaviour, schema or fixture changes — every existing test passes unchanged; the bump is `patch` because `@omgbase/core`'s public surface GROWS (the capability types, `defaultCapabilities`, `StoreOptions.capabilities`, `Store.capabilities`, the registry) while nothing it did changes.

  - `src/core/capabilities/` — `HistoryRecorder` (the write half every write entry point calls per committed transition — `newCommit`, `captureRevision` with the id-assigned tree, frontmatter raw, rendered hash, path and commit; `recordDispositions`; `movePath` — the current-state-through-history reads `currentFrontmatterRaw`/`renderedHash`/`priorRenderedHash`, the surface's `readAtRevision`/`blocksHistory`/`diffBlocks`/`diffUnified`/`docDiffUnified`/`docsHistory`/`changesSince`, and `markReachable` + the retention/archive entry points), `SemanticProvider` (`blockContexts`, `blockVector`, `docVector`, `available`, the drain's `embed`/`embedDocs`/`pruneForeign`, `vectorSearch`/`docVectorSearch`), `IdentityClaims` (`claim`, `isClaimed`), the `Capabilities` composition `{ history | null, semantic | null, claims }`, and the defaults `HistoryRecorderImpl`, `SemanticProviderImpl`, `TableUnionClaims` (the `ID_TABLES` union, moved from `Store`). `Store` takes `capabilities?: (store) => Capabilities` and binds the set to its connection (`capabilitiesOf(db)`, `requireHistory(db)`, `semanticOf(db)`); `Workspace` names `defaultCapabilities`; a bare `new Store()` installs the same defaults.
  - Routed through the seams: `ingestFile`/`ingestInto` (the commit row, steps 0–2 and step 10), `runPhases` (the commit row, the move's revision path and rendered hash), `tombstoneObservedDeletion`, `currentFrontmatterRaw`, `readDocumentAtRevision` (its body is `graph/history.ts`'s `reconstructAtRevision`), the materializer's render and prior-bytes rule, `sweepUnreachable`'s mark, the size report's archived/retention lines, OQX `semantic()`'s vector reads, the MCP history tools and the `semantic` gate. The mint oracle is `claims.isClaimed`.
  - `search/cel/compile.ts` deleted (D9: dead, no importer); `FilterInvalid` lives in `core/filter-invalid.ts` (`search/cel/parser.ts` re-exports it), `SemanticVec` in the capability types.
  - The dependency-direction check: `src/dependency-direction.test.ts` reads the import graph and fails on any import from `core/**` (except the seam), `mutate/**`, `sync/**`, `oqx-js/**`, `reconcile/**` into `graph/history.ts`, `core/store/{archive,retention,delta}.ts`, `search/{embeddings,vector,tasks,drain}.ts` or `search/cel/**` that `core/capabilities/import-allowlist.json` does not name (and on a listed edge that is no longer live — the list only shrinks); `eslint.config.js` carries the same rule for the editor. Before: 14 edges; after: the two allowlisted (`writers.ts` → `delta.ts`, `gc.ts` → `delta.ts`, each with its inventory row).
- OQX 0.28 — comments. `//` runs to the end of the line, `/* … */` across lines (no nesting); both are whitespace to the lexer, so they may stand wherever whitespace may (between tokens, inside a block, inside a template's `${ … }`), are not recognised inside a string literal or a template's text, and are dropped by the canonical printer (the tree records no trivia). An unterminated `/*` is the lex error `unterminated comment at <offset>`; a single `/` is still division; `#` is still a lex error. New fixture suite `spec/oqx/cases/comments.json`; both engines; `@omgbase/oqx-syntax` highlights comments in every grammar and the editor configuration gains the `comments` key (line and block toggling); the `query_syntax` manual notes the syntax.

## [0.29.3] - 2026-10-23

### Patch
- OQX 0.27 — a body's `select` names are the names of its rows everywhere. Through 0.26 only `where`, `having` and the items to an item's right saw a `select` alias; now every clause that reads the rows does — `where`, `having`, `frontier`, a `follow` destination (`follow kids` with `kids: children { where ok }`), `flatten`, a `group by` key, `order by` (`order by decade` with `decade: age / 10`) — and a nested block reads an enclosing body's alias through `^alias` (`^people count { where kind == ^k }` with `k: kind`), the alias's expression inlined shifted to the scope it is read from. An alias shadows a same-named row field wherever it is visible; `$it.name` reads the field. A block alias inlines as a value-position directive inside an expression (`where kids.size() > 1`; an error through 0.26) and still means "non-empty" alone as a leaf. In a grouped body a key that is a bare alias name takes the alias's expression and the post-group clauses read it as the key (`select kk: kind, n: count() … group by kk order by n desc`). Forward references stay errors, `^name` from a block included; `from`, `limit`/`offset` and the source are never rewritten. The tree keeps the surface form; `resolveAliases` / `resolve_aliases` perform the substitution and the `references` pass skips what they substitute. New fixture suite `spec/oqx/cases/alias-scope.json` (21 cases); the fixtures that pinned the old rule are flipped. The `query_syntax` card and manual describe the rule.

## [0.29.2] - 2026-10-22

### Patch
- **OQX 0.26 — collection-scoped queries** (`spec/oqx` 0.25 → 0.26; new suite `collection-scoped`, 28 cases: 1498 → 1526 fixtures). A query names its source as the collection before its body — `modules { select id, name where id == "launch" follow distinct ^modules { where id in ^needs depth 2 } order by $depth, name }` — instead of a `from` clause inside it. The form is the 0.17 receiver block with the implicit `collect`, so it parses to the identical tree and nothing in evaluation, planning, scoping or the AST changed; what moved is what is canonical. GRAMMAR §2 now leads with `<collection> [<consumer>] [distinct] { body }`; a body never names its source (the receiver supplied the rows), so `from E` inside a body keeps its one meaning, the re-projection (`people count { from jobs where !end }`, `follow _out_links { from _dst }`); the clause form `select … from S …` stays an accepted legacy spelling of the same tree and is no longer written anywhere. **The canonical printer** (AST.md §6) writes every query whose source can head a block collection-scoped and `collect` as the bare brace (`x collect { … }` → `x { … }`, `x collect distinct { … }` → `x distinct { … }`, the projection leading without `select`; a `collect` over a directive receiver keeps the word, `jobs first { offset 0 } collect { … }`; a literal, range, operator or aggregate source still prints in the clause form) — so `references` steps print `follow kids { … }`. The source hints were reworded (`a query must name its source before its body: \`<collection> { … }\` …`; the top-level predicate error points at `<collection> { <predicate> }`). Two more sugars desugar in the parser (suite `directive-sugar`, 28 cases): **a consumer word with no block is the directive over the empty block** — `people count`, `jobs first.employer`, `_nodes exists`, `jobs count distinct >= 1`, `follow kids first` — since a consumer word right after a complete receiver can be nothing else (the printer writes the braceless form whenever the word is written and the block is empty; the clause form's top-level `from people count` keeps its whole-query hint); and **a projection-only block over a lookup is the lookup's projection** — `jobs[0] { name }` ≡ `jobs first { name offset 0 }`, `jobs[p] { name }` ≡ `jobs first { name where p }` — refused when the outer block carries a clause of its own (it runs after the pick), when the inner directive is `distinct`, or when an outer alias would shadow a name the inner `where` reads; one consequence: `jobs[0] { name }` over no jobs is now `null` (`first` of none) where the two-directive tree gave `[]`. And **`follow` is legal in every body**: a where-position directive's block yields its walk's occurrences for the consumer to reduce (`children count { follow children } > 2`, `children { ^desc: id follow children }`; `exists`/`none` over a walk are the seeds' existence) — through 0.25 it was the eval error `` `follow` is only valid on a select-position collect ``; both engines route every consumer through one row path, so the walk, `flatten`, `group by`, ordering, `distinct` and the bound apply alike. `LANGUAGE_VERSION` 0.26 in both implementations and in `@omgbase/oqx-syntax` (assets regenerated; no lexical change — `from` stays reserved).

  - omgbase surface (patch, both engines): the `query_syntax` card and manual teach the collection-scoped form (byte-identical in TS and Rust), the tool descriptions' examples and the `omg query` help examples are respelled, the `graph` macro's `queries` text prints collection-scoped (`docs { … follow distinct _out_links { from _dst depth 2 } }`), the selector's root error reads `` `docs { … }`, `blocks { … }` or `nodes { … }` ``, the selector's expression wrapper is `docs { select __omg_x: <e> }` (a malformed slot now reports `unexpected '}'` where the leaked `from` was); `spec/surface` fixtures regenerated (`reads`, `examples`, `interop`, `tool-descriptions`), `spec/cli` `invoke` regenerated. `@omgbase/dataview` emits `<source> { select … }`. Documentation, READMEs and every example converted.

## [0.29.1] - 2026-10-21

### Patch
- `@omgbase/embedder`: the build sets the executable bit on `dist/src/bin.js` (`node dist/src/postbuild.js` after `tsc`; `markExecutable`, tested). `tsc` writes the file with its `#!/usr/bin/env node` shebang at 0644, and the engine spawns `embedding.provider` directly, so `omg init --embedder <checkout>/packages/embedder/dist/src/bin.js` failed at `omg source add` with `embedder_failed … spawn … EACCES`. A published install never saw it (`npm` sets the bit on a `bin` entry); a monorepo build did.
- `@omgbase/core` / `omgbase-search`: when a stdio provider fails to spawn with EACCES or ENOENT and the command's first token ends in `.js`/`.mjs`/`.cjs`, the `embedder_failed` reason gains a hint, byte for byte the same in both engines: `Hint: the command names a JavaScript file; run it through node — set embedding.provider to \`node <command>\` — or give the file the executable bit` (`spawnHint` / `spawn_hint`; the reason text is unpinned by the spec — spec/cli `embed-broken-provider` — so the message grows rather than a `data` member). Pinned by unit tests in both crates with a 0644 `.js` file.

## [0.29.0] - 2026-10-21

### Minor
- Surface 5.1 — the payload diet, decided from the 2026-10-21 agent-bench run (348-document repository; three payloads replayed as cached prefix on every turn):

  - `docs_tree` rolls up to directories by default: one row per directory within `depth` segments — `{ _path, docs, blocks }` — plus `files_here` (the documents at the prefix itself, counted, not listed) and `total`; `files: true` lists the documents within `depth` as lean `{ _id, _path, blocks }` rows, `updated: true` adds `_updated_at`. No `kind`, no `docs: 1`. On the timeline corpus `docs_tree { depth: 2 }` went from 26.9 kB (200 rows, a second page) to 0.9 kB (15 directory rows). The 5.0 page is not reproducible exactly (a result-shape change kept a minor: payload wins).
  - `execute { plan_id }` alone: the MCP server remembers the plans it produced in this process (the last 64 `plan` results, by id) and runs the remembered Plan through the full plan form — `stale_plan` vs `plan_mismatch` exactly as if the Plan had been echoed, a selector plan replayed without OQX — so a client sends 64 hex instead of echoing 5–19 kB. An id the server does not remember is the new `plan_unknown { plan_id }` (retriable). The plan and digest forms are unchanged; the `plan` ladder now ends "Commit: execute { plan_id }."
  - `query_syntax {}` serves a ~3.5 kB hand-written card `{ syntax, sections }`; `{ section: "<name>" }` one chapter of the manual (`sugar`, `paths`, `targets`, `scoping`, `scalars`, `predicates`, `nested`, `select`, `flatten`, `order`, `follow`, `semantic`, `examples`); `{ section: "all" }` the whole 38 kB manual 5.0 returned by default; an unknown name is `filter_invalid` with the names and a `fix`. Both engines serve every text byte for byte.

## [0.28.0] - 2026-10-20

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

## [0.27.1] - 2026-10-19

### Patch
- The row-function rewrite targets `$it`, not a private `$self`. A bare row function (`text("x")`, `under(…)`, `semantic(…)`, …) now becomes `$it.text("x")` — `$it` is the language's own name for the scope's row (`spec/oqx` SEMANTICS §2) — instead of a method on a synthetic `$self` receiver the store context answered with the row. That receiver was an undocumented `$` name omgbase had added against its own name rule (`spec/surface` §1.2: omgbase adds no `$` names), and it leaked: a typed `$self.path` read the row's path on both engines. The `$self` branch is removed from both contexts; a typed `$self` is now an unknown OQX identifier like `$id` — absent, matching nothing — pinned by `query-errors::dollar-self-is-not-a-name`. Every other result is unchanged.

## [0.27.0] - 2026-10-17

### Minor
- Delta tree nodes (spec/store 16.0, §4.1 "Delta nodes", §4.4 "Checkpoints"). A revision's body root, a container's children and its frontmatter may be stored as a **delta against the same list of the document's previous revision** (`seq − 1`, the base implicit) — `tree_nodes.entries` `{"d":[["=",n],["~",<entry>],["+",<entry>],["-"]]}` and a frontmatter blob `{"f":[["=",n],["~","<line>"],…]}`, told apart from the 15.x full forms by the first byte (`[`/`-` vs `{`), the ops Myers' shortest edit script grouped (the same algorithm `docs_diff_unified` pins). A revision is a **checkpoint** (every list full and self-contained, the frontmatter raw) at `(seq − 1) % 16 == 0`, when it has no live predecessor, and per list whenever the delta would not be strictly smaller. A reader resolves a `{`-form by walking back at most 15 revisions; the GC mark is explicit (a node marks what it names; the base revision marks the rest) under the **base-liveness** rule — the retention squash re-writes a kept revision in checkpoint form before archiving its predecessor (`squashed.checkpointed`), and archive segments hold checkpoint forms only. **Migration 16 is empty**: every 15.x node and raw frontmatter blob already is a checkpoint form, so the step only moves `user_version` — a major because a 15.x engine cannot read a `{`-form node. Measured (`core/store/delta.test.ts`, spec §10): a six-key frontmatter edit 44–63 B per revision against 99–103 B monolithic (blob references instead of inlined lines: 107–126 B — not chosen); a 40-block journal logline 379 B of nodes against 6.8–7.2 KB; a six-key YAML file edit 145–154 B against 738 B; twenty edits of a ten-paragraph document 5.5 KB of nodes against 38 KB; a 15-delta reconstruct 0.5 ms. Rust twin (`crates/omgbase-store`): `edit_script.rs` (the Myers script, now the store's — `omgbase-surface`'s `history.rs` re-exports it, patch), `delta.rs` (encodings, parsers, `TreeResolver`, `checkpoint_form`), `writers.rs` (`TreeWriteContext`, `write_block_tree_in`, `write_frontmatter_blob`, `previous_revision`), `observe.rs` step 0, `read.rs`/`mutate.rs` resolved frontmatter, `derived.rs`/`retention.rs` explicit mark, `archive.rs` (`checkpoint_bodies`, segments in checkpoint form, `checkpoint_dependents`, `SquashResult.checkpointed`), `schema.rs` 16; the `omgbase` CLI's `history export --json` carries `checkpointed`.
- YAML and JSON documents join the properties pipeline (spec/properties 1.2, §3.4): a `yaml`/`json` document's whole top-level mapping is its frontmatter — written as `source = frontmatter` rows, the same source a Markdown fence uses, so bare keys (`select focused_intent from docs where path == "/attn/focus.yaml"`), `data.<k>`/`frontmatter.<k>`, `entries(frontmatter)`, the `where` pushdown and `docs_read.properties.frontmatter` read it unchanged, on the observe path and the API path (`create`, `set content`) alike. A YAML stream's first document is the mapping; a parse error (the reference no longer takes a lenient parser's recovered mapping), a non-mapping root or an empty file yields no rows. No inline and no computed rows for these formats (`title`/`tags` are authored keys; no basename title). The frontmatter effects stay Markdown's for now: `set`/`unset frontmatter.<key>`, `docs_set_meta` and `create { frontmatter }` on a `yaml`/`json` document are refused with `type_mismatch` instead of fencing the file. New fixtures `spec/properties/cases/whole-document.json` (a `format` field per case) and `spec/surface` `reads::yaml-json-documents`. The Rust twin follows: `omgbase-properties` (unchanged rows), `omgbase-store`'s observe properties step over `omgbase-format`'s YAML/JSON mappings, and `omgbase-surface`'s refusal.

## [0.26.0] - 2026-10-17

### Minor
- Mutate 3.6 — `set`/`unset frontmatter.<key>` edits **one entry** of the frontmatter and leaves every other byte alone (`spec/mutate` §11.3, §11.10 "Frontmatter entries"). Through 3.5 the effect re-serialized the whole mapping (`compose(parse(previous) patched)`), so a `set` of one key turned a flow list into a block sequence and dropped quoting and comments on every other key (the attn `set frontmatter.cues` finding). The planner (`mutate/effects.ts` `patchFrontmatterKey`, `mutate/frontmatter-parts.ts`) now cuts the document's head into parts by a byte-exact lexical line rule — the opening fence, one part per column-0 `key:` entry with its continuation lines and the blank/`#` lines that lead it, the trailing lead run, the closing fence — replaces exactly the key's own lines (`stringify({ key: value })` in the fence's line endings, the key's leading comment kept, duplicates removed), inserts a new key after the last entry (before trailing comments; before the closing fence when no entry exists), removes an unset key's part, and removes the frontmatter with the separator's first line ending when only the fences would remain (the pinned `unset-last-frontmatter-key` bytes). A document without frontmatter composes a fence as before. **No schema change**: a revision's frontmatter stays one blob (`spec/store` 15.0) — the per-key-parts storage encoding was measured on a reference branch and found to cost more per revision than it saved (the parts index, not the blob, dominates); storage is a later delta-encoding round. Fixtures: `spec/mutate` `effects.json` 97 → 104 (`set-fm-leaves-other-parts-byte-identical`, `set-fm-continuations-and-comments`, `set-fm-quoted-and-duplicate-keys`, `set-fm-crlf`, `set-fm-empty-fences`, `set-fm-non-mapping-body`, `unset-fm-keeps-comments-and-fences`); `spec/surface` `examples.json` (the `plan` ladder's frontmatter rungs keep `tags: [process, fire]`; three `plan_id`s moved, the `execute` rung's digest in its description and `tool-descriptions.json`) and `interop.json` (two authored `execute` digests re-pinned); `spec/cli` `docs.json` (`omg meta`'s diff keeps `tags: [text, images]`). The Rust twin follows (`omgbase-mutate` planner + a `frontmatter_parts` module; `descriptions.rs` regenerated).

## [0.25.0] - 2026-10-17

### Minor
- Four teaching and tolerance changes from the 2026-10-17 agent-bench re-run (spec/surface 4.11; spec/mutate 3.5 patch):

  - **Stringified JSON arrays.** Every string-list argument (`docs`, `ids`, `roots`, `blocks`, `select`, `unset`) accepts a string that IS a JSON array of strings (`ids: "[\"b_1\",\"b_2\"]"`) as that list; a `[…` string that is a JSON array with non-string members keeps the "must be an array of strings" error with the parsed array as its `fix`, a malformed `[` the comma split (`reads::arguments`).
  - **The `plan` ladder** spells `diffs: true` as the opt-in it is (`Need file bodies? add diffs: true.`); no rung moved.
  - **`block` on a links row** — the source block the link was written in (`select t: block.text from links …`), mirroring `doc`; absent for a frontmatter link; `block.id`/`block.path`/`block.doc_id` read the row's own columns and a `where` over `block.<k>` pushes down (`query-links::block-*`).
  - **`id in ["a", "b"]`** on `query` or a `plan`/`apply`/`execute` selector: the parse error gains `; a list is written as a tuple: (…)` and `data.fix` — the same request with `[…]` rewritten to `(…)` — when the bracket holds a comma list of literals (`query-errors::bracket-*`, `effects::select-bracket-list-is-a-tuple`). The language is unchanged.

## [0.24.0] - 2026-10-17

### Minor
- `created_at` is an engine attribute (spec/surface 4.10, §1.2): on **docs** the commit `ts` of the document's first revision (`seq = 1` — exactly `revisions first { ts values }`), on **blocks** the earliest commit `ts` among the block's `block_changes` (`updated_at`'s join under `MIN`), an ISO string in `updated_at`'s form. It is the instant omgbase first observed the thing, not a filesystem time, and it survives the store 15.0 retention squash (every revision/commit row and each block's earliest `block_changes` row stay). Bare, winning on collision: an authored `created_at:` key is `data.created_at` (`attrs.created_at` on a block). The docs form plans exactly as `updated_at` does (`where created_at < date("2026-01-01")` pushed to SQL, `order by created_at` over the pushed rows, `doc.created_at` and `dst.created_at` as the joined document's subquery); the block form is residual like the block's `updated_at`. Fixtures: `query-docs` +7, `query-blocks` +5, `reads::created-at` (three days of one document around `history_export { prune }`); `query_syntax`'s reserved-names table lists it (the Rust twin `reference.rs` updated byte for byte). The Rust engine's attribute arms follow in a separate change.
- OQX 0.25 (`spec/oqx` 0.24 → 0.25): **`flatten`** — the last language gap for
  Dataview parity (`FLATTEN`), as useful as `group by`. `flatten <expr> [{ … }]
  [as <name>]` sits after `follow` and before `group by` in the fixed clause
  order (`select from where frontier follow flatten group by having order by
  limit offset`) and is the one clause that may repeat: each splits one value
  into rows — an array one row per element (an empty one yields none), an object
  one row, a missing field one row with the name absent (never dropped), a scalar
  one row — and every output row is the **parent row** with the name bound beside
  its fields at the same depth (`flatten tags` rebinds `tags`, `flatten tags as t`
  keeps the list). A written block is the ordinary receiver block over the
  elements, applied first; flattens chain and later clauses read the bound names;
  a flattened row's `$key` is the pair `[parent, element]`. New suite
  `spec/oqx/cases/flatten.json` (74 cases; 1547 fixtures); every `expect.ast`
  body gains `flatten: []`.

  - `@omgbase/oqx` 0.25.0 is bumped by hand with its CHANGELOG, per the
    standalone convention (`none` here so the release does not bump it again);
    the `oqx` crate follows by the Rust twin (`none` here), after which
    `omgbase-surface` and `omgbase` move their pin to `oqx = "0.25.0"`.
  - `@omgbase/oqx-syntax`: `LANGUAGE_VERSION` 0.25; `flatten` as a clause word,
    `as` as its name binder; both contextual; assets regenerated.
  - `@omgbase/core`: a flattened query yields the parent rows — the `id`/`path`
    envelope is injected as usual and repeats per element; paging is positional
    with a `null` cursor (the `group by` precedent: the keyset cannot land inside
    a document's elements); `flatten … as id` / `as path` is refused; the tier-3
    planner declines a flattened query whole; the unknown-names pass judges the
    expression on the rows and a block's names against the element kind, never
    the bound name; the write selector fans out per flattened row with
    `expect.max` over the flattened count (two `effects.json` fixtures); the
    `query_syntax` reference states the clause order and gains a `flatten`
    section; the alchemy corpus gains tags-per-process and open-tasks-per-document
    flattened queries; the conformance suite runs three flattened queries.
  - `omgbase` (npm): the `omg query` surface inherits the flattened result shape.
  - `omgbase-surface`: `reference.rs` twin regenerated byte for byte;
    `spec/surface/cases/examples.json` regenerated (the `query_syntax` text).
  - `omgbase-mutate`: `spec/mutate/cases/effects.json` gains the two selector
    fixtures (a Decisions line; no shape moved).
  - `omgbase` (crate): the Rust twin implements the language round from the
    report and the spec (open until it lands).

## [0.23.0] - 2026-10-15

### Minor
- History retention (spec/store 14.2 → 15.0, spec/surface 4.8 → 4.9, spec/cli 4.5 → 4.6): `omg history plan | export [--prune] | attach | detach | list`. A retention policy (`history.retention` settings: `keep_days`, a `ladder` of `one per day|week|month|year` rungs, `per_doc_max`, `keep_origins`, per-glob `overrides`) selects the revisions whose bodies move to an **archive segment** — one new SQLite file per export under `.omgbase/archives/` (`spec/store/archive.sql`, with a manifest) — and `--prune` squashes the store in one transaction: an archived revision keeps its `revisions`/`commits` rows (the `revisions` target, `docs_history` and `changes_since` keep listing it) and loses `root_tree`/`frontmatter_blob`, gaining `archive`; wholly archived commits' dispositions go, their block changes go except each block's earliest row (the mint oracle's); GC sweeps the bodies; the segment is recorded in the new `archives` table. Reads at an archived revision (`docs_read { at }`, `docs_read_at`, `docs_diff`, `docs_diff_unified`, `omg diff`) go through the attached segment byte for byte, or fail with the new `revision_archived { rev, archive, path? }`; the `revisions` target and `docs_history` gain `archived`. Schema v15 migration rebuilds `revisions` (nullable body columns, `archive`) and creates `archives`; `doctor --size` gains `archived` and the retention advice. Fixtures: new `spec/store/cases/retention.json`, `reads::archived`, `spec/cli` `history.json` 42 → 70; every store/mutate/sync projection gained `archive: null` / `archives: []`.

## [0.22.0] - 2026-10-15

### Minor
- Dates and durations in OQX queries (spec/surface 4.8 §1.3 "Dates and durations"): the Dataview-parity function set as omgbase host functions through `@omgbase/oqx`'s `callFunction`/`callMethod` seam. A date is an ISO-8601 string (what the store already writes and OQX already orders), a duration a number of seconds — no new value kinds. `date(x)` resolves the named points `now`/`today`/`yesterday`/`tomorrow`/`sow`/`eow`/`som`/`eom`/`soy`/`eoy` against the host clock in UTC (pinned by `OMGBASE_SPEC_CLOCK`) or canonicalizes an ISO string (a date-only input stays date-only; `+00:00` → `Z`); `dur(x)` parses Dataview's duration grammar (`"1h30m"`, `"2 days, 3 hours"`, every unit spelling, case-insensitive) and ISO-8601 durations (`PT1H30M`) to seconds (a year is 365 days, a month 30). Methods on a date string: `plus`/`minus` (a number of seconds, or a duration string whose months/years are calendar-aware with the day clamped — Jan 31 + `"1 month"` is Feb 28), `until` (signed seconds), `year`/`month`/`day`/`weekday` (1 = Monday)/`hour`/`minute`/`second`/`date`, `format` (`yyyy MM dd HH mm ss MMM EEE`, everything else literal); on a number: `dur_text` (`"1h 30m"`) and `dur_iso` (`PT1H30M`). Everything is total — a non-date receiver or argument is absent, so a `where` over mixed data filters quietly — except a wrong arity (`filter_invalid`). Arithmetic is methods, never operators: `+` with a string concatenates and keeps doing so. The runner folds a `date(…)`/`dur(…)` over literals (and a date method over literals) to the literal before planning, so `where updated_at < date("today")` pushes down as a plain text comparison and a named point resolves once per query. Fixtures: `spec/surface/cases/query-dates.json` (37 cases, run under the corpus clock — a query case now runs with the process clock pinned to `2026-09-27T00:00:00.000Z`); `query_syntax` gains a dates row; `docs/query-language.md` a dates section. The Rust twin (`omgbase-surface`) implements the same set from the spec.
- OQX 0.24 (`spec/oqx` 0.23 → 0.24): **`group by` with aggregates** — the one
  language gap for Dataview parity, and the end of "a census needs a full-repo row
  dump". `group by <key>, …` and `having <pred>` sit after `follow` and before
  `order by` in the fixed clause order; the rows a body yields become one row per
  distinct key tuple (identities: absent ≡ null; first-appearance order); the
  body's select, `having` and `order by` then read the **group** — a key, an
  aggregate (`count()`, `count(e)`, `sum`, `avg`, `min`, `max`, `collect`,
  `first`, `last`, `any`, `all`, with `count(distinct e)` / `collect(distinct
  e)`), or `rows` (the group's rows, a value and a receiver: `rows count { where
  checked }`, `rows collect { select title }`) — and any other bare name is a
  parse error naming it. Value aggregates see present values only (`sum` of none
  is `0`, `avg`/`min`/`max`/`first`/`last` of none absent); `any`/`all` test
  truthiness. Without a `select` the projection is the keys plus `count`.
  `count { … }` is a value wherever a value stands. New suite
  `spec/oqx/cases/group-by.json` (94 cases; 1473 fixtures); every `expect.ast`
  fixture gains `groupBy: null` / `having: null` on its bodies.

  - `@omgbase/oqx` 0.24.0 is bumped by hand with its CHANGELOG, per the
    standalone convention (`none` here so the release does not bump it again);
    the `oqx` crate follows by the Rust twin (`none` here), after which
    `omgbase-surface` and `omgbase` move their pin to `oqx = "0.24.0"`.
  - `@omgbase/oqx-syntax`: `LANGUAGE_VERSION` 0.24; `group by`/`having` as
    clauses, the aggregates as builtin functions before `(`, `rows` as an
    intrinsic; `group`/`having` contextual; assets regenerated.
  - `@omgbase/core`: a grouped query yields groups, not store rows — the runner
    injects no `id`/`path` envelope (a hit is the projection as written, as
    `bare` yields; `bare` is accepted and changes nothing), pages by position
    with a null cursor, keeps `values`; the tier-3 planner declines a grouped
    query whole (decline (c) extended to the post-group clauses; SQL `GROUP BY`
    pushdown is a later round); the unknown-names pass judges keys and aggregate
    arguments on the rows and a `rows … { }` block's names on the grouped rows'
    kind (a `groupBy` step of `references`); the `query_syntax` reference states
    the new clause order and shows a grouped example; `spec-versions` oqx 0.24;
    the alchemy corpus gains a documents-per-layer census and a tasks-per-document
    checked/unchecked grouping; the conformance suite runs six grouped queries.
  - `omgbase` (npm): the `omg query` surface inherits the grouped result shape.
  - `omgbase-surface`: `reference.rs` twin updated byte for byte;
    `spec/surface/cases/examples.json` regenerated (the `query_syntax` text).
  - `omgbase` (crate): the Rust twin implements the language round from the
    report and the spec (open until it lands).

## [0.21.0] - 2026-10-14

### Minor
- `same` dispositions are no longer persisted (spec/store 14.2, spec/cli 4.5). The matcher still produces a `same` verdict for every untouched block — and the observe outcome still counts it — but the store writes `dispositions`/`block_changes` rows only for verdicts that changed a block (`inserted`, `edited`, `moved`, `edited_moved`, `deleted`, the split/merge/copy lineage, `resurrected`, `bulk_rewrite`, the cross-document kinds). Measured on a real repository, nine in ten of the ~18.5 rows written per revision were `same`: 11 MB of dispositions plus an estimated 5–7 MB of block changes nothing read. Consequences, chosen on purpose: a block's `updated_at` (both readers: the OQX `blocks` binding and the legacy filter compiler) is now the block's own last change — inserted, edited, moved, split/merge lineage — not its siblings'; `blocks_history` lists the commits that changed the block (its tool description says so); `changes_since` summaries over api commits no longer inflate `<n> edited` with untouched blocks. The api path (`mutate/known-ids.ts`) classifies every carried block against its live row exactly as `spec/reconcile` §2 classifies a carry — raw hash, parent, sibling index — so a one-paragraph `plan`/`execute`/`blocks_update` edit writes one row instead of stamping every carried block `edited`, and a position-only change is `moved`. The first revision's `inserted` rows are untouched (the mint oracle depends on them). What is lost: the tables can no longer say "present and unchanged in commit X" — derivable by diffing two revisions (`docs_diff`). A pre-14.2 database keeps its historical `same` rows until `omg gc` runs: the default sweep now deletes them from both tables and reports `sameDispositionsSwept` (stderr `swept <b> blobs, <t> tree nodes, <s> same dispositions`; `--dry-run` counts and deletes nothing — through 4.4 it ran the empty mark-and-sweep for real), and `doctor --size` carries `same_dispositions` with an advice line past 25 % of the table. Not a migration (no `user_version` for a data-only change; opening a database never bulk-deletes). Fixtures: every store/mutate/sync/surface/cli case that projected dispositions lost exactly its `same` rows (store 694 → 552 rows over the two tables; mutate 1235 → 894, 81 api carries reclassified `moved`/`edited_moved`); new store step kinds `gc` and `exec`; new cases `identity::edit-one-of-three-writes-one-row`, `identity::move-only-change-writes-moved-rows`, `garbage::sweep-removes-pre-14.2-same-rows`, `commit::api-edit-one-of-three-leaves-siblings-same`, `commit::api-move-only-writes-moved-rows`, `reads::sibling-updated-at-does-not-move`.

## [0.20.0] - 2026-10-13

### Minor
- History is queryable (spec/surface 4.7). A `revisions` target in OQX — one row
  per stored revision of every document of the repository, deleted documents
  included: `id`/`rev`, `path` (as of the revision), `seq`, `doc_id`, `commit`,
  `ts`, `origin`, `actor`, `reason`, `hash`, `is_current`, with `doc` reaching the
  document's current row (absent for a deleted one) and `revisions` a relation of
  every document (`from docs where revisions count { where origin == "api" } > 0`);
  `^revisions` from a row, `entries(^$it)` names five collections. `docs_read`
  takes `at: <rev>` — the document as of that revision (`raw` reconstructed,
  `path` as of the revision, `renderedHashMatch`; no `properties`, `include_ids`
  refused) — and `docs_read_at` is now its sugar with the identical result (the
  current property bag flagged `propertiesAreCurrent` is gone from it). The
  minimal tools profile reaches history through `query` and `docs_read` alone;
  `docs_history`/`docs_read_at`/`docs_diff_unified` stay as sugar.

  The unknown-names pass (§1.5) knows the kind: `revisions` is a closed row shape
  (`` `commited` is not a field of revisions (fields: id, path, rev, seq, doc_id,
  commit, ts, origin, actor, reason, hash, is_current); did you mean `commit`? ``),
  `revisions` is a relation of docs and `doc` a handle of a revision row; a write
  selector over `revisions` is refused like one over `links` (`spec/mutate` §11.8,
  `select-revisions-refused`). `@omgbase/oqx-syntax` lists the fifth root.
- `split` trims whitespace at the cut (spec/mutate 3.5, §2.5): after cutting the raw at the byte offsets, every piece but the last loses its trailing whitespace and every piece but the first its leading whitespace (the format's trim set), while the raw's own start and end stay as authored. An offset immediately before or after a space — or inside a run of whitespace, at a `\n`, or in a two-space hard break — yields the same trimmed pieces, so no piece ends in a stray space the caller cannot see with `plan { diffs }` off. Exact offsets were a trap: in an agent benchmark every split-paragraph run fought the seam. `preview.summary` and split `plan_id`s are unchanged. The `query` tool's description gains a blocks-of-a-document rung (`select type, text from blocks where path == …`) so a document's block ids, types and text are one obvious query; the other rungs' comments were tightened to keep the description under its budget.
- Teaching surfaces, second pass (spec/mutate 3.4, spec/surface 4.5), from a 78-run agent benchmark against the minimal profile that passed every task but guessed four effect shapes wrong first. The `effects` schema description now spells `at` ("right after block X" is `into: X's parent, at: { after: X }`), the per-op `expect` shapes, the `field` list per target kind and where `expect.max` lives. Four shape errors carry a literal corrected call in `data.fix`: a bare `"after"`/`"before"` anchor (the fix anchors on the block from its parent — the one shape fix that reads the store), a guard-first plural `expect` (inverted), an effect-level `expect.max` (moved beside `select`, or dropped), a block `field` of `text`/`content`/`body`/`raw` (`markdown`). The `query` ladder gains a `links` rung and a string-method rung. `plan { diffs?: boolean }` (default `false`) returns `preview.diffs` only on request; `plan_id` is unaffected, and the CLI's `--server` dry runs pass `diffs: true`. Every string-list argument (`docs`, `ids`, `roots`, `select`, `blocks`, `unset`) takes one bare string as a one-element list; a comma-joined string stays "must be an array of strings" with the comma-split call as its `fix`. Fixtures: `spec/mutate/cases/effects.json` 79 → 92 (`shape-*`), `spec/surface` `examples.json` (28 steps), `reads.json` (`arguments` 35 → 42 steps; plan previews without `diffs`), `interop.json`, `tool-descriptions.json`.
- **Unknown names** (`spec/surface` 4.5 → 4.6, §1.5; `spec/oqx` 0.22 → 0.23,
  AST.md §5b). A query that read a name no row of its kind can carry — `select
  path, target from links` (links have `dst_path`), `select type, value from
  blocks`, `where preview != ""` — used to run silently, returning absent columns
  or matching every row. Now every name a query reads is judged **statically**,
  before any row is read, against the vocabulary of the row kind it is read from:
  tier 1, an engine attribute, handle or relation; tier 2, an authored property at
  least one live object of the kind in the repository carries (a frontmatter or
  inline key on docs — `stage` on three processes is enough; an `attrs` key on
  blocks and nodes); tier 3, a name no object carries — the complaint. On `links`
  (a closed row shape) a tier-3 name is `filter_invalid` listing the fields with
  a nearest match (`` `dst_pth` is not a field of links (fields: id, path, …); did
  you mean `dst_path`? ``); on docs, blocks and nodes a read returns its rows and
  gains **`hints: [string…]`**, the last member of the `query` result, one line per
  name in first-reference order (`` `titel` is not a field of docs and no document
  in this repository carries a property by that name; did you mean `title`? ``;
  under a source handle: `` no document in this repository carries a property
  `path` (`data.path`) ``), absent when there is nothing to say; a **write
  selector** (`plan`/`apply`/`execute` with `select`) is refused through the
  runner's AST entry (`unknownNames: "refuse"`, its default; the source entry
  every read uses hints), since `where target != "x"` would select every row. The
  verdict never depends on the query's filter; a repository with no object of a
  kind skips the check for that kind. The refusal wears the admission's `select: ` prefix and `hint: "selection"`
  (`spec/mutate` §11.8, fixture `select-unknown-name-refused`). The nearest match
  is case-insensitive Damerau–Levenshtein ≤ 2 or a substring of ≥ 3 characters; one
  typo wins first, then a substring outranks a distance-2 match (`via` →
  `via_id`, not `id`), then the lowest distance; a name under three characters gets no suggestion (`x`, `in`). The vocabulary is cached per repository on its head
  commit.

  - `@omgbase/oqx` 0.23.0 (hand-bumped with its CHANGELOG, per the standalone
    convention — `none` here): the **`references(query)`** static pass — every name
    a query reads from a row, with its clause and the row chain of its scope, for
    a host to judge against its data model; new fixture kind `expect.references`
    and suite `spec/oqx/cases/references.json` (29). The `oqx` crate's twin
    follows (`none` here; hand-bumped to 0.23.0 by the Rust change).
  - `@omgbase/oqx-syntax`: `LANGUAGE_VERSION` 0.23 (no lexical change).
  - `@omgbase/core`: `oqx-js/names.ts` (the vocabulary, the kind of a scope, the
    judgement, the messages, the nearest match), `oqxRun`/`oqxRunQuery` with
    `OqxOptions.unknownNames` and `OqxResult.hints`; `query_syntax` names the
    rule; `spec-versions.ts` surface 4.6.
  - `omgbase` (CLI): `omg query` prints each hint as a dim `  hint: …` line on
    stderr after its rows (`--json` carries the member); four `spec/cli` cases.
  - `oqx` (crate) 0.23.0 (hand-bumped, `none` here): `references::references(&Query)`
    over borrowed nodes (`Reference`, `ReferenceScope`, `ReferenceStep`, `StepExpr`);
    to carry those borrows `walk::Visitor` gains the tree's lifetime — `Visitor<'a>`,
    an implementor that keeps nothing writes `impl Visitor<'_> for V` (pre-1.0 minor).
    `omgbase-surface`: `names` (the judgement, `VocabularyCache` held by the `Surface`
    and passed through `QueryOptions.vocabulary`; `QueryOptions.unknown_names`,
    `OqxResult.hints`), the selector's `select: ` refusal in `select::expand`.
  - `omgbase-surface` / `omgbase` (crates): `reference.rs` synced byte for byte;
    the Rust judgement, `hints` and the `references` twin are the Rust change
    that follows this one (the new `query-unknown.json` and `references.json`
    suites wait on it).

### Patch
- OQX 0.22 (`spec/oqx` 0.21 → 0.22): **infix regex operators**, sugar over
  `matches` at comparison precedence — `a ~ b` ≡ `a.matches(b)`, `a ~* b` ≡
  `a.matches(b, "i")`, `a !~ b` ≡ `!a.matches(b)`, `a !~* b` ≡ `!a.matches(b,
  "i")` (the PostgreSQL spellings; `uri ~ "newton"` is no longer `unexpected
  character "~"`). Same unanchored search, same regex baseline, same string forms,
  same absent rule (an absent receiver is false under `~`, hence **true** under
  `!~` — OQX's absent, not SQL's NULL); non-associative; `!`/`not` bind tighter
  (`not a ~ b` is `(!a) ~ b`). The AST keeps the operator as written (`binary.op`
  `"~"` `"~*"` `"!~"` `"!~*"`), so `print` round-trips it. New suite
  `spec/oqx/cases/regex-operators.json` (40 cases; 1350 fixtures).

  - `@omgbase/oqx` 0.22.0 and the `oqx` crate 0.22.0 are bumped by hand with
    their CHANGELOGs, per the standalone convention (`none` here so the release
    does not bump them again); `omgbase-surface` and `omgbase` move their pin to
    `oqx = "0.22.0"`.
  - `@omgbase/oqx-syntax`: `LANGUAGE_VERSION` 0.22; `OPERATORS.regex` (`!~*` `!~`
    `~*` `~`) highlighted as operators in every grammar (TextMate, Monarch,
    CodeMirror, Prism); `~` left `ILLEGAL_CHARACTERS`; assets regenerated.
  - `@omgbase/core`: the `query_syntax` reference names the infix spellings under
    `strings`; the tier-3 planner treats a regex operator as it treats a
    `matches` call (never pushed, may raise, so the pushdown declines).
  - `omgbase-surface`: `reference.rs` twin updated byte for byte; `translate.rs`
    leaves the four operators residual; `planner.rs` counts them as may-raise.
    `spec/surface/cases/examples.json` regenerated (the `query_syntax` text).

## [0.19.0] - 2026-10-13

### Minor
- `omg doctor --size` answers "what is this database made of, and what would reclaim space" (spec/cli 4.3, spec/store 14.1 §7 "Size"): bytes and rows per table through SQLite's `dbstat` virtual table (indexes counted toward their table, FTS5 shadow tables folded into theirs), grouped into `content` / `history` / `search` / `sync` with each category's three biggest tables, the file's bytes, WAL, pages and free pages (`reclaimable = freelist_count × page_size`), and deterministic advice (a `VACUUM` past 1 MiB and 10 % free pages; `history` past 50 %; embeddings past 25 %; else `nothing to reclaim`). `--json` is the store's `sizeReport` / `size_report` verbatim; a SQLite build without `dbstat` reports row counts only and says so. `omg gc --vacuum` runs `VACUUM` after the sweep under gc's flag (`--dry-run --vacuum` measures); the result gains `vacuum: { reclaimable, applied }`. Library: `@omgbase/core` exports `sizeReport`, `vacuum`, `reclaimableBytes`, `humanBytes`, `formatShare`, `TABLE_CATEGORY`; `omgbase-store` gains `Store::size_report`, `Store::vacuum`, `Store::reclaimable_bytes` and the `size` module. Fixtures `admin.json` 60 → 68 and the `doctor`/`gc` help cards; the byte counts are recorded by shape in both harnesses.
- Teaching surfaces (spec/mutate 3.3, spec/surface 4.4, spec/cli 4.3). The catalog's words are the interface, so three channels now teach it. (1) The `plan`, `apply` and `execute` ladders are rewritten in the 3.2 sugar — bare document paths as targets, `$new.0` bare, `-> ` leaders with template literals instead of `{ oqx }` — and every rung is still executed by the `examples.json` suite (the 4.3 digests of the unchanged rungs are pinned; `plan` fits in 900 characters). (2) The plan is the explanation: `preview.summary` is one deterministic line per resolved effect in words — `insert 2 blocks at the end of section "Risks" in /x.md`, `set frontmatter.verified = false in /substances/salt.md`, `create /lab/march.md (1 block)`, `move /a.md → /b.md (retarget 2 links in 1 document)`, `check task b_9 in /x.md`, … — specified as a wording table (§11.9), outside the digest, byte-identical across engines; the Receipt of `apply`, `execute` and every sugar tool carries the same `summary`, and the CLI prints the lines under `ok committed` (every sugar verb and the four document verbs). (3) The server teaches at the moment of failure: error `data` gains `fix`, a literal corrected call (canonical JSON) built from the request, never a rule — `conflicting_effects` (the effects minus the earlier one, or the selector narrowed to one hit), `ambiguous_target` (the first identity in the slot and the selector narrowed), `selection_too_large` and a missing `expect.max` on one-shot `apply` (the same request with the exact count), a refused selector source (spliced over the span), a `-> ` in a non-expression slot (the member spelled literally), `stale_plan` and `plan_mismatch` (re-pin the revision, or `apply` over the same effects/selector), `target_missing { symbol }` (the `create` moved first, the symbol renamed), `block_not_container` on `blocks_append` (the `blocks_insert { to, at: { after } }` call), `parent_missing`/`ambiguous_heading` on `docs_append` (the `blocks_append { id }` call with the candidate). Fixtures gain `summary` on every committing step and `fix` on the error steps that have one; both engines byte-identical, interop 118/118 across the four pairings.

## [0.18.0] - 2026-10-13

### Minor
- Effect template sugar (spec/mutate 3.2 §11.8 "Sugar"). In every slot that admits an expression (`markdown`, `to`, `path`, `separator`, `at.before|after`, `value`, top-level `create.frontmatter` values, a target's `id`/`path`, and whole targets), a JSON string beginning exactly `-> ` (dash, greater-than, space) is an OQX expression — the rest of the string — desugared to `{ oqx }` before compilation, so `"into": "-> project"` and `"markdown": "-> `- [${title}](${path})`"` read the hit's row with OQX 0.21 template literals as the string-building form. A string not beginning `-> ` is literal, always: no escaping, no `${` scanning; `-> "-> x"` spells a literal that begins with the leader. A leader whose expression is a bare string literal or an interpolation-free template folds to the plain literal before planning, so `-> "x"` and `"x"` share a `plan_id` (pinned). Bare targets: a document path, a `b_`/`d_`/`n_` id or `$new.n` stands for the target object (`"/x.md"` → `{ kind: "document", path }`); a `#` locator is `filter_invalid` with a `fix` naming `blocks_resolve`/`query`. Without a selector, an expression slot evaluates in its own target's row scope (one synthetic `from <root> where id == …` query per target; a `create`, an expression target or a `$new.n` target without `select` is refused with a hint), and the Plan and the intent record gain `templates` — the effects as written — only when a slot was an expression, so no existing plan digest moves (`planner_v` stays p3). A leader in a slot that takes no expression (`expect`, `field`, `op`, `heading_id`, `split.at`) and an unparsable expression (offset shifted past the leader) are `filter_invalid { hint: "selection" }`. Sixteen `sugar-*` cases in `spec/mutate/cases/effects.json` (63 → 79), both engines.
- Minimal MCP tools profile (spec/surface 4.3, spec/cli 4.2). `omg mcp --tools <full|minimal>` (or the `mcp.tools` setting; a bad flag value is a usage error, a bad setting value is warned and `full` served) chooses which tools the server LISTS and ACCEPTS: `minimal` is ten tools — `docs_read`, `docs_tree`, `query_syntax`, `query`, `blocks_resolve`, `apply`, `plan`, `execute`, `changes_since`, `version` — and calling an unlisted one is the JSON-RPC error `-32602 unknown tool <name>`; semantics, schemas and fixtures are the profile-independent full catalog, filtered in registration order (`spec/surface/cases/profiles.json` pins both lists). `version` gains a last `profile` key (`"full"`/`"minimal"`; the CLI prints a `profile` line). The ten descriptions are rewritten as example ladders — a one-line summary, literal JSON rungs with a trailing comment, a last line naming `query_syntax` — and every rung is executed against the alchemy corpus by the new `spec/surface/cases/examples.json` suite, which a bytewise drift gate regenerates from the description text (`SURFACE_SPEC_UPDATE=1`), so a description cannot drift from what the engine does; `query`'s long-form prose moved into the `query_syntax` reference. Interop cases may carry `server_args` (reader only) and `{ method: "tools/list" }` steps, and record JSON-RPC errors as `{ rpc_error: { code, message } }` (`profile-minimal` is the 29th case, green in all four pairings). `omg --server` sugar verbs fall back to `apply { effects }` when the remote server does not list the sugar tool (a `#` locator among the refs is a usage error there, since resolution needs `blocks_resolve`); `@omgbase/sync`'s MCP engine client lists tools once per connection (`hasTool`).

### Patch
- OQX 0.21: template literals. A backtick string with `${expr}` interpolations — `` `${title} (${era})` `` — is a primary expression whose value is the concatenation of its text and each interpolation's string form (the `+` rule): an absent interpolation makes the whole literal absent, a list, record or range is an evaluation error (`cannot interpolate …`), every interpolation is evaluated before the result is decided. Text decodes with the same escapes as a string literal (`` \` `` a backtick, `\$` a dollar that does not open an interpolation, `\\` a backslash), newlines are kept verbatim, an interpolation holds one full expression including nested literals and `{ … }` blocks. The canonical printer round-trips the form. Fifty fixtures in `spec/oqx/cases/template-literals.json`; the syntax package highlights the new token in every target grammar. Templates are never pushed down to SQL. Groundwork for the `-> expr` sugar in effect templates, where a string such as `-> `## ${title}`` reads the hit's row. (`@omgbase/oqx` and the `oqx` crate are bumped to 0.21.0 by hand with their own CHANGELOG entries, per the standalone-package convention, so this note records them as `none`.)

## [0.17.0] - 2026-10-12

### Minor
- `query` gains `bare: true` (`spec/surface` 4.2, `spec/cli` 4.1): each hit is returned as its projection only, without the automatic `id`/`path` envelope members, for display and export where identity is noise. It needs a `select` (a hit without a projection is only its envelope) and is refused with `values` (already the bare-values form); `select id`/`path` under `bare` still projects the row's intrinsics; paging, `truncated` and `cursor` are unchanged because identity is kept internally. `omg query --bare` passes it through and prints the projection table without the id/path columns. The default envelope is unchanged: it is what makes a hit a follow-up handle and a selector's write target.

## [0.16.0] - 2026-10-12

### Minor
- Query-directed planning (`spec/mutate` 3.1 §11.8 "Selectors", `spec/surface` 4.1): `plan`, `execute` and `apply` accept a `select` — an OQX query over `docs`, `blocks` or `nodes` — together with effect templates; the planner derives one concrete effect per hit per template and freezes the result as an ordinary plan. A template without a target writes to the hit; a target or value may be `{ "oqx": "<expr>" }`, evaluated in the hit's row scope, so a row can direct an effect at another document (a completed workstream appending a line to its project hub via `path: { oqx: "project" }`). The plan gains a digested `selection { query, expect, templates, cardinality, identities }` recorded as given, so `execute` never re-runs the query and a hit that appears or vanishes between plan and execute is a `plan_mismatch`; `planner_v` is `p3` (every plan digest changes). Cross-hit collisions follow the existing rules: inserts into one shared target sequence in hit order, two different values for one scalar are `conflicting_effects`. `expect.max` bounds the selection and is required on a one-shot `apply`; a selection over the bound or the 1000-row ceiling is `selection_too_large` and nothing is planned; zero hits is an empty plan and no commit. A target expression that resolves to nothing is `target_missing`, to several `ambiguous_target`. Selectors may use `limit` and `order by`; `offset`, `distinct`, `values`, `links`, `follow`, nested `from` and the counting consumers are refused up front. Compiled in omgbase by rewriting the query's AST; the OQX language is unchanged.

## [0.15.0] - 2026-10-12

### Minor
- Retirement release, part B (ADR-021; `spec/surface` 4.0, `spec/cli` 4.0, `spec/mutate` 3.0). Removed from the surface: raw `ops` on `apply` (it takes `effects`; the six kernel ops remain the library and fixture contract), `dry_run` on `apply` and every sugar tool (preview with `plan { effects }` — a plan writes nothing and burns no ids, so the "dry runs consume ids" oddity is closed), `blocks_update`'s `attrs` bag (`checked`), and `links_retarget`/`links_repair`'s dry-run-by-default and `applied` key (they commit like every other tool and return the receipt with `hits` and `pairs`). Each retired argument fails `filter_invalid` with a message naming its replacement, and unknown arguments are no longer silently dropped. Every sugar tool returns the receipt. The document operations and the sugar tools are built from one set of shared effect builders used by the MCP server, both CLIs and the fixture runners, so the library's own `docsCreate`/`docsMove`/`docsDelete`/`docsSetMeta` paths are gone and their commits carry the intent record; the kernel `Request` loses the `set_frontmatter` side channel (a plan's frontmatter is a file head). CLI: `omg apply -f` takes effects only; every verb's `--dry-run` prints the plan with `$new.n` ids; `omg edit` writes through effects with the pre-read hash as its guard.
- Retirement release, part A (ADR-021; `spec/mutate` 3.0, `spec/surface` 4.0, `spec/cli` 4.0). Effects on a just-created document: a `create` is now a parsed tree the plan can address, so `insert into { kind: "document", id: "$new.0" }`, a section of it, `set markdown` / `remove` / `move` on its blocks and cross-document moves into it all work in the same plan; the plan's `opset.creates[]` records `{ symbol, path, source, before_op }`, a created document's blocks are `$new.k` symbols (zipped per kind at execute), its ingest commits under an absent-path guard with the api rule's dispositions, and the kernel `move` op gains a `doc` for a cross-document destination; `planner_v` is `p2` (every plan digest changes). `plan`'s `preview` gains `identity` (the whole-document planner's per-op dispositions, summary and diagnostics for a `set content`) and `retarget` (hits and pairs for a `retarget`). `docs_update` is now sugar for `set { document, field: "content" }` and returns the receipt — the `{ opset, plan, result }` shape is gone (preview it with `plan`), a no-change content is zero effects and no commit. `omg update` loses `--plan` (the global `--dry-run` prints the identity plan) and prints the receipt confirmation on commit. The kernel `Request` of `spec/mutate` §4 remains the library/fixture contract. Part B retires `ops` and `dry_run` on the surface; until it lands a `docs_update { dry_run }` is accepted and commits.

## [0.14.0] - 2026-10-12

### Minor
- Migration batch 2 (ADR-021; `spec/surface` 3.3, `spec/cli` 3.2): `docs_create`, `docs_delete`, `docs_move` and `docs_set_meta` are sugar over the Effect layer — same results, same errors, same `reason`, same consumed ids (a `docs_move` dry run still consumes the ids its retarget re-parse minted), with their commits carrying the intent record. One pinned identity change: `docs_set_meta` now writes through the known-id path, so its revision records every block as `edited`/`api` instead of the reconciling matcher's `same`/`exact_hash` — bytes, rows, revision and mint sequence are unchanged, and N sequential frontmatter patches compose to the same YAML as one merged patch. An empty `docs_set_meta` (no `set`, no `unset`) is now an argument error. CLI: `omg apply -f` accepts a changeset with `effects` (exclusive with `ops`; `--dry-run --json` prints the frozen plan, `--json` the receipt) and the new `omg execute (-f plan.json | -)` commits a frozen plan (`stale_plan` / `plan_mismatch` / `unsupported_plan_version` rendered as `error[<code>]`); both work over `--server`. `@omgbase/core` exports the plan module (`planEffects`, `executePlan`, `applyEffects`, `applyEffectsDetailed`, `canonicalJson`, `planDigest`, …). `docs_update` stays on its whole-document planner until mutate 3.0. Rust fix found by the equivalence sweep: an `unset` of a middle frontmatter key reordered the remaining keys (`Map::remove` swap-removes); it now preserves order like the reference.

## [0.13.0] - 2026-10-12

### Minor
- Migration batch 1 (ADR-021; `spec/surface` 3.2 "Sugar over effects"): `blocks_insert`, `blocks_update`, `blocks_move`, `blocks_remove`, `blocks_split`, `blocks_merge`, `blocks_check`, `nodes_set`, `blocks_append`, `docs_append`, `links_retarget` and `links_repair` are now sugar over the Effect layer — each handler builds the equivalent effects and runs plan + execute in one transaction, with an adapter that returns exactly today's result shapes, the same error data, the same `reason`, and (on a dry run) the same consumed ids, so no existing fixture moved (proven by a legacy-versus-new equivalence sweep over the alchemy corpus in both engines). Their commits now carry ADR-003's intent record in `commits.ops`. Two behaviour fixes, pinned: `blocks_update` with an empty `expect` succeeds with a planner-pinned CAS instead of failing "expect.content_hash required", and `blocks_check` with a repeated id dedupes instead of failing the second op. Empty `blocks`/`ids` lists are an argument error (`filter_invalid`) rather than a malformed kernel op. `blocks_update` keeps the legacy kernel path when `attrs` carries keys other than `checked` (until 4.0). `docs_create`/`docs_delete`/`docs_move`/`docs_set_meta` follow in the next batch; `docs_update` stays on its planner until 3.0.

## [0.12.0] - 2026-10-12

### Minor
- The Effect layer (ADR-021; `spec/mutate` 2.3 §11 "Effects and plans", `spec/surface` 3.1): nine public effects — `create`, `insert`, `set`, `unset`, `move`, `remove`, `split`, `merge`, `retarget` — over typed targets (`document`, `block`, `node`, derived `section {heading_id}`) with `field` spellings (`frontmatter.<key>`, `content`, `markdown`, `attrs.checked`, node `value`) and `expect` guards, lowered deterministically by a planner tier to the six kernel ops, `set_frontmatter` and the document operations (nothing added to the kernel). Three new verbs: `plan { effects }` returns a frozen, serializable plan (`version`, `planner_v`, resolved effects, lowered opset incl. creates/moves/tombstones, preconditions, symbolic `$new.n` identities, `plan_id` = sha256 of canonical JSON over the executable core, `preview` excluded) and writes nothing — a dry run no longer burns block ids; `execute { plan }` commits exactly that plan with its preconditions re-validated inside the transaction (`stale_plan`, `unsupported_plan_version`, `plan_mismatch` if the plan was edited) or `execute { plan_id, effects }` re-plans and commits only on digest equality; `apply` gains `effects` (exclusive with the legacy `ops`) = plan + execute in one lock scope and transaction, `dry_run` returning the plan. The planner rejects contradictory effects by focus kind — scalar (one write per plan; identical values dedupe), positional (ordered), identity (nothing after a `remove`, or on a descendant of a re-parsed block) — as `conflicting_effects { effects: [i, j], focus }` before anything is touched; `execute` does no analysis. The receipt maps `$new.n` to the minted ids. Effect-driven commits record ADR-003's intent in `commits.ops` (`{ v, plan_id, effects }`); legacy writes keep `ops` NULL. New fixture suite `spec/mutate/cases/effects.json` (33 cases incl. digest vectors) and three interop cases pin both engines to the same bytes and the same `plan_id`. The 21 existing tools are unchanged in this release; they become `apply` sugar in the migration that follows. Parity note: `omgbase-mutate` enables `serde_json`'s `float_roundtrip` feature so an over-u64 integer literal in an effect parses exactly as V8 does — without it the two engines would digest the same plan differently.

## [0.11.4] - 2026-10-12

### Patch
- CAS inside the transaction (`spec/mutate` 2.2 §4 step 5 (c)): the commit transaction opens `BEGIN IMMEDIATE` and, before minting anything, re-reads every loaded document's `(path, current_rev, file_hash)` through the transaction and compares it with what the plan loaded — a document that moved on fails `stale_plan` with current truth, a file that changed since the file-CAS fails `sync_conflict`, and the document operations re-check `path_taken`/`doc_missing` the same way; a conflict rolls back before any id is minted. `docs_set_meta` is now under the same CAS (it checked nothing before). Until now every precondition ran on the plan-time snapshot outside the transaction, protected only by the writer lock. No fixture movement.
- DB-first materialization with recorded intent (`spec/store` 14.0 §5.4 "The api path", new §5.7; `spec/mutate` 2.2 §4 step 5; `spec/sync` 2.2 §4.1/§4.3). Schema 14 adds `pending_materializations` (one row per path: write / rename / remove, the revision, the hash the file must have, the commit) with migration 13 → 14; an older engine refuses a 14 database as before. The write order becomes read → one IMMEDIATE transaction (validate, commit, insert the pending rows) → materialize (write / rename / remove each file, fsync before rename, delete its row), so a conflict found inside the transaction never touches a file, and a crash between the commit and the file write is replayed — by the next write, the freshness sweep's step 0 or `recoverRepo` — with the api intent, commit and change-feed digest intact, instead of being healed as an observed commit that lost them. An observation of a pending path treats bytes hashing to the recorded hash as an echo, a missing file as not-yet-written (no tombstone), and anything else as a human edit that wins (ADR-004). `docs_delete` unlinks only a file whose bytes still match; `docs_move` falls back to writing the destination when the rename cannot happen. The guarantee the specs now state: all-or-nothing in the database, files eventually consistent through recorded intent, no cross-resource atomicity claimed. Fixture projections gain a `pending_materializations` key; new `crash_after_commit` and `materialize` observation steps. `omg sync` / `omgbase sync` JSON gains `materialized: [path…]` (the files the sweep's step 0 wrote; `spec/cli` 3.1, an additive key).

## [0.11.3] - 2026-10-12

### Patch
- One transaction per request (`spec/mutate` 2.1 §4 step 5, `spec/store` 13.7 §5.4 "The api path"): a changeset over N documents, a `docs_move` with its inbound-link retarget, `links_repair`/`links_retarget` and the document operations now commit in ONE SQLite transaction with ONE `commits` row and N `revisions`, all-or-nothing — through 2.0 the commit phase ran per document, so a `sync_conflict` on the n-th document left the earlier ones committed (`commit::conflict-on-third-doc-keeps-first-two`, now `…-commits-nothing`). The commit phase is file-CAS every touched document first (a mismatch writes nothing and raises `sync_conflict`), then write every file, then the single transaction; a failure inside it rolls every document back and leaves the written files ahead of the database until the next observation heals them (pinned; DB-first materialization is the following step). `docs_move` is one commit under `move <from> -> <to>` carrying the rewritten sources' revisions (the separate `retarget inbound links …` changeset is gone), and `changes_since` renders `moved a → b; <paths> — …` for it. A request that touches no document records no commit row. `changes_since` reports a multi-document request as one digest with every revision (`write-cross-doc-move`, `write-docs-create-move`, `write-links-retarget-repair` interop cases). Request/response shapes are unchanged; the six block ops and `b_` minting at parse time are untouched.

## [0.11.2] - 2026-10-12

### Patch
- Transaction hygiene on the observe path (`spec/store` 13.6, `spec/sync` 2.1 §4.1): the `conflicted` flag is written inside the member's ingest transaction with the pointers update instead of as a separate autocommit afterwards; the observed tombstone (`spec/store` §5.6) is one transaction in the TypeScript engine too (it ran bare autocommit statements); a checkpoint's `checkpoints` row and the resurrection-pool sweep are one transaction in both engines. No projection or fixture changes — a crash between any of these statements can no longer leave a committed revision with a stale flag, a pooled-but-live doc, or a swept pool without its checkpoint row.
- Writer-lock discipline (`spec/sync` 2.1 §7): every host takes `writer.lock` once, at its outermost write boundary, for the write's whole duration. `omg mcp` now takes it around every write tool call (dry runs included) — before, the TypeScript server took none and relied on in-process serialization, which a concurrent one-shot CLI writer or a Rust `omgbase mcp` on the same workspace defeats — and `docs_move` holds one lock across the rename and the inbound-link retarget instead of two with a gap. The TypeScript watcher's priming sweep and checkpoint ingests are under the lock as in Rust, and in both engines a one-shot command's pre-verb freshness sweep and a one-shot `sync` now take it too (they ingest observed checkpoints and ran unlocked). The Rust binary gains a test seam, `OMGBASE_WRITER_LOCK_TIMEOUT_MS`, honoured by the CLI and `omgbase mcp`. `withWriterLock` is re-entrant within a process (a nested acquisition is a no-op; the outermost holder releases), so library callers that pass `omgbaseDir` keep working under a boundary lock. The Rust CLI's local write verbs now take the lock as the TypeScript CLI always did (`--server` leaves locking to the remote server). The spec's §9 pins the scope and records the fixed divergences.

## [0.11.1] - 2026-10-12

### Patch
- **`query_syntax` examples parse again, and the clause order leads.** The `query_syntax` reference text says in capitals that OQX clause order is fixed with `select` first — and six of its own examples were pre-0.11 `from … where … select …` relics that the parser rejects (`select layer, tags from docs where "pricing" in list(tags)`, `select distinct type values from docs`, `select doc_id, dst_path from links where predicate == "depends_on"`, `select uri from links where dst_kind == "external"`, the `entries(data)` and `^nodes single { … }` lookups). All six now lead with `select`; the order sentence and both grammar lines name `frontier` (oqx 0.20). A test on each side (`packages/core/src/mcp/reference.test.ts`, the Rust twin's `reference.rs` tests) extracts every example line mechanically — every line of `## Examples` and every indented code line that begins `select`/`from`/a root target + consumer, placeholders, ellipses, wrapped commentary and `select`-only fragments skipped, error examples living in prose by convention — and parses it with `@omgbase/oqx` / the `oqx` crate; the Rust test also pins the twin byte for byte to the reference and the order sentence to the parser's own error. The `query` tool description opens with the fixed clause order (`select, from, where, frontier, follow, order by, limit, offset` — `select` first, keyword optional only there) and introduces the clauses in writing order; both CLI `query --help` summaries read `[select …] from <docs|blocks|nodes|links> [where …] [follow …] [order by …] [limit N]`; `docs/mcp-api.md`'s T4 recipe is respelled. The engine error for a non-row hit now reads `a hit must be a document, block, node or link row` (the kind was renamed `links` in 3.0) in both engines, with every pin (surface `query-errors`, docs, the tutorial transcript) updated.

## [0.11.0] - 2026-10-11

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

### Patch
- OQX 0.20 (`spec/oqx` 0.19 → 0.20; 1188 → 1258 fixtures, three new suites `tuples`, `identity`, `cardinality`):

  - **`follow` loses its options block.** A brace after *any* destination opens that destination's block (`follow children { depth 2 }`, `follow a, children { id != "root" }`, `follow entries(kids) { where … }`), with the 0.17 body rules. Two clauses belong to a destination block alone, after `where` in the fixed order: `depth <1..8>` (this destination expands a frontier row only while its `$depth < n`) and `frontier <expr>` (an occurrence reached through this destination for which it holds is a frontier; read with `^` the walk's enclosing scope; seeds are never frontiers). The former `where` option is the block's `where`; `by` is gone. When several destinations reach a row in one step the first governs the occurrence. **The body that carries the `follow` may carry `frontier <expr>` too** (Brendan, 2026-10-11): it applies to the SEEDS — a seed for which it holds (read in the seed's own scope, `^` the enclosing scope, like `where`) is `$stop == "frontier"` and is not expanded, while it stays in the result — so every block that feeds rows into the walk says which of its rows are frontiers, and the frontier relevant to the current `$it` is defined separately from each destination's. The clause order of every body is `select from where frontier follow order by limit offset` (a destination block's adds `depth` after `frontier`); a body-level `frontier` without a `follow` is the parse error `` `frontier` needs a `follow` ``, a body-level `depth` an error naming the destination block; inside a destination block `frontier` is always the destination's. AST: `follow` keeps only `destinations`/`distinct`; `subquery` gains `frontier`/`depth`, `query` gains `frontier`; `print` writes `follow x collect { where … depth 2 }` and a body's `frontier` between `where` and `follow`.
  - **Tuples.** `(e1, e2, …)` with two or more elements is a value and a receiver: the elements concatenated with one level of flattening (a collection contributes its items, a row itself; an absent element nothing, a `null` is kept; duplicates kept). `size((a, b))`, `"x" in (tags, aliases)`, `(mom, dad, siblings) { name values }`, `follow (before, after) { depth 2 }` (one destination over the union). New AST node `tuple { items }`.
  - **Identity is `$key`.** One meaning — the key a row is known by — for `follow` cycle detection, the per-step union, `follow distinct`, `distinct` over unprojected rows, `is`, and reading `$key` on any row. The default is the host's identity through a new `DataContext` seam (TS: optional `identityOf(row)`, replacing the required `identity`, which stays as a deprecated alias for one minor; Rust: `identity` now has a structural default), else the row's structural value; an entry's identity is its key. The language never names an `id` property: the "`id` if present" rule is removed, and the in-memory `DefaultContext` names no identity. A block may project `$key: <expr>` to give the rows it yields that identity (`select name, $key: email from people follow next { $key: email }`); in a destination block `$key:` is not a column. Caveat: identities compare as values across the whole walk, so destinations that can reach the same rows should project the same `$key`.
  - **Result shape by receiver cardinality.** In row position an array is a collection and a non-array object is one row: a `collect` over it — `doc { title }`, `title from doc`, a nested `d: dst { title }` — yields the one record (or absent when filtered out; `doc { status == "active" }` is a conditional reach-through), not a one-element list; `values` the one value; `first`/`single` that object. A scalar in row position is an eval error (`` `s` is a string ("abc"), not a collection or an object ``) instead of a one-row collection — `list(s)` says it explicitly. A `from` re-projection or a `follow` makes the result plural. Hosts say which of their objects are collections through the new optional `DataContext.isSingle` (TS; default: a non-iterable object is one row) / `is_single` (Rust; default `true`). TS `OqxResult` for `collect` gains `single: boolean` (`unwrap` yields the record or `null`); Rust gains `OqxResult::Record(Option<Value>)`.
  - **Sugar closures.** `x { … }` ≡ `x collect { … }` wherever a value is accepted, function arguments included (`size(children { is checked })`); `x distinct { … }` ≡ `x collect distinct { … }`.

  omgbase binding (surface stays 3.0; the dialect follows the language):

  - `DataContext.identityOf` (TS) / `identity` (Rust) answers a store row's id for every kind (`doc_id`, `block_id`, `node_id`, `edge_id`), so `$key` on any hit is its id and walks dedup by it as before; the binding no longer relies on the removed `id`-property rule.
  - The statically single relations `doc`, `block` and `dst` hand out an absent-single marker when they have no row, so `dst { title }` on a link row is one record and, on an external or dangling link, absent — not `[]`; as a value the marker is absent (`dst == null`, `has(dst)`, `dst.title` unchanged). The Rust context's `is_single` marks the lazy root scans as collections.
  - The `graph` tool compiles to `follow distinct <dir>_links collect { from <dst|doc> depth <n> }`; `query_syntax`, the `query` tool description, both help cards, `docs/query-language.md`, `docs/graph-and-query.md`, `docs/mcp-api.md` and the OQX tutorial describe the 0.20 forms (body-level `frontier` included); the planners treat a destination block's `frontier`/`depth` as its own, never push a tuple down, and a body with `frontier` plans like one with a `follow` — in memory (pinned on both sides). `spec/surface` `query-follow::body-frontier-keeps-seeds-unexpanded` walks the processes with the unverified one kept but not expanded.
  - `spec/surface` fixtures using the old options block are rewritten to the destination-block forms (`… collect { from dst depth 2 }`; `by type` → `{ $key: type from dst }`) and regenerated; `spec/cli` and `interop.json` regenerated with them.
  - `@omgbase/oqx-syntax`: `LANGUAGE_VERSION` 0.20; `FOLLOW_OPTIONS` → `DESTINATION_CLAUSES` (`frontier`, `depth`; `by` is no longer a word of the language), assets regenerated.

## [0.10.2] - 2026-10-10

### Patch
- OQX language 0.19 — outer-reference `follow` destinations take the implicit `collect`. A `follow` destination whose receiver is headed by an outer reference (`^docs`, `^^root.rel`, `0^docs`, `^$it.docs`, with any member chain) can never be a plain destination (plain destinations are relations of the current row), so a `{` right after it now opens a **destination block** with the implicit `collect`: `follow refs(before), ^docs { where ^$path in list(after) }` walks `before` references forward and, backward, every document whose `after` names the frontier row — exactly `^docs collect { … }` with the 0.17 body rules (where-first, projections). Until 0.18 that query failed with the outer-reference error, because the 0.17 carve-out reserved a brace after the last destination for the options block. Any other receiver (a bare relation, a call like `refs(before)` or `entries(kids)`, a binding) keeps that reading: a brace after it is the options block when it is the last destination (`follow children { depth 2 }`, `follow a, children { depth 2 }`) and the "a destination block needs its consumer" error when the brace holds a predicate. An options block may still follow a trailing destination block (`follow ^docs { where … } { depth 2 }`). A plain `follow ^children` (no brace, no consumer) is still an error; its message now names both block spellings: `` `follow` takes a relation of the current row (`follow <relation>`); an outer reference walks a root collection only as a destination block — `follow ^docs { where … }` or `follow ^docs collect { … }` ``. Fixtures: 25 new cases across `follow`, `sugar`, `errors-parse` and `ast` (1188 total); the 0.17 sugar case "an outer-reference destination with a brace is the outer-reference error" is replaced by its positive form. `LANGUAGE_VERSION` is 0.19 in both engines and in `@omgbase/oqx-syntax`; the `query_syntax` reference (`@omgbase/core`, `omgbase-surface`) describes the new rule.

## [0.10.1] - 2026-10-10

### Patch
- Documentation sweep for the OQX 0.17/0.18 and surface 2.0 conventions — every human-facing description of OQX now teaches the canonical forms: `and` / `or` / `not` as the connectives (`&&` / `||` / `!` stay accepted synonyms, said once per text), prefix `is x` / `not x`, infix `is` / `is not` (`x is null` for absence), the sugar (a receiver block without a consumer is `collect`, where-first bodies with bare names still projecting, brackets `x[p]` / `x[p]!` / `x[n]`, postfix `!` = required, select-alias reuse, the `follow { … }` options carve-out), `$it` as the current item, the repository as the root row (`^docs` / `0^docs` / `^$id`; a bare target inside a block is an error), `refs(field)` for document references held in properties, and `/`-rooted paths. The `query` and `query_syntax` tool descriptions are respelled in both engines (the Rust catalog now carries the same `query`, `graph` and `query_syntax` wording as the reference; the stale "CEL filter subset" line is gone; the top-level rule reads "a top-level predicate needs `where` because `where` follows `from`"), the `query_syntax` text fixes its `select n: ^docs count { }` example (count is a where-position test — `size(^docs)`) and the two engines' texts are word-for-word identical through the Paths section. The `omg query --help` card gains a sugar block, `refs()`, `^$id` and rooted-path lines in both binaries (`spec/cli` help-card fixture regenerated). The OQX tutorial gains `examples/oqx-tutorial/sugar.md` (runnable over the alchemy timeline milestones), a root-row section and the rooted-path convention; the corpus README and `alchemy.test.ts` gain four sugar / `refs()` / root-row tests; `docs/cli.md`, `docs/mcp-api.md`, `docs/graph-and-query.md`, `docs/object-model.md`, `docs/README.md` and the two `oqx` READMEs are brought to the same conventions.

## [0.10.0] - 2026-10-10

### Minor
- **The repository is the root row; `$repo` is removed** (`spec/surface` 2.0 §1.1, `spec/cli` 2.0; Brendan's decision of 2026-10-09/10, building on OQX 0.18's root object). From a top-level row `^docs` / `^blocks` / `^nodes` / `^edges` reach the repository's collections — one caret per enclosing block (`^^docs` from depth two), or the absolute `0^docs` from any depth — and `^$id` / `0^$id` is the repository id (the root scope's `$id`). `^$it` is the root object: `^$it.docs` is the same lazy scan handle as `^docs` (a receiver, a value, an indexed probe), `entries(^$it)` yields exactly `docs`, `blocks`, `nodes`, `edges` (`$id` is an intrinsic of it, not an entry). At the root scope a bare target stays the scan: a top-level consumer is `docs count { … }`, `from docs`, `entries(docs)`.

  Three spellings are now `filter_invalid`, in both engines, with one message each:

  - **`$repo`** anywhere — bare, `$repo.docs`, `$repo.$id`, `^$repo`, `0^$repo` — `` `$repo` was removed in surface 2.0 — reach the repository's collections through the root row: `^docs` from a top-level row (one caret per enclosing block, or the absolute `0^docs`), and the repository id as `^$id` / `0^$id` ``. Detected statically over the parsed tree (one `visit`, before evaluation and before the planner), so the error does not depend on which rows the data holds.
  - **A bare target name inside a block** (scope depth ≥ 1: a row's clauses, a block body, a `from E` re-projection, a `follow` destination), until now a silent empty property read — `` `docs` inside a block reads a property of the current row, which has none — did you mean `^docs` (the repository's documents)? `` (the carets count the depth). `docs` and `edges` are refused statically; `blocks` and `nodes` are relations of some rows (`docs.blocks`, `docs.nodes`, `blocks.nodes`, `section.blocks`) and stay those — on a row that lacks the relation (`blocks` on a block or edge row, `nodes` on a node or edge row, `block.blocks`) the context raises the same error at read time, its hint spelling the rule. A frontmatter key named after a target is reachable only as `frontmatter.<k>`. The SQL translator declines a bare target name as a property read and the residual walk treats one that could raise as a residual that may raise, so a pushed conjunct cannot hide the error.
  - **A `^<target>` with more carets than enclosing scopes** (`^docs count { }` at the top level — the natural misspelling after this migration — or `^^edges` from a top-level row), which OQX reads as absent and would count a silent 0 — `` `^docs` reaches past the root — there is no enclosing row at this depth; at the top level the repository's documents are the bare `docs` (`docs count { … }`, `from docs`, `entries(docs)`) ``. Statically, target names only.

  **Migration** (every `$repo` in the fixtures, the tutorial, the corpus tests, the `query_syntax` text, the `query` tool description and the CLI help was rewritten this way):

  | Before | After |
  | --- | --- |
  | `select …, x: $repo.docs collect { … } from docs` (inside a row, depth 1) | `^docs collect { … }` |
  | `$repo.docs` two scopes down (a block's body) | `^^docs`, or `0^docs` from any depth |
  | `follow $repo.docs collect { where … == ^$path }` | `follow ^docs collect { … }` (the destination is read in the frontier row's scope) |
  | `$repo.docs count { … }` / `exists` / `none` / `first` / `single` at the top level | `docs count { … }` (a bare target at the root scope) |
  | `$repo.$id` | `^$id` (depth 1) / `0^$id` (anywhere) |
  | a bare `docs` inside a block (was an empty read) | `^docs` |
  | a frontmatter key named `docs` / `blocks` / `nodes` / `edges` | `frontmatter.<k>` |

  Fixtures: `spec/surface/cases/query-root.json` (31 cases: `^docs` at depth 1, `^^docs` and `0^docs` at depth 2, `^$id` / `0^$id` = `rp_0`, `entries(^$it)`, `^$it.docs` ≡ `^docs` as a value and as a correlated receiver, destination blocks over `^docs` / `0^docs` with the live rooted `^$path in list(after)` join, six `$repo` spellings, eleven bare-target shapes); every other suite's `$repo` query respelled with its expectation unchanged, except `query-edges::no-relations` and `query-nodes::no-relations-beyond-section`, which pinned the silent read and are re-queried with a non-target name; `interop.json` gained a `^docs` / `^$id` / `entries(^$it)` read and a `0^docs` read; `spec/cli` gained `query::root-caret`, `repo-removed`, `repo-removed-json`, `bare-target-in-block`, and the `query` help card is respelled. Builds on [the rooted-paths note](./surface-2.0-rooted-paths.md) (the same 2.0 major): `where ^$path in list(after)` inside `follow ^docs collect { … }` is live because both halves are the reference form.
- **Paths on the surface are `/`-rooted** (`spec/surface` 2.0, `spec/cli` 2.0; Brendan's decision of 2026-10-10). omgbase has two path forms — storage (`docs.path`, the adapters, every store/sync spec) uses git's repo-relative form (`projects/oqx.md`), while every reference an author writes is root-absolute (`/projects/oqx.md`). The surface now speaks the reference form: every path a query, an MCP tool or an `omg` verb **returns** is rooted — `$path`/`$dst_path`, every hit's `path`, rows rendered as `{ id, path }`, `docs_list`/`docs_tree` (the tree's `prefix` is `/` for the root), `docs_read`/`docs_read_at`/`docs_get_many`/`read_ref`, `docs_history`, `diff_unified`, `changes_since` (revisions, deletions, moves and the `summary`), `links_stale`/`links_repair`/`links_retarget`, `text_search`, `resolve` locators, `graph`, `docs_create`/`docs_move`/`docs_delete`/`docs_set_meta` (incl. `dangling[].path` and the dry-run `diffs` keys), `apply`, `docs_update`/`docs_plan_update` opsets, `observe*`, and the CLI's `ls`/`query`/`outline`/`show`/`new`/`mv`/`rm --doc`/`meta`/`log`/`find`/`sync`/`retarget` renderings — and every path they **accept** tolerates both forms (a missing leading `/` is added, an extra one stripped). A string literal compared with `$path`/`$dst_path` by `==`/`!=`, or passed to their `startsWith`, is rooted before evaluation, so `$path == "a.md"` keeps matching; nothing else is rewritten (a property's value is the author's: `where ^$path in list(after)` replaces `"/" + ^$path`). The keyset cursor carries the rooted path; a cursor from a 1.x surface is refused as `filter_invalid` naming the cause. Storage is unchanged — no migration.

  Both engines: one normalization module each (`packages/core/src/core/paths.ts` + `surface-paths.ts` for the other-spec result shapes; `omgbase_surface::paths`), the SQL translator renders `$path` as `'/' || d.path` with an indexed fast path for a rooted equality literal, the store-index probes de-root their value, and the conformance suites, the surface fixtures (new `path-*`, `dst-path-*`, `refs-both-forms-resolve`, `reverse-reference-by-path-membership`, `cursor-from-1x-rejected` cases, `reads::alchemy` steps) and the interop suite prove the two agree byte for byte. `@omgbase/sync` / `omgbase-sync`: the coordinator de-roots the engine's paths before handing them to a source (`sync_out`, the reconcile summary). Rust `omgbase-sync` is otherwise untouched; `spec/sync` does not move.

  **Migration:** add the slash — `$path.startsWith("projects/")` → `"/projects/"`, `$path.matches("^texts/")` → `"^/texts/"`, `"/" + ^$path` → `^$path`; a `links_stale` `target` is now paste-ready as a repair `from`; a client parsing `docs_tree`'s `prefix` reads `/` for the root; discard stored cursors (`query`, `docs_list`, `docs_tree`) and start the page sequence again.

### Patch
- **OQX 0.17 — join syntax sugar** (`spec/oqx` 0.16 → 0.17; `cases/sugar.json`, 134 new cases, 1131 in all; GRAMMAR §2/§4, SEMANTICS §5b/§14, AST.md). Everything that is pure sugar desugars **in the parser** to existing nodes, so the optimizer, the pushdown planners and `print` see the explicit form; two shapes are new.

  - **A receiver block without a consumer is `collect`**: `x { … }` ≡ `x collect { … }` in select position, where position and as a whole query (`docs { age > 15 }`). Carve-out: after the last `follow` destination a brace is still the options block (`follow children { depth 2 }`); a destination block keeps its consumer.
  - **Where-first bodies**: a block whose leading expression is *syntactically* a predicate (a comparison, `in`, `&&`/`||`, a prefix `!`/`is`/`not`, an infix `is`, a call, a literal, a binding, a parenthesized expression, a postfix `!` or bracket chain, a consumer test — anything that is not a bare name, a dotted navigation or a lift) drops `where`: `people exists { age > 50 }`, `jobs collect { pay > 2 }`. Bare names stay projections (`docs { is active }` is the bare-field filter); `{ name where age >= 18 }` keeps the keyword; `{ age >= 18, name }` is an error suggesting that form. The top level is unchanged: `age > 15 from people` is still the parse error (where would precede from).
  - **Brackets**: `x[p]` → `x first { where p }`; `x[p]!` → `x single { where p }` under a `required` (zero matches is the required error, many the `single` error); `x[n]` / `x[${i}]` → `x first { offset n }` (out of range is absent; a non-integer binding is the `offset` eval error); `x[n]!` → required positional. Chains compose (`refs(company)[0].name`, `jobs[pay > 2][0]`); a negative or fractional literal index is a parse error; `[`/`]` are tokens.
  - **Postfix `!` = required** — new node `{ kind: "required", expr }` / `Expr::Required`: the value, or the eval error `` `<expr>!` is absent `` (`on <id>` when the row has a scalar identity). Never a filter or a coercion (`0!`, `""!` are values); tightest precedence (`refs(c)[0]!.name` vs `refs(c)[0].name!`); a `!` right after a complete operand is postfix, a `!` at operand start is the negation (`!=` stays one token: write `a! == b` with the space).
  - **`is` / `not` / `and` / `or`** become keywords (reserved: `from where select is not and or` + the literal words). Prefix `is x` ≡ `!!x`, `not x` ≡ `!x`. Infix `x is y` / `x is not y` — new `binary` ops `"is"` / `"is not"` (`BinaryOp::Is` / `IsNot`) — compare **identity** per SEMANTICS §16 (a row's `id` when present, else structural), so `$it is ^$it` compares rows and for scalars `is` ≡ `==`; comparison precedence, non-chainable. `and` / `or` are exact synonyms of `&&` / `||` (same nodes, precedence, short-circuit and value semantics; `print` still writes the symbols). `in` over rows is unchanged (deferred).
  - **Alias reuse in `select`**: an item may reference the items to its left (`boss: ^people[id == ^manager], bossName: boss.name`), inlined by `resolveAliases` / `resolve_aliases` like a `where` alias; a reference to an item to the right is a parse error (a cycle when it refers back). **Behavior change:** `a: b, b: a` is now the cycle error (it was a field swap), and `senior: age > 50, s: senior` projects the alias (it was the row field `senior`).
  - **A directive may stand in value position** (`jobs first { }.pay`): this is how `print` writes a bracket chain back; `op` joins the `Expr` family by position (`isExpr` stays false for it; `transform` rebuilds it without handing it to the mapping). AST.md §8 records the additions (minor; nothing renamed or removed).
  - Existing fixtures that turned from error into meaning: `people exists { age > 50 }`-style blocks (`where` ×4, `errors-parse` consumer-after-projection re-queried as `{ name, jobs exists { } }`, `projection` call-in-block re-queried as `{ name, has(budget) }`), the `[` lex-error case (now a token).
  - **omgbase binding**: the pushdown planners decline `is` / `is not` (identity is the engine's structural notion, not SQL's `IS`), `required` and value-position directives (they may raise), so they stay residual; `query_syntax` gains a "Sugar" block; `docs/query-language.md` §3.6. The surface fixture `implicit-where-in-block` re-queried as `{ kind == "md:task", name }` (still the loud error pointing at `where`).
  - `@omgbase/oqx-syntax`: `[`/`]` are bracket punctuation (no longer lex errors), `is`/`not`/`and`/`or` are keywords highlighted as word operators, `LANGUAGE_VERSION` 0.17; assets regenerated.
- **OQX 0.18 — the root scope is a row, absolute scope references, canonical `and`/`or`** (`spec/oqx` 0.17 → 0.18; `cases/absolute-refs.json` new (24), `outer-refs` +6 (the `$it is absent at the root scope` case re-queried as the root-object cases), `limit-offset` +2: 1163 cases in all; GRAMMAR §1/§3/§4/§5/§6, SEMANTICS §2/§8/§18/§19, AST.md §1/§3/§6/§8, README).

  - **The root scope is a row: the host's root object.** SEMANTICS §2 step 1 no longer reads "absent at the root": `$it` at the root scope is the host's root object, so from a top-level row `^$it` is that object, `entries(^$it)` enumerates the named roots in insertion order, `^$it.people` ≡ `^people` (and works as a receiver), `^^$it` from depth two is the same object, and `$it values from $it` is the object as one row. The seam gained **`DataContext.rootObject?(): unknown`** (TypeScript, optional — absent keeps the root row absent) / **`fn root_object(&self) -> Value`** (Rust, provided method defaulting to `Value::Undefined`); `DefaultContext` returns the roots record it was constructed with. Step 5 at the root still reads `ctx.root(name)` — a bare name is never a property of the root object — so hosts with lazy roots are unaffected, and a host-provided root-level name (omgbase will expose the repository id as `$id`, cashing in `$repo.$id` → `^$id` from depth one, `^^$id` from depth two) is readable through `root(name)`. A top-level `limit`/`offset` is evaluated in the root scope *without* its row (SEMANTICS §18): `^$it` reached through a bracket inside the bound is absent, pinned.
  - **`N^name` — absolute scope references.** An unsigned integer literal immediately followed by `^` (no whitespace) names a scope by its syntactic depth (root 0, top-level rows 1, +1 per block body, a destination block's rows one below the frontier row, a follow `where` one deeper than the frontier row — the `visit` depth): `0^docs`, `0^$it`, `1^$path`, `0^$id`, and as a lift target `1^tasks: text`. It **desugars in the parser** to the existing `outer` node (or lift) with `levels = currentDepth − N`; no new AST shape, `print` writes the carets. `N ≥ currentDepth` is the parse error `scope N does not enclose this block (the current scope is depth D)`; `1 ^x` (a space) and `1.0^x` stay the stray-`^` error. Composes with brackets, calls and receivers (`0^docs[0]`, `x[p == 0^flag]`, `entries(0^$it)`, `0^$it.docs collect { … }`, `follow 0^people collect { where manager == 1^id }`, `follow next { where prev == 1^id && 0^k == 2 }`, `limit 1^n`). Both parsers now track the scope depth of every position.
  - **Canonical `print` writes `and` / `or`** for the `where` tree's `and`/`or` nodes and for `logical` expressions (both engines); `!` stays `!`, `is`/`is not` were already words, the JSON `logical.op` stays `"&&"`/`"||"`. Consequence: every query text omgbase's `graph` macro prints flips from `||` to `or` — the pinned `graph` query strings in `spec/surface` (`reads.json`, and the `omgbase-surface` unit test for the multi-root seed) are regenerated; nothing else in the surface fixtures changes.
  - **omgbase binding** (`@omgbase/core` `oqx-js/context.ts`, `omgbase-surface` `context.rs`): the root object is the repository root (`$repo`), so `^$it` from a top-level row is `$repo` and `^$it.docs` the docs scan. The `^docs`/`$repo` redesign and the `$id` root name are a separate change.
  - `@omgbase/oqx-syntax`: the `N^` lexeme highlights as one outer-reference token (`lift`), `LANGUAGE_VERSION` 0.18; assets regenerated.

## [0.9.0] - 2026-10-09

### Minor
- Surface 1.5: `refs(x)` and "a hit is a store row".

  - **`refs(x)`** — a new free function of the query binding: the live documents
    named by the document references a property holds. `x` is a string, a list
    or absent; each `/a/b.md`, `a/b.md` or `d_…` element resolves to that
    document's row (paths are matched against `$path` after one leading `/` is
    stripped; an id is tried when no path matches), and anything that resolves
    to nothing is dropped — no phantom row, no error. Order preserved, duplicates
    kept; index-backed (one lookup per element). It yields docs rows, so it is a
    source, a directive receiver, a `follow` destination or a value:
    `follow refs(before), refs(after)` walks a timeline both ways,
    `select prior: refs(before) collect { $path }` projects the referenced
    documents, `where refs(see_also) exists { … }` filters on them.
  - **A hit is a store row.** A top-level `collect`/`first`/`single` row that is
    not a document, block, node or edge now fails the query with
    `filter_invalid` — `a hit must be a document, block, node or edge row — the
    query reached a string ("/timeline/kickoff.md"); to follow document
    references held in a property use refs(<field>)` — instead of rendering the
    junk hit `{ "id": "undefined", "path": "" }`. `values` projections (no hits)
    and nested blocks (rows as values) are unchanged.
  - **Migration:** a `follow` over a property that holds paths or ids — `follow
    before` — reaches the strings and is now an error; write `follow
    refs(before)`. The same for `follow before, after` → `follow refs(before),
    refs(after)`.
  - The alchemy fixture corpus gained two `timeline/` documents whose
    `before`/`after`/`see_also` fields hold document references
    (`spec/surface` 1.5, `query-refs.json`; the `spec/cli` alchemy workspace and
    the §7 interop expectations moved with it).

## [0.8.1] - 2026-10-09

### Patch
- **OQX 0.16 — the AST is a first-class contract** (`spec/oqx/AST.md`, fixtures `cases/ast.json` + `cases/ast-spans.json`, 70 new cases; 959 in all). Both engines now produce one normalized tree a tool can reflect on without re-parsing:

  - **Spans on every node**: `span: [start, end)` in Unicode code points over the raw source (a template's `rawSource`, where a binding occupies its `${n}` marker). The TypeScript lexer counted UTF-16 units; it now counts code points like the Rust one, so the `(at offset N)` of a lex/parse error is the same number in both engines. `toUtf16(span, source)` converts for editors.
  - **Normalized shape**: `kind` on every node (`query`, `subquery`, `follow`, `order` added), optionals materialized (`where`/`limit`/`offset`/`countCmp: null`, `distinct`/`values: false`), operators and consumers serialized as their source words, the never-produced `Expr.index` variant removed. `toJSON(query)` / `ast_to_json(&query)` emit `{ "oqx": "0.16", "kind": "query", … }`; the Rust crate derives serde under the `json` feature (`query_from_json` reads it back).
  - **`where` keeps its surface form**: the parser no longer inlines `select` aliases into `where` (it only validates them — every `errors-parse` fixture is unchanged); the substitution is the exported pure `resolveAliases` / `resolve_aliases`, applied exactly once by the run entry points (`oqx`, `run`, `execute`, `runQuery`; `run_query`, `execute`). **An `Engine.run` now evaluates the query it is given** — code that drives `InMemoryEngine`/`PlannedEngine` directly with a query whose `where` uses aliases must resolve first (resolution is not idempotent: `name: name.upper() … where name`).
  - **Traversal**: `visit(root, { enter, leave })` with `{ path, clause, depth }` (scope depth, 0 = root) and `transform(root, f)`, both driven by one child-key table (`CHILDREN`; Rust `walk::visit`/`transform` with a `Visitor` trait, `Node`, `Clause`); `stripSpans` / `strip_spans`; builders `build.*` / `oqx::build::*` for hand-made nodes (empty span `[0, 0]`).
  - **Canonical printer**: `print(node)` / `print_query` — single spaces, `select` written at the top level, every item aliased, double-quoted strings, minimal parentheses from the precedence table; `printTemplate` → `{ strings, count, indices }` for a tree with bindings (`print` throws, new error stage `print`). Law, enforced by both spec runners over every fixture query: `strip(parse(print(parse(q)))) ≡ strip(parse(q))`.
  - **Migration** for anyone constructing AST literals (after 0.14's `receiver` → `destinations`): add `kind` to `Query`/`Subquery`/`Follow`/`OrderSpec`, `span` to every node, write the materialized fields (`limit: null`, `countCmp: null`, `distinct: false`, `values: false`), drop `index`; or use `build.*`. Rust: struct variants gained `span` (match with `..`), `Expr::Lit(v)` is `Expr::Lit { value, span }`, `Token` gained `end`.
  - **omgbase** (`@omgbase/core`, `omgbase-surface`): the runner's `$self` row-function rewrite is a `transform`, the `semantic("…")` scan a `visit`, aliases are resolved once before the runner's own rewrites; the `graph` macro builds its `follow` walk with the builders and `print`s it instead of splicing strings — the generated query text and every `spec/surface` result are unchanged. `@omgbase/oqx-syntax`'s `LANGUAGE_VERSION` moves to `0.16` (assets regenerated).

## [0.8.0] - 2026-10-09

### Minor
- OQX language **0.15**: the intrinsic naming the current item is **`$it`**; `$value` is no longer an intrinsic and has no synonym. `$it` is the scope's row itself — the top-level row, a nested block's inner item, each element of a scalar collection, the entry's value inside `entries(x)` — absent at the root, with `^$it` the enclosing row, `$it.field` navigation, `$it values`, `$it` as a `follow … { by $it }` identity. A row property literally named `$it` is shadowed by the intrinsic. `$value` is now an ordinary property name under SEMANTICS §2 step 5, exactly like the non-metadata `$` names since 0.13: `{ "$value": 3 }` projects `3`, a row without one reads absent, over scalars it is absent, and inside an `entries()` scope it is a property of the entry's *value*. Why: "self" implies a fixed referent while the row changes per scope; "it" is the pronoun for whatever is being handled; keeping `$value` as a synonym would spell one concept two ways. `$key` is unchanged, and the `{ key, value }` record of `entries(x)` used as a plain value is unchanged (that is a value shape, not the intrinsic). **Migration:** replace `$value` with `$it` in every query (`s/\$value/\$it/g`); nothing else moves. New `intrinsics` fixtures pin the rule; every other fixture query was rewritten with its expectation untouched. omgbase's query surface (`query`, `query_syntax`, the CLI help, `docs/query-language.md`, the tutorial, `spec/surface` fixture queries) follows: a `$value` in an omgbase query now reads a frontmatter/attrs key so named.

## [0.7.1] - 2026-10-09

### Patch
- Nested blocks over a root scan are answered from SQLite indexes instead of
  materializing the target. `$repo.docs` / `$repo.edges` / … (and a bare target
  at the root scope) are handed to the OQX engine as a lazy handle — one per
  target per run — and `makeStoreContext().indexFor` (TypeScript) /
  `StoreContext::index_for` (Rust, `store_index`) answers a block's correlated
  or constant equality (`$repo.docs collect { where customer == ^$path }`,
  `$repo.edges exists { where $dst == ^$id }`, `$repo.docs single { where type
  == "x" }`) with one prepared, index-driven statement per probe under the
  planner's live-row and repo guards, yielding rows built exactly as the scan
  builds them: docs `$id`, `$path`, `$title` and any property key (typed — a
  string probe matches only a string row, a number only a number row, a boolean
  only a bool row, under the scalar-in-scope rule); blocks `$id`, `$doc`, `type`,
  `$path`; nodes `$id`, `$doc_id`, `kind`, `name`, `$path`; edges `$id`, `$src`,
  `$dst`, `$path`, `$dst_path`. An absent probe (`key == null`) or an unindexed
  path (`format`, `predicate`, `$tags`, `meta.id`) reads the handle once per run
  and falls back to the scan's own answer. Results are unchanged (the
  conformance suites gained the correlated shapes); 500 raw probes over 5,000
  documents take ≈ 9 ms of SQLite time and the whole planned query ≈ 160–180 ms
  wall time (TypeScript); a 2,000-document / 200-probe run takes ≈ 60 ms end to
  end (Rust). The planner's scan SQL now lives in
  `oqx-js/sql/scan.ts` (shared with the indexes).

  The Rust `$repo.<target>` handle (a marker value) is resolved through the new
  `DataContext::materialize` seam, so `$repo.docs == $repo.docs`, `"x" in
  $repo.docs`, `entries($repo.docs)`, `size($repo.docs)`, truthiness,
  `distinct`, `order by` and projection see the rows exactly as the TypeScript
  `Proxy` array shows them; the runner's post-hoc expansion and the row-function
  argument expansion are gone. `spec/surface` gains eight `lazy-root-*` cases
  (`query-functions.json`) and an interop read pinning the handle as a value on
  both engines.

## [0.7.0] - 2026-10-06

### Minor
- OQX language **0.14** (`spec/oqx/VERSION`): `follow` gains correlated successor
  predicates and destination lists.

  - **`^` in the follow `where` is the frontier row.** `follow R { where P }` now
    reads `P` in the candidate's scope whose parent is the row being expanded, so
    `follow doc.in { where before.contains(^$path) }` steps only into rows that
    name the row they were reached from; `^^name` is the walk's enclosing scope.
    Before, `^` skipped the frontier row and read the enclosing scope (the root
    for a top-level walk), so a correlated predicate silently never held.
    `frontier` and `by` are unchanged (`^` there is the enclosing scope).
  - **Destination lists.** `follow a, b, …` walks the union of several
    destinations; each is a relation of the current row or a **destination
    block** — a select-position `collect`/`first`/`single` block re-evaluated per
    frontier row with `^` bound to it (`follow ^people collect { where manager ==
    ^id }`, `follow before, ^docs collect { where after.contains(^$path) }`).
    Within one expansion step the successors are unioned by identity — the
    walk's identity, so `by E` governs it: a relation holding a node twice now
    yields one successor, and under `by type` same-type siblings reached in one
    step are one node (the surface case `query-follow::by-rekeys-identity` goes
    from 8 to 5 hits). `frontier`, `depth`, `where`
    and `by` apply to the whole walk; `$ordinal` stays `(depth, path)`.
  - AST: `Follow.receiver` becomes `Follow.destinations` (TypeScript
    `(Expr | OpNode)[]`; Rust `Vec<FollowDestination>` with `Relation(Expr)` /
    `Block(OpNode)`). omgbase's query rewriters and planners read the new shape;
    `@omgbase/oqx-syntax` pins `LANGUAGE_VERSION` to `0.14`.
  - 27 new fixtures in `spec/oqx/cases/follow.json` (877 cases in 29 files).

## [0.6.1] - 2026-10-01

### Patch
- `diff_unified` (and `omg diff`) now diffs the two revisions' reconstructed files — the same bytes `docs_read_at` returns — instead of every live block's raw at every depth joined by `\n`. The old rendering emitted a list container's whole text and then each list item again beneath it, so appending one bullet to a list showed up as an insertion before the list's first item and the same `+` line repeated in a second hunk. Hunk line numbers now correspond to real file lines. `spec/surface` §3 wording and a §9 entry record the fix; the surface spec stays at 1.4.

## [0.6.0] - 2026-09-28

### Minor
- `docs_move` now retargets the inbound links by default (spec/mutate 1.3): every authored link that named the old path (Markdown links and images, wikilinks, bare-path inline fields) is rewritten to the new path in the same call, as before with `retarget_inbound: true`, so a move never leaves the graph broken until a second `links_repair`. `retarget_inbound: false` is the opt-out for the rarer intent that the old path become unbound; frontmatter relations are still never rewritten and remain in `dangling`. The `omg mv` verb follows (spec/cli 1.2): it counts the rewritten links on stderr, `--no-retarget` opts out, and a dangling frontmatter relation now gets a `meta --set` fix hint instead of a `retarget` that could not have fixed it. The library default (`DocMoveOptions.retargetInbound`) flips the same way; the Rust catalog and binary mirror it.

## [0.5.0] - 2026-09-27

### Minor
- A `version` MCP tool (spec/surface 1.4) and an `omg version` verb (spec/cli 1.1): which engine you are talking to and what it was built from — `{ engine: "typescript", version, components: { omgbase, @omgbase/core, @omgbase/oqx, @omgbase/sync, @omgbase/fs-adapter }, specs: { oqx, format, reconcile, store, properties, graph, search, mutate, sync, surface, cli }, schema, mcp: { protocol, sdk }, runtime, commit, built }`. `versionInfo(store?, host?)` and the compile-time `SPEC_VERSIONS` map (tested against every `spec/<x>/VERSION`) are exported from `@omgbase/core`; `pnpm build` writes `dist/build-info.json` (`commit`, `built`) into the `omgbase` package, which passes its identity to the engine as `ServerContext.host`. `omg version --json` is the tool result verbatim; `omg version --server …` renders the remote engine's answer, which is how you tell a TypeScript `omg mcp` from a Rust `omgbase mcp`. The fixtures record the result by shape (leaves as type names). `--version` is unchanged.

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
