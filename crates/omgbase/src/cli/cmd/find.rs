//! `find` (§6): `blocks_resolve` — ranked `{ _id, locator, preview, evidence }`
//! (`spec/surface` §4, 5.0); `--docs` (5.8) is `docs_resolve` — one hit per
//! document `{ _id, _path, _title, layer?, best, more, by, document? }`
//! (`spec/surface` 6.19, 6.21); `--where <predicate>` (5.10) is the tools'
//! `where`: an OQX predicate over the document that scopes the search.

use serde_json::{Value as Json, json};

use crate::cli::argv::{Opt, number, parse_args};
use crate::cli::context::Cli;
use crate::cli::help::{render_help_for, wants_help};
use crate::cli::output::{CliError, EXIT_OK, Result, js_json};

use super::{machine_out, str_of};

pub fn find(cli: &mut Cli, args: &[String]) -> Result<i32> {
    if wants_help(args) {
        return render_help_for(cli, "find");
    }
    let a = parse_args(
        args,
        &[
            Opt::value_short("n", 'n'),
            Opt::flag_short("one", '1'),
            Opt::flag_short("verbose", 'v'),
            Opt::flag("no-semantic"),
            Opt::flag("docs"),
            Opt::value("where"),
        ],
    )?;
    let text = a.positionals.join(" ").trim().to_owned();
    if text.is_empty() {
        return Err(CliError::usage("find requires <text>"));
    }
    let limit = if a.flag("one") {
        1
    } else {
        number(&a, "n")?.unwrap_or(10)
    };
    // Hybrid by default: the configured provider fuses the query vector into
    // the ranking; `--no-semantic` keeps it FTS-only. Remotely (§2.3) the
    // server ranks with its own provider, if any — the flag has no effect.
    let semantic = !a.flag("no-semantic");
    let docs = a.flag("docs");
    let hits = cli.call_with(
        if docs {
            "docs_resolve"
        } else {
            "blocks_resolve"
        },
        match a.value("where") {
            Some(predicate) => json!({ "query": text, "limit": limit, "where": predicate }),
            None => json!({ "query": text, "limit": limit }),
        },
        semantic,
    )?;
    let items: Vec<Json> = hits.as_array().cloned().unwrap_or_default();
    cli.capture(&hits); // shell: the ranked hits become the addressable frame
    if a.flag("one") {
        if let Some(h) = items.first() {
            cli.io.out(&str_of(h, "_id"));
        }
        return Ok(EXIT_OK);
    }
    let ids: Vec<String> = items.iter().map(|h| str_of(h, "_id")).collect();
    if let Some(code) = machine_out(cli, &hits, Some(&items), Some(&ids)) {
        return code;
    }
    let style = cli.style;
    if items.is_empty() {
        cli.io.err(&style.dim("  no matches"));
        return Ok(EXIT_OK);
    }
    if docs {
        for h in &items {
            let best = h.get("best").unwrap_or(&Json::Null);
            let more = h.get("more").and_then(Json::as_u64).unwrap_or(0);
            let more = if more > 0 {
                style.dim(&format!("  (+{more} more)"))
            } else {
                String::new()
            };
            cli.io.out(&format!(
                "{}  {}  {}{more}",
                style.id(&str_of(h, "_id")),
                style.accent(&str_of(h, "_path")),
                str_of(best, "preview")
            ));
            if a.flag("verbose") {
                // The passage's evidence, then which score ranked the
                // document and its document signal when it has one (5.10).
                let document = h
                    .get("document")
                    .map(|d| format!("  {}", js_json(d)))
                    .unwrap_or_default();
                cli.io.err(&style.dim(&format!(
                    "    {}  {}  {}  by {}{document}",
                    str_of(best, "_id"),
                    str_of(best, "locator"),
                    js_json(best.get("evidence").unwrap_or(&Json::Null)),
                    str_of(h, "by")
                )));
            }
        }
        return Ok(EXIT_OK);
    }
    for h in &items {
        cli.io.out(&format!(
            "{}  {}  {}",
            style.id(&str_of(h, "_id")),
            style.accent(&str_of(h, "locator")),
            str_of(h, "preview")
        ));
        if a.flag("verbose") {
            cli.io.err(&style.dim(&format!(
                "    {}",
                js_json(h.get("evidence").unwrap_or(&Json::Null))
            )));
        }
    }
    Ok(EXIT_OK)
}
