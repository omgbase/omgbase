//! Data fences (§3.5): a Markdown code fence in the `data` role — `yaml data`,
//! `json data`, `yaml data #<name>`, `json data #<name>` — holds authored
//! structured data, and its contents become `inline` rows of its document: a
//! named fence's parsed value is the value of the property `<name>`, an
//! unnamed fence's top-level keys are properties themselves.
//!
//! This module recognizes the fence from a block's attrs, cuts its contents
//! from the block's `raw` ([`fence_source`], the block's `_source`), parses
//! them by the strict rules of §3.4 and names the diagnostic a fence that
//! contributes nothing carries on its node (`spec/graph` §2.1).

use omgbase_format::text::strip_quote_markers;
use omgbase_format::{AttrValue, Attrs};

use crate::value::{Mapping, Value};
use crate::whole::json_value;
use crate::yaml::parse_first_document;

/// The diagnostic of a YAML data fence whose contents do not parse.
pub const DATA_ERROR_YAML: &str = "does not parse as YAML";
/// The diagnostic of a JSON data fence whose contents do not parse.
pub const DATA_ERROR_JSON: &str = "does not parse as JSON";
/// The diagnostic of an unnamed data fence whose contents are not a mapping.
pub const DATA_ERROR_NOT_A_MAPPING: &str = "not a mapping";

/// The role word of a data fence.
pub const DATA_ROLE: &str = "data";

/// The language of a data fence.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DataLang {
    Yaml,
    Json,
}

impl DataLang {
    /// The language word: `yaml` or `json`.
    #[must_use]
    pub const fn as_str(&self) -> &'static str {
        match self {
            DataLang::Yaml => "yaml",
            DataLang::Json => "json",
        }
    }

    /// The inverse of [`DataLang::as_str`]: exactly `yaml` or `json`.
    #[must_use]
    pub fn parse(lang: &str) -> Option<Self> {
        match lang {
            "yaml" => Some(DataLang::Yaml),
            "json" => Some(DataLang::Json),
            _ => None,
        }
    }
}

/// A data fence's declaration: its language and its name, `None` for the
/// unnamed form.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DataFence<'a> {
    pub lang: DataLang,
    pub name: Option<&'a str>,
}

/// `[A-Za-z_][A-Za-z0-9_-]*`: the grammar of a fence's name (`spec/graph`
/// §2.1).
fn is_fence_word(word: &str) -> bool {
    let mut chars = word.chars();
    matches!(chars.next(), Some(first) if first.is_ascii_alphabetic() || first == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// The data fence a code fence declares, from its attrs (`spec/format`:
/// `lang` is the info string's first word, `info` the rest): `lang` exactly
/// `yaml` or `json`, and `info` exactly `data` (unnamed) or `data #<name>`
/// (one space; the name in the grammar `[A-Za-z_][A-Za-z0-9_-]*`) — else
/// `None`.
#[must_use]
pub fn data_fence(attrs: &Attrs) -> Option<DataFence<'_>> {
    let Some(AttrValue::Str(lang)) = attrs.get("lang") else {
        return None;
    };
    let Some(AttrValue::Str(info)) = attrs.get("info") else {
        return None;
    };
    data_fence_of(lang, info)
}

/// [`data_fence`] over the two attrs as strings.
#[must_use]
pub fn data_fence_of<'a>(lang: &str, info: &'a str) -> Option<DataFence<'a>> {
    let lang = DataLang::parse(lang)?;
    if info == DATA_ROLE {
        return Some(DataFence { lang, name: None });
    }
    let name = info.strip_prefix("data #")?;
    is_fence_word(name).then_some(DataFence {
        lang,
        name: Some(name),
    })
}

/// A data fence's contents parsed by the strict rules of §3.4: YAML is a
/// stream whose FIRST document is taken (a stream with no document is null);
/// JSON is one strict JSON text. The diagnostic on any failure.
///
/// # Errors
///
/// [`DATA_ERROR_YAML`] or [`DATA_ERROR_JSON`] when the contents do not
/// parse.
pub fn data_fence_contents(lang: DataLang, source: &str) -> Result<Value, &'static str> {
    match lang {
        DataLang::Yaml => parse_first_document(source).ok_or(DATA_ERROR_YAML),
        DataLang::Json => json_value(source).ok_or(DATA_ERROR_JSON),
    }
}

/// §3.5: the mapping a data fence contributes, to be flattened as a
/// frontmatter mapping is (§2.3). A named fence contributes
/// `{ <name>: <its value> }` — a mapping nests under the name as dotted
/// keys, a scalar or a list is the value of `<name>` itself; an unnamed
/// fence contributes its own top-level mapping.
///
/// # Errors
///
/// The diagnostic of a fence that contributes nothing: its contents do not
/// parse ([`DATA_ERROR_YAML`], [`DATA_ERROR_JSON`]), or — unnamed — they are
/// not a mapping ([`DATA_ERROR_NOT_A_MAPPING`]).
pub fn data_fence_mapping(fence: &DataFence<'_>, source: &str) -> Result<Mapping, &'static str> {
    let value = data_fence_contents(fence.lang, source)?;
    match (fence.name, value) {
        (Some(name), value) => {
            let mut m = Mapping::new();
            m.insert(name.to_owned(), value);
            Ok(m)
        }
        (None, Value::Mapping(m)) => Ok(m),
        (None, _) => Err(DATA_ERROR_NOT_A_MAPPING),
    }
}

/// A code block's SOURCE (`spec/surface` §1.2, `_source`): the authored body
/// between the delimiter lines, cut from the block's `raw` with every line
/// ending kept as written.
///
/// 1. On every line after the first, up to `quote_depth` blockquote markers
///    are removed (`spec/format` §4.1 step 1).
/// 2. When the first line opens a fence (up to three spaces, then three or
///    more backticks or tildes) that line and its line ending are dropped,
///    and the last line is dropped when it closes the fence: after its
///    leading spaces and tabs, the opener's character at least as many
///    times, then only spaces and tabs. The line ending BEFORE a closing
///    line stays — it ends the last content line.
/// 3. Otherwise (indented code) nothing is dropped.
///
/// An empty fence is `""`; an unclosed fence runs to the end of `raw`, which
/// never ends in a line ending (`spec/format` §1 inv. 4).
#[must_use]
pub fn fence_source(raw: &str, quote_depth: usize) -> String {
    let unquoted = strip_quote_markers(raw, quote_depth);
    let text: &str = &unquoted;
    // The first line and what follows its line ending.
    let (first, rest) = match text.find(['\r', '\n']) {
        Some(i) => {
            let width = if text[i..].starts_with("\r\n") { 2 } else { 1 };
            (&text[..i], Some(&text[i + width..]))
        }
        None => (text, None),
    };
    let indent = first.len() - first.trim_start_matches(' ').len();
    let run = &first[indent..];
    let Some(ch) = run.chars().next().filter(|c| *c == '`' || *c == '~') else {
        return text.to_owned();
    };
    let len = run.len() - run.trim_start_matches(ch).len();
    if indent > 3 || len < 3 {
        return text.to_owned();
    }
    let Some(body) = rest else {
        return String::new();
    };
    // The last line: after the last line ending, or the whole body.
    let last_start = body.rfind(['\r', '\n']).map_or(0, |i| i + 1);
    let last = body[last_start..].trim_start_matches([' ', '\t']);
    let closing = last.len() - last.trim_start_matches(ch).len();
    let closes = closing >= len && last[closing..].chars().all(|c| c == ' ' || c == '\t');
    if closes {
        body[..last_start].to_owned()
    } else {
        body.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_yaml_and_json_in_the_data_role_are_data_fences() {
        assert_eq!(
            data_fence_of("yaml", "data"),
            Some(DataFence {
                lang: DataLang::Yaml,
                name: None
            })
        );
        assert_eq!(
            data_fence_of("json", "data #rec"),
            Some(DataFence {
                lang: DataLang::Json,
                name: Some("rec")
            })
        );
        assert_eq!(
            data_fence_of("yaml", "data #my-record").and_then(|f| f.name),
            Some("my-record")
        );
        for (lang, info) in [
            ("yaml", "#x"),
            ("yml", "data #x"),
            ("yaml", "Data #x"),
            ("toml", "data #x"),
            ("YAML", "data #x"),
            ("yaml", "data  #x"),
            ("yaml", "data extra #x"),
            ("yaml", "data extra"),
            ("yaml", "data #1x"),
            ("yaml", "data #"),
            ("yaml", "view #x"),
            ("yaml", ""),
        ] {
            assert_eq!(data_fence_of(lang, info), None, "{lang} {info}");
        }
    }

    #[test]
    fn a_named_fence_nests_and_an_unnamed_fence_must_be_a_mapping() {
        let named = DataFence {
            lang: DataLang::Yaml,
            name: Some("rec"),
        };
        let unnamed = DataFence {
            lang: DataLang::Yaml,
            name: None,
        };
        let m = data_fence_mapping(&named, "a: 1\n").expect("parses");
        assert!(matches!(m.get("rec"), Some(Value::Mapping(_))));
        let m = data_fence_mapping(&named, "42\n").expect("parses");
        assert_eq!(m.get("rec"), Some(&Value::Number(42.0)));
        let m = data_fence_mapping(&named, "").expect("the null document");
        assert_eq!(m.get("rec"), Some(&Value::Null));
        assert_eq!(data_fence_mapping(&named, "a: [1\n"), Err(DATA_ERROR_YAML));
        assert!(data_fence_mapping(&unnamed, "a: 1\n").is_ok());
        assert_eq!(
            data_fence_mapping(&unnamed, "- a\n"),
            Err(DATA_ERROR_NOT_A_MAPPING)
        );
        assert_eq!(
            data_fence_mapping(&unnamed, ""),
            Err(DATA_ERROR_NOT_A_MAPPING)
        );
        let json = DataFence {
            lang: DataLang::Json,
            name: None,
        };
        assert_eq!(
            data_fence_mapping(&json, "{ \"a\": 1, }"),
            Err(DATA_ERROR_JSON)
        );
        assert_eq!(data_fence_mapping(&json, ""), Err(DATA_ERROR_JSON));
        assert_eq!(
            data_fence_mapping(&json, "7"),
            Err(DATA_ERROR_NOT_A_MAPPING)
        );
    }
}
