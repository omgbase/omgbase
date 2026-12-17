//! The `omgbase` verbs that rank with an embedding provider, run as the
//! binary over a workspace whose `embedding.provider` is a command the test
//! supplies (`spec/search` §5: a stdio provider in a few lines of node —
//! hermetic, no model; skipped with a message when `node` is not on PATH).
//!
//! `spec/cli`'s fixtures run without a working provider (their workspaces
//! are `init --no-embedder`), so the provider-backed path of `find` was
//! exercised by nothing: `Cli::surface` read the provider's name from the
//! settings AFTER it had moved the store out of the engine, and every `find`
//! with a provider configured panicked (`workspace() opened the store`).
//! These tests run each verb that reaches the surface with `semantic` on.

use std::path::Path;
use std::process::{Command, Output, Stdio};

mod common;
use common::TempDir;

/// The fake provider: the handshake, then one deterministic 4-vector per text.
const EMBEDDER: &str = r#"import { createInterface } from "node:readline";
process.stdout.write(JSON.stringify({ model: "fake-4", dim: 4 }) + "\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  const vectors = req.texts.map((t) => {
    let h = 0;
    for (const c of t) h = (h * 31 + c.charCodeAt(0)) % 1000;
    return [h / 1000, 0.5, 0.25, 0.125];
  });
  process.stdout.write(JSON.stringify({ id: req.id, vectors }) + "\n");
});
rl.on("close", () => process.exit(0));
"#;

fn node_available() -> bool {
    Command::new("node")
        .arg("--version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

/// Run `omgbase -C <dir> <args…>`.
fn omg(dir: &Path, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_omgbase"))
        .arg("-C")
        .arg(dir)
        .args(args)
        .env_remove("OMGBASE_WORKSPACE")
        .env_remove("OMGBASE_SPEC_MINTER")
        .env_remove("OMGBASE_SPEC_CLOCK")
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .output()
        .expect("run omgbase")
}

/// The command succeeded: its stdout.
fn ok(dir: &Path, args: &[&str]) -> String {
    let out = omg(dir, args);
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(
        out.status.success(),
        "`omgbase {}` exited {:?}: {stderr}",
        args.join(" "),
        out.status.code()
    );
    assert!(
        !stderr.contains("panicked"),
        "`omgbase {}` panicked: {stderr}",
        args.join(" ")
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

/// A workspace with three notes, the fake provider configured, drained.
fn workspace(tag: &str) -> Option<TempDir> {
    if !node_available() {
        eprintln!("skipping: `node` is not on PATH (the fake embedder needs it)");
        return None;
    }
    let w = TempDir::new("cli-embed", tag);
    let dir = w.path();
    for (name, body) in [
        (
            "flux.md",
            "---\nlayer: canon\n---\n# Flux\n\nA flux is a substance added to a melt to lower its melting point.\n",
        ),
        (
            "slag.md",
            "---\nlayer: draft\n---\n# Slag\n\nSlag is the glassy waste that floats on a melt and is skimmed off before the pour.\n",
        ),
        (
            "ledger.md",
            "# Ledger\n\nCoal, sand and lime were delivered on the first of the month and weighed at the gate.\n",
        ),
    ] {
        std::fs::write(dir.join(name), body).unwrap();
    }
    ok(dir, &["init", "--yes", "--no-embedder"]);
    ok(dir, &["source", "add", ".", "-y"]);
    let script = dir.join(".omgbase").join("fake-embedder.mjs");
    std::fs::write(&script, EMBEDDER).unwrap();
    ok(
        dir,
        &[
            "config",
            "set",
            "embedding.provider",
            &format!("node {}", script.display()),
        ],
    );
    ok(dir, &["embed", "drain"]);
    Some(w)
}

#[test]
fn find_ranks_with_a_configured_provider() {
    let Some(w) = workspace("find") else { return };
    let dir = w.path();
    // The verb the panic was reported on, in each of its forms.
    let blocks = ok(dir, &["find", "melt", "-n", "5"]);
    assert!(blocks.contains("/flux.md#"), "{blocks}");
    let docs = ok(dir, &["find", "melt", "--docs"]);
    assert!(
        docs.contains("/flux.md") && docs.contains("/slag.md"),
        "{docs}"
    );
    // The vector leg ran: a hit carries a vector rank (`--no-semantic` has none).
    let json = ok(dir, &["find", "melt", "--docs", "--json"]);
    assert!(json.contains("\"vectorRank\""), "{json}");
    assert!(json.contains("\"document\":{\"rank\""), "{json}");
    let fts_only = ok(dir, &["find", "melt", "--docs", "--json", "--no-semantic"]);
    assert!(!fts_only.contains("\"vectorRank\""), "{fts_only}");
    // A query nothing matches lexically still ranks by the vectors.
    let none = ok(dir, &["find", "zzzzqqq", "--docs", "--ids"]);
    assert_eq!(none.lines().count(), 3, "{none}");
    // Scoped, verbose, and the top id alone.
    let scoped = ok(
        dir,
        &["find", "melt", "--docs", "--where", "layer == \"canon\""],
    );
    assert!(
        scoped.contains("/flux.md") && !scoped.contains("/slag.md"),
        "{scoped}"
    );
    let verbose = omg(dir, &["find", "melt", "--docs", "-v", "-n", "1"]);
    assert!(verbose.status.success());
    assert!(
        String::from_utf8_lossy(&verbose.stderr).contains("  by "),
        "{}",
        String::from_utf8_lossy(&verbose.stderr)
    );
    let one = ok(dir, &["find", "melt", "-1"]);
    assert!(one.trim().starts_with("b_"), "{one}");
}

/// The other verbs whose tool call loads the provider (`Cli::call_with`
/// with `semantic`): a `semantic(…)` query, by the verb and by its alias.
#[test]
fn a_semantic_query_ranks_with_a_configured_provider() {
    let Some(w) = workspace("query") else { return };
    let dir = w.path();
    let q = "blocks { select _text, s: semantic(\"what lowers the melting point\") order by semantic(\"what lowers the melting point\") desc limit 2 }";
    for verb in ["query", "q"] {
        let out = ok(dir, &[verb, q, "--json"]);
        assert!(out.contains("\"s\":"), "{out}");
        assert!(!out.contains("\"s\":null"), "{out}");
    }
    let docs = ok(
        dir,
        &[
            "query",
            "docs { select s: semantic(\"slag\") order by semantic(\"slag\") desc }",
            "--ids",
        ],
    );
    assert_eq!(docs.lines().count(), 3, "{docs}");
}
