// Tier-3 pushdown planner (ADR-013). Reduces the row set a query scans by
// translating its pushable top-level `where` conjuncts into ONE SQL statement
// against the store, then handing the produced rows (+ the untranslatable
// residual) back to the in-memory engine to finish. Correctness is guaranteed by
// the residual fallback — anything `translate.ts` declines stays in-memory — and
// verified by the differential conformance suite (planned == in-memory).
//
// This is deliberately conservative: only simple top-level target scans (no
// `follow`, no source re-projection) with at least one pushable scalar conjunct
// are planned; everything else declines to a full in-memory run. One more
// decline keeps the planned path invisible (spec/surface §1 decline (c)): a
// pushed conjunct that empties the scan would also hide an OQX eval error a
// residual conjunct raises in memory (`path == "x" && path == "nope.md"` was
// `[]` planned, `filter_invalid` in memory), so when any residual conjunct could
// raise — a function or method call, a `single` block, a `^`-escaped name, or a
// bare reserved docs basename — the WHOLE query runs unplanned.

import type { Query, Expr, Where, OpNode, Subquery, Follow, QueryPlanner, Plan, DataContext } from "@omgbase/oqx";
import { ROWS_ROOT, isRegexOp, partitionPushable, residualQuery } from "@omgbase/oqx";
import type { Store } from "../core/store/store.js";
import { makeStoreContext, tagRows, type StoreContextOptions } from "./context.js";
import { translatePredicate, type Target, type TranslateCtx } from "./sql/translate.js";
import { ALIAS, COLS, FROM, ORDER, guards } from "./sql/scan.js";
import { REACH_THROUGH, ROOTS, TARGETS, isTargetRelationOf } from "./root-row.js";
import { FENCE_KINDS } from "../graph/views.js";
import { fenceNameSets, fenceNamesSql, readsViewName, type FenceNames } from "./views.js";

// The root collection a query scans, if it is a bare `docs|blocks|nodes|links`
// source at the root scope (else null — not a pushable shape; a nested `^docs`
// is a block's receiver, never the query's source). `revisions` (4.7) is a root
// the planner never plans — it is not a `Target` here — so a revisions scan
// always runs in memory.
export function rootTarget(source: Expr): Target | null {
  if (source.kind === "ident" && TARGETS.has(source.name)) return source.name as Target;
  return null;
}

// ---- the residual walk (decline (c)) -----------------------------------------

/**
 * True when evaluating `where` in memory could raise an OQX error the pushed
 * conjuncts might hide by emptying the scan. The walk is generic over the whole
 * residual tree — every `Where` node, every nested block (its `from`, `where`,
 * `select`, `order by`, `follow`, `limit`/`offset`) and every `Expr` — and flags:
 *
 *   • any `call` node (a function or method: unknown name, bad regex, wrong target…)
 *   • any nested block whose consumer is `single` (raises on 0 or >1 rows)
 *   • any `^`-escaped name: an `outer` reference or a `^name:` lift
 *   • a bare root name (`docs blocks nodes links revisions`, root-row.ts) read
 *     as a property: as an `ident` at any depth (since 5.0 a bare root name is
 *     never a relation — the relations are `_blocks`, `_nodes`, `_revisions`),
 *     or as `<head>.<name>` (`_doc.blocks`, `_block.nodes`: the loud error of a
 *     bare target name on the reached row)
 *
 * A residual made only of comparisons, logical operators, `in`/ranges, `!`,
 * literals, bindings and plain reads (including exists/none/count/collect/first
 * blocks of the same) cannot raise, so the pushed conjuncts are kept.
 */
export function residualMayRaise(where: Where | null, target: Target): boolean {
  return where !== null && whereMayRaise(where, target, true);
}

function whereMayRaise(w: Where, target: Target, root: boolean): boolean {
  switch (w.kind) {
    case "and": case "or": return w.parts.some((p) => whereMayRaise(p, target, root));
    case "not": return whereMayRaise(w.expr, target, root);
    case "scalar": return exprMayRaise(w.expr, target, root);
    case "op": return opMayRaise(w, target, root);
  }
}

function opMayRaise(op: OpNode, target: Target, root: boolean): boolean {
  if (op.op === "single") return true;
  return exprMayRaise(op.receiver, target, root) || subMayRaise(op.sub, target);
}

// Inside a block the rows are a different scope (a relation's rows); `root` is
// false there, so a bare root name raises whatever the target.
function subMayRaise(s: Subquery, target: Target): boolean {
  if (s.from.some((e) => exprMayRaise(e, target, false))) return true;
  if (s.where && whereMayRaise(s.where, target, false)) return true;
  for (const item of s.select) {
    if (item.kind === "field") {
      if (item.lift > 0 || exprMayRaise(item.expr, target, false)) return true;
    } else if (opMayRaise(item.op, target, false)) return true;
  }
  if (s.orderBy?.some((o) => exprMayRaise(o.expr, target, false))) return true;
  if (s.frontier && exprMayRaise(s.frontier, target, false)) return true;
  if (s.follow && followMayRaise(s.follow, target)) return true;
  // A grouped block (oqx 0.24) evaluates its keys, `having` and its aggregates
  // (`sum` over a string raises) per group.
  if (s.groupBy?.keys.some((k) => exprMayRaise(k.expr, target, false))) return true;
  if (s.having && whereMayRaise(s.having, target, false)) return true;
  // A flattened block (oqx 0.25) evaluates each `flatten` expression per row.
  if (s.flatten.some((f) => exprMayRaise(f.expr, target, false))) return true;
  if (s.limit && exprMayRaise(s.limit, target, false)) return true;
  if (s.offset && exprMayRaise(s.offset, target, false)) return true;
  return false;
}

// A destination is a relation Expr read in the frontier row's scope, or a
// destination block (an OpNode) whose receiver, body, `frontier` and `depth`
// are its own (oqx 0.20).
function followMayRaise(f: Follow, target: Target): boolean {
  return f.destinations.some((d) => (d.kind === "op" ? opMayRaise(d, target, false) : exprMayRaise(d, target, false)));
}

function exprMayRaise(e: Expr, target: Target, root: boolean): boolean {
  switch (e.kind) {
    case "call": return true;
    case "outer": return true;
    case "ident":
      return ROOTS.has(e.name) && (!root || !isTargetRelationOf(target, e.name));
    case "member":
      if (ROOTS.has(e.name) && !(e.recv.kind === "ident" && isTargetRelationOf(REACH_THROUGH[e.recv.name], e.name))) return true;
      return exprMayRaise(e.recv, target, root);
    case "unary": return exprMayRaise(e.expr, target, root);
    // `x!` raises when absent; a value-position directive may `single`-fail or
    // read anything its block reads.
    case "required": return true;
    // `x?` (oqx 0.30) is total — it never raises itself, only through what it wraps.
    case "present": return exprMayRaise(e.expr, target, root);
    // `@x` (oqx 0.31) asks the data context's resolver, and raises when the
    // context offers none: never pushed down.
    case "deref": return true;
    // `x["name"]` (oqx 0.32) reads a member or picks a row by the context's
    // identity, decided by the receiver's value at run time: never pushed down.
    case "lookup": return true;
    case "op": return opMayRaise(e, target, root);
    // A regex operator (oqx 0.22) is a `matches` call: an invalid pattern
    // raises, exactly as the call would.
    case "binary":
      return isRegexOp(e.op) || exprMayRaise(e.left, target, root) || exprMayRaise(e.right, target, root);
    case "logical": case "in":
      return exprMayRaise(e.left, target, root) || exprMayRaise(e.right, target, root);
    case "range":
      return (e.lo !== null && exprMayRaise(e.lo, target, root)) || (e.hi !== null && exprMayRaise(e.hi, target, root));
    // A list expression (oqx 0.20) or list literal (0.35) is never pushed down;
    // it raises iff an element does.
    case "tuple": case "list": return e.items.some((x) => exprMayRaise(x, target, root));
    // A template literal (oqx 0.21) is never pushed down; interpolating a list or
    // a record is an eval error only the data decides, so with any interpolation
    // it may raise.
    case "template": return e.parts.some((p) => typeof p !== "string");
    case "lit": case "binding": return false;
  }
}

// ---- the planner -------------------------------------------------------------

export class SQLiteQueryPlanner implements QueryPlanner {
  constructor(private store: Store, private repoId: string, private ctxOpts: StoreContextOptions = {}) {}

  plan(query: Query, params: readonly unknown[]): Plan | null {
    // Only simple top-level scans: no follow, no `from E` re-projection, no
    // `group by` (oqx 0.24), no `flatten` (oqx 0.25). A grouped or flattened
    // query is declined whole: its `where` conjuncts could be pushed (the fan-out
    // and the grouping happen after them, so the residual would flatten and
    // group the produced rows correctly), but a pushed conjunct that empties the
    // scan would hide an eval error a `flatten` expression, an aggregate or
    // `having` raises in memory (`x!`, `sum` over a string) — decline (c)
    // extended to the post-where clauses. SQL pushdown of either is a later round.
    if (query.follow || query.from.length > 0 || query.groupBy || query.flatten.length > 0) return null;
    const target = rootTarget(query.source);
    if (!target) return null;

    // Named fences (spec/surface §1.6; decline (d)): a bare name some document
    // declares as a named fence is answered by that fence — a view's query
    // result, any other fence's block — merged with the authored values,
    // never by the properties table alone; and a view read may raise, which a
    // pushed conjunct that empties the scan would hide. A query that reads
    // such a name anywhere (or the `_views` / `_fences` handle) runs
    // unplanned; the in-memory path merges the fences.
    if (this.readsView(query)) return null;

    const ctx: TranslateCtx = { target, self: ALIAS[target].self, doc: ALIAS[target].doc, params };
    const { pushed, residual } = partitionPushable(query.where, (e) => translatePredicate(e, ctx) !== null);
    if (pushed.length === 0) return null; // nothing to push — let the engine do it all
    if (residualMayRaise(residual, target)) return null; // decline (c): run unplanned

    const frags = pushed.map((e) => translatePredicate(e, ctx)!);
    const g = guards(target, this.repoId);
    const whereSql = [g.sql, ...frags.map((f) => `(${f.sql})`)].join(" AND ");
    const sqlParams = [...g.params, ...frags.flatMap((f) => f.params)];
    const sql = `SELECT ${COLS[target]} FROM ${FROM[target]} WHERE ${whereSql} ORDER BY ${ORDER[target]}`;
    const rows = tagRows(this.store.db.prepare(sql).all(...sqlParams) as Record<string, unknown>[], target);

    // The residual scans ROWS_ROOT; give it a store context that resolves those
    // produced rows (relations/intrinsics/domain fns still hit the store).
    const context: DataContext = makeStoreContext(this.store, this.repoId, { ...this.ctxOpts, rowsRoot: { name: ROWS_ROOT, rows } });
    return { rows: () => rows, residual: residualQuery(query, residual), context };
  }

  // The declared fence names are the run's (`ctxOpts.views`, shared with the
  // context); a planner made without a run reads them itself, once.
  private names: FenceNames | null = null;
  private readsView(query: Query): boolean {
    const shared = this.ctxOpts.views;
    let names = shared ? shared.names : this.names;
    if (names === null) {
      const g = guards("nodes", this.repoId);
      names = fenceNameSets(this.store.db.prepare(fenceNamesSql(FROM.nodes, g.sql)).all(...g.params, ...FENCE_KINDS) as { name: string; kind: string; attrs: string | null }[]);
      if (shared) shared.names = names;
      else this.names = names;
    }
    // A name only data fences declare is a property (§1.6 "Data fences"): the
    // planner stands aside for the names a fence answers at read time alone.
    return readsViewName(query, names.contributing);
  }
}
