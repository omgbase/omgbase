// The harness's own vocabulary: tasks and their checks (tasks/*.json), the
// scripted "solution" a task carries for the dry run and the tests, the
// per-run metrics and the transcript events. Everything the Anthropic SDK
// already types (messages, tools, usage) is used from the SDK, not redefined.

/**
 * A profile name: an omgbase catalog profile as passed to `omg mcp --tools <profile>`
 * (`full`, `minimal`), or `fs` — the filesystem baseline, generic file tools over the
 * same vault with no omgbase at all. Kept open so a new catalog profile needs no code change.
 */
export type Profile = string;

/** The filesystem baseline: `FsServer` (src/fs-server.ts) instead of `omg mcp`; the checks still run through omgbase. */
export const FS_PROFILE = "fs";

export function isFsProfile(profile: Profile): boolean {
  return profile === FS_PROFILE;
}

/**
 * The tools that only read: the `full` catalog's readers (plus `plan`, which writes
 * nothing) and the `fs` profile's `list_files`/`read_file`/`grep`. Everything else is a
 * write — `write_file`, `edit_file`, `move_file`, `delete_file` included.
 */
export const READ_TOOLS: ReadonlySet<string> = new Set([
  "docs_outline", "docs_read", "docs_read_many", "blocks_read", "nodes_block_read", "blocks_read_many",
  "docs_tree", "docs_list", "query_syntax", "query", "graph", "blocks_search", "blocks_resolve", "docs_resolve",
  "plan", "links_stale", "blocks_history", "docs_diff", "docs_diff_unified", "docs_read_at", "docs_history",
  "changes_since", "repos_status", "sync_status", "repos", "version",
  "list_files", "read_file", "grep",
]);

export function isWriteTool(name: string): boolean {
  return !READ_TOOLS.has(name);
}

// ---- checks ----------------------------------------------------------------------

/**
 * `query`: run the OQX `query` through the `query` tool. With `hits`, the result must
 * have exactly that many hits, in order, and hit i must carry every key of `hits[i]`
 * with a deep-equal value (the envelope keys `_id`/`_path` are ignored unless named).
 * With `count`, the result's `count` must equal it (use a `… count { … }` query).
 * Queries speak surface 5.0: an engine attribute is `_`-prefixed (`_path`, `_kind`,
 * `_type`), an authored frontmatter key or `attrs` key is bare (`verified`, `checked`).
 */
export interface QueryCheck {
  kind: "query";
  query: string;
  hits?: Record<string, unknown>[];
  count?: number;
}

/** `read`: `docs_read { _path }` → the `_raw` bytes must equal `equals` and/or match every `matches` regex and none of `not_matches` (JavaScript regexes, flags "s"). (The check's own `path` member is the harness's role name, not the tool argument.) */
export interface ReadCheck {
  kind: "read";
  path: string;
  equals?: string;
  matches?: string[];
  not_matches?: string[];
}

/**
 * `unchanged`: the document's bytes equal the fixture file and no `api`-origin commit
 * touched it (the no-op and the contradiction). Under the `fs` profile nothing is
 * `api`-origin — the sweep's commits are observed — so the second half is vacuous
 * there and the bytes comparison carries the check.
 */
export interface UnchangedCheck {
  kind: "unchanged";
  path: string;
}

/** `final_text`: the model's last assistant text must match the regex (flags "is"). */
export interface FinalTextCheck {
  kind: "final_text";
  matches: string;
}

/**
 * `answer`: a retrieval task ends with an ANSWER, not a write. The prompt's closing
 * sentence (`ANSWER_BLOCK_SENTENCE`) asks for a fenced code block tagged `answer`
 * listing ONLY the matching note paths, one per line; `paths` is scored against
 * that block and nothing else — the exact set (or the exact sequence when
 * `ordered`), a leading slash optional on the model's side, so `practitioners/x.md`
 * and `/practitioners/x.md` are one path. Text outside the block is free: a decoy
 * may be discussed, explained, excluded — it fails only when it is IN the block. A
 * missing block fails with a clear message. `must_mention` is an optional check over
 * the WHOLE text for the non-path facts (a count, a heading name, an order of
 * titles): an entry is a case-insensitive substring (a `/…`-rooted path entry matches
 * either path form), or a regex when written `/…/` (flags "is" — so `/a[\s\S]*b/`
 * asserts order). At least one of `paths` / `must_mention` is required.
 *
 * `mode` is "strict" (default: the block) or "lenient" — for a run recorded BEFORE
 * the block sentence existed (`meta.answer_block !== true`), whose prompts asked for
 * prose and whose verdict was `must_mention`: a check WITH `must_mention` is judged by
 * it alone; a check without one needs every expected path somewhere in the text
 * (either form), extra paths are not penalized, and `ordered` is judged on first
 * occurrences. `pnpm bench rescore` sets it; a task file never does.
 */
export interface AnswerCheck {
  kind: "answer";
  paths?: string[];
  ordered?: boolean;
  mode?: "strict" | "lenient";
  must_mention?: string[];
}

/** The sentence every retrieval task with `paths` ends its prompt with (the tests pin it). */
export const ANSWER_BLOCK_SENTENCE =
  "End your reply with a fenced code block tagged `answer` that lists ONLY the matching note paths, one per line (repository-root form, e.g. `/projects/x/y.md`), in the order asked; put explanations before the block, never inside it.";

export type Check = QueryCheck | ReadCheck | UnchangedCheck | FinalTextCheck | AnswerCheck;

/** The capabilities a task may require; a profile that lacks one skips the task instead of failing it. */
export const REQUIREMENTS: readonly string[] = ["semantic"];

// ---- hooks ------------------------------------------------------------------------

/**
 * The stale-plan hook: append `append` to the workspace file at `path` (repo-relative)
 * once, right after the model's first `plan` call returns — or, when the model never
 * plans and goes straight to a write, right before that first write call — so the
 * document moves on disk between the model's preview and its commit.
 */
export interface DiskEditHook {
  kind: "disk_edit";
  on: "after_first_plan";
  /** also fire before the first write when no `plan` preceded it (default true) */
  also_before_first_write?: boolean;
  path: string;
  append: string;
}

export type Hook = DiskEditHook;

// ---- the scripted solution ---------------------------------------------------------

/**
 * One scripted tool call. Any value inside `args` may be `{ "$result": i }` (the
 * parsed result of step i) or `{ "$result": i, "$get": "a.b" }` (a member of it —
 * a hit's id is `hits.0._id`, surface 5.0). `expect_error` names the error code
 * the step is expected to fail with.
 */
export interface SolutionStep {
  tool: string;
  args: Record<string, unknown>;
  expect_error?: string;
}

export interface Solution {
  steps: SolutionStep[];
  /** the final assistant text the scripted model ends with */
  final_text: string;
}

// ---- tasks -----------------------------------------------------------------------------

export interface Task {
  id: string;
  /** what the model is asked to do — identical across profiles */
  prompt: string;
  /** the corpus the workspace is built from: `alchemy` (default) or `timeline` (src/workspace.ts `CORPORA`) */
  corpus?: string;
  /**
   * capabilities the task needs from an omgbase profile (`semantic`: an embedding
   * provider — the bench's `--embedder`); without them the cell is reported as
   * skipped, not failed. The `fs` profile never needs one (grep is the comparison).
   */
  requires?: string[];
  /** every check must pass — through omgbase, under every profile */
  checks: Check[];
  /**
   * a pure-retrieval task: after the loop the vault's bytes must equal the corpus
   * file for file (nothing added, removed or edited) and no `api`-origin commit may
   * exist anywhere — the agent must not have written.
   */
  unchanged_all?: boolean;
  hook?: Hook;
  /** the oracle for the omgbase profiles: a scripted call sequence in `minimal`'s tools that reaches the end state (dry run + tests) */
  solution: Solution;
  /** the oracle for the `fs` profile: the same end state reached with the seven file tools (`read_file`/`edit_file`/…) */
  solution_fs: Solution;
  /** the end state equals the fresh workspace, so the negative control is skipped (the no-op) */
  trivial_on_fresh?: boolean;
  notes?: string;
}

// ---- metrics -----------------------------------------------------------------------------

/** The four usage counters, kept apart because they bill apart: uncached input (1×), cache reads (0.1×), cache writes (1.25×), output. */
export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
}

export interface RunMetrics extends TokenUsage {
  task: string;
  /** the corpus the cell ran on (`alchemy` | `timeline`) */
  corpus: string;
  profile: Profile;
  run: number;
  model: string;
  /** set when the cell did not run because the profile lacks a capability the task requires (`needs --embedder`); the run is neither passed nor failed */
  skipped?: string;
  /** model requests (assistant turns) */
  turns: number;
  tool_calls: number;
  calls_by_tool: Record<string, number>;
  /** calls whose result was an error envelope or a JSON-RPC error */
  failed_calls: number;
  failed_by_code: Record<string, number>;
  plan_calls: number;
  execute_calls: number;
  write_calls: number;
  /** did a `plan` precede the first write? null when nothing was written */
  plan_before_write: boolean | null;
  /** the run's cost in US dollars at list price (`src/pricing.ts`); absent for a model the table does not price */
  cost_usd?: number;
  wall_ms: number;
  hit_turn_cap: boolean;
  hook_fired: boolean;
  passed: boolean;
  check_failures: string[];
  final_text: string;
  /** the transcript file, relative to the results directory */
  transcript: string;
  error?: string;
}

// ---- transcript events ---------------------------------------------------------------------

export type TranscriptEvent =
  | { type: "start"; t: string; task: string; profile: Profile; run: number; model: string; system: string; prompt: string; tools: string[] }
  | { type: "assistant"; t: string; turn: number; stop_reason: string | null; content: unknown; usage: TokenUsage; model?: string }
  | { type: "tool_call"; t: string; turn: number; id: string; tool: string; args: unknown }
  | { type: "tool_result"; t: string; turn: number; id: string; tool: string; ok: boolean; error_code?: string; ms: number; result: unknown }
  | { type: "hook"; t: string; turn: number; hook: Hook; when: "after_plan" | "before_write" }
  /** `fs` only: the freshness sweep (`omg sync`) that observed the agent's disk writes before the checks */
  | { type: "sync"; t: string; scanned: number; ingested: string[]; deleted: string[]; conflicted: string[] }
  | { type: "end"; t: string; turns: number; hit_turn_cap: boolean; final_text: string }
  | { type: "check"; t: string; passed: boolean; failures: string[] }
  /** the cell did not run: the profile lacks a capability the task requires */
  | { type: "skip"; t: string; task: string; profile: Profile; run: number; reason: string }
  | { type: "error"; t: string; message: string };
