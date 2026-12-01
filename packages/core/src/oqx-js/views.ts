// Named views at the query surface (spec/surface §1.6, 6.9). A document
// declares a view with a fence whose info string is `oqx view #<name>`
// (spec/graph §2.1: the `md:view` node, `name` the view's name, `value` the
// query source). Reading the name on that document's row runs the query — in
// the SAME run and the SAME store context as the reader, in memory — and the
// result is the value. Nothing is stored: a view nobody reads costs nothing,
// and the only thing remembered is a value already produced in THIS run (the
// store does not change under a query).
//
// This module is the state one run shares — the set of declared names (read
// once, the pushdown planner and the store indexes stand aside for them), the
// stack of views being evaluated (cycles, the nesting bound), the values
// produced so far — and the static test the planner applies. The evaluation
// itself is the context's (`context.ts`), where a row read happens.

import type { Query } from "@omgbase/oqx";
import { visit } from "@omgbase/oqx";
import { FilterInvalid } from "../core/filter-invalid.js";

/** The handle that reads a document's views alone (§1.2): `_views.<name>`, `entries(_views)`. */
export const VIEWS_HANDLE = "_views";

/** The handle that reads a document's data (§1.2, 6.13): the authored values merged with its views — `_data.<name>`, `entries(_data)`. */
export const DATA_HANDLE = "_data";

/** The whole `_data` of a row as a method (§1.2, 6.13). The handle the context
 * hands out is a marker — `_data.<name>` is one read, of that name's views
 * alone — and a marker cannot tell when it is observed whole, so the runner
 * rewrites every `_data` that is NOT the receiver of a `.name` or a string
 * key (`entries(_data)`, a projected `_data`, `_data != null`, `_data { … }`)
 * to `<row>.__oqx_data_record()` (run.ts) and the context answers the call
 * with the record: every authored key and every view, produced there. */
export const DATA_RECORD_METHOD = "__oqx_data_record";

/** The handle that reads a document's named fences as blocks (§1.2, §1.6): `_named_blocks.<name>`, `entries(_named_blocks)` — a view's fence included, never evaluated. */
export const NAMED_BLOCKS_HANDLE = "_named_blocks";

/** The statement that lists the names any live document of a repository
 * declares as a named fence — a view included (spec/graph §2.1: the `md:view`
 * and `md:named_fence` nodes), served by `idx_nodes_kind`. `from` and `guard`
 * are the nodes scan's (sql/scan.ts); the parameters are the guard's, then
 * `FENCE_KINDS`. */
export function fenceNamesSql(from: string, guard: string): string {
  return `SELECT DISTINCT n.name AS name FROM ${from} WHERE ${guard} AND n.kind IN (?, ?) ORDER BY name`;
}

/** How many views may be under evaluation at once: a view reading a view reading a view … (§1.6). */
export const VIEW_DEPTH_LIMIT = 8;

/** One view under evaluation: its `md:view` node id (identity), its label
 * (`/path.md#name`, for messages) and the longest chain of views evaluated
 * beneath it so far (labels, nearest first). */
export interface ViewFrame {
  id: string;
  label: string;
  below: readonly string[];
}

/** A value produced in this run, with the longest chain of views its
 * evaluation nested (its own label first) — so a remembered value answers the
 * nesting bound exactly as a fresh evaluation would, whatever was read first. */
export interface ViewValue {
  value: unknown;
  chain: readonly string[];
}

/** What one query run shares about views. */
export interface ViewRuntime {
  /** The names any live document of the repository declares as a named fence — views and every other named fence; null until first asked. */
  names: ReadonlySet<string> | null;
  /** The views being evaluated, outermost first. */
  stack: ViewFrame[];
  /** The values produced in this run, by `md:view` node id. */
  values: Map<string, ViewValue>;
  /** A view's source as the query the engine runs: parsed, checked and rewritten exactly as a top-level query is (run.ts). */
  prepare(source: string): Query;
}

export function newViewRuntime(prepare: (source: string) => Query): ViewRuntime {
  return { names: null, stack: [], values: new Map(), prepare };
}

/**
 * A refusal about the SHAPE of the view graph — a cycle, the nesting bound —
 * as opposed to a view whose own query failed. It names the whole chain, so
 * the views it passes through on the way out do not wrap it again.
 */
export class ViewRefusal extends FilterInvalid {}

/** `circular view: /a.md#x -> /b.md#y -> /a.md#x` — the chain from the view's first evaluation to the read that closes it. */
export function circularViewMessage(chain: readonly string[]): string {
  return `circular view: ${chain.join(" -> ")}`;
}

/** `views nest deeper than 8: /a.md#v1 -> … -> /a.md#v9` — the chain that would be under evaluation. */
export function viewDepthMessage(chain: readonly string[]): string {
  return `views nest deeper than ${VIEW_DEPTH_LIMIT}: ${chain.join(" -> ")}`;
}

/** `view /a.md#x: <the inner message>` — a view whose query did not parse, or raised. */
export function viewErrorMessage(label: string, inner: string): string {
  return `view ${label}: ${inner}`;
}

/**
 * Does the query read a name a named fence may answer — the `_views` or
 * `_named_blocks` handle, or any declared fence name (a view's or any other
 * named fence's), as a bare name, a `^` name, a member or a string key
 * (`leads`, `^leads`, `_doc.leads`, `_data.leads`, `$it["open-leads"]`) — or,
 * in a repository that declares any named fence, the WHOLE `_data` handle
 * (`entries(_data)`, a projected `_data`), which holds its document's views
 * (6.13)? Judged over every name in the tree, at any depth and whatever row it
 * is read from: conservative (a block attribute that happens to share a
 * fence's name counts; a fence that is not a view counts for the whole
 * `_data`), never wrong. The pushdown planner declines such a query whole
 * (planner.ts): the properties table cannot answer a named fence, and a view
 * read may raise.
 */
export function readsViewName(q: Query, names: ReadonlySet<string>): boolean {
  let found = false;
  // `_data` read WHOLE (`entries(_data)`, a projected `_data`, `_data != null`)
  // holds every view of its document (6.13): every `_data` that is not the
  // receiver of a `.name` or a string key. Counted, since the traversal meets
  // a handle and the member over it as two nodes.
  let handles = 0;
  let keyed = 0;
  const isData = (n: { kind: string; name?: string }): boolean =>
    (n.kind === "ident" || n.kind === "outer" || n.kind === "member") && n.name === DATA_HANDLE;
  visit(q, {
    enter(node) {
      if (found) return;
      // The whole `_data` as the runner rewrote it (run.ts).
      if (node.kind === "call" && node.name === DATA_RECORD_METHOD) { handles++; return; }
      // A string key (`$it["open-leads"]`, `_views["open-leads"]`, `_named_blocks["open-items"]`; oqx 0.32) names a member as `.name` does.
      if (node.kind !== "ident" && node.kind !== "outer" && node.kind !== "member" && node.kind !== "lookup") return;
      if (node.name === VIEWS_HANDLE || node.name === NAMED_BLOCKS_HANDLE || names.has(node.name)) found = true;
      if (node.kind !== "lookup" && node.name === DATA_HANDLE) handles++;
      if ((node.kind === "member" || node.kind === "lookup") && isData(node.recv)) keyed++;
    },
  });
  return found || (names.size > 0 && handles > keyed);
}
