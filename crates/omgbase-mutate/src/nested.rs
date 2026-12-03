//! Container prefixes (`spec/mutate/README.md` §3.1). A block's `raw` is a
//! slice of the source (`spec/format`), so the raw of a block INSIDE a
//! container carries, on every line after its first, what its containers put
//! in front of that line: a blockquote's `>` marker, a list item's content
//! indentation. These helpers name those prefixes ([`Lead`]), take them off
//! ([`container_free`]), put them back ([`reprefix`]), and read the one a
//! block's first line implies ([`continuation_of`]).

use std::sync::LazyLock;

use regex::Regex;

/// What one container puts before a continuation line.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lead {
    /// A blockquote's `>` marker.
    Quote,
    /// The columns of a list item's content indentation.
    Indent(usize),
}

static ITEM_MARKER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[ \t]*(?:[-*+]|[0-9]{1,9}[.)])").expect("valid regex"));

/// The lead a container of this kind and raw gives its children's
/// continuation lines; `None` for a kind that gives none (`list`, `table`,
/// a leaf).
#[must_use]
pub fn lead_of(kind: &str, raw: &str) -> Option<Lead> {
    if kind == "blockquote" {
        return Some(Lead::Quote);
    }
    if kind != "list_item" && kind != "task" {
        return None;
    }
    let first = raw.split('\n').next().unwrap_or("");
    let first = first.strip_suffix('\r').unwrap_or(first);
    let Some(m) = ITEM_MARKER.find(first) else {
        return Some(Lead::Indent(2));
    };
    let rest = &first[m.end()..];
    let ws = rest.len() - rest.trim_start_matches([' ', '\t']).len();
    // CommonMark: the content column is the marker plus its 1–4 following
    // spaces; an empty first line or five and more spaces count one.
    let after = if ws == 0 || ws > 4 || ws == rest.len() {
        1
    } else {
        ws
    };
    Some(Lead::Indent(m.end() + after))
}

/// Blanks, then an optional `\r`, to the end.
fn is_blank(s: &str) -> bool {
    s.strip_suffix('\r')
        .unwrap_or(s)
        .bytes()
        .all(|b| b == b' ' || b == b'\t')
}

/// What a line that is blank past the point it stops carrying its leads
/// leaves: its `\r`, when it has one.
fn blank_rest(line: &str) -> String {
    if line.ends_with('\r') {
        "\r".to_owned()
    } else {
        String::new()
    }
}

/// One line without its leads. `full` is false for a lazy line — one that
/// stops carrying them partway (a paragraph continuation). A line blank past
/// the point it stops is full.
#[must_use]
pub fn strip_leads(line: &str, leads: &[Lead]) -> (String, bool) {
    let bytes = line.as_bytes();
    let mut pos = 0usize;
    for lead in leads {
        match lead {
            Lead::Quote => {
                let mut i = pos;
                while i - pos < 3 && bytes.get(i) == Some(&b' ') {
                    i += 1;
                }
                if bytes.get(i) != Some(&b'>') {
                    if is_blank(&line[pos..]) {
                        return (blank_rest(line), true);
                    }
                    return (line[pos..].to_owned(), false);
                }
                pos = i + 1;
                if bytes.get(pos) == Some(&b' ') {
                    pos += 1;
                }
            }
            Lead::Indent(width) => {
                let mut n = 0usize;
                while n < *width && bytes.get(pos + n) == Some(&b' ') {
                    n += 1;
                }
                if n < *width && bytes.get(pos + n) == Some(&b'\t') {
                    pos += n + 1;
                    continue;
                }
                if n < *width {
                    if is_blank(&line[pos..]) {
                        return (blank_rest(line), true);
                    }
                    return (line[pos + n..].to_owned(), false);
                }
                pos += n;
            }
        }
    }
    (line[pos..].to_owned(), true)
}

/// `raw` without its containers' prefixes: every line after the first loses
/// its leads (a lazy line what it carries of them).
#[must_use]
pub fn container_free(raw: &str, leads: &[Lead]) -> String {
    if leads.is_empty() || !raw.contains('\n') {
        return raw.to_owned();
    }
    raw.split('\n')
        .enumerate()
        .map(|(i, ln)| {
            if i == 0 {
                ln.to_owned()
            } else {
                strip_leads(ln, leads).0
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Does a line after the first of `raw` stop carrying its leads (a lazy
/// continuation line)?
#[must_use]
pub fn has_lazy_line(raw: &str, leads: &[Lead]) -> bool {
    raw.split('\n').skip(1).any(|ln| !strip_leads(ln, leads).1)
}

/// The content of an `update` as the kernel parses it (§2.2 "Nested
/// content"): op-supplied markdown for a block whose raw carries `leads` may
/// be written as that raw is. It is taken so — the leads dropped — when every
/// line after the first carries them in full, or line by line when the
/// block's current raw already has a lazy line; otherwise it is
/// container-free and taken as given.
#[must_use]
pub fn nested_content(markdown: &str, leads: &[Lead], current_raw: &str) -> String {
    if leads.is_empty() || !markdown.contains('\n') {
        return markdown.to_owned();
    }
    let mut lines = markdown.split('\n');
    let first = lines.next().unwrap_or("");
    let stripped: Vec<(String, bool)> = lines.map(|ln| strip_leads(ln, leads)).collect();
    if !stripped.iter().all(|(_, full)| *full) && !has_lazy_line(current_raw, leads) {
        return markdown.to_owned();
    }
    let mut out = first.to_owned();
    for (text, _) in stripped {
        out.push('\n');
        out.push_str(&text);
    }
    out
}

/// Put `prefix` before every line after the first; a blank line takes it
/// without its trailing blanks.
#[must_use]
pub fn reprefix(text: &str, prefix: &str) -> String {
    if prefix.is_empty() || !text.contains('\n') {
        return text.to_owned();
    }
    let bare = prefix.trim_end_matches([' ', '\t']);
    text.split('\n')
        .enumerate()
        .map(|(i, ln)| {
            if i == 0 {
                ln.to_owned()
            } else if is_blank(ln) {
                format!("{bare}{ln}")
            } else {
                format!("{prefix}{ln}")
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

static HEAD_QUOTE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[ \t]*>[ ]?").expect("valid regex"));
static HEAD_MARKER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[ \t]*(?:[-*+]|[0-9]{1,9}[.)])[ \t]+").expect("valid regex"));
static HEAD_BLANKS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[ \t]+").expect("valid regex"));

/// The continuation prefix of a block whose first line is preceded, on its
/// source line, by `head`: quote markers stay, a list marker becomes blanks
/// of its width, indentation stays, a task checkbox ends it (it belongs to
/// the item's text, not to its indentation).
#[must_use]
pub fn continuation_of(head: &str) -> String {
    let mut out = String::new();
    let mut rest = head;
    loop {
        if let Some(m) = HEAD_QUOTE.find(rest) {
            out.push_str(m.as_str());
            // A marker written without its space still gets one: the parser
            // takes the first blank after `>` as the marker's.
            if !m.as_str().ends_with(' ') {
                out.push(' ');
            }
            rest = &rest[m.end()..];
            continue;
        }
        if let Some(m) = HEAD_MARKER.find(rest) {
            out.extend(
                m.as_str()
                    .chars()
                    .map(|c| if c == ' ' || c == '\t' { c } else { ' ' }),
            );
            rest = &rest[m.end()..];
            continue;
        }
        if let Some(m) = HEAD_BLANKS.find(rest) {
            out.push_str(m.as_str());
        }
        return out;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leads_of_containers() {
        assert_eq!(lead_of("blockquote", "> a"), Some(Lead::Quote));
        assert_eq!(lead_of("list_item", "- a"), Some(Lead::Indent(2)));
        assert_eq!(lead_of("task", "12.  [ ] a"), Some(Lead::Indent(5)));
        assert_eq!(lead_of("list_item", "-      code"), Some(Lead::Indent(2)));
        assert_eq!(lead_of("list_item", "-\n  a"), Some(Lead::Indent(2)));
        assert_eq!(lead_of("list", "- a"), None);
        assert_eq!(lead_of("paragraph", "a"), None);
    }

    #[test]
    fn strip_and_container_free() {
        let q = [Lead::Quote];
        assert_eq!(strip_leads("> b", &q), ("b".to_owned(), true));
        assert_eq!(strip_leads(">b", &q), ("b".to_owned(), true));
        assert_eq!(strip_leads("lazy", &q), ("lazy".to_owned(), false));
        assert_eq!(strip_leads(">", &q), (String::new(), true));
        assert_eq!(strip_leads("\r", &q), ("\r".to_owned(), true));
        let qi = [Lead::Quote, Lead::Indent(2)];
        assert_eq!(strip_leads(">   para", &qi), ("para".to_owned(), true));
        assert_eq!(strip_leads("> x", &qi), ("x".to_owned(), false));
        assert_eq!(strip_leads(">", &qi), (String::new(), true));
        assert_eq!(container_free("a\n> b\nc", &q), "a\nb\nc");
        assert_eq!(container_free("a\n> b", &[]), "a\n> b");
        assert!(has_lazy_line("a\nb", &q));
        assert!(!has_lazy_line("a\n> b", &q));
    }

    #[test]
    fn nested_content_reads_raw_form_or_takes_it_as_given() {
        let q = [Lead::Quote];
        assert_eq!(nested_content("a\n> b", &q, "a\n> x"), "a\nb");
        // Not every line carries the marker: container-free, as given.
        assert_eq!(
            nested_content("```\n> x\n```", &q, "```\n> y\n> ```"),
            "```\n> x\n```"
        );
        // The current raw has a lazy line: line by line.
        assert_eq!(nested_content("a\nb\n> c", &q, "a\nb\n> c"), "a\nb\nc");
        let i = [Lead::Indent(2)];
        assert_eq!(
            nested_content("```\ndef f():\n  pass\n```", &i, "```\n  x\n  ```"),
            "```\ndef f():\n  pass\n```"
        );
        assert_eq!(
            nested_content("```\n  x\n\n  y\n  ```", &i, "```\n  x\n  ```"),
            "```\nx\n\ny\n```"
        );
    }

    #[test]
    fn reprefix_and_continuation() {
        assert_eq!(reprefix("a\nb\n\nc", "> "), "a\n> b\n>\n> c");
        assert_eq!(reprefix("a\r\nb", "> "), "a\r\n> b");
        assert_eq!(reprefix("a\nb", ""), "a\nb");
        assert_eq!(continuation_of("> "), "> ");
        assert_eq!(continuation_of("> - "), ">   ");
        assert_eq!(continuation_of(">"), "> ");
        assert_eq!(continuation_of("- [ ] "), "  ");
        assert_eq!(continuation_of(">   > "), ">   > ");
        assert_eq!(continuation_of("  12. "), "      ");
        assert_eq!(continuation_of(""), "");
    }
}
