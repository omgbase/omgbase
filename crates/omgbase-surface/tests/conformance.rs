//! Differential conformance: every query must return the SAME result whether
//! run through the tier-3 SQLite pushdown planner or the pure in-memory
//! engine. Port of `packages/core/corpus/oqx/conformance.test.ts` over the
//! same alchemy corpus (`packages/core/corpus/oqx/fixtures/alchemy`, read
//! from disk; it is also every `query-*.json` suite's `corpus`). This is the
//! guardrail that lets the planner push work into SQL — any divergence (a
//! mistranslated predicate, a params-order bug) fails here.
//!
//! Each query also carries the reference planner's decision — planned or
//! declined — so the pushability table is pinned too: a planner that always
//! declined would agree with itself trivially.

// The error envelope is ~128 bytes; every failure here is a cold path.
#![allow(clippy::result_large_err)]

use std::fs;
use std::path::{Path, PathBuf};

use omgbase_reconcile::Config;
use omgbase_store::{BatchItem, SequentialMinter, Store};
use omgbase_surface::planner::compile;
use omgbase_surface::{OqxResult, QueryOptions, SurfaceError, query, rewrite_query};

const CORPUS_DIR: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../packages/core/corpus/oqx/fixtures/alchemy"
);
const CORPUS_TS: &str = "2026-09-27T00:00:00.000Z";

/// The reference planner's verdict for a query.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Push {
    /// At least one top-level conjunct is pushed to SQL.
    Planned,
    /// Declined wholesale: the engine does everything in memory.
    Declined,
}
use Push::{Declined, Planned};

/// Queries spanning the surface: pushable scalar leaves (`_path ==` /
/// `startsWith`, bare properties, columns, flattened attrs), non-pushable
/// (ranges, negation, nested ops, `follow`), every consumer, order by,
/// distinct, correlation, and each target. Each must agree planned vs
/// in-memory; the verdict is the reference's (`translate.ts`).
const QUERIES: &[(&str, Push)] = &[
    // pushable path predicates (the planner reduces the scan in SQL)
    ("from docs where _path == \"index.md\"", Planned),
    ("from docs where _path.startsWith(\"substances/\")", Planned),
    (
        "from docs where _path.startsWith(\"substances/\") && _path.endsWith(\"mercury.md\")",
        Planned,
    ),
    ("from docs where _path != \"index.md\"", Planned),
    ("from blocks where _path.startsWith(\"lab/\")", Planned),
    ("from nodes where _path.startsWith(\"processes/\")", Planned),
    ("from links where _path.startsWith(\"index\")", Planned),
    // pushable composed with a non-pushable residual (mixed); a call in the
    // residual could raise, so the whole query declines (surface 1.1 patch)
    (
        "from docs where _path.startsWith(\"substances/\") && \"substance\" in list(_tags)",
        Declined,
    ),
    (
        "from docs where _path.startsWith(\"processes/\") && _nodes exists { where _kind == \"md:task\" }",
        Planned,
    ),
    // bare document properties push via the properties table; a number
    // against a property read pushes typed (`p.type = 'number'` tested
    // first, surface 1.2 patch)
    ("from docs where type == \"substance\"", Planned),
    ("from docs where layer == \"canon\"", Planned),
    ("from docs where era < 1000", Planned),
    // range membership (declined → in-memory both ways, must agree)
    ("from docs where era in 800..1680", Declined),
    ("from docs where era in 800...1680", Declined),
    ("from docs where era in 1600..", Declined),
    ("from docs where era in ..300", Declined),
    // mixed: type pushed to SQL, range left residual
    (
        "from docs where era in 1600..1700 && type == \"practitioner\"",
        Planned,
    ),
    // range-VALUED frontmatter (window: ISO-date range, stage_range: numeric range)
    ("from docs where \"2026-01-15\" in range(window)", Declined),
    ("from docs where 2 in range(stage_range)", Declined),
    // a bare range-valued prop is a plain string → pushable, agrees
    (
        "from docs where window == \"2026-01-01..2026-01-31\"",
        Planned,
    ),
    ("from docs where stage_range == \"1..4\"", Planned),
    ("from docs where !verified", Declined),
    (
        "from docs where _nodes exists { where _kind == \"md:task\" && !_attrs.checked }",
        Declined,
    ),
    (
        "from blocks where _type == \"task\" && _doc.type == \"lab-note\"",
        Planned,
    ),
    ("from nodes where _kind == \"md:section\"", Planned),
    // a docs COLUMN, not a property
    ("from docs where _format == \"markdown\"", Planned),
    // boolean param → 1/0
    (
        "from nodes where _kind == \"md:task\" && _attrs.checked == true",
        Planned,
    ),
    (
        "from nodes where _kind == \"md:task\" && _attrs.checked == false",
        Planned,
    ),
    // flattened attrs: a bare identifier reads attrs.<key> on nodes/blocks;
    // planned (json_extract) must equal in-memory
    (
        "from nodes where _kind == \"md:task\" && checked == true",
        Planned,
    ),
    (
        "from nodes where _kind == \"md:task\" && checked == false",
        Planned,
    ),
    ("from nodes where _kind == \"md:task\" && !checked", Planned),
    (
        "from blocks where _type == \"task\" && checked == false",
        Planned,
    ),
    (
        "from nodes where _kind == \"md:section\" && level == 1",
        Planned,
    ),
    (
        "from docs where _nodes exists { where _kind == \"md:task\" && !checked }",
        Declined,
    ),
    (
        "select _path, checked from nodes where _kind == \"md:task\" && checked == false",
        Planned,
    ),
    // consumers
    (
        "docs count { where _path.startsWith(\"substances/\") }",
        Planned,
    ),
    ("docs exists { where _path == \"index.md\" }", Planned),
    (
        "docs first { where type == \"practitioner\" order by era desc }",
        Planned,
    ),
    (
        "select _path, layer from docs where type == \"substance\"",
        Planned,
    ),
    // order by + pagination surface
    (
        "from docs where type == \"practitioner\" order by era asc",
        Planned,
    ),
    ("from docs order by _path", Declined),
    // distinct
    ("select distinct type from docs", Declined),
    (
        "select k: _nodes collect distinct { select _kind } from docs where _path == \"processes/magnum-opus.md\"",
        Planned,
    ),
    (
        "from docs where _nodes count distinct { select _kind } == 3",
        Declined,
    ),
    // values / $it (top-level values is shaped by the runner; nested by the engine)
    (
        "select era values from docs where type == \"practitioner\" order by era asc",
        Planned,
    ),
    ("select distinct type values from docs", Declined),
    (
        "docs first { select _path values where type == \"practitioner\" order by era desc }",
        Planned,
    ),
    (
        "select tags: _tags collect { $it values where $it != \"substance\" } from docs where type == \"substance\"",
        Planned,
    ),
    (
        "from docs where _tags exists { where $it == \"tria-prima\" }",
        Declined,
    ),
    // none / limit / offset (top-level bounds are applied by the runner, nested by the engine)
    (
        "from docs where type == \"substance\" && _nodes none { where _kind == \"md:task\" }",
        Planned,
    ),
    ("docs none { where type == \"nope\" }", Planned),
    (
        "from docs where type == \"practitioner\" order by era desc limit 2",
        Planned,
    ),
    (
        "from docs where type == \"practitioner\" order by era desc limit 2 offset 1",
        Planned,
    ),
    ("select distinct type values from docs limit 2", Declined),
    (
        "from docs where _nodes exists { where _kind == \"md:task\" offset 3 }",
        Declined,
    ),
    (
        "docs first { select _path values where type == \"practitioner\" order by era asc offset 1 }",
        Planned,
    ),
    // entries() / $key (a free call → residual; the context materializes frontmatter/inline)
    (
        "select fm: entries(_frontmatter) collect { k: $key, v: $it } from docs where _path == \"substances/salt.md\"",
        Planned,
    ),
    (
        "from docs where entries(_frontmatter) exists { where $key == \"era\" && $it > 1600 }",
        Declined,
    ),
    (
        "select ks: entries(_inline) collect { $key values } from docs where entries(_inline) exists { }",
        Declined,
    ),
    // (a call in the residual block's receiver: the whole query declines)
    (
        "select _path from nodes where _kind == \"md:task\" && entries(_attrs) exists { where $key == \"checked\" && $it }",
        Declined,
    ),
    (
        "select h: _nodes collect { select _name values where _kind == \"md:section\" order by first_ordinal limit 2 } from docs where _path == \"processes/magnum-opus.md\"",
        Planned,
    ),
    // follow (planner declines → in-memory both ways, still must agree)
    (
        "from docs where _path == \"substances/philosophers-stone.md\" follow distinct _out_links collect { from _dst }",
        Declined,
    ),
    (
        "select n: _name, d: $depth from nodes where _kind == \"md:section\" && _name == \"The magnum opus\" follow $it._children",
        Declined,
    ),
    // correlation / lifts
    // (a `^`-escaped name in the residual block: the whole query declines)
    (
        "select slug from docs where type == \"substance\" && ^nodes exists { where _kind == \"md:wikilink\" && _value == ^slug }",
        Declined,
    ),
    (
        "select _path, open from docs where _nodes collect { ^open: _value where _kind == \"md:task\" && !_attrs.checked }",
        Declined,
    ),
    // links target
    (
        "select _doc_id, _dst_path from links where _predicate == \"references\"",
        Planned,
    ),
    // row functions rewrite to `$it.fn(…)`, which the translator declines;
    // a pushable sibling still plans
    ("from blocks where text(\"mercury\")", Declined),
    // (a row function in the residual: the whole query declines)
    (
        "from blocks where type == \"heading\" && within(\"lab/*\")",
        Declined,
    ),
    // `||` at the top is the whole residual; `.lower()` pushes explicitly
    (
        "from docs where _path == \"index.md\" || layer == \"canon\"",
        Declined,
    ),
    (
        "from docs where _path.lower().startsWith(\"SUBSTANCES/\".lower())",
        Planned,
    ),
    ("from docs where _path.matches(\"^lab/\")", Declined),
    ("from docs where _hash != null", Planned),
    ("from docs where _updated_at >= \"2026-01-01\"", Planned),
    // nested blocks over a ROOT SCAN with a correlated / constant equality: the
    // store answers these from SQLite indexes (`store_index`) instead of
    // materializing `^<target>` — results must not move an inch
    (
        "select _path, cited: ^docs collect { _path where _out_links exists { where _dst_path == ^^_path } } from docs",
        Declined,
    ),
    (
        "select name, orders: ^docs collect { _path where type == \"order\" && customer == ^_path } from docs where type == \"customer\"",
        Planned,
    ),
    (
        "from docs where _path == \"index.md\" follow _out_links collect { from _dst }, ^docs collect { where after.contains(^_path) }",
        Declined,
    ),
    (
        "select _path, same_type: ^docs collect { _path where type == ^type && _path != ^_path } from docs",
        Declined,
    ),
    (
        "select _path, same_era: ^docs collect { _path where era == ^era } from docs where type == \"practitioner\"",
        Planned,
    ),
    (
        "select _path, same_layer: ^docs collect { _path values where layer == ^layer } from docs",
        Declined,
    ),
    (
        "from docs where ^docs count { where layer == ^layer } > 3",
        Declined,
    ),
    (
        "from docs where ^docs exists { where _title == ^_title && _id != ^_id }",
        Declined,
    ),
    (
        "select _path, by_title: ^docs collect { _path values where _title == ^_title } from docs where type == \"process\"",
        Planned,
    ),
    (
        "select _path, self: ^docs first { _path values where _path == ^_path } from docs",
        Declined,
    ),
    (
        "select _path, by_id: ^docs single { _path values where _id == ^_id } from docs where type == \"substance\"",
        Planned,
    ),
    // mixed value kinds on one property: a number probe against a string
    // property (and the reverse) matches nothing; an absent probe matches the
    // documents lacking the key (the in-memory fallback)
    (
        "select _path, s: ^docs collect { _path where slug == ^era } from docs where type == \"practitioner\"",
        Planned,
    ),
    (
        "select _path, e: ^docs collect { _path where era == ^slug } from docs where type == \"substance\"",
        Planned,
    ),
    (
        "from docs where ^docs none { where era == ^type }",
        Declined,
    ),
    (
        "select _path, no_era: ^docs collect { _path values where era == ^nope } from docs where _path == \"index.md\"",
        Planned,
    ),
    (
        "select _path, no_slug: ^docs collect { _path where slug == null } from docs where type == \"text\"",
        Planned,
    ),
    (
        "select _path, l: ^docs collect { _path values where _tags == ^_tags } from docs",
        Declined,
    ),
    (
        "select _path, l: ^docs collect { _path values where layer == ^_tags } from docs",
        Declined,
    ),
    // the other targets as receivers: an edges-target correlated block, blocks by doc_id, nodes by kind
    (
        "select _path, inbound: ^links collect { _doc_id where _dst_id == ^_id } from docs",
        Declined,
    ),
    (
        "select _path, outbound: ^links collect { _dst_path values where _path == ^_path } from docs",
        Declined,
    ),
    (
        "from docs where ^links count { where _path == ^_path } > 2",
        Declined,
    ),
    (
        "select _doc_id, same_dst: ^links collect { _doc_id values where _dst_path == ^_dst_path && _id != ^_id } from links where _predicate == \"references\"",
        Planned,
    ),
    (
        "select _id, paragraphs: ^blocks collect { _ordinal values where _doc_id == ^_doc_id && _type == \"paragraph\" } from blocks where _type == \"heading\"",
        Planned,
    ),
    (
        "from blocks where _type == \"heading\" && ^blocks count { where _doc_id == ^_doc_id && _type == \"paragraph\" } > 3",
        Declined,
    ),
    (
        "from nodes where _kind == \"md:section\" && ^nodes count { where _kind == ^_kind } > 10",
        Declined,
    ),
    (
        "select _name, same_kind: ^nodes collect { _name values where _kind == ^_kind && _doc_id == ^_doc_id } from nodes where _kind == \"md:section\"",
        Planned,
    ),
    (
        "select _path, by_name: ^nodes collect { _id where _name == ^_name } from nodes where _kind == \"md:section\" && _name == \"Preparation\"",
        Planned,
    ),
    (
        "select _path, nameless: ^nodes collect { _kind values where _name == ^nope } from nodes where _kind == \"md:section\" && _name == \"Preparation\"",
        Planned,
    ),
];

fn walk(dir: &Path, base: &Path, out: &mut Vec<(String, String)>) {
    for entry in fs::read_dir(dir).expect("corpus dir") {
        let path = entry.expect("entry").path();
        if path.is_dir() {
            walk(&path, base, out);
        } else if path.extension().is_some_and(|e| e == "md") {
            let rel = path
                .strip_prefix(base)
                .expect("under base")
                .components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/");
            out.push((rel, fs::read_to_string(&path).expect("readable")));
        }
    }
}

fn corpus() -> Option<Vec<(String, String)>> {
    let dir = PathBuf::from(CORPUS_DIR);
    if !dir.is_dir() {
        eprintln!("conformance: corpus not present at {CORPUS_DIR}; skipping");
        return None;
    }
    let mut files = Vec::new();
    walk(&dir, &dir, &mut files);
    files.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
    assert!(
        files.len() >= 10,
        "alchemy corpus has {} files",
        files.len()
    );
    Some(files)
}

fn alchemy_store() -> Option<(Store, String)> {
    let files = corpus()?;
    let mut store = Store::open_in_memory_with_capabilities(
        Box::new(SequentialMinter::new()),
        omgbase_store::Capabilities::standard_from_env().expect("OMGBASE_CAPABILITIES"),
    )
    .expect("store");
    let repo = store.create_repo("alchemy").expect("repo");
    let items: Vec<BatchItem> = files
        .iter()
        .map(|(p, s)| BatchItem::observed(p, s))
        .collect();
    store
        .observe_batch(&repo, &items, CORPUS_TS, &Config::default())
        .expect("corpus observed");
    Some((store, repo))
}

fn run(
    store: &Store,
    repo: &str,
    q: &str,
    limit: usize,
    cursor: Option<&str>,
    in_memory: bool,
) -> Result<OqxResult, SurfaceError> {
    query(
        store,
        repo,
        q,
        QueryOptions {
            limit: Some(limit),
            cursor,
            provider: None,
            in_memory,
            bare: false,
            unknown_names: None,
            vocabulary: None,
            now_ms: None,
            request: None,
        },
    )
}

fn describe(r: &Result<OqxResult, SurfaceError>) -> String {
    match r {
        Ok(res) => res.to_json().to_string(),
        Err(e) => format!("error {} {:?}", e.code, e.message),
    }
}

#[test]
fn planned_equals_in_memory_over_the_alchemy_corpus() {
    let Some((store, repo)) = alchemy_store() else {
        return;
    };
    let mut failures = Vec::new();
    for (q, push) in QUERIES {
        let planned = run(&store, &repo, q, 100, None, false);
        let memory = run(&store, &repo, q, 100, None, true);
        let agree = match (&planned, &memory) {
            (Ok(p), Ok(m)) => p == m,
            (Err(p), Err(m)) => p.code == m.code && p.message == m.message,
            _ => false,
        };
        if !agree {
            failures.push(format!(
                "{q}\n    planned:   {}\n    in-memory: {}",
                describe(&planned),
                describe(&memory)
            ));
        }
        // The reference planner's verdict, on the query as the runner sees it.
        let parsed = rewrite_query(&oqx::parse_string(q).expect("parses"), 0);
        let compiled = compile(&parsed, &[], &repo);
        let verdict = if compiled.is_some() {
            Planned
        } else {
            Declined
        };
        if verdict != *push {
            failures.push(format!(
                "{q}\n    expected {push:?}, planner said {verdict:?}{}",
                compiled.map_or(String::new(), |c| format!(": {}", c.sql))
            ));
        }
    }
    assert!(
        failures.is_empty(),
        "{} conformance failure(s):\n{}",
        failures.len(),
        failures.join("\n")
    );
}

#[test]
fn planned_queries_actually_reduce_the_scan() {
    let Some((store, repo)) = alchemy_store() else {
        return;
    };
    // A planned `path ==` produces exactly the matching row for the residual;
    // a full scan of docs is larger.
    let parsed = rewrite_query(
        &oqx::parse_string("from docs where _path == \"index.md\" && layer == \"canon\"").unwrap(),
        0,
    );
    let planner = omgbase_surface::SqlitePlanner::new(store.conn(), &repo);
    let plan = planner
        .try_plan(&parsed, &[])
        .expect("statement runs")
        .expect("planned");
    assert_eq!(plan.rows.len(), 1, "{:?}", plan.rows);
    assert_eq!(plan.residual.r#where, None, "both conjuncts were pushed");
    let all = run(&store, &repo, "from docs", 100, None, true).unwrap();
    assert!(all.hits.len() > 1);
    // The produced rows are tagged like a root scan's: the residual reads
    // intrinsics and relations through them.
    let res = run(
        &store,
        &repo,
        "select _title, n: _nodes collect { select _kind } from docs where _path == \"index.md\"",
        100,
        None,
        false,
    )
    .unwrap();
    assert_eq!(res.hits.len(), 1);
    assert!(res.hits[0]["_title"].is_string(), "{}", res.hits[0]);
    assert!(
        res.hits[0]["n"].as_array().is_some_and(|a| !a.is_empty()),
        "{}",
        res.hits[0]
    );
}

#[test]
fn agrees_across_a_paginated_sweep() {
    let Some((store, repo)) = alchemy_store() else {
        return;
    };
    // Walk the whole docs set in pages of 5, both ways, comparing each page.
    let (mut cur_p, mut cur_m): (Option<String>, Option<String>) = (None, None);
    for _ in 0..6 {
        let p = run(&store, &repo, "from docs", 5, cur_p.as_deref(), false).unwrap();
        let m = run(&store, &repo, "from docs", 5, cur_m.as_deref(), true).unwrap();
        assert_eq!(p, m);
        cur_p = p.cursor.clone();
        cur_m = m.cursor.clone();
        if cur_p.is_none() {
            break;
        }
    }
    // The same sweep over a planned scan (a pushed predicate that keeps most rows).
    let (mut cur_p, mut cur_m): (Option<String>, Option<String>) = (None, None);
    for _ in 0..6 {
        let q = "from docs where _path != \"index.md\"";
        let p = run(&store, &repo, q, 5, cur_p.as_deref(), false).unwrap();
        let m = run(&store, &repo, q, 5, cur_m.as_deref(), true).unwrap();
        assert_eq!(p, m);
        cur_p = p.cursor.clone();
        cur_m = m.cursor.clone();
        if cur_p.is_none() {
            break;
        }
    }
}

// ---- named views (spec/surface §1.6, 6.9) -------------------------------------------------

/// A code fence declaring the view `name`.
fn view_fence(name: &str, body: &str) -> String {
    format!("```oqx view #{name}\n{body}\n```\n")
}

/// A small repository whose `/board.md` declares views: `status` (also an
/// authored key there), `open` and `total`.
fn views_store() -> (Store, String) {
    let mut store = Store::open_in_memory_with_capabilities(
        Box::new(SequentialMinter::new()),
        omgbase_store::Capabilities::standard_from_env().expect("OMGBASE_CAPABILITIES"),
    )
    .expect("store");
    let repo = store.create_repo("views").expect("repo");
    let board = format!(
        "---\ntype: board\nstatus: open\n---\n# Board\n\n{}\n{}\n{}",
        view_fence("status", "docs count { where type == \"contact\" }"),
        view_fence(
            "open",
            "docs { where type == \"contact\" and status == \"open\" }"
        ),
        view_fence("total", "docs count"),
    );
    let docs: [(&str, &str); 4] = [
        ("board.md", &board),
        (
            "contacts/ada.md",
            "---\ntype: contact\nstatus: open\nowner: /team/kim.md\n---\n# Ada\n",
        ),
        (
            "contacts/ben.md",
            "---\ntype: contact\nstatus: closed\nowner: /team/kim.md\n---\n# Ben\n",
        ),
        ("team/kim.md", "---\ntype: person\n---\n# Kim\n"),
    ];
    let items: Vec<BatchItem> = docs
        .iter()
        .map(|(p, s)| BatchItem::observed(p, s))
        .collect();
    store
        .observe_batch(&repo, &items, CORPUS_TS, &Config::default())
        .expect("views corpus observed");
    (store, repo)
}

/// A bare docs name some document declares as a view is the view's value
/// merged with the authored one — never the properties table alone. The
/// planner stands aside for a query that reads such a name and the store
/// index offers none, so planned must equal in-memory; the answers pinned at
/// the end are the ones the properties table would get WRONG. Port of the
/// reference's "named views" block.
#[test]
fn planned_equals_in_memory_over_named_views() {
    let (store, repo) = views_store();
    let queries = [
        "docs { select _path where status == \"open\" }",
        "docs { select _path where type == \"board\" and status == \"open\" }",
        "docs { select _path where _path == \"/board.md\" and total == 4 }",
        "docs { select _path, total where total == 4 }",
        "docs { select _path, n: open count where type == \"board\" }",
        "docs { select _path, who: open { select _path, status } where _path == \"/board.md\" }",
        "docs { select _path, d: _data.status, v: _views.status, s: status where type == \"board\" }",
        "docs { select _path where _data.status == \"open\" order by _path }",
        // 6.13: views are part of `_data` — a `_data` read of a view name,
        // the whole bag, and a `_data` read of a name no view carries.
        "docs { select _path where type == \"board\" and _data.status == \"open\" }",
        "docs { select _path, t: _data.total where _data.total == 4 }",
        "docs { select _path where type == \"board\" and _data[\"total\"] == 4 }",
        "docs { select _path, d: _data where type == \"board\" }",
        "docs { select _path, ks: entries(_data) { $key values } where type == \"board\" }",
        "docs { select _path where type == \"board\" and entries(_data) exists { $key == \"open\" } }",
        "docs { select _path where _data != null and type == \"contact\" order by _path }",
        "docs { select _path where _data.type == \"contact\" order by _path }",
        "docs { select _path, hit: ^docs { select _path values where _data.total == 4 } where type == \"person\" }",
        "blocks { select _path, t: _doc._data.total where _type == \"heading\" and _doc._data.total == 4 }",
        "docs { select _path, same: ^docs { select _path values where status == ^status } where type == \"contact\" order by _path }",
        "docs { select _path, hit: ^docs count { where total == 4 } where type == \"person\" }",
        "blocks { select _path, t: _doc.total where _type == \"heading\" and _doc.total == 4 }",
        "links { select _path, t: _dst.total where _dst.type == \"person\" }",
        "docs count { where status == \"open\" }",
        "docs exists { where total == 4 }",
        "docs { select _path where type == \"contact\" order by status, _path }",
        "nodes { select _path, _name where _kind == \"md:view\" order by _name }",
    ];
    let mut failures = Vec::new();
    for q in queries {
        let planned = run(&store, &repo, q, 100, None, false);
        let memory = run(&store, &repo, q, 100, None, true);
        let agree = match (&planned, &memory) {
            (Ok(p), Ok(m)) => p == m,
            (Err(p), Err(m)) => p.code == m.code && p.message == m.message,
            _ => false,
        };
        if !agree {
            failures.push(format!(
                "{q}\n    planned:   {}\n    in-memory: {}",
                describe(&planned),
                describe(&memory)
            ));
        }
    }
    assert!(
        failures.is_empty(),
        "{} conformance failure(s):\n{}",
        failures.len(),
        failures.join("\n")
    );

    let paths = |q: &str| -> Vec<String> {
        let res = run(&store, &repo, q, 10, None, false).expect("runs");
        res.to_json()["hits"]
            .as_array()
            .expect("hits")
            .iter()
            .map(|h| h["_path"].as_str().expect("_path").to_owned())
            .collect()
    };
    // /board.md authors `status: open`, but its bare `status` is `["open", 2]`.
    assert_eq!(
        paths("docs { select _path where status == \"open\" }"),
        ["/contacts/ada.md"]
    );
    // …and so is its `_data.status` (6.13: views are part of `_data`);
    // `_frontmatter.status` is the authored value.
    assert_eq!(
        paths("docs { select _path where _data.status == \"open\" order by _path }"),
        ["/contacts/ada.md"]
    );
    assert_eq!(
        paths("docs { select _path where _frontmatter.status == \"open\" order by _path }"),
        ["/board.md", "/contacts/ada.md"]
    );
    assert_eq!(
        paths("docs { select _path where _data.total == 4 }"),
        ["/board.md"]
    );
    assert_eq!(
        paths("docs { select _path where total == 4 }"),
        ["/board.md"]
    );
}

/// The planner declines a query that reads a view name (or the `_views`
/// handle) and plans the same shape over any other name.
#[test]
fn the_planner_declines_a_query_that_reads_a_view() {
    let (store, repo) = views_store();
    let planner = omgbase_surface::SqlitePlanner::new(store.conn(), &repo);
    let plan = |q: &str| {
        let parsed = rewrite_query(&oqx::parse_string(q).expect("parses"), 0);
        planner.try_plan(&parsed, &[]).expect("no store error")
    };
    assert!(plan("docs { where type == \"board\" }").is_some());
    assert!(plan("docs { where type == \"board\" and total == 4 }").is_none());
    assert!(plan("docs { select n: _views.total where type == \"board\" }").is_none());
    assert!(plan("docs { select v: _views where type == \"board\" }").is_none());
    assert!(plan("blocks { where _type == \"heading\" and _doc.total == 4 }").is_none());
}

// ---- dereference (spec/surface §1.7, 6.10) ------------------------------------------------

/// Two repositories in one store: `deref` — companies, a job, three people
/// whose `customer` holds a path (rooted, bare, dangling), a view on
/// `/co/acme.md` whose body dereferences — and `other`, one document.
fn deref_store() -> (Store, String, String) {
    let mut store = Store::open_in_memory_with_capabilities(
        Box::new(SequentialMinter::new()),
        omgbase_store::Capabilities::standard_from_env().expect("OMGBASE_CAPABILITIES"),
    )
    .expect("store");
    let repo = store.create_repo("deref").expect("repo");
    let other = store.create_repo("other").expect("repo");
    let acme = format!(
        "---\ntype: company\ntitle: Acme\ncity: Paris\n---\n# Acme\n\n## Offices\n\nParis. ^hq\n\n{}",
        view_fence(
            "staff",
            "docs { where type == \"person\" and @customer is @\"/co/acme.md\" }"
        ),
    );
    let docs: [(&str, &str); 6] = [
        ("co/acme.md", &acme),
        (
            "co/globex.md",
            "---\ntype: company\ntitle: Globex\ncity: Berlin\n---\n# Globex\n",
        ),
        (
            "jobs/j1.md",
            "---\ntype: job\ntitle: Engineer\nemployer: /co/acme.md\n---\n# Engineer\n",
        ),
        (
            "people/ada.md",
            "---\ntype: person\nname: Ada\ncustomer: /co/acme.md\njobs: [/jobs/j1.md, /jobs/nope.md]\n---\n# Ada\n",
        ),
        (
            "people/ben.md",
            "---\ntype: person\nname: Ben\ncustomer: co/globex.md\n---\n# Ben\n",
        ),
        (
            "people/cy.md",
            "---\ntype: person\nname: Cy\ncustomer: /co/nope.md\n---\n# Cy\n",
        ),
    ];
    let items: Vec<BatchItem> = docs
        .iter()
        .map(|(p, s)| BatchItem::observed(p, s))
        .collect();
    store
        .observe_batch(&repo, &items, CORPUS_TS, &Config::default())
        .expect("deref corpus observed");
    store
        .observe_batch(
            &other,
            &[BatchItem::observed(
                "co/elsewhere.md",
                "---\ntype: company\ntitle: Elsewhere\n---\n# Elsewhere\n",
            )],
            CORPUS_TS,
            &Config::default(),
        )
        .expect("other corpus observed");
    (store, repo, other)
}

/// `@x` asks the store context's resolver. A dereference in a `where` is
/// never pushed down (it may raise); one in a `select` or `order by` beside a
/// pushed conjunct is evaluated by the residual context, which carries the
/// same resolver — so planned must equal in-memory either way. Port of the
/// reference's "dereference" block.
#[test]
fn planned_equals_in_memory_over_dereferences() {
    let (store, repo, other) = deref_store();
    let queries = [
        "@\"/co/acme.md\" { select _title, city }",
        "@\"/co/acme.md\".staff { select name }",
        "@\"/co/acme.md#Offices\" { select _text }",
        "@\"/co/acme.md#^hq\" { select _text }",
        "docs { select name, who: @customer._title where type == \"person\" }",
        "docs { select name, who: @customer._title where _path.startsWith(\"people/\") }",
        "docs { select name, who: @customer._title where _path == \"/people/ada.md\" }",
        "docs { select name where _path.startsWith(\"people/\") and @customer.city == \"Paris\" }",
        "docs { select name where _path.startsWith(\"people/\") and @customer! }",
        "docs { select name where @customer.city == \"Berlin\" }",
        "docs { select name, employers: @jobs { @employer._title values } where _path.startsWith(\"people/\") }",
        "docs { select name values where _path.startsWith(\"people/\") order by @customer._title desc, name }",
        "docs { select name, n: @customer.staff count where _path.startsWith(\"people/\") }",
        "docs { select _path, same: @_path is $it where _path.startsWith(\"co/\") }",
        "blocks { select _text, d: @_doc_id._title where _path == \"/co/acme.md\" and _type == \"heading\" }",
        "nodes { select _name, t: @_block_id._text where _path.startsWith(\"co/\") and _kind == \"md:anchor\" }",
        "links { select _dst_path, t: @_dst_path._title where _path.startsWith(\"jobs/\") }",
        "docs count { where _path.startsWith(\"people/\") and @customer }",
        "docs exists { where @customer.city == \"Paris\" }",
    ];
    let mut failures = Vec::new();
    for q in queries {
        let planned = run(&store, &repo, q, 100, None, false);
        let memory = run(&store, &repo, q, 100, None, true);
        let agree = match (&planned, &memory) {
            (Ok(p), Ok(m)) => p == m,
            (Err(p), Err(m)) => p.code == m.code && p.message == m.message,
            _ => false,
        };
        if !agree {
            failures.push(format!(
                "{q}\n    planned:   {}\n    in-memory: {}",
                describe(&planned),
                describe(&memory)
            ));
        }
    }
    assert!(
        failures.is_empty(),
        "{} conformance failure(s):\n{}",
        failures.len(),
        failures.join("\n")
    );

    // What the scans would find — and nothing of another repository, by path or by id.
    let json = |repo: &str, q: &str| {
        run(&store, repo, q, 10, None, false)
            .expect("runs")
            .to_json()
    };
    assert_eq!(
        json(
            &repo,
            "docs { select @customer._title values where _path.startsWith(\"people/\") }"
        )["values"],
        serde_json::json!(["Acme", "Globex", null])
    );
    assert_eq!(json(&repo, "@\"/co/elsewhere.md\" count")["count"], 0);
    assert_eq!(json(&other, "@\"/co/elsewhere.md\" count")["count"], 1);
    let elsewhere = json(&other, "@\"/co/elsewhere.md\" { select _title }")["hits"][0]["_id"]
        .as_str()
        .expect("_id")
        .to_owned();
    assert_eq!(json(&repo, &format!("@\"{elsewhere}\" count"))["count"], 0);
    assert_eq!(json(&other, &format!("@\"{elsewhere}\" count"))["count"], 1);
}

/// Each distinct address is one keyed lookup per run, misses included: six
/// document rows reading two addresses run the scan, two lookups and the two
/// property reads of the one document found — whatever the number of rows.
#[test]
fn a_dereference_looks_each_address_up_once_per_run() {
    use omgbase_surface::StoreContext;
    use oqx::{Engine, InMemoryEngine};
    use std::collections::HashMap;
    let (store, repo, _) = deref_store();
    let statements = |q: &str| -> usize {
        let parsed = oqx::parse_string(q).expect("parses");
        let engine = InMemoryEngine::new(StoreContext::new(store.conn(), &repo, HashMap::new()));
        engine.run(&parsed, &[]).expect("runs");
        engine.context().statements_run()
    };
    let scan = statements("docs { select _path }");
    assert_eq!(scan, 1);
    assert_eq!(
        statements(
            "docs { select a: @\"/co/acme.md\"._title, b: @\"/co/nope.md\"._title, c: @\"/co/acme.md\".city }"
        ),
        scan + 2 + 2
    );
}

// ---- named fences (spec/surface §1.6) ------------------------------------------------------

/// A code fence with the info string `info`.
fn info_fence(info: &str, body: &str) -> String {
    format!("```{info}\n{body}\n```\n")
}

/// A small repository whose documents name fences: `/package.md` declares
/// `packages` and `card`; `/mixed.md` authors both keys AND declares both
/// names; `/notes/plain.md` authors `card` alone.
fn fences_store() -> (Store, String) {
    let mut store = Store::open_in_memory_with_capabilities(
        Box::new(SequentialMinter::new()),
        omgbase_store::Capabilities::standard_from_env().expect("OMGBASE_CAPABILITIES"),
    )
    .expect("store");
    let repo = store.create_repo("named").expect("repo");
    let package = format!(
        "---\ntype: package\n---\n# Package\n\n{}\n{}",
        info_fence(
            "liquid #packages",
            "{% for p in packages %}{{ p.title }}{% endfor %}"
        ),
        info_fence("liquid template #card", "<card>{{ title }}</card>"),
    );
    let mixed = format!(
        "---\ntype: mixed\npackages: [gold, silver]\ncard: plain\n---\n# Mixed\n\n{}\n{}",
        info_fence("sql #packages", "select 1"),
        info_fence("liquid #card", "{{ title }}"),
    );
    let docs: [(&str, &str); 3] = [
        ("mixed.md", &mixed),
        (
            "notes/plain.md",
            "---\ntype: note\ncard: plain\n---\n# Plain\n",
        ),
        ("package.md", &package),
    ];
    let items: Vec<BatchItem> = docs
        .iter()
        .map(|(p, s)| BatchItem::observed(p, s))
        .collect();
    store
        .observe_batch(&repo, &items, CORPUS_TS, &Config::default())
        .expect("fences corpus observed");
    (store, repo)
}

/// A bare docs name some document declares as a named fence is that fence's
/// node (a view's value) merged with the authored value — never the
/// properties table alone — and `_data.<name>` reads the same. The planner
/// stands aside for a query that reads such a name (or `_fences`) and the
/// store index offers none; the block attributes
/// `_name` / `_source` stay residual beside a pushed conjunct. Planned must
/// equal in-memory; the answers pinned at the end are the ones the
/// properties table would get WRONG. Port of the reference's "named fences"
/// block.
#[test]
fn planned_equals_in_memory_over_named_fences() {
    let (store, repo) = fences_store();
    let queries = [
        "docs { select _path where card == \"plain\" }",
        "docs { select _path where type == \"note\" and card == \"plain\" }",
        "docs { select _path, n: packages count where type == \"package\" }",
        "docs { select _path, src: packages._value where type == \"package\" }",
        "docs { select _path, d: _data.packages, b: _fences.packages._id, p: packages where type == \"mixed\" }",
        "docs { select _path where _data.card == \"plain\" order by _path }",
        "docs { select _path where packages count == 3 }",
        "docs { select _path, hit: ^docs count { where card == \"plain\" } where type == \"note\" }",
        "docs { select _path, same: ^docs { select _path values where card == ^card } where type == \"note\" }",
        "blocks { select _path, src: _doc.card._value where _type == \"heading\" and _doc.type == \"package\" }",
        "blocks { select _path, _name where _type == \"code_fence\" and _name == \"card\" order by _path }",
        "blocks { select _path, _name where _type == \"code_fence\" and _source.contains(\"title\") order by _path }",
        "docs count { where has(packages) }",
        "docs exists { where _fences.card._name == \"card\" }",
        "docs { select _path where _data.packages count == 3 }",
        "docs { select _path where type == \"mixed\" and _data[\"packages\"] count == 3 }",
        "docs { select _path where type != \"nope\" order by card._value, _path }",
        "nodes { select _path, _name where _kind == \"md:named_fence\" order by _path, _name }",
        "docs { select _path where $it[\"card\"] == \"plain\" }",
        "docs { select _path where type == \"mixed\" and $it[\"packages\"] count == 3 }",
        "docs { select _path, b: _fences[\"card\"]._id where type == \"package\" }",
    ];
    let mut failures = Vec::new();
    for q in queries {
        let planned = run(&store, &repo, q, 100, None, false);
        let memory = run(&store, &repo, q, 100, None, true);
        let agree = match (&planned, &memory) {
            (Ok(p), Ok(m)) => p == m,
            (Err(p), Err(m)) => p.code == m.code && p.message == m.message,
            _ => false,
        };
        if !agree {
            failures.push(format!(
                "{q}\n    planned:   {}\n    in-memory: {}",
                describe(&planned),
                describe(&memory)
            ));
        }
    }
    assert!(
        failures.is_empty(),
        "{} conformance failure(s):\n{}",
        failures.len(),
        failures.join("\n")
    );

    let paths = |q: &str| -> Vec<String> {
        let res = run(&store, &repo, q, 10, None, false).expect("runs");
        res.to_json()["hits"]
            .as_array()
            .expect("hits")
            .iter()
            .map(|h| h["_path"].as_str().expect("_path").to_owned())
            .collect()
    };
    // /mixed.md authors `card: plain`, but its bare `card` is `["plain", <node>]`.
    assert_eq!(
        paths("docs { select _path where card == \"plain\" }"),
        ["/notes/plain.md"]
    );
    // `_data.card` reads what the bare `card` reads.
    assert_eq!(
        paths("docs { select _path where _data.card == \"plain\" order by _path }"),
        ["/notes/plain.md"]
    );
    assert_eq!(
        paths("docs { select _path where _data.packages count == 3 }"),
        ["/mixed.md"]
    );
    assert_eq!(
        paths("docs { select _path where packages count == 3 }"),
        ["/mixed.md"]
    );
    // The string key reads the same member as the bare name (oqx 0.32) and
    // is no more a property probe than it is.
    assert_eq!(
        paths("docs { select _path where $it[\"card\"] == \"plain\" }"),
        ["/notes/plain.md"]
    );
    assert_eq!(
        paths(
            "blocks { select _path, _name where _type == \"code_fence\" and _name == \"card\" order by _path }"
        ),
        ["/mixed.md", "/package.md"]
    );
}

// ---- data fences (spec/surface §1.6, 6.16) ---------------------------------------------------

/// A repository whose documents hold data fences: two people with a named
/// `employee_record` (YAML and JSON) and an unnamed fence or a frontmatter
/// key for `team`; `/mixed.md` declares `summary` and `leads` as data fences
/// where `/plain.md` declares `summary` as a plain named fence and `leads`
/// as a view.
fn data_fences_store() -> (Store, String) {
    let mut store = Store::open_in_memory_with_capabilities(
        Box::new(SequentialMinter::new()),
        omgbase_store::Capabilities::standard_from_env().expect("OMGBASE_CAPABILITIES"),
    )
    .expect("store");
    let repo = store.create_repo("data").expect("repo");
    let ann = format!(
        "---\ntype: person\n---\n# Ann\n\n{}\n{}",
        info_fence(
            "yaml data #employee_record",
            "company: abc corp\nstart: 2021"
        ),
        info_fence(
            "json data",
            "{ \"team\": \"platform\", \"tags\": [\"a\", \"b\"] }"
        ),
    );
    let bob = format!(
        "---\ntype: person\nteam: platform\n---\n# Bob\n\n{}",
        info_fence(
            "json data #employee_record",
            "{ \"company\": \"xyz ltd\", \"start\": 2019 }"
        ),
    );
    let mixed = format!(
        "---\ntype: mixed\n---\n# Mixed\n\n{}\n{}",
        info_fence("yaml data #summary", "total: 3"),
        info_fence("yaml data #leads", "count: 2"),
    );
    let plain = format!(
        "---\ntype: mixed\n---\n# Plain\n\n{}\n{}",
        info_fence("liquid #summary", "{{ total }}"),
        info_fence("oqx view #leads", "docs { where type == \"person\" }"),
    );
    let docs: [(&str, &str); 4] = [
        ("mixed.md", &mixed),
        ("people/ann.md", &ann),
        ("people/bob.md", &bob),
        ("plain.md", &plain),
    ];
    let items: Vec<BatchItem> = docs
        .iter()
        .map(|(p, s)| BatchItem::observed(p, s))
        .collect();
    store
        .observe_batch(&repo, &items, CORPUS_TS, &Config::default())
        .expect("data fences corpus observed");
    (store, repo)
}

/// A data fence's contents are `inline` property rows written at ingest, so
/// a query on them is an ordinary property query: planned must equal
/// in-memory, and the answers come from the properties. Port of the
/// reference's "data fences" block.
#[test]
fn planned_equals_in_memory_over_data_fences() {
    let (store, repo) = data_fences_store();
    let queries = [
        "docs { select _path where team == \"platform\" order by _path }",
        "docs { select _path where type == \"person\" and team == \"platform\" order by _path }",
        "docs { select _path where employee_record.company == \"abc corp\" }",
        "docs { select _path where type == \"person\" and employee_record.start > 2020 }",
        "docs { select _path, c: employee_record.company, e: employee_record, t: team where type == \"person\" order by _path }",
        "docs { select _path where _inline.team == \"platform\" }",
        "docs { select _path where _data.team == \"platform\" order by _path }",
        "docs { select _path where \"a\" in tags }",
        "docs { select _path where has(employee_record) order by _path }",
        "docs { select _path, d: _data, i: _inline where type == \"person\" order by _path }",
        "docs { select _path, n: _fences.employee_record._kind where type == \"person\" order by _path }",
        "docs { select _path where summary.total == 3 }",
        "docs { select _path, k: summary._kind, t: summary.total where type == \"mixed\" order by _path }",
        "docs { select _path, n: leads count, c: leads.count where type == \"mixed\" order by _path }",
        "docs { select _path where type != \"nope\" order by employee_record.start, _path }",
        "blocks { select _path where _type == \"heading\" and _doc.team == \"platform\" order by _path }",
        "nodes { select _path, _name where _kind == \"md:data\" order by _path }",
        "nodes { select _path, _name where _attrs.role == \"data\" order by _path, _name }",
    ];
    let mut failures = Vec::new();
    for q in queries {
        let planned = run(&store, &repo, q, 100, None, false);
        let memory = run(&store, &repo, q, 100, None, true);
        let agree = match (&planned, &memory) {
            (Ok(p), Ok(m)) => p == m,
            (Err(p), Err(m)) => p.code == m.code && p.message == m.message,
            _ => false,
        };
        if !agree {
            failures.push(format!(
                "{q}\n    planned:   {}\n    in-memory: {}",
                describe(&planned),
                describe(&memory)
            ));
        }
    }
    assert!(
        failures.is_empty(),
        "{} conformance failure(s):\n{}",
        failures.len(),
        failures.join("\n")
    );

    let paths = |q: &str| -> Vec<String> {
        let res = run(&store, &repo, q, 10, None, false).expect("runs");
        res.to_json()["hits"]
            .as_array()
            .expect("hits")
            .iter()
            .map(|h| h["_path"].as_str().expect("_path").to_owned())
            .collect()
    };
    assert_eq!(
        paths("docs { select _path where team == \"platform\" order by _path }"),
        ["/people/ann.md", "/people/bob.md"]
    );
    assert_eq!(
        paths("docs { select _path where employee_record.company == \"abc corp\" }"),
        ["/people/ann.md"]
    );
    assert_eq!(
        paths("docs { select _path where summary.total == 3 }"),
        ["/mixed.md"]
    );
}

/// A name ONLY data fences declare does not make the planner stand aside —
/// the properties table answers it; a name a data fence declares in one
/// document and a view or a plain named fence declares in another still
/// does, and so do the `_fences` handle and (in a repository that declares
/// any other named fence) the whole `_data`.
#[test]
fn the_planner_plans_a_name_only_data_fences_declare() {
    let (store, repo) = data_fences_store();
    let planner = omgbase_surface::SqlitePlanner::new(store.conn(), &repo);
    let plan = |q: &str| {
        let parsed = rewrite_query(&oqx::parse_string(q).expect("parses"), 0);
        planner.try_plan(&parsed, &[]).expect("no store error")
    };
    assert!(plan("docs { where type == \"person\" }").is_some());
    assert!(plan("docs { where team == \"platform\" }").is_some());
    assert!(
        plan("docs { where type == \"person\" and employee_record.company == \"abc corp\" }")
            .is_some()
    );
    assert!(plan("docs { select e: employee_record where type == \"person\" }").is_some());
    assert!(plan("docs { select d: _data where type == \"person\" }").is_none());
    assert!(plan("docs { where type == \"mixed\" and summary.total == 3 }").is_none());
    assert!(plan("docs { select n: leads where type == \"mixed\" }").is_none());
    assert!(plan("docs { select n: _fences.employee_record where type == \"person\" }").is_none());

    // A repository whose only fences are data fences plans the whole `_data` too.
    let mut only = Store::open_in_memory_with_capabilities(
        Box::new(SequentialMinter::new()),
        omgbase_store::Capabilities::standard_from_env().expect("OMGBASE_CAPABILITIES"),
    )
    .expect("store");
    let only_repo = only.create_repo("only").expect("repo");
    let doc = format!(
        "---\ntype: person\n---\n# A\n\n{}\n{}",
        info_fence("yaml data #rec", "k: v"),
        info_fence("json data", "{ \"team\": \"platform\" }"),
    );
    only.observe_batch(
        &only_repo,
        &[BatchItem::observed("a.md", &doc)],
        CORPUS_TS,
        &Config::default(),
    )
    .expect("observed");
    let planner = omgbase_surface::SqlitePlanner::new(only.conn(), &only_repo);
    let parsed = rewrite_query(
        &oqx::parse_string("docs { select d: _data where type == \"person\" }").expect("parses"),
        0,
    );
    assert!(
        planner
            .try_plan(&parsed, &[])
            .expect("no store error")
            .is_some()
    );
    let q = "docs { select d: _data, r: rec, t: team where type == \"person\" }";
    let planned = run(&only, &only_repo, q, 10, None, false).expect("runs");
    let memory = run(&only, &only_repo, q, 10, None, true).expect("runs");
    assert_eq!(planned, memory);
    let hit = &planned.to_json()["hits"][0];
    assert_eq!(hit["r"]["k"], "v");
    assert_eq!(hit["t"], "platform");
    assert_eq!(hit["d"]["rec"]["k"], "v");
    assert_eq!(hit["d"]["team"], "platform");
}

/// `spec/graph` §2.4: a repository indexed before graph 3.3 holds fence nodes
/// of the old shape until `rebuild-index` or the next ingest of each
/// document — a view's `value` is its body with lines joined by `\n` and no
/// final line ending, its `attrs` is `{}`; a plain fence's `value` is null. A
/// view evaluates the same either way; the rebuild writes today's shape.
#[test]
fn a_view_node_of_the_old_shape_evaluates_identically() {
    let mut store = Store::open_in_memory_with_capabilities(
        Box::new(SequentialMinter::new()),
        omgbase_store::Capabilities::standard_from_env().expect("OMGBASE_CAPABILITIES"),
    )
    .expect("store");
    let repo = store.create_repo("old-shape").expect("repo");
    let board = "# Board\r\n\r\n```oqx view #leads\r\ndocs {\r\n  where type == \"contact\"\r\n}\r\n```\r\n\r\n```liquid template #card\r\nx\r\n```\r\n";
    let items = [
        BatchItem::observed("board.md", board),
        BatchItem::observed("contacts/ada.md", "---\ntype: contact\n---\n# Ada\n"),
    ];
    store
        .observe_batch(&repo, &items, CORPUS_TS, &Config::default())
        .expect("observed");
    let q = "docs { select n: leads count, paths: leads { _path values }, d: _data.leads count, card: card._attrs.lang where _path == \"/board.md\" }";
    let texts = "docs { select v: _fences.leads._value, c: _fences.card._value, lang: _fences.leads._attrs.lang where _path == \"/board.md\" }";
    let hits = |store: &Store, q: &str| -> serde_json::Value {
        run(store, &repo, q, 10, None, false)
            .expect("runs")
            .to_json()["hits"]
            .clone()
    };
    let now = hits(&store, q);
    assert_eq!(now[0]["n"], 1);
    assert_eq!(now[0]["paths"], serde_json::json!(["/contacts/ada.md"]));
    assert_eq!(now[0]["card"], "liquid");
    let shaped = hits(&store, texts);
    assert_eq!(
        shaped[0]["v"],
        "docs {\r\n  where type == \"contact\"\r\n}\r\n"
    );
    assert_eq!(shaped[0]["c"], "x\r\n");
    assert_eq!(shaped[0]["lang"], "oqx");
    store
        .conn()
        .execute(
            "UPDATE nodes SET value = ?1, attrs = '{}' WHERE kind = 'md:view'",
            ["docs {\n  where type == \"contact\"\n}"],
        )
        .expect("old view shape");
    store
        .conn()
        .execute_batch("UPDATE nodes SET value = NULL WHERE kind = 'md:named_fence'")
        .expect("old fence shape");
    assert_eq!(hits(&store, q), now);
    let old = hits(&store, texts);
    assert_eq!(old[0]["v"], "docs {\n  where type == \"contact\"\n}");
    assert_eq!(old[0]["c"], serde_json::Value::Null);
    store
        .rebuild_index(omgbase_store::RebuildTarget::All)
        .expect("rebuild");
    assert_eq!(hits(&store, texts), shaped);
    assert_eq!(hits(&store, q), now);
}
