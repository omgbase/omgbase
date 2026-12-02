//! The mutation spec conformance runner: executes every fixture under
//! `spec/mutate/cases` — observation scripts exactly as `spec/store` §9.4
//! plus the `apply`, `macro`, `docs`, `plan` and `disk` steps of
//! `spec/mutate` §9, and the §11 `plan_effects`, `execute` and
//! `apply_effects` steps — against `omgbase-store` (which calls this crate to apply
//! changesets) and an in-memory doc store seeded by the `observe` steps, then
//! checks the §8 invariants, `files[path] == reconstruct(doc)`, and the
//! projection. A step with a `select` (§11.8, 3.1) is the selector path: the
//! store has no OQX, so those steps compile through `omgbase-surface`'s
//! `select` module (a path-only dev-dependency, the same cycle the store
//! dev-dependency is) and plan through `Store::plan_selected`; the error a
//! selector step reports is the surface's (`filter_invalid` carries its
//! `reason`/`hint` data, a §8 code its listed fields). The rest of this
//! header describes the plain path; the runner then
//! checks the §8 invariants, `files[path] == reconstruct(doc)`, and the
//! projection (`steps`, `files`, `docs`, `blocks`, `commits`, `revisions`,
//! `dispositions`, `resurrection_pool`). The reference runner this mirrors is
//! `packages/core/corpus/mutate/spec.test.ts` (+ `fixture.ts`).
//!
//! Allowlist (`tests/spec-passing.txt`, one `<file-stem>::<name>` per line):
//! while the port is incomplete it names the cases that must pass. A listed
//! case that fails, an unlisted case that passes, or a listed id that no
//! longer exists all fail the build. If the file is absent, every case must
//! pass. Promote cases by rewriting the list to the currently passing set:
//!
//! ```text
//! MUTATE_SPEC_UPDATE=1 cargo test -p omgbase-mutate --test spec
//! ```

// The selector steps' closures return the surface's error (~128 bytes); a
// cold path at a fixture boundary, not worth boxing (the surface crate
// allows the same).
#![allow(clippy::result_large_err)]

use std::cell::Cell;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::panic::{self, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::rc::Rc;

use omgbase_format::hash::{hex, sha256};
use omgbase_mutate::effects::{Admission, canonical_json, digest};
use omgbase_mutate::{At, Effect, MutationError, Op, Opset, Plan, Target};
use omgbase_reconcile::Config;
use omgbase_store::Composition;
use omgbase_store::delta::{
    Form, Node, ResolvedList, ResolvedTree, TreeResolver, encode_body_delta,
    encode_frontmatter_delta, entry_text, explicit_entries, full_node_text, is_checkpoint_seq,
    parse_frontmatter_blob, parse_node_text,
};
use omgbase_store::manifest::history_bundle_present;
use omgbase_store::{
    ApplyOrigin, ApplyRequest, BatchItem, BatchOutcome, DocOpContext, DocStore, EffectsOutcome,
    LinkRepair, MemDocStore, PlanContext, SequentialMinter, Store, TreeEntry,
};
use omgbase_surface::SurfaceError;
use omgbase_surface::fixes;
use omgbase_surface::select::{self, SelectRequest};
use rusqlite::types::Value as Sql;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map as JsonMap, Value as Json, json};

const SPEC_DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../spec/mutate");
const CASES_DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../spec/mutate/cases");
const PASSING_FILE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/spec-passing.txt");
/// A wrong `CASES_DIR` must not pass by finding some other, smaller directory.
const MIN_CASE_FILES: usize = 3;
const MAX_REPORT_LINES: usize = 400;
/// Nothing projected is floating point except `confidence`; compare within this.
const EPS: f64 = 1e-9;
/// The repo every case runs in (`spec/store` §9.4 "Inputs").
const FIXTURE_REPO_SLUG: &str = "fixture";
/// `current.markdown` longer than this many bytes is dropped from a recorded error.
const CURRENT_MARKDOWN_LIMIT: usize = 200;

const CONFIG_KEYS: [&str; 13] = [
    "matcher_v",
    "theta_accept",
    "theta_small",
    "small_block_tokens",
    "context_sim_floor",
    "children_vouch_frac",
    "split_coverage",
    "split_dominant_share",
    "copy_sim",
    "bulk_unmatched_frac",
    "bulk_min_blocks",
    "max_scored_blocks",
    "theta_xdoc",
];
const PROJECTED_TABLES: [&str; 9] = [
    "docs",
    "blocks",
    "commits",
    "feed",
    "feed_entries",
    "revisions",
    "dispositions",
    "resurrection_pool",
    "pending_materializations",
];
const STEP_KINDS: [&str; 19] = [
    "observe",
    "sweep",
    "gc",
    "exec",
    // `spec/store` §9.4 (15.0): the retention steps the store runner shares —
    // accepted by shape, never run here (the mutate fixtures carry none).
    "history_plan",
    "history_export",
    "history_attach",
    "history_detach",
    "read_at",
    "apply",
    "macro",
    "docs",
    "plan",
    "disk",
    "materialize",
    "plan_effects",
    "execute",
    "apply_effects",
    "canonical",
];
/// The committing step kinds that take `crash_after_commit: true` (store
/// 14.0, `spec/mutate` §9): the request commits, the process dies before
/// its first file operation, the outcome is `{ crashed_after_commit: true }`.
const CRASHABLE_STEPS: [&str; 5] = ["apply", "macro", "docs", "execute", "apply_effects"];
/// The `ts` a `plan_effects` step plans at when it names none (a plan is
/// not a commit; the timestamp only bounds the pool a `create` reconciles
/// against).
const PLAN_TS: &str = "1970-01-01T00:00:00.000Z";
const MACROS: [&str; 9] = [
    "tasks_complete",
    "sections_append",
    "docs_append",
    "sections_rename",
    "sections_move",
    "lists_insert_item",
    "node_set",
    "links_repair",
    "links_retarget",
];
const DOC_OPS: [&str; 4] = ["create", "move", "delete", "set_meta"];

const PASSING_HEADER: &str = "\
# Mutate spec cases (spec/mutate/cases) that the Rust port must pass, one
# `<file-stem>::<name>` id per line, sorted. Maintained by tests/spec.rs:
# a listed case failing fails the build; an unlisted case passing also fails
# the build (add it here). Regenerate from the currently passing set with
#
#     MUTATE_SPEC_UPDATE=1 cargo test -p omgbase-mutate --test spec
#
# When every case passes, delete this file (the runner then requires all).
";

// ---- fixture shape -----------------------------------------------------------

struct SpecCase {
    id: String,
    case: Json,
}

struct SpecFile {
    stem: String,
    cases: Vec<SpecCase>,
}

fn unknown_keys(obj: &JsonMap<String, Json>, allowed: &[&str]) -> Vec<String> {
    obj.keys()
        .filter(|k| !allowed.contains(&k.as_str()))
        .cloned()
        .collect()
}

/// `spec/store` §2.4: `YYYY-MM-DDTHH:MM:SS.fffZ`.
fn is_spec_ts(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 24
        && b.iter().enumerate().all(|(i, &c)| match i {
            4 | 7 => c == b'-',
            10 => c == b'T',
            13 | 16 => c == b':',
            19 => c == b'.',
            23 => c == b'Z',
            _ => c.is_ascii_digit(),
        })
}

fn validate_config(at: &str, config: &Json, problems: &mut Vec<String>) {
    let Some(obj) = config.as_object() else {
        problems.push(format!("{at}: `config` must be an object"));
        return;
    };
    for (k, v) in obj {
        if !CONFIG_KEYS.contains(&k.as_str()) {
            problems.push(format!("{at}: unknown config key `{k}`"));
        } else if (k == "matcher_v") != v.is_string() || (k != "matcher_v" && !v.is_number()) {
            problems.push(format!("{at}: config.{k} has the wrong type"));
        }
    }
}

fn require_ts(body: &JsonMap<String, Json>, here: &str, problems: &mut Vec<String>) {
    if !body
        .get("ts")
        .and_then(Json::as_str)
        .is_some_and(is_spec_ts)
    {
        problems.push(format!(
            "{here}: `ts` must be RFC 3339 UTC with three fractional digits and Z (spec/store §2.4)"
        ));
    }
}

fn require_origin(v: Option<&Json>, here: &str, problems: &mut Vec<String>) {
    let ok = v.and_then(Json::as_object).is_some_and(|o| {
        o.get("actor").is_some_and(Json::is_string)
            && o.get("reason").is_none_or(Json::is_string)
            && o.keys().all(|k| k == "actor" || k == "reason")
    });
    if !ok {
        problems.push(format!("{here}: `origin` is {{ actor, reason? }}"));
    }
}

fn only_keys(
    body: &JsonMap<String, Json>,
    allowed: &[&str],
    here: &str,
    problems: &mut Vec<String>,
) {
    let extra = unknown_keys(body, allowed);
    if !extra.is_empty() {
        problems.push(format!("{here}: unknown keys {}", extra.join(", ")));
    }
}

fn validate_observe_body(here: &str, body: &JsonMap<String, Json>, problems: &mut Vec<String>) {
    require_ts(body, here, problems);
    only_keys(body, &["ts", "items"], here, problems);
    let Some(items) = body
        .get("items")
        .and_then(Json::as_array)
        .filter(|i| !i.is_empty())
    else {
        problems.push(format!("{here}: `items` must be a non-empty array"));
        return;
    };
    let mut paths = HashSet::new();
    for (j, it) in items.iter().enumerate() {
        let where_ = format!("{here}.items[{j}]");
        let Some(it) = it.as_object() else {
            problems.push(format!("{where_}: not an object"));
            continue;
        };
        only_keys(it, &["path", "source"], &where_, problems);
        match it.get("path").and_then(Json::as_str) {
            Some(p) if !p.is_empty() && !p.starts_with('/') && p.ends_with(".md") => {
                if !paths.insert(p.to_owned()) {
                    problems.push(format!("{where_}: path {p} appears twice in one batch"));
                }
            }
            _ => problems.push(format!(
                "{where_}: `path` must be repo-relative, no leading slash, ending in .md"
            )),
        }
        if !matches!(it.get("source"), Some(Json::Null | Json::String(_))) {
            problems.push(format!("{where_}: `source` must be a string or null"));
        }
    }
}

fn validate_disk(body: &Json, here: &str, problems: &mut Vec<String>) {
    let Some(b) = body.as_object() else {
        problems.push(format!("{here}: not an object"));
        return;
    };
    only_keys(b, &["path", "source"], here, problems);
    match b.get("path").and_then(Json::as_str) {
        Some(p) if !p.is_empty() && !p.starts_with('/') => {}
        _ => problems.push(format!(
            "{here}: `path` must be repo-relative with no leading slash"
        )),
    }
    if !b.get("source").is_some_and(Json::is_string) {
        problems.push(format!("{here}: `source` must be a string"));
    }
}

fn validate_ops(ops: Option<&Json>, here: &str, problems: &mut Vec<String>) {
    let Some(ops) = ops.and_then(Json::as_array) else {
        problems.push(format!("{here}: `ops` must be an array"));
        return;
    };
    for (i, o) in ops.iter().enumerate() {
        if Op::from_json(o).is_err() {
            problems.push(format!("{here}.ops[{i}]: not a well-formed op"));
        }
    }
}

/// Returns the step count, or -1 when `steps` is malformed. `nested` limits
/// the kinds to `observe`/`disk` (a plan's `before_apply`).
/// §11.8 (3.1): `select` is an OQX string, `expect` is `{ max: <number> }`;
/// `expect` needs `select` (the reference's `selectorShape`).
fn check_selector(b: &JsonMap<String, Json>, here: &str, problems: &mut Vec<String>) {
    if b.get("select").is_some_and(|v| !v.is_string()) {
        problems.push(format!("{here}: `select` must be an OQX query string"));
    }
    if let Some(e) = b.get("expect") {
        let shaped = e
            .as_object()
            .is_some_and(|o| o.len() == 1 && o.get("max").is_some_and(Json::is_number));
        if !shaped {
            problems.push(format!("{here}: `expect` is {{ max }}"));
        }
        if !b.contains_key("select") {
            problems.push(format!("{here}: `expect` needs `select`"));
        }
    }
}

fn validate_steps(at: &str, steps: Option<&Json>, nested: bool, problems: &mut Vec<String>) -> i64 {
    let Some(steps) = steps.and_then(Json::as_array).filter(|s| !s.is_empty()) else {
        problems.push(format!("{at}: `steps` must be a non-empty array"));
        return -1;
    };
    for (i, s) in steps.iter().enumerate() {
        let here = format!("{at}[{i}]");
        let Some(obj) = s.as_object() else {
            problems.push(format!("{here}: not an object"));
            continue;
        };
        let keys: Vec<&String> = obj.keys().collect();
        let allowed: &[&str] = if nested {
            &["observe", "disk"]
        } else {
            &STEP_KINDS
        };
        if keys.len() != 1 || !allowed.contains(&keys[0].as_str()) {
            problems.push(format!(
                "{here}: a step is exactly one of {} (got {})",
                allowed.join(" / "),
                keys.iter()
                    .map(|k| k.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
            continue;
        }
        let kind = keys[0].as_str();
        let body = &obj[kind];
        let Some(b) = body.as_object() else {
            problems.push(format!("{here}: {kind} must be an object"));
            continue;
        };
        match kind {
            "observe" => validate_observe_body(&here, b, problems),
            "sweep" => {
                require_ts(b, &here, problems);
                only_keys(b, &["ts"], &here, problems);
            }
            // `spec/store` §9.4 (14.2): `gc` is `{}`, `exec` is `{ sql: [...] }`.
            "gc" => only_keys(b, &[], &here, problems),
            "exec" => {
                only_keys(b, &["sql"], &here, problems);
                let sql_ok = b.get("sql").and_then(Json::as_array).is_some_and(|a| {
                    !a.is_empty() && a.iter().all(|q| q.as_str().is_some_and(|s| !s.is_empty()))
                });
                if !sql_ok {
                    problems.push(format!(
                        "{here}: `sql` must be a non-empty array of statements"
                    ));
                }
            }
            "disk" => validate_disk(body, &here, problems),
            "history_plan" => only_keys(b, &["ts", "policy", "before"], &here, problems),
            "history_export" => only_keys(b, &["ts", "policy", "before", "prune"], &here, problems),
            "history_attach" | "history_detach" => only_keys(b, &["segment"], &here, problems),
            "read_at" => only_keys(b, &["doc", "rev"], &here, problems),
            "materialize" => {
                only_keys(b, &[], &here, problems);
            }
            "apply" => {
                only_keys(
                    b,
                    &["ts", "ops", "origin", "dry_run", "crash_after_commit"],
                    &here,
                    problems,
                );
                require_ts(b, &here, problems);
                validate_ops(b.get("ops"), &here, problems);
                require_origin(b.get("origin"), &here, problems);
                if b.get("dry_run").is_some_and(|v| !v.is_boolean()) {
                    problems.push(format!("{here}: `dry_run` must be a boolean"));
                }
            }
            "macro" => {
                only_keys(
                    b,
                    &["ts", "name", "args", "origin", "crash_after_commit"],
                    &here,
                    problems,
                );
                require_ts(b, &here, problems);
                if !b
                    .get("name")
                    .and_then(Json::as_str)
                    .is_some_and(|n| MACROS.contains(&n))
                {
                    problems.push(format!(
                        "{here}: `name` must be one of {}",
                        MACROS.join("/")
                    ));
                }
                if !b.get("args").is_some_and(Json::is_object) {
                    problems.push(format!("{here}: `args` must be an object"));
                }
                require_origin(b.get("origin"), &here, problems);
            }
            "docs" => {
                let mut allowed = vec!["ts", "actor", "crash_after_commit"];
                allowed.extend(DOC_OPS);
                only_keys(b, &allowed, &here, problems);
                require_ts(b, &here, problems);
                if b.get("actor").is_some_and(|v| !v.is_string()) {
                    problems.push(format!("{here}: `actor` must be a string"));
                }
                let ops: Vec<&str> = DOC_OPS
                    .iter()
                    .copied()
                    .filter(|k| b.contains_key(*k))
                    .collect();
                if ops.len() != 1 {
                    problems.push(format!("{here}: exactly one of {}", DOC_OPS.join("/")));
                } else if !b[ops[0]].is_object() {
                    problems.push(format!("{here}.{}: must be an object", ops[0]));
                }
            }
            "plan_effects" => {
                only_keys(b, &["effects", "select", "expect"], &here, problems);
                if !b.get("effects").is_some_and(Json::is_array) {
                    problems.push(format!("{here}: `effects` must be an array"));
                }
                check_selector(b, &here, problems);
            }
            "execute" => {
                only_keys(
                    b,
                    &[
                        "ts",
                        "plan_step",
                        "plan",
                        "plan_id",
                        "effects",
                        "select",
                        "expect",
                        "origin",
                        "crash_after_commit",
                    ],
                    &here,
                    problems,
                );
                require_ts(b, &here, problems);
                require_origin(b.get("origin"), &here, problems);
                check_selector(b, &here, problems);
                let plan_form = b.contains_key("plan_step") || b.contains_key("plan");
                let digest_form = b.contains_key("plan_id")
                    || b.contains_key("effects")
                    || b.contains_key("select");
                if plan_form == digest_form {
                    problems.push(format!(
                        "{here}: exactly one of `plan_step` / `plan` (the plan form) or `plan_id` + `effects` (the digest form)"
                    ));
                }
                if b.contains_key("plan_step") && b.contains_key("plan") {
                    problems.push(format!("{here}: `plan_step` and `plan` are alternatives"));
                }
                if b.get("plan_step").is_some_and(|v| !v.is_u64()) {
                    problems.push(format!("{here}: `plan_step` must be a step index"));
                }
                if b.get("plan").is_some_and(|v| !v.is_object()) {
                    problems.push(format!("{here}: `plan` must be an object"));
                }
                if digest_form
                    && (!b.get("plan_id").is_some_and(Json::is_string)
                        || !b.get("effects").is_some_and(Json::is_array))
                {
                    problems.push(format!(
                        "{here}: the digest form needs `plan_id` (a string) and `effects` (an array)"
                    ));
                }
            }
            "apply_effects" => {
                only_keys(
                    b,
                    &[
                        "ts",
                        "effects",
                        "select",
                        "expect",
                        "origin",
                        "dry_run",
                        "crash_after_commit",
                    ],
                    &here,
                    problems,
                );
                require_ts(b, &here, problems);
                if !b.get("effects").is_some_and(Json::is_array) {
                    problems.push(format!("{here}: `effects` must be an array"));
                }
                check_selector(b, &here, problems);
                require_origin(b.get("origin"), &here, problems);
                if b.get("dry_run").is_some_and(|v| !v.is_boolean()) {
                    problems.push(format!("{here}: `dry_run` must be a boolean"));
                }
            }
            "canonical" => {
                if !b.contains_key("value") || b.len() != 1 {
                    problems.push(format!("{here}: `canonical` takes exactly `value`"));
                }
            }
            "plan" => {
                only_keys(
                    b,
                    &["ts", "doc", "content", "apply", "origin", "before_apply"],
                    &here,
                    problems,
                );
                require_ts(b, &here, problems);
                if !b.get("doc").is_some_and(Json::is_string) {
                    problems.push(format!("{here}: `doc` must be a string"));
                }
                if !b.get("content").is_some_and(Json::is_string) {
                    problems.push(format!("{here}: `content` must be a string"));
                }
                if b.get("apply").is_some_and(|v| !v.is_boolean()) {
                    problems.push(format!("{here}: `apply` must be a boolean"));
                }
                if let Some(o) = b.get("origin") {
                    require_origin(Some(o), &here, problems);
                }
                if let Some(ba) = b.get("before_apply") {
                    validate_steps(&format!("{here}.before_apply"), Some(ba), true, problems);
                }
            }
            _ => unreachable!(),
        }
        if CRASHABLE_STEPS.contains(&kind)
            && b.get("crash_after_commit")
                .is_some_and(|v| *v != Json::Bool(true))
        {
            problems.push(format!("{here}: `crash_after_commit` is `true` or absent"));
        }
    }
    steps.len() as i64
}

fn validate_projection(at: &str, e: &Json, step_count: i64, problems: &mut Vec<String>) {
    let Some(obj) = e.as_object() else {
        problems.push(format!("{at}: must be an object"));
        return;
    };
    let mut want: Vec<&str> = vec!["steps", "files"];
    want.extend(PROJECTED_TABLES);
    let keys: BTreeSet<&str> = obj.keys().map(String::as_str).collect();
    let want_set: BTreeSet<&str> = want.iter().copied().collect();
    if keys != want_set {
        problems.push(format!(
            "{at}: must have exactly the keys {} (got {})",
            want.join(", "),
            keys.into_iter().collect::<Vec<_>>().join(", ")
        ));
        return;
    }
    if !obj["files"].is_object() {
        problems.push(format!("{at}.files: must be an object"));
    }
    for k in &want {
        if *k != "files" && !obj[*k].is_array() {
            problems.push(format!("{at}.{k}: must be an array"));
        }
    }
    if let Some(steps) = obj["steps"].as_array()
        && step_count >= 0
        && steps.len() as i64 != step_count
    {
        problems.push(format!(
            "{at}.steps: {} outcomes for {step_count} steps",
            steps.len()
        ));
    }
}

/// Validate one fixture file as the reference's validator does.
fn validate(file: &str, doc: &Json) -> Result<Vec<SpecCase>, Vec<String>> {
    let stem = file.trim_end_matches(".json");
    let mut problems = Vec::new();
    let Some(obj) = doc.as_object() else {
        return Err(vec![format!("{file}: not an object")]);
    };
    if obj.get("suite").and_then(Json::as_str) != Some(stem) {
        problems.push(format!(
            "{file}: `suite` must equal the file stem '{stem}' (got {:?})",
            obj.get("suite")
        ));
    }
    let extra = unknown_keys(obj, &["suite", "cases"]);
    if !extra.is_empty() {
        problems.push(format!(
            "{file}: unknown top-level keys {}",
            extra.join(", ")
        ));
    }
    let cases = match obj.get("cases").and_then(Json::as_array) {
        Some(cases) if !cases.is_empty() => cases,
        _ => {
            problems.push(format!("{file}: `cases` must be a non-empty array"));
            return Err(problems);
        }
    };
    let mut seen = BTreeSet::new();
    let mut out = Vec::with_capacity(cases.len());
    for (i, c) in cases.iter().enumerate() {
        let at = format!("{file}#{i}");
        let Some(cobj) = c.as_object() else {
            problems.push(format!("{at}: not an object"));
            continue;
        };
        let unknown = unknown_keys(cobj, &["name", "notes", "config", "steps", "expect"]);
        if !unknown.is_empty() {
            problems.push(format!("{at}: unknown case keys {}", unknown.join(", ")));
        }
        let name = match cobj.get("name").and_then(Json::as_str) {
            Some(n) if !n.is_empty() => {
                if !seen.insert(n.to_owned()) {
                    problems.push(format!("{at}: duplicate name '{n}'"));
                }
                n.to_owned()
            }
            _ => {
                problems.push(format!("{at}: missing `name`"));
                String::new()
            }
        };
        if cobj.get("notes").is_some_and(|n| !n.is_string()) {
            problems.push(format!("{at}: `notes` must be a string"));
        }
        if let Some(config) = cobj.get("config") {
            validate_config(&at, config, &mut problems);
        }
        let step_count = validate_steps(
            &format!("{at}.steps"),
            cobj.get("steps"),
            false,
            &mut problems,
        );
        match cobj.get("expect") {
            Some(expect) => {
                validate_projection(&format!("{at}.expect"), expect, step_count, &mut problems)
            }
            None => problems.push(format!("{at}: missing `expect` (run MUTATE_SPEC_UPDATE=1)")),
        }
        out.push(SpecCase {
            id: format!("{stem}::{name}"),
            case: c.clone(),
        });
    }
    if problems.is_empty() {
        Ok(out)
    } else {
        Err(problems)
    }
}

struct Loaded {
    file_names: Vec<String>,
    files: Vec<SpecFile>,
    problems: Vec<String>,
}

/// The fixtures live in the monorepo, outside this crate, and are not shipped
/// in the published package: built on its own (or before the fixtures land),
/// every conformance test skips.
fn spec_available() -> bool {
    if Path::new(CASES_DIR).is_dir() {
        return true;
    }
    eprintln!("spec: fixtures not present at {CASES_DIR}; skipping");
    false
}

fn load() -> Loaded {
    let dir = Path::new(CASES_DIR);
    let mut file_names: Vec<String> = fs::read_dir(dir)
        .unwrap_or_else(|e| panic!("cannot read {}: {e}", dir.display()))
        .map(|entry| {
            entry
                .expect("readable directory entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .filter(|name| name.ends_with(".json"))
        .collect();
    file_names.sort();
    let mut files = Vec::new();
    let mut problems = Vec::new();
    for name in &file_names {
        let text = match fs::read_to_string(dir.join(name)) {
            Ok(t) => t,
            Err(e) => {
                problems.push(format!("{name}: {e}"));
                continue;
            }
        };
        let doc: Json = match serde_json::from_str(&text) {
            Ok(d) => d,
            Err(e) => {
                problems.push(format!("{name}: {e}"));
                continue;
            }
        };
        match validate(name, &doc) {
            Ok(cases) => files.push(SpecFile {
                stem: name.trim_end_matches(".json").to_owned(),
                cases,
            }),
            Err(found) => problems.extend(found),
        }
    }
    Loaded {
        file_names,
        files,
        problems,
    }
}

// ---- SQL helpers -------------------------------------------------------------------

fn sql_json(v: &Sql) -> Json {
    match v {
        Sql::Null => Json::Null,
        Sql::Integer(i) => json!(i),
        Sql::Real(f) => json!(f),
        Sql::Text(s) => Json::String(s.clone()),
        Sql::Blob(b) => Json::String(hex(b)),
    }
}

fn query_rows(conn: &Connection, sql: &str, params: &[&dyn rusqlite::ToSql]) -> Vec<Json> {
    let mut stmt = conn.prepare(sql).expect("valid SQL");
    let names: Vec<String> = stmt
        .column_names()
        .iter()
        .map(|s| (*s).to_owned())
        .collect();
    let rows = stmt
        .query_map(params, |r| {
            let mut obj = JsonMap::new();
            for (i, n) in names.iter().enumerate() {
                obj.insert(n.clone(), sql_json(&r.get::<_, Sql>(i)?));
            }
            Ok(Json::Object(obj))
        })
        .expect("query runs");
    rows.map(|r| r.expect("row reads")).collect()
}

fn str_of<'a>(row: &'a Json, key: &str) -> &'a str {
    row[key].as_str().unwrap_or_default()
}

fn int_of(row: &Json, key: &str) -> i64 {
    row[key].as_i64().unwrap_or(i64::MAX)
}

fn with_json_column(mut row: Json, column: &str) -> Json {
    if let Some(text) = row[column].as_str() {
        let parsed: Json = serde_json::from_str(text)
            .unwrap_or_else(|e| panic!("{column} is not JSON ({e}): {text}"));
        row[column] = parsed;
    }
    row
}

// ---- running a case (§9) ----------------------------------------------------------------

fn config_from(overrides: Option<&Json>) -> Result<Config, String> {
    let mut c = Config::default();
    let Some(obj) = overrides.and_then(Json::as_object) else {
        return Ok(c);
    };
    for (k, v) in obj {
        let num = || {
            v.as_f64()
                .ok_or_else(|| format!("config.{k} must be a number"))
        };
        let count = || {
            v.as_u64()
                .and_then(|n| usize::try_from(n).ok())
                .ok_or_else(|| format!("config.{k} must be a non-negative integer"))
        };
        match k.as_str() {
            "matcher_v" => {
                c.matcher_v = v
                    .as_str()
                    .ok_or("config.matcher_v must be a string")?
                    .to_owned();
            }
            "theta_accept" => c.theta_accept = num()?,
            "theta_small" => c.theta_small = num()?,
            "small_block_tokens" => c.small_block_tokens = count()?,
            "context_sim_floor" => c.context_sim_floor = num()?,
            "children_vouch_frac" => c.children_vouch_frac = num()?,
            "split_coverage" => c.split_coverage = num()?,
            "split_dominant_share" => c.split_dominant_share = num()?,
            "copy_sim" => c.copy_sim = num()?,
            "bulk_unmatched_frac" => c.bulk_unmatched_frac = num()?,
            "bulk_min_blocks" => c.bulk_min_blocks = count()?,
            "max_scored_blocks" => c.max_scored_blocks = count()?,
            "theta_xdoc" => c.theta_xdoc = num()?,
            other => return Err(format!("unknown config key {other}")),
        }
    }
    Ok(c)
}

fn outcome_json(o: &BatchOutcome) -> Json {
    match o {
        BatchOutcome::Deleted(d) => {
            json!({ "path": d.path, "deleted": d.doc_id.is_some(), "doc": d.doc_id })
        }
        // `spec/store` §9.4 (Phase 4a): a member rolled back because its capture failed.
        BatchOutcome::Failed(f) => {
            json!({ "path": f.path, "failed": true, "doc": f.doc_id, "error": f.error })
        }
        BatchOutcome::Observed(o) => json!({
            "path": o.path, "echo": o.echo, "doc": o.doc_id, "commit": o.commit_id, "rev": o.rev,
            "converged": o.converged, "conflicted": o.conflicted,
            "dispositions": o.dispositions.iter().map(|(k, n)| (k.clone(), json!(n))).collect::<JsonMap<_, _>>(),
        }),
    }
}

/// §8: `{ error: { code, op_index?, block?, current?, retriable? } }`; a
/// `current.markdown` over the limit is dropped. Anything but a mutation
/// error is a runner bug.
fn error_outcome(e: &omgbase_store::Error) -> Result<Json, String> {
    let Some(m) = e.as_mutation() else {
        return Err(format!("non-mutation error: {e}"));
    };
    Ok(json!({ "error": error_json(m) }))
}

fn error_json(m: &MutationError) -> Json {
    listed_error(m.code.as_str(), &m.data)
}

/// `{ code, …the pinned fields }` of README §8 plus the effect layer's (2.3),
/// the selector's (3.1) and (4.5) `valid_keys` and `anchor` + `parent` — the
/// reference's `errorOutcome`, field by field.
fn listed_error(code: &str, data: &JsonMap<String, Json>) -> Json {
    let mut error = JsonMap::new();
    error.insert("code".to_owned(), json!(code));
    if let Some(n) = data.get("op_index").filter(|v| v.is_number()) {
        error.insert("op_index".to_owned(), n.clone());
    }
    if let Some(b) = data.get("block").filter(|v| v.is_string()) {
        error.insert("block".to_owned(), b.clone());
    }
    if let Some(Json::Object(current)) = data.get("current") {
        let mut current = current.clone();
        if current
            .get("markdown")
            .and_then(Json::as_str)
            .is_some_and(|s| s.len() > CURRENT_MARKDOWN_LIMIT)
        {
            current.remove("markdown");
        }
        error.insert("current".to_owned(), Json::Object(current));
    }
    if let Some(r) = data.get("retriable").filter(|v| v.is_boolean()) {
        error.insert("retriable".to_owned(), r.clone());
    }
    // The effect layer's fields (2.3).
    if let Some(n) = data.get("effect_index").filter(|v| v.is_number()) {
        error.insert("effect_index".to_owned(), n.clone());
    }
    if let Some(e) = data.get("effects").filter(|v| v.is_array()) {
        error.insert("effects".to_owned(), e.clone());
    }
    if let Some(f) = data.get("focus").filter(|v| v.is_object()) {
        error.insert("focus".to_owned(), f.clone());
    }
    if let Some(s) = data.get("symbol").filter(|v| v.is_string()) {
        error.insert("symbol".to_owned(), s.clone());
    }
    if let Some(v) = data.get("version") {
        error.insert("version".to_owned(), v.clone());
    }
    // The corrected example (3.3): a literal call both engines compose byte
    // for byte.
    if let Some(f) = data.get("fix").filter(|v| v.is_string()) {
        error.insert("fix".to_owned(), f.clone());
    }
    if let Some(s) = data.get("supported").filter(|v| v.is_array()) {
        error.insert("supported".to_owned(), s.clone());
    }
    if let Some(e) = data.get("expected").filter(|v| v.is_string()) {
        error.insert("expected".to_owned(), e.clone());
    }
    if let Some(a) = data.get("actual").filter(|v| v.is_string()) {
        error.insert("actual".to_owned(), a.clone());
    }
    // The selector's fields (3.1, §11.8).
    if let Some(n) = data.get("template_index").filter(|v| v.is_number()) {
        error.insert("template_index".to_owned(), n.clone());
    }
    if let Some(r) = data.get("row").filter(|v| v.is_object()) {
        error.insert("row".to_owned(), r.clone());
    }
    if let Some(x) = data.get("expression").filter(|v| v.is_string()) {
        error.insert("expression".to_owned(), x.clone());
    }
    if let Some(n) = data.get("count").filter(|v| v.is_number()) {
        error.insert("count".to_owned(), n.clone());
    }
    if let Some(c) = data
        .get("cardinality")
        .filter(|v| v.is_string() || v.is_number())
    {
        error.insert("cardinality".to_owned(), c.clone());
    }
    if let Some(n) = data.get("max").filter(|v| v.is_number()) {
        error.insert("max".to_owned(), n.clone());
    }
    if let Some(b) = data.get("implicit").filter(|v| v.is_boolean()) {
        error.insert("implicit".to_owned(), b.clone());
    }
    // (4.5) what a shape error's object admits, and where a misplaced anchor
    // really is (`parent` always beside `anchor`: a block id, or null).
    if let Some(k) = data.get("valid_keys").filter(|v| v.is_array()) {
        error.insert("valid_keys".to_owned(), k.clone());
    }
    if let Some(a) = data.get("anchor").filter(|v| v.is_string()) {
        error.insert("anchor".to_owned(), a.clone());
        let parent = data.get("parent").filter(|v| v.is_string());
        error.insert("parent".to_owned(), parent.cloned().unwrap_or(Json::Null));
    }
    Json::Object(error)
}

fn origin_from(v: Option<&Json>) -> ApplyOrigin {
    let actor = v
        .and_then(|o| o.get("actor"))
        .and_then(Json::as_str)
        .unwrap_or("agent:update");
    let reason = v.and_then(|o| o.get("reason")).and_then(Json::as_str);
    ApplyOrigin::new(actor, reason)
}

struct Runner {
    store: Store,
    repo_id: String,
    doc_store: MemDocStore,
    /// Paths a `disk` step rewrote that no commit has ingested yet.
    pending_disk: HashSet<String>,
    config: Config,
    /// The current step carries `crash_after_commit: true`: the request's
    /// first file operation dies (the process crashed after COMMIT, before
    /// the file half), so the commit lands and its
    /// `pending_materializations` rows stay (14.0).
    crash_after_commit: bool,
    /// The plans earlier `plan_effects` / dry-run `apply_effects` steps
    /// produced, by top-level step index (an `execute { plan_step }` names
    /// one).
    plans: HashMap<usize, Plan>,
    /// The index of the top-level step being run.
    step_index: usize,
}

/// The doc store a crashed phase B' sees: reads pass through, the first
/// write/rename/remove dies — and records that it did, so the runner can
/// tell a crash from a step that never reached a file operation (an error
/// outcome, a request with no file half).
struct CrashedDocStore<'a> {
    inner: &'a mut MemDocStore,
    crashed: bool,
}

const CRASH_MARKER: &str = "crash_after_commit: the process died before the file half";

impl CrashedDocStore<'_> {
    fn die(&mut self) -> omgbase_store::Result<()> {
        self.crashed = true;
        Err(omgbase_store::Error::Other(CRASH_MARKER.to_owned()))
    }
}

impl DocStore for CrashedDocStore<'_> {
    fn exists(&self, path: &str) -> bool {
        self.inner.exists(path)
    }
    fn read(&self, path: &str) -> omgbase_store::Result<Option<String>> {
        self.inner.read(path)
    }
    fn write(&mut self, _path: &str, _bytes: &str) -> omgbase_store::Result<()> {
        self.die()
    }
    fn rename(&mut self, _from: &str, _to: &str) -> omgbase_store::Result<()> {
        self.die()
    }
    fn remove(&mut self, _path: &str) -> omgbase_store::Result<()> {
        self.die()
    }
}

/// Run `f` with the step's doc store — the runner's, or the crashed view —
/// and turn a crash into its outcome `{ crashed_after_commit: true }`
/// (`spec/mutate` §9: the caller never saw a result).
fn with_doc_store(
    r: &mut Runner,
    f: impl FnOnce(&mut Store, &mut dyn DocStore) -> omgbase_store::Result<Json>,
) -> Result<Json, String> {
    let result = if r.crash_after_commit {
        let mut ds = CrashedDocStore {
            inner: &mut r.doc_store,
            crashed: false,
        };
        let result = f(&mut r.store, &mut ds);
        if ds.crashed {
            match &result {
                Err(e) if e.to_string() == CRASH_MARKER => {
                    return Ok(json!({ "crashed_after_commit": true }));
                }
                other => {
                    return Err(format!(
                        "crash_after_commit: the crash did not surface as the step's error: {other:?}"
                    ));
                }
            }
        }
        result
    } else {
        f(&mut r.store, &mut r.doc_store)
    };
    match result {
        Ok(v) => Ok(v),
        Err(e) => error_outcome(&e),
    }
}

fn run_apply(r: &mut Runner, ops: Vec<Op>, body: &JsonMap<String, Json>) -> Result<Json, String> {
    let ts = body.get("ts").and_then(Json::as_str).ok_or("apply.ts")?;
    let req = ApplyRequest {
        repo_id: r.repo_id.clone(),
        ops,
        origin: origin_from(body.get("origin")),
        dry_run: body.get("dry_run").and_then(Json::as_bool).unwrap_or(false),
    };
    with_doc_store(r, |store, ds| {
        store.apply(&req, ds, ts).map(|res| res.to_json())
    })
}

fn ops_of(body: &JsonMap<String, Json>) -> Result<Vec<Op>, String> {
    body.get("ops")
        .and_then(Json::as_array)
        .ok_or("ops")?
        .iter()
        .map(Op::from_json)
        .collect()
}

fn strings_of(v: Option<&Json>) -> Vec<String> {
    v.and_then(Json::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Json::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// Every live block's `raw_hash`, by id.
fn raw_hashes(store: &Store) -> HashMap<String, Vec<u8>> {
    let mut stmt = store
        .conn()
        .prepare("SELECT block_id, raw_hash FROM blocks WHERE deleted_at IS NULL")
        .expect("blocks query");
    stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .expect("blocks rows")
        .collect::<Result<_, _>>()
        .expect("blocks rows")
}

fn run_macro(r: &mut Runner, body: &JsonMap<String, Json>) -> Result<Json, String> {
    let name = body
        .get("name")
        .and_then(Json::as_str)
        .ok_or("macro.name")?;
    let a = body
        .get("args")
        .and_then(Json::as_object)
        .ok_or("macro.args")?;
    let s = |k: &str| a.get(k).and_then(Json::as_str).unwrap_or_default();
    let mut extra = JsonMap::new();
    let expansion: omgbase_store::Result<Vec<Op>> = match name {
        "tasks_complete" => r.store.tasks_complete(&strings_of(a.get("blocks"))),
        "sections_append" => Ok(Store::sections_append(s("heading"), s("markdown"))),
        "docs_append" => Ok(Store::docs_append(s("doc"), s("markdown"))),
        "sections_rename" => r.store.sections_rename(s("heading"), s("title")),
        "sections_move" => {
            let to =
                omgbase_mutate::changeset::to_from_json(a.get("to").ok_or("sections_move.to")?)?;
            r.store.sections_move(s("heading"), &to)
        }
        "lists_insert_item" => {
            let at = match a.get("at") {
                Some(Json::String(x)) if x == "start" => At::Start,
                Some(Json::String(x)) if x == "end" => At::End,
                Some(Json::Object(o)) if o.contains_key("before") => {
                    At::Before(o["before"].as_str().unwrap_or_default().to_owned())
                }
                Some(Json::Object(o)) if o.contains_key("after") => {
                    At::After(o["after"].as_str().unwrap_or_default().to_owned())
                }
                _ => return Err("lists_insert_item.at".to_owned()),
            };
            Ok(Store::lists_insert_item(s("anchor"), at, s("markdown")))
        }
        "node_set" => r.store.node_set(s("node"), s("prop"), s("value")),
        "links_repair" | "links_retarget" => {
            let glob = a.get("path_glob").and_then(Json::as_str);
            let plan = if name == "links_repair" {
                let repairs: Vec<LinkRepair> = a
                    .get("repairs")
                    .and_then(Json::as_array)
                    .ok_or("links_repair.repairs")?
                    .iter()
                    .map(|p| LinkRepair {
                        from: p["from"].as_str().unwrap_or_default().to_owned(),
                        to: p["to"].as_str().unwrap_or_default().to_owned(),
                    })
                    .collect();
                r.store.links_repair(&r.repo_id, &repairs, glob)
            } else {
                r.store.links_retarget(&r.repo_id, s("from"), s("to"), glob)
            };
            match plan {
                Ok(p) => {
                    extra = p.extras_json();
                    Ok(p.ops)
                }
                Err(e) => Err(e),
            }
        }
        other => return Err(format!("unknown macro {other}")),
    };
    let ops = match expansion {
        Ok(ops) => ops,
        Err(e) => return error_outcome(&e),
    };
    let mut out = JsonMap::new();
    out.insert(
        "ops".to_owned(),
        Json::Array(ops.iter().map(Op::to_json).collect()),
    );
    for (k, v) in extra {
        out.insert(k, v);
    }
    let outcome = run_apply(r, ops, body)?;
    if let Json::Object(o) = outcome {
        for (k, v) in o {
            out.insert(k, v);
        }
    }
    Ok(Json::Object(out))
}

fn run_docs(r: &mut Runner, body: &JsonMap<String, Json>) -> Result<Json, String> {
    let ctx = DocOpContext {
        repo_id: r.repo_id.clone(),
        actor: body.get("actor").and_then(Json::as_str).map(str::to_owned),
        ts: body
            .get("ts")
            .and_then(Json::as_str)
            .ok_or("docs.ts")?
            .to_owned(),
    };
    if let Some(c) = body.get("create") {
        let fm = c.get("frontmatter").and_then(Json::as_object);
        with_doc_store(r, |store, ds| {
            store
                .docs_create(
                    &ctx,
                    ds,
                    c["path"].as_str().unwrap_or_default(),
                    c["markdown"].as_str().unwrap_or_default(),
                    fm,
                )
                .map(|res| res.to_json())
        })
    } else if let Some(m) = body.get("move") {
        // README §9: a retarget that is reported happened — every block the
        // result names holds other bytes after the move than before it.
        let before = raw_hashes(&r.store);
        let outcome = with_doc_store(r, |store, ds| {
            store
                .docs_move(
                    &ctx,
                    ds,
                    m["doc"].as_str().unwrap_or_default(),
                    m["to_path"].as_str().unwrap_or_default(),
                    // §6 (1.3): the default is `true`; `false` opts out.
                    m.get("retarget_inbound")
                        .and_then(Json::as_bool)
                        .unwrap_or(true),
                )
                .map(|res| res.to_json())
        })?;
        let after = raw_hashes(&r.store);
        for id in strings_of(outcome.pointer("/retargeted/blocks")) {
            if before.get(&id) == after.get(&id) {
                return Err(format!(
                    "move: {id} is reported in retargeted.blocks but its raw did not change"
                ));
            }
        }
        Ok(outcome)
    } else if let Some(d) = body.get("delete") {
        with_doc_store(r, |store, ds| {
            store
                .docs_delete(&ctx, ds, d["doc"].as_str().unwrap_or_default())
                .map(|res| res.to_json())
        })
    } else if let Some(m) = body.get("set_meta") {
        with_doc_store(r, |store, ds| {
            store
                .docs_set_meta(
                    &ctx,
                    ds,
                    m["doc"].as_str().unwrap_or_default(),
                    m.get("set").and_then(Json::as_object),
                    &strings_of(m.get("unset")),
                )
                .map(|res| res.to_json())
        })
    } else {
        Err("docs step names no operation".to_owned())
    }
}

/// The `effects` of a plain step, shape-checked as the surface's compile
/// does (`select::validate_plain`: the §11.1 messages with the §8 shape fixes
/// of 3.4, the anchor fix reading the store); a shape error is the planner's
/// `filter_invalid` and records as the step's error outcome (`Err(outcome)`).
fn effects_of(
    r: &Runner,
    body: &JsonMap<String, Json>,
) -> Result<Result<Vec<Effect>, Json>, String> {
    let raw = body.get("effects").ok_or("effects")?;
    Ok(select::validate_plain(&r.store, raw).map_err(|e| surface_error_outcome(&e)))
}

fn plan_ctx(r: &Runner, ts: &str) -> PlanContext {
    PlanContext {
        repo_id: r.repo_id.clone(),
        ts: ts.to_owned(),
        config: r.config.clone(),
    }
}

/// A step's `select` + `effects` (the templates) + `expect` as the surface's
/// request (§11.8); since 3.2 also a selector-less step whose `effects`
/// carry sugar (a bare target, a `-> ` leader, an `{ oqx }`), which the
/// surface desugars and evaluates in the targets' own rows; `None` for the
/// plain `effects` path.
fn selector_of(body: &JsonMap<String, Json>) -> Result<Option<SelectRequest>, String> {
    SelectRequest::from_args(&Json::Object(body.clone())).map_err(|e| e.to_string())
}

/// A selector step's error as the fixture spells it: `{ code, …listed }` —
/// the same pinned fields as a §8 error's ([`listed_error`]); a
/// `filter_invalid` (the surface's code, not a §8 one) carries no `reason` /
/// `hint`, as the reference's `errorOutcome` keeps none.
fn surface_error_outcome(e: &SurfaceError) -> Json {
    let data = match &e.data {
        Some(Json::Object(d)) => d.clone(),
        _ => JsonMap::new(),
    };
    json!({ "error": listed_error(&e.code, &data) })
}

/// A plain request's planning error with its `fix` (§8, 3.3): the surface's
/// `planning_fix` over the step's `effects` as written — what the catalog
/// does for `apply`/`plan`/`execute` and the reference's `planEffects` does
/// itself. A missing `$new.n` counts the symbols the effects before it
/// allocate through a prefix plan.
fn plain_error_outcome(
    r: &mut Runner,
    ctx: &PlanContext,
    body: &JsonMap<String, Json>,
    m: &MutationError,
) -> Result<Json, String> {
    let Some(raw) = body.get("effects").filter(|v| v.is_array()) else {
        return Ok(json!({ "error": error_json(m) }));
    };
    let req = fixes::Request {
        select: None,
        effects: raw.clone(),
        expect: None,
    };
    let allocated = |i: usize| -> Option<usize> {
        if i == 0 {
            return Some(0);
        }
        let prefix = Effect::list_from_json(&Json::Array(raw.as_array()?[..i].to_vec())).ok()?;
        r.store
            .plan_effects(ctx, &prefix, &r.doc_store)
            .ok()
            .map(|p| p.new_ids.len())
    };
    let fixed = fixes::planning_fix(&req, SurfaceError::from(m.clone()), None, allocated);
    Ok(surface_error_outcome(&fixed))
}

/// An execute-time error with its `fix` (§8, 3.3): a plan that cannot run
/// as it stands re-plans through `apply` over its own core (`replan`); the
/// digest form's mismatch re-plans the request as given.
fn execute_error_outcome(
    m: &MutationError,
    plan: Option<&Json>,
    request: Option<&fixes::Request>,
) -> Result<Json, String> {
    let fix = match (m.code.as_str(), plan, request) {
        ("stale_plan" | "plan_mismatch", Some(plan), _) => fixes::replan(plan),
        ("plan_mismatch", None, Some(req)) => Some(fixes::fix_request(req)),
        _ => None,
    };
    let mut m = m.clone();
    if let Some(fix) = fix
        && !m.data.contains_key("fix")
    {
        m.data.insert("fix".to_owned(), json!(fix));
    }
    Ok(json!({ "error": error_json(&m) }))
}

/// Plan a selector step (§11.8): expand through the surface, plan through
/// the store; `Ok(Err(outcome))` is the step's error outcome.
fn plan_selector(
    r: &mut Runner,
    ctx: &PlanContext,
    req: &SelectRequest,
) -> Result<Result<Plan, Json>, String> {
    match select::plan_selected(&mut r.store, &r.doc_store, ctx, req, HashMap::new()) {
        Ok(plan) => Ok(Ok(plan)),
        Err(e) => Ok(Err(surface_error_outcome(&e))),
    }
}

/// `spec/mutate` §9 (2.3) `plan_effects { effects, select?, expect? }`:
/// `{ plan }` — the Plan minus its preview — or the error. The plan is kept
/// for a later `execute { plan_step }`.
fn run_plan_effects(r: &mut Runner, body: &JsonMap<String, Json>) -> Result<Json, String> {
    let ctx = plan_ctx(r, PLAN_TS);
    let planned = match selector_of(body)? {
        Some(req) => match plan_selector(r, &ctx, &req)? {
            Ok(plan) => Ok(plan),
            Err(outcome) => return Ok(outcome),
        },
        None => match effects_of(r, body)? {
            Ok(effects) => r.store.plan_effects(&ctx, &effects, &r.doc_store),
            Err(outcome) => return Ok(outcome),
        },
    };
    match planned {
        Ok(plan) => {
            let out = json!({ "plan": plan.to_json(false) });
            r.plans.insert(r.step_index, plan);
            Ok(out)
        }
        Err(e) => match e.as_mutation() {
            Some(m) => plain_error_outcome(r, &ctx, body, &m.clone()),
            None => error_outcome(&e),
        },
    }
}

/// §9 (2.3) `execute { ts, plan_step | plan | plan_id + effects, origin,
/// crash_after_commit? }`: `{ receipt }` or the error.
fn run_execute(r: &mut Runner, body: &JsonMap<String, Json>) -> Result<Json, String> {
    let ts = body
        .get("ts")
        .and_then(Json::as_str)
        .ok_or("execute.ts")?
        .to_owned();
    let origin = origin_from(body.get("origin"));
    let ctx = plan_ctx(r, &ts);
    if let Some(plan_id) = body.get("plan_id").and_then(Json::as_str) {
        let plan_id = plan_id.to_owned();
        if let Some(req) = selector_of(body)? {
            // §11.8: the digest form re-runs the selector; a hit that came or
            // went is `plan_mismatch`.
            let mut surfaced: Option<Json> = None;
            let request = fixes::Request {
                select: Some(req.select.clone()),
                effects: req.templates.clone(),
                expect: req.expect.clone(),
            };
            let out = with_doc_store(r, |store, ds| {
                let result: Result<_, SurfaceError> =
                    store.execute_replanned(&ctx, &plan_id, &origin, ds, |store, ds| {
                        select::plan_selected(store, ds, &ctx, &req, HashMap::new())
                    });
                match result {
                    Ok(receipt) => Ok(json!({ "receipt": receipt.to_json() })),
                    Err(mut e) => {
                        // The digest form's mismatch (3.3): the request as given.
                        if e.code == "plan_mismatch"
                            && let Some(d) = e.data.as_mut().and_then(Json::as_object_mut)
                            && !d.contains_key("fix")
                        {
                            d.insert("fix".to_owned(), json!(fixes::fix_request(&request)));
                        }
                        surfaced = Some(surface_error_outcome(&e));
                        Err(omgbase_store::Error::Other(e.to_string()))
                    }
                }
            });
            return match surfaced {
                Some(outcome) => Ok(outcome),
                None => out,
            };
        }
        let effects = match effects_of(r, body)? {
            Ok(effects) => effects,
            Err(outcome) => return Ok(outcome),
        };
        let request = fixes::Request {
            select: None,
            effects: body.get("effects").cloned().unwrap_or(Json::Null),
            expect: None,
        };
        let mut failed: Option<MutationError> = None;
        let out = with_doc_store(r, |store, ds| {
            store
                .execute_by_digest(&ctx, &plan_id, &effects, &origin, ds)
                .map(|receipt| json!({ "receipt": receipt.to_json() }))
                .inspect_err(|e| failed = e.as_mutation().cloned())
        });
        return match failed {
            // A re-plan's own error (a conflict, a stale guard) is a planning
            // error of the request as given; a mismatch re-plans it whole.
            Some(m) if m.code.as_str() == "plan_mismatch" => {
                execute_error_outcome(&m, None, Some(&request))
            }
            Some(m) => plain_error_outcome(r, &ctx, body, &m),
            None => out,
        };
    }
    // The plan form: an earlier step's plan, or an authored object (admitted
    // as a client's would be: version, shape, digest).
    let plan = match body.get("plan") {
        Some(v) => match Plan::admit(v) {
            Ok(plan) => plan,
            Err(Admission::Refused(m)) => {
                // A mismatched plan's fix (3.3): the `apply` over its core.
                let mut m = m;
                if m.code.as_str() == "plan_mismatch"
                    && let Some(fix) = fixes::replan(v)
                {
                    m.data.insert("fix".to_owned(), json!(fix));
                }
                return Ok(json!({ "error": error_json(&m) }));
            }
            Err(Admission::Invalid(msg)) => {
                return Err(format!("execute.plan is not a well-formed plan: {msg}"));
            }
        },
        None => {
            let step = body
                .get("plan_step")
                .and_then(Json::as_u64)
                .ok_or("execute.plan_step")?;
            r.plans
                .get(&usize::try_from(step).map_err(|e| e.to_string())?)
                .cloned()
                .ok_or_else(|| format!("execute: step {step} produced no plan"))?
        }
    };
    let plan_json = plan.to_json(false);
    let mut failed: Option<MutationError> = None;
    let out = with_doc_store(r, |store, ds| {
        store
            .execute_plan(&ctx, &plan, &origin, ds)
            .map(|receipt| json!({ "receipt": receipt.to_json() }))
            .inspect_err(|e| failed = e.as_mutation().cloned())
    });
    match failed {
        Some(m) => execute_error_outcome(&m, Some(&plan_json), None),
        None => out,
    }
}

/// §9 (2.3) `apply_effects { ts, effects, select?, expect?, origin, dry_run?,
/// crash_after_commit? }`: `{ plan }` on a dry run (kept for `plan_step`),
/// else `{ receipt }`; or the error. With a `select` (§11.8) `expect.max` is
/// required unless it is a dry run (the one-shot write must be bounded).
fn run_apply_effects(r: &mut Runner, body: &JsonMap<String, Json>) -> Result<Json, String> {
    let ts = body
        .get("ts")
        .and_then(Json::as_str)
        .ok_or("apply_effects.ts")?
        .to_owned();
    let origin = origin_from(body.get("origin"));
    let dry_run = body.get("dry_run").and_then(Json::as_bool).unwrap_or(false);
    let ctx = plan_ctx(r, &ts);
    let step_index = r.step_index;
    if let Some(req) = selector_of(body)? {
        if !dry_run && req.has_selector() && req.expect.is_none() {
            // The fix (3.3): the same call bounded at the selection's size —
            // the selector compiled (reads only) to count it; a selection the
            // compile refuses reports its own error and fix.
            let counted = select::expand(&mut r.store, &ctx, &r.doc_store, &req, HashMap::new());
            return Ok(surface_error_outcome(&match counted {
                Ok(x) => select::unbounded_apply(&req, x.selection.map_or(0, |s| s.cardinality)),
                Err(e) => e,
            }));
        }
        if dry_run {
            return match plan_selector(r, &ctx, &req)? {
                Ok(plan) => {
                    let json = json!({ "plan": plan.to_json(false) });
                    r.plans.insert(step_index, plan);
                    Ok(json)
                }
                Err(outcome) => Ok(outcome),
            };
        }
        let mut surfaced: Option<Json> = None;
        let out = with_doc_store(r, |store, ds| {
            let result: Result<_, SurfaceError> =
                store.apply_planned(&ctx, &origin, ds, |store, ds| {
                    select::plan_selected(store, ds, &ctx, &req, HashMap::new())
                });
            match result {
                Ok((_, receipt)) => Ok(json!({ "receipt": receipt.to_json() })),
                Err(e) => {
                    surfaced = Some(surface_error_outcome(&e));
                    Err(omgbase_store::Error::Other(e.to_string()))
                }
            }
        });
        return match surfaced {
            Some(outcome) => Ok(outcome),
            None => out,
        };
    }
    let effects = match effects_of(r, body)? {
        Ok(effects) => effects,
        Err(outcome) => return Ok(outcome),
    };
    let mut planned: Option<Plan> = None;
    let mut failed: Option<MutationError> = None;
    let outcome = with_doc_store(r, |store, ds| {
        store
            .apply_effects(&ctx, &effects, &origin, ds, dry_run)
            .map(|out| match out {
                EffectsOutcome::Plan(plan) => {
                    let json = json!({ "plan": plan.to_json(false) });
                    planned = Some(*plan);
                    json
                }
                EffectsOutcome::Receipt(receipt) => json!({ "receipt": receipt.to_json() }),
            })
            .inspect_err(|e| failed = e.as_mutation().cloned())
    });
    if let Some(m) = failed {
        // The one-shot apply fails at plan time (its execute follows the
        // plan in one scope): the planning fix over the effects as written.
        return plain_error_outcome(r, &ctx, body, &m);
    }
    let outcome = outcome?;
    if let Some(plan) = planned {
        r.plans.insert(step_index, plan);
    }
    Ok(outcome)
}

fn run_plan(r: &mut Runner, body: &JsonMap<String, Json>) -> Result<Json, String> {
    let ts = body.get("ts").and_then(Json::as_str).ok_or("plan.ts")?;
    let doc = body.get("doc").and_then(Json::as_str).ok_or("plan.doc")?;
    let content = body
        .get("content")
        .and_then(Json::as_str)
        .ok_or("plan.content")?;
    let config = r.config.clone();
    let opset: Opset = match r.store.plan_update(&r.repo_id, doc, content, &config) {
        Ok(o) => o,
        Err(e) => return error_outcome(&e),
    };
    let mut out = JsonMap::new();
    out.insert("opset".to_owned(), opset.to_json());
    if let Some(before) = body.get("before_apply").and_then(Json::as_array) {
        let mut outcomes = Vec::new();
        for step in before {
            outcomes.push(run_step(r, step)?);
        }
        out.insert("before_apply".to_owned(), Json::Array(outcomes));
    }
    if body.get("apply").and_then(Json::as_bool).unwrap_or(false) {
        // §9 (3.0): the apply half is `apply_effects [set content]` — the
        // same proposed content as one `set { document, field: "content" }`
        // on the opset's document — recording the receipt (or the error).
        let origin = origin_from(body.get("origin"));
        let ctx = plan_ctx(r, ts);
        let effects = [Effect::Set {
            target: Target::Document {
                id: Some(opset.target_doc.clone()),
                path: None,
            },
            field: "content".to_owned(),
            value: json!(content),
            expect: None,
        }];
        let outcome = with_doc_store(r, |store, ds| {
            store
                .apply_effects(&ctx, &effects, &origin, ds, false)
                .map(|out| match out {
                    EffectsOutcome::Plan(plan) => json!({ "plan": plan.to_json(false) }),
                    EffectsOutcome::Receipt(receipt) => json!({ "receipt": receipt.to_json() }),
                })
        })?;
        out.insert("apply".to_owned(), outcome);
    }
    Ok(Json::Object(out))
}

fn run_step(r: &mut Runner, step: &Json) -> Result<Json, String> {
    let obj = step.as_object().ok_or("step")?;
    let (kind, body) = obj.iter().next().ok_or("empty step")?;
    r.crash_after_commit = CRASHABLE_STEPS.contains(&kind.as_str())
        && body
            .get("crash_after_commit")
            .and_then(Json::as_bool)
            .unwrap_or(false);
    match kind.as_str() {
        "observe" => {
            let ts = body["ts"].as_str().ok_or("observe.ts")?;
            let items: Vec<BatchItem> = body["items"]
                .as_array()
                .ok_or("observe.items")?
                .iter()
                .map(|it| BatchItem {
                    path: it["path"].as_str().unwrap_or_default().to_owned(),
                    source: it["source"].as_str().map(str::to_owned),
                })
                .collect();
            let config = r.config.clone();
            let outcomes = r
                .store
                .observe_batch(&r.repo_id, &items, ts, &config)
                .map_err(|e| e.to_string())?;
            for it in &items {
                match &it.source {
                    None => r.doc_store.remove(&it.path).map_err(|e| e.to_string())?,
                    Some(s) => r.doc_store.write(&it.path, s).map_err(|e| e.to_string())?,
                }
                r.pending_disk.remove(&it.path);
            }
            Ok(Json::Array(outcomes.iter().map(outcome_json).collect()))
        }
        "sweep" => {
            let ts = body["ts"].as_str().ok_or("sweep.ts")?;
            let swept = r.store.sweep_pool(ts).map_err(|e| e.to_string())?;
            Ok(json!({ "swept": swept }))
        }
        "gc" => {
            // `spec/store` §9.4 (14.2): the §7 collection, enabled.
            let g = r.store.gc(true).map_err(|e| e.to_string())?;
            Ok(json!({ "gc": {
                "blobs": g.blobs_swept,
                "tree_nodes": g.tree_nodes_swept,
                "same_dispositions": g.same_dispositions_swept,
            } }))
        }
        "exec" => {
            // `spec/store` §9.4 (14.2): authored SQL, verbatim, one transaction.
            let sql = body["sql"].as_array().ok_or("exec.sql")?;
            let tx = r
                .store
                .conn()
                .unchecked_transaction()
                .map_err(|e| e.to_string())?;
            let mut changes = 0usize;
            for statement in sql {
                let s = statement.as_str().ok_or("exec.sql[]")?;
                changes += tx.execute(s, []).map_err(|e| format!("{s}: {e}"))?;
            }
            tx.commit().map_err(|e| e.to_string())?;
            Ok(json!({ "changes": changes }))
        }
        "disk" => {
            let path = body["path"].as_str().ok_or("disk.path")?;
            let source = body["source"].as_str().ok_or("disk.source")?;
            r.doc_store.write(path, source).map_err(|e| e.to_string())?;
            r.pending_disk.insert(path.to_owned());
            Ok(json!({}))
        }
        "history_plan" | "history_export" | "history_attach" | "history_detach" | "read_at" => Err(
            "retention steps (spec/store §9.4, 15.0) are not run by the mutate runner".to_owned(),
        ),
        // `spec/store` §9.4 (Phase 4a): `history_enable` / `history_disable`
        // through the production verbs; the fault device is the store
        // runner's.
        "history_enable" => {
            let ts = body["ts"].as_str().ok_or("history_enable.ts")?;
            let writer_requires = body
                .get("writer_requires")
                .and_then(Json::as_bool)
                .unwrap_or(true);
            let out = r
                .store
                .enable_history(&r.repo_id, ts, writer_requires)
                .map_err(|e| e.to_string())?;
            Ok(json!({ "history": out.to_json() }))
        }
        "history_disable" => {
            let ts = body["ts"].as_str().ok_or("history_disable.ts")?;
            let out = r
                .store
                .disable_history(&r.repo_id, ts)
                .map_err(|e| e.to_string())?;
            Ok(json!({ "history": out.to_json() }))
        }
        "recorder_fault" => Err(
            "the recorder fault device (spec/store §9.4) is run by the store runner only"
                .to_owned(),
        ),
        "materialize" => {
            let done = r
                .store
                .materialize_pending(&r.repo_id, &mut r.doc_store)
                .map_err(|e| e.to_string())?;
            Ok(json!({ "materialized": done }))
        }
        "apply" => {
            let b = body.as_object().ok_or("apply")?;
            let ops = ops_of(b)?;
            run_apply(r, ops, b)
        }
        "macro" => run_macro(r, body.as_object().ok_or("macro")?),
        "docs" => run_docs(r, body.as_object().ok_or("docs")?),
        "plan" => run_plan(r, body.as_object().ok_or("plan")?),
        "plan_effects" => run_plan_effects(r, body.as_object().ok_or("plan_effects")?),
        "execute" => run_execute(r, body.as_object().ok_or("execute")?),
        "apply_effects" => run_apply_effects(r, body.as_object().ok_or("apply_effects")?),
        "canonical" => {
            let value = body.get("value").ok_or("canonical.value")?;
            let json = canonical_json(value);
            Ok(json!({ "json": json, "digest": digest(value) }))
        }
        other => Err(format!("unknown step {other}")),
    }
}

struct Evaluation {
    /// The §9 projection, keyed like a fixture `expect`.
    actual: Json,
    /// Invariant violations, prefixed with the step they were found after.
    problems: Vec<String>,
}

fn run_case_script(c: &Json) -> Result<Evaluation, String> {
    let config = config_from(c.get("config"))?;
    // Phase 2's gate: `OMGBASE_CAPABILITIES=core` runs every script without
    // the semantic bundle.
    let mut store = Store::open_in_memory_with_capabilities(
        Box::new(SequentialMinter::new()),
        omgbase_store::Capabilities::standard_from_env().map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    // The fixture birth clock (`spec/store` §9.4, 17.1): the repository is
    // born before every authored `ts`, with capture on.
    let repo_id = store
        .create_repo_at(FIXTURE_REPO_SLUG, "2000-01-01T00:00:00.000Z")
        .map_err(|e| e.to_string())?;
    let mut r = Runner {
        store,
        repo_id,
        doc_store: MemDocStore::new(),
        pending_disk: HashSet::new(),
        config,
        crash_after_commit: false,
        plans: HashMap::new(),
        step_index: 0,
    };
    let mut steps = Vec::new();
    let mut problems = Vec::new();
    for (i, step) in c["steps"].as_array().ok_or("steps")?.iter().enumerate() {
        r.step_index = i;
        steps.push(run_step(&mut r, step).map_err(|e| format!("step {i}: {e}"))?);
        for p in check_all(&mut r) {
            problems.push(format!("after step {i}: {p}"));
        }
    }
    for p in check_all(&mut r) {
        problems.push(format!("at end: {p}"));
    }
    let mut actual = JsonMap::new();
    actual.insert("steps".to_owned(), Json::Array(steps));
    let files: JsonMap<String, Json> = r
        .doc_store
        .files()
        .iter()
        .map(|(k, v)| (k.clone(), json!(v)))
        .collect();
    actual.insert("files".to_owned(), Json::Object(files));
    for (k, v) in project_store(r.store.conn(), &r.repo_id) {
        actual.insert(k, v);
    }
    Ok(Evaluation {
        actual: Json::Object(actual),
        problems,
    })
}

// ---- projection (§9) --------------------------------------------------------------------

const BLOCK_COLUMNS: &str = "block_id, doc_id, parent_block, order_key, ordinal, depth, ancestor_path, type, attrs, text, raw, raw_hash, norm_hash, trivia, trivia_hash, created_at, updated_at, deleted_at";

fn doc_blocks_preorder(conn: &Connection, doc_id: &str) -> Vec<Json> {
    let rows = query_rows(
        conn,
        &format!("SELECT {BLOCK_COLUMNS} FROM blocks WHERE doc_id = ?1 ORDER BY ordinal, block_id"),
        &[&doc_id],
    );
    let ids: HashSet<String> = rows
        .iter()
        .map(|r| r["block_id"].as_str().unwrap_or_default().to_owned())
        .collect();
    let mut by_parent: BTreeMap<Option<String>, Vec<&Json>> = BTreeMap::new();
    for r in &rows {
        let parent = r["parent_block"]
            .as_str()
            .filter(|p| ids.contains(*p))
            .map(str::to_owned);
        by_parent.entry(parent).or_default().push(r);
    }
    fn walk(
        parent: Option<&str>,
        by_parent: &BTreeMap<Option<String>, Vec<&Json>>,
        out: &mut Vec<Json>,
    ) {
        let key = parent.map(str::to_owned);
        for r in by_parent.get(&key).map_or(&[][..], Vec::as_slice) {
            out.push((*r).clone());
            walk(r["block_id"].as_str(), by_parent, out);
        }
    }
    let mut out = Vec::new();
    walk(None, &by_parent, &mut out);
    out
}

fn project_store(conn: &Connection, repo_id: &str) -> Vec<(String, Json)> {
    let docs = query_rows(
        conn,
        "SELECT doc_id, path, format, head, file_hash, conflicted, leading_trivia, frontmatter_raw, frontmatter_trivia, created_at, updated_at, deleted_at FROM docs WHERE repo_id = ?1 ORDER BY path",
        &[&repo_id],
    );
    let doc_ids: Vec<String> = docs
        .iter()
        .map(|d| str_of(d, "doc_id").to_owned())
        .collect();
    // Phase 4a: a database no repository of which ever enabled capture has no
    // history table — the history projections are `[]` then.
    let history = history_bundle_present(conn).expect("sqlite_master reads");
    let rows = |sql: &str, params: &[&dyn rusqlite::ToSql]| -> Vec<Json> {
        if history {
            query_rows(conn, sql, params)
        } else {
            Vec::new()
        }
    };
    let commits = rows(
        "SELECT commit_id, epoch, seq, ts, origin, actor, reason, batch_id, ops FROM commits WHERE repo_id = ?1 ORDER BY seq",
        &[&repo_id],
    );
    let commit_seq: HashMap<String, i64> = commits
        .iter()
        .map(|c| (str_of(c, "commit_id").to_owned(), int_of(c, "seq")))
        .collect();
    let seq_of = |id: &str| commit_seq.get(id).copied().unwrap_or(i64::MAX);
    // store 17.0 (3d): the api commit's feed row (with its `plan_id`) and one
    // entry per touched document — `created`/`changed`, `moved` with
    // `from_path`, `deleted`.
    let feed = query_rows(
        conn,
        "SELECT epoch, seq, commit_id, ts, origin, actor, reason, batch_id, plan_id FROM feed WHERE repo_id = ?1 ORDER BY seq",
        &[&repo_id],
    );
    let feed_entries = query_rows(
        conn,
        "SELECT epoch, seq, doc_id, path, head, hash, kind, from_path FROM feed_entries WHERE repo_id = ?1 ORDER BY seq, rowid",
        &[&repo_id],
    );
    let mut revisions = rows(
        "SELECT r.rev_id, r.doc_id, r.seq, r.root_tree, r.frontmatter_blob, r.rendered_hash, r.path, r.commit_id, r.archive
         FROM revisions r JOIN docs d ON d.doc_id = r.doc_id WHERE d.repo_id = ?1",
        &[&repo_id],
    );
    revisions.sort_by(|a, b| {
        str_of(a, "doc_id")
            .as_bytes()
            .cmp(str_of(b, "doc_id").as_bytes())
            .then(int_of(a, "seq").cmp(&int_of(b, "seq")))
    });
    let mut blocks = Vec::new();
    for doc_id in &doc_ids {
        for r in doc_blocks_preorder(conn, doc_id) {
            blocks.push(with_json_column(r, "attrs"));
        }
    }
    let by_commit_block_kind = |a: &Json, b: &Json| {
        seq_of(str_of(a, "commit_id"))
            .cmp(&seq_of(str_of(b, "commit_id")))
            .then(
                str_of(a, "block_id")
                    .as_bytes()
                    .cmp(str_of(b, "block_id").as_bytes()),
            )
            .then(
                str_of(a, "kind")
                    .as_bytes()
                    .cmp(str_of(b, "kind").as_bytes()),
            )
    };
    let mut dispositions: Vec<Json> = rows(
        "SELECT x.commit_id, x.block_id, x.kind, x.confidence, x.reason, x.matcher_v, x.detail
         FROM dispositions x JOIN commits c ON c.commit_id = x.commit_id WHERE c.repo_id = ?1",
        &[&repo_id],
    )
    .into_iter()
    .map(|r| with_json_column(r, "detail"))
    .collect();
    dispositions.sort_by(by_commit_block_kind);
    let mut pool = query_rows(
        conn,
        "SELECT block_id, doc_id, raw_hash, norm_hash, type, created_at, deleted_at, expires_ts FROM resurrection_pool WHERE repo_id = ?1",
        &[&repo_id],
    );
    pool.sort_by(|a, b| {
        str_of(a, "expires_ts").cmp(str_of(b, "expires_ts")).then(
            str_of(a, "block_id")
                .as_bytes()
                .cmp(str_of(b, "block_id").as_bytes()),
        )
    });
    let pending = query_rows(
        conn,
        "SELECT path, kind, from_path, doc_id, head, rendered_hash, prior_hash, commit_id, created_at FROM pending_materializations WHERE repo_id = ?1 ORDER BY path",
        &[&repo_id],
    );
    vec![
        ("docs".to_owned(), Json::Array(docs)),
        ("blocks".to_owned(), Json::Array(blocks)),
        ("commits".to_owned(), Json::Array(commits)),
        ("feed".to_owned(), Json::Array(feed)),
        ("feed_entries".to_owned(), Json::Array(feed_entries)),
        ("revisions".to_owned(), Json::Array(revisions)),
        ("dispositions".to_owned(), Json::Array(dispositions)),
        ("resurrection_pool".to_owned(), Json::Array(pool)),
        ("pending_materializations".to_owned(), Json::Array(pending)),
    ]
}

// ---- checks (spec/store §8 + §9 files) ----------------------------------------------------

/// The `files[path] == reconstruct(doc)` check for every live document (a
/// path a `disk` step rewrote is exempt until a commit ingests those bytes;
/// so is a path with a `pending_materializations` row — a crashed phase B'
/// still owes it the file, 14.0), then the store invariants with the file
/// bytes as the last source.
fn check_all(r: &mut Runner) -> Vec<String> {
    let mut problems = Vec::new();
    let mut last_source: HashMap<String, String> = HashMap::new();
    let pending_paths: HashSet<String> = {
        let mut stmt = r
            .store
            .conn()
            .prepare("SELECT path FROM pending_materializations WHERE repo_id = ?1")
            .expect("valid SQL");
        let it = stmt
            .query_map(params![r.repo_id], |row| row.get::<_, String>(0))
            .expect("query runs");
        it.map(|x| x.expect("row reads")).collect()
    };
    let live: Vec<(String, String, Option<Vec<u8>>)> = {
        let mut stmt = r
            .store
            .conn()
            .prepare(
                "SELECT doc_id, path, file_hash FROM docs WHERE repo_id = ?1 AND deleted_at IS NULL AND head IS NOT NULL ORDER BY path",
            )
            .expect("valid SQL");
        let it = stmt
            .query_map(params![r.repo_id], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .expect("query runs");
        it.map(|x| x.expect("row reads")).collect()
    };
    for (doc_id, path, file_hash) in live {
        let bytes = r.doc_store.read(&path).expect("mem store reads");
        if let (Some(b), Some(h)) = (&bytes, &file_hash)
            && sha256(b.as_bytes())[..] == h[..]
        {
            r.pending_disk.remove(&path);
        }
        let reconstructed = r
            .store
            .reconstruct(&doc_id)
            .ok()
            .flatten()
            .unwrap_or_default();
        if r.pending_disk.contains(&path) || pending_paths.contains(&path) {
            last_source.insert(path.clone(), reconstructed);
            continue;
        }
        let Some(bytes) = bytes else {
            problems.push(format!(
                "files: live doc {doc_id} ({path}) has no file in the doc store"
            ));
            continue;
        };
        if reconstructed != bytes {
            problems.push(format!("files: {path} != reconstruct({doc_id})"));
        }
        last_source.insert(path, bytes);
    }
    problems.extend(check_invariants(&r.store, &r.repo_id, &last_source));
    problems
}

struct Rev {
    rev_id: String,
    doc_id: String,
    seq: i64,
    /// `None` once archived (`spec/store` 15.0).
    root_tree: Option<String>,
    frontmatter_blob: Option<String>,
    rendered_hash: Vec<u8>,
    /// The path as of the revision (immutable since 17.0, D11).
    path: String,
    commit_id: String,
    archive: Option<String>,
}

struct Doc {
    doc_id: String,
    path: String,
    head: Option<String>,
    file_hash: Option<Vec<u8>>,
    frontmatter_raw: Option<String>,
    created_at: String,
    updated_at: String,
    deleted_at: Option<String>,
}

fn all_rows<T>(
    conn: &Connection,
    sql: &str,
    params: &[&dyn rusqlite::ToSql],
    f: impl FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
) -> Vec<T> {
    let mut stmt = conn.prepare(sql).expect("valid SQL");
    stmt.query_map(params, f)
        .expect("query runs")
        .map(|r| r.expect("row reads"))
        .collect()
}

/// `spec/store` §8 I1–I10 (the store runner's checker).
fn check_invariants(
    store: &Store,
    repo_id: &str,
    last_source: &HashMap<String, String>,
) -> Vec<String> {
    let conn = store.conn();
    let mut problems = Vec::new();

    // ---- A1 alerts re-derive (17.0, 3e-ii) ------------------------------------------------
    // An active alert names a condition the store can re-derive, or is
    // advisory: after re-deriving the channel at the runner's clock (as
    // every reader of it does — a superseded pending row leaves the backlog
    // alert stale until then), a `materialization_backlog` alert's
    // `detail.oldest` is the `created_at` of a pending row of the repository
    // and `detail.pending` counts at least one; `materialization_failed` and
    // `writer_refused` are advisory (a past event, cleared by the next
    // success). Every alert has a §2.4 `since` and a known severity.
    match omgbase_store::active_alerts(conn, repo_id, &omgbase_store::time::now_ts()) {
        Err(e) => problems.push(format!("A1: the alert channel cannot be read: {e}")),
        Ok(_) => {
            let active: Vec<(String, String, String, String)> = all_rows(
                conn,
                "SELECT code, severity, since, detail FROM alerts WHERE repo_id = ?1 AND cleared_at IS NULL ORDER BY since, code",
                &[&repo_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            );
            for (code, severity, since, detail) in &active {
                if !is_spec_ts(since) {
                    problems.push(format!(
                        "A1: alert {code} has a malformed since {}",
                        Json::String(since.clone())
                    ));
                }
                if !["info", "warning", "error"].contains(&severity.as_str()) {
                    problems.push(format!(
                        "A1: alert {code} has severity {}",
                        Json::String(severity.clone())
                    ));
                }
                if code == omgbase_store::MATERIALIZATION_BACKLOG_ALERT {
                    let d: Json = serde_json::from_str(detail).unwrap_or(Json::Null);
                    let oldest = d.get("oldest").and_then(Json::as_str);
                    let named = oldest.is_some_and(|o| {
                        conn.query_row(
                            "SELECT 1 FROM pending_materializations WHERE repo_id = ?1 AND created_at = ?2",
                            [&repo_id as &dyn rusqlite::ToSql, &o],
                            |_| Ok(()),
                        )
                        .optional()
                        .ok()
                        .flatten()
                        .is_some()
                    });
                    if !named {
                        problems.push(format!(
                            "A1: materialization_backlog names no pending row at {}",
                            d.get("oldest").cloned().unwrap_or(Json::Null)
                        ));
                    }
                    let pending = d.get("pending").and_then(Json::as_i64);
                    if pending.is_none_or(|n| n < 1) {
                        problems.push(format!(
                            "A1: materialization_backlog counts {} pending rows",
                            d.get("pending").cloned().unwrap_or(Json::Null)
                        ));
                    }
                }
            }
        }
    }

    // The composition (`spec/store` §8, §9.6 — Phase 4a): the history
    // invariants are checked when the store carries the module and the
    // bundle's tables exist (`reader`); a core-only run checks C*, F* and A1
    // alone. (The mutate fixtures never toggle capture, so the store runner's
    // coverage bounds reduce to this flag here.)
    let reader = store.history_reader().ok().flatten().is_some();
    let blob_rows: Vec<(Vec<u8>, Vec<u8>, i64)> = if reader {
        all_rows(conn, "SELECT hash, bytes, size FROM blobs", &[], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
    } else {
        Vec::new()
    };
    let blob_hashes: HashSet<String> = blob_rows.iter().map(|b| hex(&b.0)).collect();
    let blob_text: HashMap<String, String> = blob_rows
        .iter()
        .map(|b| (hex(&b.0), String::from_utf8_lossy(&b.1).into_owned()))
        .collect();
    let tree_rows: Vec<(Vec<u8>, String)> = if reader {
        all_rows(conn, "SELECT hash, entries FROM tree_nodes", &[], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
    } else {
        Vec::new()
    };
    let tree_hashes: HashSet<String> = tree_rows.iter().map(|t| hex(&t.0)).collect();
    let node_texts: HashMap<String, &str> = tree_rows
        .iter()
        .map(|t| (hex(&t.0), t.1.as_str()))
        .collect();
    // 16.0: a node is a `[`-form list or a `{"d":…}` delta (§4.1 "Delta nodes").
    let mut nodes: HashMap<String, Node> = HashMap::new();
    let commits: Vec<(String, i64, String)> = if reader {
        all_rows(
            conn,
            "SELECT commit_id, seq, ts FROM commits WHERE repo_id = ?1 ORDER BY ts, seq",
            &[&repo_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
    } else {
        Vec::new()
    };
    let commit_by_id: HashMap<&str, &(String, i64, String)> =
        commits.iter().map(|c| (c.0.as_str(), c)).collect();
    let docs: Vec<Doc> = all_rows(
        conn,
        "SELECT doc_id, path, head, file_hash, frontmatter_raw, created_at, updated_at, deleted_at FROM docs WHERE repo_id = ?1 ORDER BY path",
        &[&repo_id],
        |r| {
            Ok(Doc {
                doc_id: r.get(0)?,
                path: r.get(1)?,
                head: r.get(2)?,
                file_hash: r.get(3)?,
                frontmatter_raw: r.get(4)?,
                created_at: r.get(5)?,
                updated_at: r.get(6)?,
                deleted_at: r.get(7)?,
            })
        },
    );
    let revisions: Vec<Rev> = if reader {
        all_rows(
            conn,
            "SELECT r.rev_id, r.doc_id, r.seq, r.root_tree, r.frontmatter_blob, r.rendered_hash, r.path, r.commit_id, r.archive
             FROM revisions r JOIN docs d ON d.doc_id = r.doc_id WHERE d.repo_id = ?1",
            &[&repo_id],
            |r| {
                Ok(Rev {
                    rev_id: r.get(0)?,
                    doc_id: r.get(1)?,
                    seq: r.get(2)?,
                    root_tree: r.get::<_, Option<Vec<u8>>>(3)?.map(|h| hex(&h)),
                    frontmatter_blob: r.get::<_, Option<Vec<u8>>>(4)?.map(|h| hex(&h)),
                    rendered_hash: r.get(5)?,
                    path: r.get(6)?,
                    commit_id: r.get(7)?,
                    archive: r.get(8)?,
                })
            },
        )
    } else {
        Vec::new()
    };
    // I9 (`spec/store` 15.0): `archive IS NOT NULL` ⇔ `root_tree IS NULL`.
    for r in &revisions {
        if r.archive.is_some() != r.root_tree.is_none() {
            problems.push(format!(
                "I9: revision {} archive/root_tree disagree",
                r.rev_id
            ));
        }
    }
    let rev_by_id: HashMap<&str, &Rev> = revisions.iter().map(|r| (r.rev_id.as_str(), r)).collect();

    // I2
    for (hash, bytes, size) in &blob_rows {
        let h = hex(hash);
        if sha256(bytes)[..] != hash[..] {
            problems.push(format!("I2: blob {h} hash != sha256(bytes)"));
        }
        if *size != bytes.len() as i64 {
            problems.push(format!(
                "I2: blob {h} size {size} != |bytes| {}",
                bytes.len()
            ));
        }
    }
    for (hash, entries) in &tree_rows {
        let h = hex(hash);
        if sha256(entries.as_bytes())[..] != hash[..] {
            problems.push(format!("I2: tree_node {h} hash != sha256(entries)"));
        }
        let Some(node) = parse_node_text(entries) else {
            problems.push(format!(
                "I2: tree_node {h} entries do not parse as §4.1 (full or delta)"
            ));
            continue;
        };
        // 16.0: a `{`-node names only its own `+`/`~` entries; the kept ones are the base's.
        let parsed = explicit_entries(&node);
        for e in &parsed {
            if !blob_hashes.contains(&e.raw_hash_hex) {
                problems.push(format!(
                    "I2: tree_node {h} entry {} raw_hash not in blobs",
                    e.block_id
                ));
            }
            if let Some(t) = &e.trivia_hash_hex
                && !blob_hashes.contains(t)
            {
                problems.push(format!(
                    "I2: tree_node {h} entry {} trivia_hash not in blobs",
                    e.block_id
                ));
            }
            if let Some(c) = &e.child_tree_hash_hex
                && !tree_hashes.contains(c)
            {
                problems.push(format!(
                    "I2: tree_node {h} entry {} child tree not in tree_nodes",
                    e.block_id
                ));
            }
        }
        nodes.insert(h, node);
    }
    for r in &revisions {
        if r.root_tree
            .as_ref()
            .is_some_and(|h| !tree_hashes.contains(h))
        {
            problems.push(format!(
                "I2: revision {} root_tree not in tree_nodes",
                r.rev_id
            ));
        }
        if let Some(fm) = &r.frontmatter_blob {
            if !blob_hashes.contains(fm) {
                problems.push(format!(
                    "I2: revision {} frontmatter_blob not in blobs",
                    r.rev_id
                ));
            } else if blob_text
                .get(fm)
                .is_none_or(|t| parse_frontmatter_blob(t).is_none())
            {
                problems.push(format!(
                    "I2: revision {} frontmatter blob {fm} is neither a raw nor a §4.1 frontmatter delta",
                    r.rev_id
                ));
            }
        }
    }

    // ---- I10 delta nodes (16.0) ----------------------------------------------------------
    // Every live revision's root and frontmatter resolve in context; a
    // delta's previous revision exists and is live; a checkpoint revision is
    // in checkpoint form (a self-contained root, a raw frontmatter); every
    // delta reachable from a live revision is strictly smaller than its full
    // form and is the §4.1 encoding against the predecessor's resolved list.
    let mut resolver = TreeResolver::new(conn);
    let mut resolved_trees: HashMap<String, Rc<ResolvedTree>> = HashMap::new();
    let mut resolved_frontmatter: HashMap<String, String> = HashMap::new();
    for r in &revisions {
        let Some(root_hex) = &r.root_tree else {
            continue;
        };
        let prev = revisions
            .iter()
            .find(|p| p.doc_id == r.doc_id && p.seq == r.seq - 1);
        let root_text = node_texts.get(root_hex.as_str()).copied();
        let fm_text = r
            .frontmatter_blob
            .as_ref()
            .and_then(|h| blob_text.get(h.as_str()).map(String::as_str));
        let root_is_delta = root_text.is_some_and(|t| t.starts_with('{'));
        let fm_is_delta = fm_text.is_some_and(|t| t.starts_with('{'));
        let no_live_base = prev.is_none_or(|p| p.archive.is_some());
        let checkpoint = is_checkpoint_seq(r.seq) || no_live_base;
        if (root_is_delta || fm_is_delta) && no_live_base {
            problems.push(format!(
                "I10: revision {} (seq {}) is a delta but revision {} is {}",
                r.rev_id,
                r.seq,
                r.seq - 1,
                if prev.is_none() {
                    "missing"
                } else {
                    "archived"
                }
            ));
        }
        if checkpoint && fm_is_delta {
            problems.push(format!(
                "I10: checkpoint revision {} (seq {}) has a delta frontmatter",
                r.rev_id, r.seq
            ));
        }
        match resolver.tree(&r.doc_id, r.seq, root_hex) {
            Ok(tree) => {
                if checkpoint && !tree.root.self_contained {
                    problems.push(format!(
                        "I10: checkpoint revision {} (seq {}) root is not self-contained",
                        r.rev_id, r.seq
                    ));
                }
                // The never-larger rule, over every list of the tree.
                let check = |list: &ResolvedList, where_: String, problems: &mut Vec<String>| {
                    if list.form != Form::Delta {
                        return;
                    }
                    let text = node_texts.get(list.hash.as_str()).copied().unwrap_or("");
                    let texts: Vec<String> = list.entries.iter().map(entry_text).collect();
                    let full = full_node_text(&texts);
                    if text.len() >= full.len() {
                        problems.push(format!(
                            "I10: delta node {} ({where_}) is not smaller than its full form ({} >= {})",
                            list.hash,
                            text.len(),
                            full.len()
                        ));
                    }
                };
                check(&tree.root, format!("root of {}", r.rev_id), &mut problems);
                for (block, list) in &tree.by_block {
                    check(
                        list,
                        format!("children of {block} in {}", r.rev_id),
                        &mut problems,
                    );
                }
                // A delta at a non-checkpoint is the Myers script against the base, exactly.
                if let (true, Some(prev_root)) =
                    (root_is_delta, prev.and_then(|p| p.root_tree.as_ref()))
                {
                    match resolver.tree(&r.doc_id, r.seq - 1, prev_root) {
                        Ok(base) => {
                            let want = encode_body_delta(&base.root.texts, &tree.root.texts);
                            if Some(want.as_str()) != root_text {
                                problems.push(format!(
                                    "I10: delta root of {} is not the §4.1 encoding against revision {}",
                                    r.rev_id,
                                    r.seq - 1
                                ));
                            }
                        }
                        Err(e) => problems.push(format!(
                            "I10: base revision {} of {} does not resolve: {e}",
                            r.seq - 1,
                            r.rev_id
                        )),
                    }
                }
                resolved_trees.insert(r.rev_id.clone(), tree);
            }
            Err(e) => problems.push(format!("I10: revision {} does not resolve: {e}", r.rev_id)),
        }
        if let Some(fm_hex) = &r.frontmatter_blob {
            match resolver.frontmatter(&r.doc_id, r.seq, fm_hex) {
                Ok(raw) => {
                    resolved_frontmatter.insert(r.rev_id.clone(), raw.clone());
                    if fm_is_delta && fm_text.is_some_and(|t| t.len() >= raw.len()) {
                        problems.push(format!(
                            "I10: frontmatter delta of {} is not smaller than the raw",
                            r.rev_id
                        ));
                    }
                    if let (true, Some(prev_fm)) =
                        (fm_is_delta, prev.and_then(|p| p.frontmatter_blob.as_ref()))
                    {
                        match resolver.frontmatter(&r.doc_id, r.seq - 1, prev_fm) {
                            Ok(base_raw) => {
                                if Some(encode_frontmatter_delta(&base_raw, &raw).as_str())
                                    != fm_text
                                {
                                    problems.push(format!(
                                        "I10: frontmatter delta of {} is not the §4.1 encoding against revision {}",
                                        r.rev_id,
                                        r.seq - 1
                                    ));
                                }
                            }
                            Err(e) => problems.push(format!(
                                "I10: base frontmatter of {} does not resolve: {e}",
                                r.rev_id
                            )),
                        }
                    }
                }
                Err(e) => problems.push(format!(
                    "I10: frontmatter of {} does not resolve: {e}",
                    r.rev_id
                )),
            }
        }
    }

    // ---- C2 row hashes (17.0): every block's bytes are on its row; C7 the block's clocks ----
    struct BlockStamp {
        block_id: String,
        doc_id: String,
        raw: String,
        raw_hash: Vec<u8>,
        text: String,
        norm_hash: Vec<u8>,
        trivia: Option<String>,
        trivia_hash: Option<Vec<u8>>,
        created_at: String,
        updated_at: String,
        deleted_at: Option<String>,
    }
    let all_blocks: Vec<BlockStamp> = all_rows(
        conn,
        "SELECT b.block_id, b.doc_id, b.raw, b.raw_hash, b.text, b.norm_hash, b.trivia, b.trivia_hash, b.created_at, b.updated_at, b.deleted_at
         FROM blocks b WHERE EXISTS (SELECT 1 FROM docs d WHERE d.doc_id = b.doc_id AND d.repo_id = ?1)",
        &[&repo_id],
        |r| {
            Ok(BlockStamp {
                block_id: r.get(0)?,
                doc_id: r.get(1)?,
                raw: r.get(2)?,
                raw_hash: r.get(3)?,
                text: r.get(4)?,
                norm_hash: r.get(5)?,
                trivia: r.get(6)?,
                trivia_hash: r.get(7)?,
                created_at: r.get(8)?,
                updated_at: r.get(9)?,
                deleted_at: r.get(10)?,
            })
        },
    );
    for b in &all_blocks {
        if sha256(b.raw.as_bytes())[..] != b.raw_hash[..] {
            problems.push(format!("C2: block {} raw_hash != sha256(raw)", b.block_id));
        }
        match (&b.trivia, &b.trivia_hash) {
            (None, None) => {}
            (Some(t), Some(h)) => {
                if sha256(t.as_bytes())[..] != h[..] {
                    problems.push(format!(
                        "C2: block {} trivia_hash != sha256(trivia)",
                        b.block_id
                    ));
                }
            }
            _ => problems.push(format!(
                "C2: block {} trivia and trivia_hash disagree on NULL",
                b.block_id
            )),
        }
        if b.trivia.as_deref() == Some("") {
            problems.push(format!(
                "C2: block {} has an empty trivia instead of NULL",
                b.block_id
            ));
        }
        if sha256(b.text.as_bytes())[..] != b.norm_hash[..] {
            problems.push(format!(
                "C2: block {} norm_hash != sha256(text)",
                b.block_id
            ));
        }
        // C7: a block's timestamps are ordered and bounded by its document's.
        if b.created_at > b.updated_at {
            problems.push(format!(
                "C7: block {} created_at {} > updated_at {}",
                b.block_id, b.created_at, b.updated_at
            ));
        }
    }
    let doc_by_id: HashMap<&str, &Doc> = docs.iter().map(|d| (d.doc_id.as_str(), d)).collect();
    for b in &all_blocks {
        let Some(d) = doc_by_id.get(b.doc_id.as_str()) else {
            continue;
        };
        if d.deleted_at.is_none() && b.deleted_at.is_some() {
            problems.push(format!(
                "C7: live doc {} has a tombstoned block {}",
                d.doc_id, b.block_id
            ));
        }
        if d.deleted_at.is_some() && b.deleted_at.is_none() {
            problems.push(format!(
                "C7: tombstoned doc {} has a live block {}",
                d.doc_id, b.block_id
            ));
        }
        if b.updated_at > d.updated_at {
            problems.push(format!(
                "C7: block {} updated_at {} > its document's {}",
                b.block_id, b.updated_at, d.updated_at
            ));
        }
    }

    // ---- C4 the head, C7 the document's timestamps -----------------------------------------
    for d in &docs {
        if d.created_at > d.updated_at {
            problems.push(format!(
                "C7: doc {} created_at {} > updated_at {}",
                d.doc_id, d.created_at, d.updated_at
            ));
        }
        if d.deleted_at.is_none() && d.head.is_none() {
            problems.push(format!(
                "C4: live doc {} ({}) has no head",
                d.doc_id, d.path
            ));
        }
        if let Some(deleted_at) = &d.deleted_at
            && *deleted_at != d.updated_at
        {
            problems.push(format!(
                "C7: tombstoned doc {} deleted_at {deleted_at} != updated_at {}",
                d.doc_id, d.updated_at
            ));
        }
    }

    // ---- C4 the dense feed, F1–F3 the entries, H4 the log's agreement (17.0, 3d) ----------
    let epoch: Option<String> = conn
        .query_row(
            "SELECT epoch FROM repos WHERE repo_id = ?1",
            params![repo_id],
            |r| r.get(0),
        )
        .optional()
        .expect("query runs");
    if !epoch.as_deref().is_some_and(|e| e.starts_with("ep_")) {
        problems.push(format!(
            "C4: repo {repo_id} has no ep_ epoch ({})",
            epoch.as_deref().unwrap_or("undefined")
        ));
    }
    let epoch = epoch.unwrap_or_default();
    type FeedRowT = (String, i64, String, String, String, String, Option<String>);
    let feed_rows: Vec<FeedRowT> = all_rows(
        conn,
        "SELECT epoch, seq, commit_id, ts, origin, batch_id, plan_id FROM feed WHERE repo_id = ?1 ORDER BY ts, seq",
        &[&repo_id],
        |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
            ))
        },
    );
    let mut feed_by_seq: Vec<&FeedRowT> = feed_rows.iter().collect();
    feed_by_seq.sort_by_key(|r| r.1);
    let oldest = feed_by_seq.first().map_or(0, |r| r.1);
    let head_seq = feed_by_seq.last().map_or(0, |r| r.1);
    if oldest > head_seq {
        problems.push(format!("F2: feed oldest {oldest} > head {head_seq}"));
    }
    if (oldest == 0) != (head_seq == 0) {
        problems.push(format!(
            "F2: feed oldest {oldest} and head {head_seq} disagree on emptiness"
        ));
    }
    for (i, r) in feed_rows.iter().enumerate() {
        let (r_epoch, seq, commit_id, ts, origin, batch_id, plan_id) = r;
        if *seq != oldest + i as i64 {
            problems.push(format!(
                "C4: feed row {commit_id} has seq {seq} at position {i} of (ts, seq) order from oldest {oldest} (the feed is not contiguous)"
            ));
        }
        if *r_epoch != epoch {
            problems.push(format!(
                "C4: feed row {commit_id} carries epoch {r_epoch}, the repo's is {epoch}"
            ));
        }
        if !is_spec_ts(ts) {
            problems.push(format!(
                "C4: feed row {commit_id} ts {ts} is not a §2.4 timestamp"
            ));
        }
        if !commit_id.starts_with("c_") {
            problems.push(format!(
                "C4: feed row seq {seq} commit_id {commit_id} is not a c_ id"
            ));
        }
        if !batch_id.starts_with("c_") {
            problems.push(format!(
                "C4: feed row {commit_id} batch_id {batch_id} is not a c_ id"
            ));
        }
        // The batch id names a feed row of the same epoch at or before this
        // one (D4: the first committing member), unless pruned.
        let batch_row = feed_by_seq.iter().find(|b| b.2 == *batch_id);
        match batch_row {
            Some(b) if b.1 > *seq => problems.push(format!(
                "C4: feed row {commit_id} (seq {seq}) names a later batch {batch_id} (seq {})",
                b.1
            )),
            None if batch_id != commit_id && oldest <= 1 => problems.push(format!(
                "C4: feed row {commit_id} names a batch {batch_id} the feed does not hold"
            )),
            _ => {}
        }
        if let Some(p) = plan_id {
            if p.len() != 64
                || !p
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            {
                problems.push(format!(
                    "C4: feed row {commit_id} plan_id {p} is not 64 hex"
                ));
            }
            if origin != "api" {
                problems.push(format!(
                    "C4: feed row {commit_id} of origin {origin} carries a plan_id"
                ));
            }
        }
    }
    type EntryT = (
        String,
        i64,
        String,
        String,
        Option<String>,
        Option<Vec<u8>>,
        String,
        Option<String>,
    );
    let entries: Vec<EntryT> = all_rows(
        conn,
        "SELECT epoch, seq, doc_id, path, head, hash, kind, from_path FROM feed_entries WHERE repo_id = ?1 ORDER BY seq, rowid",
        &[&repo_id],
        |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
                r.get(7)?,
            ))
        },
    );
    let feed_seqs: HashSet<i64> = feed_by_seq.iter().map(|r| r.1).collect();
    let doc_ids_known: HashSet<&str> = docs.iter().map(|d| d.doc_id.as_str()).collect();
    let mut last_kind_of_doc: HashMap<&str, &str> = HashMap::new();
    for (e_epoch, seq, doc_id, path, head, hash, kind, from_path) in &entries {
        let at = format!("feed entry ({seq}, {doc_id})");
        if !feed_seqs.contains(seq) {
            problems.push(format!("F1: {at} has no feed row"));
        }
        if *e_epoch != epoch {
            problems.push(format!("F1: {at} carries epoch {e_epoch}"));
        }
        if !doc_ids_known.contains(doc_id.as_str()) {
            problems.push(format!("F1: {at} names no docs row"));
        }
        if kind == "deleted" {
            if head.is_some() || hash.is_some() {
                problems.push(format!("F3: {at} is deleted but carries a head or a hash"));
            }
        } else {
            if head.is_none() || hash.is_none() {
                problems.push(format!("F3: {at} ({kind}) lacks a head or a hash"));
            }
            if let Some(h) = head
                && !h.starts_with("r_")
            {
                problems.push(format!("F3: {at} head {h} is not an r_ id"));
            }
        }
        if (kind == "moved") != from_path.is_some() {
            problems.push(format!(
                "F3: {at} from_path {} disagrees with kind {kind}",
                from_path.as_deref().unwrap_or("null")
            ));
        }
        if kind == "moved" && from_path.as_deref() == Some(path.as_str()) {
            problems.push(format!("F3: {at} moved from its own path {path}"));
        }
        // The kinds in sequence per document (over the retained feed): a
        // `created` follows nothing or a `deleted`; a `changed`/`moved` never
        // follows a `deleted`.
        let prev = last_kind_of_doc.get(doc_id.as_str()).copied();
        if kind == "created"
            && let Some(prev) = prev
            && prev != "deleted"
        {
            problems.push(format!(
                "F3: {at} is created but the document's previous entry is {prev}"
            ));
        }
        if (kind == "changed" || kind == "moved") && prev == Some("deleted") {
            problems.push(format!(
                "F3: {at} is {kind} right after a deleted entry (a revival is created)"
            ));
        }
        last_kind_of_doc.insert(doc_id.as_str(), kind.as_str());
    }
    // F1: every head still within retention has its entry. When nothing was
    // pruned (oldest ≤ 1) every live doc's head and every tombstone's deletion
    // appear; after a prune only the documents whose last change is younger
    // than the oldest retained row are checked.
    let oldest_ts: Option<&str> = feed_by_seq.first().map(|r| r.3.as_str());
    let heads_in_feed: HashSet<&str> = entries.iter().filter_map(|e| e.4.as_deref()).collect();
    let deleted_in_feed: HashSet<&str> = entries
        .iter()
        .filter(|e| e.6 == "deleted")
        .map(|e| e.2.as_str())
        .collect();
    for d in &docs {
        let within = oldest <= 1 || oldest_ts.is_some_and(|t| d.updated_at.as_str() > t);
        if !within {
            continue;
        }
        if d.deleted_at.is_none()
            && let Some(head) = &d.head
            && !heads_in_feed.contains(head.as_str())
        {
            problems.push(format!(
                "F1: live doc {} ({}) head {head} appears in no feed entry",
                d.doc_id, d.path
            ));
        }
        if d.deleted_at.is_some() && !deleted_in_feed.contains(d.doc_id.as_str()) {
            problems.push(format!(
                "F1: tombstoned doc {} ({}) has no deleted entry",
                d.doc_id, d.path
            ));
        }
        // C7: the document's updated_at is the ts of the feed row whose entry
        // carries its head.
        if d.deleted_at.is_none()
            && let Some(head) = &d.head
            && let Some(e) = entries
                .iter()
                .find(|e| e.4.as_deref() == Some(head.as_str()))
            && let Some(row) = feed_by_seq.iter().find(|r| r.1 == e.1)
            && row.3 != d.updated_at
        {
            problems.push(format!(
                "C7: doc {} updated_at {} != the ts {} of the feed row carrying its head",
                d.doc_id, d.updated_at, row.3
            ));
        }
    }
    // H4: the recorder's `commits` agree with the feed on every retained seq
    // (with the module; Phase 4a).
    let commit_rows: Vec<(String, String, i64, String)> = if reader {
        all_rows(
            conn,
            "SELECT commit_id, epoch, seq, batch_id FROM commits WHERE repo_id = ?1 ORDER BY seq",
            &[&repo_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
    } else {
        Vec::new()
    };
    let commit_by_seq: HashMap<i64, &(String, String, i64, String)> =
        commit_rows.iter().map(|c| (c.2, c)).collect();
    for r in &feed_by_seq {
        match commit_by_seq.get(&r.1) {
            None => {
                if reader {
                    problems.push(format!(
                        "H4: feed row {} (seq {}) has no commits row",
                        r.2, r.1
                    ));
                }
            }
            Some(c) if c.0 != r.2 || c.1 != r.0 || c.3 != r.5 => problems.push(format!(
                "H4: commits row at seq {} ({}, {}, {}) disagrees with the feed ({}, {}, {})",
                r.1, c.0, c.1, c.3, r.2, r.0, r.5
            )),
            Some(_) => {}
        }
    }
    for c in &commit_rows {
        if c.1 != epoch {
            problems.push(format!("H4: commit {} carries epoch {}", c.0, c.1));
        }
    }

    // ---- C8 pending rows (17.0, M4): self-contained against the current rows ----------------
    // A `write`/`rename` row names a live document's current head and the
    // bytes that head renders to (`rendered_hash == docs.file_hash ==
    // sha256(reconstruct)`); a `remove` row names a tombstoned document, no
    // head, no prior, the bytes it owes an unlink (`docs.file_hash` before the
    // tombstone). `prior_hash` is defined, not derivable (the bytes it names
    // left the store), so only its nullness is checked. Kind and `from_path`
    // agree; `commit_id` is a `c_` id and, with capture on, a `commits` row
    // whose `ts` is `created_at`.
    type PendingRowT = (
        String,
        String,
        Option<String>,
        String,
        Option<String>,
        Vec<u8>,
        Option<Vec<u8>>,
        String,
        String,
    );
    let pending_rows: Vec<PendingRowT> = all_rows(
        conn,
        "SELECT path, kind, from_path, doc_id, head, rendered_hash, prior_hash, commit_id, created_at FROM pending_materializations WHERE repo_id = ?1 ORDER BY path",
        &[&repo_id],
        |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
                r.get(7)?,
                r.get(8)?,
            ))
        },
    );
    for (path, kind, from_path, doc_id, head, rendered_hash, prior_hash, commit_id, created_at) in
        &pending_rows
    {
        let at = format!("pending {kind} at {path}");
        let Some(d) = doc_by_id.get(doc_id.as_str()) else {
            problems.push(format!("C8: {at} names no docs row ({doc_id})"));
            continue;
        };
        if (kind == "rename") != from_path.is_some() {
            problems.push(format!(
                "C8: {at} from_path {from_path:?} disagrees with its kind"
            ));
        }
        if !is_spec_ts(created_at) {
            problems.push(format!(
                "C8: {at} created_at {created_at} is not a §2.4 timestamp"
            ));
        }
        if !commit_id.starts_with("c_") {
            problems.push(format!("C8: {at} commit_id {commit_id} is not a c_ id"));
        }
        if let Some((_, _, ts)) = commit_by_id.get(commit_id.as_str())
            && ts != created_at
        {
            problems.push(format!(
                "C8: {at} created_at {created_at} != its commit's ts {ts}"
            ));
        }
        if kind == "remove" {
            if let Some(head) = head {
                problems.push(format!("C8: {at} carries a head ({head})"));
            }
            if prior_hash.is_some() {
                problems.push(format!("C8: {at} carries a prior_hash"));
            }
            if d.deleted_at.is_none() {
                problems.push(format!("C8: {at} names a live document"));
            }
            if let Some(file_hash) = &d.file_hash
                && file_hash[..] != rendered_hash[..]
            {
                problems.push(format!(
                    "C8: {at} rendered_hash != the tombstoned document's file_hash"
                ));
            }
            continue;
        }
        if d.deleted_at.is_some() {
            problems.push(format!("C8: {at} names a tombstoned document"));
        }
        if head.is_none() || *head != d.head {
            problems.push(format!("C8: {at} head {head:?} != docs.head {:?}", d.head));
        }
        if d.file_hash.as_deref() != Some(&rendered_hash[..]) {
            problems.push(format!("C8: {at} rendered_hash != docs.file_hash"));
        }
        let bytes = store.reconstruct(doc_id).ok().flatten();
        if bytes.is_none_or(|b| sha256(b.as_bytes())[..] != rendered_hash[..]) {
            problems.push(format!(
                "C8: {at} reconstruct(doc) does not hash to rendered_hash"
            ));
        }
    }

    // ---- C1 convergence from the rows; H1/H3 the recorder's capture agrees with the head ----
    for d in &docs {
        let (Some(head), None) = (&d.head, &d.deleted_at) else {
            continue;
        };
        let at = format!("doc {} ({})", d.doc_id, d.path);
        let source = last_source.get(&d.path);
        match source {
            None => problems.push(format!(
                "C1: {at} is live but no source was observed for its path"
            )),
            Some(source) => {
                let want = sha256(source.as_bytes());
                if d.file_hash.as_deref() != Some(&want[..]) {
                    problems.push(format!("C1: {at} file_hash != sha256(source)"));
                }
                if store.reconstruct(&d.doc_id).ok().flatten().as_deref() != Some(source.as_str()) {
                    problems.push(format!("C1: {at} reconstruct(doc) != source"));
                }
            }
        }
        // H1: with capture on, the head IS a captured revision — same path,
        // same bytes, the same commit instant as `updated_at` — and
        // reconstruct at it reproduces the source; without the module nothing
        // is owed (Phase 4a).
        let Some(rev) = rev_by_id.get(head.as_str()) else {
            if reader {
                problems.push(format!(
                    "H1: {at} head {head} has no revisions row (capture disagrees with the head)"
                ));
            }
            continue;
        };
        let Some(root_tree) = rev.root_tree.as_deref() else {
            problems.push(format!("H1: {at} head {head} is archived (never prunable)"));
            continue;
        };
        if rev.path != d.path {
            problems.push(format!(
                "H1: {at} revision {head} carries path {}",
                rev.path
            ));
        }
        if let Some(file_hash) = &d.file_hash
            && rev.rendered_hash[..] != file_hash[..]
        {
            problems.push(format!(
                "H1: {at} revision {head} rendered_hash != file_hash"
            ));
        }
        if let Some((_, _, ts)) = commit_by_id.get(rev.commit_id.as_str())
            && *ts != d.updated_at
        {
            problems.push(format!(
                "C7: {at} updated_at {} != the head commit's ts {ts}",
                d.updated_at
            ));
        }
        if let Some(source) = source {
            match store.read_at_revision(&d.doc_id, head).ok().flatten() {
                None => problems.push(format!("H1: {at} reconstruct at {head} returned nothing")),
                Some(read) => {
                    if read.content != *source {
                        problems.push(format!("H1: {at} reconstruct at {head} != source"));
                    }
                    if !read.rendered_hash_match {
                        problems.push(format!(
                            "H1: {at} rendered_hash_match is false at the current revision"
                        ));
                    }
                }
            }
        }
        // H3 (frontmatter): the row's current frontmatter equals the head
        // revision's resolved one.
        let fm_resolved = match &rev.frontmatter_blob {
            Some(_) => resolved_frontmatter.get(rev.rev_id.as_str()).cloned(),
            None => None,
        };
        if fm_resolved != d.frontmatter_raw {
            problems.push(format!(
                "H3: {at} frontmatter_raw differs from the head revision's resolved frontmatter"
            ));
        }

        // H3: live rows as a tree vs the head revision's resolved Merkle tree.
        let live = query_rows(
            conn,
            &format!("SELECT {BLOCK_COLUMNS} FROM blocks WHERE doc_id = ?1 AND deleted_at IS NULL"),
            &[&d.doc_id],
        );
        let live_ids: HashSet<&str> = live.iter().map(|r| str_of(r, "block_id")).collect();
        let mut children: BTreeMap<Option<String>, Vec<&Json>> = BTreeMap::new();
        for r in &live {
            children
                .entry(r["parent_block"].as_str().map(str::to_owned))
                .or_default()
                .push(r);
        }
        for list in children.values_mut() {
            list.sort_by(|a, b| {
                str_of(a, "order_key")
                    .as_bytes()
                    .cmp(str_of(b, "order_key").as_bytes())
            });
        }
        for parent in children.keys().flatten() {
            if !live_ids.contains(parent.as_str()) {
                problems.push(format!(
                    "C3: {at} live rows name a parent {parent} that is not live"
                ));
            }
        }
        #[allow(clippy::too_many_arguments)]
        fn compare(
            tree_hex: Option<&str>,
            parent: Option<&Json>,
            depth: i64,
            ancestor_path: &str,
            at: &str,
            children: &BTreeMap<Option<String>, Vec<&Json>>,
            resolved: &ResolvedTree,
            problems: &mut Vec<String>,
        ) {
            let parent_id = parent.map(|p| str_of(p, "block_id").to_owned());
            let rows = children.get(&parent_id).map_or(&[][..], Vec::as_slice);
            // 16.0: the tree compared is the head revision's RESOLVED tree.
            let empty: Vec<TreeEntry> = Vec::new();
            let entries: &[TreeEntry] = match (tree_hex, &parent_id) {
                (None, _) => &empty,
                (Some(_), None) => &resolved.root.entries,
                (Some(_), Some(p)) => resolved
                    .by_block
                    .get(p)
                    .map_or(&empty[..], |l| &l.entries[..]),
            };
            let where_ = match &parent_id {
                Some(p) => format!("{at} under {p}"),
                None => format!("{at} top level"),
            };
            if rows.len() != entries.len() {
                problems.push(format!(
                    "H3: {where_}: {} live rows vs {} tree entries",
                    rows.len(),
                    entries.len()
                ));
                return;
            }
            for (i, (r, e)) in rows.iter().zip(entries).enumerate() {
                if str_of(r, "block_id") != e.block_id {
                    problems.push(format!(
                        "H3: {where_}[{i}]: block {} vs tree entry {}",
                        str_of(r, "block_id"),
                        e.block_id
                    ));
                }
                if str_of(r, "type") != e.kind {
                    problems.push(format!(
                        "H3: {where_}[{i}]: type {} vs {}",
                        str_of(r, "type"),
                        e.kind
                    ));
                }
                if str_of(r, "raw_hash") != e.raw_hash_hex {
                    problems.push(format!(
                        "H3: {where_}[{i}]: raw_hash differs from the tree entry"
                    ));
                }
                if r["trivia_hash"].as_str() != e.trivia_hash_hex.as_deref() {
                    problems.push(format!(
                        "H3: {where_}[{i}]: trivia_hash differs from the tree entry"
                    ));
                }
                if int_of(r, "ordinal") != i as i64 {
                    problems.push(format!(
                        "C3: {where_}[{i}]: ordinal {} (order_key order says {i})",
                        int_of(r, "ordinal")
                    ));
                }
                if int_of(r, "depth") != depth {
                    problems.push(format!(
                        "C3: {where_}[{i}]: depth {} != {depth}",
                        int_of(r, "depth")
                    ));
                }
                if str_of(r, "ancestor_path") != ancestor_path {
                    problems.push(format!(
                        "C3: {where_}[{i}]: ancestor_path {} != {ancestor_path}",
                        str_of(r, "ancestor_path")
                    ));
                }
                let attrs: Json = serde_json::from_str(str_of(r, "attrs")).unwrap_or(Json::Null);
                if let Some(diff) = deep_eq_tol(&attrs, &e.attrs, "attrs", 0.0) {
                    problems.push(format!(
                        "H3: {where_}[{i}]: attrs differ from the tree entry ({diff})"
                    ));
                }
                compare(
                    e.child_tree_hash_hex.as_deref(),
                    Some(r),
                    depth + 1,
                    &format!("{ancestor_path}{}/", str_of(r, "block_id")),
                    at,
                    children,
                    resolved,
                    problems,
                );
            }
        }
        let Some(resolved) = resolved_trees.get(rev.rev_id.as_str()) else {
            problems.push(format!(
                "H3: {at} head revision {} did not resolve",
                rev.rev_id
            ));
            continue;
        };
        compare(
            Some(root_tree),
            None,
            0,
            "/",
            &at,
            &children,
            resolved,
            &mut problems,
        );
    }

    // I4
    for (i, (commit_id, seq, _)) in commits.iter().enumerate() {
        if *seq != i as i64 + 1 {
            problems.push(format!(
                "I4: commit {commit_id} has seq {seq} at position {} in (ts, seq) order",
                i + 1
            ));
        }
    }
    for d in &docs {
        let mut revs: Vec<&Rev> = revisions.iter().filter(|r| r.doc_id == d.doc_id).collect();
        revs.sort_by_key(|r| r.seq);
        for (i, r) in revs.iter().enumerate() {
            if r.seq != i as i64 + 1 {
                problems.push(format!(
                    "I4: revision {} of {} has seq {}, expected {}",
                    r.rev_id,
                    d.doc_id,
                    r.seq,
                    i + 1
                ));
            }
        }
        match revs.last() {
            Some(last) if d.head.as_deref() != Some(last.rev_id.as_str()) => {
                problems.push(format!(
                    "I4: doc {} head {:?} is not its greatest-seq revision",
                    d.doc_id, d.head
                ));
            }
            None if d.head.is_some() && reader => {
                problems.push(format!("I4: doc {} has head but no revisions", d.doc_id));
            }
            _ => {}
        }
    }

    // I5
    let mut marked_trees: HashSet<String> = HashSet::new();
    let mut marked_blobs: HashSet<String> = HashSet::new();
    let mut stack: Vec<String> = revisions
        .iter()
        .filter_map(|r| r.root_tree.clone())
        .collect();
    for r in &revisions {
        if let Some(fm) = &r.frontmatter_blob {
            marked_blobs.insert(fm.clone());
        }
    }
    while let Some(h) = stack.pop() {
        if !marked_trees.insert(h.clone()) {
            continue;
        }
        // 16.0: the EXPLICIT mark — a node marks the entries its own text
        // carries (all of a `[`-node's, the `+`/`~` of a `{`-node); the kept
        // entries are the base revision's to mark, and I10 says the base is live.
        for e in nodes.get(&h).map(explicit_entries).unwrap_or_default() {
            marked_blobs.insert(e.raw_hash_hex);
            if let Some(t) = e.trivia_hash_hex {
                marked_blobs.insert(t);
            }
            if let Some(c) = e.child_tree_hash_hex {
                stack.push(c);
            }
        }
    }
    for h in &tree_hashes {
        if !marked_trees.contains(h) {
            problems.push(format!(
                "I5: tree_node {h} is unreachable from every revision"
            ));
        }
    }
    for h in &blob_hashes {
        if !marked_blobs.contains(h) {
            problems.push(format!("I5: blob {h} is unreachable from every revision"));
        }
    }
    if let Ok(dry) = store.gc_dry_run()
        && (dry.blobs_swept != 0 || dry.tree_nodes_swept != 0)
    {
        problems.push(format!(
            "I5: the implementation's GC would sweep {} blobs and {} tree nodes",
            dry.blobs_swept, dry.tree_nodes_swept
        ));
    }

    // I6
    let live_doc_of = |block_id: &str| -> Option<String> {
        conn.query_row(
            "SELECT doc_id FROM blocks WHERE block_id = ?1 AND deleted_at IS NULL",
            params![block_id],
            |r| r.get(0),
        )
        .optional()
        .expect("query runs")
    };
    // C6 (17.0; I6 restated over the row's own `deleted_at`).
    let pool: Vec<(String, String, String, String)> = all_rows(
        conn,
        "SELECT block_id, created_at, deleted_at, expires_ts FROM resurrection_pool WHERE repo_id = ?1",
        &[&repo_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    );
    for (block_id, created_at, deleted_at, expires_ts) in &pool {
        if omgbase_store::time::parse_ms(deleted_at).is_err() {
            problems.push(format!(
                "C6: pool row {block_id} deleted_at {deleted_at} is not a §2.4 timestamp"
            ));
        }
        let want = omgbase_store::time::pool_expiry(deleted_at).unwrap_or_default();
        if *expires_ts != want {
            problems.push(format!(
                "C6: pool row {block_id} expires_ts {expires_ts} != deleted_at {deleted_at} + 30 days"
            ));
        }
        if created_at > deleted_at {
            problems.push(format!(
                "C6: pool row {block_id} created_at {created_at} > deleted_at {deleted_at}"
            ));
        }
        if live_doc_of(block_id).is_some() {
            problems.push(format!("C6: pool row {block_id} has a live blocks row"));
        }
    }

    // ---- C5 claims (17.0, §2.1) -------------------------------------------------------------
    // Every id a core row of the repo carries names an `id_claims` row with the
    // core's bit; a pool id is claimed; no claim has `holders = 0`; H6 — every
    // id a history row names has the recorder's bit.
    let claim_of = |id: &str| -> Option<i64> {
        conn.query_row(
            "SELECT holders FROM id_claims WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )
        .optional()
        .expect("query runs")
    };
    let mut core_ids: Vec<(&str, String)> = Vec::new();
    for d in &docs {
        core_ids.push(("d", d.doc_id.clone()));
        if let Some(head) = &d.head {
            core_ids.push(("r", head.clone()));
        }
    }
    for block_id in all_rows(
        conn,
        "SELECT b.block_id FROM blocks b JOIN docs d ON d.doc_id = b.doc_id WHERE d.repo_id = ?1",
        &[&repo_id],
        |r| r.get::<_, String>(0),
    ) {
        core_ids.push(("b", block_id));
    }
    for (block_id, ..) in &pool {
        core_ids.push(("b", block_id.clone()));
    }
    for node_id in all_rows(
        conn,
        "SELECT node_id FROM external_nodes WHERE repo_id = ?1",
        &[&repo_id],
        |r| r.get::<_, String>(0),
    ) {
        core_ids.push(("x", node_id));
    }
    for edge_id in all_rows(
        conn,
        "SELECT edge_id FROM edges WHERE repo_id = ?1",
        &[&repo_id],
        |r| r.get::<_, String>(0),
    ) {
        core_ids.push(("e", edge_id));
    }
    core_ids.push(("rp", repo_id.to_owned()));
    // 17.0 (3d): the epoch, every retained feed row's commit and batch, every
    // retained entry's head.
    if !epoch.is_empty() {
        core_ids.push(("ep", epoch.clone()));
    }
    for r in &feed_by_seq {
        core_ids.push(("c", r.2.clone()));
        core_ids.push(("c", r.5.clone()));
    }
    for e in &entries {
        if let Some(h) = &e.4 {
            core_ids.push(("r", h.clone()));
        }
    }
    for (prefix, id) in &core_ids {
        match claim_of(id) {
            None => problems.push(format!(
                "C5: {prefix} {id} names a core row but has no id_claims row"
            )),
            Some(holders) if holders & 1 == 0 => problems.push(format!(
                "C5: claim {id} ({prefix}) lacks the core's bit (holders {holders})"
            )),
            Some(_) => {}
        }
    }
    let claims: Vec<(String, String, i64, String)> = all_rows(
        conn,
        "SELECT id, prefix, holders, minted_at FROM id_claims WHERE repo_id = ?1",
        &[&repo_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    );
    for (id, prefix, holders, minted_at) in &claims {
        if *holders == 0 {
            problems.push(format!("C5: claim {id} has holders = 0"));
        }
        if !id.starts_with(&format!("{prefix}_")) {
            problems.push(format!("C5: claim {id} is filed under prefix {prefix}"));
        }
        if !is_spec_ts(minted_at) {
            problems.push(format!(
                "C5: claim {id} minted_at {minted_at} is not a §2.4 timestamp"
            ));
        }
    }
    let unheld: Vec<String> = if !reader {
        Vec::new()
    } else {
        all_rows(
        conn,
        "SELECT DISTINCT bc.block_id AS id FROM block_changes bc JOIN commits c ON c.commit_id = bc.commit_id WHERE c.repo_id = ?1 AND bc.block_id != 'DOC'
           AND NOT EXISTS (SELECT 1 FROM id_claims ic WHERE ic.id = bc.block_id AND (ic.holders & 2) != 0)
         UNION SELECT r.rev_id FROM revisions r JOIN docs d ON d.doc_id = r.doc_id WHERE d.repo_id = ?1
           AND NOT EXISTS (SELECT 1 FROM id_claims ic WHERE ic.id = r.rev_id AND (ic.holders & 2) != 0)
         UNION SELECT DISTINCT r.doc_id FROM revisions r JOIN docs d ON d.doc_id = r.doc_id WHERE d.repo_id = ?1
           AND NOT EXISTS (SELECT 1 FROM id_claims ic WHERE ic.id = r.doc_id AND (ic.holders & 2) != 0)
         UNION SELECT c.commit_id FROM commits c WHERE c.repo_id = ?1
           AND NOT EXISTS (SELECT 1 FROM id_claims ic WHERE ic.id = c.commit_id AND (ic.holders & 2) != 0)
         ORDER BY 1",
        &[&repo_id],
        |r| r.get(0),
    )
    };
    for id in unheld {
        problems.push(format!(
            "H6: {id} is named by a history row but its claim lacks the recorder's bit"
        ));
    }
    // Without the module nothing below applies (README §9.6): the
    // dispositions and the projection rules are the recorder's.
    if !reader {
        return problems;
    }

    // I7
    let dispositions: Vec<(String, String, String)> = all_rows(
        conn,
        "SELECT x.commit_id, x.block_id, x.kind FROM dispositions x JOIN commits c ON c.commit_id = x.commit_id WHERE c.repo_id = ?1",
        &[&repo_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    );
    for (commit_id, block_id, kind) in &dispositions {
        if !commit_by_id.contains_key(commit_id.as_str()) {
            problems.push(format!(
                "I7: disposition {block_id}/{kind} names a missing commit {commit_id}"
            ));
        }
    }
    // The live docs whose current revision each commit wrote: one on the
    // observe path, N for an `api` changeset (spec/store §5.4 "The api
    // path", 13.7).
    let mut current_docs_of: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
    for d in &docs {
        let (Some(head), None) = (&d.head, &d.deleted_at) else {
            continue;
        };
        let Some(rev) = rev_by_id.get(head.as_str()) else {
            continue;
        };
        current_docs_of
            .entry(rev.commit_id.as_str())
            .or_default()
            .insert(d.doc_id.as_str());
    }
    for (commit, doc_ids) in &current_docs_of {
        let label = doc_ids.iter().copied().collect::<Vec<_>>().join(",");
        for (commit_id, block_id, kind) in &dispositions {
            if commit_id != commit || block_id == "DOC" {
                continue;
            }
            let row = live_doc_of(block_id);
            let live_here = row.as_deref().is_some_and(|d| doc_ids.contains(d));
            let gone = kind == "deleted" || kind == "merged_into";
            if gone && live_here {
                problems.push(format!(
                    "I7: {kind} block {block_id} of {commit_id} is still live in {}",
                    row.as_deref().unwrap_or("")
                ));
            }
            if !gone && !live_here {
                problems.push(format!(
                    "I7: {kind} block {block_id} of {commit_id} is not live in {label}"
                ));
            }
        }
    }
    // 14.2: `same` is never persisted (`spec/store` §5.4 step 10; the §7
    // sweep removes a 14.1 store's), and a block's rows are its own history —
    // so every live block has at least one (its `inserted`, lineage or
    // resurrection row).
    for (commit_id, block_id, kind) in &dispositions {
        if kind == "same" {
            problems.push(format!(
                "I7: disposition {block_id} of {commit_id} is a persisted `same`"
            ));
        }
    }
    // 17.0: qualified by H6 — a block whose commit was wholly archived has no
    // row left; the recorder's hold on its claim is what remains.
    let unchanged: Vec<String> = all_rows(
        conn,
        "SELECT b.block_id FROM blocks b JOIN docs d ON d.doc_id = b.doc_id WHERE d.repo_id = ?1 AND b.deleted_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM block_changes bc WHERE bc.block_id = b.block_id)
           AND NOT EXISTS (SELECT 1 FROM id_claims ic WHERE ic.id = b.block_id AND (ic.holders & 2) != 0) ORDER BY b.block_id",
        &[&repo_id],
        |r| r.get(0),
    );
    for block_id in unchanged {
        problems.push(format!(
            "I7: live block {block_id} has no block_changes row and no recorder hold on its claim"
        ));
    }

    // I8
    for d in &docs {
        if d.deleted_at.is_some() {
            continue;
        }
        let tops: Vec<(String, i64, String, Option<i64>)> = all_rows(
            conn,
            "SELECT block_id, ordinal, type, json_extract(attrs, '$.level') FROM blocks WHERE doc_id = ?1 AND parent_block IS NULL AND deleted_at IS NULL ORDER BY ordinal",
            &[&d.doc_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        );
        let max_ordinal = tops.last().map_or(-1, |t| t.1);
        let headings: Vec<&(String, i64, String, Option<i64>)> =
            tops.iter().filter(|t| t.2 == "heading").collect();
        let want: Vec<Json> = headings
            .iter()
            .enumerate()
            .map(|(i, h)| {
                let level = h.3.unwrap_or(1);
                let last = headings[i + 1..]
                    .iter()
                    .find(|n| n.3.unwrap_or(1) <= level)
                    .map_or(max_ordinal, |n| n.1 - 1);
                json!({ "heading_block": h.0, "doc_id": d.doc_id, "level": level, "first_ordinal": h.1, "last_ordinal": last })
            })
            .collect();
        let have = query_rows(
            conn,
            "SELECT heading_block, doc_id, level, first_ordinal, last_ordinal FROM sections WHERE doc_id = ?1 ORDER BY first_ordinal",
            &[&d.doc_id],
        );
        if let Some(diff) = deep_eq_tol(&Json::Array(have), &Json::Array(want), "sections", 0.0) {
            problems.push(format!(
                "I8: sections of {} differ from a rebuild ({diff})",
                d.doc_id
            ));
        }
    }
    let bc_have = query_rows(
        conn,
        "SELECT block_id, commit_id, kind FROM block_changes ORDER BY block_id, commit_id, kind",
        &[],
    );
    let bc_want = query_rows(
        conn,
        "SELECT DISTINCT block_id, commit_id, kind FROM dispositions ORDER BY block_id, commit_id, kind",
        &[],
    );
    if let Some(diff) = deep_eq_tol(
        &Json::Array(bc_have),
        &Json::Array(bc_want),
        "block_changes",
        0.0,
    ) {
        problems.push(format!(
            "I8: block_changes differ from a rebuild out of dispositions ({diff})"
        ));
    }
    problems
}

// ---- comparison ----------------------------------------------------------------------

fn deep_eq_tol(a: &Json, b: &Json, path: &str, eps: f64) -> Option<String> {
    match (a, b) {
        (Json::Number(x), Json::Number(y)) => {
            let (x, y) = (
                x.as_f64().unwrap_or(f64::NAN),
                y.as_f64().unwrap_or(f64::NAN),
            );
            if (x - y).abs() <= eps || (x.is_nan() && y.is_nan()) {
                None
            } else {
                Some(format!("{path}: {x} vs {y}"))
            }
        }
        (Json::Array(x), Json::Array(y)) => {
            if x.len() != y.len() {
                return Some(format!("{path}: length {} vs {}", x.len(), y.len()));
            }
            x.iter()
                .zip(y)
                .enumerate()
                .find_map(|(i, (p, q))| deep_eq_tol(p, q, &format!("{path}[{i}]"), eps))
        }
        (Json::Object(x), Json::Object(y)) => {
            let ka: BTreeSet<&String> = x.keys().collect();
            let kb: BTreeSet<&String> = y.keys().collect();
            if ka != kb {
                return Some(format!(
                    "{path}: keys {{{}}} vs {{{}}}",
                    ka.iter().map(|k| k.as_str()).collect::<Vec<_>>().join(","),
                    kb.iter().map(|k| k.as_str()).collect::<Vec<_>>().join(",")
                ));
            }
            ka.into_iter()
                .find_map(|k| deep_eq_tol(&x[k], &y[k], &format!("{path}.{k}"), eps))
        }
        (Json::Array(_), _) | (_, Json::Array(_)) => Some(format!("{path}: array vs non-array")),
        (Json::Object(_), _) | (_, Json::Object(_)) => {
            Some(format!("{path}: object vs non-object"))
        }
        _ => (a != b).then(|| format!("{path}: {a} vs {b}")),
    }
}

fn clip(s: impl Into<String>) -> String {
    const MAX: usize = 600;
    let s: String = s.into();
    let s = s.replace('\n', " ");
    if s.chars().count() <= MAX {
        return s;
    }
    let cut: String = s.chars().take(MAX).collect();
    format!("{cut}…")
}

// ---- the composition ledger (`spec/mutate` §9, `spec/store` §9.6; modular-core Phase 5a) --------------------
//
// `OMGBASE_CAPABILITIES` names one of the plan's four compositions — `core`,
// `history`, `semantic`, `full` (the default) — and this runner opens its stores
// through `Capabilities::standard_from_env()`, so the SAME scripts run on the
// composition named and the runner decides, per case, whether it is compared
// as recorded, compared through a MAPPING keyed on the module the composition
// lacks (the mapping lives here, never in a fixture), or SKIPPED because the
// case needs the absent module. One machine-readable line at the end —
// `[<suite> spec] composition=<name>: compared=<n> mapped=<n> skipped=<n>` —
// is what `pnpm conformance` (`scripts/conformance.mjs`) collects into the
// suite × composition matrix; the reference's `corpus/composition.ts`.

/// The composition this process runs under (`OMGBASE_CAPABILITIES`, default `full`).
fn composition() -> Composition {
    Composition::from_env().expect("OMGBASE_CAPABILITIES")
}

/// One runner's ledger: `compared` = cases compared exactly as recorded,
/// `mapped` = cases compared through a composition mapping (with a note of
/// what moved), `skipped` = cases not run because they need an absent module
/// (with the reason).
struct Ledger {
    suite: &'static str,
    composition: Composition,
    compared: Vec<String>,
    mapped: Vec<String>,
    skipped: Vec<String>,
}

impl Ledger {
    fn new(suite: &'static str) -> Self {
        Self {
            suite,
            composition: composition(),
            compared: Vec::new(),
            mapped: Vec::new(),
            skipped: Vec::new(),
        }
    }

    /// A case compared: `mapped` names what the mapping changed (`None` = compared as recorded).
    fn record(&mut self, id: &str, mapped: Option<&str>) {
        match mapped {
            Some(m) => self.mapped.push(format!("{id} ({m})")),
            None => self.compared.push(id.to_owned()),
        }
    }

    fn skip(&mut self, id: &str, reason: &str) {
        self.skipped.push(format!("{id} — {reason}"));
    }

    /// A `<X>_SPEC_UPDATE` under a reduced composition would record that composition's answers: refused.
    fn refuse_update(&self, update: bool, env_var: &str) {
        assert!(
            !(update && self.composition != Composition::Full),
            "{env_var} under OMGBASE_CAPABILITIES={} would record the {} composition's answers; run it on the full one",
            self.composition,
            self.composition
        );
    }

    /// The line (+ the mapped and skipped lists under a reduced composition), to stderr.
    fn report(&self) {
        let mut text = format!(
            "[{} spec] composition={}: compared={} mapped={} skipped={}\n",
            self.suite,
            self.composition,
            self.compared.len(),
            self.mapped.len(),
            self.skipped.len()
        );
        if self.composition != Composition::Full {
            for m in &self.mapped {
                text.push_str(&format!("  mapped {m}\n"));
            }
            for s in &self.skipped {
                text.push_str(&format!("  skip {s}\n"));
            }
        }
        eprint!("{text}");
    }
}

/// `spec/store` README §9.6: does a run WITHOUT the history module (`core`,
/// `semantic`) skip this case — a retention or lifecycle step needs the module?
fn lacks_history_skips(c: &SpecCase) -> bool {
    c.case["steps"].as_array().is_some_and(|steps| {
        steps.iter().any(|s| {
            s.as_object().is_some_and(|o| {
                o.keys().any(|k| {
                    matches!(
                        k.as_str(),
                        "history_plan"
                            | "history_export"
                            | "history_attach"
                            | "history_detach"
                            | "read_at"
                            | "history_enable"
                            | "history_disable"
                            | "recorder_fault"
                    )
                })
            })
        })
    })
}

/// README §9.6: the projection a run without the history module compares —
/// the history tables (`commits`, `revisions`, `dispositions`) emptied on both sides.
fn core_mode_projection(expect: &Json) -> Json {
    let mut out = expect.clone();
    if let Some(o) = out.as_object_mut() {
        for t in ["commits", "revisions", "dispositions"] {
            o.insert(t.to_owned(), Json::Array(Vec::new()));
        }
    }
    out
}

fn check(c: &SpecCase, ledger: &mut Ledger) -> Result<(), String> {
    let lacks_history = !ledger.composition.has_history();
    ledger.record(&c.id, lacks_history.then_some("history tables emptied"));
    let ev = run_case_script(&c.case)?;
    if !ev.problems.is_empty() {
        return Err(clip(format!("invariants: {}", ev.problems.join("; "))));
    }
    let expected = if lacks_history {
        core_mode_projection(&c.case["expect"])
    } else {
        c.case["expect"].clone()
    };
    match deep_eq_tol(&ev.actual, &expected, "expect", EPS) {
        None => Ok(()),
        Some(diff) => {
            // `MUTATE_SPEC_DEBUG=1`: the whole actual projection of a failing
            // case on stderr, for the diff above to be read against.
            if std::env::var("MUTATE_SPEC_DEBUG").is_ok_and(|v| !v.is_empty() && v != "0") {
                eprintln!(
                    "--- {} actual:\n{}",
                    c.id,
                    serde_json::to_string_pretty(&ev.actual).unwrap_or_default()
                );
            }
            Err(clip(diff))
        }
    }
}

thread_local! {
    static IN_CASE: Cell<bool> = const { Cell::new(false) };
}

fn panic_message(payload: Box<dyn std::any::Any + Send>) -> String {
    if let Some(s) = payload.downcast_ref::<&str>() {
        (*s).to_owned()
    } else if let Some(s) = payload.downcast_ref::<String>() {
        s.clone()
    } else {
        "non-string panic payload".to_owned()
    }
}

fn run_case(c: &SpecCase, ledger: &mut Ledger) -> Result<(), String> {
    IN_CASE.with(|f| f.set(true));
    let outcome = panic::catch_unwind(AssertUnwindSafe(|| check(c, ledger)));
    IN_CASE.with(|f| f.set(false));
    match outcome {
        Ok(r) => r,
        Err(payload) => Err(clip(format!("panicked: {}", panic_message(payload)))),
    }
}

// ---- allowlist ------------------------------------------------------------------

fn read_allowlist(path: &Path) -> Option<BTreeSet<String>> {
    let text = fs::read_to_string(path).ok()?;
    Some(
        text.lines()
            .map(str::trim)
            .filter(|l| !l.is_empty() && !l.starts_with('#'))
            .map(str::to_owned)
            .collect(),
    )
}

fn write_allowlist(path: &Path, ids: &BTreeSet<String>) {
    let mut text = String::from(PASSING_HEADER);
    for id in ids {
        text.push_str(id);
        text.push('\n');
    }
    fs::write(path, text).unwrap_or_else(|e| panic!("cannot write {}: {e}", path.display()));
}

fn update_requested() -> bool {
    std::env::var("MUTATE_SPEC_UPDATE").is_ok_and(|v| !v.is_empty() && v != "0")
}

fn report(title: &str, ids: &[(String, Option<String>)]) {
    if ids.is_empty() {
        return;
    }
    eprintln!("\n{title} ({}):", ids.len());
    let mut by_file: BTreeMap<&str, Vec<&(String, Option<String>)>> = BTreeMap::new();
    for item in ids {
        let stem = item.0.split("::").next().unwrap_or("");
        by_file.entry(stem).or_default().push(item);
    }
    let mut printed = 0;
    'outer: for (stem, items) in by_file {
        eprintln!("  {stem}.json:");
        for (id, reason) in items {
            if printed >= MAX_REPORT_LINES {
                eprintln!("  … {} more not shown", ids.len() - printed);
                break 'outer;
            }
            match reason {
                Some(r) => eprintln!("    {id}\n        {r}"),
                None => eprintln!("    {id}"),
            }
            printed += 1;
        }
    }
}

// ---- tests -----------------------------------------------------------------------

#[test]
fn spec() {
    if !spec_available() {
        return;
    }
    let loaded = load();
    assert!(
        loaded.problems.is_empty(),
        "fixture files are not well-formed:\n{}",
        loaded.problems.join("\n")
    );
    assert!(
        loaded.file_names.len() >= MIN_CASE_FILES,
        "found only {} case files under {CASES_DIR} (expected at least {MIN_CASE_FILES}); wrong path?",
        loaded.file_names.len()
    );

    let prev = panic::take_hook();
    panic::set_hook(Box::new(move |info| {
        if !IN_CASE.with(Cell::get) {
            prev(info);
        }
    }));

    // `spec/mutate` §9 / `spec/store` §9.6: without the history module the
    // projection is compared on the core tables and a case with a retention or
    // lifecycle step is skipped (the semantic module plays no part here —
    // `history` compares as `full`); the ledger line is what `pnpm conformance`
    // reads; the fixtures are never regenerated from a reduced composition.
    let mut ledger = Ledger::new("mutate");
    ledger.refuse_update(update_requested(), "MUTATE_SPEC_UPDATE");
    let mut all_ids = BTreeSet::new();
    let mut passing = BTreeSet::new();
    let mut failing: Vec<(String, Option<String>)> = Vec::new();
    for file in &loaded.files {
        for c in &file.cases {
            all_ids.insert(c.id.clone());
            if !ledger.composition.has_history() && lacks_history_skips(c) {
                ledger.skip(&c.id, "needs the history module");
                passing.insert(c.id.clone());
                continue;
            }
            match run_case(c, &mut ledger) {
                Ok(()) => {
                    passing.insert(c.id.clone());
                }
                Err(reason) => failing.push((c.id.clone(), Some(reason))),
            }
        }
    }
    let _ = panic::take_hook();
    ledger.report();

    let passing_path = PathBuf::from(PASSING_FILE);
    let listed = read_allowlist(&passing_path);
    let listed_count = listed.as_ref().map_or(0, BTreeSet::len);
    eprintln!(
        "spec: {} passed, {} failed, {} listed{}",
        passing.len(),
        failing.len(),
        listed_count,
        if listed.is_none() {
            " (no spec-passing.txt: every case must pass)"
        } else {
            ""
        }
    );
    assert!(
        all_ids.len() == passing.len() + failing.len(),
        "case ids are unique across files"
    );

    if update_requested() {
        let before = listed.clone().unwrap_or_default();
        let removed: Vec<(String, Option<String>)> = failing
            .iter()
            .filter(|(id, _)| before.contains(id))
            .cloned()
            .collect();
        let added = passing.difference(&before).count();
        if passing == all_ids {
            let _ = fs::remove_file(&passing_path);
            eprintln!(
                "spec: every case passes; removed {}",
                passing_path.display()
            );
        } else {
            write_allowlist(&passing_path, &passing);
            eprintln!(
                "spec: wrote {} ({} ids; +{added}, -{})",
                passing_path.display(),
                passing.len(),
                removed.len()
            );
        }
        report(
            "regressions dropped from spec-passing.txt (were listed, now fail)",
            &removed,
        );
        report("still failing (not listed)", &failing);
        return;
    }

    let Some(listed) = listed else {
        report(
            "failing cases (no spec-passing.txt: every case must pass)",
            &failing,
        );
        assert!(
            failing.is_empty(),
            "{} spec case(s) failed; see the report above (stderr)",
            failing.len()
        );
        return;
    };

    let regressions: Vec<(String, Option<String>)> = failing
        .iter()
        .filter(|(id, _)| listed.contains(id))
        .cloned()
        .collect();
    let unlisted_passing: Vec<(String, Option<String>)> = loaded
        .files
        .iter()
        .flat_map(|f| f.cases.iter())
        .filter(|c| passing.contains(&c.id) && !listed.contains(&c.id))
        .map(|c| (c.id.clone(), None))
        .collect();
    let stale: Vec<(String, Option<String>)> = listed
        .difference(&all_ids)
        .map(|id| {
            (
                id.clone(),
                Some("listed in spec-passing.txt but no such case exists".to_owned()),
            )
        })
        .collect();

    report("listed cases that FAIL (regressions)", &regressions);
    report(
        "cases that pass but are not listed in spec-passing.txt — add them (or run MUTATE_SPEC_UPDATE=1 cargo test -p omgbase-mutate --test spec)",
        &unlisted_passing,
    );
    report("stale allowlist entries", &stale);
    if passing == all_ids {
        eprintln!(
            "spec: every case passes — delete tests/spec-passing.txt (or run with MUTATE_SPEC_UPDATE=1)"
        );
    }
    assert!(
        regressions.is_empty() && unlisted_passing.is_empty() && stale.is_empty(),
        "spec allowlist out of date: {} regression(s), {} unlisted passing, {} stale — see the report above (stderr); \
         promote with `MUTATE_SPEC_UPDATE=1 cargo test -p omgbase-mutate --test spec`",
        regressions.len(),
        unlisted_passing.len(),
        stale.len()
    );
}

#[test]
fn fixture_files_are_well_formed_and_every_case_file_was_loaded() {
    if !spec_available() {
        return;
    }
    let loaded = load();
    assert_eq!(loaded.problems, Vec::<String>::new());
    assert!(
        loaded.file_names.len() >= MIN_CASE_FILES,
        "found only {} case files under {CASES_DIR}",
        loaded.file_names.len()
    );
    let loaded_names: Vec<String> = loaded
        .files
        .iter()
        .map(|f| format!("{}.json", f.stem))
        .collect();
    assert_eq!(loaded_names, loaded.file_names, "every case file must load");
    for f in &loaded.files {
        assert!(!f.cases.is_empty(), "{}.json has no cases", f.stem);
    }
}

#[test]
fn case_names_are_unique_per_file() {
    if !spec_available() {
        return;
    }
    let loaded = load();
    let mut seen = BTreeSet::new();
    for f in &loaded.files {
        for c in &f.cases {
            assert!(seen.insert(&c.id), "duplicate case id {}", c.id);
        }
    }
}

/// `spec/mutate/VERSION` is the version this crate implements.
#[test]
fn version_agrees_with_the_spec() {
    let version_file = Path::new(SPEC_DIR).join("VERSION");
    if !version_file.is_file() {
        eprintln!("spec: {} not present; skipping", version_file.display());
        return;
    }
    let version = fs::read_to_string(version_file).expect("VERSION");
    assert_eq!(omgbase_mutate::SPEC_VERSION, version.trim());
}
