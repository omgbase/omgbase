//! Rendering (`spec/mutate/README.md` §3): the document by splice — leading
//! trivia, the frontmatter, then every top-level block and its trivia — where
//! a block with no dirty descendant emits its raw verbatim and a container
//! with one is rebuilt from its children by type.

use std::sync::LazyLock;

use regex::Regex;
use serde_json::{Value, json};

use crate::nested::reprefix;
use crate::tree::{MutBlock, MutDoc};

/// §3 `render(doc)`.
#[must_use]
pub fn render(doc: &MutDoc) -> String {
    let mut out = String::new();
    out.push_str(&doc.leading_trivia);
    if let Some(fm) = &doc.frontmatter_raw {
        out.push_str(fm);
    }
    out.push_str(&render_blocks(doc));
    out
}

/// The top-level blocks and their trivia as [`render`] emits them — the
/// document without its leading trivia and frontmatter.
#[must_use]
pub fn render_blocks(doc: &MutDoc) -> String {
    let mut out = String::new();
    let eol = eol_of(doc);
    let mut before = format!(
        "{}{}",
        doc.leading_trivia,
        doc.frontmatter_raw.as_deref().unwrap_or("")
    );
    for b in &doc.children {
        // §3: a top-level block rebuilt by rule gets its own indentation back
        // on every line after the first — the format leaves it in the trivia
        // before the block, so only the first line has it from there.
        let rebuilt = !b.children.is_empty() && b.has_dirty_descendant();
        let text = render_block_eol(b, 0, eol);
        if rebuilt {
            out.push_str(&reprefix(&text, indentation_after(&before)));
        } else {
            out.push_str(&text);
        }
        out.push_str(&b.trivia);
        before.clone_from(&b.trivia);
    }
    out
}

/// The spaces that end `before` after its last line ending — a top-level
/// block's indentation, which the format leaves in the trivia before it;
/// `""` when anything else stands there.
#[must_use]
pub fn indentation_after(before: &str) -> &str {
    let tail = before.rfind('\n').map_or(before, |i| &before[i + 1..]);
    if !tail.is_empty() && tail.bytes().all(|c| c == b' ') {
        tail
    } else {
        ""
    }
}

/// The line ending of a run of pieces: `\r\n` when the first line ending
/// in them is one, else `\n`.
fn eol_of_pieces<'a>(pieces: impl IntoIterator<Item = &'a str>) -> &'static str {
    let mut prev_cr = false;
    for s in pieces {
        if let Some(at) = s.find('\n') {
            let cr = if at > 0 {
                s.as_bytes()[at - 1] == b'\r'
            } else {
                prev_cr
            };
            return if cr { "\r\n" } else { "\n" };
        }
        if !s.is_empty() {
            prev_cr = s.ends_with('\r');
        }
    }
    "\n"
}

/// The document's line ending (§3): `\r\n` when the first line ending of
/// its bytes — leading trivia, frontmatter, then each top-level block's raw
/// and trivia — is one, else `\n`. What every rule that has to write a line
/// ending writes.
#[must_use]
pub fn eol_of(doc: &MutDoc) -> &'static str {
    let head = [
        doc.leading_trivia.as_str(),
        doc.frontmatter_raw.as_deref().unwrap_or(""),
    ];
    eol_of_pieces(
        head.into_iter().chain(
            doc.children
                .iter()
                .flat_map(|b| [b.raw.as_str(), b.trivia.as_str()]),
        ),
    )
}

/// A line with nothing on it but, perhaps, its `\r`.
fn is_empty_line(ln: &str) -> bool {
    ln.is_empty() || ln == "\r"
}

/// §3 `render_block(b, depth)` for a block on its own: the line ending the
/// rules write is the block's (its raw's and trivia's first), `\n` when it
/// has none. [`render_blocks`] renders a document's blocks under the
/// document's.
#[must_use]
pub fn render_block(b: &MutBlock, depth: usize) -> String {
    render_block_eol(b, depth, eol_of_pieces([b.raw.as_str(), b.trivia.as_str()]))
}

/// §3 `render_block(b, depth)`: a leaf or a clean subtree emits its raw;
/// otherwise the container is rebuilt by type, joined with `eol`.
fn render_block_eol(b: &MutBlock, depth: usize, eol: &str) -> String {
    // What a container prefixes by its own rule is container-free: a raw cut
    // from inside a container carries that container's prefixes on its
    // continuation lines (§3.1), and prefixing those again would double them.
    if b.children.is_empty() || !b.has_dirty_descendant() {
        return b.free();
    }
    match b.kind.as_str() {
        "list" => render_list(b, eol),
        "blockquote" => render_blockquote(b, depth, eol),
        "table" => render_table(b, depth, eol),
        _ => {
            let indent = "  ".repeat(depth);
            b.children
                .iter()
                .map(|c| {
                    let inner =
                        render_block_eol(c, depth + 1, eol).replace('\n', &format!("\n{indent}"));
                    format!("{indent}{inner}")
                })
                .collect::<Vec<_>>()
                .join(eol)
        }
    }
}

fn render_blockquote(bq: &MutBlock, depth: usize, eol: &str) -> String {
    let body = bq
        .children
        .iter()
        .map(|c| render_block_eol(c, depth + 1, eol))
        .collect::<Vec<_>>()
        .join(&format!("{eol}{eol}"));
    body.split('\n')
        .map(|ln| {
            if is_empty_line(ln) {
                format!(">{ln}")
            } else {
                format!("> {ln}")
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

static DELIMITER_ROW: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$").expect("valid regex")
});

/// §3: the raw's second line when it is a table delimiter row.
fn table_delimiter(raw: &str) -> Option<&str> {
    let mut lines = raw.split('\n');
    lines.next()?;
    let second = lines.next()?;
    DELIMITER_ROW.is_match(second).then_some(second)
}

fn render_table(t: &MutBlock, depth: usize, eol: &str) -> String {
    let mut rows: Vec<String> = t
        .children
        .iter()
        .map(|c| render_block_eol(c, depth + 1, eol))
        .collect();
    let free = t.free();
    if let Some(delim) = table_delimiter(&free)
        && !rows.is_empty()
    {
        rows.insert(1, delim.strip_suffix('\r').unwrap_or(delim).to_owned());
    }
    rows.join(eol)
}

/// §3 list rule: items re-marked and joined by the list's own separator.
/// The marker is the list's OWN — the bullet or ordered delimiter its raw is
/// written with (4.8; `-` / `.` when the raw has none) — unless
/// `attrs.bullet` / `attrs.delim` pick another: see
/// `disambiguate_list_marker` below.
fn render_list(list: &MutBlock, eol: &str) -> String {
    let ordered = list.attrs.get("ordered").is_some_and(truthy);
    let start = list.attrs.get("start").and_then(Value::as_i64).unwrap_or(1);
    let own = MARKER_RE
        .captures(&list.raw)
        .and_then(|c| c.get(2))
        .map_or("", |m| m.as_str());
    let own_bullet = if matches!(own, "-" | "*" | "+") {
        own
    } else {
        "-"
    };
    let own_delim = if own.starts_with(|c: char| c.is_ascii_digit()) {
        &own[own.len() - 1..]
    } else {
        "."
    };
    let bullet = list
        .attrs
        .get("bullet")
        .and_then(Value::as_str)
        .unwrap_or(own_bullet);
    let delim = list
        .attrs
        .get("delim")
        .and_then(Value::as_str)
        .unwrap_or(own_delim);
    let loose = BLANK_LINE_RE.is_match(&list.free());
    let sep = if loose {
        format!("{eol}{eol}")
    } else {
        eol.to_owned()
    };
    list.children
        .iter()
        .enumerate()
        .map(|(i, item)| {
            let marker = if ordered {
                format!("{}{delim} ", start + i as i64)
            } else {
                format!("{bullet} ")
            };
            render_item(item, &marker, eol)
        })
        .collect::<Vec<_>>()
        .join(&sep)
}

/// A blank line: two line endings with nothing between them.
static BLANK_LINE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\n\r?\n").expect("valid regex"));

const UNORDERED_BULLETS: [&str; 3] = ["-", "*", "+"];
const ORDERED_DELIMS: [&str; 2] = [".", ")"];

/// The marker a list currently renders with: `attrs.bullet`/`attrs.delim`
/// when already chosen (a list `disambiguate_list_marker` already touched),
/// else read off its first item's own raw bytes (an untouched, parsed list).
fn list_marker_char(list: &MutBlock) -> String {
    let ordered = list.attrs.get("ordered").is_some_and(truthy);
    if ordered && let Some(d) = list.attrs.get("delim").and_then(Value::as_str) {
        return d.to_owned();
    }
    if !ordered && let Some(b) = list.attrs.get("bullet").and_then(Value::as_str) {
        return b.to_owned();
    }
    if let Some(first) = list.children.first() {
        let line = first.raw.split('\n').next().unwrap_or("");
        if let Some(caps) = MARKER_RE.captures(line)
            && let Some(c) = caps.get(2).and_then(|g| g.as_str().chars().last())
        {
            return c.to_string();
        }
    }
    if ordered {
        ".".to_owned()
    } else {
        "-".to_owned()
    }
}

/// Would `a` and `b`, rendered adjacent at the top level with only a blank
/// line between them (no other block), be re-parsed by CommonMark as ONE
/// list? True exactly when both are lists, both ordered or both unordered,
/// and they share a marker character — CommonMark starts a new list on any
/// marker change (a different bullet, or a different ordered delimiter), but
/// a blank line ALONE does not split two same-marker lists (they merge into
/// one loose list). This is the hazard the round-trip law (`spec/format`
/// README, `spec/mutate` §2.2) needs callers to avoid: `parse(render(tree))`
/// must stay structurally identical to the op tree, or the next commit's
/// known-id resolver (positional) misassigns every block from that point on.
#[must_use]
pub fn lists_would_merge(a: &MutBlock, b: &MutBlock) -> bool {
    if a.kind != "list" || b.kind != "list" {
        return false;
    }
    let a_ordered = a.attrs.get("ordered").is_some_and(truthy);
    let b_ordered = b.attrs.get("ordered").is_some_and(truthy);
    a_ordered == b_ordered && list_marker_char(a) == list_marker_char(b)
}

/// Force `list` to render with a marker that differs from every list in
/// `neighbors` (its new top-level neighbor(s) post-splice) so it can never
/// re-merge with one of them on reparse. Mutates only `list` (never a
/// neighbor) — the caller picks the NEWLY PLACED list, so an untouched
/// sibling's bytes/id are never disturbed. Marks it dirty: `render_block`
/// then rebuilds it (and only it) via `render_list` with the chosen marker.
pub fn disambiguate_list_marker(list: &mut MutBlock, neighbors: &[&MutBlock]) {
    let ordered = list.attrs.get("ordered").is_some_and(truthy);
    let avoid: std::collections::HashSet<String> = neighbors
        .iter()
        .filter(|n| n.kind == "list" && n.attrs.get("ordered").is_some_and(truthy) == ordered)
        .map(|n| list_marker_char(n))
        .collect();
    let options: &[&str] = if ordered {
        &ORDERED_DELIMS
    } else {
        &UNORDERED_BULLETS
    };
    let choice: &str = options
        .iter()
        .copied()
        .find(|c| !avoid.contains(*c))
        .unwrap_or(options[0]);
    if ordered {
        list.attrs.insert("delim".into(), json!(choice));
    } else {
        list.attrs.insert("bullet".into(), json!(choice));
    }
    list.dirty = true;
}

/// JavaScript `Boolean(v)` for a JSON value.
fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// §3 `render_item`: a rebuilt body when a child changed, else the raw with
/// its marker stripped; then the marker applied.
fn render_item(item: &MutBlock, marker: &str, eol: &str) -> String {
    // (4.9) The blanks after the marker are the item's own: an item that is
    // only renumbered or re-bulleted keeps them. `marker` arrives as the
    // marker text and one space; an item without a marker of its own takes
    // that.
    // (4.10) An item whose first line is its marker alone — an empty item,
    // or one whose content starts on the next line — has a marker too, with
    // no blanks after it.
    let own = item.free();
    let own_marker: Option<String> = ITEM_LINE_RE
        .captures(first_line(&own))
        .filter(|c| c[1].is_empty())
        .map(|c| c[0].to_owned());
    let own_blanks: Option<String> = ITEM_LINE_RE
        .captures(first_line(&own))
        .filter(|c| c[1].is_empty())
        .map(|c| c[3].to_owned());
    let mut spaced;
    let mut marker = match &own_blanks {
        Some(blanks) => {
            spaced = format!("{}{blanks}", marker.trim_end());
            spaced.as_str()
        }
        None => marker,
    };
    if (item.rebuild && !item.children.is_empty())
        || item.children.iter().any(MutBlock::has_dirty_descendant)
    {
        // A body needs a blank between the marker and itself.
        if own_blanks.as_deref() == Some("") {
            spaced = format!("{marker} ");
            marker = spaced.as_str();
        }
        // Tight where the item is tight and the child is a kind that may
        // follow a line directly; a blank line otherwise — before a paragraph
        // always (one line ending would fold it into the block before it),
        // and throughout a loose item.
        let loose = LOOSE_RE.is_match(&item.free());
        let mut body = String::new();
        for (i, c) in item.children.iter().enumerate() {
            if i > 0 {
                let tight = !loose
                    && TIGHT_AFTER.contains(&c.kind.as_str())
                    && item.children[i - 1].kind != "html_block";
                body.push_str(eol);
                if !tight {
                    body.push_str(eol);
                }
            }
            if c.kind == "list" {
                body.push_str(&render_list(c, eol));
            } else {
                body.push_str(&render_block_eol(c, 0, eol));
            }
        }
        // (4.5) A task's checkbox is the ITEM's, not its first child's: the
        // child paragraph's raw is the text after it, so a rebuild from the
        // children puts it back, verbatim from the item's own first line.
        return apply_marker(&format!("{}{body}", checkbox_of(item)), marker);
    }
    // (4.8) An item already written with the marker the rule gives it keeps
    // its bytes — the blanks after its marker, its continuation lines'
    // indentation.
    if own_marker.as_deref() == Some(marker) {
        return own;
    }
    apply_marker(&strip_marker(&own), marker)
}

/// A blank line inside an item's container-free raw: the item is loose.
static LOOSE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\n[ \t]*\r?\n").expect("valid regex"));

/// The kinds an item's rebuild may put on the line right after the block
/// before them (they start a block where a paragraph line would continue
/// one).
const TIGHT_AFTER: [&str; 5] = [
    "list",
    "code_fence",
    "blockquote",
    "heading",
    "thematic_break",
];

/// Where a list item's own content starts in its raw (a byte offset): after
/// the marker and, when it has one, the checkbox.
#[must_use]
pub fn item_body_offset(raw: &str) -> usize {
    let at = MARKER_RE.find(raw).map_or(0, |m| m.end());
    at + CHECKBOX_RE.find(&raw[at..]).map_or(0, |m| m.end())
}

static CHECKBOX_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\[[ xX]\][ \t]").expect("valid regex"));

/// The checkbox a list item's first line carries after its marker — `[ ] `,
/// `[x] ` — verbatim with its spacing; empty when it has none.
fn checkbox_of(item: &MutBlock) -> String {
    let first = item.raw.split('\n').next().unwrap_or("");
    let rest = match MARKER_RE.find(first) {
        Some(m) => slice_from(first, m.end()),
        None => first.to_owned(),
    };
    CHECKBOX_RE
        .find(&rest)
        .map(|m| m.as_str().to_owned())
        .unwrap_or_default()
}

pub(crate) static MARKER_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(\s*)([-*+]|[0-9]+[.)])(\s+)").expect("valid regex"));

/// A list item's marker on its first line (its `\r` set aside): the marker
/// and the blanks after it, or the marker alone at the end of the line.
static ITEM_LINE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(\s*)([-*+]|[0-9]+[.)])(\s+|$)").expect("valid regex"));

fn first_line(raw: &str) -> &str {
    let line = raw.split('\n').next().unwrap_or("");
    line.strip_suffix('\r').unwrap_or(line)
}

/// Remove the leading marker (and its indentation) from the first line, and
/// the same width from continuation lines whose prefix of that width is blank.
#[must_use]
pub fn strip_marker(raw: &str) -> String {
    let lines: Vec<&str> = raw.split('\n').collect();
    let Some(m) = ITEM_LINE_RE.find(first_line(raw)) else {
        return raw.to_owned();
    };
    let width = m.end();
    lines
        .iter()
        .enumerate()
        .map(|(i, ln)| {
            if i == 0 || slice_to(ln, width).trim().is_empty() {
                slice_from(ln, width)
            } else {
                (*ln).to_owned()
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// `s[width..]` in characters, clamped (JavaScript `slice(width)` on a
/// string whose marker match is ASCII, so bytes and chars agree there).
pub(crate) fn slice_from(s: &str, width: usize) -> String {
    s.chars().skip(width).collect()
}

pub(crate) fn slice_to(s: &str, width: usize) -> String {
    s.chars().take(width).collect()
}

/// Prefix the first line with `marker`; indent every non-empty later line by
/// the marker's width.
#[must_use]
pub fn apply_marker(body: &str, marker: &str) -> String {
    let pad = " ".repeat(marker.chars().count());
    body.split('\n')
        .enumerate()
        .map(|(i, ln)| {
            if i == 0 {
                format!("{marker}{ln}")
            } else if is_empty_line(ln) {
                (*ln).to_owned()
            } else {
                format!("{pad}{ln}")
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn item(id: &str, raw: &str) -> MutBlock {
        MutBlock::new(id, "list_item", raw, "")
    }

    fn list(raw: &str, items: Vec<MutBlock>, ordered: bool, start: Option<i64>) -> MutBlock {
        let mut l = MutBlock::new("l", "list", raw, "\n");
        if ordered {
            l.attrs.insert("ordered".into(), json!(true));
        }
        if let Some(s) = start {
            l.attrs.insert("start".into(), json!(s));
        }
        l.children = items;
        l
    }

    #[test]
    fn clean_blocks_render_their_raw_verbatim() {
        let l = list(
            "- a\n- b",
            vec![item("a", "- a"), item("b", "- b")],
            false,
            None,
        );
        let doc = MutDoc::new("d", "a.md", vec![l]);
        assert_eq!(render(&doc), "- a\n- b\n");
    }

    #[test]
    fn dirty_list_renumbers_with_tight_or_loose_separator() {
        let mut l = list(
            "1. a\n2. b",
            vec![item("b", "2. b"), item("a", "1. a")],
            true,
            None,
        );
        l.dirty = true;
        assert_eq!(render_block(&l, 0), "1. b\n2. a");
        let mut loose = list(
            "3) a\n\n4) b",
            vec![item("a", "3) a"), item("b", "4) b"), item("c", "c")],
            true,
            Some(3),
        );
        loose.dirty = true;
        assert_eq!(render_block(&loose, 0), "3) a\n\n4) b\n\n5) c");
        let mut bullets = list("* a", vec![item("a", "* a\n  cont")], false, None);
        bullets.dirty = true;
        // (4.8) The list's own marker, and an item that already has it keeps
        // its bytes.
        assert_eq!(render_block(&bullets, 0), "* a\n  cont");
    }

    #[test]
    fn item_with_dirty_child_is_rebuilt_from_children() {
        let mut inner = MutBlock::new("p", "paragraph", "edited", "");
        inner.dirty = true;
        let mut sub = list("- x", vec![item("x", "- x")], false, None);
        sub.dirty = false;
        let mut it = item("a", "- old\n  - x");
        it.children = vec![inner, sub];
        let mut l = list("- old\n  - x", vec![it], false, None);
        l.dirty = false;
        assert_eq!(render_block(&l, 0), "- edited\n  - x");
    }

    #[test]
    fn blockquote_rebuild_prefixes_every_line() {
        let mut bq = MutBlock::new("q", "blockquote", "> a\n>\n> b", "\n");
        let mut b = MutBlock::new("b", "paragraph", "b edited\nmore", "");
        b.dirty = true;
        bq.children = vec![MutBlock::new("a", "paragraph", "a", ""), b];
        assert_eq!(render_block(&bq, 0), "> a\n>\n> b edited\n> more");
    }

    #[test]
    fn table_rebuild_reinserts_the_delimiter_row() {
        let mut t = MutBlock::new("t", "table", "| a | b |\n|:--|--:|\n| 1 | 2 |", "\n");
        let mut row = MutBlock::new("r2", "table_row", "| 1 | 20 |", "");
        row.dirty = true;
        t.children = vec![MutBlock::new("r1", "table_row", "| a | b |", ""), row];
        assert_eq!(render_block(&t, 0), "| a | b |\n|:--|--:|\n| 1 | 20 |");
        assert!(table_delimiter("| a |\n| b |").is_none());
        assert!(table_delimiter("| a |\n| --- | :---: |").is_some());
        assert!(table_delimiter("| a |\n---").is_some());
    }

    #[test]
    fn other_containers_indent_children() {
        let mut it = item("a", "- a");
        let mut p = MutBlock::new("p", "paragraph", "x\ny", "");
        p.dirty = true;
        it.children = vec![p];
        assert_eq!(render_block(&it, 1), "  x\n  y");
    }

    #[test]
    fn marker_helpers() {
        assert_eq!(strip_marker("- a\n  b\n c"), "a\nb\n c");
        assert_eq!(strip_marker("12. a\n    b"), "a\nb");
        assert_eq!(strip_marker("plain"), "plain");
        assert_eq!(apply_marker("a\n\nb", "10. "), "10. a\n\n    b");
    }

    #[test]
    fn frontmatter_and_leading_trivia_are_emitted_first() {
        let mut doc = MutDoc::new(
            "d",
            "a.md",
            vec![MutBlock::new("h", "heading", "# H", "\n")],
        );
        doc.leading_trivia = "\n".into();
        doc.frontmatter_raw = Some("---\na: 1\n---\n\n".into());
        assert_eq!(render(&doc), "\n---\na: 1\n---\n\n# H\n");
    }
}
