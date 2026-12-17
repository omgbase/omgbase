//! The background embed drainer (`spec/search` §2.6; the reference's
//! `EmbedDrainer`). Mutations only ever *queue* embeddable blocks; a
//! long-lived host closes the gap by scheduling a drain after every write
//! and every watcher checkpoint. `schedule()` is a channel send — cheap,
//! never blocking the tool's response path. One thread owns the work: it
//! debounces a burst of schedules into one drain (500 ms), is single-flight
//! by construction, re-runs once more when a schedule arrived mid-drain (so
//! the last edit is never left unembedded), and swallows drain errors onto
//! stderr (a provider hiccup must not take the host down; the next schedule
//! retries). `flush` runs a final drain synchronously (shutdown).
//!
//! One drainer serves EVERY repository of the host (`spec/search` 3.5):
//! `schedule_repo` marks one dirty, and a pass drains the dirty repositories
//! one after another, never two at once — they share the provider. A failed
//! drain is retried by the thread itself: after [`Backoff::base`], then
//! doubling up to [`Backoff::cap`] (30 s to 10 min), until one succeeds; a
//! schedule (a write) or a success resets the delay, and the failure is
//! logged once per streak, not per attempt.
//!
//! The thread builds its own store connection (a `Store` is not `Send`) but
//! shares the process's **one** embedding provider with the query path, as
//! the reference shares one `embedding.worker` between `semantic()` and its
//! `EmbedDrainer`: a [`SharedProvider`] is a cloneable handle over the
//! provider, locked only around each `embed` batch — a `semantic()` query
//! that lands mid-drain waits for one batch at most, never for the drain.

use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, TryRecvError, channel};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use omgbase_search::EmbeddingProvider;

/// One embedding provider process, shared by every thread that embeds: the
/// surface (`semantic()`, `resolve`) and the drain thread each hold a clone.
/// The identity (`model`/`dim`/`max_input_tokens`) is read once at
/// construction so it is served without the lock; `embed` takes the lock
/// for the duration of one batch and releases it — the granularity a
/// waiting query pays for. The provider (and its child process) drops with
/// the last clone.
#[derive(Clone)]
pub struct SharedProvider {
    model: String,
    dim: usize,
    max_input_tokens: Option<u32>,
    inner: Arc<Mutex<Box<dyn EmbeddingProvider + Send>>>,
}

impl SharedProvider {
    /// Wrap a provider (built once) for sharing.
    pub fn new(provider: Box<dyn EmbeddingProvider + Send>) -> Self {
        Self {
            model: provider.model().to_owned(),
            dim: provider.dim(),
            max_input_tokens: provider.max_input_tokens(),
            inner: Arc::new(Mutex::new(provider)),
        }
    }

    /// How many handles share the provider (tests, diagnostics).
    #[must_use]
    pub fn handles(&self) -> usize {
        Arc::strong_count(&self.inner)
    }
}

impl std::fmt::Debug for SharedProvider {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SharedProvider")
            .field("model", &self.model)
            .field("dim", &self.dim)
            .field("handles", &self.handles())
            .finish_non_exhaustive()
    }
}

impl EmbeddingProvider for SharedProvider {
    fn model(&self) -> &str {
        &self.model
    }

    fn dim(&self) -> usize {
        self.dim
    }

    fn max_input_tokens(&self) -> Option<u32> {
        self.max_input_tokens
    }

    /// One batch under the lock. A poisoned lock (a provider panicked
    /// mid-batch on another thread) is taken anyway: the provider's own
    /// state decides whether the next request works.
    fn embed(&self, texts: &[String]) -> omgbase_search::Result<Vec<Vec<f32>>> {
        let guard = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        guard.embed(texts)
    }
}

/// The debounce the reference uses.
pub const DEBOUNCE: Duration = Duration::from_millis(500);

/// What one drain did (the reference's `onDrain` payload).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DrainReport {
    /// Block vectors plus whole-document vectors computed.
    pub embedded: usize,
    /// Document vectors pooled from cached block vectors (no provider call).
    pub pooled: usize,
}

impl DrainReport {
    /// Whether the drain produced anything worth logging.
    #[must_use]
    pub fn did_work(&self) -> bool {
        self.embedded > 0 || self.pooled > 0
    }
}

/// The retry backoff of a failed drain (`spec/search` §2.6): `base` after
/// the first failure, doubling per further failure, capped at `cap`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Backoff {
    pub base: Duration,
    pub cap: Duration,
}

/// 30 s doubling to 10 min.
pub const BACKOFF: Backoff = Backoff {
    base: Duration::from_secs(30),
    cap: Duration::from_secs(600),
};

impl Backoff {
    /// The delay before retry number `attempt` (1-based: the first retry
    /// waits `base`).
    #[must_use]
    pub fn delay(&self, attempt: u32) -> Duration {
        let doublings = attempt.saturating_sub(1).min(31);
        self.base
            .checked_mul(1u32 << doublings)
            .map_or(self.cap, |d| d.min(self.cap))
    }
}

/// The messages a drainer thread receives.
pub enum Msg {
    /// Mark a repository dirty — `None` is the host's own, the one the
    /// drainer was started for — and (re)arm the debounce.
    Schedule(Option<String>),
    /// Drain now (the host's own repository is marked dirty, pending or not
    /// — the reference's `flush`), then acknowledge.
    Flush(Sender<()>),
    /// Stop after the current drain, if any.
    Close,
}

/// A cheap, cloneable scheduling handle.
#[derive(Clone)]
pub struct DrainHandle(Sender<Msg>);

impl DrainHandle {
    /// Mark the host's own repository dirty; the thread drains after the
    /// debounce. Never blocks, never fails (a closed drainer ignores it).
    pub fn schedule(&self) {
        let _ = self.0.send(Msg::Schedule(None));
    }

    /// Mark the repository `repo_id` dirty (a write to it, or its index
    /// found stale at startup).
    pub fn schedule_repo(&self, repo_id: &str) {
        let _ = self.0.send(Msg::Schedule(Some(repo_id.to_owned())));
    }
}

/// One drain of one repository (`None`: the host's own): `Ok(report)`, or the
/// error to log. A repository the host does not drain (semantic switched
/// off, no provider) answers `Ok` with an empty report.
pub type DrainFn = Box<dyn FnMut(Option<&str>) -> Result<DrainReport, String>>;

/// The thread and its channel.
pub struct Drainer {
    tx: Sender<Msg>,
    thread: Option<JoinHandle<()>>,
}

impl Drainer {
    /// Start the thread. `init` runs *on the thread* and builds the drain
    /// closure (opening the store connection there; the provider handle it
    /// captures is the host's shared one); when it fails the thread logs
    /// once and idles, acknowledging flushes, so a broken store is never
    /// fatal.
    pub fn spawn<I>(debounce: Duration, init: I) -> Self
    where
        I: FnOnce() -> Result<DrainFn, String> + Send + 'static,
    {
        Self::spawn_with(debounce, BACKOFF, init)
    }

    /// [`Drainer::spawn`] under another retry backoff.
    pub fn spawn_with<I>(debounce: Duration, backoff: Backoff, init: I) -> Self
    where
        I: FnOnce() -> Result<DrainFn, String> + Send + 'static,
    {
        let (tx, rx) = channel();
        let thread = std::thread::Builder::new()
            .name("omgbase-embed-drain".to_owned())
            .spawn(move || {
                let mut log = |line: String| eprintln!("{line}");
                match init() {
                    Ok(mut drain) => run_loop(&rx, debounce, backoff, &mut *drain, &mut log),
                    Err(e) => {
                        log(format!("[mcp] embed drain disabled: {e}"));
                        idle(&rx);
                    }
                }
            })
            .expect("spawn the embed drain thread");
        Self {
            tx,
            thread: Some(thread),
        }
    }

    #[must_use]
    pub fn handle(&self) -> DrainHandle {
        DrainHandle(self.tx.clone())
    }

    /// Drain now and wait for it (and for any re-run a mid-drain schedule
    /// triggered) to finish.
    pub fn flush(&self) {
        let (ack_tx, ack_rx) = channel();
        if self.tx.send(Msg::Flush(ack_tx)).is_ok() {
            let _ = ack_rx.recv();
        }
    }

    /// Stop the thread (no drains start after this) and join it.
    pub fn close(mut self) {
        let _ = self.tx.send(Msg::Close);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

impl Drop for Drainer {
    fn drop(&mut self) {
        let _ = self.tx.send(Msg::Close);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

/// A disabled drainer's thread: acknowledge flushes until closed.
fn idle(rx: &Receiver<Msg>) {
    while let Ok(msg) = rx.recv() {
        match msg {
            Msg::Schedule(_) => {}
            Msg::Flush(ack) => {
                let _ = ack.send(());
            }
            Msg::Close => return,
        }
    }
}

/// What the loop remembers between passes.
struct State {
    /// The repositories with work pending, in the order they were first
    /// marked (`None`: the host's own).
    dirty: Vec<Option<String>>,
    /// Failures since the last write or success: what the next retry delay
    /// is computed from.
    attempts: u32,
    /// Failures since the last success: the streak the log line is written
    /// once for.
    failures: u32,
    /// When the pending retry fires.
    retry_at: Option<Instant>,
}

impl State {
    fn mark(&mut self, repo: Option<String>) {
        if !self.dirty.contains(&repo) {
            self.dirty.push(repo);
        }
    }
}

/// The debounce / single-flight / retry loop, separated from the thread for
/// tests: runs until `Close` or the channel closes.
pub fn run_loop(
    rx: &Receiver<Msg>,
    debounce: Duration,
    backoff: Backoff,
    drain: &mut dyn FnMut(Option<&str>) -> Result<DrainReport, String>,
    log: &mut dyn FnMut(String),
) {
    let mut state = State {
        dirty: Vec::new(),
        attempts: 0,
        failures: 0,
        retry_at: None,
    };
    let mut deadline: Option<Instant> = None;
    loop {
        // The next wake-up: the debounce or the pending retry, whichever is
        // first.
        let wake = match (deadline, state.retry_at) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        };
        let msg = match wake {
            Some(at) => match rx.recv_timeout(at.saturating_duration_since(Instant::now())) {
                Ok(m) => Some(m),
                Err(RecvTimeoutError::Timeout) => None,
                Err(RecvTimeoutError::Disconnected) => return,
            },
            None => match rx.recv() {
                Ok(m) => Some(m),
                Err(_) => return,
            },
        };
        match msg {
            Some(Msg::Schedule(repo)) => {
                // A write: the backoff starts over and the pending retry is
                // superseded by the debounce.
                state.mark(repo);
                state.attempts = 0;
                state.retry_at = None;
                deadline = Some(Instant::now() + debounce);
            }
            Some(Msg::Flush(ack)) => {
                deadline = None;
                state.retry_at = None;
                state.mark(None);
                if run_until_clean(rx, &mut state, backoff, drain, log, vec![ack]) {
                    return;
                }
            }
            Some(Msg::Close) => return,
            None => {
                // The debounce elapsed, or the retry is due.
                deadline = None;
                state.retry_at = None;
                if run_until_clean(rx, &mut state, backoff, drain, log, Vec::new()) {
                    return;
                }
            }
        }
    }
}

/// Drain while dirty, one repository at a time in the order they were
/// marked; after each drain absorb the messages that arrived meanwhile (a
/// `Schedule` re-dirties; a `Flush` is acknowledged once the loop settles; a
/// `Close` ends the thread after this drain). On a drain error the pass
/// stops: the repository stays dirty and a retry is armed after the backoff
/// — logged for the first failure of a streak only. Returns whether `Close`
/// arrived.
fn run_until_clean(
    rx: &Receiver<Msg>,
    state: &mut State,
    backoff: Backoff,
    drain: &mut dyn FnMut(Option<&str>) -> Result<DrainReport, String>,
    log: &mut dyn FnMut(String),
    mut acks: Vec<Sender<()>>,
) -> bool {
    let mut closed = false;
    while !state.dirty.is_empty() && !closed {
        let repo = state.dirty.remove(0);
        match drain(repo.as_deref()) {
            Ok(report) => {
                if state.failures > 0 {
                    log(format!(
                        "[mcp] embed drain recovered after {} failed attempt(s)",
                        state.failures
                    ));
                }
                state.failures = 0;
                state.attempts = 0;
                if report.did_work() {
                    log(format!("[mcp] embedded {} block(s)", report.embedded));
                }
            }
            Err(e) => {
                state.dirty.insert(0, repo);
                state.attempts += 1;
                state.failures += 1;
                let delay = backoff.delay(state.attempts);
                if state.failures == 1 {
                    log(format!(
                        "[mcp] embed drain failed: {e} — retrying in {}s, then with a doubling delay up to {}",
                        delay.as_secs(),
                        human_cap(backoff.cap)
                    ));
                }
                state.retry_at = Some(Instant::now() + delay);
                break;
            }
        }
        loop {
            match rx.try_recv() {
                Ok(Msg::Schedule(repo)) => state.mark(repo),
                Ok(Msg::Flush(ack)) => {
                    state.mark(None);
                    acks.push(ack);
                }
                Ok(Msg::Close) => closed = true,
                Err(TryRecvError::Empty | TryRecvError::Disconnected) => break,
            }
        }
    }
    for ack in acks {
        let _ = ack.send(());
    }
    closed
}

/// The cap as the log line says it: whole minutes when it is, else seconds.
fn human_cap(cap: Duration) -> String {
    if cap.as_secs() >= 60 && cap.as_secs().is_multiple_of(60) {
        format!("{} min", cap.as_secs() / 60)
    } else {
        format!("{}s", cap.as_secs())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const FAST: Duration = Duration::from_millis(40);

    /// A fake provider that counts how often it is "spawned" and how many
    /// `embed` calls overlap (the shared handle must keep that at one).
    #[derive(Default)]
    struct Counting {
        spawned: Arc<AtomicUsize>,
        calls: Arc<AtomicUsize>,
        in_flight: Arc<AtomicUsize>,
        max_in_flight: Arc<AtomicUsize>,
    }

    impl Counting {
        fn spawn(&self) -> Box<dyn EmbeddingProvider + Send> {
            self.spawned.fetch_add(1, Ordering::SeqCst);
            Box::new(Counting {
                spawned: Arc::clone(&self.spawned),
                calls: Arc::clone(&self.calls),
                in_flight: Arc::clone(&self.in_flight),
                max_in_flight: Arc::clone(&self.max_in_flight),
            })
        }
    }

    impl EmbeddingProvider for Counting {
        fn model(&self) -> &str {
            "counting-2"
        }

        fn dim(&self) -> usize {
            2
        }

        fn max_input_tokens(&self) -> Option<u32> {
            Some(16)
        }

        fn embed(&self, texts: &[String]) -> omgbase_search::Result<Vec<Vec<f32>>> {
            let now = self.in_flight.fetch_add(1, Ordering::SeqCst) + 1;
            self.max_in_flight.fetch_max(now, Ordering::SeqCst);
            // Long enough for the other thread's call to arrive meanwhile.
            std::thread::sleep(Duration::from_millis(2));
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.in_flight.fetch_sub(1, Ordering::SeqCst);
            Ok(texts.iter().map(|_| vec![1.0, 0.0]).collect())
        }
    }

    #[test]
    fn two_handles_share_one_provider_and_serialize_its_calls() {
        let counting = Counting::default();
        let shared = SharedProvider::new(counting.spawn());
        assert_eq!(
            (shared.model(), shared.dim(), shared.max_input_tokens()),
            ("counting-2", 2, Some(16)),
            "the identity is the provider's, served without the lock"
        );
        // The surface's handle and the drain thread's handle.
        let query_path = shared.clone();
        let drain_path = shared.clone();
        assert_eq!(shared.handles(), 3);
        let drain = std::thread::spawn(move || {
            for _ in 0..20 {
                let batch = vec!["a".to_owned(), "b".to_owned()];
                assert_eq!(drain_path.embed(&batch).unwrap().len(), 2);
            }
        });
        for _ in 0..20 {
            assert_eq!(query_path.embed_query("q").unwrap(), vec![1.0, 0.0]);
        }
        drain.join().unwrap();
        assert_eq!(counting.spawned.load(Ordering::SeqCst), 1, "one provider");
        assert_eq!(counting.calls.load(Ordering::SeqCst), 40);
        assert_eq!(
            counting.max_in_flight.load(Ordering::SeqCst),
            1,
            "calls from the two handles never overlap"
        );
        drop(query_path);
        assert_eq!(
            shared.handles(),
            1,
            "the drain thread's clone went with its thread, the query path's with the surface"
        );
    }

    struct Harness {
        tx: Sender<Msg>,
        calls: Arc<AtomicUsize>,
        log: Arc<Mutex<Vec<String>>>,
        thread: Option<JoinHandle<()>>,
    }

    impl Harness {
        /// A loop over a fake drain: `on_call(n)` decides the nth call's
        /// outcome and may schedule mid-drain through the cloned sender.
        fn start<F>(on_call: F) -> Self
        where
            F: Fn(usize, &Sender<Msg>) -> Result<DrainReport, String> + Send + 'static,
        {
            Self::start_with(BACKOFF, move |n, _repo, tx| on_call(n, tx))
        }

        /// The same under another backoff, the drain told which repository.
        fn start_with<F>(backoff: Backoff, on_call: F) -> Self
        where
            F: Fn(usize, Option<&str>, &Sender<Msg>) -> Result<DrainReport, String>
                + Send
                + 'static,
        {
            let (tx, rx) = channel();
            let calls = Arc::new(AtomicUsize::new(0));
            let log = Arc::new(Mutex::new(Vec::new()));
            let (c, l, t) = (Arc::clone(&calls), Arc::clone(&log), tx.clone());
            let thread = std::thread::spawn(move || {
                let mut drain = move |repo: Option<&str>| {
                    let n = c.fetch_add(1, Ordering::SeqCst);
                    // Simulate provider latency so a mid-drain schedule can land.
                    std::thread::sleep(Duration::from_millis(15));
                    on_call(n, repo, &t)
                };
                let mut log = move |line: String| l.lock().unwrap().push(line);
                run_loop(&rx, FAST, backoff, &mut drain, &mut log);
            });
            Self {
                tx,
                calls,
                log,
                thread: Some(thread),
            }
        }

        fn schedule(&self) {
            self.tx.send(Msg::Schedule(None)).unwrap();
        }

        fn schedule_repo(&self, repo: &str) {
            self.tx.send(Msg::Schedule(Some(repo.to_owned()))).unwrap();
        }

        fn flush(&self) {
            let (ack, rx) = channel();
            self.tx.send(Msg::Flush(ack)).unwrap();
            rx.recv().unwrap();
        }

        fn calls(&self) -> usize {
            self.calls.load(Ordering::SeqCst)
        }

        fn close(mut self) -> Vec<String> {
            self.tx.send(Msg::Close).unwrap();
            self.thread.take().unwrap().join().unwrap();
            self.log.lock().unwrap().clone()
        }
    }

    fn ok(embedded: usize) -> Result<DrainReport, String> {
        Ok(DrainReport {
            embedded,
            pooled: 0,
        })
    }

    #[test]
    fn a_burst_of_schedules_is_one_debounced_drain() {
        let h = Harness::start(|_, _| ok(3));
        for _ in 0..5 {
            h.schedule();
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(h.calls(), 0, "nothing runs before the debounce elapses");
        std::thread::sleep(FAST * 3);
        assert_eq!(h.calls(), 1);
        let log = h.close();
        assert_eq!(log, ["[mcp] embedded 3 block(s)"]);
    }

    #[test]
    fn a_schedule_during_a_drain_reruns_once_without_debounce() {
        let h = Harness::start(|n, tx| {
            if n == 0 {
                // A mutation lands while the first drain is in flight.
                tx.send(Msg::Schedule(None)).unwrap();
            }
            ok(if n == 0 { 1 } else { 0 })
        });
        h.schedule();
        std::thread::sleep(FAST + Duration::from_millis(60));
        assert_eq!(h.calls(), 2, "one re-run, then clean");
        std::thread::sleep(FAST * 2);
        assert_eq!(h.calls(), 2, "no third pass without a new schedule");
        let log = h.close();
        assert_eq!(
            log,
            ["[mcp] embedded 1 block(s)"],
            "a clean pass logs nothing"
        );
    }

    #[test]
    fn flush_drains_now_and_waits() {
        let h = Harness::start(|_, _| ok(0));
        h.flush();
        assert_eq!(h.calls(), 1, "flush always drains, dirty or not");
        h.schedule();
        h.flush();
        assert_eq!(
            h.calls(),
            2,
            "the pending debounce collapses into the flush"
        );
        std::thread::sleep(FAST * 2);
        assert_eq!(h.calls(), 2);
        assert!(h.close().is_empty());
    }

    #[test]
    fn a_failing_drain_is_logged_and_retried_on_the_next_schedule() {
        let h = Harness::start(|n, _| {
            if n == 0 {
                Err("provider down".into())
            } else {
                ok(2)
            }
        });
        h.schedule();
        std::thread::sleep(FAST * 3);
        assert_eq!(h.calls(), 1);
        h.schedule();
        std::thread::sleep(FAST * 3);
        assert_eq!(h.calls(), 2);
        let log = h.close();
        assert_eq!(
            log,
            [
                "[mcp] embed drain failed: provider down — retrying in 30s, then with a doubling delay up to 10 min",
                "[mcp] embed drain recovered after 1 failed attempt(s)",
                "[mcp] embedded 2 block(s)"
            ]
        );
    }

    /// `spec/search` §2.6 (3.5): 30 s doubling to a 10 min cap.
    #[test]
    fn the_backoff_doubles_from_thirty_seconds_to_ten_minutes() {
        let secs: Vec<u64> = [1, 2, 3, 4, 5, 6, 7, 40, u32::MAX]
            .into_iter()
            .map(|n| BACKOFF.delay(n).as_secs())
            .collect();
        assert_eq!(secs, [30, 60, 120, 240, 480, 600, 600, 600, 600]);
        assert_eq!(BACKOFF.delay(0), Duration::from_secs(30));
    }

    /// 3.5: every scheduled repository is drained, one after another, in the
    /// order they were marked; a repeat is one entry; `flush` adds the
    /// host's own.
    #[test]
    fn every_scheduled_repository_is_drained_in_turn() {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let s = Arc::clone(&seen);
        let h = Harness::start_with(BACKOFF, move |_, repo, _| {
            s.lock().unwrap().push(repo.map(str::to_owned));
            ok(0)
        });
        h.schedule_repo("rp_b");
        h.schedule_repo("rp_c");
        h.schedule_repo("rp_b");
        h.flush();
        assert_eq!(
            *seen.lock().unwrap(),
            [Some("rp_b".to_owned()), Some("rp_c".to_owned()), None]
        );
        assert!(h.close().is_empty());
    }

    /// 3.5: a failed drain is retried by the loop itself — no schedule in
    /// between — and the streak is logged once. The backoff is a millisecond
    /// here; the test waits on the drain's own signal, never on a sleep.
    #[test]
    fn a_failing_drain_is_retried_by_itself_and_logged_once_per_streak() {
        let fast = Backoff {
            base: Duration::from_millis(1),
            cap: Duration::from_millis(4),
        };
        let (done_tx, done_rx) = channel::<usize>();
        let done_tx = Mutex::new(done_tx);
        let h = Harness::start_with(fast, move |n, repo, _| {
            assert_eq!(
                repo,
                Some("rp_b"),
                "the failed repository is the one retried"
            );
            let _ = done_tx.lock().unwrap().send(n);
            // Four failures, then the provider is back.
            if n < 4 {
                Err("provider down".into())
            } else {
                ok(2)
            }
        });
        h.schedule_repo("rp_b");
        // Calls 0..=4 arrive without any further schedule.
        for want in 0..=4 {
            let got = done_rx
                .recv_timeout(Duration::from_secs(20))
                .expect("the loop retries by itself");
            assert_eq!(got, want);
        }
        let log = h.close();
        assert_eq!(
            log,
            [
                "[mcp] embed drain failed: provider down — retrying in 0s, then with a doubling delay up to 0s",
                "[mcp] embed drain recovered after 4 failed attempt(s)",
                "[mcp] embedded 2 block(s)"
            ],
            "one line for the streak, one for the recovery"
        );
        assert!(
            done_rx.try_recv().is_err(),
            "nothing is retried after a success"
        );
    }

    /// 3.5: a write resets the backoff — under an hour-long backoff the
    /// retry would never fire in this test, yet the schedule drains again
    /// after the debounce.
    #[test]
    fn a_schedule_supersedes_the_pending_retry() {
        let slow = Backoff {
            base: Duration::from_secs(3600),
            cap: Duration::from_secs(3600),
        };
        let (done_tx, done_rx) = channel::<usize>();
        let done_tx = Mutex::new(done_tx);
        let h = Harness::start_with(slow, move |n, _, _| {
            let _ = done_tx.lock().unwrap().send(n);
            if n == 0 {
                Err("provider down".into())
            } else {
                ok(1)
            }
        });
        h.schedule();
        assert_eq!(done_rx.recv_timeout(Duration::from_secs(20)), Ok(0));
        h.schedule();
        assert_eq!(done_rx.recv_timeout(Duration::from_secs(20)), Ok(1));
        let log = h.close();
        assert_eq!(log.len(), 3, "{log:?}");
        assert!(log[0].contains("retrying in 3600s"), "{log:?}");
    }

    #[test]
    fn close_stops_before_a_pending_debounce_fires() {
        let h = Harness::start(|_, _| ok(1));
        h.schedule();
        let log = h.close();
        assert!(log.is_empty());
    }

    #[test]
    fn drainer_spawn_runs_init_on_the_thread_and_disables_on_failure() {
        let calls = Arc::new(AtomicUsize::new(0));
        let c = Arc::clone(&calls);
        let d = Drainer::spawn(FAST, move || {
            let c = Arc::clone(&c);
            Ok(Box::new(move |_repo: Option<&str>| {
                c.fetch_add(1, Ordering::SeqCst);
                ok(0)
            }) as DrainFn)
        });
        let handle = d.handle();
        handle.schedule();
        d.flush();
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        d.close();
        handle.schedule(); // ignored: the thread is gone

        let broken = Drainer::spawn(FAST, || Err("no embedder".to_owned()));
        broken.handle().schedule();
        broken.flush(); // acknowledged even though nothing drains
        broken.close();
    }
}
