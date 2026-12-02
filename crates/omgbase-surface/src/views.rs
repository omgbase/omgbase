//! Named views at the query surface (`spec/surface` §1.6, 6.9). A document
//! declares a view with a fence whose info string is `oqx view #<name>`
//! (`spec/graph` §2.1: the `md:view` node, `name` the view's name, `value`
//! the query source). Reading the name on that document's row runs the query
//! — in the SAME run and the SAME store context as the reader, in memory —
//! and the result is the value. Nothing is stored: a view nobody reads costs
//! nothing, and the only thing remembered is a value already produced in THIS
//! run (the store does not change under a query).
//!
//! This module is the state one run shares — the set of declared names (read
//! once; the pushdown planner and the store indexes stand aside for them),
//! the stack of views being evaluated (cycles, the nesting bound), the values
//! produced so far — and the static test the planner applies. The evaluation
//! itself is the context's ([`crate::context`]), where a row read happens.
//! Port of `packages/core/src/oqx-js/views.ts`.

use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use crate::context::{DATA_METHOD, VIEW_METHOD};
use oqx::ast::{Expr, Query};
use oqx::{Node, Value, VisitContext, Visitor, visit};
use rusqlite::Connection;

/// The node kind a view declaration projects (`spec/graph` §2.1).
pub const VIEW_KIND: &str = "md:view";

/// The node kind a named fence that is not a view projects (`spec/graph`
/// §2.1).
pub const NAMED_FENCE_KIND: &str = "md:named_fence";

/// The handle that reads a document's views alone (§1.2): `_views.<name>`,
/// `entries(_views)`.
pub const VIEWS_HANDLE: &str = "_views";

/// The handle that reads a document's data (§1.2): the authored values
/// merged with its named fences (a view's value, any other fence's node) —
/// `_data.<name>`, `entries(_data)`.
pub const DATA_HANDLE: &str = "_data";

/// The handle that reads a document's named fences as nodes (§1.2, §1.6):
/// `_fences.<name>`, `entries(_fences)` — a view's fence
/// included, never evaluated.
pub const FENCES_HANDLE: &str = "_fences";

/// How many views may be under evaluation at once: a view reading a view
/// reading a view … (§1.6).
pub const VIEW_DEPTH_LIMIT: usize = 8;

/// One view under evaluation: its `md:view` node id (identity), its label
/// (`/path.md#name`, for messages) and the longest chain of views evaluated
/// beneath it so far (labels, nearest first).
pub(crate) struct ViewFrame {
    pub(crate) id: String,
    pub(crate) label: String,
    pub(crate) below: Vec<String>,
}

/// A value produced in this run, with the longest chain of views its
/// evaluation nested (its own label first) — so a remembered value answers
/// the nesting bound exactly as a fresh evaluation would, whatever was read
/// first.
pub(crate) struct ViewValue {
    pub(crate) value: Value,
    pub(crate) chain: Vec<String>,
}

/// What one query run shares about views.
#[derive(Default)]
pub(crate) struct ViewRuntime {
    /// The names a named fence of the repository's live documents answers
    /// at read time — a view's value, an inert fence's node; a name only
    /// data fences declare is not among them. `None` until first asked.
    pub(crate) names: RefCell<Option<Rc<HashSet<String>>>>,
    /// The views being evaluated, outermost first.
    pub(crate) stack: RefCell<Vec<ViewFrame>>,
    /// The values produced in this run, by `md:view` node id.
    pub(crate) values: RefCell<HashMap<String, ViewValue>>,
    /// Set when the run was failed by a refusal about the SHAPE of the view
    /// graph — a cycle, the nesting bound — as opposed to a view whose own
    /// query failed: it names the whole chain, so the views it passes through
    /// on the way out do not wrap it again (the reference's `ViewRefusal`).
    pub(crate) refused: Cell<bool>,
}

/// How a view is named in an error or a chain: its document's reference
/// path, `#`, its name.
#[must_use]
pub fn view_label(reference_path: &str, name: &str) -> String {
    format!("{reference_path}#{name}")
}

/// `circular view: /a.md#x -> /b.md#y -> /a.md#x` — the chain from the view's
/// first evaluation to the read that closes it.
#[must_use]
pub fn circular_view_message(chain: &[String]) -> String {
    format!("circular view: {}", chain.join(" -> "))
}

/// `views nest deeper than 8: /a.md#v1 -> … -> /a.md#v9` — the chain that
/// would be under evaluation.
#[must_use]
pub fn view_depth_message(chain: &[String]) -> String {
    format!(
        "views nest deeper than {VIEW_DEPTH_LIMIT}: {}",
        chain.join(" -> ")
    )
}

/// `view /a.md#x: <the inner message>` — a view whose query did not parse, or
/// raised.
#[must_use]
pub fn view_error_message(label: &str, inner: &str) -> String {
    format!("view {label}: {inner}")
}

/// The declared fence names of a repository, two ways (§1 "Named fences").
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FenceNames {
    /// Every name a named fence declares — what `_fences` knows.
    pub all: HashSet<String>,
    /// The names at least one fence answers AT READ TIME — a view's value,
    /// an inert fence's node. A name only DATA fences declare is not here:
    /// its value is property rows (`spec/properties` §3.5), so the bare name
    /// is an ordinary property read the planner and the store indexes serve.
    pub contributing: HashSet<String>,
}

/// Whether a declaring node — its `kind` and its `attrs` JSON text — is a
/// data fence by the one (language, role) dispatch
/// ([`omgbase_graph::fence_evaluator`]).
#[must_use]
pub fn is_data_fence_node(kind: &str, attrs: Option<&str>) -> bool {
    let attrs: serde_json::Value = attrs
        .and_then(|a| serde_json::from_str(a).ok())
        .unwrap_or(serde_json::Value::Null);
    let (lang, role) = omgbase_graph::fence_pair_of_node(kind, &attrs);
    omgbase_graph::fence_evaluator(lang, role) == Some(omgbase_graph::FenceEvaluator::Data)
}

/// Both sets of [`FenceNames`] for `repo_id`: one statement over the
/// `md:view` and `md:named_fence` nodes of live documents (`spec/graph`
/// §2.1), served by `idx_nodes_kind` — one row per distinct (name, kind,
/// attrs), each judged by the dispatch.
pub fn declared_fence_sets(conn: &Connection, repo_id: &str) -> rusqlite::Result<FenceNames> {
    let mut stmt = conn.prepare_cached(
        "SELECT DISTINCT n.name AS name, n.kind AS kind, n.attrs AS attrs FROM nodes n JOIN docs d ON d.doc_id = n.doc_id \
         WHERE n.repo_id = ?1 AND d.deleted_at IS NULL AND n.kind IN (?2, ?3)",
    )?;
    let rows = stmt.query_map(
        rusqlite::params![repo_id, VIEW_KIND, NAMED_FENCE_KIND],
        |r| {
            Ok((
                r.get::<_, Option<String>>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        },
    )?;
    let mut out = FenceNames::default();
    for row in rows {
        let (Some(name), kind, attrs) = row? else {
            continue;
        };
        if !is_data_fence_node(&kind, attrs.as_deref()) {
            out.contributing.insert(name.clone());
        }
        out.all.insert(name);
    }
    Ok(out)
}

/// The names of `repo_id` a named fence answers at read time — a view's
/// value, an inert fence's node ([`FenceNames::contributing`]): the names the
/// planner and the store index stand aside for. A name only data fences
/// declare is not among them.
pub fn declared_fence_names(conn: &Connection, repo_id: &str) -> rusqlite::Result<HashSet<String>> {
    Ok(declared_fence_sets(conn, repo_id)?.contributing)
}

struct ReadsView<'n> {
    names: &'n HashSet<String>,
    found: bool,
    /// Every `_data` the tree names, and those that are the receiver of a
    /// `.name` or a string key: the difference is `_data` read WHOLE
    /// (`entries(_data)`, a projected `_data`, `_data != null`), which holds
    /// every named fence of its document. Counted, since the traversal meets
    /// a handle and the member over it as two nodes.
    handles: usize,
    keyed: usize,
}

fn is_data_handle(e: &Expr) -> bool {
    matches!(
        e,
        Expr::Ident { name, .. } | Expr::Outer { name, .. } | Expr::Member { name, .. }
            if name == DATA_HANDLE
    )
}

impl Visitor<'_> for ReadsView<'_> {
    fn enter(&mut self, node: Node<'_>, _ctx: &VisitContext<'_>) -> bool {
        if let Node::Expr(e) = node {
            if is_data_handle(e) {
                self.handles += 1;
            }
            if let Expr::Member { recv, .. } | Expr::Lookup { recv, .. } = e
                && is_data_handle(recv)
            {
                self.keyed += 1;
            }
            // `_data.<name>` as the runner rewrote it (`crate::query`).
            if matches!(e, Expr::Call { name, .. } if name == DATA_METHOD) {
                self.handles += 1;
                self.keyed += 1;
            }
        }
        match node {
            // A string key (`$it["open-leads"]`, `_views["open-leads"]`; oqx
            // 0.32) names a member as `.name` does.
            Node::Expr(
                Expr::Ident { name, .. }
                | Expr::Outer { name, .. }
                | Expr::Member { name, .. }
                | Expr::Lookup { name, .. },
            ) if name == VIEWS_HANDLE || name == FENCES_HANDLE || self.names.contains(name) => {
                self.found = true;
            }
            // `_views.<name>` as the runner rewrote it (`crate::query`).
            Node::Expr(Expr::Call { name, .. }) if name == VIEW_METHOD => self.found = true,
            _ => {}
        }
        !self.found
    }
}

/// Does the query read a name a named fence may answer — the `_views` or
/// `_fences` handle, or any declared fence name (a view's or any other
/// named fence's), as a bare name, a `^` name, a member or a string key
/// (`leads`, `^leads`, `_doc.leads`, `_data.leads`, `$it["open-leads"]`) — or,
/// in a repository that declares any named fence, the WHOLE `_data` handle
/// (`entries(_data)`, a projected `_data`), which holds its document's named
/// fences? Judged over every name in the tree, at any depth and whatever row
/// it is read from: conservative (a block attribute that happens to share a
/// fence's name counts), never wrong. The pushdown planner declines such a query whole
/// ([`crate::planner`]): the properties table cannot answer a named fence,
/// and a view read may raise.
#[must_use]
pub fn reads_view_name(q: &Query, names: &HashSet<String>) -> bool {
    let mut v = ReadsView {
        names,
        found: false,
        handles: 0,
        keyed: 0,
    };
    visit(Node::Query(q), &mut v);
    v.found || (!names.is_empty() && v.handles > v.keyed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names() -> HashSet<String> {
        HashSet::from(["leads".to_owned()])
    }

    #[test]
    fn a_view_name_is_seen_at_any_depth_and_in_every_position() {
        for src in [
            "docs { leads count > 0 }",
            "docs { select n: _blocks count { ^leads count > 0 } }",
            "blocks { _doc.leads count > 0 }",
            "docs { select _data.leads }",
            "docs { select x: _views.other }",
            "docs { select x: _fences.other }",
            "docs { select e: entries(_fences) }",
            "docs { order by leads count }",
            "docs { select x: $it[\"leads\"] }",
            "docs { select x: _views[\"other\"] }",
            // the whole `_data` holds the views (6.13)
            "docs { select d: _data }",
            "docs { select e: entries(_data) }",
            "docs { _data != null and type == \"contact\" }",
            "blocks { select d: _doc._data }",
            "docs { select n: _blocks count { ^_data != null } }",
            "docs { select d: _data, t: _data.type }",
            "docs { select x: _data[\"leads\"] }",
        ] {
            let q = oqx::parse_string(src).unwrap();
            assert!(reads_view_name(&q, &names()), "{src}");
        }
        for src in [
            "docs { type == \"contact\" }",
            "docs { select lead, stage where _title == \"leads\" }",
            // a key of `_data` that no fence carries is the authored read
            "docs { _data.type == \"contact\" }",
            "docs { select t: _data[\"type\"], o: _doc._data.owner }",
            "docs { select f: _frontmatter, i: entries(_inline) }",
        ] {
            let q = oqx::parse_string(src).unwrap();
            assert!(!reads_view_name(&q, &names()), "{src}");
        }
        // …and with no named fence anywhere the whole `_data` is authored.
        let q = oqx::parse_string("docs { select d: _data }").unwrap();
        assert!(!reads_view_name(&q, &HashSet::new()));
    }

    #[test]
    fn the_messages_are_the_reference_s() {
        let chain = [
            "/a.md#x".to_owned(),
            "/b.md#y".to_owned(),
            "/a.md#x".to_owned(),
        ];
        assert_eq!(
            circular_view_message(&chain),
            "circular view: /a.md#x -> /b.md#y -> /a.md#x"
        );
        assert_eq!(
            view_depth_message(&chain[..2]),
            "views nest deeper than 8: /a.md#x -> /b.md#y"
        );
        assert_eq!(
            view_error_message(&view_label("/a.md", "x"), "boom"),
            "view /a.md#x: boom"
        );
    }
}
