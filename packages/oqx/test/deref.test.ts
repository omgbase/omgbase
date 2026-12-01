// The dereference operator `@` (SEMANTICS §26) at the host seam: what the spec
// fixtures cannot say, because it depends on a `DataContext` rather than on the
// language — the `resolve` member itself, the pass-through `DefaultContext`
// applies, a resolver that raises, a host identity for resolved objects, the
// entry-point options and the planners declining.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DefaultContext, IndexedCollection, InMemoryEngine, OqxError, PlannedEngine, build, execute, hasDeref, parse, print, resolveAliases, run,
} from "../src/index.ts";
import type { DataContext, OqxResult } from "../src/index.ts";

const docs: Record<string, unknown> = {
  "/co/acme.md": { name: "Acme", city: "Paris" },
  "/co/globex.md": { name: "Globex", city: "Oslo" },
};
const lookup = (v: unknown): unknown => (typeof v === "string" ? docs[v] : undefined);
const people = [{ name: "ann", employer: "/co/acme.md" }, { name: "bob", employer: "/co/nope.md" }];

const rows = (r: OqxResult): unknown[] => (r.consumer === "collect" ? r.rows : assert.fail("not a collect"));

test("execute and run take the resolver beside the roots", () => {
  assert.deepEqual(execute("people { name, co: @employer.name }", { people }, { resolve: lookup }), [{ name: "ann", co: "Acme" }, { name: "bob", co: undefined }]);
  assert.deepEqual(rows(run(parse('r { @"/co/globex.md".city values }'), { roots: { r: [{}] }, resolve: lookup })), ["Oslo"]);
});

test("a context without resolve raises for every @, an absent operand included", () => {
  const isNoResolver = (e: unknown): boolean => e instanceof OqxError && e.stage === "eval" && e.message.includes("`@`") && e.message.includes("no resolver");
  assert.throws(() => execute("people { name, co: @employer }", { people }), isNoResolver);
  assert.throws(() => execute("people { name, co: @nope }", { people }), isNoResolver);
  assert.equal(new DefaultContext({}).resolve, undefined);
  assert.equal(typeof new DefaultContext({}, { resolve: lookup }).resolve, "function");
});

test("the host is asked once per present member, in order, and never for an absent value", () => {
  const asked: unknown[] = [];
  const resolve = (v: unknown): unknown => { asked.push(v); return lookup(v); };
  const r = execute("r { @xs values }", { r: [{ xs: ["/co/acme.md", null, "/zip", "/co/acme.md", ["/co/acme.md"], 7] }] }, { resolve });
  assert.deepEqual(r, [[docs["/co/acme.md"], undefined, undefined, docs["/co/acme.md"], undefined, undefined]]);
  assert.deepEqual(asked, ["/co/acme.md", "/zip", "/co/acme.md", ["/co/acme.md"], 7]);
  asked.length = 0;
  assert.deepEqual(execute("r { x: @nope, y: @n }", { r: [{ n: null }] }, { resolve }), [{ x: undefined, y: undefined }]);
  assert.deepEqual(asked, []);
});

test("DefaultContext passes a non-list object through without calling the resolver", () => {
  const asked: unknown[] = [];
  const resolve = (v: unknown): unknown => { asked.push(v); return lookup(v); };
  const acme = docs["/co/acme.md"];
  const out = execute("r { a: @co, b: @@addr }", { r: [{ co: acme, addr: "/co/acme.md" }] }, { resolve }) as { a: unknown; b: unknown }[];
  assert.equal(out[0]!.a, acme);
  assert.equal(out[0]!.b, acme);
  assert.deepEqual(asked, ["/co/acme.md"]);
});

test("a resolver's null is nothing", () => {
  assert.deepEqual(execute('r { @"/x" values }', { r: [{}] }, { resolve: () => null }), [undefined]);
});

test("a resolver may raise; the throw is the query's error", () => {
  const resolve = (v: unknown): unknown => {
    if (v === "ambiguous") throw new OqxError("ambiguous address `ambiguous`: 2 documents match", "eval");
    return lookup(v);
  };
  assert.throws(() => execute('r { @"ambiguous" values }', { r: [{}] }, { resolve }), (e: unknown) => e instanceof OqxError && e.message.includes("ambiguous address"));
});

test("a custom DataContext resolves to its own rows and names their identity", () => {
  // Rows are known by `id`; an address is `#<id>`. Two addresses of one row are that row.
  const table = new Map<string, { id: string; title: string }>([["a", { id: "a", title: "A" }], ["b", { id: "b", title: "B" }]]);
  class Store extends DefaultContext implements DataContext {
    override resolve = (v: unknown): unknown => {
      if (typeof v === "string" && v.startsWith("#")) return table.get(v.slice(1));
      return typeof v === "object" && v !== null && !Array.isArray(v) ? v : undefined;
    };
    identityOf(row: unknown): unknown {
      return typeof row === "object" && row !== null && "id" in row ? (row as { id: unknown }).id : row;
    }
  }
  const engine = new InMemoryEngine(new Store({ r: [{ refs: ["#a", "#b", "#a", "#zip"] }] }));
  const q = (src: string): unknown[] => rows(engine.run(resolveAliases(parse(src)), []));
  assert.deepEqual(q("r { @refs? distinct { title values } values }"), [["A", "B"]]);
  assert.deepEqual(q('r { same: @"#a" is @"#a", other: @"#a" is @"#b" }'), [{ same: true, other: false }]);
  assert.deepEqual(q("r { ks: @refs? { $key values } }"), [{ ks: ["a", "b", "a"] }]);
});

test("the planners decline a query that holds a dereference", () => {
  const emp = [{ id: 1, co: "/co/acme.md" }, { id: 2, co: "/co/globex.md" }];
  const indexed = new IndexedCollection("emp", emp, ["id"]);
  const withDeref = parse("emp { id, city: @co.city where id == 2 }");
  assert.equal(hasDeref(withDeref), true);
  assert.equal(hasDeref(parse("emp { id where id == 2 }")), false);
  assert.equal(hasDeref(parse("emp { id, ks: kids { x: @^co } }")), true);
  assert.equal(indexed.plan(resolveAliases(withDeref), []), null);
  assert.notEqual(indexed.plan(resolveAliases(parse("emp { id where id == 2 }")), []), null);
  // Declined, the fallback context — which has the resolver — answers.
  const engine = new PlannedEngine(indexed, new DefaultContext({ emp }, { resolve: lookup }));
  assert.deepEqual(rows(engine.run(resolveAliases(withDeref), [])), [{ id: 2, city: "Oslo" }]);
});

test("the builder and the printer: parentheses exactly when the operand is not a primary operand form", () => {
  const { deref, ident, lit, member, call, outer, tuple, required, binary, template } = build;
  const p = (e: ReturnType<typeof ident>): string => print(build.query(ident("r"), { select: [build.field("x", e)] }));
  assert.equal(p(deref(ident("a"))), "r { x: @a }");
  assert.equal(p(deref(lit("/a.md"))), 'r { x: @"/a.md" }');
  assert.equal(p(deref(outer(1, "a"))), "r { x: @^a }");
  assert.equal(p(deref(deref(ident("a")))), "r { x: @@a }");
  assert.equal(p(deref(tuple([ident("a"), ident("b")]))), "r { x: @(a, b) }");
  assert.equal(p(deref(template(["/co/", ident("slug"), ".md"]))), "r { x: @`/co/${slug}.md` }");
  assert.equal(p(deref(member(ident("a"), "b"))), "r { x: @(a.b) }");
  assert.equal(p(member(deref(ident("a")), "b")), "r { x: @a.b }");
  assert.equal(p(deref(call(null, "f", [ident("a")]))), "r { x: @(f(a)) }");
  assert.equal(p(deref(required(ident("a")))), "r { x: @(a!) }");
  assert.equal(p(required(deref(ident("a")))), "r { x: @a! }");
  assert.equal(p(deref(binary("+", ident("a"), lit("b")))), 'r { x: @(a + "b") }');
  assert.equal(p(deref(lit(5))), "r { x: @(5) }");
  assert.equal(p(deref(lit(null))), "r { x: @(null) }");
  for (const src of ["r { x: @(5) }", "r { x: @(null) }", "r { x: @(a!) }", 'r { x: @(a + "b") }']) assert.equal(print(parse(src)), src);
});
