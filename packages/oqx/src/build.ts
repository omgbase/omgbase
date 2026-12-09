// Builders for AST nodes a tool constructs itself (spec/oqx/AST.md §7). Every
// node they make carries the empty span `[0, 0]` — "not from source" — and the
// materialized defaults (`distinct: false`, `limit: null`, …), so a hand-built
// tree has the same shape as a parsed one and prints with `print`.

import type {
  ReductionName, BinaryOp, Consumer, CountCmp, Expr, Flatten, Follow, FollowDestination, GroupBy, GroupKey, LogicalOp, OpNode, OrderSpec,
  Query, SelectItem, Span, Subquery, TemplatePart, UnaryOp, Where,
} from "./ast.ts";

/** A fresh empty span (never shared: spans are mutable tuples). */
export const span = (): Span => [0, 0];

export const lit = (value: string | number | boolean | null): Expr => ({ kind: "lit", span: span(), value });
export const ident = (name: string): Expr => ({ kind: "ident", span: span(), name });
export const outer = (levels: number, name: string): Expr => ({ kind: "outer", span: span(), levels, name });
export const binding = (index: number): Expr => ({ kind: "binding", span: span(), index });
export const member = (recv: Expr, name: string): Expr => ({ kind: "member", span: span(), recv, name });
/** `recv["name"]` — the key lookup (SEMANTICS §27): the member `name` of one object, or the row of a collection whose `$key` is `name`. */
export const lookup = (recv: Expr, name: string): Expr => ({ kind: "lookup", span: span(), recv, name });
/** `a.b.c` from a dotted path. */
export const path = (first: string, ...rest: string[]): Expr => rest.reduce<Expr>((e, n) => member(e, n), ident(first));
export const call = (recv: Expr | null, name: string, args: Expr[] = []): Expr => ({ kind: "call", span: span(), recv, name, args });
export const unary = (op: UnaryOp, expr: Expr): Expr => ({ kind: "unary", span: span(), op, expr });
/** `expr!` — the required value (SEMANTICS §5b). */
export const required = (expr: Expr): Expr => ({ kind: "required", span: span(), expr });
/** `expr?` — the present value (SEMANTICS §5c). */
export const present = (expr: Expr): Expr => ({ kind: "present", span: span(), expr });
/** `@expr` — the dereference (SEMANTICS §26): the host resolves the operand's value. */
export const deref = (expr: Expr): Expr => ({ kind: "deref", span: span(), expr });
export const binary = (op: BinaryOp, left: Expr, right: Expr): Expr => ({ kind: "binary", span: span(), op, left, right });
export const logical = (op: LogicalOp, left: Expr, right: Expr): Expr => ({ kind: "logical", span: span(), op, left, right });
export const inOp = (left: Expr, right: Expr): Expr => ({ kind: "in", span: span(), left, right });
export const range = (lo: Expr | null, hi: Expr | null, exclusiveEnd = false): Expr => ({ kind: "range", span: span(), lo, hi, exclusiveEnd });
/** `(e1, e2, …)` / `(e,)` — a list expression of one or more expressions (SEMANTICS §3b). */
export const tuple = (items: Expr[]): Expr => ({ kind: "tuple", span: span(), items });
/** `[e1, e2, …]` — a list literal of zero or more expressions (SEMANTICS §3c). */
export const list = (items: Expr[]): Expr => ({ kind: "list", span: span(), items });
/** `` `text ${expr} …` `` — a template literal (SEMANTICS §7b); `parts` alternates
 * text, expression, text, … (odd length, text first and last). */
export const template = (parts: TemplatePart[]): Expr => ({ kind: "template", span: span(), parts });
/** `name(collection)` — a reduction (SEMANTICS §24). Since 0.29 an ordinary
 * `call` of one argument: there is no `aggregate` node, no null arg and no
 * `distinct` flag (dedupe with the collection's own `select distinct`). */
export const reduction = (name: ReductionName, arg: Expr): Expr => ({ kind: "call", span: span(), recv: null, name, args: [arg] })
/** @deprecated 0.29 renamed this to {@link reduction}; a reduction needs its collection. */
export const aggregate = reduction;

export const scalar = (expr: Expr): Where => ({ kind: "scalar", span: span(), expr });
export const and = (parts: Where[]): Where => ({ kind: "and", span: span(), parts });
export const or = (parts: Where[]): Where => ({ kind: "or", span: span(), parts });
export const not = (expr: Where): Where => ({ kind: "not", span: span(), expr });

export const field = (name: string, expr: Expr, lift = 0): SelectItem => ({ kind: "field", span: span(), name, expr, lift });
export const collect = (name: string, op: OpNode): SelectItem => ({ kind: "collect", span: span(), name, op });
export const order = (expr: Expr, desc = false): OrderSpec => ({ kind: "order", span: span(), expr, desc });
/** One `group by` key, `name: expr`. */
export const key = (name: string, expr: Expr): GroupKey => ({ kind: "key", span: span(), name, expr });
/** `flatten <expr> as <name>` (SEMANTICS §25); a written block is the `collect` op over the value (`op(recv, "collect", sub)`). */
export const flatten = (expr: Expr, name: string): Flatten => ({ kind: "flatten", span: span(), expr, name });
/** `group by <keys>` (SEMANTICS §24). */
export const groupBy = (keys: GroupKey[]): GroupBy => ({ kind: "groupBy", span: span(), keys });

/** A block body; every clause defaults to empty/absent. */
export function subquery(parts: Partial<Omit<Subquery, "kind" | "span">> = {}): Subquery {
  return {
    kind: "subquery", span: span(),
    from: [], where: null, select: [], orderBy: null, follow: null, frontier: null, depth: null, flatten: [], groupBy: null, having: null,
    values: false, limit: null, offset: null,
    ...parts,
  };
}

/** `<receiver> <op> [distinct] { sub } [<relop> N]`. */
export function op(
  receiver: Expr, consumer: Consumer, sub: Subquery = subquery(),
  opts: { distinct?: boolean; countCmp?: CountCmp | null } = {},
): OpNode {
  return { kind: "op", span: span(), receiver, op: consumer, sub, countCmp: opts.countCmp ?? null, distinct: opts.distinct ?? false };
}

/** `follow [distinct] <destinations>`; a destination's `where`/`frontier`/`depth`
 * belong to its block (`op(recv, "collect", subquery({ depth: 2 }))`). */
export function follow(destinations: FollowDestination[], opts: { distinct?: boolean } = {}): Follow {
  return { kind: "follow", span: span(), destinations, distinct: opts.distinct ?? false };
}

/** A top-level query over `source`; every other clause defaults to empty/absent
 * and the consumer to `collect`. */
export function query(source: Expr, parts: Partial<Omit<Query, "kind" | "span" | "source">> = {}): Query {
  return {
    kind: "query", span: span(), source,
    from: [], where: null, select: [], orderBy: null, consumer: "collect", follow: null, frontier: null, flatten: [], groupBy: null, having: null,
    distinct: false, values: false, limit: null, offset: null,
    ...parts,
  };
}
