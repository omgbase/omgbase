# Changelog

All notable changes to `omgbase-properties` are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/) (pre-1.0: a minor bump may break).

## [2.2.0] - 2026-12-03

### Minor
- **Data fences: a code fence in the `data` role holds authored data, and its contents are properties of the document** (`spec/properties` 2.1, `spec/graph` 3.4, `spec/surface` 6.16). A data fence is a visible way to author properties, as frontmatter and inline fields are.

  - **The role is explicit.** A Markdown code fence is a data fence when its language word is exactly `yaml` or `json` and its role word is exactly `data`: `yaml data #<name>`, `json data #<name>`, and the unnamed forms `yaml data` and `json data`. A plain `yaml #config` stays an inert named fence; `data` on any other language is an inert named fence, or nothing when it has no name.
  - **A named data fence nests under its name**: its parsed value is the value of the property `<name>`. With a fence `yaml data #employee_record` holding `company: abc corp`, `employee_record.company` is `"abc corp"`, `employee_record` is the object, and `_data.employee_record.company` reads the same. A value that is a scalar or a list is that scalar or list.
  - **An unnamed data fence weaves its top-level keys into the document**: a `json data` fence holding `{ "team": "platform" }` makes `team` `"platform"`. An unnamed fence whose contents are not a mapping contributes nothing.
  - **The values are properties, produced at ingest.** The contents are parsed when the document is ingested — strict YAML (the first document of the stream, YAML 1.2 core schema) or strict JSON — then flattened and typed exactly as frontmatter values are, and stored as `inline` property rows anchored to the fence's block. Nothing is evaluated when a query runs, there is no new property source and no schema change. They read through `_inline` (and `_data`, and the bare name), filter, order and group like any property, and are planned, pushed down and indexed.
  - **Order and collisions follow the property rule.** A document's inline values come in document order, `key:: value` fields and data fences interleaved by the position of their blocks; a key with exactly one scalar value is a scalar, anything else a list. A key that frontmatter also defines reads frontmatter first, then the inline values. A frontmatter nested map and a named data fence of the same name are one object.
  - **Nodes.** A named data fence is a named fence: it keeps its `md:named_fence` node (`_attrs.role` `"data"`, `_value` its text) and is in `_fences`, but it contributes nothing to the bare name and `_data` beyond its properties, so `employee_record` is the data and `_fences.employee_record` the node. An unnamed data fence is a node of the new kind `md:data`: `nodes { _kind == "md:data" }` lists them.
  - **Diagnostics.** A data fence that contributes no properties says why on its node as `_attrs.error` — `"does not parse as YAML"`, `"does not parse as JSON"`, or `"not a mapping"` for an unnamed fence whose contents are a list, a scalar or empty — so `nodes { where has(_attrs.error) }` finds them. Its text stays readable through the node and the block.
  - **The planner** stands aside only for names a view or a plain named fence declares. A name declared by data fences alone is an ordinary property name.
  - **Writes.** Editing a data fence is editing its block; the properties are current in the commit that writes it. `set` / `unset` `_frontmatter.<key>` never touch a data fence.
  - **Existing repositories.** A document gains its data fences' properties the next time it is ingested. `omg rebuild-index` re-derives the nodes (`md:data`, `_attrs.error`) from stored blocks, not the properties.
  - **Fixed: the values of one key read frontmatter first, then inline.** A query read ordered the rows of a key by position alone, so a frontmatter value and an inline value of one key came out inline first, and a nested map's list (`meta: { tags: [a, b] }`) read `meta.tags` as its last element. Both now follow the documented order, and a nested leaf is valued as a read of its full key is: one scalar row the scalar, otherwise the list.
  - `omgbase-properties` gains `data_fence`, `data_fence_mapping`, `inline_entries` and `inline_entry_rows`, and now defines `fence_source` (`omgbase-graph` re-exports it); `omgbase-graph` gains `NodeKind::Data`, `FenceEvaluator::Data` and `data_fence_node_attrs`; `omgbase-surface` gains `FenceNames` and `declared_fence_sets`.
  - `query_syntax` (the docs and nodes passages and the examples), `docs/query-language.md` and `docs/properties-table.md` state the rules.
- **`_tags`: a code fence or a heading nested in a container is not scanned for hashtags** (`spec/properties` 2.2). The hashtag scan has always skipped `heading` and `code_fence` blocks, but it read a list item's or a blockquote's whole text, which includes the blocks nested inside it. So a named fence inside a list item or a blockquote had the `#name` of its info string picked up as a tag — ```` ```liquid template #packages ```` under a bullet made `packages` a tag of the document — and so did any `#word` in the nested code, and a `#tag` on a heading inside a blockquote or a list item, while the same fence or heading at the top level yielded none.

  - **The rule.** A container is scanned over its text with every heading and code fence nested inside it, at any depth, left out: the info string and the contents of a fence, an indented code block included. Headings and code fences are skipped wherever they sit.
  - **What still counts.** A `#tag` in the prose of the same list item or blockquote, before and after the nested block, is a tag as before. An inline code span is not a block: a tag inside one still counts when whitespace precedes it.
  - **Nothing stored changes shape.** Blocks, their `raw` and every other property are as before; only which `_tags` rows a document yields.
  - **Existing repositories.** `_tags` is written at ingest: a document keeps the tags it had until it is next ingested.
  - `omgbase-properties` gains `computed::tag_text`.

## [2.0.0] - 2026-10-27

### Major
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

## [1.2.1] - 2026-10-20

### Patch
- **Builds on Rust 1.88+ again, and says so.** `omgbase-surface` 5.0.0 did not compile on Rust 1.92 (`error[E0658]: if let guards are experimental`, `query.rs` — the static root-name check in the surface runner used an `if let` MATCH GUARD, which only a newer rustc accepts); the arm is rewritten with the `if let` inside the arm body (equivalent: the arm fell through to `_` either way). The workspace's declared `rust-version` moves from 1.85 to **1.88** — the toolchain that stabilized `if … && let …` chains, which the crates have used since store 16 — so an older toolchain is refused with cargo's clear message instead of a mid-build syntax error. Because clippy reads `rust-version` as its MSRV, the honest value also made `collapsible_if` ask for the let-chain form wherever a nested `if let` sat inside an `if`; `cargo clippy --fix` collapsed them across the workspace (51 files, every crate named above; re-indentation only, no behavior change — the diff is clippy's own rewrite). Verified: `cargo +1.92.0 check --workspace --all-targets --all-features` compiles, `cargo fmt --check`, `cargo clippy --workspace --all-targets --all-features -D warnings` clean on 1.97, and the full `cargo test --workspace` sweep.

## [1.2.0] - 2026-10-17

### Minor
- YAML and JSON documents join the properties pipeline (spec/properties 1.2, §3.4): a `yaml`/`json` document's whole top-level mapping is its frontmatter — written as `source = frontmatter` rows, the same source a Markdown fence uses, so bare keys (`select focused_intent from docs where path == "/attn/focus.yaml"`), `data.<k>`/`frontmatter.<k>`, `entries(frontmatter)`, the `where` pushdown and `docs_read.properties.frontmatter` read it unchanged, on the observe path and the API path (`create`, `set content`) alike. A YAML stream's first document is the mapping; a parse error (the reference no longer takes a lenient parser's recovered mapping), a non-mapping root or an empty file yields no rows. No inline and no computed rows for these formats (`title`/`tags` are authored keys; no basename title). The frontmatter effects stay Markdown's for now: `set`/`unset frontmatter.<key>`, `docs_set_meta` and `create { frontmatter }` on a `yaml`/`json` document are refused with `type_mismatch` instead of fencing the file. New fixtures `spec/properties/cases/whole-document.json` (a `format` field per case) and `spec/surface` `reads::yaml-json-documents`. The Rust twin follows: `omgbase-properties` (unchanged rows), `omgbase-store`'s observe properties step over `omgbase-format`'s YAML/JSON mappings, and `omgbase-surface`'s refusal.

## [1.1.1] - 2026-09-27

### Patch
- `version` tool (`spec/surface` §4, 1.4) in the Rust catalog and `omgbase version [--json]` (`spec/cli` §6, 1.1): which engine and which versions — `engine: "rust"`, the binary's own version, `components` (the `omgbase` crate, every `omgbase-*` crate it is built from and `oqx`, keys sorted bytewise), `specs` (each crate's `SPEC_VERSION`, `oqx`'s `LANGUAGE_VERSION`, the binary's new `cli::SPEC_VERSION` pinned to `spec/cli/VERSION`), `schema` (`PRAGMA user_version`, `null` without a database), `mcp: { protocol }` (no SDK), `runtime` (`rustc <version>`), `commit` and `built`. The verb needs no repo, opens the workspace only for `schema`, and with `--server` returns the remote engine's answer — how a user learns whether a remote is the TypeScript or the Rust engine. `--version` is unchanged.
- `omgbase-surface`: `BuildInfo` + `Surface::with_build_info` + `version_info(store, build)`; `MCP_PROTOCOL_VERSION` (`2025-11-25`, what the reference's SDK serves) is now the transport's default at `initialize` (a client's own revision is still echoed).
- `crates/omgbase/build.rs` records `OMGBASE_COMMIT` (`git rev-parse --short HEAD` from a checkout, else the `sha1` of the packaged `.cargo_vcs_info.json`, else unset → `null`), `OMGBASE_BUILT` (RFC 3339, `SOURCE_DATE_EPOCH` honored) and `OMGBASE_RUSTC`.
- Every spec crate and `oqx` gain a `pub const VERSION` (their `CARGO_PKG_VERSION`) so the surface can report component versions.
- Runners: `spec/surface` §6 records a `version` read by shape (leaves → type names, `components` → `"<object>"`, `mcp.sdk` dropped); `spec/cli` §8 applies the same to the `version` verb's stdout (JSON leaves; human value cells; the component lines collapse to `  <object>`).
