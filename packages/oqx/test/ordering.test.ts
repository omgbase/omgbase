// order-by semantics: absent values sort last in BOTH directions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execute } from "../src/index.ts";

const docs = [{ name: "a", rank: 2 }, { name: "b" }, { name: "c", rank: 1 }];

function names(source: string): string[] {
  const rows = execute(source, { docs }) as { name: string }[];
  return rows.map((r) => r.name);
}

test("order by asc keeps absent last", () => {
  assert.deepEqual(names("name from docs order by rank asc"), ["c", "a", "b"]);
});

test("order by desc keeps absent last (does not hoist missing-key rows to the top)", () => {
  assert.deepEqual(names("name from docs order by rank desc"), ["a", "c", "b"]);
});

// ---- a sort key is evaluated once per row ------------------------------------------

test("order by evaluates each row's key once, however many comparisons the sort makes", async () => {
  const { parse, InMemoryEngine, DefaultContext } = await import("../src/index.ts");
  const rows = Array.from({ length: 200 }, (_, i) => ({ id: i, k: (i * 7919) % 200, tie: i % 3 }));
  let reads = 0;
  const base = new DefaultContext({ rows });
  const ctx = {
    root: (n: string) => base.root(n),
    toRows: (v: unknown) => base.toRows(v),
    get: (row: unknown, key: string) => { if (key === "k") reads++; return base.get(row, key); },
  };
  const sorted = new InMemoryEngine(ctx).run(parse("rows { select id values order by k desc, id }"), []);
  assert.equal(reads, rows.length, "one read of `k` per row");
  const expected = [...rows].sort((a, b) => b.k - a.k || a.id - b.id).map((r) => r.id);
  assert.deepEqual((sorted as { rows: unknown[] }).rows, expected);
});

test("order by on an alias of a nested block runs the block once per row for the item and once for the key", async () => {
  const { parse, run, DefaultContext } = await import("../src/index.ts");
  const owners = Array.from({ length: 40 }, (_, i) => ({ id: i }));
  const items = Array.from({ length: 120 }, (_, i) => ({ owner: i % 40, at: (i * 37) % 1000 }));
  let reads = 0;
  const base = new DefaultContext({ owners, items });
  const context = {
    root: (n: string) => base.root(n),
    rootObject: () => base.rootObject!(),
    toRows: (v: unknown) => base.toRows(v),
    get: (row: unknown, key: string) => { if (key === "at") reads++; return base.get(row, key); },
  };
  // `run` resolves the alias: the outer `order by latest` IS the nested block.
  const q = parse("owners { select id, latest: ^items first { select at values where owner == ^id order by at desc } order by latest desc, id }");
  const r = run(q, { context }) as { rows: { id: number; latest: number }[] };
  // Each evaluation of the block reads `at` for its 3 matches (the inner sort, once each) and once more to project.
  // Two evaluations per owner — the item and the sort key — where the comparator used to add two per comparison.
  assert.ok(reads <= owners.length * 2 * 4, `${reads} reads of \`at\` for ${owners.length} owners`);
  const expected = owners.map((o) => ({ id: o.id, latest: Math.max(...items.filter((i) => i.owner === o.id).map((i) => i.at)) })).sort((a, b) => b.latest - a.latest || a.id - b.id);
  assert.deepEqual(r.rows, expected);
});

// SEMANTICS §17 (since 0.31): every key of every row that reaches the sort is
// evaluated before any comparison — row by row, key by key within a row.
test("order by keys are evaluated eagerly: a later key raises even when no earlier key ties", async () => {
  const { parse, InMemoryEngine, DefaultContext, OqxError } = await import("../src/index.ts");
  const isUnknown = (e: unknown): boolean => e instanceof OqxError && e.stage === "eval" && e.message.includes("unknown function");
  const distinct = new InMemoryEngine(new DefaultContext({ rows: [{ a: 2 }, { a: 1 }, { a: 3 }] }));
  assert.throws(() => distinct.run(parse("rows { select a values order by a, boom(a) }"), []), isUnknown);
  const tied = new InMemoryEngine(new DefaultContext({ rows: [{ a: 1 }, { a: 1 }] }));
  assert.throws(() => tied.run(parse("rows { select a values order by a, boom(a) }"), []), isUnknown);
  const single = new InMemoryEngine(new DefaultContext({ rows: [{ a: 1 }] }));
  assert.throws(() => single.run(parse("rows { select a values order by boom(a) }"), []), isUnknown);
  const none = new InMemoryEngine(new DefaultContext({ rows: [] }));
  assert.deepEqual((none.run(parse("rows { select a values order by boom(a) }"), []) as { rows: unknown[] }).rows, []);
});

test("order by evaluates the keys row by row in input order, key by key within a row", async () => {
  const { parse, InMemoryEngine, DefaultContext } = await import("../src/index.ts");
  const seen: string[] = [];
  class Spy extends DefaultContext {
    override get(row: unknown, key: string): unknown {
      if (key === "a" || key === "b") seen.push(`${(row as { id: number }).id}.${key}`);
      return super.get(row, key);
    }
  }
  const engine = new InMemoryEngine(new Spy({ rows: [{ id: 1, a: 2, b: 0 }, { id: 2, a: 1, b: 0 }, { id: 3, a: 3, b: 0 }] }));
  const r = engine.run(parse("rows { select id values order by a, b }"), []) as { rows: unknown[] };
  assert.deepEqual(r.rows, [2, 1, 3]);
  assert.deepEqual(seen, ["1.a", "1.b", "2.a", "2.b", "3.a", "3.b"]);
});
