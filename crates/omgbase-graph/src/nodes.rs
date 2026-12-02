//! Node projection (§2): the Markdown adapter's nodes over each block's
//! own, masked text, the `md:section` shape the store appends, ordinals and
//! `node_id`.

use std::collections::HashMap;
use std::fmt;
use std::sync::LazyLock;

use omgbase_format::hash::{hex, sha256};
use omgbase_format::text::{strip_kind_syntax, strip_quote_markers};
use omgbase_format::{AttrValue, Attrs, BlockKind};
use omgbase_properties::{
    DATA_ROLE, DataFence, DataLang, DocBlock, data_fence, data_fence_mapping, fence_source,
    line_field, own_text,
};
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
    NamedFence,
    /// An unnamed data fence (`yaml data`, `json data`; 3.4).
    Data,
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
            NodeKind::NamedFence => "md:named_fence",
            NodeKind::Data => "md:data",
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
            "md:named_fence" => Some(NodeKind::NamedFence),
            "md:data" => Some(NodeKind::Data),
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

/// `[A-Za-z_][A-Za-z0-9_-]*`: the grammar of a fence's name and of its role.
fn is_fence_word(word: &str) -> bool {
    let mut chars = word.chars();
    matches!(chars.next(), Some(first) if first.is_ascii_alphabetic() || first == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// A named fence's declaration (§2.1, since 3.2): its language word, its
/// role when it states one, its name.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NamedFence<'a> {
    pub lang: &'a str,
    pub role: Option<&'a str>,
    pub name: &'a str,
}

/// The named fence a code fence declares, from its attrs (`spec/format`:
/// `lang` is the info string's first word, `info` the rest): `info` must be
/// exactly `#<name>` or `<role> #<name>` — one space, role and name in the
/// grammar `[A-Za-z_][A-Za-z0-9_-]*` — else `None`. A fence with no language
/// word, a plain `oqx` fence and every other info string are unnamed.
#[must_use]
pub fn named_fence(attrs: &Attrs) -> Option<NamedFence<'_>> {
    let Some(AttrValue::Str(lang)) = attrs.get("lang") else {
        return None;
    };
    let Some(AttrValue::Str(info)) = attrs.get("info") else {
        return None;
    };
    named_fence_of(lang, info)
}

/// [`named_fence`] over the two attrs as strings (a stored block's `attrs`
/// JSON hands them over this way).
#[must_use]
pub fn named_fence_of<'a>(lang: &'a str, info: &'a str) -> Option<NamedFence<'a>> {
    if lang.is_empty() {
        return None;
    }
    let (role, name) = match info.strip_prefix('#') {
        Some(name) => (None, name),
        None => {
            let (role, name) = info.split_once(" #")?;
            (Some(role), name)
        }
    };
    (role.is_none_or(is_fence_word) && is_fence_word(name)).then_some(NamedFence {
        lang,
        role,
        name,
    })
}

/// How a fence's member value is produced. A pair with no evaluator is
/// inert: the fence contributes its node.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FenceEvaluator {
    /// The fence's body runs as an OQX query; its result is the value
    /// (`spec/surface` §1.6).
    OqxView,
    /// A data fence (3.4): the contents were parsed into `inline` property
    /// rows at ingest (`spec/properties` §3.5), so the fence contributes
    /// NOTHING when its name is read — the properties carry the value.
    Data,
}

/// THE dispatch: the evaluator of a (language, role) pair, or `None` when the
/// pair is inert. `oqx view` evaluates; `yaml data` and `json data` are data
/// fences. Every decision about what a fence is — which node kind declares
/// it, what it contributes to its document's members, whether its contents
/// are data — goes through here.
#[must_use]
pub fn fence_evaluator(lang: &str, role: Option<&str>) -> Option<FenceEvaluator> {
    match (lang, role) {
        ("oqx", Some("view")) => Some(FenceEvaluator::OqxView),
        (lang, Some(DATA_ROLE)) if DataLang::parse(lang).is_some() => Some(FenceEvaluator::Data),
        _ => None,
    }
}

/// The attrs of a data fence's node: `{ lang, role: "data" }`, plus `error`
/// — the diagnostic — when its contents contribute no properties
/// (`spec/properties` §3.5): they do not parse, or the fence is unnamed and
/// they are not a mapping.
#[must_use]
pub fn data_fence_node_attrs(fence: &DataFence<'_>, source: &str) -> JsonMap<String, Json> {
    let mut attrs = JsonMap::new();
    attrs.insert("lang".to_owned(), Json::from(fence.lang.as_str()));
    attrs.insert("role".to_owned(), Json::from(DATA_ROLE));
    if let Err(error) = data_fence_mapping(fence, source) {
        attrs.insert("error".to_owned(), Json::from(error));
    }
    attrs
}

impl NamedFence<'_> {
    /// The node kind that declares this fence: `md:view` for a pair that
    /// evaluates as a view, else `md:named_fence`.
    #[must_use]
    pub fn node_kind(&self) -> NodeKind {
        match fence_evaluator(self.lang, self.role) {
            Some(FenceEvaluator::OqxView) => NodeKind::View,
            Some(FenceEvaluator::Data) | None => NodeKind::NamedFence,
        }
    }

    /// The attrs of the node that declares this fence, a view included:
    /// `{ lang }`, plus `role` when the info string states one.
    #[must_use]
    pub fn node_attrs(&self) -> serde_json::Map<String, Json> {
        let mut attrs = serde_json::Map::new();
        attrs.insert("lang".to_owned(), Json::from(self.lang.to_owned()));
        if let Some(role) = self.role {
            attrs.insert("role".to_owned(), Json::from(role.to_owned()));
        }
        attrs
    }
}

/// The (language, role) pair a declaring node stands for: an `md:view` node
/// is (`oqx`, `view`) by its kind (so a node written before 3.3, whose
/// `attrs` is `{}`, still evaluates); an `md:named_fence` node carries its
/// pair in `attrs` (`lang`, `role`).
#[must_use]
pub fn fence_pair_of_node<'a>(kind: &str, attrs: &'a Json) -> (&'a str, Option<&'a str>) {
    if kind == NodeKind::View.as_str() {
        return ("oqx", Some("view"));
    }
    (
        attrs.get("lang").and_then(Json::as_str).unwrap_or(""),
        attrs.get("role").and_then(Json::as_str),
    )
}

/// The view a code fence declares (§2.1, since 3.1): its name when the fence
/// is named and its (language, role) pair evaluates as a view — today
/// `oqx view #<name>` alone — else `None`.
#[must_use]
pub fn view_name(attrs: &Attrs) -> Option<&str> {
    named_fence(attrs)
        .filter(|f| f.node_kind() == NodeKind::View)
        .map(|f| f.name)
}

/// A code fence's body with its lines joined by `\n`: its `raw` after
/// `spec/format` §4.1 steps 1–2 — up to `quote_depth` blockquote markers
/// removed from every line after the first, the opening fence line and the
/// matching closing fence line dropped. This was an `md:view` node's `value`
/// before 3.3 (§2.4); a fence node's `value` is [`fence_source`] now.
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
    // §2.1: a fence whose info string is `<language> #<name>` or
    // `<language> <role> #<name>` declares a named fence. A view (the one
    // pair that evaluates) projects `md:view`, every other named fence
    // `md:named_fence`, and both carry the same things: `name`, `attrs` its
    // language and role, `value` the fence's contents — exactly the block's
    // `_source`. The span is the whole block.
    //
    // Data fences (3.4): `yaml data` / `json data`, named or not. A named one
    // is a named fence like any other (`md:named_fence`, `role: "data"`); an
    // unnamed one has no name and projects `md:data`. Either carries
    // `attrs.error` when its contents contribute no properties.
    if b.kind == BlockKind::CodeFence {
        let data = data_fence(b.attrs);
        if let Some(fence) = named_fence(b.attrs) {
            let source = fence_source(b.raw, quote_depth);
            let mut n = ProjectedNode::new(fence.node_kind(), id);
            n.name = Some(fence.name.to_owned());
            n.attrs = match &data {
                Some(d) => data_fence_node_attrs(d, &source),
                None => fence.node_attrs(),
            };
            n.value = Some(source);
            n.span = Some((0, b.raw.len()));
            out.push(n);
        } else if let Some(d) = &data {
            let source = fence_source(b.raw, quote_depth);
            let mut n = ProjectedNode::new(NodeKind::Data, id);
            n.attrs = data_fence_node_attrs(d, &source);
            n.value = Some(source);
            n.span = Some((0, b.raw.len()));
            out.push(n);
        }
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
/// anchors, then the inline fields (bracketed, then line form), then the named
/// fence a code fence declares (3.1 a view, 3.2 any named fence). A container's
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
            NodeKind::NamedFence,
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
                Some("docs {\n  // contacts\n  where type == \"contact\"\n}\n"),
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
        // an info string that names nothing declares nothing
        for info in [
            "oqx",
            "oqx view leads",
            "oqx view #1x",
            "oqx view #a b",
            "oqx view  #c",
            "oqx view #",
            "#alone",
            "liquid 9role #x",
            "liquid a b #x",
        ] {
            let n = nodes_of(&format!("```{info}\ndocs count\n```\n"));
            assert!(n.is_empty(), "{info} should declare nothing");
        }
    }

    #[test]
    fn a_named_fence_that_is_no_view_is_an_inert_named_fence_node() {
        for (info, name, lang, role) in [
            ("oqx #leads", "leads", "oqx", None),
            ("liquid #packages", "packages", "liquid", None),
            (
                "liquid template #open-leads",
                "open-leads",
                "liquid",
                Some("template"),
            ),
            ("sql view #e", "e", "sql", Some("view")),
            ("omg view #f", "f", "omg", Some("view")),
            ("oqx View #g", "g", "oqx", Some("View")),
            ("c++ my-role #_x", "_x", "c++", Some("my-role")),
        ] {
            let n = nodes_of(&format!("```{info}\nbody\n```\n"));
            assert_eq!(n.len(), 1, "{info}");
            assert_eq!(n[0].kind, NodeKind::NamedFence, "{info}");
            assert_eq!(n[0].name.as_deref(), Some(name));
            assert_eq!(n[0].value.as_deref(), Some("body\n"));
            assert_eq!(n[0].attrs.get("lang").and_then(Json::as_str), Some(lang));
            assert_eq!(n[0].attrs.get("role").and_then(Json::as_str), role);
            assert_eq!(fence_evaluator(lang, role), None);
        }
        // the one pair that evaluates
        assert_eq!(
            fence_evaluator("oqx", Some("view")),
            Some(FenceEvaluator::OqxView)
        );
        assert_eq!(fence_evaluator("oqx", None), None);
    }

    #[test]
    fn the_dispatch_has_two_data_entries() {
        assert_eq!(
            fence_evaluator("yaml", Some("data")),
            Some(FenceEvaluator::Data)
        );
        assert_eq!(
            fence_evaluator("json", Some("data")),
            Some(FenceEvaluator::Data)
        );
        for (lang, role) in [
            ("yaml", None),
            ("yml", Some("data")),
            ("YAML", Some("data")),
            ("yaml", Some("Data")),
            ("toml", Some("data")),
            ("yaml", Some("view")),
            ("oqx", Some("data")),
        ] {
            assert_eq!(fence_evaluator(lang, role), None, "{lang} {role:?}");
        }
        // The recognition the properties layer uses agrees with the dispatch.
        assert!(omgbase_properties::data_fence_of("yaml", "data #rec").is_some());
        assert!(omgbase_properties::data_fence_of("toml", "data #rec").is_none());
        // A named data fence is a named fence: `md:named_fence`, never a
        // second kind; an unnamed one is `md:data` with its diagnostic.
        let named = DataFence {
            lang: DataLang::Yaml,
            name: Some("rec"),
        };
        let attrs = data_fence_node_attrs(&named, "a: [1\n");
        assert_eq!(
            attrs.get("error").and_then(Json::as_str),
            Some("does not parse as YAML")
        );
        assert_eq!(attrs.get("role").and_then(Json::as_str), Some("data"));
        let unnamed = DataFence {
            lang: DataLang::Json,
            name: None,
        };
        assert_eq!(
            data_fence_node_attrs(&unnamed, "[1]")
                .get("error")
                .and_then(Json::as_str),
            Some("not a mapping")
        );
        assert!(!data_fence_node_attrs(&unnamed, "{\"a\": 1}").contains_key("error"));
        assert_eq!(NodeKind::parse("md:data"), Some(NodeKind::Data));
    }

    #[test]
    fn a_fence_source_is_the_body_with_its_line_endings() {
        assert_eq!(fence_source("```js\na\n```", 0), "a\n");
        assert_eq!(fence_source("```js\na\n\n  b  \n```", 0), "a\n\n  b  \n");
        assert_eq!(fence_source("```js\r\na\r\nb\r\n```", 0), "a\r\nb\r\n");
        assert_eq!(
            fence_source("~~~~js\na\n```\n~~~\n~~~~~  ", 0),
            "a\n```\n~~~\n"
        );
        assert_eq!(fence_source("```js\n```", 0), "");
        assert_eq!(fence_source("```js", 0), "");
        assert_eq!(fence_source("```js\na\nb", 0), "a\nb");
        assert_eq!(fence_source("```js\n> a\n> ```", 1), "a\n");
        assert_eq!(fence_source("```js\n    a\n    ```", 0), "    a\n");
        // indented code: its raw
        assert_eq!(fence_source("    a\n      b", 0), "    a\n      b");
    }

    #[test]
    fn a_fence_node_carries_its_name_its_pair_and_its_source() {
        let view = named_fence_of("oqx", "view #leads").unwrap();
        assert_eq!(view.node_kind(), NodeKind::View);
        assert_eq!(
            Json::Object(view.node_attrs()),
            serde_json::json!({ "lang": "oqx", "role": "view" })
        );
        let plain = named_fence_of("liquid", "#packages").unwrap();
        assert_eq!(plain.node_kind(), NodeKind::NamedFence);
        assert_eq!(
            Json::Object(plain.node_attrs()),
            serde_json::json!({ "lang": "liquid" })
        );
        // A view node is (`oqx`, `view`) by its kind, whatever its attrs.
        assert_eq!(
            fence_pair_of_node("md:view", &serde_json::json!({})),
            ("oqx", Some("view"))
        );
        assert_eq!(
            fence_pair_of_node(
                "md:view",
                &serde_json::json!({ "lang": "oqx", "role": "view" })
            ),
            ("oqx", Some("view"))
        );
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
        assert_eq!(n[0].value.as_deref(), Some("docs count\n"));
    }
}
