//! `query` / `q` and `run` (§6): OQX over the `query` tool, rendered by the
//! result's consumer — a scalar, bare values, or the hit table (§4).

use omgbase_surface::collect_semantic_phrases;
use omgbase_surface::read::{BlockNode, ResolvedRef, block_raw, load_doc_blocks, resolve_ref};
use serde_json::{Value as Json, json};

use crate::cli::argv::{Mode, Opt, number, parse_args, read_stdin};
use crate::cli::context::Cli;
use crate::cli::help::{render_help_for, wants_help};
use crate::cli::output::{CliError, EXIT_OK, Result, js_json, render_hits, truncation_footer};

use super::{fmt_value, str_of};

/// Run `source` with the query tool; a `semantic(...)` phrase needs the
/// provider (none configured → `provider_unavailable` with the config hint).
pub fn run_source(
    cli: &mut Cli,
    source: &str,
    limit: Option<i64>,
    cursor: Option<&str>,
    bare: bool,
) -> Result<Json> {
    // §2.3: remotely the engine's own provider (or its `provider_unavailable`)
    // answers; the local provider check would open the workspace.
    let semantic = !collect_semantic_phrases(source).is_empty();
    if semantic && !cli.remote_mode() && !cli.has_provider()? {
        return Err(CliError::engine_hint(
            "provider_unavailable",
            "semantic(...) needs an embedding provider",
            format!("{} config set embedding.provider <command|url>", cli.prog),
        ));
    }
    let mut req = serde_json::Map::new();
    req.insert("query".to_owned(), json!(source));
    if let Some(l) = limit {
        req.insert("limit".to_owned(), json!(l));
    }
    if let Some(c) = cursor {
        req.insert("cursor".to_owned(), json!(c));
    }
    if bare {
        // `--bare` (cli 4.1) is the tool's `bare: true`: the engine strips
        // the envelope; the hits arrive as their projection only.
        req.insert("bare".to_owned(), json!(true));
    }
    cli.call_with("query", Json::Object(req), semantic)
}

/// The projected column names of `source`'s top-level `select`, in order —
/// a projected key heads its column even when every hit lacks it (the
/// reference's hits carry the key with `undefined`; the wire drops it).
fn projected_columns(source: &str) -> Vec<String> {
    oqx::parse_string(source)
        .map(|q| {
            q.select
                .iter()
                .map(|item| item.name().to_owned())
                .filter(|n| !n.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

/// Shell capture (the typed result before formatting): a scalar for
/// count/exists/none, the bare `values`, else the whole result (its `hits`
/// become the addressable frame).
fn capture_result(cli: &mut Cli, result: &Json) {
    if !cli.capturing {
        return;
    }
    let consumer = str_of(result, "consumer");
    let captured = match consumer.as_str() {
        "count" | "exists" | "none" => result.get(&consumer).cloned().unwrap_or(Json::Null),
        _ => result
            .get("values")
            .cloned()
            .unwrap_or_else(|| result.clone()),
    };
    cli.capture(&captured);
}

/// Render an `OqxResult` per the mode and the consumer. `bare` hits (cli 4.1)
/// carry no envelope: the human table has no `_id`/`_path` columns, only the
/// projection's; `--json`/`--jsonl` print the bare hits as they came.
pub fn render_result(cli: &Cli, result: &Json, source: &str, bare: bool) -> Result<i32> {
    let style = cli.style;
    let io = cli.io;
    if cli.flags.mode == Mode::Json {
        io.out(&js_json(result));
        return Ok(EXIT_OK);
    }
    // Unknown names (spec/surface §1.5, spec/cli §6 `query`, 4.4): the
    // result's `hints` — names the query reads that no row of their kind
    // carries — print LAST on stderr, one dim `  hint: …` line each, in every
    // human rendering (the machine modes carry the member itself).
    let hints = || {
        if cli.flags.mode != Mode::Human {
            return;
        }
        for h in result
            .get("hints")
            .and_then(Json::as_array)
            .into_iter()
            .flatten()
            .filter_map(Json::as_str)
        {
            io.err(&style.dim(&format!("  hint: {h}")));
        }
    };
    let consumer = str_of(result, "consumer");
    if matches!(consumer.as_str(), "count" | "exists" | "none") {
        io.out(&fmt_value(result.get(&consumer).unwrap_or(&Json::Null)));
        hints();
        return Ok(EXIT_OK);
    }
    let truncated = result
        .get("truncated")
        .and_then(Json::as_bool)
        .unwrap_or(false);
    let cursor = str_of(result, "cursor");
    if let Some(values) = result.get("values").and_then(Json::as_array) {
        for v in values {
            match v {
                Json::String(s) if cli.flags.mode != Mode::Jsonl => io.out(s),
                other => io.out(&js_json(other)),
            }
        }
        if truncated {
            truncation_footer(io, &style, &cursor);
        }
        hints();
        return Ok(EXIT_OK);
    }
    let hits: Vec<Json> = result
        .get("hits")
        .and_then(Json::as_array)
        .cloned()
        .unwrap_or_default();
    match cli.flags.mode {
        // A bare hit carries no id: `--ids` prints the document, as it does
        // for a scalar result (the reference's `emitMachine`).
        Mode::Ids if bare => io.out(&js_json(result)),
        // `--ids` prints the hits' `_id`s (spec/surface §1.4, 5.0).
        Mode::Ids => {
            for h in &hits {
                io.out(&str_of(h, "_id"));
            }
        }
        Mode::Jsonl => {
            for h in &hits {
                io.out(&js_json(h));
            }
        }
        _ => {
            if hits.is_empty() {
                io.err(&style.dim("  no hits"));
                hints();
                return Ok(EXIT_OK);
            }
            render_hits(io, &style, &hits, &projected_columns(source), !bare);
        }
    }
    if truncated {
        truncation_footer(io, &style, &cursor);
    }
    hints();
    Ok(EXIT_OK)
}

pub fn query(cli: &mut Cli, args: &[String]) -> Result<i32> {
    if wants_help(args) {
        return render_help_for(cli, "query");
    }
    let a = parse_args(
        args,
        &[
            Opt::value_short("n", 'n'),
            Opt::value("cursor"),
            Opt::value_short("file", 'f'),
            Opt::flag("bare"),
        ],
    )?;
    let source = match a.value("file") {
        Some("-") => read_stdin(),
        Some(f) => std::fs::read_to_string(f)?,
        None => a.positionals.join(" "),
    };
    let source = source.trim().to_owned();
    if source.is_empty() {
        // §9 Fixed: an empty or missing source is a usage error.
        return Err(CliError::usage("query requires a <source> (or -f file|-)"));
    }
    let limit = number(&a, "n")?;
    let bare = a.flag("bare");
    let result = run_source(cli, &source, limit, a.value("cursor"), bare)?;
    capture_result(cli, &result);
    render_result(cli, &result, &source, bare)
}

fn first_omg_fence(roots: &[BlockNode]) -> Option<&BlockNode> {
    for n in roots {
        if n.kind == "code_fence" && n.attrs.get("lang").and_then(Json::as_str) == Some("omg") {
            return Some(n);
        }
        if let Some(inner) = first_omg_fence(&n.children) {
            return Some(inner);
        }
    }
    None
}

fn find_block<'n>(roots: &'n [BlockNode], id: &str) -> Option<&'n BlockNode> {
    for n in roots {
        if n.block_id == id {
            return Some(n);
        }
        if let Some(inner) = find_block(&n.children, id) {
            return Some(inner);
        }
    }
    None
}

/// The body of a fence: the opening and closing ``` lines dropped.
fn fence_body(raw: &str) -> String {
    let mut lines: Vec<&str> = raw.split('\n').collect();
    if lines
        .first()
        .is_some_and(|l| l.trim_start().starts_with("```"))
    {
        lines.remove(0);
    }
    while lines.last().is_some_and(|l| l.trim().is_empty()) {
        lines.pop();
    }
    if lines
        .last()
        .is_some_and(|l| l.trim_start().starts_with("```"))
    {
        lines.pop();
    }
    lines.join("\n")
}

/// `<ref>#<view>` (`spec/cli` §6 `run`, 5.7): the part before the last `#` and
/// a view name after it (`spec/graph` §2.1's grammar), or `None`.
fn view_ref(r: &str) -> Option<(&str, &str)> {
    let (head, name) = r.rsplit_once('#')?;
    let mut chars = name.chars();
    let first = chars.next()?;
    let named = (first.is_ascii_alphabetic() || first == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    (named && !head.is_empty()).then_some((head, name))
}

/// The query of the view `name` that the document `head` names declares
/// (its `md:view` node's value — `spec/surface` §1.6). `head` is a document
/// ref (a path in either form, a doc id; a block or node ref names its
/// document). No such document → `doc_missing`; no such view →
/// `target_missing`; the name declared more than once → `ambiguous_target`
/// (a query reads those as one list; `run` runs one query); an empty view →
/// `target_missing`.
fn view_source(cli: &mut Cli, head: &str, name: &str) -> Result<String> {
    let repo = cli.repo()?;
    let conn = cli.store()?.conn();
    let resolved = resolve_ref(conn, &repo.repo_id, head)?
        .ok_or_else(|| CliError::engine("doc_missing", format!("no node {head}")))?;
    let (ResolvedRef::Block { doc_id, .. } | ResolvedRef::Document { doc_id }) = resolved;
    let mut stmt = conn.prepare(
        "SELECT value FROM nodes WHERE doc_id = ?1 AND kind = 'md:view' AND name = ?2 LIMIT 2",
    )?;
    let declared: Vec<Option<String>> = stmt
        .query_map(rusqlite::params![doc_id, name], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    match declared.as_slice() {
        [] => Err(CliError::engine(
            "target_missing",
            format!("no view #{name} in {head}"),
        )),
        [source] => {
            let source = source.clone().unwrap_or_default();
            if source.trim().is_empty() {
                return Err(CliError::engine(
                    "target_missing",
                    format!("the view #{name} in {head} is empty"),
                ));
            }
            Ok(source)
        }
        _ => Err(CliError::engine(
            "ambiguous_target",
            format!("more than one view #{name} in {head}"),
        )),
    }
}

pub fn run(cli: &mut Cli, args: &[String]) -> Result<i32> {
    if wants_help(args) {
        return render_help_for(cli, "run");
    }
    let a = parse_args(args, &[])?;
    let Some(r) = a.pos(0) else {
        return Err(CliError::usage("run requires a <locator|path>"));
    };
    // `<path>#<view>`: the view's query is the source.
    if let Some((head, name)) = view_ref(r) {
        let source = view_source(cli, head, name)?;
        let result = run_source(cli, &source, None, None, false)?;
        capture_result(cli, &result);
        return render_result(cli, &result, &source, false);
    }
    let repo = cli.repo()?;
    let raw = {
        let conn = cli.store()?.conn();
        let resolved = resolve_ref(conn, &repo.repo_id, r)?
            .ok_or_else(|| CliError::engine("doc_missing", format!("no node {r}")))?;
        match resolved {
            ResolvedRef::Block { doc_id, block_id } => {
                let roots = load_doc_blocks(conn, &doc_id)?;
                let node = find_block(&roots, &block_id).filter(|n| n.kind == "code_fence");
                let Some(node) = node else {
                    return Err(CliError::engine(
                        "opaque_block",
                        format!("block {r} is not an omg fence"),
                    ));
                };
                block_raw(conn, &node.block_id)?
            }
            ResolvedRef::Document { doc_id } => {
                let roots = load_doc_blocks(conn, &doc_id)?;
                let Some(fence) = first_omg_fence(&roots) else {
                    return Err(CliError::engine(
                        "target_missing",
                        format!("no ```omg fence in {r}"),
                    ));
                };
                block_raw(conn, &fence.block_id)?
            }
        }
    };
    let source = fence_body(&raw).trim().to_owned();
    if source.is_empty() {
        return Err(CliError::engine(
            "target_missing",
            format!("the omg fence in {r} is empty"),
        ));
    }
    let result = run_source(cli, &source, None, None, false)?;
    capture_result(cli, &result);
    render_result(cli, &result, &source, false)
}
