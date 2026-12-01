// Pushdown analysis helpers shared by planner adapters (tier 3). The unit of
// pushdown here is the top-level `where` conjunction: an adapter classifies each
// AND-conjunct as pushable (translatable into its native query) or residual
// (must be evaluated in-memory afterward). Whatever it pushes reduces the rows it
// produces; the residual Query re-runs over those rows in the in-memory engine,
// which preserves correctness even for partial pushdown.
//
// Deliberately conservative: only positive scalar leaves are pushable. Consumer
// ops (exists/count/collect), negation, and disjunction stay residual — an
// adapter that wants to push those can special-case them itself.
//
// Because a bare identifier resolves against the current row ONLY (it never
// climbs to an enclosing scope or a named root), an `ident` in a top-level
// `where` is unambiguously a column of the scanned rows and is safe to push. An
// `outer` (`^name`) reference is not a row column and stays residual, and so is
// the `$it` intrinsic (the row itself, not one of its columns) — adapters
// gate idents on their known column set, which never includes it.

import type { Query, Where, Expr } from "./ast.ts";
import { visit } from "./walk.ts";

/** The synthetic root name the residual query scans — the rows a plan produced. */
export const ROWS_ROOT = "__oqx_rows__";

/** Split a top-level where into pushable scalar conjuncts and a residual tree. */
export function partitionPushable(
  where: Where | null,
  canPush: (e: Expr) => boolean,
): { pushed: Expr[]; residual: Where | null } {
  if (!where) return { pushed: [], residual: null };
  const parts = where.kind === "and" ? where.parts : [where];
  const pushed: Expr[] = [];
  const rest: Where[] = [];
  for (const p of parts) {
    if (p.kind === "scalar" && canPush(p.expr)) pushed.push(p.expr);
    else rest.push(p);
  }
  if (pushed.length === 0) return { pushed, residual: where }; // nothing pushed: the where itself, span and all
  const residual: Where | null = rest.length === 0 ? null : rest.length === 1 ? rest[0]! : { kind: "and", span: [0, 0], parts: rest };
  return { pushed, residual };
}

/** Rebuild a query to run in-memory over a plan's produced rows: scan the rows
 * root, drop pushed top-level `from`/predicates, keep projection/order/consumer. */
export function residualQuery(query: Query, residualWhere: Where | null): Query {
  return { ...query, source: { kind: "ident", span: [0, 0], name: ROWS_ROOT }, from: [], where: residualWhere };
}

/** Whether a query holds a dereference (`@x`, SEMANTICS §26) anywhere — its
 * source, any clause, any nested block. A planner must DECLINE such a query
 * (return `null` from `plan`): what an address means belongs to the data
 * context the in-memory engine runs under, which a plan's residual context does
 * not carry, so only the full in-memory fallback answers it. */
export function hasDeref(query: Query): boolean {
  let found = false;
  visit(query, { enter(node) { if (node.kind === "deref") found = true; return !found; } });
  return found;
}

/** Whether a query holds a key lookup (`x["name"]`, SEMANTICS §27) anywhere. A
 * planner must DECLINE such a query (return `null` from `plan`): what the key
 * refers to is decided by the receiver's value at run time — a member of one
 * object, or the row of a collection known by that `$key` — and a row's
 * identity belongs to the data context the in-memory engine runs under, which a
 * plan's residual context does not carry. */
export function hasLookup(query: Query): boolean {
  let found = false;
  visit(query, { enter(node) { if (node.kind === "lookup") found = true; return !found; } });
  return found;
}

/** A literal or binding — a value known without a row context. */
export function isConst(e: Expr): boolean {
  return e.kind === "lit" || e.kind === "binding";
}

/** Evaluate a constant expression against the query bindings. */
export function constValue(e: Expr, params: readonly unknown[]): unknown {
  if (e.kind === "lit") return e.value;
  if (e.kind === "binding") return params[e.index];
  throw new Error("constValue: not a constant expression");
}

/** Recognize `field == const` / `const == field` (a bare identifier is always a
 * column of the current row — see the module note). */
export function asEquality(e: Expr): { field: string; value: Expr } | null {
  if (e.kind !== "binary" || e.op !== "==") return null;
  if (e.left.kind === "ident" && isConst(e.right)) return { field: e.left.name, value: e.right };
  if (e.right.kind === "ident" && isConst(e.left)) return { field: e.right.name, value: e.left };
  return null;
}
