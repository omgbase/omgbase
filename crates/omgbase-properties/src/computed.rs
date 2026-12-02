//! Computed intrinsics (§3.3) and their flattening (§2.4).

use std::sync::LazyLock;

use omgbase_format::text::is_js_whitespace;
use omgbase_format::{AttrValue, BlockKind};
use regex::Regex;

use crate::DocBlock;
use crate::row::{Card, FlatRow};
use crate::typed::typed_value;
use crate::value::{Mapping, Value};

/// `(?:^|\s)#([a-zA-Z][\w/-]*)` with JavaScript's `\s` (the `String.prototype.trim`
/// set: Unicode `White_Space` minus U+0085, plus U+FEFF) and ASCII `\w`.
static TAG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?:^|[\t\n\x0B\x0C\r \x{00A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}])#([A-Za-z][A-Za-z0-9_/-]*)",
    )
    .expect("valid")
});

fn find_h1<'a>(blocks: &[DocBlock<'a>]) -> Option<&'a str> {
    for b in blocks {
        if b.kind == BlockKind::Heading && b.attrs.get("level") == Some(&AttrValue::Int(1)) {
            let t = b.text.trim_matches(is_js_whitespace);
            if !t.is_empty() {
                return Some(t);
            }
        }
        if let Some(t) = find_h1(&b.children) {
            return Some(t);
        }
    }
    None
}

/// The block kinds the `_tags` scan never reads, wherever they sit (§3.3).
const fn tagless(kind: BlockKind) -> bool {
    matches!(kind, BlockKind::Heading | BlockKind::CodeFence)
}

/// Blank, in `bytes` (the raw of the block whose span starts at `base`), the
/// span of every tagless descendant of `block`: each byte a space except
/// `\n`. A block inside a tagless one goes with it. A span outside the raw,
/// reversed or off a character boundary is impossible for a parsed tree
/// (`spec/format` §1 inv. 3) and is skipped.
fn blank_tagless(block: &DocBlock<'_>, raw: &str, base: usize, bytes: &mut [u8]) {
    for child in &block.children {
        if !tagless(child.kind) {
            blank_tagless(child, raw, base, bytes);
            continue;
        }
        let (Some(start), Some(end)) = (
            child.span.0.checked_sub(base),
            child.span.1.checked_sub(base),
        ) else {
            continue;
        };
        if start > end
            || end > raw.len()
            || !raw.is_char_boundary(start)
            || !raw.is_char_boundary(end)
        {
            continue;
        }
        for b in &mut bytes[start..end] {
            if *b != b'\n' {
                *b = b' ';
            }
        }
    }
}

/// §3.3 (2.2): what the `_tags` scan sees of a block — its `raw` with the
/// span of every `heading` and `code_fence` block nested inside it, at any
/// depth, replaced by spaces (line endings kept), so a fence in a list item
/// or a blockquote is skipped as a top-level one is: info string and
/// contents. Byte-length preserving; nothing stored changes.
#[must_use]
pub fn tag_text<'a>(block: &DocBlock<'a>) -> std::borrow::Cow<'a, str> {
    if block.children.is_empty() {
        return std::borrow::Cow::Borrowed(block.raw);
    }
    let mut bytes = block.raw.as_bytes().to_vec();
    blank_tagless(block, block.raw, block.span.0, &mut bytes);
    std::borrow::Cow::Owned(
        String::from_utf8(bytes).expect("blanking whole characters keeps UTF-8"),
    )
}

fn collect_tags(blocks: &[DocBlock<'_>], tags: &mut Vec<String>) {
    for b in blocks {
        if !tagless(b.kind) {
            for m in TAG.captures_iter(&tag_text(b)) {
                let t = &m[1];
                if !tags.iter().any(|seen| seen == t) {
                    tags.push(t.to_owned());
                }
            }
        }
        collect_tags(&b.children, tags);
    }
}

/// §3.3: the Markdown adapter's computed object over the body blocks —
/// `_title` (the first level-1 heading's text in pre-order, when non-empty)
/// and `_tags` (distinct `#tags` over every non-heading, non-code `raw`, in
/// encounter order, when any). Absent keys are simply not present.
#[must_use]
pub fn compute_markdown(blocks: &[DocBlock<'_>]) -> Mapping {
    let mut out = Mapping::new();
    if let Some(title) = find_h1(blocks) {
        out.insert("_title".to_owned(), Value::String(title.to_owned()));
    }
    let mut tags = Vec::new();
    collect_tags(blocks, &mut tags);
    if !tags.is_empty() {
        out.insert(
            "_tags".to_owned(),
            Value::Array(tags.into_iter().map(Value::String).collect()),
        );
    }
    out
}

/// The `_tags` of one raw text (the §3.3 scan on its own; the JavaScript
/// whitespace set gates a tag, so a tag after `(` or `,` does not count).
#[must_use]
pub fn tags_in(raw: &str) -> Vec<String> {
    let mut tags = Vec::new();
    for m in TAG.captures_iter(raw) {
        let t = &m[1];
        if !tags.iter().any(|seen| seen == t) {
            tags.push(t.to_owned());
        }
    }
    tags
}

/// §2.4: an array value emits `card = list` rows per element; anything else
/// one `card = scalar` row. Keys are stored as given, `$` included.
#[must_use]
pub fn flatten_computed(computed: &Mapping) -> Vec<FlatRow> {
    let mut out = Vec::new();
    for (key, value) in computed.iter() {
        match value {
            Value::Array(items) => {
                for (ord, item) in items.iter().enumerate() {
                    out.push(FlatRow {
                        key: key.to_owned(),
                        card: Card::List,
                        ord: u32::try_from(ord).expect("a tag list fits in u32"),
                        typed: typed_value(item),
                    });
                }
            }
            other => out.push(FlatRow {
                key: key.to_owned(),
                card: Card::Scalar,
                ord: 0,
                typed: typed_value(other),
            }),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use omgbase_format::parse_markdown;

    fn computed(source: &str) -> Mapping {
        let tree = parse_markdown(source);
        let ids: Vec<String> = (0..DocBlock::count(&tree.children))
            .map(|i| format!("b_{i}"))
            .collect();
        let blocks = DocBlock::from_blocks(&tree.children, &ids);
        compute_markdown(&blocks)
    }

    fn strs(v: Option<&Value>) -> Vec<String> {
        match v {
            Some(Value::Array(items)) => items
                .iter()
                .map(|i| match i {
                    Value::String(s) => s.clone(),
                    other => panic!("{other:?}"),
                })
                .collect(),
            None => Vec::new(),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn nested_fences_and_headings_are_not_scanned_for_tags() {
        // A named fence in a list item: neither `#packages` nor `#incode`.
        assert_eq!(
            strs(
                computed(
                    "- item #before\n\n  ```liquid template #packages\n  {{ x }} #incode\n  ```\n\n  after #after\n"
                )
                .get("_tags")
            ),
            ["before", "after"]
        );
        // In a blockquote, and at depth through a nested list.
        assert_eq!(
            strs(
                computed("> q #q1\n>\n> ```yaml data #rec\n> a: 1 #c\n> ```\n>\n> tail #q2\n")
                    .get("_tags")
            ),
            ["q1", "q2"]
        );
        assert_eq!(
            strs(
                computed("- a #top\n  - b #deep\n\n    ```js #snippet\n    // #todo\n    ```\n")
                    .get("_tags")
            ),
            ["top", "deep"]
        );
        // A nested heading is skipped as a top-level one is.
        assert_eq!(
            strs(computed("> ## Sub #h\n>\n> body #b\n").get("_tags")),
            ["b"]
        );
        // Inline code is not a block: it still counts after whitespace.
        assert_eq!(
            strs(computed("- see `x #inl` here\n").get("_tags")),
            ["inl"]
        );
    }

    #[test]
    fn tag_text_keeps_length_and_lines() {
        let source = "- é #a\n\n  ```x #n\n  #c\n  ```\n";
        let tree = parse_markdown(source);
        let ids: Vec<String> = (0..DocBlock::count(&tree.children))
            .map(|i| format!("b_{i}"))
            .collect();
        let blocks = DocBlock::from_blocks(&tree.children, &ids);
        let seen = tag_text(&blocks[0]);
        assert_eq!(seen.len(), blocks[0].raw.len());
        assert_eq!(
            seen.matches('\n').count(),
            blocks[0].raw.matches('\n').count()
        );
        assert!(seen.starts_with("- é #a\n\n"));
        assert!(!seen.contains("#n") && !seen.contains("#c"));
    }

    #[test]
    fn title_is_the_first_nonempty_h1_in_preorder() {
        assert_eq!(
            computed("# Title\n\n# Second\n").get("_title"),
            Some(&Value::String("Title".into()))
        );
        assert_eq!(computed("## Not h1\n\ntext\n").get("_title"), None);
        assert_eq!(
            computed("#\n\n# Real\n").get("_title"),
            Some(&Value::String("Real".into()))
        );
        assert_eq!(
            computed("> # Quoted\n").get("_title"),
            Some(&Value::String("Quoted".into()))
        );
        assert_eq!(
            computed("- item\n\n  # Nested\n").get("_title"),
            Some(&Value::String("Nested".into()))
        );
        assert_eq!(
            computed("Setext\n======\n").get("_title"),
            Some(&Value::String("Setext".into()))
        );
        assert_eq!(computed("text\n").get("_title"), None);
        assert!(computed("text\n").is_empty());
    }

    #[test]
    fn tags_scan_raw_skip_headings_and_fences() {
        assert_eq!(
            strs(computed("#start and #two_2 and #a/b-c\n").get("_tags")),
            ["start", "two_2", "a/b-c"]
        );
        assert_eq!(
            strs(computed("# #heading\n\nbody #tag\n").get("_tags")),
            ["tag"]
        );
        assert_eq!(
            strs(computed("```\n#code\n```\n").get("_tags")),
            Vec::<String>::new()
        );
        assert_eq!(
            strs(computed("see `#not`\n").get("_tags")),
            Vec::<String>::new(),
            "a backtick is not whitespace"
        );
        assert_eq!(
            strs(computed("see `x #inl`\n").get("_tags")),
            ["inl"],
            "inline code counts (raw, not masked)"
        );
        assert_eq!(
            strs(computed("<div>\n#html\n</div>\n").get("_tags")),
            ["html"]
        );
        assert_eq!(
            strs(computed("(#paren) x,#comma #ok\n").get("_tags")),
            ["ok"]
        );
        assert_eq!(
            strs(computed("#dup #dup #Dup\n").get("_tags")),
            ["dup", "Dup"]
        );
        assert_eq!(
            strs(computed("#1st #_x\n").get("_tags")),
            Vec::<String>::new()
        );
        assert_eq!(strs(computed("#a#b\n").get("_tags")), ["a"]);
        assert_eq!(
            strs(computed("- #in_list\n- #second\n").get("_tags")),
            ["in_list", "second"]
        );
        assert_eq!(
            strs(computed("x\u{00A0}#nbsp\u{2003}#em\n").get("_tags")),
            ["nbsp", "em"]
        );
        assert_eq!(
            strs(computed("x\u{0085}#nel\n").get("_tags")),
            Vec::<String>::new(),
            "NEL is not JS whitespace"
        );
        assert_eq!(tags_in("#a\n#b"), ["a", "b"]);
    }

    #[test]
    fn flattening() {
        let mut m = Mapping::new();
        m.insert("_title".into(), Value::String("T".into()));
        m.insert(
            "_tags".into(),
            Value::Array(vec![Value::String("a".into()), Value::String("b".into())]),
        );
        let rows = flatten_computed(&m);
        let view: Vec<(&str, Card, u32, Option<&str>)> = rows
            .iter()
            .map(|r| (r.key.as_str(), r.card, r.ord, r.typed.val_text.as_deref()))
            .collect();
        assert_eq!(
            view,
            vec![
                ("_title", Card::Scalar, 0, Some("T")),
                ("_tags", Card::List, 0, Some("a")),
                ("_tags", Card::List, 1, Some("b"))
            ]
        );
    }
}
