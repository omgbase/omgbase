// The key lookup `x["name"]` (SEMANTICS §27) at the host seam: what the spec
// fixtures cannot say, because it depends on a `DataContext` rather than on the
// language — a host identity for rows, a host that says which objects are
// collections, the identity index a context may answer the collection case
// from, a `get` of the host's own, the builder and the printer, and the
// planners declining.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DefaultContext, IndexedCollection, InMemoryEngine, PlannedEngine, build, execute, hasLookup, parse, print, resolveAliases,
} from "../src/index.ts";
import type { DataContext, OqxResult, RowIndex, TraceEvent } from "../src/index.ts";

const rows = (r: OqxResult): unknown[] => (r.consumer === "collect" ? r.rows : assert.fail("not a collect"));
const q = (ctx: DataContext, src: string, trace?: (e: TraceEvent) => void): unknown[] =>
  rows(new InMemoryEngine(ctx, trace ? { trace } : {}).run(resolveAliases(parse(src)), []));

const docs = [{ id: "d_1", title: "One" }, { id: "d_2", title: "Two" }, { id: "d_2", title: "Two again" }];

/** A store-like context: its rows are known by their `id`. */
class Store extends DefaultContext {
  identityOf(row: unknown): unknown {
    return row !== null && typeof row === "object" && !Array.isArray(row) && "id" in row ? (row as { id: unknown }).id : row;
  }
}

test("over a collection the host's identity is the key, and the first row wins", () => {
  const ctx = new Store({ docs, r: [{}] });
  assert.deepEqual(q(ctx, 'r { a: ^docs["d_1"].title, b: ^docs["d_2"].title, c: ^docs["d_9"] }'), [{ a: "One", b: "Two", c: undefined }]);
  assert.deepEqual(q(ctx, 'r { v: ^docs["d_2"] is ^docs[id == "d_2"] }'), [{ v: true }]);
  // The lookup as the query's collection: one row, so one record.
  assert.deepEqual(new InMemoryEngine(ctx).run(parse('docs["d_1"] { title }'), []), { consumer: "collect", rows: [{ title: "One" }], single: true });
  // Without a host identity the same rows are known structurally: no string equals one.
  assert.deepEqual(execute('r { v: ^docs["d_1"] }', { docs, r: [{}] }), [{ v: undefined }]);
});

test("the context says which objects are collections", () => {
  // A lazy table handle: an object, but a collection (`isSingle` false).
  const handle = { table: "docs" };
  class Lazy extends Store {
    override toRows(value: unknown): Iterable<unknown> { return value === handle ? docs : super.toRows(value); }
    isSingle(value: unknown): boolean { return value !== handle; }
    override get(row: unknown, key: string): unknown { return row === handle ? assert.fail("a collection has no members") : super.get(row, key); }
  }
  const ctx = new Lazy({ docs: handle, cfg: { table: "a member" }, r: [{}] });
  assert.deepEqual(q(ctx, 'r { a: ^docs["d_2"].title, b: ^docs["table"], c: ^cfg["table"] }'), [{ a: "Two", b: undefined, c: "a member" }]);
});

test("a context's identity index answers the collection case without a scan", () => {
  const asked: unknown[] = [];
  // A table handle that must never be read whole.
  const table = { table: "docs" };
  class Indexed extends Store {
    override toRows(value: unknown): Iterable<unknown> { return value === table ? assert.fail("the table was scanned") : super.toRows(value); }
    isSingle(value: unknown): boolean { return value !== table; }
    indexFor(collection: unknown, path: readonly string[]): RowIndex | undefined {
      if (collection !== table || path.length !== 1 || path[0] !== "$key") return undefined;
      return {
        lookup: () => assert.fail("the lookup takes rows, not positions"),
        lookupRows: (value) => { asked.push(value); return docs.filter((d) => d.id === value); },
      };
    }
  }
  const events: TraceEvent[] = [];
  const ctx = new Indexed({ docs: table, r: [{}] });
  assert.deepEqual(q(ctx, 'r { a: ^docs["d_2"].title, b: ^docs["d_9"] }', (e) => events.push(e)), [{ a: "Two", b: undefined }]);
  assert.deepEqual(asked, ["d_2", "d_9"]);
  assert.deepEqual(events, [{ kind: "lookup", path: ["$key"], candidates: 2 }, { kind: "lookup", path: ["$key"], candidates: 0 }]);
  // An index that only yields positions is not used: the scan answers.
  class Positions extends Store {
    indexFor(): RowIndex | undefined { return { lookup: () => assert.fail("not asked") }; }
  }
  assert.deepEqual(q(new Positions({ docs, r: [{}] }), 'r { a: ^docs["d_2"].title }'), [{ a: "Two" }]);
  // `IndexedCollection` indexes properties, never the identity: asked for `$key` it declines.
  assert.equal(new IndexedCollection("docs", docs, ["id", "$key"]).indexFor(docs, ["$key"]), undefined);
});

test("over one object the member is read through the context's get, on the materialized value", () => {
  const stand = { lazy: true };
  class Host extends DefaultContext {
    override get(row: unknown, key: string): unknown { return row === real ? `host:${key}` : super.get(row, key); }
    materialize(value: unknown): unknown { return value === stand ? real : value; }
    isSingle(): boolean { return true; }
  }
  const real = { any: 1 };
  const ctx = new Host({ r: [{ o: real, s: stand, n: 5 }] });
  assert.deepEqual(q(ctx, 'r { a: o["my-key"], b: o.x, c: s["k"], d: n["k"] }'), [{ a: "host:my-key", b: "host:x", c: "host:k", d: undefined }]);
});

test("the builder and the printer", () => {
  const { lookup, ident, lit, member, required, binary, deref, field } = build;
  const p = (e: ReturnType<typeof ident>): string => print(build.query(ident("r"), { select: [field("x", e)] }));
  assert.equal(p(lookup(ident("a"), "k")), 'r { x: a["k"] }');
  assert.equal(p(lookup(lookup(ident("a"), "b"), "c-d")), 'r { x: a["b"]["c-d"] }');
  assert.equal(p(member(lookup(ident("$it"), "my key"), "n")), 'r { x: $it["my key"].n }');
  assert.equal(p(lookup(ident("a"), 'q"\n\\')), 'r { x: a["q\\"\\n\\\\"] }');
  assert.equal(p(required(lookup(ident("a"), "k"))), 'r { x: a["k"]! }');
  assert.equal(p(lookup(binary("+", ident("a"), lit(1)), "k")), 'r { x: (a + 1)["k"] }');
  assert.equal(p(lookup(deref(ident("a")), "k")), 'r { x: @a["k"] }');
  assert.equal(p(deref(lookup(ident("a"), "k"))), 'r { x: @(a["k"]) }');
  // An item named by a key that is no identifier prints without an alias; when
  // it leads the body the projection keeps its keyword.
  assert.equal(print(parse('r { $it["my-key"], id }')), 'r { select $it["my-key"], id: id }');
  assert.equal(print(parse('r { id, $it["my-key"] }')), 'r { id: id, $it["my-key"] }');
  assert.equal(print(parse('r { $it["from"] }')), 'r { select $it["from"] }');
  assert.equal(print(parse("r { $it['theme'] }")), 'r { theme: $it["theme"] }');
  assert.equal(print(parse('r { select jobs[0]["a-b"] }')), 'r { select jobs first { offset 0 }["a-b"] }');
  assert.equal(print(parse('a["k"] { name }')), 'a["k"] { name: name }');
  assert.equal(print(parse('a["k"] first')), 'a["k"] first');
});

test("the planners decline a query that holds a key lookup", () => {
  const emp = [{ id: 1, meta: { "cost-center": "x" } }, { id: 2, meta: { "cost-center": "y" } }];
  const indexed = new IndexedCollection("emp", emp, ["id"]);
  const withLookup = parse('emp { id, cc: meta["cost-center"] where id == 2 }');
  assert.equal(hasLookup(withLookup), true);
  assert.equal(hasLookup(parse("emp { id where id == 2 }")), false);
  assert.equal(hasLookup(parse('emp { id, ks: kids { x: ^meta["k"] } }')), true);
  assert.equal(hasLookup(parse('emp { x: tags["a" == "a"] }')), false);
  assert.equal(indexed.plan(resolveAliases(withLookup), []), null);
  assert.notEqual(indexed.plan(resolveAliases(parse("emp { id where id == 2 }")), []), null);
  const engine = new PlannedEngine(indexed, new DefaultContext({ emp }));
  assert.deepEqual(rows(engine.run(resolveAliases(withLookup), [])), [{ id: 2, cc: "y" }]);
});
