//! The per-invocation context every verb receives (`spec/cli` §2.1, §3.7):
//! the global flags, the resolved cwd, the invoked program name, the IO and
//! style, the seams; and the lazily opened engine — workspace discovery
//! (walk up for `.omgbase/`), repo selection (`spec/sync` §1), one store
//! connection that becomes the [`Surface`] every verb calls tools on, the
//! embedding provider when a verb wants `semantic()`.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use omgbase_search::{EmbeddingProvider, EmbeddingSettings, create_external_provider};
use omgbase_store::Store;
use omgbase_surface::Surface;
use omgbase_sync::workspace::{OMGBASE_DIR, find_root};
use omgbase_sync::{
    EngineSpec, McpEngineClient, RealFileSystem, RepoRow, WatchLease, WriterLock, freshness_sweep,
    parse_engine_spec, with_writer_lock,
};
use serde_json::{Value as Json, json};

use super::argv::Globals;
use super::output::{CliError, Io, Result};
use super::render::Style;
use super::seams::{MinterSource, Seams, discover_semantic, open_store_at, stamp};

/// Commands that run without a workspace (§3.7).
pub const NO_WORKSPACE_OK: &[&str] = &["init", "help", "version"];
/// Commands that manage sync themselves — no freshness sweep (§3.7).
pub const SKIP_FRESHNESS: &[&str] = &["sync", "mcp", "init", "source", "help", "version", "shell"];
/// Commands that accept `--server` (§2.3).
pub const REMOTE_OK: &[&str] = &[
    "sync", "query", "outline", "hist", "cat", "ls", "diff", "find", "log", "new", "mv", "meta",
    "rm", "update", "retarget", "apply", "execute", "insert", "move", "split", "merge", "done",
    "append", "node", "shell", "version",
];

/// An open workspace's paths.
#[derive(Clone, Debug)]
pub struct WsInfo {
    pub root: PathBuf,
    pub omgbase_dir: PathBuf,
    pub db_path: PathBuf,
}

/// The engine behind the verbs: a store until a repo is selected, then the
/// surface over it.
enum Engine {
    Closed,
    Store(Box<Store>),
    Surface(Box<Surface>),
}

/// The context.
pub struct Cli {
    pub flags: Globals,
    pub io: Io,
    pub style: Style,
    /// The cwd after `-C`, resolved (`path.resolve` semantics: absolute,
    /// normalized, symlinks kept).
    pub cwd: PathBuf,
    /// The name the binary was invoked as (`omg` or `omgbase`).
    pub prog: String,
    pub seams: Seams,
    pub minters: MinterSource,
    ws: Option<WsInfo>,
    engine: Engine,
    repo: Option<RepoRow>,
    /// The `--server` engine, connected on first use (§2.3).
    remote: Option<McpEngineClient>,
    /// The remote engine's catalog (`tools/list`, once per connection): a
    /// profiled server (`mcp --tools minimal`) lists a subset, and a sugar
    /// verb falls back to `apply` for a tool it does not list (§2.3, cli 4.2).
    remote_tools: Option<BTreeSet<String>>,
    /// The shell's typed-result sink is armed (`spec/cli` §7). See [`Cli::capture`].
    pub capturing: bool,
    /// The shell wants the `N rows — address with @1..@N` hint printed at
    /// capture time (a displayed line; off for the quiet `@name = …` runs).
    pub announce_frame: bool,
    captured: Option<Json>,
}

/// Node's `path.resolve` for one segment against `base`.
pub fn resolve_path(base: &Path, p: &str) -> PathBuf {
    let joined = if p.starts_with('/') {
        p.to_owned()
    } else {
        format!("{}/{p}", base.to_string_lossy())
    };
    let mut parts: Vec<&str> = Vec::new();
    for seg in joined.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            s => parts.push(s),
        }
    }
    if parts.is_empty() {
        PathBuf::from("/")
    } else {
        PathBuf::from(format!("/{}", parts.join("/")))
    }
}

impl Cli {
    pub fn new(flags: Globals, prog: &str, seams: Seams) -> Self {
        let io = Io;
        let process_cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/"));
        let cwd = match &flags.directory {
            Some(d) => resolve_path(&process_cwd, d),
            None => process_cwd,
        };
        let style = Style::detect(flags.no_color, io.stdout_tty());
        let minters = MinterSource::from_seams(&seams);
        Self {
            flags,
            io,
            style,
            cwd,
            prog: prog.to_owned(),
            seams,
            minters,
            ws: None,
            engine: Engine::Closed,
            repo: None,
            remote: None,
            remote_tools: None,
            capturing: false,
            announce_frame: false,
            captured: None,
        }
    }

    // ---- the shell's capture hook (`spec/cli` §7) -----------------------------------
    //
    // The reference's `cli.capture?.(value)`: a verb hands the shell its
    // *typed* result — the same document `--json` prints, before any
    // rendering — so it can become `@_`, the numbered frame, or a binding.
    // Contract for every verb that produces a result the shell can address:
    //
    //   * call `cli.capture(&value)` exactly once, with the `--json` document
    //     (`query`: the scalar for count/exists/none, the `values` list, else
    //     the whole result; `cat`: the content string for a document, the
    //     `blocks_read` object for a block, a list of those for several refs;
    //     `show`: the card payload or a list of them; `ls`: the rows; `find`:
    //     the hits; `links`: `{ out, in }`; the block mutators: the
    //     `ApplyResult` — its `results[*].ids` become the frame);
    //   * call it *before* rendering and only on the success path — a failing
    //     command must bind nothing;
    //   * verbs the spec lists as **not captured** (`log`, `hist`, `outline`,
    //     `diff`, `status`, `repos`, `sync`, the admin verbs) never call it.
    //
    // In a one-shot run `capturing` is false and the call is a no-op (the
    // value is not even cloned); the shell arms it for the session and takes
    // the value after each line with [`Cli::take_captured`]. The frame hint
    // (`  N rows — address with @1..@N`, stderr) prints *here*, at capture
    // time, so it lands before the verb's own notices exactly as the
    // reference's sink does (`1 row …` precedes `ok committed …`).

    /// Record a verb's typed result for the shell (a no-op unless the shell
    /// armed `capturing`).
    pub fn capture(&mut self, value: &Json) {
        if !self.capturing {
            return;
        }
        if self.announce_frame
            && let Some(rows) = super::shell::refs::derive_rows(value)
        {
            let n = rows.len();
            if n > 0 {
                let noun = if n == 1 { "row" } else { "rows" };
                self.io.err(
                    &self
                        .style
                        .dim(&format!("  {n} {noun} — address with @1..@{n}")),
                );
            }
        }
        self.captured = Some(value.clone());
    }

    /// The result captured since the last take, if any (the shell calls this
    /// once per line).
    pub fn take_captured(&mut self) -> Option<Json> {
        self.captured.take()
    }

    /// Forget the selected repo so the next `repo()` re-runs the selection
    /// (the shell, when a line names a different `--repo`). A surface already
    /// bound to the old repo is dropped and the store re-opened at the same
    /// database (the process-wide minter keeps its counters).
    pub fn reselect_repo(&mut self) -> Result<()> {
        self.repo = None;
        if matches!(self.engine, Engine::Surface(_))
            && let Some(ws) = self.ws.clone()
        {
            self.engine = Engine::Closed;
            self.open_at(ws.root)?;
        }
        Ok(())
    }

    /// Not the human mode.
    pub fn machine(&self) -> bool {
        self.flags.machine()
    }

    /// "Now": the pinned clock, else the wall clock.
    pub fn now(&self) -> String {
        stamp(self.seams.clock.as_ref())
    }

    /// "Now" in milliseconds since the epoch.
    pub fn now_ms(&self) -> i64 {
        omgbase_store::time::parse_ms(&self.now()).unwrap_or(0)
    }

    /// The `repo_not_found` of a missing workspace (§2.1).
    pub fn no_workspace_error(&self) -> CliError {
        CliError::engine_hint(
            "repo_not_found",
            format!(
                "no omgbase workspace found at or above {}",
                self.cwd.display()
            ),
            format!(
                "run `{p} init` to create one here, or `{p} -C <dir> …` to run inside an existing workspace",
                p = self.prog
            ),
        )
    }

    /// Discover and open the workspace (walk up from the cwd for `.omgbase/`).
    pub fn workspace(&mut self) -> Result<WsInfo> {
        if let Some(ws) = &self.ws {
            return Ok(ws.clone());
        }
        let Some(root) = find_root(&self.cwd) else {
            return Err(self.no_workspace_error());
        };
        self.open_at(root)
    }

    /// Open the workspace rooted exactly at `root` (`mcp --workspace`, `init`).
    pub fn open_at(&mut self, root: PathBuf) -> Result<WsInfo> {
        let omgbase_dir = root.join(OMGBASE_DIR);
        let db_path = omgbase_dir.join(omgbase_sync::workspace::DB_FILE);
        std::fs::create_dir_all(&omgbase_dir)?;
        let store = open_store_at(&db_path, &self.minters, &self.now())
            .map_err(|e| CliError::engine("error", e))?;
        let ws = WsInfo {
            root,
            omgbase_dir,
            db_path,
        };
        self.ws = Some(ws.clone());
        self.engine = Engine::Store(Box::new(store));
        Ok(ws)
    }

    /// Is a store open — the workspace's connection not yet closed by a verb
    /// that owns its own session (`sync --watch`, [`Cli::close`])?
    #[must_use]
    pub fn engine_open(&self) -> bool {
        !matches!(self.engine, Engine::Closed)
    }

    /// The store (the workspace's connection, wherever it lives now).
    pub fn store(&mut self) -> Result<&Store> {
        self.workspace()?;
        Ok(match &self.engine {
            Engine::Store(s) => s,
            Engine::Surface(s) => s.store(),
            Engine::Closed => unreachable!("workspace() opened the store"),
        })
    }

    pub fn store_mut(&mut self) -> Result<&mut Store> {
        self.workspace()?;
        Ok(match &mut self.engine {
            Engine::Store(s) => s,
            Engine::Surface(s) => s.store_mut(),
            Engine::Closed => unreachable!("workspace() opened the store"),
        })
    }

    /// The workspace's repos with derived roots, by slug.
    pub fn repos(&mut self) -> Result<Vec<RepoRow>> {
        let store = self.store()?;
        Ok(omgbase_sync::workspace::list_repos(store)?)
    }

    /// Select the repo (`spec/sync` §1) honoring `--repo`; cached.
    pub fn repo(&mut self) -> Result<RepoRow> {
        if let Some(r) = &self.repo {
            return Ok(r.clone());
        }
        let repos = self.repos()?;
        let cwd = self.cwd.to_string_lossy().into_owned();
        let selected = omgbase_sync::select_repo(&repos, &cwd, self.flags.repo.as_deref())
            .map_err(|s| {
                CliError::engine_data(s.error, s.message, json!({ "candidates": s.candidates }))
            })?
            .clone();
        self.repo = Some(selected.clone());
        Ok(selected)
    }

    /// The repo's `embedding.*` settings when a provider is named.
    pub fn embedding_settings(&mut self, repo_id: &str) -> Result<Option<EmbeddingSettings>> {
        super::seams::embedding_settings(self.store()?, repo_id)
            .map_err(|e| CliError::engine("error", e))
    }

    /// Capability discovery for the selected repo (Phase 2,
    /// [`discover_semantic`]): the `embedding.*` settings the semantic
    /// capability's state derives from (`enabled` iff a provider is named).
    /// Every semantic path — `embed`, `status`, the surface — reads them
    /// through here.
    pub fn discover_semantic(&mut self) -> Result<Option<EmbeddingSettings>> {
        let repo = self.repo()?;
        let store = self.store()?;
        discover_semantic(store, &repo.repo_id).map_err(|e| CliError::engine("error", e))
    }

    /// Whether the effective settings name an embedding provider.
    pub fn has_provider(&mut self) -> Result<bool> {
        let repo = self.repo()?;
        Ok(self.embedding_settings(&repo.repo_id)?.is_some())
    }

    /// The configured provider, spawned; `None` when none is configured;
    /// `embedder_failed` with `{ provider, reason }` when it cannot start.
    fn load_provider(&mut self, repo_id: &str) -> Result<Option<Box<dyn EmbeddingProvider>>> {
        let Some(cfg) = self.embedding_settings(repo_id)? else {
            return Ok(None);
        };
        // The row switched off by `omg embed disable` while the provider stays
        // configured (`spec/store` §5.10, Phase 4b): nothing is spawned — an
        // opportunistic caller (`find`) is FTS-only, an explicit one (`query`
        // with `semantic()`) is refused by the surface's gate with the fix.
        if self.store()?.semantic_switched_off(repo_id)? {
            return Ok(None);
        }
        match create_external_provider(&cfg) {
            Ok(Some(p)) => Ok(Some(p)),
            Ok(None) => Ok(None),
            Err(e) => Err(CliError::engine_data(
                "embedder_failed",
                format!("embedding provider failed to start: {e}"),
                json!({ "provider": cfg.provider, "reason": e.to_string() }),
            )),
        }
    }

    /// The surface over the selected repo. `semantic` loads the configured
    /// embedding provider (once; the first call decides) so `resolve` and
    /// `semantic()` can rank by meaning.
    pub fn surface(&mut self, semantic: bool) -> Result<&mut Surface> {
        let repo = self.repo()?;
        if matches!(self.engine, Engine::Store(_)) {
            let provider = if semantic {
                self.load_provider(&repo.repo_id)?
            } else {
                None
            };
            // The provider's name is a settings read, and settings are read
            // through the store: it must happen BEFORE the store is moved
            // out of the engine below (reading it after — the engine
            // `Closed` for those few lines — panicked on every `find` with a
            // provider configured).
            let name = if provider.is_some() {
                self.embedding_settings(&repo.repo_id)?
                    .and_then(|c| c.provider)
            } else {
                None
            };
            let Engine::Store(store) = std::mem::replace(&mut self.engine, Engine::Closed) else {
                unreachable!("checked above");
            };
            let mut surface = Surface::new(*store, &repo.repo_id, provider);
            if let Some(n) = name {
                surface = surface.with_provider_name(&n);
            }
            if let Some(ts) = self.seams.clock.clone() {
                surface = surface.with_clock(move || ts.clone());
            }
            self.engine = Engine::Surface(Box::new(surface));
        }
        match &mut self.engine {
            Engine::Surface(s) => Ok(s),
            _ => unreachable!("built above"),
        }
    }

    /// Call one catalog tool on the selected repo — locally on the surface,
    /// or, with `--server`, on the remote engine (§2.3): the same tool, the
    /// identically shaped result, so a verb renders either without knowing.
    pub fn call(&mut self, tool: &str, args: Json) -> Result<Json> {
        self.call_with(tool, args, false)
    }

    /// [`Cli::call`] with the local surface loading the embedding provider
    /// when `semantic` (`find`, a `semantic(...)` query). Remotely the
    /// server's own provider decides, as the reference's `resolve`/`query`
    /// remote branches leave it to the engine.
    ///
    /// This is the one seam every local verb's tool call passes, so it is
    /// where the workspace writer lock (`spec/sync` §7) is taken: a tool
    /// that can commit ([`Surface::is_write_tool`]; `dry_run` counts) runs
    /// under `writer.lock` for exactly its duration, as `omgbase mcp` runs
    /// it at its tool boundary and the reference CLI runs its own writes —
    /// so a verb never interleaves with a watcher checkpoint or a server's
    /// write on the same workspace. Reads never touch the lock. Remotely
    /// nothing is locked here: the engine serving `--server` locks its own
    /// workspace, and this process has none open. A lock held past the
    /// timeout is `WriterLockTimeout`, which renders as the catch-all
    /// engine error (`spec/surface` §9), exit 1, like any tool error.
    pub fn call_with(&mut self, tool: &str, args: Json, semantic: bool) -> Result<Json> {
        if self.remote_mode() {
            return self.remote_call(tool, args);
        }
        // Build the surface (and spawn a provider, when asked) before the
        // lock, so the window held is the tool's work and nothing else.
        self.surface(semantic)?;
        let lock = if Surface::is_write_tool(tool) {
            let ws = self.workspace()?;
            Some(WriterLock::acquire(
                &ws.omgbase_dir,
                self.seams.lock_options(),
            )?)
        } else {
            None
        };
        let out = self.surface(semantic)?.call_result(tool, &args);
        drop(lock);
        Ok(out?)
    }

    /// Run a write tool keeping the Plan it committed (`spec/cli` §4, the
    /// Receipt confirmation): locally [`Surface::call_result_with_plan`]
    /// under the writer lock, as [`Cli::call`] runs the tool — `(result,
    /// plan?)`, the plan's `preview.results[].ids` realized through the
    /// receipt's `new_ids` being the ids the confirmation prints; remotely
    /// the tool alone (`(result, None)`: the engine keeps its plan, so the
    /// confirmation prints every id the plan minted).
    pub fn call_with_plan(&mut self, tool: &str, args: Json) -> Result<(Json, Option<Json>)> {
        if self.remote_mode() {
            return Ok((self.remote_call(tool, args)?, None));
        }
        self.surface(false)?;
        let ws = self.workspace()?;
        let lock = WriterLock::acquire(&ws.omgbase_dir, self.seams.lock_options())?;
        let out = self.surface(false)?.call_result_with_plan(tool, &args);
        drop(lock);
        Ok(out?)
    }

    /// A write verb's `--dry-run` (`spec/cli` §3.6, cli 4.0): the Plan the
    /// tool would commit — locally [`Surface::preview_call`] under the writer
    /// lock (the tool's own ref resolution and checks run; nothing is written,
    /// no id minted); remotely the `plan` tool over `effects`, the effects the
    /// verb builds from its refs as given (an id names its row, anything else
    /// a document path — the engine resolves), since no tool takes `dry_run`.
    pub fn preview(&mut self, tool: &str, args: Json, effects: Json) -> Result<Json> {
        if self.remote_mode() {
            // (surface 4.5) `plan` returns `preview.diffs` only on request;
            // the dry run prints them.
            return self.remote_call("plan", json!({ "effects": effects, "diffs": true }));
        }
        self.surface(false)?;
        let ws = self.workspace()?;
        let lock = WriterLock::acquire(&ws.omgbase_dir, self.seams.lock_options())?;
        let out = self.surface(false)?.preview_call(tool, &args);
        drop(lock);
        Ok(out?)
    }

    /// `--server` was given: the verb must never open the local workspace —
    /// refs go to the tool unresolved and the engine resolves them (§2.3).
    pub fn remote_mode(&self) -> bool {
        self.flags.server.is_some()
    }

    // ---- remote mode (`spec/cli` §2.3; the reference's `_remote.ts`) --------------------

    /// The `--server` value (+ `-H` headers) as an engine spec: an http(s)
    /// URL is reached over Streamable HTTP with the headers attached;
    /// anything else is whitespace-split and spawned over stdio. Usage
    /// errors (exit 2): `-H` with a command, a header without a colon.
    /// Pure — nothing is connected here.
    pub fn remote_spec(&self) -> Result<EngineSpec> {
        let raw = self.flags.server.as_deref().unwrap_or("").trim();
        let mut headers: Vec<(String, String)> = Vec::new();
        for h in &self.flags.headers {
            let Some((name, value)) = h.split_once(':').filter(|(n, _)| !n.trim().is_empty())
            else {
                return Err(CliError::usage(format!(
                    "invalid header {} — expected \"Name: value\"",
                    super::output::js_string(h)
                )));
            };
            headers.push((name.trim().to_owned(), value.trim().to_owned()));
        }
        if !headers.is_empty() && !omgbase_sync::mcp_client::is_http_url(raw) {
            return Err(CliError::usage(
                "-H/--header only applies to an http(s) --server url",
            ));
        }
        if raw.is_empty() {
            return Err(CliError::usage(
                "--server requires a command to spawn (e.g. --server \"omg mcp -C /vault\") or an http(s) URL",
            ));
        }
        parse_engine_spec(raw, &headers).map_err(|e| CliError::usage(e.to_string()))
    }

    /// The process's remote engine, connected on first use (spawning the
    /// command or opening the HTTP session) and reused across a `shell`
    /// session. A connection that cannot be made is `remote_unavailable`.
    pub fn remote(&mut self) -> Result<&mut McpEngineClient> {
        if self.remote.is_none() {
            let spec = self.remote_spec()?;
            let client = McpEngineClient::connect(&spec).map_err(|e| {
                CliError::engine_hint(
                    "remote_unavailable",
                    format!("cannot reach the --server engine: {e}"),
                    "an http(s) url is connected over Streamable HTTP; anything else is spawned as a stdio MCP server command (e.g. --server \"omg mcp -C /vault\")",
                )
            })?;
            self.remote = Some(client);
        }
        Ok(self.remote.as_mut().expect("connected above"))
    }

    /// Whether the remote engine lists `tool` (`tools/list`, asked once per
    /// connection and remembered): a server under the minimal profile
    /// (`spec/surface` §4 "Profiles") lists eleven tools, none of the sugar
    /// writers.
    pub fn remote_has_tool(&mut self, tool: &str) -> Result<bool> {
        if self.remote_tools.is_none() {
            let listed = self
                .remote()?
                .list_tools()
                .map_err(|e| CliError::engine("remote_unavailable", e.to_string()))?;
            self.remote_tools = Some(
                listed
                    .iter()
                    .filter_map(|t| t.get("name").and_then(Json::as_str))
                    .map(str::to_owned)
                    .collect(),
            );
        }
        Ok(self
            .remote_tools
            .as_ref()
            .is_some_and(|tools| tools.contains(tool)))
    }

    /// A sugar write over `--server` (§2.3, cli 4.2): the mirroring tool
    /// when the engine lists it — the same call as before, its refs resolved
    /// server-side; else `apply { effects, reason }` over the effects the verb
    /// builds locally with the shared builders (the closure a remote dry run
    /// already uses), so every write verb works against a server under the
    /// minimal profile. The reason is the verb's own `reason` argument when
    /// the tool takes one, else the tool's name. The one thing that profile
    /// loses is the server-side locator resolution: a `#` locator among the
    /// verb's `refs` would reach the engine as a document path, so it is
    /// refused here as a usage error (the reference's `remoteSugar`).
    pub fn remote_sugar(
        &mut self,
        tool: &str,
        args: Json,
        refs: &[String],
        effects: impl FnOnce(&mut Cli) -> Result<Json>,
    ) -> Result<Json> {
        if self.remote_has_tool(tool)? {
            return self.remote_call(tool, args);
        }
        if let Some(locator) = refs.iter().find(|r| is_locator(r)) {
            return Err(CliError::usage(format!(
                "{} is a locator, and this server does not list {tool} (a minimal tools profile) — refs are not resolved server-side there; pass a block or document id instead",
                super::output::js_string(locator)
            )));
        }
        let reason = args
            .get("reason")
            .and_then(Json::as_str)
            .map_or_else(|| tool.to_owned(), str::to_owned);
        let effects = effects(self)?;
        self.remote_call("apply", json!({ "effects": effects, "reason": reason }))
    }

    /// Call a tool on the remote engine, threading the global `--repo`
    /// slug. A tool error comes back as the engine error its envelope
    /// spells (`{ error, message, data? }`), rendered like a local one.
    pub fn remote_call(&mut self, tool: &str, args: Json) -> Result<Json> {
        let mut args = match args {
            Json::Object(m) => m,
            _ => serde_json::Map::new(),
        };
        if let Some(repo) = &self.flags.repo {
            args.insert("repo".to_owned(), json!(repo));
        }
        let res = self
            .remote()?
            .call_tool(tool, Json::Object(args))
            .map_err(|e| CliError::engine("remote_unavailable", e.to_string()))?;
        if !res.is_error {
            return Ok(res.body);
        }
        let body = res.body;
        let code = body
            .get("error")
            .and_then(Json::as_str)
            .unwrap_or("error")
            .to_owned();
        let message = body
            .get("message")
            .and_then(Json::as_str)
            .map_or_else(|| body.to_string(), str::to_owned);
        Err(CliError::Engine {
            code,
            message,
            hint: None,
            data: body.get("data").cloned(),
        })
    }

    /// §3.7: the freshness sweep before a command — the workspace opened, the
    /// repo selected (a failing selection is swallowed), one sweep over its
    /// root unless a live watcher holds the lease.
    ///
    /// The sweep is a checkpoint ingest, so it runs under the workspace
    /// writer lock (`spec/sync` §7, as the watcher's priming sweep does) —
    /// taken here and **released before the verb runs**, so the verb's own
    /// write ([`Cli::call_with`]) takes the lock afresh, sequentially; the
    /// lock is not re-entrant and nothing nests. A lock held past the
    /// timeout fails the command before its verb, as any sweep error does.
    pub fn freshness(&mut self) -> Result<()> {
        let ws = self.workspace()?;
        if WatchLease::live(&ws.omgbase_dir) {
            return Ok(());
        }
        let repo = match self.repo() {
            Ok(r) => r,
            Err(CliError::Engine { code, .. }) if code == "repo_not_found" => return Ok(()),
            Err(e) => return Err(e),
        };
        if let Some(root) = repo.root_path.as_deref() {
            let now = self.now();
            let lock = self.seams.lock_options();
            let store = self.store_mut()?;
            with_writer_lock(&ws.omgbase_dir, lock, || {
                freshness_sweep(
                    store,
                    &repo.repo_id,
                    &RealFileSystem,
                    Path::new(root),
                    &now,
                    &omgbase_store::Config::default(),
                )
            })?;
        }
        Ok(())
    }

    /// Close the engine (drops the connection and any provider child) and
    /// the remote session, if one was opened.
    pub fn close(&mut self) {
        self.engine = Engine::Closed;
        self.remote_tools = None;
        if let Some(mut remote) = self.remote.take() {
            let _ = remote.close();
        }
    }
}

/// A `#` locator (`path#type[n]`, `#^anchor`): a ref only a server with the
/// sugar tools resolves (the reference's `isLocator`).
fn is_locator(r: &str) -> bool {
    r.contains('#') && !omgbase_store::is_id_ref(r, "b") && !omgbase_store::is_id_ref(r, "d")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_locator_is_a_hash_ref_that_is_not_an_id() {
        assert!(is_locator("a.md#Tasks"));
        assert!(is_locator("a.md#b_1"));
        assert!(is_locator("#^anchor"));
        assert!(!is_locator("a.md"));
        assert!(!is_locator("b_1"));
        assert!(!is_locator("d_7"));
        assert!(!is_locator("/projects/x.md"));
    }
}
