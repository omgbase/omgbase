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

/// The handle that reads a document's data (§1.2, 6.13): the authored values
/// merged with its views — `_data.<name>`, `entries(_data)`.
pub const DATA_HANDLE: &str = "_data";

/// The handle that reads a document's named fences as blocks (§1.2, §1.6):
/// `_named_blocks.<name>`, `entries(_named_blocks)` — a view's fence
/// included, never evaluated.
pub const NAMED_BLOCKS_HANDLE: &str = "_named_blocks";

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
    /// The names any live document of the repository declares as a named
    /// fence — views and every other named fence; `None` until first asked.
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

/// The names any live document of `repo_id` declares as a named fence — a
/// view's or any other named fence's (`spec/graph` §2.1: the `md:view` and
/// `md:named_fence` nodes) — one statement, served by `idx_nodes_kind`.
pub fn declared_fence_names(conn: &Connection, repo_id: &str) -> rusqlite::Result<HashSet<String>> {
    let mut stmt = conn.prepare_cached(
        "SELECT DISTINCT n.name AS name FROM nodes n JOIN docs d ON d.doc_id = n.doc_id \
         WHERE n.repo_id = ?1 AND d.deleted_at IS NULL AND n.kind IN (?2, ?3)",
    )?;
    let rows = stmt.query_map(
        rusqlite::params![repo_id, VIEW_KIND, NAMED_FENCE_KIND],
        |r| r.get::<_, Option<String>>(0),
    )?;
    let mut out = HashSet::new();
    for name in rows {
        if let Some(name) = name? {
            out.insert(name);
        }
    }
    Ok(out)
}

struct ReadsView<'n> {
    names: &'n HashSet<String>,
    found: bool,
    /// Every `_data` the tree names, and those that are the receiver of a
    /// `.name` or a string key: the difference is `_data` read WHOLE
    /// (`entries(_data)`, a projected `_data`, `_data != null`), which holds
    /// every view of its document (6.13). Counted, since the traversal meets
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
            ) if name == VIEWS_HANDLE
                || name == NAMED_BLOCKS_HANDLE
                || self.names.contains(name) =>
            {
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
/// `_named_blocks` handle, or any declared fence name (a view's or any other
/// named fence's), as a bare name, a `^` name, a member or a string key
/// (`leads`, `^leads`, `_doc.leads`, `_data.leads`, `$it["open-leads"]`) — or,
/// in a repository that declares any named fence, the WHOLE `_data` handle
/// (`entries(_data)`, a projected `_data`), which holds its document's views
/// (6.13)? Judged over every name in the tree, at any depth and whatever row
/// it is read from: conservative (a block attribute that happens to share a
/// fence's name counts; a fence that is not a view counts for the whole
/// `_data`), never wrong. The pushdown planner declines such a query whole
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
            "docs { select x: _named_blocks.other }",
            "docs { select e: entries(_named_blocks) }",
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
