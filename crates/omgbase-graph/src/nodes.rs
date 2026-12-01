//! Node projection (§2): the Markdown adapter's nodes over each block's
//! own, masked text, the `md:section` shape the store appends, ordinals and
//! `node_id`.

use std::collections::HashMap;
use std::fmt;
use std::sync::LazyLock;

use omgbase_format::hash::{hex, sha256};
use omgbase_format::text::{strip_kind_syntax, strip_quote_markers};
use omgbase_format::{AttrValue, Attrs, BlockKind};
use omgbase_properties::{DocBlock, line_field, own_text};
use regex::Regex;
use serde_json::{Map as JsonMap, Value as Json};

use crate::mask::mask_code_bytes;

/// JavaScript's `\s` (WhiteSpace + LineTerminator), as a regex class body:
/// the reference's patterns run without the `u` flag, so `\s` is this set,
/// not Unicode `White_Space` (U+0085 is not in it; U+FEFF is).
pub(crate) const JS_WS: &str = r"\t\n\x0B\x0C\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}";

/// JavaScript's multiline `^`/`$` sit at these line terminators.
pub(crate) const JS_LINE_TERMINATORS: [char; 4] = ['\n', '\r', '\u{2028}', '\u{2029}'];

/// `\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)`.
static LINK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r#"\[([^\]]*)\]\(([^){JS_WS}]+)(?:[{JS_WS}]+"[^"]*")?\)"#
    ))
    .expect("valid")
});
/// `\[\[([^\]]+)\]\]`.
static WIKILINK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[\[([^\]]+)\]\]").expect("valid"));
/// `\^([a-zA-Z0-9_-]+)`.
static ANCHOR: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\^([a-zA-Z0-9_-]+)").expect("valid"));
/// The bracketed inline field of `spec/properties` §3.2 (the reference's
/// `i` flag only widens `[a-z]` to ASCII letters).
static BRACKETED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"[\[(]([A-Za-z][A-Za-z0-9_]*)::[ \t]*([^\]\n)]*?)[ \t]*[\])]").expect("valid")
});

/// A node kind (§2.1, §2.2).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum NodeKind {
    Link,
    Wikilink,
    Task,
    Anchor,
    InlineField,
    View,
    Section,
}

impl NodeKind {
    /// The `nodes.kind` string.
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            NodeKind::Link => "md:link",
            NodeKind::Wikilink => "md:wikilink",
            NodeKind::Task => "md:task",
            NodeKind::Anchor => "md:anchor",
            NodeKind::InlineField => "md:inline_field",
            NodeKind::View => "md:view",
            NodeKind::Section => "md:section",
        }
    }

    /// The inverse of [`NodeKind::as_str`].
    #[must_use]
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "md:link" => Some(NodeKind::Link),
            "md:wikilink" => Some(NodeKind::Wikilink),
            "md:task" => Some(NodeKind::Task),
            "md:anchor" => Some(NodeKind::Anchor),
            "md:inline_field" => Some(NodeKind::InlineField),
            "md:view" => Some(NodeKind::View),
            "md:section" => Some(NodeKind::Section),
            _ => None,
        }
    }
}

impl fmt::Display for NodeKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// One projected node before it has an id (§2.1, §2.2).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProjectedNode {
    pub kind: NodeKind,
    /// The block the node is anchored to (a real id at ingest).
    pub block_id: String,
    pub name: Option<String>,
    pub value: Option<String>,
    /// `[start, end)` **byte** offsets into the block's UTF-8 `raw`, or
    /// `None` (sections).
    pub span: Option<(usize, usize)>,
    /// JSON object.
    pub attrs: JsonMap<String, Json>,
}

impl ProjectedNode {
    fn new(kind: NodeKind, block_id: &str) -> Self {
        Self {
            kind,
            block_id: block_id.to_owned(),
            name: None,
            value: None,
            span: None,
            attrs: JsonMap::new(),
        }
    }

    /// §2.2: an `md:section` node for a `sections` row (`name` = the
    /// heading's text; `attrs = { level, first_ordinal, last_ordinal }`; no
    /// span).
    #[must_use]
    pub fn section(
        heading_block: &str,
        text: &str,
        level: i64,
        first_ordinal: i64,
        last_ordinal: i64,
    ) -> Self {
        let mut attrs = JsonMap::new();
        attrs.insert("level".to_owned(), Json::from(level));
        attrs.insert("first_ordinal".to_owned(), Json::from(first_ordinal));
        attrs.insert("last_ordinal".to_owned(), Json::from(last_ordinal));
        Self {
            kind: NodeKind::Section,
            block_id: heading_block.to_owned(),
            name: Some(text.to_owned()),
            value: None,
            span: None,
            attrs,
        }
    }
}

/// The view a code fence declares (§2.1, since 3.1), from its attrs
/// (`spec/format`: `lang` is the info string's first word, `info` the rest):
/// its name when `lang` is `oqx` and `info` is exactly `view #<name>` with
/// `<name>` = `[A-Za-z_][A-Za-z0-9_-]*`, else `None` — a plain `oqx` fence, a
/// fence with a name and no `view` role, and every other info string are
/// inert.
#[must_use]
pub fn view_name(attrs: &Attrs) -> Option<&str> {
    if !matches!(attrs.get("lang"), Some(AttrValue::Str(lang)) if lang == "oqx") {
        return None;
    }
    let Some(AttrValue::Str(info)) = attrs.get("info") else {
        return None;
    };
    let name = info.strip_prefix("view #")?;
    let mut chars = name.chars();
    let first = chars.next()?;
    if !(first.is_ascii_alphabetic() || first == '_') {
        return None;
    }
    chars
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        .then_some(name)
}

/// A code fence's body (§2.1): its `raw` after `spec/format` §4.1 steps 1–2
/// — up to `quote_depth` blockquote markers removed from every line after
/// the first, the opening fence line and the matching closing fence line
/// dropped — with its lines joined by `\n`. Whitespace is otherwise as
/// written.
#[must_use]
pub fn fence_body(raw: &str, quote_depth: usize) -> String {
    let unquoted = strip_quote_markers(raw, quote_depth);
    let body = strip_kind_syntax(&unquoted, BlockKind::CodeFence);
    body.replace("\r\n", "\n").replace('\r', "\n")
}

fn scan_block(b: &DocBlock<'_>, quote_depth: usize, out: &mut Vec<ProjectedNode>) {
    let id = b.block_id;
    // §1: the block's own text (children blanked — a feature belongs to the
    // innermost block), then code masked; a code_fence projects nothing. Both
    // masks keep byte length, so spans index the original `raw`.
    let scan = if b.kind == BlockKind::CodeFence {
        String::new()
    } else {
        mask_code_bytes(&own_text(b))
    };
    for m in LINK.captures_iter(&scan) {
        let whole = m.get(0).expect("match");
        let mut n = ProjectedNode::new(NodeKind::Link, id);
        n.name = Some(m[1].to_owned());
        n.value = Some(m[2].to_owned());
        n.span = Some((whole.start(), whole.end()));
        out.push(n);
    }
    for m in WIKILINK.captures_iter(&scan) {
        let whole = m.get(0).expect("match");
        let mut n = ProjectedNode::new(NodeKind::Wikilink, id);
        n.value = Some(m[1].to_owned());
        n.span = Some((whole.start(), whole.end()));
        out.push(n);
    }
    if b.kind == BlockKind::Task {
        let checked = matches!(b.attrs.get("checked"), Some(AttrValue::Bool(true)));
        let mut n = ProjectedNode::new(NodeKind::Task, id);
        n.value = Some(b.text.to_owned());
        n.span = Some((0, b.raw.len()));
        n.attrs.insert("checked".to_owned(), Json::Bool(checked));
        out.push(n);
    }
    for m in ANCHOR.captures_iter(&scan) {
        let whole = m.get(0).expect("match");
        let mut n = ProjectedNode::new(NodeKind::Anchor, id);
        n.name = Some(m[1].to_owned());
        n.span = Some((whole.start(), whole.end()));
        out.push(n);
    }
    for m in BRACKETED.captures_iter(&scan) {
        let whole = m.get(0).expect("match");
        let mut n = ProjectedNode::new(NodeKind::InlineField, id);
        n.name = Some(m[1].to_owned());
        n.value = Some(m[2].to_owned());
        n.span = Some((whole.start(), whole.end()));
        out.push(n);
    }
    // The line form (`spec/properties` §3.2, 1.1: a list marker and a task
    // checkbox may precede the key); the span runs from the key to the end of
    // the trimmed value.
    let mut line_start = 0;
    for line in scan.split(JS_LINE_TERMINATORS) {
        if let Some((key, value, start, end)) = line_field(line) {
            let mut n = ProjectedNode::new(NodeKind::InlineField, id);
            n.name = Some(key.to_owned());
            n.value = Some(value.to_owned());
            n.span = Some((line_start + start, line_start + end));
            out.push(n);
        }
        // Every terminator is one byte except U+2028/U+2029 (three); recover
        // the width from the source.
        let next = line_start + line.len();
        line_start = match scan[next..].chars().next() {
            Some(t) => next + t.len_utf8(),
            None => next,
        };
    }
    // §2.1 (3.1): a fence whose info string is exactly `oqx view #<name>`
    // declares a view — `name` the view's name, `value` the body, the span
    // the whole block.
    if b.kind == BlockKind::CodeFence
        && let Some(name) = view_name(b.attrs)
    {
        let mut n = ProjectedNode::new(NodeKind::View, id);
        n.name = Some(name.to_owned());
        n.value = Some(fence_body(b.raw, quote_depth));
        n.span = Some((0, b.raw.len()));
        out.push(n);
    }
    let inner = if b.kind == BlockKind::Blockquote {
        quote_depth + 1
    } else {
        quote_depth
    };
    for child in &b.children {
        scan_block(child, inner, out);
    }
}

/// §2.1: the Markdown adapter's nodes over the body blocks in pre-order —
/// per block, over its own text, all links, all wikilinks, the task, all
/// anchors, then the inline fields (bracketed, then line form), then the view
/// a fence declares (3.1). A container's
/// own text excludes its children, so a feature inside a list item is
/// projected once, for the item (1.1; §8). Spans are bytes into the block's
/// `raw`.
#[must_use]
pub fn project_nodes(blocks: &[DocBlock<'_>]) -> Vec<ProjectedNode> {
    let mut out = Vec::new();
    for b in blocks {
        scan_block(b, 0, &mut out);
    }
    out
}

/// §2.3: `"n_"` + the first 12 hex of
/// `sha256(doc_id + "|" + block_id + "|" + kind + "|" + ordinal)`.
#[must_use]
pub fn node_id(doc_id: &str, block_id: &str, kind: &str, ordinal: u32) -> String {
    let digest = sha256(format!("{doc_id}|{block_id}|{kind}|{ordinal}").as_bytes());
    format!("n_{}", &hex(&digest)[..12])
}

/// A node with its id and ordinal (§2.3).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NodeRow<'a> {
    pub node_id: String,
    /// The count of earlier nodes of the same `(kind, block_id)`.
    pub ordinal: u32,
    pub node: &'a ProjectedNode,
}

/// §2.3: assign ordinals and ids to a document's nodes in list order (the
/// adapter nodes followed by the section nodes).
#[must_use]
pub fn node_rows<'a>(doc_id: &str, nodes: &'a [ProjectedNode]) -> Vec<NodeRow<'a>> {
    let mut counters: HashMap<(NodeKind, &str), u32> = HashMap::new();
    nodes
        .iter()
        .map(|n| {
            let ordinal = counters.entry((n.kind, n.block_id.as_str())).or_insert(0);
            let this = *ordinal;
            *ordinal += 1;
            NodeRow {
                node_id: node_id(doc_id, &n.block_id, n.kind.as_str(), this),
                ordinal: this,
                node: n,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use omgbase_format::parse_markdown;

    fn nodes_of(source: &str) -> Vec<ProjectedNode> {
        let tree = parse_markdown(source);
        let ids: Vec<String> = (0..DocBlock::count(&tree.children))
            .map(|i| format!("b_{i}"))
            .collect();
        let blocks = DocBlock::from_blocks(&tree.children, &ids);
        project_nodes(&blocks)
    }

    /// `(kind, block_id, name, value, span)`.
    type View<'a> = (
        NodeKind,
        &'a str,
        Option<&'a str>,
        Option<&'a str>,
        Option<(usize, usize)>,
    );

    fn view(nodes: &[ProjectedNode]) -> Vec<View<'_>> {
        nodes
            .iter()
            .map(|n| {
                (
                    n.kind,
                    n.block_id.as_str(),
                    n.name.as_deref(),
                    n.value.as_deref(),
                    n.span,
                )
            })
            .collect()
    }

    #[test]
    fn node_id_is_the_sha256_prefix() {
        let id = node_id("d_0", "b_1", "md:link", 0);
        assert_eq!(id.len(), 14);
        assert_eq!(
            id,
            format!("n_{}", &hex(&sha256(b"d_0|b_1|md:link|0"))[..12])
        );
        assert_ne!(id, node_id("d_0", "b_1", "md:link", 1));
    }

    #[test]
    fn links_with_titles_images_and_spans() {
        let n = nodes_of("See [t](x.md \"title\") and ![alt](img.png)\n");
        assert_eq!(
            view(&n),
            vec![
                (
                    NodeKind::Link,
                    "b_0",
                    Some("t"),
                    Some("x.md"),
                    Some((4, 21))
                ),
                (
                    NodeKind::Link,
                    "b_0",
                    Some("alt"),
                    Some("img.png"),
                    Some((27, 41))
                ),
            ]
        );
        assert!(
            nodes_of("[t](a b)\n").is_empty(),
            "no space in a destination"
        );
        assert!(nodes_of("[t]()\n").is_empty());
        let n = nodes_of("[](x)\n");
        assert_eq!(n[0].name.as_deref(), Some(""));
    }

    #[test]
    fn spans_are_bytes_into_raw() {
        let n = nodes_of("héllo [t](x) `é` [[w]]\n");
        let raw = "héllo [t](x) `é` [[w]]";
        assert_eq!(
            n[0].span,
            Some((raw.find("[t]").unwrap(), raw.find("[t]").unwrap() + 6))
        );
        assert_eq!(n[1].kind, NodeKind::Wikilink);
        assert_eq!(n[1].span, Some((raw.find("[[").unwrap(), raw.len())));
        let n = nodes_of("- [x] dö it\n");
        let task = n.iter().find(|n| n.kind == NodeKind::Task).unwrap();
        assert_eq!(task.span, Some((0, "- [x] dö it".len())));
    }

    #[test]
    fn wikilinks_keep_aliases_and_fragments() {
        let n = nodes_of("[[note|Alias]] [[a#H]] [[b^r]]\n");
        let values: Vec<&str> = n
            .iter()
            .filter(|n| n.kind == NodeKind::Wikilink)
            .map(|n| n.value.as_deref().unwrap())
            .collect();
        assert_eq!(values, ["note|Alias", "a#H", "b^r"]);
        // `^r` inside the wikilink is also an anchor match.
        let anchors: Vec<&str> = n
            .iter()
            .filter(|n| n.kind == NodeKind::Anchor)
            .map(|n| n.name.as_deref().unwrap())
            .collect();
        assert_eq!(anchors, ["r"]);
    }

    #[test]
    fn tasks_project_once_per_nesting_level_of_the_task_only() {
        let n = nodes_of("- [ ] open\n- [x] done\n");
        let tasks: Vec<_> = n
            .iter()
            .filter(|n| n.kind == NodeKind::Task)
            .map(|n| {
                (
                    n.block_id.as_str(),
                    n.value.as_deref().unwrap(),
                    n.attrs["checked"].as_bool().unwrap(),
                )
            })
            .collect();
        assert_eq!(tasks, [("b_1", "open", false), ("b_2", "done", true)]);
        assert_eq!(n[0].kind, NodeKind::Task, "the list itself is not a task");
    }

    #[test]
    fn anchors() {
        let n = nodes_of("Para ^ref-1 and ^x_y and ^ (none)\n");
        assert_eq!(
            view(&n),
            vec![
                (NodeKind::Anchor, "b_0", Some("ref-1"), None, Some((5, 11))),
                (NodeKind::Anchor, "b_0", Some("x_y"), None, Some((16, 20))),
            ]
        );
    }

    #[test]
    fn inline_fields_bracketed_then_line_form_with_spans() {
        let n = nodes_of("key:: two words  \nSee [k2:: v] (k3::\tw )\n");
        let fields: Vec<_> = n
            .iter()
            .filter(|n| n.kind == NodeKind::InlineField)
            .map(|n| {
                (
                    n.name.as_deref().unwrap(),
                    n.value.as_deref().unwrap(),
                    n.span.unwrap(),
                )
            })
            .collect();
        let raw = "key:: two words  \nSee [k2:: v] (k3::\tw )";
        assert_eq!(
            fields,
            [
                (
                    "k2",
                    "v",
                    (raw.find("[k2").unwrap(), raw.find("[k2").unwrap() + 8)
                ),
                ("k3", "w", (raw.find("(k3").unwrap(), raw.len())),
                ("key", "two words", (0, 15)),
            ]
        );
        // Leading blanks on a continuation line: the span starts at the key.
        assert_eq!(line_field("  \tkey::  v \t"), Some(("key", "v", 3, 11)));
        assert_eq!(line_field("k::"), Some(("k", "", 0, 3)));
        assert_eq!(line_field("k: v"), None);
        let n = nodes_of("first\n  key:: v\n");
        assert_eq!(n[0].span, Some((8, 15)));
        // Line form after a list marker (1.1): the item's node, span from the
        // key; the list projects nothing.
        assert_eq!(
            view(&nodes_of("- k:: v  \n")),
            vec![(
                NodeKind::InlineField,
                "b_1",
                Some("k"),
                Some("v"),
                Some((2, 7))
            )]
        );
        let n = nodes_of("- [ ] due:: fri\n");
        assert_eq!(
            view(&n),
            vec![
                (
                    NodeKind::Task,
                    "b_1",
                    None,
                    Some("due:: fri"),
                    Some((0, 15))
                ),
                (
                    NodeKind::InlineField,
                    "b_1",
                    Some("due"),
                    Some("fri"),
                    Some((6, 15))
                ),
            ]
        );
        // A bracketed field alone on a line is one node.
        assert_eq!(
            nodes_of("[k:: v]\n")
                .iter()
                .filter(|n| n.kind == NodeKind::InlineField)
                .count(),
            1
        );
        // Later lines, CRLF and U+2028 terminators.
        let n = nodes_of("a:: 1\r\nb:: 2\u{2028}c:: 3\n");
        let spans: Vec<_> = n
            .iter()
            .map(|n| (n.name.as_deref().unwrap(), n.span.unwrap()))
            .collect();
        assert_eq!(spans, [("a", (0, 5)), ("b", (7, 12)), ("c", (15, 20))]);
        // Key case preserved; value trimmed.
        let n = nodes_of("Key_1::   v  \n");
        assert_eq!(
            (n[0].name.as_deref(), n[0].value.as_deref(), n[0].span),
            (Some("Key_1"), Some("v"), Some((0, 11)))
        );
        assert_eq!(nodes_of("k::\n")[0].value.as_deref(), Some(""));
    }

    #[test]
    fn code_is_not_prose() {
        assert!(nodes_of("```\n[t](x) [[w]] ^a k:: v\n```\n").is_empty());
        assert!(nodes_of("see `[t](x)` and `[[w]]`\n").is_empty());
        let n = nodes_of("`x` [t](y)\n");
        assert_eq!(n[0].span, Some((4, 10)));
    }

    #[test]
    fn containers_project_their_own_text_only() {
        let n = nodes_of("- see [t](x)\n");
        assert_eq!(
            view(&n),
            vec![(NodeKind::Link, "b_1", Some("t"), Some("x"), Some((6, 12)))]
        );
        let n = nodes_of("> [[w]]\n");
        assert_eq!(
            view(&n),
            vec![(NodeKind::Wikilink, "b_1", None, Some("w"), Some((0, 5)))]
        );
        // Nested: the inner item only, span into its raw.
        let n = nodes_of("- outer\n  - inner [a](/x.md)\n");
        assert_eq!(
            view(&n),
            vec![(
                NodeKind::Link,
                "b_4",
                Some("a"),
                Some("/x.md"),
                Some((8, 18))
            )]
        );
    }

    #[test]
    fn ordinals_count_per_kind_and_block() {
        let n = nodes_of("[a](x) [b](y) [[w]]\n\n[c](z)\n");
        let rows = node_rows("d_0", &n);
        let view: Vec<(NodeKind, &str, u32)> = rows
            .iter()
            .map(|r| (r.node.kind, r.node.block_id.as_str(), r.ordinal))
            .collect();
        assert_eq!(
            view,
            [
                (NodeKind::Link, "b_0", 0),
                (NodeKind::Link, "b_0", 1),
                (NodeKind::Wikilink, "b_0", 0),
                (NodeKind::Link, "b_1", 0),
            ]
        );
        assert_eq!(rows[0].node_id, node_id("d_0", "b_0", "md:link", 0));
        assert_eq!(rows[1].node_id, node_id("d_0", "b_0", "md:link", 1));
        let mut ids: Vec<&str> = rows.iter().map(|r| r.node_id.as_str()).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), 4);
    }

    #[test]
    fn section_shape() {
        let s = ProjectedNode::section("b_0", "Title", 1, 0, 3);
        assert_eq!(s.kind, NodeKind::Section);
        assert_eq!(s.name.as_deref(), Some("Title"));
        assert_eq!(s.value, None);
        assert_eq!(s.span, None);
        assert_eq!(
            Json::Object(s.attrs.clone()),
            serde_json::json!({"level": 1, "first_ordinal": 0, "last_ordinal": 3})
        );
        assert_eq!(NodeKind::parse("md:section"), Some(NodeKind::Section));
        assert_eq!(NodeKind::parse("md:x"), None);
        for k in [
            NodeKind::Link,
            NodeKind::Wikilink,
            NodeKind::Task,
            NodeKind::Anchor,
            NodeKind::InlineField,
            NodeKind::View,
            NodeKind::Section,
        ] {
            assert_eq!(NodeKind::parse(k.as_str()), Some(k));
        }
    }

    #[test]
    fn a_view_is_declared_by_the_exact_info_string() {
        let n = nodes_of(
            "# T\n\n```oqx view #leads\ndocs {\n  // contacts\n  where type == \"contact\"\n}\n```\n",
        );
        assert_eq!(
            view(&n),
            vec![(
                NodeKind::View,
                "b_1",
                Some("leads"),
                Some("docs {\n  // contacts\n  where type == \"contact\"\n}"),
                Some((0, 71))
            )]
        );
        // a hyphenated and an underscore-led name are declared
        let n = nodes_of(
            "```oqx view #open-leads\ndocs count\n```\n\n~~~oqx view #_x9\ndocs count\n~~~\n",
        );
        assert_eq!(
            n.iter().map(|n| n.name.as_deref()).collect::<Vec<_>>(),
            [Some("open-leads"), Some("_x9")]
        );
        // everything else is inert
        for info in [
            "oqx",
            "oqx #leads",
            "oqx view leads",
            "oqx view #1x",
            "oqx view #a b",
            "oqx view  #c",
            "sql view #e",
            "omg view #f",
            "oqx View #g",
            "oqx view #",
        ] {
            let n = nodes_of(&format!("```{info}\ndocs count\n```\n"));
            assert!(n.is_empty(), "{info} should declare nothing");
        }
    }

    #[test]
    fn a_fence_body_drops_the_fence_lines_and_the_quote_markers() {
        assert_eq!(
            fence_body("```oqx view #x\ndocs count\n```", 0),
            "docs count"
        );
        assert_eq!(fence_body("```oqx view #x\ndocs count", 0), "docs count");
        assert_eq!(fence_body("```oqx view #x\n```", 0), "");
        assert_eq!(
            fence_body("```oqx view #x\r\ndocs\r\n  count\r\n```", 0),
            "docs\n  count"
        );
        assert_eq!(
            fence_body("```oqx view #q\n> docs {\n>   where a == 1\n> }\n> ```", 1),
            "docs {\n  where a == 1\n}"
        );
        // in a blockquote the view is the fence's, with the markers gone
        let n = nodes_of("> ```oqx view #q\n> docs count\n> ```\n");
        assert_eq!(n.len(), 1);
        assert_eq!(n[0].value.as_deref(), Some("docs count"));
    }
}
