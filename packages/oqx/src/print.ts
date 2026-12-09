// The canonical printer (spec/oqx/AST.md §6): the one source text of a tree.
// Single spaces, double-quoted strings with GRAMMAR §1 escapes, the minimal
// parentheses the precedence table (GRAMMAR §4) needs, the collection-scoped
// form `<source> { … }` for every query whose source can head a block (since
// 0.26; `collect` is the bare brace, every other consumer its word), the
// projection leading its body without `select`, the connectives as the words
// `and` / `or` (since 0.18; `!` stays `!`), every clause in its canonical
// position (a destination block's `frontier` and `depth` after its `where`,
// since 0.20). The law both spec runners enforce over every fixture query:
//
//   strip(parse(print(parse(q)))) ≡ strip(parse(q))
//
// `print(parse(q)) == q` is NOT a law — the printer normalizes spelling. A
// binding is a value, never source text: `print` throws on one; `printTemplate`
// emits template fragments around each binding instead.

import type { AstNode, Expr, Flatten, Follow, GroupBy, GroupKey, OpNode, OrderSpec, Query, SelectItem, Subquery, Where } from "./ast.ts";
import { OqxError } from "./errors.ts";

/** The template form of a tree: `strings` has `count + 1` fragments; the i-th gap
 * stands for the binding `indices[i]` of the printed tree, so a caller re-runs it
 * as `parseTemplate(strings, count)` with the values permuted by `indices`. In a
 * tree straight from `parseTemplate`, `indices` is `0..count-1` unless the
 * canonical form moved a binding past another (`select x: ${1} from ${0}` prints
 * as `${0} { x: ${1} }`). */
export interface Template {
  strings: string[];
  count: number;
  indices: number[];
}

/** The canonical source of a node. Throws (`OqxError`, stage `print`) on a binding. */
export function print(node: AstNode): string {
  let text = "";
  for (const p of render(node)) {
    if (typeof p === "number") {
      throw new OqxError(`cannot print binding \${${p}}: a binding is a value, not source text — use printTemplate`, "print");
    }
    text += p;
  }
  return text;
}

/** The canonical source of a node as template fragments, one gap per binding. */
export function printTemplate(node: AstNode): Template {
  const strings: string[] = [];
  const indices: number[] = [];
  let current = "";
  for (const p of render(node)) {
    if (typeof p === "number") { strings.push(current); current = ""; indices.push(p); }
    else current += p;
  }
  strings.push(current);
  return { strings, count: indices.length, indices };
}

// Output is a list of pieces: source text, or a binding index standing where the
// binding goes (so a template can be split exactly there).
type Out = (string | number)[];

const cat = (...xs: (string | Out)[]): Out => xs.flatMap((x) => (typeof x === "string" ? [x] : x));
const join = (parts: Out[], sep: string): Out => parts.flatMap((p, i) => (i === 0 ? p : [sep, ...p]));
const paren = (o: Out, yes: boolean): Out => (yes ? cat("(", o, ")") : o);

// Precedence levels of GRAMMAR §4, loosest to tightest. A child is parenthesized
// when its level is below what its position requires.
const OR = 1, AND = 2, CMP = 3, RANGE = 4, ADD = 5, MUL = 6, UNARY = 7, POSTFIX = 8, PRIMARY = 9;

function prec(e: Expr): number {
  switch (e.kind) {
    case "lit": case "ident": case "outer": case "binding": case "tuple": case "list": case "template": case "deref": return PRIMARY;
    case "member": case "lookup": case "call": case "required": case "present": case "op": return POSTFIX;
    case "unary": return UNARY;
    // Comparison, identity and the regex operators (0.22) share the cmp level.
    case "binary": return e.op === "+" || e.op === "-" ? ADD : e.op === "*" || e.op === "/" || e.op === "%" ? MUL : CMP;
    case "in": return CMP;
    case "range": return RANGE;
    case "logical": return e.op === "&&" ? AND : OR;
  }
}

function render(n: AstNode): Out {
  switch (n.kind) {
    case "query": return query(n);
    case "subquery": return block(n);
    case "op": return op(n);
    case "follow": return follow(n);
    case "flatten": return flatten(n);
    case "groupBy": return groupBy(n);
    case "key": return key(n);
    case "order": return order(n);
    case "field": case "collect": return item(n);
    case "and": case "or": case "not": case "scalar": return where(n);
    default: return expr(n);
  }
}

// ---- query / bodies ---------------------------------------------------------

function query(q: Query): Out {
  // The collection-scoped form (since 0.26): `<source> [<consumer>] [distinct]
  // { body }` — the source heads the body, `collect` is the bare brace (the
  // directive word is written after an `op` source, where a bare brace is not
  // read as a block), `distinct` stays on the head.
  if (canHeadBlock(q.source)) {
    return cat(expr(q.source), directive(q.consumer, q.distinct, q.source, q));
  }
  // A source that cannot head a block — a literal, a template, a range,
  // arithmetic, a logical or `in` operand, a unary, an aggregate: every one an
  // eval error or a degenerate query — keeps the clause form `select … from S …`
  // (a `collect`; another consumer over such a source is unparseable either way).
  // `select` is always written — except for a leading bare item literally named
  // `distinct`, which the keyword would swallow as the modifier.
  const first = q.select[0];
  const bareDistinct = !q.distinct && first?.kind === "field" && first.name === "distinct"
    && first.expr.kind === "ident" && first.expr.name === "distinct";
  const clauses: Out[] = [];
  if (q.select.length > 0) {
    const items = projection(q.select, q.values);
    clauses.push(bareDistinct ? items : cat(`select ${q.distinct ? "distinct " : ""}`, items));
  }
  clauses.push(cat("from ", expr(q.source)));
  clauses.push(...tail(q));
  return join(clauses, " ");
}

// Whether `e { … }` parses with `e` as the receiver (GRAMMAR §5 and the postfix
// chain of §4): a tuple, or a chain — navigation, calls, `!`, directives — whose
// head is a bare name, an outer reference, a binding or a free call. A literal
// or template head is "not a collection"; an operator (`-x`, `a + b`, `a..b`,
// `a in b`, `a or b`) or an aggregate cannot head a receiver.
function canHeadBlock(e: Expr): boolean {
  switch (e.kind) {
    case "ident": case "outer": case "binding": case "tuple": case "list": case "deref": return true;
    case "call": return e.recv === null || chainHead(e.recv);
    case "member": case "lookup": return chainHead(e.recv);
    case "required": case "present": return chainHead(e.expr);
    case "op": return chainHead(e.receiver);
    default: return false;
  }
}

// The head of a postfix chain that may take a block: as `canHeadBlock`, but a
// tuple is a receiver only on its own (`(a, b).x { … }` is not read as one).
function chainHead(e: Expr): boolean {
  return e.kind !== "tuple" && e.kind !== "list" && canHeadBlock(e);
}

// The text between a receiver and its block: ` { ` for the bare-brace `collect`
// (since 0.26 the canonical spelling), ` distinct { ` for a distinct collect,
// ` <op> [distinct] { ` for the other consumers — and for a `collect` over an
// `op` receiver, where a bare brace right after a written directive is not
// read as a block (`jobs first { offset 0 } collect { … }`).
function directiveWord(consumer: OpNode["op"], distinct: boolean, receiver: Expr): string {
  if (consumer === "collect" && receiver.kind !== "op") return distinct ? " distinct " : " ";
  return ` ${consumer}${distinct ? " distinct" : ""} `;
}

type Body = Pick<Subquery, "select" | "values" | "from" | "where" | "follow" | "flatten" | "groupBy" | "having" | "orderBy" | "limit" | "offset">
  & Partial<Pick<Subquery, "frontier" | "depth">>;

// The clauses after `from` (a query) or after the projection (a block): the
// fixed clause order, each present clause once. `frontier`/`depth` exist only
// on a follow destination block's body (a `Query` has neither).
function tail(b: Omit<Body, "select" | "values">): Out[] {
  const out: Out[] = [];
  for (const e of b.from) out.push(cat("from ", expr(e)));
  if (b.where) out.push(cat("where ", where(b.where)));
  if (b.frontier) out.push(cat("frontier ", expr(b.frontier)));
  if (b.depth != null) out.push([`depth ${number(b.depth)}`]);
  if (b.follow) out.push(follow(b.follow));
  for (const f of b.flatten) out.push(flatten(f));
  if (b.groupBy) out.push(groupBy(b.groupBy));
  if (b.having) out.push(cat("having ", where(b.having)));
  if (b.orderBy && b.orderBy.length > 0) out.push(cat("order by ", join(b.orderBy.map(order), ", ")));
  if (b.limit) out.push(cat("limit ", expr(b.limit)));
  if (b.offset) out.push(cat("offset ", expr(b.offset)));
  return out;
}

// A block body: the projection leads without its keyword (the body's first
// clause is always the projection, so the keyword adds nothing there).
function body(b: Body): Out[] {
  const clauses: Out[] = [];
  // The keyword is written in one case (0.32): the leading item is printed
  // without an alias (`unaliased`, below), and a body that opens with a bare
  // expression may read as a where-first predicate (`{ jobs[0]["a-b"] }`).
  if (b.select.length > 0) clauses.push(cat(unaliased(b.select[0]!) ? "select " : "", projection(b.select, b.values)));
  clauses.push(...tail(b));
  return clauses;
}

function block(sub: Subquery): Out {
  return braces(body(sub));
}

function braces(clauses: Out[]): Out {
  return clauses.length === 0 ? ["{ }"] : cat("{ ", join(clauses, " "), " }");
}

function projection(items: SelectItem[], values: boolean): Out {
  return cat(join(items.map(item), ", "), values ? " values" : "");
}

function item(it: SelectItem): Out {
  // An unnamed directive item exists only under `values` (`jobs[0] values`).
  if (it.kind === "collect") return it.name === "" ? op(it.op) : cat(`${it.name}: `, op(it.op));
  return cat("^".repeat(it.lift), it.name === "" || unaliased(it) ? "" : `${it.name}: `, expr(it.expr));
}

// An item whose name cannot be written as an alias (0.32): a key lookup names
// its item by its key (`$it["my-property"]` is named `my-property`), and a key
// is any string, while an alias is an identifier. Such an item prints as the
// bare expression, which names itself again on the way back in.
function unaliased(it: SelectItem): boolean {
  return it.kind === "field" && it.name !== "" && !isAliasName(it.name);
}

const KEYWORDS: ReadonlySet<string> = new Set(["from", "where", "select", "is", "not", "and", "or"]);

/** Whether `name` can stand before a `:` as an alias: an identifier (GRAMMAR §1) that is not a keyword. */
function isAliasName(name: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) && !KEYWORDS.has(name);
}

function order(o: OrderSpec): Out {
  return cat(expr(o.expr), o.desc ? " desc" : "");
}

function op(o: OpNode): Out {
  return cat(
    receiver(o.receiver),
    directive(o.op, o.distinct, o.receiver, o.sub),
    o.countCmp ? ` ${o.countCmp.op} ${number(o.countCmp.value)}` : "",
  );
}

// A directive's word and block after its receiver: the bare brace for
// `collect`, the word for every other consumer — and, when the word is written
// and the block is empty, the word alone (`jobs first`, `_nodes exists`, `jobs
// count distinct`; since 0.26 an omitted block is the empty block).
function directive(consumer: OpNode["op"], distinct: boolean, receiver: Expr, b: Body): Out {
  const word = directiveWord(consumer, distinct, receiver);
  if (word !== " " && word !== " distinct " && emptyBody(b)) return [word.trimEnd()];
  return cat(word, braces(body(b)));
}

function emptyBody(b: Body): boolean {
  return b.select.length === 0 && !b.values && b.from.length === 0 && b.where === null && (b.frontier ?? null) === null && (b.depth ?? null) === null
    && b.follow === null && b.flatten.length === 0 && b.groupBy === null && b.having === null && (b.orderBy === null || b.orderBy.length === 0)
    && b.limit === null && b.offset === null;
}

function follow(f: Follow): Out {
  const dests = join(f.destinations.map((d) => (d.kind === "op" ? op(d) : expr(d))), ", ");
  return cat(`follow${f.distinct ? " distinct" : ""} `, dests);
}

// `as <name>` is always written (0.25), as every select item and group key is
// aliased: the tree does not record whether it was, and the name is what the
// later clauses read.
function flatten(f: Flatten): Out {
  return cat("flatten ", expr(f.expr), ` as ${f.name}`);
}

// Every key aliased, as every select item is (`layer: layer`).
function groupBy(g: GroupBy): Out {
  return cat("group by ", join(g.keys.map(key), ", "));
}

function key(k: GroupKey): Out {
  return cat(`${k.name}: `, expr(k.expr));
}

// ---- where ------------------------------------------------------------------

function where(w: Where): Out {
  switch (w.kind) {
    // The connectives print as the words (`and` / `or`, since 0.18); the symbols
    // parse to the same nodes.
    case "and": return join(w.parts.map((p) => paren(where(p), p.kind === "or" || p.kind === "and")), " and ");
    case "or": return join(w.parts.map((p) => paren(where(p), p.kind === "or")), " or ");
    case "not": {
      const inner = w.expr;
      // The operand of `!` is a consumer test, a group, or a scalar primary —
      // a comparison or anything looser must be grouped (`!(a == b)`).
      const grouped = inner.kind === "and" || inner.kind === "or" || (inner.kind === "scalar" && prec(inner.expr) < UNARY);
      return cat("!", paren(where(inner), grouped));
    }
    case "scalar": return expr(w.expr);
    case "op": return op(w);
  }
}

// ---- expressions ------------------------------------------------------------

function expr(e: Expr): Out {
  switch (e.kind) {
    case "lit": return [literal(e.value)];
    case "ident": return [e.name];
    case "outer": return ["^".repeat(e.levels) + e.name];
    case "binding": return [e.index];
    case "member": return cat(receiver(e.recv), `.${e.name}`);
    // A key lookup (0.32): the receiver as a navigation's, the key by the
    // string-literal rule.
    case "lookup": return cat(receiver(e.recv), "[", quote(e.name), "]");
    case "call": {
      const args = cat("(", join(e.args.map(expr), ", "), ")");
      return e.recv === null ? cat(e.name, args) : cat(receiver(e.recv), `.${e.name}`, args);
    }
    case "unary": return cat(e.op, operand(e.expr, UNARY));
    // Postfix, tightest: anything below postfix level is grouped (`(a + 1)!`).
    case "required": return cat(operand(e.expr, POSTFIX), "!");
    case "present": return cat(operand(e.expr, POSTFIX), "?");
    // `@operand` (0.31): the operand bare when it is one of the primary operand
    // forms of GRAMMAR §4, in parentheses otherwise (`@(a.b)`, `@(5)`).
    case "deref": return cat("@", paren(expr(e.expr), !isDerefOperand(e.expr)));
    case "op": return op(e);
    case "binary": {
      const p = prec(e);
      // Left-associative arithmetic keeps an equal-level left operand bare and
      // groups an equal-level right one; a comparison is non-associative, so a
      // nested comparison is grouped on either side.
      return cat(operand(e.left, p === CMP ? p + 1 : p), ` ${e.op} `, operand(e.right, p + 1));
    }
    case "logical": {
      const p = prec(e);
      return cat(operand(e.left, p), e.op === "&&" ? " and " : " or ", operand(e.right, p + 1));
    }
    case "in": return cat(operand(e.left, CMP + 1), " in ", operand(e.right, CMP + 1));
    case "range":
      return cat(e.lo ? operand(e.lo, ADD) : "", e.exclusiveEnd ? "..." : "..", e.hi ? operand(e.hi, ADD) : "");
    // A list expression and a list literal are self-delimiting; their elements
    // are full expressions. A one-element list expression keeps its comma
    // (`(a,)`), which is what tells it from grouping.
    case "tuple": return e.items.length === 1 ? cat("(", expr(e.items[0]!), ",)") : cat("(", join(e.items.map(expr), ", "), ")");
    case "list": return cat("[", join(e.items.map(expr), ", "), "]");
    // A template literal prints as one: its text with the GRAMMAR §1 escapes
    // (`` \` ``, `\\`, `\$` before a `{`, and the control characters), each
    // interpolation as `${…}` around the full expression.
    case "template": return cat("`", ...e.parts.map((p) => (typeof p === "string" ? templateText(p) : cat("${", expr(p), "}"))), "`");
  }
}

// Whether `e` may stand bare after `@` (GRAMMAR §4 `operand`): a string
// literal, a template literal, a bare name, an outer reference, a binding, a
// tuple (self-delimiting) or another dereference. Everything else — a number
// or a literal word included — is written in parentheses.
function isDerefOperand(e: Expr): boolean {
  switch (e.kind) {
    case "lit": return typeof e.value === "string";
    case "ident": case "outer": case "binding": case "tuple": case "list": case "template": case "deref": return true;
    default: return false;
  }
}

// A child expression, parenthesized when its level is below `min`.
function operand(e: Expr, min: number): Out {
  return paren(expr(e), prec(e) < min);
}

// The value a `.name` navigates: postfix level, and a number literal is grouped
// too (`1.size()` would lex as a malformed number).
function receiver(e: Expr): Out {
  return paren(expr(e), prec(e) < POSTFIX || (e.kind === "lit" && typeof e.value === "number"));
}

function literal(v: string | number | boolean | null): string {
  if (v === null) return "null";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") return number(v);
  return quote(v);
}

/** A number in the shortest round-trip form (`String(n)`); the lexer reads every
 * spelling JavaScript produces for a finite number, including `1e+21`. */
function number(n: number): string {
  return String(n);
}

/** A double-quoted string literal with the GRAMMAR §1 escapes. */
function quote(s: string): string {
  let out = '"';
  for (const ch of s) {
    switch (ch) {
      case '"': out += '\\"'; break;
      default: out += escapeChar(ch);
    }
  }
  return out + '"';
}

/** The text of a template literal part, escaped so it re-lexes to itself: the
 * backtick and the backslash, the control characters as in a string, and a `$`
 * that a `{` follows (which would otherwise open an interpolation). */
function templateText(s: string): string {
  const cps = Array.from(s);
  let out = "";
  for (let i = 0; i < cps.length; i++) {
    const ch = cps[i]!;
    if (ch === "`") out += "\\`";
    else if (ch === "$" && cps[i + 1] === "{") out += "\\$";
    else out += escapeChar(ch);
  }
  return out;
}

/** The escapes a string literal and a template literal share (GRAMMAR §1). */
function escapeChar(ch: string): string {
  switch (ch) {
    case "\\": return "\\\\";
    case "\n": return "\\n";
    case "\t": return "\\t";
    case "\r": return "\\r";
    case "\0": return "\\0";
    default: return ch;
  }
}
