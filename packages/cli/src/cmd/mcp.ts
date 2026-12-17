import { parseArgs } from "node:util";
import {
  serveStdio, Watcher, WatchLease, watchLeaseLive, freshnessSweep, withWriterLock, awaitReady, WATCH_READY_PATIENCE_MS, EmbedDrainer, EngineError, resolveSettings, indexIdentity, needsDrain, embeddingSettings, semanticSwitchedOff,
  parseToolsProfile, TOOLS_PROFILES, readCapability, historyProviderOf, NATIVE_PROVIDER, runProviderCheckpoint, type SyncSource, type ToolsProfile,
} from "@omgbase/core";
import { createCheckpointScheduler, readGitConfig, type CheckpointScheduler } from "@omgbase/git-adapter";
import type { Command } from "../commands.js";
import type { Cli } from "../context.js";
import { CliUsageError, EngineErrorLike, EXIT_OK, renderHelp } from "../output.js";
import { installSpecSeams, WRITER_LOCK_TIMEOUT_ENV } from "../seams.js";
import { loadEmbedding } from "./_embed.js";
import { openRepoSource } from "./_source.js";
import { hostInfo } from "../build.js";

// `omg mcp [--no-watch]` (11 §5.8) — MCP server on stdio; the host owns the
// process lifetime. Runs an in-process watcher by default so a lone session is
// always fresh, auto-disabled when another live watch lease exists; --no-watch
// forces it off.
//
// CRITICAL: on stdio, stdout is the MCP protocol channel. Nothing may write to
// stdout here — every diagnostic goes to stderr (cli.io.err).

/**
 * Announce the two conformance seams of spec/surface §7.1 on stderr (stdout is
 * the protocol channel). They are installed for every verb at the entry point
 * (`seams.ts`, spec/cli §2.6) — `mcp` only reports them, so a conformance run
 * is visibly not a production one.
 */
function announceSpecSeams(cli: Cli): void {
  const seams = installSpecSeams();
  if (seams.minter) {
    cli.io.err(cli.style.dim("[mcp] spec seam: sequential id minter (OMGBASE_SPEC_MINTER=sequential) — conformance run, not for production"));
  }
  if (seams.clock !== null) {
    cli.io.err(cli.style.dim(`[mcp] spec seam: clock pinned to ${seams.clock} (OMGBASE_SPEC_CLOCK) — conformance run, not for production`));
  }
  if (seams.writerLockTimeoutMs !== null) {
    cli.io.err(cli.style.dim(`[mcp] test seam: writer lock waits ${seams.writerLockTimeoutMs} ms (${WRITER_LOCK_TIMEOUT_ENV}) — not for production`));
  }
}

async function runMcp(cli: Cli, args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    allowPositionals: true,
    options: { "no-watch": { type: "boolean" }, tools: { type: "string" }, help: { type: "boolean" } },
  });
  if (values.help) {
    return renderHelp(cli, {
      name: "mcp",
      summary: "Serve the MCP tool surface on stdio for an MCP host (Claude Code, Cursor, …); the host owns the process lifetime",
      usage: "mcp [-C <workspace-dir>] [--repo <slug>] [--no-watch] [--tools full|minimal]",
      options: [
        ["-C <dir>", "the workspace to serve — a directory at or below one containing .omgbase/ (the host rarely starts you inside it)"],
        ["--repo <slug>", "which repo, when the workspace has several"],
        ["--no-watch", "don't run the in-process file watcher (it is auto-off when another live watcher holds the lease)"],
        ["--tools <profile>", "the catalog profile to serve: full (default — every tool) or minimal (eleven tools: query, query_syntax, docs_read, docs_tree, blocks_resolve, docs_resolve, changes_since, plan, execute, apply, version); overrides the mcp.tools setting"],
      ],
      notes: [`host config: {"command": "${cli.prog}", "args": ["mcp", "-C", "/path/to/notes"]}`],
    });
  }
  // The profile flag is checked before anything is opened: a bad value is the
  // usage error (exit 2) whatever the workspace holds.
  const flagProfile = values.tools === undefined ? undefined : parseToolsProfile(values.tools);
  if (values.tools !== undefined && flagProfile === null) {
    throw new CliUsageError(`--tools must be one of ${TOOLS_PROFILES.join("|")} (got ${JSON.stringify(values.tools)})`);
  }

  announceSpecSeams(cli);

  // The host launches us from its own cwd, so a missing workspace here almost
  // always means the host config lacks `-C <dir>` — say so, rather than the
  // generic "run init" hint (which would create an empty workspace in the wrong place).
  let ws: ReturnType<Cli["workspace"]>;
  try {
    ws = cli.workspace();
  } catch (err) {
    if (err instanceof EngineErrorLike && err.code === "repo_not_found") {
      throw new EngineErrorLike("repo_not_found", err.message, {
        hint: `\`${cli.prog} mcp\` serves one workspace: point it there with -C, e.g. {"command": "${cli.prog}", "args": ["mcp", "-C", "/path/to/notes"]} in the MCP host config — or create one first with \`${cli.prog} init <dir>\` and \`${cli.prog} -C <dir> source add .\``,
      });
    }
    throw err;
  }
  const repo = cli.repo(ws);

  // The catalog profile (spec/surface §4 "Profiles", spec/cli `mcp` 4.2): the
  // flag wins over the workspace's `mcp.tools` setting (repo overrides
  // inherit, as every setting does); an unrecognized setting value is reported
  // and ignored — the server comes up `full`, never silently reduced.
  const settingProfile = (resolveSettings(ws.store, repo.repoId).mcp as { tools?: unknown } | undefined)?.tools;
  let tools: ToolsProfile = "full";
  if (flagProfile !== undefined && flagProfile !== null) tools = flagProfile;
  else if (settingProfile !== undefined) {
    const parsed = parseToolsProfile(settingProfile);
    if (parsed === null) cli.io.err(cli.style.warn(`[mcp] ignoring setting mcp.tools = ${JSON.stringify(settingProfile)} (expected ${TOOLS_PROFILES.join("|")}); serving the full catalog`));
    else tools = parsed;
  }

  // Connect the configured embedder once (if any) so the query tool's
  // `semantic` mode has a vectorizer for the session. Unset ⇒ semantic queries
  // return provider_unavailable. The spawned process lives for the session and
  // is released on shutdown.
  //
  // A CONFIGURED-but-broken embedder must never be mistaken for "no embedder":
  // we don't take the whole server down over it (non-semantic tools work fine),
  // but we complain loudly at startup and make every semantic access fail with a
  // clear `embedder_failed` (see the throwing embedQuery below), so the fault is
  // impossible to miss instead of silently degrading to keyword-only search.
  let embedding: Awaited<ReturnType<typeof loadEmbedding>> = null;
  let embedderError: EngineError | null = null;
  try {
    embedding = await loadEmbedding(ws, repo.repoId);
    if (embedding) cli.io.err(cli.style.dim(`[mcp] semantic query enabled via ${embedding.providerName}`));
  } catch (err) {
    embedderError = err instanceof EngineError && err.code === "embedder_failed" ? err : null;
    if (!embedderError) throw err; // an unexpected failure is still fatal
    const d = (embedderError.data ?? {}) as { provider?: string; reason?: string };
    cli.io.err(cli.style.err("[mcp] ✖ EMBEDDER NONFUNCTIONAL — semantic search + auto-embed disabled"));
    cli.io.err(cli.style.err(`      provider: ${d.provider ?? "?"}`));
    cli.io.err(cli.style.err(`      reason:   ${d.reason ?? embedderError.message}`));
    cli.io.err(cli.style.err("      semantic queries will fail with capability_unavailable (state unavailable) until this is fixed."));
  }

  // Keep embeddings timely: a background drainer embeds blocks touched by a
  // mutation (or a watcher checkpoint) without blocking the tool's response.
  // Only meaningful when a provider is configured.
  // One drainer for EVERY repository the server serves (each tool takes a
  // `repo`; spec/search §2.6 "The host's drain"): the repositories share this
  // host's one provider and are drained one after another. A repository whose
  // semantic row is switched off, or whose effective `embedding.provider` is
  // unset or another provider than the host's, is skipped silently — its
  // vectors are another configuration's to keep.
  const hostProvider = embedding?.providerName;
  const drainable = (repoId: string): boolean =>
    !semanticSwitchedOff(ws.store.db, repoId) && embeddingSettings(resolveSettings(ws.store, repoId)).provider === hostProvider;
  const slugOf = (repoId: string): string => ws.repos().find((r) => r.repoId === repoId)?.slug ?? repoId;
  const drainer = embedding
    ? new EmbedDrainer(ws.store, repo.repoId, embedding.worker, {
        eligible: drainable,
        onDrain: ({ embedded }) => cli.io.err(cli.style.dim(`[mcp] embedded ${embedded} block(s)`)),
        // Once per failure streak; the drainer retries by itself (30 s doubling to 10 min; a write resets it).
        onError: (err, { repoId, retryInMs }) => cli.io.err(cli.style.dim(`[mcp] embed drain failed (${slugOf(repoId)}): ${String(err)} — retrying in ${Math.round(retryInMs / 1000)}s, then with a doubling delay up to 10 min`)),
        onRecover: ({ failures }) => cli.io.err(cli.style.dim(`[mcp] embed drain recovered after ${failures} failed attempt(s)`)),
      })
    : null;

  // The git history provider's cadence (spec/store §5.12 "Cadence", 17.6 —
  // Phase 6b): the mutation hook below also runs the checkpoint worker — under
  // `every` synchronously after each successful write (the git history is
  // complete without `omg sync`), under `{ debounce_ms }` once, `debounce_ms`
  // after the last mutation (a burst folds into one commit). The worker runs
  // under the workspace writer lock (re-entrant when the hook fires inside a
  // locked tool call); the watcher's checkpoints notify it too.
  const historyRow = readCapability(ws.store.db, repo.repoId, "history");
  const gitHistory = historyRow !== null && historyRow.state === "enabled" && historyProviderOf(historyRow) !== NATIVE_PROVIDER;
  const scheduler: CheckpointScheduler | null = gitHistory
    ? createCheckpointScheduler({
        cadence: readGitConfig({ ...historyRow.config, provider: historyProviderOf(historyRow) }).cadence,
        run: () => { withWriterLock(ws.omgbaseDir, () => runProviderCheckpoint(ws.store, repo.repoId)); },
        onError: (err: unknown) => cli.io.err(cli.style.dim(`[mcp] git checkpoint failed: ${String(err)}`)),
      })
    : null;
  if (scheduler) {
    const cadence = readGitConfig({ ...historyRow!.config, provider: historyProviderOf(historyRow) }).cadence;
    cli.io.err(cli.style.dim(`[mcp] git checkpoint on mutation: ${cadence === "every" ? "every write" : `${cadence.debounce_ms} ms after the last write`}`));
  }

  // Decide whether to run the in-process watcher. Off if --no-watch, or if a
  // live watcher already holds the lease (another `omg watch`/`omg mcp`).
  const leaseHeld = watchLeaseLive(ws.omgbaseDir);
  const wantWatch = !values["no-watch"] && !leaseHeld;

  let lease: WatchLease | null = null;
  let watcher: Watcher | null = null;
  let source: SyncSource | null = null;

  if (wantWatch) {
    lease = WatchLease.tryAcquire(ws.omgbaseDir);
    if (lease) {
      // spec/sync §5 order: open the source (the external fs-adapter process —
      // chokidar lives there, not in-engine), `watch`, wait for `ready` (bounded),
      // THEN the priming sweep, then report live. An edit landing before the feed
      // is primed is caught by the sweep, one after it by the feed.
      source = await openRepoSource(ws.store, repo);
      if (source) {
        // Every checkpoint and the priming sweep run under the workspace writer
        // lock (spec/sync §7), as the Rust watcher's do: a verb in another
        // process waits for the ingest instead of racing its file-CAS.
        watcher = new Watcher(ws.store, repo.repoId, source, {
          omgbaseDir: ws.omgbaseDir,
          onCheckpoint: (r) => {
            if (r.ingested.length > 0 || r.deleted.length > 0) {
              cli.io.err(cli.style.dim(`[watch] batch: +${r.ingested.length} -${r.deleted.length}`));
              // A file change the watcher ingested may also need (re-)embedding — and a git checkpoint.
              drainer?.schedule();
              scheduler?.notify();
            }
          },
          onError: (err) => cli.io.err(cli.style.dim(`[watch] error: ${String(err)}`)),
        });
        await watcher.start();
        if (!(await awaitReady(watcher.ready(), WATCH_READY_PATIENCE_MS))) {
          cli.io.err(cli.style.dim(`[watch] the fs adapter did not report ready within ${WATCH_READY_PATIENCE_MS / 1000}s — proceeding as if ready`));
        }
        const root = repo.rootPath;
        if (root) withWriterLock(ws.omgbaseDir, () => freshnessSweep(ws.store, repo.repoId, root)); // prime: anything that landed before the feed was ready
        cli.io.err(cli.style.dim(`[mcp] serving ${repo.slug} on stdio · watcher live`));
      } else {
        cli.io.err(cli.style.dim(`[mcp] serving ${repo.slug} on stdio · sourceless (no watch)`));
      }
    } else {
      // Lost the race for the lease; another watcher is live — serve without one.
      cli.io.err(cli.style.dim(`[mcp] serving ${repo.slug} on stdio · watcher elsewhere`));
    }
  } else {
    const why = values["no-watch"] ? "watcher off (--no-watch)" : "watcher elsewhere";
    cli.io.err(cli.style.dim(`[mcp] serving ${repo.slug} on stdio · ${why}`));
  }

  if (drainer) cli.io.err(cli.style.dim(`[mcp] auto-embed on mutation enabled`));
  // A repository whose index is not current when the server opens it — never
  // drained, built under another identity (a model switch, or an engine whose
  // eligibility rule moved), or behind the head — is drained now, in the
  // background: a backfill must not wait for an unrelated write (spec/search
  // §2.6). A current index costs this one watermark read.
  // Every repository of the workspace, not only the bound one: the selected
  // repository first, then the others in slug order. A repository created
  // while the server runs is not in this list — it is drained from its first
  // write through this server on (the mutation hook names the repository).
  if (drainer && embedding) {
    const identity = indexIdentity(embedding.provider);
    const repos = ws.repos();
    for (const r of [...repos.filter((x) => x.repoId === repo.repoId), ...repos.filter((x) => x.repoId !== repo.repoId)]) {
      if (!drainable(r.repoId) || !needsDrain(ws.store, r.repoId, identity)) continue;
      cli.io.err(cli.style.dim(`[mcp] semantic index of ${r.slug} not current — draining in the background`));
      drainer.schedule(r.repoId);
    }
  }
  if (tools !== "full") cli.io.err(cli.style.dim(`[mcp] tools profile: ${tools}`));

  // The query surface's `embedQuery`: a live vectorizer when the embedder loaded.
  // When it is configured-but-broken the server gets the host's REPORT instead
  // (`semanticUnavailable`): every semantic path then fails loudly with
  // `capability_unavailable { semantic, unavailable }` (retriable) naming the
  // provider and the reason, and `version` reports the state — not the
  // misleading `provider_unavailable`, which the server emits only when no
  // provider is configured at all. `const` captures satisfy closure narrowing
  // over the `let`-bound state above.
  const loaded = embedding;
  const failed = embedderError;
  const embedQuery = loaded
    ? async (text: string) => ({ model: loaded.provider.model, vec: await loaded.worker.embedQuery(text) })
    : undefined;
  const failedReport = failed ? (failed.data ?? {}) as { provider?: string; reason?: string } : null;
  const semanticUnavailable = failedReport ? { provider: failedReport.provider ?? "?", reason: failedReport.reason ?? failed!.message } : undefined;

  // The workspace dir makes every write tool take the writer lock for its whole
  // call (spec/sync §7) — `omg` verbs, the Rust `omgbase mcp` and the watcher
  // all lock the same file, so the server must too.
  const handle = await serveStdio({
    store: ws.store,
    repoId: repo.repoId,
    omgbaseDir: ws.omgbaseDir,
    ...(repo.rootPath ? { rootPath: repo.rootPath } : {}),
    ...(drainer || scheduler ? { onMutation: (repoId: string) => { drainer?.schedule(repoId); scheduler?.notify(); } } : {}),
    ...(embedQuery ? { embedQuery } : {}),
    ...(loaded ? { embedProvider: loaded.providerName } : {}),
    ...(semanticUnavailable ? { semanticUnavailable } : {}),
    // The `version` tool's view of this binary (spec/surface §4).
    host: hostInfo(),
    tools,
  });

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (watcher) await watcher.stop();
    if (source) await source.close();
    lease?.release();
    // Drain any pending embeds before killing the provider process. flush()
    // runs a debounced-but-not-yet-fired drain; close() then awaits in-flight.
    if (drainer) { try { await drainer.flush(); } catch { /* reported via onError */ } await drainer.close(); }
    // A debounced git checkpoint still pending runs now (its error is reported, never thrown).
    if (scheduler) { scheduler.flush(); scheduler.close(); }
    if (embedding) await embedding.close();
    await handle.close();
    ws.close();
  };

  // Host-owned lifetime: end on client disconnect or a signal. The in-process
  // watcher keeps the event loop alive, so we can't rely on the loop draining —
  // exit explicitly once cleanup completes. Three end triggers: the transport's
  // onclose (handle.closed), stdin EOF, and SIGINT/SIGTERM.
  const finish = (): void => {
    void shutdown().finally(() => process.exit(0));
  };
  process.once("SIGINT", finish);
  process.once("SIGTERM", finish);
  process.stdin.once("end", finish);
  process.stdin.once("close", finish);
  handle.closed.then(finish, finish);

  await handle.closed;
  return EXIT_OK;
}

export const cmdMcp: Command = {
  name: "mcp",
  summary: "Serve the MCP tool surface on stdio",
  run: (cli, a) => runMcp(cli, a),
};
