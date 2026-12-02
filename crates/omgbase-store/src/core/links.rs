//! Link-destination rewriting (`spec/mutate/README.md` §5 `links_repair`,
//! §6 `docs_move` retargeting): the scanners the repair macro uses over a
//! block's raw (`graph/link-destinations.ts`), the destination-aware
//! retarget of the inbound links to a moved document
//! (`graph/inbound-links.ts`), and the inbound-link scan over the open edge
//! index. Kept in the store for now — it reads `blocks`/`edges` — though the
//! pure rewriting could move to `omgbase-graph`.

use std::collections::HashSet;
use std::sync::LazyLock;

use omgbase_format::BlockKind;
use omgbase_graph::{
    DstKind, data_fence_relations, extract_block_edges, extract_data_fence_edges, mask_code_bytes,
    resolve_relative,
};
use omgbase_properties::{DataFence, data_fence_of};
use regex::Regex;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value, json};

use crate::error::Result;

// ---- destinations (link-destinations.ts) ----------------------------------------------

/// Split an authored destination into its path and its trailing fragment
/// (`#Heading` / `^ref`, marker included); a `^` wins over a `#` when both
/// appear.
#[must_use]
pub fn split_destination(dest: &str) -> (&str, &str) {
    if let Some(c) = dest.find('^') {
        return (&dest[..c], &dest[c..]);
    }
    if let Some(h) = dest.find('#') {
        return (&dest[..h], &dest[h..]);
    }
    (dest, "")
}

/// The canonical repo-relative path of an authored link path in a document
/// under `doc_dir` (`""` or `"a/b/"`): `./`/`../` resolve against the
/// directory; a leading `/` is dropped.
#[must_use]
pub fn canonical_link_path(path: &str, doc_dir: &str) -> String {
    if path.starts_with("./") || path.starts_with("../") {
        return resolve_relative(path, doc_dir);
    }
    path.strip_prefix('/').unwrap_or(path).to_owned()
}

/// The directory prefix (`""` or `"a/b/"`) of a repo-relative doc path.
#[must_use]
pub fn doc_dir_of(doc_path: &str) -> &str {
    match doc_path.rfind('/') {
        Some(i) => &doc_path[..=i],
        None => "",
    }
}

static MD_LINK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(!?\[[^\]]*\]\()([^)\s]+)((?:\s+"[^"]*")?\))"#).expect("regex"));
static WIKILINK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(!?\[\[)([^\]|]+)((?:\|[^\]]*)?\]\])").expect("regex"));
static INLINE_FIELD_PATH: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)((?:^|\s)[a-z][a-z0-9_]*::[ \t]*)(/[^\s]+)()").expect("regex")
});

/// The CommonMark-ish code spans of the reference's `CODE_SPAN`
/// (`` (`+)[^`][\s\S]*?\1 ``): `(start, end)` byte ranges, non-overlapping,
/// scanned left to right.
fn code_spans(raw: &str) -> Vec<(usize, usize)> {
    let b = raw.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if b[i] != b'`' {
            i += 1;
            continue;
        }
        let mut j = i;
        while j < b.len() && b[j] == b'`' {
            j += 1;
        }
        let n = j - i;
        // `[^`]` needs one non-backtick character after the opener.
        if j >= b.len() {
            break;
        }
        // The lazy body ends at the first run of `n` backticks after it.
        let mut k = j + 1;
        let mut found = None;
        while k + n <= b.len() {
            if b[k..k + n].iter().all(|&c| c == b'`') {
                found = Some(k);
                break;
            }
            k += 1;
        }
        match found {
            Some(k) => {
                out.push((i, k + n));
                i = k + n;
            }
            None => i += 1,
        }
    }
    out
}

/// Rewrite every link destination in `raw` outside inline code: `replace`
/// sees each destination and returns the new text or `None` to leave it.
pub fn rewrite_link_destinations(
    raw: &str,
    mut replace: impl FnMut(&str) -> Option<String>,
) -> String {
    let mut rewrite_segment = |seg: &str| -> String {
        let sub =
            |re: &Regex, s: &str, replace: &mut dyn FnMut(&str) -> Option<String>| -> String {
                re.replace_all(s, |caps: &regex::Captures<'_>| {
                    let pre = &caps[1];
                    let dest = &caps[2];
                    let post = &caps[3];
                    match replace(dest) {
                        Some(next) => format!("{pre}{next}{post}"),
                        None => caps[0].to_owned(),
                    }
                })
                .into_owned()
            };
        let a = sub(&MD_LINK, seg, &mut replace);
        let b = sub(&WIKILINK, &a, &mut replace);
        sub(&INLINE_FIELD_PATH, &b, &mut replace)
    };
    let mut out = String::new();
    let mut last = 0;
    for (start, end) in code_spans(raw) {
        out.push_str(&rewrite_segment(&raw[last..start]));
        out.push_str(&raw[start..end]);
        last = end;
    }
    out.push_str(&rewrite_segment(&raw[last..]));
    out
}

// ---- retargeting (inbound-links.ts) ----------------------------------------------------

/// Every leading `/` stripped.
fn canonical_all(path: &str) -> &str {
    path.trim_start_matches('/')
}

static SCHEME: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^[a-z][a-z0-9+.-]*:").expect("regex"));

/// Whether a destination written in a doc under `src_dir` resolves to `doc_path`.
#[must_use]
pub fn resolves_to(dest: &str, src_dir: &str, doc_path: &str) -> bool {
    if dest.is_empty() || SCHEME.is_match(dest) {
        return false;
    }
    canonical_all(&resolve_relative(dest, src_dir)) == doc_path
}

/// The relative path from directory `from_dir` (`"a/b/"` or `""`) to `to`.
#[must_use]
pub fn relative_path(from_dir: &str, to: &str) -> String {
    let from: Vec<&str> = from_dir.split('/').filter(|s| !s.is_empty()).collect();
    let target: Vec<&str> = to.split('/').filter(|s| !s.is_empty()).collect();
    let mut i = 0;
    while i < from.len() && i < target.len() && from[i] == target[i] {
        i += 1;
    }
    let ups = from.len() - i;
    let rest = target[i..].join("/");
    if ups == 0 {
        format!("./{rest}")
    } else {
        format!("{}{rest}", "../".repeat(ups))
    }
}

fn rewrite_dest(
    dest: &str,
    match_dir: &str,
    write_dir: &str,
    from_path: &str,
    to_path: &str,
) -> Option<String> {
    let hash = dest.find('#');
    let caret = dest.find('^');
    let cut = match (caret, hash) {
        (Some(c), None) => c,
        (Some(c), Some(h)) if c < h => c,
        (_, Some(h)) => h,
        (None, None) => dest.len(),
    };
    let (path_part, fragment) = (&dest[..cut], &dest[cut..]);
    if !resolves_to(path_part, match_dir, from_path) {
        return None;
    }
    let new_path = if path_part.starts_with('/') {
        format!("/{to_path}")
    } else if path_part.starts_with("./") || path_part.starts_with("../") {
        relative_path(write_dir, to_path)
    } else {
        to_path.to_owned()
    };
    Some(format!("{new_path}{fragment}"))
}

static MD_LINK_DEST: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(!?\[[^\]]*\]\()([^)\s]+)((?:\s+"[^"]*")?\))"#).expect("regex"));
static WIKILINK_DEST: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(!?\[\[)([^\]]+)(\]\])").expect("regex"));
static INLINE_FIELD_DEST: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)((?:^|\s)[a-z][a-z0-9_]*::\s*)(/[^\s]+)").expect("regex"));

/// §6: rewrite every destination of `raw` that resolves (against
/// `match_dir`) to `from_path` so it names `to_path`, relative forms written
/// against `write_dir`; code is masked. `None` when nothing changed.
#[must_use]
pub fn retarget_links_in_raw(
    raw: &str,
    match_dir: &str,
    write_dir: &str,
    from_path: &str,
    to_path: &str,
) -> Option<String> {
    let masked = mask_code_bytes(raw);
    let mut edits: Vec<(usize, usize, String)> = Vec::new();
    for re in [&*MD_LINK_DEST, &*WIKILINK_DEST, &*INLINE_FIELD_DEST] {
        for caps in re.captures_iter(&masked) {
            let dest = caps.get(2).expect("group 2");
            let Some(replaced) =
                rewrite_dest(dest.as_str(), match_dir, write_dir, from_path, to_path)
            else {
                continue;
            };
            edits.push((dest.start(), dest.end(), replaced));
        }
    }
    if edits.is_empty() {
        return None;
    }
    edits.sort_by_key(|e| std::cmp::Reverse(e.0));
    let mut out = raw.to_owned();
    for (start, end, text) in edits {
        out.replace_range(start..end, &text);
    }
    (out != raw).then_some(out)
}

/// The `lang` and `info` words of a stored `code_fence` block's `attrs`
/// JSON, when it has both.
#[must_use]
pub fn fence_words(attrs: Option<&str>) -> Option<(String, String)> {
    let attrs: Value = serde_json::from_str(attrs.unwrap_or("{}")).ok()?;
    Some((
        attrs.get("lang")?.as_str()?.to_owned(),
        attrs.get("info")?.as_str()?.to_owned(),
    ))
}

/// The number of `blockquote` ancestors of a live block — what a fence's
/// contents drop as markers (`spec/graph` §2.1).
pub fn quote_depth_of(conn: &Connection, block_id: &str) -> Result<usize> {
    let path: Option<String> = conn
        .query_row(
            "SELECT ancestor_path FROM blocks WHERE block_id = ?1 AND deleted_at IS NULL",
            params![block_id],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten();
    let mut depth = 0usize;
    for id in path
        .as_deref()
        .unwrap_or("")
        .split('/')
        .filter(|s| !s.is_empty())
    {
        let quoted: bool = conn
            .query_row(
                "SELECT type = 'blockquote' FROM blocks WHERE block_id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(false);
        depth += usize::from(quoted);
    }
    Ok(depth)
}

/// What may stand right before a relation value where a data fence writes
/// it: a line boundary, a blank, a quote, a flow-sequence bracket or a comma.
const fn data_value_before(b: u8) -> bool {
    matches!(b, b'\n' | b'\r' | b' ' | b'\t' | b'"' | b'\'' | b'[' | b',')
}

/// What may stand right after it: a line boundary, a blank, a quote, a comma
/// or a closing flow bracket.
const fn data_value_after(b: u8) -> bool {
    matches!(
        b,
        b'\n' | b'\r' | b' ' | b'\t' | b'"' | b'\'' | b',' | b']' | b'}'
    )
}

/// §6 `docs_move`, [`retarget_links_in_raw`] for a DATA FENCE block: a data
/// fence's links are the relations its values assert (`spec/graph` §3.1), so
/// the rewrite is driven by them, not by a scan of the text. Each relation
/// whose destination resolves to `from_path` gives a replacement for its
/// value (`[[dest]]` keeps its brackets), and every place the fence's lines
/// after the opening line hold that value literally, delimited as a scalar
/// is, is rewritten. A value the fence spells otherwise (an escape, a folded
/// scalar) is not found and stays. `None` when nothing changed.
#[must_use]
pub fn retarget_data_fence_raw(
    raw: &str,
    fence: &DataFence<'_>,
    quote_depth: usize,
    match_dir: &str,
    write_dir: &str,
    from_path: &str,
    to_path: &str,
) -> Option<String> {
    let mut replacements: Vec<(String, String)> = Vec::new();
    for r in data_fence_relations(fence, raw, quote_depth) {
        if replacements.iter().any(|(v, _)| *v == r.value) {
            continue;
        }
        let Some(replaced) = rewrite_dest(&r.dest, match_dir, write_dir, from_path, to_path) else {
            continue;
        };
        let text = if r.value == r.dest {
            replaced
        } else {
            format!("[[{replaced}]]")
        };
        replacements.push((r.value, text));
    }
    if replacements.is_empty() {
        return None;
    }
    let body_start = raw.find('\n')? + 1;
    let bytes = raw.as_bytes();
    let mut edits: Vec<(usize, usize, &str)> = Vec::new();
    for (value, text) in &replacements {
        let mut from = body_start;
        while let Some(found) = raw[from..].find(value.as_str()) {
            let at = from + found;
            let end = at + value.len();
            if data_value_before(bytes[at - 1])
                && (end == raw.len() || data_value_after(bytes[end]))
            {
                edits.push((at, end, text.as_str()));
                from = end;
            } else {
                // The next candidate starts one character on.
                from = at + raw[at..].chars().next().map_or(1, char::len_utf8);
            }
        }
    }
    // Left to right, the longer of two that start together first; an edit
    // that overlaps one already taken is dropped (`/a.md` in `[[/a.md]]`).
    edits.sort_by(|a, b| a.0.cmp(&b.0).then(b.1.cmp(&a.1)));
    let mut out = String::with_capacity(raw.len());
    let mut cursor = 0;
    for (start, end, text) in edits {
        if start < cursor {
            continue;
        }
        out.push_str(&raw[cursor..start]);
        out.push_str(text);
        cursor = end;
    }
    out.push_str(&raw[cursor..]);
    (out != raw).then_some(out)
}

/// One inbound link to a document, as written (§6 `docs_move`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InboundLink {
    /// The source document.
    pub doc: String,
    pub path: String,
    /// The source block; `None` for a frontmatter edge.
    pub block: Option<String>,
    /// The destination path as written.
    pub target: String,
    pub anchor: Option<String>,
    /// The frontmatter or inline-field key of a typed edge.
    pub field: Option<String>,
}

impl InboundLink {
    /// `{ _doc_id, _path, _block_id, target, _anchor, _field? }`.
    #[must_use]
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        // An edge row under the surface's names (`spec/surface` §1.2, 5.0): the
        // foreign keys `_doc_id`/`_block_id`; `_path` stays the storage form here.
        m.insert("_doc_id".to_owned(), json!(self.doc));
        m.insert("_path".to_owned(), json!(self.path));
        m.insert("_block_id".to_owned(), json!(self.block));
        m.insert("target".to_owned(), json!(self.target));
        m.insert("_anchor".to_owned(), json!(self.anchor));
        if let Some(f) = &self.field {
            m.insert("_field".to_owned(), json!(f));
        }
        Value::Object(m)
    }
}

/// Every link in the repo whose destination resolves to `doc_path`, found
/// through the open edges into `doc_id`; block edges are re-scanned from the
/// raw so `target`/`anchor` are as written (a self-doc pure fragment is not
/// reported); frontmatter edges carry `block: None` and `target = doc_path`.
pub fn inbound_links_to(
    conn: &Connection,
    repo_id: &str,
    doc_id: &str,
    doc_path: &str,
) -> Result<Vec<InboundLink>> {
    type Row = (String, String, Option<String>, Option<String>);
    let rows: Vec<Row> = {
        let mut stmt = conn.prepare(
            "SELECT DISTINCT e.src_doc, d.path, e.src_block, e.src_field
             FROM edges e JOIN docs d ON d.doc_id = e.src_doc
             WHERE e.repo_id = ?1 AND e.dst_node = ?2 AND d.deleted_at IS NULL
             ORDER BY d.path, e.src_block",
        )?;
        let it = stmt.query_map(params![repo_id, doc_id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })?;
        it.collect::<std::result::Result<Vec<_>, _>>()?
    };
    let mut out = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for (src_doc, src_path, src_block, src_field) in rows {
        let Some(block_id) = src_block else {
            out.push(InboundLink {
                doc: src_doc,
                path: src_path,
                block: None,
                target: doc_path.to_owned(),
                anchor: None,
                field: src_field.filter(|f| !f.is_empty()),
            });
            continue;
        };
        if !seen.insert(block_id.clone()) {
            continue;
        }
        // The block's bytes are its own row's (17.0, D10).
        let blk: Option<(String, String, Option<String>)> = conn
            .query_row(
                "SELECT type, raw, attrs FROM blocks WHERE block_id = ?1 AND deleted_at IS NULL",
                params![block_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let Some((kind, raw, attrs)) = blk else {
            continue;
        };
        let kind = kind.parse::<BlockKind>().unwrap_or(BlockKind::Opaque);
        let src_dir = doc_dir_of(&src_path).to_owned();
        // A `code_fence` holds links only when it is a data fence
        // (`spec/graph` §3.1): its relations, as its values name them.
        let found = if kind == BlockKind::CodeFence {
            match fence_words(attrs.as_deref()) {
                Some((lang, info)) => match data_fence_of(&lang, &info) {
                    Some(fence) => extract_data_fence_edges(
                        &block_id,
                        &fence,
                        &raw,
                        quote_depth_of(conn, &block_id)?,
                    ),
                    None => Vec::new(),
                },
                None => Vec::new(),
            }
        } else {
            extract_block_edges(&block_id, kind, &raw)
        };
        for e in found {
            if e.dst_kind == DstKind::External || !resolves_to(&e.target, &src_dir, doc_path) {
                continue;
            }
            out.push(InboundLink {
                doc: src_doc.clone(),
                path: src_path.clone(),
                block: Some(block_id.clone()),
                target: e.target.clone(),
                anchor: e.anchor.clone(),
                field: e.src_field.clone().filter(|f| !f.is_empty()),
            });
        }
    }
    Ok(out)
}

/// `globClause`: a path glob (`*` → SQL `%`, `%`/`_` escaped) as a `LIKE`
/// clause, or `=` when there is no `*`.
#[must_use]
pub fn glob_clause(column: &str, glob: &str) -> (String, String) {
    if glob.contains('*') {
        let like = glob
            .chars()
            .flat_map(|c| match c {
                '%' | '_' => vec!['\\', c],
                '*' => vec!['%'],
                other => vec![other],
            })
            .collect::<String>();
        (format!("{column} LIKE ? ESCAPE '\\'"), like)
    } else {
        (format!("{column} = ?"), glob.to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn destinations_split_and_canonicalize() {
        assert_eq!(split_destination("a.md#H"), ("a.md", "#H"));
        assert_eq!(split_destination("a.md^r"), ("a.md", "^r"));
        assert_eq!(split_destination("a.md#H^r"), ("a.md#H", "^r"));
        assert_eq!(split_destination("a.md"), ("a.md", ""));
        assert_eq!(canonical_link_path("/a.md", "x/"), "a.md");
        assert_eq!(canonical_link_path("./a.md", "x/"), "x/a.md");
        assert_eq!(canonical_link_path("../a.md", "x/y/"), "x/a.md");
        assert_eq!(doc_dir_of("a/b/c.md"), "a/b/");
        assert_eq!(doc_dir_of("c.md"), "");
    }

    #[test]
    fn code_spans_follow_the_reference_regex() {
        assert_eq!(code_spans("a `b` c"), vec![(2, 5)]);
        assert_eq!(code_spans("``a`` and `x`"), vec![(0, 5), (10, 13)]);
        // The closing run only needs to contain n backticks.
        assert_eq!(code_spans("`a``"), vec![(0, 3)]);
        // An opener with nothing after it never matches; a shorter start does.
        assert_eq!(code_spans("``a`"), vec![(1, 4)]);
        assert_eq!(code_spans("no code"), Vec::<(usize, usize)>::new());
    }

    #[test]
    fn rewrites_destinations_outside_code() {
        let raw = "See [a](/x.md) and [b](/x.md#S) or ![i](/x.md \"t\") and [[x.md|alias]] `[c](/x.md)` key:: /x.md";
        let out = rewrite_link_destinations(raw, |d| {
            let (p, frag) = split_destination(d);
            (p.trim_start_matches('/') == "x.md").then(|| format!("/y.md{frag}"))
        });
        assert_eq!(
            out,
            "See [a](/y.md) and [b](/y.md#S) or ![i](/y.md \"t\") and [[/y.md|alias]] `[c](/x.md)` key:: /y.md"
        );
        assert_eq!(
            rewrite_link_destinations("plain [a](b.md)", |_| None),
            "plain [a](b.md)"
        );
    }

    #[test]
    fn retargets_with_style_preserved() {
        assert_eq!(
            retarget_links_in_raw("[a](/old.md) [b](./old.md#H) [c](old.md) [[old.md]] k:: /old.md `x [d](/old.md)`", "", "", "old.md", "new/n.md"),
            Some("[a](/new/n.md) [b](./new/n.md#H) [c](new/n.md) [[new/n.md]] k:: /new/n.md `x [d](/old.md)`".to_owned())
        );
        assert_eq!(
            retarget_links_in_raw("[a](/other.md)", "", "", "old.md", "n.md"),
            None
        );
        assert_eq!(
            retarget_links_in_raw("[a](../old.md)", "d/", "e/f/", "old.md", "x/new.md"),
            Some("[a](../../x/new.md)".to_owned())
        );
        assert_eq!(relative_path("", "a.md"), "./a.md");
        assert_eq!(relative_path("a/b/", "a/c.md"), "../c.md");
        assert!(resolves_to("/a.md", "", "a.md"));
        assert!(!resolves_to("https://x", "", "a.md"));
        assert!(!resolves_to("", "", "a.md"));
    }

    #[test]
    fn retargets_data_fence_values_where_the_text_holds_them() {
        let fence = data_fence_of("yaml", "data").expect("a data fence");
        let raw = "```yaml data\na: \"[[old.md]]\"\nb: /old.md#H\nc: [/old.md, \"[[./old.md]]\"]\nd: '[[/old.md]]'\ne: /older.md\nf: x/old.md\n```";
        assert_eq!(
            retarget_data_fence_raw(raw, &fence, 0, "", "", "old.md", "new/n.md").as_deref(),
            Some(
                "```yaml data\na: \"[[new/n.md]]\"\nb: /new/n.md#H\nc: [/new/n.md, \"[[./new/n.md]]\"]\nd: '[[/new/n.md]]'\ne: /older.md\nf: x/old.md\n```"
            )
        );
        assert_eq!(
            retarget_data_fence_raw(
                "```yaml data\na: /other.md\n```",
                &fence,
                0,
                "",
                "",
                "old.md",
                "n.md"
            ),
            None
        );
        // A value the text spells with an escape is not found.
        let json = data_fence_of("json", "data").expect("a data fence");
        assert_eq!(
            retarget_data_fence_raw(
                "```json data\n{ \"a\": \"\\/old.md\" }\n```",
                &json,
                0,
                "",
                "",
                "old.md",
                "n.md"
            ),
            None
        );
    }

    #[test]
    fn glob_clauses() {
        assert_eq!(
            glob_clause("d.path", "journal/*"),
            (
                "d.path LIKE ? ESCAPE '\\'".to_owned(),
                "journal/%".to_owned()
            )
        );
        assert_eq!(
            glob_clause("d.path", "a_b%*"),
            (
                "d.path LIKE ? ESCAPE '\\'".to_owned(),
                "a\\_b\\%%".to_owned()
            )
        );
        assert_eq!(
            glob_clause("d.path", "a.md"),
            ("d.path = ?".to_owned(), "a.md".to_owned())
        );
    }
}
