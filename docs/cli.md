# omgbase — CLI Surface (`omg`)

**Status:** As-built (verified 2026-09-14 against `packages/cli/src/cmd/`, `dispatch.ts`, and `packages/core/src/sync/`; every JSON key and OQX example respelled to CLI 5.0 / surface 5.0 "underscore = engine", 2026-10-20 — engine fields `_id`/`_path`/…, authored keys bare, `changes/surface-5-underscore-engine-names.md`). Implemented in `packages/cli` — the read surface (§5.1–5.5), the write surface (§5.6: `apply` + all sugar, `edit`, `node`, `new`/`mv`/`rm --doc`/`meta`), `run`, the persistent session `shell` (§5.7a), `sync` (incl. `--watch`, and `--server` for remote-over-MCP) / `mcp` (§5.8), and admin (§5.9: `rebuild-index`/`gc`/`doctor`/`config`/`embed`). Deferred items in §9 remain deferred. The doc-level ops (`docs_create`/`docs_move`/`docs_delete`/`docs_set_meta`) are library functions in `@omgbase/core` and are registered as MCP tools (06). Semantic search is live: `embedding.provider` names an **external embedder** — a spawned command speaking a stdio JSON protocol, or an http(s) endpoint — so the engine and CLI carry no ML dependency. `@omgbase/embedder` ships the default local embedder as the `omgbase-embedder` binary (transformers.js + `Xenova/gte-base`, 768-dim; override with the `embedding.model`/`embedding.dim` settings, which the engine exports to the spawned command as `OMGBASE_EMBEDDER_MODEL`/`OMGBASE_EMBEDDER_DIM` — explicit settings win over inherited env); `embed status/drain`, `find`, and OQX's `semantic("…")` use it when configured, else `provider_unavailable`.
**Depends on:** `architecture.md` §11–12; `data-model.md` §2, §6; `mutation-and-concurrency.md` §6; `mcp-api.md` (tool semantics); `query-language.md` (envelope, fenced form).

The binary is canonically `omgbase`, with `omg` installed as a convenience alias (both `bin` entries point at the same script). Examples below use `omg` for brevity; every one is equally valid as `omgbase`. Help text and hints quote whichever name you invoked (`basename(argv[1])`, falling back to `omg` for a direct `node main.js` run).

**Two renderings, one contract.** Since 2026-09-27 the same CLI exists twice: this TypeScript reference (`npm i -g omgbase`) and the Rust `omgbase` binary (`cargo install omgbase omgbase-fs-adapter`, node-free — the second crate is the filesystem watcher's adapter). `spec/cli` pins argv, output bytes and exit codes; both binaries run its 475 cases, and `--server` is proven in both directions (`crates/omgbase/tests/remote.rs`). Everything below applies to both unless a line says otherwise; the only visible difference is `--version`.

---

## 1. Purpose and audiences

The CLI is the engine's **second client**. The MCP server is the first; both are thin adapters over the same library functions. The CLI MUST NOT contain business logic — if a command needs behavior the library lacks, the library grows it and both clients get it. (This rule is what keeps the library surface honest; the MCP server already enforces it from one side.)

Three audiences, in priority order:

1. **A human in a terminal** — orientation, search, history, quick fixes. Design metric: **fewest keystrokes to a correct answer** (the CLI analogue of 06's "agent reasoning round trips").
2. **Scripts and pipes** — `omg` composes with `grep`, `fzf`, `xargs`, `jq`. Every list can emit bare IDs; every mutator can read IDs from stdin.
3. **Agents with a shell** — agents that reach for Bash instead of MCP get the same tool surface with the same budgets, truncation honesty, and typed errors.

## 2. Invocation model

### 2.1 Workspace discovery

Like git: walk up from the current directory looking for `.omgbase/`. The directory that contains `.omgbase/` is the **workspace**; its database is `<workspace>/.omgbase/omgbase.db` (02 §2).

- Repo selection within a workspace: the repo whose `root_path` contains the cwd; when none or several match, require `--repo <slug>` (error message lists the candidates).
- `-C <dir>` runs as if invoked from `<dir>` (git/make convention).
- No workspace found ⇒ every command except `init`, `help`/`--version` (and `omg sync --server`, which runs against a remote engine) fails with `repo_not_found` and a hint naming both fixes: `omg init` to create one here, or `-C <dir>` to run inside an existing one. `omg mcp` tailors the hint for the MCP-host-config reader (the host launches it from its own cwd, so the usual fix is `"args": ["mcp", "-C", "/path/to/notes"]`).
- `<command> --help` (or `-h`) is documentation, not work: it never opens the workspace, so it works from any directory for every command. The freshness sweep is skipped on the help path. The help *words* are the same request (`config help`, `embed help`, `node help`, `source help`, a bare `node`/`source`): `asksForHelp` in `context.ts` routes them to the card before any workspace is opened.
- An unknown command exits 2 with `usage: unknown command '<name>'`, a `run '<prog> --help' for the command list` hint, and — when one command or alias is within two edits — a `did you mean '<cmd>'?`.
- An option a command does not declare, a value-taking option without its value, or a boolean given one, is a usage error too (exit 2): `usage: unknown option '--scope'` / `option '--depth' requires a value` / `option '--json' does not take a value`, with `run 'omg <command> --help' for the options` as the hint. Node's `parseArgs` failures are caught once in `dispatch.ts` (`usageFromParseArgs`) — no command handles them itself, and the wording is the CLI's, not Node's.

### 2.2 Global flags

| Flag | Meaning |
|---|---|
| `-C <dir>` | Run as if cwd were `<dir>` |
| `--repo <slug>` | Select repo within the workspace |
| `--server <cmd\|url>` | Run against a **remote engine over MCP** instead of the embedded local store (ADR-014). An empty value is the missing-value usage error (the flag was given; it never falls through to the local store). An `http(s)://…` value connects over Streamable HTTP (the full URL, including any secret base path, is used verbatim); anything else is a command spawned and talked to over stdio. Global by design; commands adopt it one at a time — the `REMOTE_OK` set in `packages/cli/src/context.ts`: reads (`query`, `outline`, `hist`, `cat`, `ls`, `diff`, `find`, `log`), doc-level mutators (`new`, `mv`, `meta`, `rm`, `update`, `retarget`), block-level sugar (`apply`, `insert`, `move`, `split`, `merge`, `done`, `append`, `node`), `sync`, and `shell` (which threads it into every line it runs). The rest (`edit`'s `$EDITOR` round-trip, `status`'s watcher state, `init`/`source`/admin) reject it rather than silently running locally. |
| `-H "Name: value"` | Extra HTTP header, repeatable; sent on every request when `--server` is an `http(s)` URL (errors for a stdio `--server`). |
| `--json` | Machine output: the result of the MCP tool the verb maps to (§5.10), verbatim, one JSON document on stdout — produced by the same `@omgbase/core` function the server calls |
| `--jsonl` | One JSON object per line when the result has a list; otherwise the `--json` document |
| `--ids` | Bare IDs one per line when the result has an id list (hit `_id`s, `ls` rows' `_id`s — the paths before cli 3.0 —, `find` hits' `_id`s, commit ids, slugs, source names, the far nodes of `links`); otherwise the `--json` document |
| `--stale` | Skip the freshness sweep (§3.3) |
| `--no-color` | Disable ANSI styling (also honors `NO_COLOR` and non-TTY stdout) |
| `--version`, `--help` / `-h` | `--version` prints the CLI package's version (`packages/cli/package.json`, read at run time — not `@omgbase/core`'s `VERSION`). Bare `omg --help` is the grouped command catalog; `omg <command> --help` is one uniform card per command — `name — summary`, a `usage:` line (or several), an aligned `options:` block ending in `-h, --help`, and optional notes/examples — on **stdout**, exit 0, no workspace required. |

A global flag whose value is missing (`-C`, `--repo`, `--server`, `-H`) and a stray flag before the command are usage errors like any other: `usage: -C requires a directory`, `usage: unknown flag -n`, exit 2 (`parseGlobals` records the first malformed flag and keeps parsing, so a `--json` anywhere still selects the mode the error is rendered in).

`--dry-run` is global across every mutating command and means exactly what the `plan` tool means (spec/cli 4.0 §3.6): the verb's effects are planned, the plan's per-file unified diffs are printed (`--json` prints the frozen plan), nothing is committed and no id is consumed — new ids print as `$new.n`. Before 4.0 a dry run was `apply.dry_run`, which burned the ids it previewed.

### 2.3 Arguments: IDs, paths, stdin

Anywhere a node is named, the CLI accepts what the API accepts (`resolveRef`, `core/read/refs.ts`): a bare ID — block `b_k7z2p9q`, document `d_7f31k2m`, or projected node `n_…` (dereferenced to its block — remotely via `nodes_block_read`) — or a document path in either form (`/projects/foo.md` or `projects/foo.md`). Every path the CLI *prints* — a hit's locator, `ls` rows, headers, confirmations, diff headers, `--json` documents — is the `/`-rooted reference form (`spec/surface` §1 "Paths", 2.0; `spec/cli` §3.1a). In-doc anchor **locators** (`projects/foo.md#Risks/p[2]`) are a design notion that is **not implemented**: nothing parses them, so such an argument is an unknown path (`doc_missing`). Locators appear only in *output*, paired with the ID (§4.2); use the ID for the follow-up. `omg cat`'s `--resolution` applies to block refs; a document ref is always its exact bytes, and asking for another resolution on one prints a warning on stderr rather than being silently ignored.

Commands that take a list of nodes — the mutators (`move`, `rm`, `done`, `merge`) and the readers `cat` and `show` — accept `-` meaning "read refs from stdin, one per line" — the counterpart of `--ids`, so `omg q … --ids | omg cat -` (or `| omg show -`, `| omg done -`) is the pipeline. One helper (`expandBlockArgs` in `cmd/_mutate.ts`) implements it everywhere; a `-` with empty stdin is a usage error (exit 2).

### 2.4 Exit codes and errors

| Code | Meaning |
|---|---|
| `0` | Success (including truncated results — truncation is not an error) |
| `1` | Typed engine error (06 §5 codes) or conflict |
| `2` | CLI usage error (unknown flag, missing argument) |

Errors go to **stderr**, always: human form `error[stale_expectation]: <message>`, a `  hint: …` line when the error carries one, then the current-truth payload pretty-printed (an empty `{}` payload prints nothing); with `--json`, the typed error object from 06 §5 — `{ error, message, data?, hint?, retriable }` — as JSON on stderr and nothing on stdout. Conflict objects carry current truth (04 §4) — the CLI prints all of it, because the retry is built from it. The code is whatever the MCP server would report for the same failure: every non-CLI error goes through `errorBody` in `@omgbase/core/mcp/errors.ts`, the one mapping the server's `fail` also uses — typed errors keep their code, OQX errors and an invalid cursor are `filter_invalid`, an unknown diff revision is `target_missing`, and anything else (a write on a repo without a working tree, an unexpected exception) is the catalog's catch-all `repo_not_found`. Usage errors (`CliUsageError`) are the CLI's own: `usage: <message>` + hint, exit 2, `{"error":"usage",…}` in a machine mode.

## 3. Process and concurrency model

**Embedded-first, daemonless by default.** Every `omg` command opens the SQLite database directly (WAL), does its work in-process via the library, and exits. No daemon is required for any command. Long-lived processes are explicit: `omg sync --watch` (foreground watcher) and `omg mcp` (stdio MCP server, host-owned lifetime).

This is the design's central decision (ADR-012). The alternatives — a mandatory daemon with an IPC protocol, or a CLI that shells out to a server — buy nothing at the scale envelope (01 §13) and cost a protocol, a lifecycle manager, and a class of "is the daemon up?" failure modes.

### 3.1 Readers

Read commands open their own connection and see a consistent WAL snapshot. Always safe, concurrent with any writer, any watcher, any MCP session.

### 3.2 Writers: the cross-process writer lock

The write protocol's per-repo writer lock (04 §6 step 1) is a **cross-process advisory lock on `<workspace>/.omgbase/writer.lock`**, held for steps 2–7 of the protocol. All writers — one-shot CLI mutations, the watcher's priming sweep and checkpoint ingests, every `omg mcp` write tool call — acquire it, once, at their outermost boundary and for the whole write (`spec/sync` §7): an MCP `docs_move` holds it across the rename and the inbound-link retarget. The lock is re-entrant within a process, so a library caller that supplies `omgbaseDir` to `apply` inside an already-locked host takes no second lock. Node exposes no `flock(2)` and the design forbids new runtime deps (§8), so the lock is an **O_EXCL lockfile** (`sync/writer-lock.ts`): exclusive creation is atomic on local filesystems, the holder writes its pid into the file for liveness, and a lockfile whose pid is dead is stolen — no daemon, no lease sweeper. The file-CAS + ingest-and-replay behavior (04 §6) is unchanged.

With the lock in place, a one-shot `omg` mutation while `omg sync --watch` runs is safe end-to-end: the mutation writes file + DB under the lock; the watcher then observes a file whose hash equals `current_revision.rendered_hash` and records a no-op (echo suppression is hash-based, so it works cross-process for free).

### 3.3 Freshness: reads are current by default

Without a watcher, the database lags human edits made since the last ingest. A CLI that silently answers from stale state is a trap; one that re-ingests the whole vault per invocation is a different trap. The rule:

> Before executing, a command runs a **freshness sweep** — unless `--stale` is given, a live watcher holds the watch lease (§3.4), or the command manages sync itself (`sync`/`mcp`/`source`/`shell`).

The sweep: walk the repo's `*.md` files, `stat` each, compare `(mtime_ns, size)` against the `file_stats` cache; hash only the changed candidates; ingest non-convergent files as one observed checkpoint (under the writer lock). At the envelope (≤10⁴ docs) the no-change case is a directory walk plus stats — tens of milliseconds.

`file_stats` is a **derived** table (rebuildable by a full re-stat that records only files whose bytes match their live doc — spec/sync §4.3; part of the 02 §4 family), shipped in the schema (`core/store/schema.ts`):

```sql
CREATE TABLE file_stats (
  repo_id  TEXT NOT NULL,
  path     TEXT NOT NULL,
  mtime_ns INTEGER NOT NULL,
  size     INTEGER NOT NULL,
  hash     BLOB NOT NULL,          -- sha256 at last ingest/engine write
  PRIMARY KEY (repo_id, path)
);
```

### 3.4 The watch lease

`omg sync --watch` (and `omg mcp`'s in-process watcher) holds an advisory lock on `<workspace>/.omgbase/watch.lock` for its lifetime — the same O_EXCL lockfile substitution as the writer lock (`sync/watch-lease.ts`). The holder records its pid in the file; liveness is a pid check (read the holder pid, `kill(pid, 0)`), and a lockfile whose holder pid is dead is stolen — no heartbeats, no stale-lease sweeper. Commands use the probe to skip the freshness sweep; `omg status` reports it (`watcher: live` / `watcher: none`).

**Watcher startup order** (spec/sync §5, 1.2; `cmd/sync.ts` `runLocalWatch`, `cmd/mcp.ts`): take the lease → spawn the fs adapter (`openRepoSource`; `$OMGBASE_FS_ADAPTER` overrides the launcher, `sync-plugins.md` §3) → `watch` → wait for the adapter's `{"event":"ready"}` (up to 30 s; a timeout is a dim stderr warning and the host proceeds as if ready) → **then** the priming freshness sweep → then the `watching …` / `watcher live` line. The sweep runs after readiness on purpose: an edit landing before the feed is primed is caught by the sweep, one landing after it by the feed, and one caught by both is an echo. `omg sync --server --watch` (`runFsMirror`) waits for `ready` the same way before its `watching` line.

### 3.5 Semantic staleness

Semantic search from a one-shot process serves whatever vectors exist; hits backed by stale embeddings are flagged (`~` suffix in human output, `stale: true` in JSON) per 05 §6. `omg embed drain` processes the queue on demand; `omg status` shows the queue depth (`embedQueue`: the embeddable blocks whose current `(content_hash, ctx_hash)` has no cached vector — for the `embedding.model` setting when one is named, else for any model — counted from the cache by `staleEmbedCount` without spawning a provider).

## 4. Output contract

1. **stdout is data; stderr is everything else.** Diagnostics, progress, truncation footers, errors — stderr. A piped `omg` never mixes prose into data.
2. **Human format by default**, when stdout is a TTY: aligned columns, an id always paired with a locator or path (`find` prints `_id` beside `locator`, hits `_id` beside `_path` — locators are for eyes, IDs are for follow-ups), checkbox glyphs for tasks, **projected columns for query hits** (a hit is `{ _id, _path, …projection }` — surface 5.0 spells the envelope as the engine's `_id`/`_path`; a `select` turns the `<id>  <path>` list into an aligned table — dim header `_id`, `_path`, then the projected fields in `select` order (a `select _path`/`_id` is the envelope key itself, never a column; a column *named* `id`/`path` — an authored key — is an ordinary projection); strings/numbers verbatim, absent → empty, lists/records as compact JSON clipped at 60 chars with `…`; a query that projects nothing keeps the bare `<id>  <path>` lines; `--json`/`--jsonl` carry `_id`/`_path`, `--ids` the `_id`s), the outline wire format (06 §6) for outlines — the CLI renders the same inline-`b_`-id text the MCP tool returns.
3. **`--json` is the mapped MCP tool's result, verbatim.** The CLI MUST NOT invent shapes: `QueryResult`, `ApplyResult`, `CommitDigest`, conflict objects — same fields as the MCP surface, produced by the same core function (`cat` of a document → `docsRead`; `show` of a document → `{ kind: "document", ...docsRead }`, composed client-side (there is no `read_ref` tool since 3.0); `diff` → `docDiffUnified`; `repos` → `reposList`; `status` → `{ ...reposStatus, sync: syncStatus, watcher, embedQueue }`). One machine-mode rule for every verb (`emitMachine` in `output.ts`): `--jsonl` streams the result's list when it has one, else prints the `--json` document; `--ids` prints the result's id list when it has one, else the `--json` document. No verb falls back to the human rendering in a machine mode. Where a verb has no tool (`init`, `source`, `gc`, `rebuild-index` → `{"rebuilt":"<target>"}`, `doctor`, `config`, `embed`) the CLI shape is documented on its row.
4. **Truncation is loud.** Any truncated result prints a stderr footer: `… truncated; continue with --cursor <c>` — in every mode but `--json`, whose document carries `truncated`/`cursor` itself. Exit code stays 0.
5. **List paging.** List commands accept `-n` (limit) and `--cursor`; a truncated result stays exit 0 and prints the continuation footer (item 4).

## 5. Command catalog

Everything maps onto the 06 tool surface; the correspondence table in §5.10 is the completeness audit. Details follow only where behavior isn't obvious from the mapped tool.

### 5.1 Bootstrap

| Command | Does |
|---|---|
| `omg init [dir]` | Create the workspace (`.omgbase/` + DB) in `dir` (default cwd). Does **not** ingest files — that's a separate consent-gated `omg source add` step, so `init` never absorbs whatever happens to live under cwd (home dir, desktop, …). If inside a git working tree, offers to ignore the DB via the closest `.gitignore` at/above the workspace (creating one at the git root if none), written relative to that file — prompt on TTY, `--yes` for scripts, **never silent** (02 §2). Outside git, nothing to ignore. Also offers to set the embedding provider: if `omgbase-embedder` is installed it offers it (`--yes` accepts); `--embedder <cmd\|url>` sets any provider verbatim; `--no-embedder` skips. If none ends up set, prints install+config guidance. |
| `omg source add <dir> [--repo <slug>] [--name <n>] [-y]` | Point a repo at a filesystem directory (ADR-014): create the repo if needed, register + attach an `<slug>-fs` source, and run the initial sync (`freshnessSweep`). There is no separate `attach`/`ingest`/`load` verb — the initial ingest is the source's first sync. Prompts before ingesting, showing a live file count that grows as the tree is scanned (`248+` while scanning, `248` when done) beside `[y/N]`; Enter = No. `-y` skips the prompt; a non-TTY without `-y` is a usage error (exit 2, `usage: refusing without -y (would ingest files under <abs>)` with a hint) rather than a silent absorption of the tree — or a silent success for a script that forgot the flag. Other subcommands: `list`, `attach <name>` (bind an existing source), `detach`, `rm`. |
| `omg repos` | List repos: slug, root path (derived from the fs source), doc/block counts. `--json` is the `repos` tool's result `{ repos: [{ slug, hasSource }] }` (`reposList`); the counts are `status --json`. An empty workspace prints `no repos attached` on stderr. |

### 5.2 Orient & read

| Command | Does |
|---|---|
| `omg status` | `repos_status` + `sync_status` + watch-lease probe + embedding queue depth. The "where am I" command. `--json` is `{ ...repos_status, sync: sync_status, watcher: "live"\|"none", embedQueue }` — the two tools' results as they are on the wire. |
| `omg ls [glob]` | Live documents: path, block count, last-commit time. The engine pages `docs_list`; `ls` walks every page (local and `--server`) so the terminal listing is always complete. `--json` is the row array `[{ _id, _path, _updated_at, blocks }]`; `--ids` prints the `_id`s (cli 3.0 — before, the paths; `--jsonl` and read `_path` for those). |
| `omg outline <doc\|path> [--depth n] [--skeleton]` | `docs_outline`, frozen wire format. Alias: `omg ol`. (The once-documented `--section`/`--annotate` do not exist; an unknown option is a usage error.) |
| `omg cat <node…\|-> [--resolution raw\|text\|outline\|skeleton\|full]` | Content only, default `raw` — exact bytes, pipe-clean. Several refs (or `-` = refs from stdin) are cat'ed in order like unix `cat`; `--json` is the single object for one ref, an array for many (`--jsonl` one per line): a block's `blocks_read` at the resolution (an `n_` ref: `nodes_block_read`, the same shape), a document's the `docs_read` result. |
| `omg show <node…\|-> [--include history]` | `blocks_read` at `full`: attrs, placement (the row's `parent_id`/`_ordinal`/`_depth`, rendered `parent=<id|—> ordinal=<n> depth=<n>`), open links, last change. The metadata card; `cat` is the bytes. The CLI dispatches on the ref's shape (`b_` → `blocks_read`, `n_` → `nodes_block_read`, a `d_` id or path → `docs_read`; there is no `read_ref` tool since 3.0). A document's card renders its merged properties and open links (`out links` / `backlinks`); its `--json` is `{ kind: "document", ...docs_read }`, composed client-side. Several refs (or `-`) print one card each — the hydrate step of `q … --ids \| show -`. |
| `omg find <text> [-n N] [-1] [-v] [--docs] [--where <predicate>] [--no-semantic]` | `blocks_resolve` — ranked `{ _id, locator, preview, evidence }`. Hybrid (FTS + vector) by default when an embedding provider is configured; `--no-semantic` forces FTS-only; `-v` prints per-hit evidence. `-1` prints the top hit's `_id` alone: `omg cat $(omg find "risks" -1)`; `--ids` the `_id`s. `--docs` is `docs_resolve`: one line per document (`<id>  <path>  <best preview>`, `  (+N more)` when other blocks of it matched), `-n` counting documents; a document is found through its blocks or through its document vector, and `--json`/`-v` say which (`by`, `document`). `--where <predicate>` scopes either form to the documents an OQX predicate holds for, as in `docs { where … }`: `omg find fire --docs --where 'type == "process" and layer == "canon"'`. |

### 5.3 Query

```
omg query <source> [-n N] [--cursor c] [--ids|--json|--jsonl]
omg query -f <file|-> [-n N] [--cursor c]
```

Alias `omg q`. The source is one OQX expression (`docs|blocks|nodes|links [count|exists|none|first|single] { [select …] [where …] [follow …] [order by …] [limit N] [offset N] }` — the collection heads the body, oqx 0.26, with a fixed clause order inside it, ADR-020; the clause form `select … from docs where …` is still accepted but no longer written), passed positionally or read from a file / stdin with `-f` — exactly the body of a ```` ```omg ```` fence, so a query authored in a document runs unchanged (`omg run` evaluates it in place). There are **no** query-shaping flags (`--from`, `--text`, `--semantic`, `--select`, `--order` are gone with the CEL layer, ADR-013): full-text is the `text("…")` predicate, semantic ranking is `order by semantic("…") desc` / `where semantic("…") > 0.6` (needs `embedding.provider`, else `provider_unavailable`), projection is `select`, ordering is `order by`. The connectives are the words `and` / `or` / `not` (`&&` / `||` / `!` are accepted synonyms). Sugar (oqx 0.17): a receiver block without a consumer is `collect` (`docs { type == "substance" }`), a block may lead with a predicate (bare names still project; filter a bare field with `is x`), brackets `x[p]` (first match or absent) / `x[p]!` (exactly one, required) / `x[n]` (positional), postfix `x!` (required), `x is y` / `x is not y` (identity; `x is null` is absence). Inside a row the repository's collections are `^docs` / `^nodes` / `^blocks` / `^links` — the repository is the root row (surface 2.0): one caret per enclosing block, or `0^docs` from any depth, `^_id` the repository id; `refs(field)` resolves the document references a property holds to live rows (`follow refs(before), refs(after)`); every path the CLI prints is `/`-rooted (`_path == "/x.md"`; inputs accept both forms). Human output: one hit per line (`_id  _path`) when nothing is projected, an aligned table (`_id`, `_path`, then the `select` columns in order — `_path` is dropped when `_path` is itself selected; nested lists/records as compact JSON clipped at 60 chars) when it is, the scalar for `count`/`exists`/`none`, bare values for a `values` projection; `--json` is the whole result envelope (`hits`, `truncated`, `cursor`, …). `omg q --help` carries a worked example per feature; `docs/query-language.md` is the reference.

`omg run <locator|path>` — evaluate the ```` ```omg ```` fence at a locator (or the first fence in a doc) and print its results with the same renderer. Strictly read-and-print: fences stay **inert** in the corpus (ADR-011 §8 reservations hold; nothing is projected, nothing is written). This is the fence-authoring loop: edit fence, `omg run`, repeat.

`omg run <path>#<view>` — evaluate a **view** the document declares (a ```` ```oqx view #<view> ```` fence; `docs/query-language.md` §2 "Views") and print its result exactly as `omg query` prints that query, in every output mode. The path may be in either form or a doc id; the text after the last `#` must be a view name (`[A-Za-z_][A-Za-z0-9_-]*`), so every other argument is the ref it always was and `omg run <path>` still runs the first ```` ```omg ```` fence. No such view is `target_missing`; a name the document declares twice is `ambiguous_target` (a query reads those as one list; `run` runs one query). Over MCP no tool is needed: `query` reaches a view through its document.

### 5.4 Graph

| Command | Does |
|---|---|
| `omg links <node> [--in\|--out] [--pred p,p] [--blocks]` | Open links touching the node; default both directions, grouped; doc-grain by default (`doc_edges`), `--blocks` for block-grain — one row per open edge with its source block (`references > d_13 (b_307)`; `_block_id` in `--json`). `--json` is `{ out: [{ _predicate, _doc_id, kind, count, samples? }], in: [...] }` — `_doc_id` the far node (cli 5.0; bare `predicate`/`doc_id` through 4.6, `node`/`block` before 3.0). Backlinks = `omg links <node> --in`. `--jsonl` prints the `{ out, in }` object (it is not a list). |

Traversal is OQX `follow`, not a dedicated `graph` command: `omg q 'docs { _path == "/x.md" follow _out_links { from _dst } }'` walks the outgoing citation graph (the link rows to their destination documents), `follow _in_links { from _doc }` walks backlinks, `follow refs(before), refs(after)` walks the document references a frontmatter key holds, and `follow _children` (a block's children; a section node's child sections) / `follow _subsections` walk structure — all with `$depth`/`$stop`/`$ordinal` metadata and a depth cap of 8 (see 10, OQX `follow`). The structured `graph_traverse`/`graph_path`/`graph_subgraph` API was removed.

There is no `pipeline` command: **the pipeline is the pipe.** `omg q 'docs { _path == "/x.md" follow _out_links { from _dst } }' --ids | omg show -` covers seed → expand → hydrate; in-process `pipeline` remains an MCP-only round-trip optimization.

### 5.5 History

| Command | Does |
|---|---|
| `omg log [--since ts\|24h\|7d] [--cursor n] [--origin api\|observed] [-n N]` | `changes_since`, one digest summary per line (the 06 §3 summary strings were designed for exactly this; a commit that wrote no revision reads `deleted <path>` or `moved <from> → <to>`). Relative `--since` values are resolved to **literal** ISO timestamps client-side before entering the envelope — the query language stays clock-free (10 §3.1); an unparsable `--since` is a usage error. `--ids` prints the commit ids and, when truncated, the footer. |
| `omg hist <node> [-n N]` | `blocks_history` — the biography. |
| `omg diff <doc> [--from r_x] [--to r_y] [--blocks]` | `docs_diff_unified` (`docDiffUnified`, shared with the tool: a unified diff of the two revisions' file texts — what `docs_read_at` returns — so hunk line numbers are file lines; `--json` is `{ _id, _path, from, to, diff }`); with `--blocks` the block-grain `docs_diff` tool's entries (`[{ kind, _id, before?, after? }]`). With no revisions: current vs previous (the "what did the last commit do here" default). An unknown revision is `target_missing`; an archived revision whose segment is not attached is `revision_archived` (below). |
| `omg history plan [--before <ts>] [--policy <json\|@file>]` | (cli 4.6) The retention plan (`spec/store` §7.1): per document the revisions kept / to archive and the logical bytes only they reach, the totals, the effective policy (`history.retention` settings with `--policy` merged over them for the run). `--json` the plan verbatim. |
| `omg history export [--prune] [--dest <dir>] [--before] [--policy] [--dry-run]` | Write ONE new archive segment (default `.omgbase/archives/`) holding the archived revisions' bodies — stdout the path, stderr `wrote segment s_x: n revisions (commits #lo–#hi), <bytes>`; with `--prune`, under the writer lock, squash the store (`squashed … ; swept …`). An unrecorded complete segment whose revisions are still live is finished instead of writing a new one (`finished the unrecorded segment …`). `--dry-run` is `plan`; nothing to archive prints `nothing to archive`. `--json` `{ segment, reused, squashed, gc, totals }`. |
| `omg history attach <file\|dir>` / `detach <segment_id\|path>` / `list` | The segment registry: record a segment (or every segment of a directory that belongs to this repo), forget one, list them with commit range, revisions, bytes and state (`attached`, `missing`, `pending`, `detached`, `stale`). A read at a revision whose segment is not attached is `error[revision_archived]` with `{ rev, archive, path? }`. No MCP tool: an operator's surface (`docs/surface-map.md` exception set). |
| `omg history enable [--provider native\|git] [--branch] [--cadence]` / `disable` / `purge` / `checkpoint` | (cli 5.1–5.5) Capture per repository: the native recorder (the default) or the git history provider — a bare repository at `.omgbase/git` whose commits the checkpoint worker builds from the rows (`spec/store` §5.12); `checkpoint` runs the worker once. |
| `omg history remote set --url <url> [--name] [--branch] [--push off\|on-checkpoint\|periodic] [--fetch off\|periodic\|webhook]` / `remote unset` / `remote status` / `push` / `fetch` / `remote resolve <path> --ours\|--theirs` / `remote reconcile --rebase\|--merge\|--adopt\|--fork` | (cli 5.6, store 17.6 — modular-core Phase 6b) The git provider's remote half: bind a remote (credentials never enter omgbase — git resolves access through the host; nothing is automatic until a policy says so), push the branch and the ids ref (never `--force`; a rejected push is `error[git_remote_diverged]`), fetch (a fast-forward whose tree changes enter the vault as external edits through the filesystem source; a tree-level three-way merge when both sides moved — one merge commit; conflicts keep both versions, the remote's as `<stem>.remote-<sha>.md`, with `git_merge_conflict` raised until each is resolved), and — on a rewritten remote (`git_remote_diverged`, push and fetch paused) — the four explicit remediations. `remote status` reads local refs only. No MCP tool; the catalog's trace is `version.capabilities.history.remote` and the alerts. |

### 5.6 Mutate

`omg apply [-f changeset.json|-] [--reason s] [--actor s]` is the primitive — a changeset document from file or stdin holding exactly one of `ops` (the six kernel ops, 04 §2) or `effects` (the nine public effects of ADR-021 / spec/mutate §11; spec/cli 3.2). With `effects`, `--dry-run --json` prints the frozen plan and `--json` the receipt, and a dry run consumes no ids. `omg execute (-f plan.json | -) [--reason s] [--actor s]` commits a frozen plan exactly (`stale_plan` / `plan_mismatch` / `unsupported_plan_version` render as `error[<code>]`); it has no dry run — the plan is the preview. Both route to the `apply`/`execute` tools under `--server`. Everything below is sugar that expands to one changeset (macros expand server-side, per 04 §3) and shares its behavior: `--dry-run` everywhere, typed conflicts with current truth, `origin.actor` defaulting to `human:$USER` (override `--actor`; MCP-originated writes remain `agent:*`).

| Command | Expands to |
|---|---|
| `omg insert <to> [--at end\|start\|before X\|after X] [--expect parent_children_hash] (-m md \| -f file \| -)` | `insert` (`--expect` is the destination-parent CAS: the parent's direct child ids joined by `,`, sha256 hex) |
| `omg update <block> (-m md \| -f file \| -) [--expect hash]` | `update` (CAS: §5.7) |
| `omg edit <block>` | read → `$EDITOR` on the raw markdown → `update` with the pre-read hash as CAS. The human structural-edit loop for when opening the whole file is the slower path. |
| `omg node set <nodeId> <prop> <value> [--actor s]` / `omg node props <nodeId>` | Surgically set one editable property of a projected node (e.g. a link's target/text, a task's `checked`) via the adapter's registered editor — expands to a single `update` op. The value is every positional after `<prop>` (joined by a space); `--actor` is an option like everywhere else. `node props` lists a node's editable properties (`editablePropsFor`). |
| `omg move <blocks…\|-> --to <parent> [--at …] [--expect parent_children_hash]` | `move` (same destination CAS as `insert`); there is no `--section` form — `sections_move` has no CLI sugar yet |
| `omg rm <blocks…\|->` | `remove` (resurrection pool catches regret) |
| `omg done <blocks…\|-> [--undo]` | `blocks_check` (`--undo` ⇒ `set _attrs.checked = false`, the kernel `update` with `attrs: { checked: false }`). Every target must be a task block; anything else is `type_mismatch` before any op is built. |
| `omg append <block> (-m md \| -f \| -)` | `blocks_append` — into a heading's section or a container's children; a leaf is `block_not_container` |
| `omg retarget <from> <to> [--scope glob] [--apply]` | the `retarget` effect — **plan-by-default**: without `--apply` it plans (`plan { effects: [retarget] }`) and prints, per hit block, the unified diff of the block's raw; `--apply` commits (`links_retarget`, which commits like every tool since 4.0) and prints the receipt confirmation plus the hits. |
| `omg split <block> --at n[,n…]` / `omg merge <blocks…>` | `split` / `merge` (`--at` offsets must be integers — a usage error otherwise) |
| `omg new <path> (-f file \| -)` | `docs_create` — content is complete file bytes, frontmatter included. |
| `omg mv <doc> <new-path> [--no-retarget]` | `docs_move` — the inbound links are rewritten to the new path by default (spec/mutate 1.3) and counted on stderr; `--no-retarget` leaves them as written. Whatever still dangles (frontmatter relations, or everything under `--no-retarget`) is reported (stderr in human mode, `dangling` in `--json`) with the fix that clears it (`omg retarget … --apply` for authored links, `omg meta … --set` for a frontmatter relation). |
| `omg rm --doc <doc>` | `docs_delete` (doc deletion always requires the explicit `--doc`) |
| `omg meta <doc> --set k=v … [--unset k …]` | `docs_set_meta` — surgical frontmatter patch. Values parse as YAML scalars; `--set-json k='…'` for structures. |

The four document verbs honor `--dry-run` like the block verbs: the verb plans its effects (`create`, `move`, `remove`, `set`/`unset frontmatter`), the pre-checks still fire (`doc_missing`, `path_taken`, …), and the plan's per-file diffs are printed (a create `""` → bytes, a delete bytes → `""`, a rename two entries, a meta patch before → after) as unified diffs; nothing is written and no id is consumed (4.0). The verbs and the MCP tools share one set of effect builders; the MCP tools `docs_create`/`docs_move`/`docs_delete`/`docs_set_meta` take `dry_run`.

### 5.7 CAS ergonomics

`update` requires `expect.content_hash` (04 §1). Scripted callers pass `--expect <hash>` pinned from an earlier read — real CAS. Interactive callers omit it: the CLI reads the block, prints `updating <locator>: "<current first line…>"`, and applies with the just-read hash. That is read-then-CAS collapsed into one process — the protection against *concurrent* edits is fully intact; what's waived is protection against edits since a read the caller never made. `omg edit` always pins the hash from the text it opened in the editor, so a mid-edit change by someone else is a clean `stale_expectation` (with current truth printed), never a lost write.

### 5.7a Session (`omg shell`)

`omg shell` is a persistent in-process session (as-built). One workspace/store stays open for the session's lifetime — every command runs in-process, so the per-invocation startup cost is paid once, not per command. Beyond speed it adds **ephemeral typed session bindings** over command results (the interactive analogue of shell pipes): a command's structured library result — the same object `--json` emits — is captured *before* terminal formatting, and becomes addressable.

References all use `@` (OQX owns `$…` for intrinsics like `$depth`/`$leaf`):

| Reference | Resolves to |
|---|---|
| `@1`, `@2`, … | Row *N* (**1-based**, matching the `[1] [2]` display selectors) of the most recent **displayed collection frame**. A command that shows a single thing (a card, bytes) updates `@_` but leaves the frame intact; the next command that emits a collection replaces it. |
| `@_` | The previous command's typed result. |
| `@name` | A named binding. |
| `@name[i]` | Item *i* (1-based) of a bound/collection value. |
| `@name.field`, `@1.field`, `@_[i].field` | A shallow field on the addressed value — one `[i]` then one `.field`, and no deeper; the field is any projected key (`@1._id`, `@t[1]._path` — a query hit's identity, surface 5.0 — or `@1.layer`, an authored key); a leading `$` is admitted for an OQX-named projection (`$depth`). As soon as you want `.where(…).map(…)`, the answer is: **use OQX.** The shell provides storage and dereferencing, not a second query language. |

Bindings are **snapshots**, not live queries: `@open = query '…'` captures the results *now*; using `@open` later does not re-run anything (stored executable queries would be a different concept — aliases/macros — and don't belong in basic bindings).

| Builtin | Does |
|---|---|
| `@name = <command>` | Run the command quietly and bind a snapshot of its typed result. |
| `@name = <@ref>` | Bind a snapshot of an existing reference. |
| `unset <name>` | Drop a binding. |
| `bindings` | List bindings. |
| `<@ref>` (alone) | Inspect a reference; a collection reference becomes the addressable frame. |
| `exit` / `quit` | Leave the shell (Ctrl-D also exits). |

A reference token is substituted into an ordinary command's argv, coerced to the value the command expects where a node is named (an object's `_id`/`_doc_id`/`_block_id`/`node`/`block`/`locator`/`_path`, in that precedence — the row ref reads `_id`, its label `_path`; cli 5.0 dropped the `$id`/`id`/`$path`/`path` tolerance of `REF_KEYS`, while the pre-3.0 envelopes `node`/`block` stay so a remote 2.x server's results still address; a `query`/`run` hit's and an `ls` row's ref is its `_id`, a `find` hit's its `_id`, a `links` row's the far node's `_doc_id`); a bare collection reference is refused with a hint to pick a row with `[i]` — the shell never flattens a collection into one argument.

```
omg> query 'docs { layer == "canon" }'
d_a83f  projects/foo.md
d_194c  projects/bar.md
  2 rows — address with @1..@2
omg> show @1
omg> @canon = query 'docs { layer == "canon" }'
omg> show @canon[1]
omg> query 'nodes { _kind == "md:task" and not checked }'
omg> done @1
```

Scope and lifetime: bindings and numbered selections are **ephemeral session state only** — not persisted into the repository, not part of OQX semantics, not stable across shell processes. Opaque OMG entity identities remain authoritative underneath them. The `ShellSession` runtime is drivable programmatically (`session.exec(line)`), so the same layer can power a future Markdown CLI-session test runner: interactive convenience and replayable testing share one session-binding layer.

Two drive modes: an interactive readline REPL on a TTY, and a **script runner** when stdin is piped (one command per line; `#` comments and blank lines are ignored) — the latter is what a piped test harness or a Markdown session test feeds. As a v1 simplification the numbered selectors are not rendered inline as `[n]` beside each command's own output; instead the shell prints a one-line `N rows — address with @1..@N` hint after a frame-producing command.

`omg shell --prompt <str>` (or the `$OMG_SHELL_PROMPT` env var; the flag wins) makes the piped script runner emit `<str>` (verbatim, no trailing newline) on stdout before reading each line — the prompt a machine driver can treat as the end-of-command signal. This lets a prompt-driven harness (e.g. recital's REPL mode) drive the session interactively, one command at a time, instead of feeding the whole script up front; on a TTY it simply overrides the interactive prompt string. The env form is what lets a bare `omg shell` show its `omg> ` prompt under such a harness (matching the interactive-terminal experience). Without a prompt configured, piped mode stays the batch runner (read all, run every line).

### 5.8 Sync & serve

| Command | Does |
|---|---|
| `omg sync` | One-shot freshness sweep (§3.3), verbose: files ingested, dispositions summary. Idempotent; safe alongside a live watcher (hash-based echo suppression makes double ingest a no-op). |
| `omg sync --watch` | Foreground watcher (checkpoints at quiescence); holds the watch lease. Process supervision is the OS's job (tmux/launchd/systemd) — the CLI does not daemonize in v1. (There is no separate `omg sync --watch` — watching is a mode of `sync`, ADR-014.) |
| `omg sync --server <cmd\|url> [-H "Name: value"]... [--root <dir>] [--out] [--watch]` | The same reconcile, but against a remote engine **over MCP** (the global `--server` flag): connects as an MCP client and drives the coordinator. The value follows the global `--server` rule (`remoteSpec` in `cmd/_remote.ts` → `parseEngineSpec` in `@omgbase/sync`): an `http(s)://…` value is reached over Streamable HTTP (repeatable `-H` headers; a URL is never spawned), anything else is whitespace-split and spawned as a stdio MCP server command. Shares `runFsMirror` with the standalone `omgbase-sync` bin. No local workspace required (the fs dir is the source). |
| `omg mcp [--no-watch]` | MCP server on **stdio**; the host (Claude Code, Cursor, …) owns the process lifetime. Runs an in-process watcher by default so a lone `omg mcp` session is always fresh — auto-disabled when another live lease exists; `--no-watch` forces off. This is the one-line integration: `{"command": "omg", "args": ["mcp", "-C", "/path/to/vault"]}`. Started outside any workspace (the host's cwd is rarely yours) it fails `repo_not_found` with a hint that shows exactly that `-C` form, or `omg init <dir>` + `omg -C <dir> source add .` to create one. |

### 5.9 Admin, maintenance, dev

| Command | Does |
|---|---|
| `omg rebuild-index [--sections\|--edges\|--fts\|--block-changes\|--all]` | 02 §6, spelling kept verbatim; `--all` is the default; a machine mode prints `{"rebuilt":"<target>"}`. (02's `--vec`/`--projections` are not implemented — `omg embed drain` re-embeds; projections rebuild with the rest.) `--block-changes` is an as-built addition to 02's list. `--all` also re-derives every live document's named-fence nodes (`md:view`, `md:named_fence`) from its stored blocks (`spec/graph` §2.4), so documents ingested by an older engine gain them without an edit. |
| `omg gc [--dry-run] [--vacuum]` | Mark-and-sweep; **refuses** unless `gc.enabled` is set in repo settings (02 §7 ships it dark). Since store 14.2 the default sweep also deletes a pre-14.2 database's `same` disposition rows from `dispositions` and `block_changes` — stderr `  swept <b> blobs, <t> tree nodes, <s> same dispositions`, `--json` `sameDispositionsSwept` (cli 4.5). Dry-run counts all three sweeps and deletes nothing; the global `--dry-run` spelling is honored too. `--vacuum` (cli 4.3) runs `VACUUM` after the sweep under the same flag — stderr `  vacuumed, reclaimed <bytes>`, `--json` gains `vacuum: { reclaimable, applied }`; with `--dry-run` it measures (`  would vacuum <bytes>`, `applied: false`). |
| `omg doctor` | Cheap invariant sweep, four checks: per-doc convergence; FTS rows vs live **leaf** blocks (the index holds exactly the live leaves, spec/search §1.1 — counted from the `blocks_fts_docsize` shadow table, since `count(*)` on an external-content FTS5 table answers from `blocks`); dangling `current_rev`; `PRAGMA integrity_check`. Non-zero exit on any violation — CI-able. |
| `omg doctor --size [--json]` | (cli 4.3) The **size report** instead of the checks (spec/store §7 "Size"): what the database is made of — bytes (via SQLite's `dbstat`, indexes counted toward their table, FTS shadow tables folded) and rows per category (`content` · `history` · `search` · `sync`, always in that order) with each category's three biggest tables, the file's bytes/WAL/pages/free pages, what `VACUUM` would reclaim, and (cli 4.6) `archived  <n> revisions in <s> segments, <bytes> on disk`, then deterministic advice (vacuum past 1 MiB and 10 % free; history past 50 %; `same` rows past 25 % of dispositions; the retention policy's plan past 10 % of history — `omg history export --prune`; embeddings past 25 %; else `nothing to reclaim`). Needs no repo; exit 0. `--json` `{ file, categories: [{ name, bytes, share, rows, tables }], same_dispositions, archived, advice }`. A SQLite build without `dbstat` reports row counts only and says so. |
| `omg config [get k \| set k v \| list]` | Read/write `repos.settings` JSON paths (`sync.quiescence_ms`, `embedding.provider`, `query.timeout_ms`, `gc.enabled`, …). `--repo ""` targets the workspace layer, and so does a bare `config` when no repo is selectable (a workspace with none, an ambiguous cwd); an explicit `--repo <unknown>` is `repo_not_found`. An unknown sub-command exits 2 and points at `config --help`. |
| `omg embed [status\|drain]` | Embedding queue depth / process the queue now (requires a configured provider; egress note printed — 05 §6). |

### 5.10 MCP ↔ CLI correspondence (completeness audit)

| MCP tool | CLI |
|---|---|
| `docs_outline` | `outline` |
| `docs_list` / `docs_tree` | `ls` / — (no CLI tree verb yet) |
| `blocks_read` / `blocks_read_many` / `nodes_block_read` | `show` / `cat` (many: stdin IDs; an `n_` ref → `nodes_block_read`) |
| `blocks_resolve` (+ `blocks_search`) | `find` |
| `docs_resolve` | `find --docs` |
| `query` | `query` |
| `pipeline` | shell pipes (`q '… follow _out_links { from _dst } }' --ids \| show -`) |
| traversal (`follow`) | `query`/`q` — OQX `follow` (no dedicated `graph` command) |
| `changes_since` / `blocks_history` / `docs_diff` | `log` / `hist` / `diff --blocks` |
| `apply` | `apply` |
| `blocks_check` / `blocks_append` / `sections_rename` / `sections_move` / `lists_insert_item` / `links_retarget` | `done` / `append` / `update` (heading) / `move --section` / `insert` (list parent) / `retarget` |
| `docs_create` / `docs_delete` / `docs_move` / `docs_set_meta` | `new` / `rm --doc` / `mv` / `meta` |
| `repos` / `repos_status` / `sync_status` | `repos` / `status` / `status` |
| `docs_read` / `docs_diff_unified` | `cat` / `show` (a `d_` id or path; `b_` refs go to `blocks_read`, `n_` refs to `nodes_block_read`) / `diff` |
| — (no tool: an operator's act) | `history plan` / `export` / `attach` / `detach` / `list` (the catalog sees only `revisions.archived` and `revision_archived`) |
| `sync_flush` | `sync` |

## 6. Acceptance traces (CLI analogues of 06 §7; executable, keystroke-budgeted)

**C1 — orient.** `omg outline projects/omgbase.md` — 1 command; wire format with inline block ids.

**C2 — "complete the unchecked deploy tasks under Launch."**
```
omg q 'blocks { _type == "task" and not checked and under_heading("Launch") and text("deploy") }' --ids | omg done -
```
1 line. The pipe is the changeset boundary: `done` receives IDs, builds one atomic changeset.

**C3 — "what changed since yesterday?"** `omg log --since 24h` — 1 command; one digest per line.

**C4 — "which paragraphs depend on this doc?"** `omg q 'blocks { has_edge("depends_on", "d_92aaaaa") or has_edge("references", "d_92aaaaa") }'` — 1 command.

**C5 — "fix that one paragraph."** `omg find "stable identity rationale" -1` → `omg edit b_k7z2p9q` — 2 commands; editor round-trip; CAS pinned automatically.

**C6 — "retarget every link, safely."** `omg retarget /old.md /new.md` (prints plan + diffs) → same `--apply` — 2 commands, safe by default.

**C7 — fence authoring.** Edit an ```` ```omg ```` fence in a doc → `omg run 'hub.md#Launch readiness'` — preview without projection.

These traces become the CLI test suite's fixtures (spawn the built binary against the fixture vault; assert output shape, exit codes, and — for C2/C6 — resulting commits).

## 7. Implementation staging

Two stages, sequential exit gates (07 conventions):

- **CLI-A — read surface + freshness.** Scaffold (`bin` wiring, discovery, global flags, output contract, error rendering), `init/attach/repos/status/ls/outline/cat/show/find/query/log/hist/diff/links/sync`, `file_stats` + freshness sweep, cross-process writer-lock (O_EXCL lockfile) in the library. **Gate:** C1/C3/C4 pass as spawned-binary tests; freshness test (edit file out-of-band → query sees it without a watcher); `--json` shape parity with library types.
- **CLI-B — write surface + serve + admin.** `apply` + all sugar, `edit`, `node`, `run`, `watch`, `mcp`, `rebuild-index/gc/doctor/config/embed`. **Gate:** full C1–C7 suite; concurrent-writer torture (live `omg sync --watch` + one-shot mutations under the writer lock — the 04 §5 scenarios re-run cross-process); `omg mcp` drives the existing Stage-6 trace suite over stdio unchanged.

## 8. Implementation notes

- **No new runtime dependencies.** `node:util` `parseArgs` per command + a small hand-rolled router (a ~20-command CLI does not need commander); `zod` (already present) validates `-f` payloads with the same schemas the MCP server uses. Renderers: reuse `docsOutline`'s text and `diffUnified` verbatim; one `src/cli/render.ts` for columns/color (ANSI by hand, no chalk).
- **Layout:** `src/cli/main.ts` (router) + `src/cli/cmd/<name>.ts`, each command a pure function `(store | workspace, args, io) → exit code` — testable without spawning; the spawn tests cover wiring and the traces.
- **Wiring:** `package.json` gains `"bin": {"omg": "./dist/cli/main.js"}`. The package is `private: true` and unlicensed — distribution is `pnpm link` / local install until licensing is decided; publishing is out of scope here.
- **Shell completions:** generated (static bash/zsh/fish) from the command catalog table, which is data in the router. SHOULD ship with CLI-B.
- **Docs-win rule:** shipping CLI-A updates `data-model.md` §4 (add `file_stats`) and the repo README's quickstart; `mcp-api.md` is untouched (the CLI adds no tools).

## 9. Deferred (not in v1; listed so their absence is a decision)

- **Daemon management** (`omg sync --watch --detach`, PID files, restart) — the OS supervises; ship launchd/systemd snippets in docs instead.
- **Remote/HTTP serving** (`omg serve`: SSE MCP, REST) — arrives with the multi-user server, i.e. with the Postgres dialect trigger (ADR-001), not before.
- **TUI** (`omg ui`) — fzf compositions cover the interactive need for now.
- **`omg run --materialize`** — projections are ADR-011's Stage-8 feature; `run` stays read-and-print until then.
- **Workspace registry** (global `~/.config/omg` listing known workspaces) — discovery-by-walk is enough until someone has three vaults.
