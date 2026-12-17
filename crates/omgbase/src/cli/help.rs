//! Help (`spec/cli` §5): the catalog and the per-command cards, byte for
//! byte the reference's. `{prog}` in a card is the invoked program name.

use super::commands::{COMMANDS, resolve};
use super::context::Cli;
use super::output::{EXIT_OK, Result};

/// The catalog's groups, in order (`help` is unlisted).
const GROUPS: &[(&str, &[&str])] = &[
    ("bootstrap", &["init", "source", "repos"]),
    (
        "orient & read",
        &["status", "ls", "outline", "cat", "show", "find"],
    ),
    ("query", &["query", "run"]),
    (
        "history & links",
        &["log", "hist", "diff", "links", "history"],
    ),
    (
        "mutate",
        &[
            "apply", "execute", "insert", "update", "edit", "move", "rm", "done", "append",
            "retarget", "split", "merge", "node",
        ],
    ),
    ("documents", &["new", "mv", "meta"]),
    ("session", &["shell"]),
    ("sync & serve", &["sync", "mcp"]),
    (
        "admin",
        &[
            "rebuild-index",
            "gc",
            "doctor",
            "config",
            "embed",
            "version",
        ],
    ),
];

/// The catalog (no command / `--help` / `help`).
pub fn render_catalog(cli: &Cli) -> Result<i32> {
    let (io, style, prog) = (cli.io, &cli.style, &cli.prog);
    io.out(&style.wordmark("Open Markdown Graph Base"));
    io.out(&style.rule());
    io.out("");
    io.out(&format!(
        "  {} {prog} {} <command> {}",
        style.dim("usage:"),
        style.dim("[--json|--jsonl|--ids] [-C dir] [--repo slug]"),
        style.dim("[args]")
    ));
    io.out("");
    for (title, names) in GROUPS {
        io.out(&format!("  {}", style.bold(title)));
        for name in names.iter() {
            let Some(c) = COMMANDS.iter().find(|c| c.name == *name) else {
                continue;
            };
            let mut names = vec![c.name];
            names.extend(c.aliases.iter().copied());
            let joined = names.join(", ");
            io.out(&format!(
                "    {}{}",
                style.accent(&format!("{joined:<22}")),
                style.dim(c.summary)
            ));
        }
        io.out("");
    }
    io.out(&format!(
        "  {} {prog} <command> --help {}",
        style.dim("run"),
        style.dim("for details")
    ));
    Ok(EXIT_OK)
}

/// One command's card.
pub struct HelpSpec {
    pub name: &'static str,
    pub summary: String,
    pub usage: Vec<String>,
    pub options: Vec<(String, String)>,
    pub notes: Vec<String>,
}

/// Render a card: `name — summary`, the usage line(s), aligned options with
/// `-h, --help` last, the notes after an empty line.
pub fn render_card(cli: &Cli, spec: &HelpSpec) -> Result<i32> {
    let (io, style, prog) = (cli.io, &cli.style, &cli.prog);
    io.out(&format!("  {} — {}", style.bold(spec.name), spec.summary));
    for (i, u) in spec.usage.iter().enumerate() {
        let label = if i == 0 { "usage:" } else { "      " };
        io.out(&format!("  {} {prog} {u}", style.dim(label)));
    }
    let mut options: Vec<(String, String)> = spec.options.clone();
    options.push(("-h, --help".to_owned(), "show this help".to_owned()));
    let width = options
        .iter()
        .map(|(f, _)| f.chars().count())
        .max()
        .unwrap_or(0);
    io.out(&format!("  {}", style.dim("options:")));
    for (flag, desc) in &options {
        io.out(&format!(
            "    {}  {desc}",
            style.accent(&format!("{flag:<width$}"))
        ));
    }
    if !spec.notes.is_empty() {
        io.out("");
        for n in &spec.notes {
            io.out(&format!("  {n}"));
        }
    }
    Ok(EXIT_OK)
}

/// The card of `name` (a command name, not an alias), or the catalog for `help`.
pub fn render_help_for(cli: &Cli, name: &str) -> Result<i32> {
    let Some(command) = resolve(name) else {
        return render_catalog(cli);
    };
    let canonical = command.name;
    match card(canonical, &cli.prog) {
        Some(spec) => {
            let code = render_card(cli, &spec)?;
            if canonical == "query" {
                for line in QUERY_EXAMPLES {
                    cli.io.out(line);
                }
            }
            Ok(code)
        }
        None => render_catalog(cli),
    }
}

/// `--help` as the first residual argument (prepended by the dispatcher when
/// the global flag was given) → the card.
pub fn wants_help(args: &[String]) -> bool {
    args.first().is_some_and(|a| a == "--help")
}

const QUERY_EXAMPLES: &[&str] = &[
    "  e.g. query 'docs { _nodes count { _kind == \"md:task\" } >= 2 }'",
    "       query 'nodes { select items: _blocks { _type == \"list_item\" } where _kind == \"md:section\" }'",
    "       query 'docs { select _title, open where _nodes { ^open: _value where _kind == \"md:task\" and not checked } }'",
    "       query 'docs { select owner_id, owner: ^nodes single { _kind == \"person\" and id == ^owner_id } }'   # ^docs/^nodes/^blocks/^links: the repository (the root row) from inside a row; 0^docs from any depth; ^_id / 0^_id = the repository id",
    "       query 'docs count { layer == \"canon\" }'   # scalar; also <target> exists/none/first/single { … } at the top level",
    "       query 'docs { _nodes none { _kind == \"md:task\" and not checked } }'   # none = zero rows (≡ not … exists; \"every\" = none over the complement)",
    "       query 'docs { era is not null and (layer == \"canon\" or layer == \"working\") }'   # and / or / not are the connectives (&& || ! accepted); x is y / x is not y = identity, x is null = absent",
    "       query 'docs { type == \"substance\" and not verified }'   # sugar: a block without a consumer is collect; a leading predicate drops `where` (bare names still project — filter a bare field with `is x`); after a follow destination too: follow _children { depth 2 } is its block",
    "       query 'docs { select subject, process: ^docs[slug == ^subject]._path where type == \"lab-note\" }'   # x[p] = first match or absent; x[p]! = exactly one, required; x[n] = positional; _title! = the value or a loud error; a select item may use the items to its left",
    "       query 'docs { select _title, $depth where _path == \"/timeline/review.md\" follow refs(before), refs(after) }'   # refs(field): the live documents a property's references name (either path form or a d_ id; dangling dropped) — a receiver, a source or a follow destination",
    "       query 'docs { select _title, next: ^docs { ^_path in list(before) } where type == \"milestone\" }'   # paths are /-rooted on the surface (_path == \"/x.md\"; inputs accept both forms), so a property's reference compares with ^_path directly",
    "       query 'docs { type == \"practitioner\" order by era desc limit 2 offset 1 }'   # limit/offset bound the set (after order/distinct, before the consumer)",
    "       query 'docs { select fm: entries(_frontmatter) { k: $key, v: $it } where _path == \"/x.md\" }'   # a record as a collection ($key/$it); also entries(_data), entries(_attrs), entries(_inline)",
    "       query 'docs { select _path values where layer == \"canon\" }'   # `values`: bare values, no {_id,_path} hits (one item only)",
    "       query 'docs { select _title, tags: _tags { $it values where $it != \"draft\" } }'   # $it = the current item (here: each tag); _tags = authored tags ∪ #hashtags, bare `tags` the authored key alone",
    "       query 'docs { from _nodes where _kind == \"md:task\" }'   # `from E` inside a body re-projects the rows (→ nodes)",
    "       query 'docs { text(\"philosophers stone\") and layer == \"canon\" }'   # full-text prune",
    "       query 'blocks { select s: semantic(\"the great work\") where semantic(\"the great work\") > 0.6 }'  # embedding score (needs a provider)",
    "       query 'docs { type == \"practitioner\" order by era desc }'   # order by <expr> [asc|desc]",
    "       query 'blocks { select t: _text, d: $depth, s: $stop where _id == \"b_x\" follow _children }'   # recursive walk ($depth/$stop metadata)",
    "       query 'nodes { _name == \"Overview\" follow _subsections { depth 3 } }'   # follow [distinct] <dest> [{ where … frontier … depth n }] — a brace after any destination is that destination's block (identity is $key: project $key: <expr> to rekey a walk)",
    "       query 'docs { select p: _doc._path, d: $depth, s: $stop where _path == \"/index.md\" follow _out_links { from _dst } }'   # citation graph (cyclic-safe: $stop=cycle)",
    "       query 'blocks { _type == \"list_item\" and $leaf follow _children }'   # $leaf/$depth/$stop filter the walk result post-walk",
    "       query 'links { select src: _doc_id, to: _dst_path where _predicate == \"depends_on\" }'   # the links target: _predicate/_provenance/_dst_kind + _doc_id/_dst_path/_uri",
];

fn s(x: &str) -> String {
    x.to_owned()
}

fn opts(rows: &[(&str, &str)]) -> Vec<(String, String)> {
    rows.iter().map(|(f, d)| (s(f), s(d))).collect()
}

const ACTOR: (&str, &str) = ("--actor <s>", "commit actor (default human:$USER)");

/// Every command's card, the reference's strings verbatim.
#[allow(clippy::too_many_lines)]
pub fn card(name: &'static str, prog: &str) -> Option<HelpSpec> {
    let spec = |summary: String,
                usage: Vec<String>,
                options: Vec<(String, String)>,
                notes: Vec<String>| HelpSpec {
        name,
        summary,
        usage,
        options,
        notes,
    };
    Some(match name {
        "init" => spec(
            format!(
                "Create an omgbase workspace (.omgbase/ + database) in <dir> (default cwd). Ingests nothing — run `{prog} source add .` next"
            ),
            vec![s(
                "init [<dir>] [--yes] [--embedder <cmd|url> | --no-embedder]",
            )],
            opts(&[
                (
                    "-y, --yes",
                    "accept the prompts (.gitignore entry, embedder offer) non-interactively",
                ),
                (
                    "--embedder <cmd|url>",
                    "set the embedding provider verbatim (optional; enables semantic search)",
                ),
                ("--no-embedder", "skip the embedder offer entirely"),
            ]),
            vec![],
        ),
        "source" => spec(
            s(
                "Where a repo's bytes come from (a filesystem directory today; git/S3/… via adapters later)",
            ),
            vec![s("source <add|list|attach|detach|rm> …")],
            opts(&[
                (
                    "add <dir> [--repo <slug>] [--name <n>] [-y] [--no-history]",
                    "point a repo at a directory: creates the repo (named after the dir unless --repo) + runs the initial sync (-y skips the consent prompt; --no-history creates it with history capture off — omg history enable turns it on later)",
                ),
                ("list", "list sources and which repos they feed"),
                (
                    "attach <name> [--repo <slug>]",
                    "attach an existing source to a repo",
                ),
                (
                    "detach <name> [--repo <slug>]",
                    "detach a source from a repo",
                ),
                ("rm <name>", "delete a source (and its attachments)"),
            ]),
            vec![],
        ),
        "repos" => spec(
            s(
                "List the repos in this workspace: slug, root path (from its fs source), doc/block counts",
            ),
            vec![s("repos [--ids|--json|--jsonl]")],
            opts(&[
                ("--ids", "slugs only, one per line"),
                (
                    "--json",
                    "the `repos` tool's result: `{ repos: [{ slug, hasSource }] }` (counts are `status --json`)",
                ),
            ]),
            vec![],
        ),
        "status" => spec(
            s(
                "Where am I: the active repo, doc/block/commit counts, sync convergence, watcher, embed queue",
            ),
            vec![s("status [--repo <slug>] [--json]")],
            opts(&[(
                "--json",
                "the repos_status result, plus `sync` (the sync_status result), `watcher` (live|none) and `embedQueue` (stale embeddable blocks)",
            )]),
            vec![],
        ),
        "ls" => spec(
            s(
                "List live documents: path, block count, last-commit time (always the complete listing)",
            ),
            vec![s("ls [<glob>] [--ids|--json|--jsonl]")],
            opts(&[
                (
                    "<glob>",
                    "path filter; `*` matches any run of characters (`notes/*.md`)",
                ),
                ("--ids", "paths only, one per line (pipe fuel)"),
            ]),
            vec![],
        ),
        "outline" => spec(
            s(
                "A document's outline with block ids inline (frozen wire format) — the orientation view",
            ),
            vec![s("outline <doc|path> [--depth <n>] [--skeleton]")],
            opts(&[
                ("--depth <n>", "limit heading depth"),
                ("--skeleton", "structure only, no text"),
            ]),
            vec![],
        ),
        "cat" => spec(
            s(
                "Content bytes of a node — exact raw bytes by default, pipe-clean (`show` is the metadata card)",
            ),
            vec![s(
                "cat <node…|-> [--resolution raw|text|outline|skeleton|full]",
            )],
            vec![
                (
                    s("<node…>"),
                    s(
                        "one or more refs: a block id (`b_…`), a doc id (`d_…`), a node id (`n_…`), or a doc path (`/notes/x.md`; the leading `/` is optional)",
                    ),
                ),
                (
                    s("-"),
                    format!(
                        "read refs from stdin, one per line (`{prog} q … --ids | {prog} cat -`)"
                    ),
                ),
                (
                    s("--resolution <r>"),
                    s(
                        "block refs only: raw (default: exact bytes) | text | outline | skeleton | full; a document is always its exact bytes (warns if given)",
                    ),
                ),
            ],
            vec![],
        ),
        "show" => spec(
            s(
                "Metadata card for a node: attrs, placement, open links, last change (`cat` is the bytes)",
            ),
            vec![s("show <node…|-> [--include history]")],
            vec![
                (
                    s("<node…>"),
                    s(
                        "one or more refs: a block id (`b_…`), a doc id (`d_…`), a node id (`n_…`), or a doc path (`/notes/x.md`; the leading `/` is optional)",
                    ),
                ),
                (
                    s("-"),
                    format!(
                        "read refs from stdin, one per line (`{prog} q … --ids | {prog} show -`)"
                    ),
                ),
                (
                    s("--include <list>"),
                    s("comma-separated extras; `history` adds the block's last 5 changes"),
                ),
            ],
            vec![],
        ),
        "find" => spec(
            s(
                "Resolve a name/title/concept to ranked hits — full-text, fused with the embedding index when a provider is configured",
            ),
            vec![s(
                "find <text> [-n <N>] [-1] [-v] [--docs] [--where <predicate>] [--no-semantic]",
            )],
            vec![
                (s("-n <N>"), s("max hits (default 10)")),
                (
                    s("--docs"),
                    s(
                        "one hit per document, its best passage (which notes are about <text>; a duplicate check before creating one)",
                    ),
                ),
                (
                    s("--where <predicate>"),
                    s(
                        "search only the documents an OQX predicate holds for, as in `docs { where … }` (e.g. --where 'layer == \"canon\"')",
                    ),
                ),
                (
                    s("-1"),
                    format!(
                        "print only the top hit's id (`{prog} cat $({prog} find \"risks\" -1)`)"
                    ),
                ),
                (s("-v, --verbose"), s("print per-hit evidence")),
                (
                    s("--no-semantic"),
                    s("full-text only; skip the embedding provider even if one is configured"),
                ),
            ],
            vec![],
        ),
        "query" => spec(
            s(
                "Composable OQX query: [select …] from <docs|blocks|nodes|links> [where …] [follow …] [order by …] [limit N] (alias: q)",
            ),
            vec![
                s("query <source> [-n <N>] [--cursor <c>] [--bare] [--ids|--json|--jsonl]"),
                s("query -f <file|-> [-n <N>] [--cursor <c>] [--bare]"),
            ],
            vec![
                (
                    s("<source>"),
                    s("the OQX query text (quote it); `from` may be omitted inside blocks"),
                ),
                (
                    s("-f <file|->"),
                    s("read the query from a file, or stdin with `-`"),
                ),
                (s("-n <N>"), s("page size")),
                (s("--cursor <c>"), s("continue a truncated result")),
                (
                    s("--bare"),
                    s(
                        "hits as the projection only — no automatic _id/_path columns (needs a `select`; `values` is the bare-values form)",
                    ),
                ),
                (
                    s("--ids"),
                    format!("bare ids, one per line — pipe fuel (`… --ids | {prog} cat -`)"),
                ),
            ],
            vec![
                format!(
                    "semantic ranking: `order by semantic(\"phrase\") desc` or `where semantic(\"phrase\") > 0.6` (needs embedding.provider; see `{prog} embed --help`)."
                ),
                s(
                    "full syntax: the examples below, the MCP `query_syntax` tool, and docs/query-language.md.",
                ),
                s(
                    "names: an engine field is `_`-prefixed (_id _path _title _tags _updated_at _type _text _doc …); a bare name is an authored key (title, tags, layer); `$it` is the row itself.",
                ),
                s("examples:"),
            ],
        ),
        "run" => spec(
            s(
                "Evaluate the ```omg fence (an OQX query) at a locator — or the first fence in a document, or a view a document declares — and print its results",
            ),
            vec![s("run <locator|path|path#view> [--ids|--json|--jsonl]")],
            opts(&[
                (
                    "<locator|path>",
                    "a fence block's locator, or a document whose first ```omg fence is run",
                ),
                (
                    "<path>#<view>",
                    "a view the document declares with a ```oqx view #<view> fence: its query is run",
                ),
            ]),
            vec![s(
                "Strictly read-and-print: an ```omg fence stays inert in the corpus, a view is produced when asked for; nothing is written.",
            )],
        ),
        "log" => spec(
            s("What changed: one digest per commit, newest first"),
            vec![s(
                "log [--since <24h|7d|ISO>] [--cursor <n> [--epoch <ep>]] [--origin api|observed] [-n <N>]",
            )],
            opts(&[
                (
                    "--since <t>",
                    "only commits after a relative age (24h, 7d) or an ISO timestamp",
                ),
                (
                    "--cursor <n>",
                    "continue from a feed sequence number (the `cursor` of a previous page)",
                ),
                (
                    "--epoch <ep>",
                    "the epoch the cursor belongs to (a page's `epoch`; default: the repo's current one)",
                ),
                (
                    "--origin <o>",
                    "api (agent/CLI writes) | observed (file edits picked up by sync)",
                ),
                ("-n <N>", "max commits"),
            ]),
            vec![],
        ),
        "hist" => spec(
            s("A block's change biography: every commit that touched it"),
            vec![s("hist <node> [-n <N>]")],
            opts(&[("-n <N>", "max changes")]),
            vec![],
        ),
        "diff" => spec(
            s("Unified diff of a document between two revisions (default: previous → current)"),
            vec![s("diff <doc> [--from <rev>] [--to <rev>] [--blocks]")],
            opts(&[
                (
                    "--from <rev>",
                    "older revision id (default: the one before --to)",
                ),
                ("--to <rev>", "newer revision id (default: current)"),
                (
                    "--blocks",
                    "block-grain: which blocks were added, removed or changed (the `docs_diff` tool)",
                ),
            ]),
            vec![],
        ),
        "history" => spec(
            s(
                "History capture (enable/disable/purge per repository; native or git provider) and retention: plan what the policy would archive, export it to a segment, attach/detach/list segments",
            ),
            vec![
                s(
                    "history enable [--best-effort] [--provider native|git] [--branch <b>] [--cadence every|<ms>]",
                ),
                s("history disable"),
                s("history purge [--before <ts>]"),
                s("history checkpoint"),
                s(
                    "history remote set --url <url> [--name <remote>] [--branch <b>] [--push off|on-checkpoint|periodic] [--fetch off|periodic|webhook]",
                ),
                s("history remote unset | status"),
                s("history push"),
                s("history fetch"),
                s("history remote resolve <path> --ours|--theirs"),
                s("history remote reconcile --rebase|--merge|--adopt|--fork"),
                s("history plan [--before <ts>] [--policy <json|@file>]"),
                s(
                    "history export [--prune] [--dest <dir>] [--before <ts>] [--policy <json|@file>] [--dry-run]",
                ),
                s("history attach <file|dir>"),
                s("history detach <segment_id|path>"),
                s("history list"),
            ],
            opts(&[
                (
                    "enable",
                    "turn capture on for the repository: one baseline commit (origin import) records every live document's current head, a coverage interval opens, every later write is captured; idempotent",
                ),
                (
                    "disable",
                    "turn capture off: the coverage interval closes, later writes record no history (the feed still does); what was captured stays readable; idempotent",
                ),
                (
                    "--best-effort",
                    "(enable) do not require capture: a writer without the history module may still write (default: such a writer is refused — writer_requires)",
                ),
                (
                    "--provider <p>",
                    "(enable) who keeps the history: native (the store's own tables, captured in every commit — the default) or git (a bare repository at .omgbase/git, committed from the rows by the checkpoint worker); one provider per repository — switch with disable, then enable --provider",
                ),
                (
                    "--branch <b>",
                    "(enable --provider git) the branch the commits go on (default omgbase)",
                ),
                (
                    "--cadence <c>",
                    "(enable --provider git) every: one commit per feed row (default); <ms>: the rows pending when the worker runs fold into one commit",
                ),
                (
                    "checkpoint",
                    "(git provider) run the checkpoint worker once: the feed rows since the branch tip become commits; prints { committed, from_seq, to_seq, tip, rescanned }",
                ),
                (
                    "remote set",
                    "(git provider) bind a remote: its URL (never with credentials — git resolves access through the host), the remote branch (default: the local one), when to push (off — the default; on-checkpoint — after every checkpoint that committed; periodic — on every freshness sweep) and when to fetch (off; periodic — on every sweep; webhook — reserved: an external caller runs history fetch)",
                ),
                (
                    "remote unset",
                    "(git provider) forget the remote, its tracking refs and its alerts",
                ),
                (
                    "remote status",
                    "(git provider) local refs only, no network: { remote, branch, local_tip, remote_tip, pushed_through, state: in-sync|ahead|behind|diverged|unknown }",
                ),
                (
                    "push",
                    "(git provider) push the branch and the ids ref — never --force; a rejected push raises git_remote_diverged and exits 1 (run fetch to merge, then push again)",
                ),
                (
                    "fetch",
                    "(git provider) fetch the remote branch: fast-forward (the remote's changes enter the vault as external edits), a tree-level three-way merge when both sides moved (one merge commit), conflicts kept as <stem>.remote-<sha>.md beside yours with git_merge_conflict raised, or git_remote_diverged when the remote was rewritten (push and fetch pause)",
                ),
                (
                    "remote resolve",
                    "(git provider) settle one conflict: --ours keeps your bytes, --theirs takes the remote's; the sidecar leaves; the merge commit is written when none remains",
                ),
                (
                    "remote reconcile",
                    "(git provider; only while git_remote_diverged or git_remote_forked is active) --rebase replays your unpushed checkpoints onto the new remote head (trailers preserved, the ids ref rebased alongside); --merge one merge commit keeping both histories; --adopt the remote's head becomes truth (its tree into the vault, your edits kept beside as <stem>.local-<sha>.md, your old tip on refs/omgbase/backup/<ts>); --fork pushes your branch as <branch>-omgbase-<ts> for a human to merge with git",
                ),
                (
                    "purge",
                    "delete the repository's captured history — every commit, or with --before those before an instant (a live head's revision stays while capture is on); the recorder's id holds are released; the history tables are dropped when no repository is enabled and nothing is left; on a git-provider repository the bare repository and the worker's cursor are removed",
                ),
                (
                    "plan",
                    "per document: revisions kept / to archive and the bytes only they reach; the policy in effect",
                ),
                (
                    "export",
                    "write ONE new segment file (default dest .omgbase/archives/) holding the archived revisions' bodies; --prune then squashes the store and records the segment",
                ),
                (
                    "attach <path>",
                    "record a segment file (or every segment of a directory that belongs to this repo) so reads at its revisions work again",
                ),
                (
                    "detach <ref>",
                    "forget a segment by id or path (its revisions stay listed; reading one is revision_archived)",
                ),
                (
                    "list",
                    "the repo's segments: commit range, revisions, bytes, state (attached, missing, pending, detached, stale)",
                ),
                (
                    "--before <ts>",
                    "(plan/export/purge) only revisions committed before this RFC 3339 instant are candidates",
                ),
                (
                    "--policy <p>",
                    "a JSON object (or @file) merged over the effective history.retention settings for this run",
                ),
                (
                    "--prune",
                    "(export) after the segment is durable: NULL the archived bodies, drop their change rows, sweep, record",
                ),
                ("--dest <dir>", "(export) where the segment file goes"),
                ("--dry-run", "(export) the plan, nothing written"),
            ]),
            vec![
                s(
                    "policy keys: keep_days, ladder [{ after_days, keep: \"one per day|week|month|year\" }], per_doc_max, keep_origins, overrides [{ glob, … }]",
                ),
                format!("e.g. {prog} history export --prune --policy '{{\"keep_days\":90}}'"),
            ],
        ),
        "links" => spec(
            s("Open links touching a node, grouped by predicate (both directions by default)"),
            vec![s("links <node> [--in|--out] [--pred <p,p>] [--blocks]")],
            opts(&[
                ("--in", "incoming links only (backlinks)"),
                ("--out", "outgoing links only"),
                ("--pred <p,p>", "keep only these predicates"),
                ("--blocks", "block-grain links (default: doc-grain)"),
            ]),
            vec![],
        ),
        "apply" => spec(
            s(
                "Apply a changeset — `{ effects: [...] }`, the intentional writes (create/insert/set/unset/move/remove/split/merge/retarget) planned and committed as one transaction — the primitive every other mutator expands to",
            ),
            vec![s(
                "apply [-f <changeset.json|->] [--reason <s>] [--actor <s>] [--dry-run]",
            )],
            opts(&[
                (
                    "-f <file|->",
                    "changeset JSON from a file or stdin (default: stdin)",
                ),
                ("--reason <s>", "commit reason recorded in history"),
                ACTOR,
                (
                    "--dry-run",
                    "plan only: render the diff, commit nothing (--json prints the Plan for `execute`)",
                ),
            ]),
            vec![],
        ),
        "execute" => spec(
            s(
                "Commit exactly a frozen Plan (what `apply -f <effects> --dry-run --json` printed) — one transaction, one commit; stale_plan if a document moved on",
            ),
            vec![s(
                "execute (-f <plan.json> | -) [--reason <s>] [--actor <s>]",
            )],
            opts(&[
                ("-f <file|->", "the Plan JSON from a file or stdin"),
                ("-", "the Plan JSON from stdin"),
                ("--reason <s>", "commit reason recorded in history"),
                ACTOR,
            ]),
            vec![],
        ),
        "insert" => spec(
            s("Insert markdown as new block(s) under a parent block or heading"),
            vec![s(
                "insert <to> (-m <markdown> | -f <file> | -) [--at end|start|before <id>|after <id>] [--expect <parent_children_hash>] [--actor <s>] [--dry-run]",
            )],
            opts(&[
                (
                    "<to>",
                    "parent block id, or a heading block id to append into its section",
                ),
                ("-m <markdown>", "content inline"),
                ("-f <file>", "content from a file"),
                ("-", "content from stdin"),
                (
                    "--at <pos>",
                    "end (default) | start | before <id> | after <id>",
                ),
                (
                    "--expect <hash>",
                    "destination CAS: fail with stale_expectation unless the parent's direct child ids (joined by \",\", sha256 hex) still hash to this",
                ),
                ACTOR,
            ]),
            vec![],
        ),
        "update" => spec(
            s(
                "Replace a block's markdown (b_… target), or reconcile a whole document from complete new bytes (doc id/path)",
            ),
            vec![s(
                "update <block|doc> (-m <markdown> | -f <file> | -) [--expect <hash>] [--reason <s>] [--actor <s>] [--dry-run]",
            )],
            opts(&[
                ("-m <markdown>", "content inline"),
                ("-f <file>", "content from a file"),
                ("-", "content from stdin"),
                (
                    "--dry-run",
                    "(doc) print the reconciliation plan — identity effects + summary — and commit nothing",
                ),
                (
                    "--expect <hash>",
                    "(block) fail with stale_expectation unless the block's hash still matches",
                ),
                ("--reason <s>", "commit reason recorded in history"),
                ACTOR,
            ]),
            vec![],
        ),
        "edit" => spec(
            s(
                "Open a block's markdown in $EDITOR and write it back with compare-and-swap pinned to what you saw",
            ),
            vec![s("edit <block> [--actor <s>] [--dry-run]")],
            opts(&[ACTOR]),
            vec![],
        ),
        "move" => spec(
            s("Move block(s) under a new parent, identity preserved"),
            vec![s(
                "move <blocks…|-> --to <parent> [--at end|start|before <id>|after <id>] [--expect <parent_children_hash>] [--actor <s>] [--dry-run]",
            )],
            opts(&[
                (
                    "<blocks…>",
                    "block ids; `-` reads them from stdin, one per line",
                ),
                ("--to <parent>", "destination parent block"),
                (
                    "--at <pos>",
                    "end (default) | start | before <id> | after <id>",
                ),
                (
                    "--expect <hash>",
                    "destination CAS: fail with stale_expectation unless the destination's direct child ids (joined by \",\", sha256 hex) still hash to this",
                ),
                ACTOR,
            ]),
            vec![],
        ),
        "rm" => spec(
            s(
                "Remove block(s) (the resurrection pool catches regret), or delete a whole document with --doc",
            ),
            vec![
                s("rm <blocks…|-> [--actor <s>] [--dry-run]"),
                s("rm --doc <doc> [--actor <s>] [--dry-run]"),
            ],
            opts(&[
                (
                    "<blocks…>",
                    "block ids; `-` reads them from stdin, one per line",
                ),
                (
                    "--doc <doc>",
                    "delete a whole document (id or path) — always explicit",
                ),
                ACTOR,
            ]),
            vec![],
        ),
        "done" => spec(
            s("Check (or uncheck) task blocks"),
            vec![s("done <blocks…|-> [--undo] [--actor <s>] [--dry-run]")],
            vec![
                (
                    s("<blocks…>"),
                    format!(
                        "task block ids; `-` reads them from stdin (`{prog} q … --ids | {prog} done -`)"
                    ),
                ),
                (s("--undo"), s("uncheck instead")),
                (s(ACTOR.0), s(ACTOR.1)),
            ],
            vec![],
        ),
        "append" => spec(
            s("Append markdown into a block: a heading's section or a container's children"),
            vec![s(
                "append <block> (-m <markdown> | -f <file> | -) [--actor <s>] [--dry-run]",
            )],
            opts(&[
                (
                    "<block>",
                    "a heading (its section receives the content) or a container — list, item, quote, table (its children do)",
                ),
                ("-m <markdown>", "content inline"),
                ("-f <file>", "content from a file"),
                ("-", "content from stdin"),
                ACTOR,
            ]),
            vec![],
        ),
        "retarget" => spec(
            s(
                "Rewrite every link that points at <from> to point at <to> — plan-by-default, --apply commits",
            ),
            vec![s(
                "retarget <from> <to> [--scope <glob>] [--apply] [--actor <s>] [--dry-run]",
            )],
            opts(&[
                (
                    "--scope <glob>",
                    "only rewrite links in documents matching the path glob",
                ),
                (
                    "--apply",
                    "commit the rewrite (default: print the plan only)",
                ),
                ACTOR,
            ]),
            vec![],
        ),
        "node" => spec(
            s(
                "Edit a projected node's editable properties surgically (a link's target, a task's checked, …)",
            ),
            vec![
                s("node set <nodeId> <prop> <value> [--actor <s>] [--dry-run]"),
                s("node props <nodeId>"),
            ],
            opts(&[
                (
                    "set",
                    "rewrite one property; the adapter maps it back onto the source block",
                ),
                (
                    "props",
                    "list which properties of this node's kind are editable",
                ),
                ACTOR,
            ]),
            vec![],
        ),
        "split" => spec(
            s("Split a block at character offset(s) into sibling blocks"),
            vec![s("split <block> --at <n[,n…]> [--actor <s>] [--dry-run]")],
            opts(&[
                (
                    "--at <n[,n…]>",
                    "character offset(s) within the block's markdown",
                ),
                ACTOR,
            ]),
            vec![],
        ),
        "merge" => spec(
            s("Merge adjacent blocks into the first (the first block's identity survives)"),
            vec![s("merge <blocks…|-> [--sep <s>] [--actor <s>] [--dry-run]")],
            opts(&[
                (
                    "<blocks…>",
                    "two or more adjacent block ids; `-` reads them from stdin",
                ),
                ("--sep <s>", "separator placed between the merged texts"),
                ACTOR,
            ]),
            vec![],
        ),
        "new" => spec(
            s("Create a document at <path> from complete file bytes (frontmatter included)"),
            vec![s(
                "new <path> (-m <markdown> | -f <file> | -) [--actor <s>] [--dry-run]",
            )],
            opts(&[
                ("-m <markdown>", "content inline"),
                ("-f <file>", "content from a file"),
                ("-", "content from stdin"),
                ACTOR,
            ]),
            vec![],
        ),
        "mv" => spec(
            s(
                "Rename/move a document to a new path; its identity and history are preserved and inbound links follow it",
            ),
            vec![s(
                "mv <doc> <new-path> [--no-retarget] [--actor <s>] [--dry-run]",
            )],
            opts(&[
                (
                    "--no-retarget",
                    "leave the inbound links as written (they dangle; fix later with retarget)",
                ),
                ACTOR,
            ]),
            vec![],
        ),
        "meta" => spec(
            s("Surgical frontmatter patch: set/unset keys without touching the body"),
            vec![s(
                "meta <doc> [--set k=v]… [--set-json k=<json>]… [--unset k]… [--actor <s>] [--dry-run]",
            )],
            opts(&[
                ("--set k=v", "set a string value (repeatable)"),
                (
                    "--set-json k=<json>",
                    "set a typed value from JSON (repeatable)",
                ),
                ("--unset k", "remove a key (repeatable)"),
                ACTOR,
            ]),
            vec![],
        ),
        "shell" => spec(
            s(
                "A persistent session: one open workspace across commands, and results become typed bindings (@1/@_/@name)",
            ),
            vec![s("shell [--prompt <str>] [--server <cmd|url>]")],
            opts(&[
                (
                    "--prompt <str>",
                    "emit <str> before reading each piped line so a driver (e.g. recital) can sync on it; also $OMG_SHELL_PROMPT (--prompt wins)",
                ),
                (
                    "--server <cmd|url>",
                    "run every line against a remote engine over MCP",
                ),
            ]),
            vec![s(
                "Interactive on a TTY (type `?` for binding help, `exit` to leave); a script runner when stdin is piped (one command per line).",
            )],
        ),
        "sync" => spec(
            s(
                "Reconcile a repo with its filesystem source (one-shot by default; the explicit form of the freshness sweep every read runs)",
            ),
            vec![
                s("sync [--watch]"),
                s("sync --server <cmd|url> [-H \"Name: value\"]… [--root <dir>] [--out]"),
            ],
            opts(&[
                ("--watch", "stay live and reconcile edits as they land"),
                (
                    "--server <cmd|url>",
                    "mirror a local directory into a remote engine over MCP: an http(s) url connects over Streamable HTTP; anything else is spawned as a stdio MCP server command",
                ),
                (
                    "-H \"Name: value\"",
                    "(--server url only) extra HTTP header, repeatable",
                ),
                (
                    "--root <dir>",
                    "(--server) the directory to mirror (default cwd)",
                ),
                (
                    "--out",
                    "(--server) also export engine-authored changes back to disk",
                ),
            ]),
            vec![],
        ),
        "mcp" => spec(
            s(
                "Serve the MCP tool surface on stdio for an MCP host (Claude Code, Cursor, …); the host owns the process lifetime",
            ),
            vec![s(
                "mcp [-C <workspace-dir>] [--repo <slug>] [--no-watch] [--tools full|minimal]",
            )],
            opts(&[
                (
                    "-C <dir>",
                    "the workspace to serve — a directory at or below one containing .omgbase/ (the host rarely starts you inside it)",
                ),
                (
                    "--repo <slug>",
                    "which repo, when the workspace has several",
                ),
                (
                    "--no-watch",
                    "don't run the in-process file watcher (it is auto-off when another live watcher holds the lease)",
                ),
                (
                    "--tools <profile>",
                    "the catalog profile to serve: full (default — every tool) or minimal (eleven tools: query, query_syntax, docs_read, docs_tree, blocks_resolve, docs_resolve, changes_since, plan, execute, apply, version); overrides the mcp.tools setting",
                ),
            ]),
            vec![format!(
                "host config: {{\"command\": \"{prog}\", \"args\": [\"mcp\", \"-C\", \"/path/to/notes\"]}}"
            )],
        ),
        "rebuild-index" => spec(
            s(
                "Rebuild derived tables from the authoritative docs/blocks (safe any time; never touches content or history)",
            ),
            vec![s(
                "rebuild-index [--sections|--edges|--fts|--block-changes|--all]",
            )],
            opts(&[
                ("--sections", "section spans"),
                ("--edges", "the link graph"),
                ("--fts", "the full-text index"),
                ("--block-changes", "the per-block change log"),
                ("--all", "everything (default)"),
            ]),
            vec![],
        ),
        "gc" => spec(
            s(
                "Mark-and-sweep unreferenced blobs and tree nodes, the `same` disposition rows a pre-14.2 store wrote, and (store 17.0) the id claims older than identity.claims_retain_days that name no row and the change-feed rows past feed.retain_days / feed.retain_entries (refuses unless gc.enabled is set in repo settings)",
            ),
            vec![s("gc [--dry-run] [--vacuum]")],
            opts(&[
                (
                    "--dry-run",
                    "report what would be swept, sweep nothing (allowed even when gc is disabled)",
                ),
                (
                    "--vacuum",
                    "after the sweep, VACUUM the database to return its free pages to the filesystem (`doctor --size` shows how many)",
                ),
            ]),
            vec![],
        ),
        "doctor" => spec(
            s(
                "Invariant sweep: FTS rows vs live leaf blocks, head present, bytes reproducible, capture complete, active alerts, SQLite integrity — exit 1 on any failure (CI-able)",
            ),
            vec![s("doctor [--json]"), s("doctor --size [--json]")],
            opts(&[
                (
                    "--size",
                    "instead of the checks: what the database is made of — bytes and rows per category (content, identity, recovery, history, search, sync — the change feed under sync) and table, the file's pages, the feed's position, what VACUUM would reclaim, advice",
                ),
                (
                    "--json",
                    "`{ ok, checks: [{ name, ok, detail }] }`; with --size `{ file, categories, same_dispositions, id_claims, archived, feed, capabilities, advice }`",
                ),
            ]),
            vec![],
        ),
        "config" => spec(
            s(
                "Read/write settings — one schema at two layers: workspace defaults, overridable per repo",
            ),
            vec![
                s("config [list]"),
                s("config get <key>"),
                s("config set <key> <value>"),
            ],
            opts(&[
                (
                    "list",
                    "show the effective settings (default); at repo scope, overrides are marked",
                ),
                (
                    "get <key>",
                    "print one effective value (dotted path, e.g. embedding.provider)",
                ),
                (
                    "set <key> <value>",
                    "write a value at the selected layer (true/false/null/numbers are typed)",
                ),
                ("--repo <slug>", "target a repo's layer"),
                (
                    "--repo \"\"",
                    "target the workspace layer (what every repo inherits)",
                ),
            ]),
            vec![format!(
                "e.g. {prog} config set embedding.provider omgbase-embedder --repo \"\""
            )],
        ),
        "embed" => spec(
            s(
                "Semantic indexing: switch it on or off per repository, report the provider + what is queued, or drain the queue to embed now",
            ),
            vec![
                s("embed [status]"),
                s("embed enable [--provider <command|url>]"),
                s("embed disable"),
                s("embed drain [--verbose] [--prune]"),
            ],
            opts(&[
                (
                    "status",
                    "(default) provider, model, and how many blocks/docs are embeddable but not yet embedded",
                ),
                (
                    "enable",
                    "switch semantic indexing on for the repository (needs a provider: --provider sets embedding.provider at the workspace layer); idempotent",
                ),
                (
                    "disable",
                    "switch it off: semantic() and the drain refuse until enable; the provider setting and the vectors stay; idempotent",
                ),
                (
                    "--provider <p>",
                    "(enable) the embedder command or http(s) URL to configure first",
                ),
                (
                    "drain",
                    "embed the queued blocks now — status alone makes no progress",
                ),
                ("-v, --verbose", "(drain) per-batch progress"),
                (
                    "--prune",
                    "(drain) afterwards delete vectors left by other models (e.g. after switching models)",
                ),
            ]),
            vec![format!(
                "needs embedding.provider (`{prog} config set embedding.provider omgbase-embedder --repo \"\"`, or `{prog} embed enable --provider omgbase-embedder`); without one, semantic search is simply off."
            )],
        ),
        "version" => spec(
            s(
                "Which engine and which versions: the binary, its components, the specs it implements, the schema, MCP protocol, runtime, build",
            ),
            vec![s("version [--json]")],
            opts(&[("--json", "the `version` tool result verbatim")]),
            vec![s(
                "with --server, the remote engine's answer (typescript or rust)",
            )],
        ),
        _ => return None,
    })
}
