import type { Store } from "../core/store/store.js";
import type { EmbeddingWorker } from "./embeddings.js";
import { drainRepo, type DrainResult } from "./indexer.js";

// Background embed drainer (05 §6; spec/search §2.6 "The host's drain").
// Mutations only ever *queue* embeddable blocks; a stale vector degrades
// semantic search silently until someone runs `omg embed drain`. This closes
// that gap for long-lived hosts (`omg mcp`, `omg watch`): on each
// mutation/checkpoint the host calls schedule(), and a debounced, single-flight
// background drain embeds the misses — WITHOUT blocking the mutation's response
// path. The provider round-trip is genuinely async I/O (an external
// process/endpoint), so awaiting it off the response path keeps the event loop
// responsive; we simply never await it *on* that path. Each pass is one
// `drainRepo` (indexer.ts): the feed watermark decides bootstrap, catch-up or
// rescan.
//
// One drainer serves EVERY repository of the host (search 3.5): `schedule(repo)`
// marks that repository dirty, and a pass drains the dirty repositories one
// after another, never two at once — they share one provider. A repository the
// host says is not eligible (semantic switched off, no provider, another
// provider than the host's) is skipped silently.
//
// A drain that fails — the provider is down — is RETRIED (search 3.5): after 30
// s, then doubling up to 10 min, until one succeeds; a schedule() (a write) or
// a success resets the delay. The failure is reported once per streak, not per
// attempt.

/** The retry backoff of a failed drain (spec/search §2.6): `baseMs` after the first failure, doubling per further failure, capped at `maxMs`. */
export interface DrainRetry { baseMs: number; maxMs: number }

/** 30 s doubling to 10 min. */
export const DRAIN_RETRY: DrainRetry = { baseMs: 30_000, maxMs: 600_000 };

/** The delay before retry number `attempt` (1-based: the first retry waits `baseMs`). */
export function retryDelay(attempt: number, retry: DrainRetry = DRAIN_RETRY): number {
  return Math.min(retry.maxMs, retry.baseMs * 2 ** Math.max(0, Math.min(attempt, 31) - 1));
}

export interface DrainerOptions {
  /** Coalesce a burst of mutations into one drain (default 500ms). */
  debounceMs?: number;
  /** Fired after a drain that embedded ≥1 block or document (progress/log hook). */
  onDrain?: (result: { embedded: number; cached: number; mode: DrainResult["mode"]; repoId: string }) => void;
  /** A drain threw (provider down, etc.) — fired for the FIRST failure of a streak only; the drainer stays alive and retries after `retryInMs`. */
  onError?: (err: unknown, info: { repoId: string; retryInMs: number }) => void;
  /** A drain succeeded after a failure streak of `failures` attempts. */
  onRecover?: (info: { failures: number }) => void;
  /** Whether a repository is drained at all (default: every one). A `false` is a silent skip. */
  eligible?: (repoId: string) => boolean;
  /** The retry backoff (default `DRAIN_RETRY`). */
  retry?: DrainRetry;
}

export class EmbedDrainer {
  private readonly debounceMs: number;
  private readonly retry: DrainRetry;
  private timer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  /** The repositories with work pending, in the order they were first marked. */
  private readonly dirty = new Set<string>();
  private running: Promise<void> | null = null;
  private closed = false;
  /** Failures since the last write or success: what the next delay is computed from. */
  private attempts = 0;
  /** Failures since the last success: the streak the report is made once for. */
  private failures = 0;

  constructor(
    private store: Store,
    private repoId: string,
    private worker: EmbeddingWorker,
    private opts: DrainerOptions = {},
  ) {
    this.debounceMs = opts.debounceMs ?? 500;
    this.retry = opts.retry ?? DRAIN_RETRY;
  }

  /**
   * Mark a repository dirty (default: the one the drainer was built for) and
   * (re)arm the debounce timer. Cheap and synchronous — safe to call from a
   * mutation-tool handler or a watcher checkpoint. Bursts within the debounce
   * window collapse into a single pass. Does no DB work and never throws; the
   * actual embedding happens later, off the caller's path. A pending retry is
   * superseded: a write resets the backoff.
   */
  schedule(repoId: string = this.repoId): void {
    if (this.closed || !this.worker.available) return;
    this.dirty.add(repoId);
    this.attempts = 0;
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.kick();
    }, this.debounceMs);
    // Don't keep the process alive solely for a pending drain (hosts own their
    // own lifetime via the transport/lease).
    this.timer.unref?.();
  }

  /** Cancel any pending debounce and drain now; resolves when the drain (and any
   *  re-run triggered by mutations arriving mid-drain) completes. */
  async flush(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    if (this.closed || !this.worker.available) return;
    this.dirty.add(this.repoId);
    await this.kick();
  }

  /** Cancel the timers and await any in-flight drain; no drains start after. */
  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    await this.running;
  }

  // Single-flight: at most one pass runs at a time. If mutations mark a
  // repository dirty again while a pass is in flight, the loop goes round once
  // more after it, so the last edit is never left unembedded.
  private kick(): Promise<void> {
    if (this.running) return this.running;
    this.running = this.loop().finally(() => { this.running = null; });
    return this.running;
  }

  private async loop(): Promise<void> {
    while (this.dirty.size > 0 && !this.closed) {
      // One repository at a time, in the order they were marked.
      const repoId = this.dirty.values().next().value as string;
      this.dirty.delete(repoId);
      if (this.opts.eligible && !this.opts.eligible(repoId)) continue;
      try {
        const provider = this.worker.provider;
        if (!provider) return;
        const result = await drainRepo(this.store, repoId, this.worker, provider);
        if (this.failures > 0) this.opts.onRecover?.({ failures: this.failures });
        this.failures = 0;
        this.attempts = 0;
        if (result.embedded > 0 || result.docEmbedded > 0 || result.pooled > 0) {
          this.opts.onDrain?.({ embedded: result.embedded + result.docEmbedded, cached: result.cached, mode: result.mode, repoId });
        }
      } catch (err) {
        // Swallow — a provider failure must not crash the host. The repository
        // stays dirty and the pass is retried after the backoff (or at the next
        // schedule(), which resets it); the watermark is where it was.
        this.dirty.add(repoId);
        this.attempts++;
        this.failures++;
        const retryInMs = retryDelay(this.attempts, this.retry);
        if (this.failures === 1) this.opts.onError?.(err, { repoId, retryInMs });
        if (!this.closed) {
          this.retryTimer = setTimeout(() => {
            this.retryTimer = null;
            void this.kick();
          }, retryInMs);
          this.retryTimer.unref?.();
        }
        return;
      }
    }
  }
}
