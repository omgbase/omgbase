// The OQX AST — a first-class, language-level contract (spec/oqx/AST.md, since
// language 0.16). The parser produces it, the interpreter walks it, and tools
// reflect on it without re-parsing: every node carries `kind` and `span`, every
// optional field is materialized (`null` / `false`), and the in-memory objects
// ARE the JSON shape both implementations serialize (plain data, no parent
// pointers, no methods). There is no separate lowering/IR pass: a "relation" is
// just an expression evaluated against the current row.
//
// `where` keeps its surface form: a `select` alias referenced in `where` stays a
// bare identifier here; `resolveAliases` (resolve.ts) performs the substitution
// before evaluation. Nodes built by a tool rather than the parser carry the
// empty span `[0, 0]` (see `build.ts`).

/** A half-open source range `[start, end)` in Unicode code points over the raw
 * source (`rawSource` for a template, where a binding occupies its `${n}`
 * marker). The empty span `[0, 0]` marks a node that did not come from source. */
export type Span = [start: number, end: number];

/** Query consumers — how a (sub)query's row set is shaped. `none` is the
 * zero-cardinality complement of `exists` (true iff the block yields no rows). */
export type Consumer = "collect" | "exists" | "none" | "count" | "first" | "single";

/** Comparison operators usable in a `count { … } <op> <int>` test. */
export type RelOp = "==" | "!=" | "<" | "<=" | ">" | ">=";

/** The identity operators (SEMANTICS §5b, since 0.17). */
export type IdentityOp = "is" | "is not";

/** The infix regex operators (SEMANTICS §11, since 0.22): sugar over `matches` —
 * `a ~ b` ≡ `a.matches(b)`, `a ~* b` ≡ `a.matches(b, "i")`, `a !~ b` ≡
 * `!a.matches(b)`, `a !~* b` ≡ `!a.matches(b, "i")`. The tree keeps the
 * operator as written so the canonical print is what the user wrote. */
export type RegexOp = "~" | "~*" | "!~" | "!~*";

/** The operator of a `binary` expression: a comparison, an identity test, a regex match, or arithmetic. */
export type BinaryOp = RelOp | IdentityOp | RegexOp | "+" | "-" | "*" | "/" | "%";

/** The regex operators, with the `matches` call each stands for. */
export const REGEX_OPS: Readonly<Record<RegexOp, { negated: boolean; flags: string | undefined }>> = {
  "~": { negated: false, flags: undefined },
  "~*": { negated: false, flags: "i" },
  "!~": { negated: true, flags: undefined },
  "!~*": { negated: true, flags: "i" },
};

export function isRegexOp(op: string): op is RegexOp {
  return Object.hasOwn(REGEX_OPS, op);
}

/** The operator of a `unary` expression. */
export type UnaryOp = "!" | "-";

/** The operator of a `logical` expression. */
export type LogicalOp = "&&" | "||";

/** The reductions (SEMANTICS §24; ordinary collection functions since 0.29):
 * reserved free-function names, each taking ONE argument — the collection — and
 * reducing it to one value. They are ordinary `call` nodes: there is no
 * syntactic category, no clause restriction, no arity overload and no
 * `distinct` modifier (dedupe with the collection's own `select distinct`).
 * Reserved so a host cannot serve a function under one of these names. */
export type ReductionName = "count" | "sum" | "min" | "max" | "avg" | "collect" | "first" | "last" | "any" | "all";

export const REDUCTION_NAMES: ReadonlySet<string> = new Set<ReductionName>([
  "count", "sum", "min", "max", "avg", "collect", "first", "last", "any", "all",
]);

export function isReductionName(name: string): name is ReductionName {
  return REDUCTION_NAMES.has(name);
}

/** @deprecated 0.29 renamed these: a reduction is an ordinary `call`, not an
 * `aggregate` node. Kept as aliases for one minor so a consumer can migrate. */
export const AGGREGATE_NAMES = REDUCTION_NAMES;
/** @deprecated use {@link isReductionName}. */
export const isAggregateName = isReductionName;

/** One part of a template literal (since 0.21): a decoded text run, or an
 * interpolated expression. The strings are not nodes (no `kind`, no span). */
export type TemplatePart = string | Expr;

/** Scalar value/predicate expression, evaluated against a row scope + bindings. */
export type Expr =
  | { kind: "lit"; span: Span; value: string | number | boolean | null }
  | { kind: "ident"; span: Span; name: string } // bare property of the CURRENT row/scope only (never climbs); `$it` is the row itself
  | { kind: "outer"; span: Span; levels: number; name: string } // `^name` — read from exactly `levels` scopes out (also what `N^name` parses to, since 0.18)
  | { kind: "binding"; span: Span; index: number } // a ${…} interpolated host value
  | { kind: "member"; span: Span; recv: Expr; name: string } // .prop navigation on the value to its left
  // `x["name"]` — the key lookup (since 0.32): a bracket whose whole content is
  // one string literal. `name` is the decoded string. The receiver's VALUE
  // decides what it reads (SEMANTICS §27): over one object the member `name`,
  // exactly what `.name` reads; over a collection the first row whose `$key`
  // equals `name`.
  | { kind: "lookup"; span: Span; recv: Expr; name: string }
  | { kind: "call"; span: Span; recv: Expr | null; name: string; args: Expr[] } // fn / method
  | { kind: "unary"; span: Span; op: UnaryOp; expr: Expr }
  // `x!` — the value of `expr`, or an eval error when it is absent (since 0.17).
  | { kind: "required"; span: Span; expr: Expr }
  // `x?` — the present elements of `expr` when it is an array (absent if none
  // survive), `expr` unchanged otherwise (since 0.30).
  | { kind: "present"; span: Span; expr: Expr }
  // `@x` — the dereference (since 0.31): the VALUE of the operand `expr`, handed
  // to the host's resolver (`DataContext.resolve`), which returns what it refers
  // to (SEMANTICS §26). The sigil binds to the primary it is affixed to, so a
  // suffix (`@x.name`, `@x { … }`) is a node AROUND the `deref`; a parenthesized
  // operand (`@(a.b)`) keeps no grouping node.
  | { kind: "deref"; span: Span; expr: Expr }
  | { kind: "binary"; span: Span; op: BinaryOp; left: Expr; right: Expr } // arithmetic + comparison + identity
  | { kind: "logical"; span: Span; op: LogicalOp; left: Expr; right: Expr }
  | { kind: "in"; span: Span; left: Expr; right: Expr }
  // A Ruby-style range value. `lo`/`hi` are null for the open-ended forms
  // (`..5` / `5..`); `exclusiveEnd` distinguishes `1...5` from `1..5`. Evaluates
  // to a runtime range value (see semantics.makeRange); primarily the RHS of `in`.
  | { kind: "range"; span: Span; lo: Expr | null; hi: Expr | null; exclusiveEnd: boolean }
  // A list expression `(e1, e2, …)` / `(e,)` (the node keeps its 0.20 name,
  // `tuple`): one or more expressions, a comma after the first, each value
  // treated as a list (`list(x)`) and the lists concatenated (SEMANTICS §3b,
  // since 0.35) — a value and a receiver (`(a, b) { … }`, `follow (a, b) {
  // depth 2 }`). One expression in parentheses with no comma is grouping and
  // leaves no node.
  | { kind: "tuple"; span: Span; items: Expr[] }
  // A list literal `[e1, e2, …]` (since 0.35): zero or more expressions, each
  // value one element as written — nothing flattened, absent kept
  // (SEMANTICS §3c). A value and a receiver (`[a, b] { … }`).
  | { kind: "list"; span: Span; items: Expr[] }
  // A template literal `` `text ${expr} text` `` (since 0.21): `parts` alternates
  // strictly — text, interpolation, text, … — so it always has an odd length and
  // begins and ends with a (possibly empty) text part; the text is decoded (the
  // GRAMMAR §1 escapes resolved). Evaluates to the concatenation of the text and
  // the interpolated values' string forms (SEMANTICS §7b).
  | { kind: "template"; span: Span; parts: TemplatePart[] }
  // (0.29: the `aggregate` node is gone. `sum(e)`, `count($rows)` and the rest
  // are ordinary `call` nodes — reserved names (§1), one argument, legal
  // wherever a call is. SEMANTICS §24.)
  // A value-position directive (since 0.17): `recv first { … }.pay`, and what a
  // bracket lookup `x[…]` desugars to. `isExpr` is false for it — an op is an
  // expression only by position; discriminate on `kind === "op"`.
  | OpNode;

/** One `flatten` clause (since 0.25): `flatten <expr> [{ … }] [as <name>]` —
 * the value of `expr`, read on each row, is split into one row per element
 * (SEMANTICS §25), each the parent row with `name` bound at the same scope
 * depth. A written block is the implicit `collect` directive over the value
 * (GRAMMAR §2), so `expr` is then an `op`; `name` is always filled — the alias,
 * or the last segment of a plain navigation when `as` was omitted. */
export interface Flatten {
  kind: "flatten";
  span: Span;
  expr: Expr;
  name: string;
}

/** One `group by` key (since 0.24): `name: expr`, or an unaliased navigation
 * keyed by its last segment, exactly as a `select` item is. */
export interface GroupKey {
  kind: "key";
  span: Span;
  name: string;
  expr: Expr;
}

/** The `group by` clause (since 0.24): one row per distinct key tuple. */
export interface GroupBy {
  kind: "groupBy";
  span: Span;
  keys: GroupKey[]; // ≥ 1, in source order
}

/** One `order by` term. */
export interface OrderSpec {
  kind: "order";
  span: Span;
  expr: Expr;
  desc: boolean;
}

/** One projection item: a named scalar/navigation value, or a named nested
 * collection consumer. `lift` marks a `^name` lift. */
export type SelectItem =
  // `lift` is the number of `^` carets: 0 = an ordinary projection, N = a lift
  // that binds this value N scopes out (see the engine's flatten-append). `name`
  // is `""` for an unaliased non-navigation item, which the parser only admits
  // under `values`.
  | { kind: "field"; span: Span; name: string; expr: Expr; lift: number }
  | { kind: "collect"; span: Span; name: string; op: OpNode };

/** The `count { … } <op> <int>` test attached to an `OpNode` — an attribute of
 * the directive, not a node of its own. */
export interface CountCmp {
  op: RelOp;
  value: number;
}

/** A postfix consumer directive over a receiver collection:
 * `<receiver> <op> { <sub> }`, optionally `count { … } <relop> <int>`. */
export interface OpNode {
  kind: "op";
  span: Span;
  receiver: Expr;
  op: Consumer;
  sub: Subquery;
  countCmp: CountCmp | null;
  /** `distinct` — dedup the rows this directive consumes by their projected
   * value (the `select`), so `count distinct { … }` counts distinct projections
   * and `collect distinct { … }` yields distinct rows. Empty select ⇒ dedup by
   * row identity. Spellable as `<op> distinct { … }` or `{ select distinct … }`. */
  distinct: boolean;
}

/** One `follow` destination: a relation of the current row (an `Expr` receiver), or a
 * destination block — a select-position directive (`collect`/`first`/`single`) re-evaluated
 * per frontier row, inside which `^` is that row. Discriminate on `kind === "op"`. */
export type FollowDestination = Expr | OpNode;

/** The recursive `follow` clause (since 0.20 just the destinations: a
 * destination's `where`, `frontier` and `depth` live in its own block). */
export interface Follow {
  kind: "follow";
  span: Span;
  destinations: FollowDestination[]; // ≥ 1, in source order; the walk is their union
  distinct: boolean;
}

/** A nested (sub)query body — the `{ … }` of a directive. */
export interface Subquery {
  kind: "subquery";
  span: Span;
  from: Expr[]; // body-level `from E` re-projections (flatMap chain)
  where: Where | null;
  select: SelectItem[];
  orderBy: OrderSpec[] | null;
  follow: Follow | null;
  /** `frontier P` / `depth n` (since 0.20). In a `follow` destination block
   * `frontier` marks the occurrences reached through this destination for
   * which `P` holds (not expanded; `P` read one level out, under the walk's
   * enclosing scope), and `depth n` makes the destination expand a frontier
   * row only while that row's `$depth < n` (1..8; `null` = the hard cap 8).
   * In any other block `frontier` is legal only with a `follow` and marks the
   * walk's SEEDS, read in the seed's scope like `where` (as on `Query`);
   * `depth` is destination-only. Both `null` when absent. */
  frontier: Expr | null;
  depth: number | null;
  /** `flatten` clauses (since 0.25), in writing order; `[]` when there is none.
   * Each fans the rows the previous produced out, after `follow` and before
   * `group by` (SEMANTICS §25). */
  flatten: Flatten[];
  /** `group by` / `having` (since 0.24): the block's rows become one row per
   * distinct key tuple (SEMANTICS §24); `having` filters the groups. Both
   * `null` when absent; `having` is set only together with `groupBy`. */
  groupBy: GroupBy | null;
  having: Where | null;
  /** `values` — scalar projection mode: the (single) projected expression is the
   * row's result itself rather than being wrapped in a `{ name: value }` record,
   * so `name values` yields `["Bob", …]` and `$it values` yields the rows. */
  values: boolean;
  /** `limit N` / `offset N` — bound the row set AFTER where/order/distinct and
   * BEFORE the consumer reduces it, so `count { … limit 5 }` is at most 5 and
   * `first { … offset 1 }` is the second row. Each is a value expression
   * (a literal, a `${…}` binding, or an outer reference) read as part of the
   * block — `^n` is the enclosing row's field, as everywhere inside `{ … }` —
   * and must yield a non-negative integer. */
  limit: Expr | null;
  offset: Expr | null;
}

/** The where-clause boolean tree: OQX owns &&/||/!/grouping so consumer ops
 * (invisible to the scalar evaluator) compose with scalar predicates. */
export type Where =
  | { kind: "and"; span: Span; parts: Where[] }
  | { kind: "or"; span: Span; parts: Where[] }
  | { kind: "not"; span: Span; expr: Where }
  | { kind: "scalar"; span: Span; expr: Expr }
  | OpNode;

/** A top-level OQX query. */
export interface Query {
  kind: "query";
  span: Span;
  source: Expr; // the root collection (`from <source>` or the directive receiver)
  from: Expr[]; // further top-level `from E` re-projections
  where: Where | null;
  select: SelectItem[];
  orderBy: OrderSpec[] | null;
  consumer: Consumer;
  follow: Follow | null;
  /** `frontier P` (since 0.20) — legal only when the body has a `follow`: a
   * seed for which `P` holds (read in the seed's own scope, `^` the enclosing
   * scope, like `where`) is a frontier (`$stop == "frontier"`, not expanded).
   * `null` without one. */
  frontier: Expr | null;
  /** `flatten` clauses (since 0.25; see Subquery). */
  flatten: Flatten[];
  /** `group by` / `having` (since 0.24; see Subquery). */
  groupBy: GroupBy | null;
  having: Where | null;
  /** `distinct` — dedup the result rows by their projected value (see OpNode). */
  distinct: boolean;
  /** `values` — scalar projection mode (see Subquery). */
  values: boolean;
  /** `limit N` / `offset N` (see Subquery); evaluated at the root scope. */
  limit: Expr | null;
  offset: Expr | null;
}

/** Every node of the tree. `AstNode["kind"]` is the closed set of node kinds. */
export type AstNode = Query | Subquery | OpNode | Follow | Flatten | GroupBy | GroupKey | OrderSpec | SelectItem | Where | Expr;

/** The closed set of node kinds. */
export type AstKind = AstNode["kind"];

/** The expression kinds (`Expr["kind"]`), for `isExpr`. */
const EXPR_KINDS: ReadonlySet<string> = new Set([
  "lit", "ident", "outer", "binding", "member", "lookup", "call", "unary", "required", "present", "deref", "binary", "logical", "in", "range", "tuple", "list", "template",
]);

/** Whether a node is a scalar `Expr` (an `op` in expression position is not: it
 * is an expression only by position, see AST.md §1). */
export function isExpr(node: AstNode): node is Expr {
  return EXPR_KINDS.has(node.kind);
}

/** The parsed query's JSON form (`toJSON`): the tree with the language version
 * it was produced under. */
export type QueryJson = Query & { oqx: string };
