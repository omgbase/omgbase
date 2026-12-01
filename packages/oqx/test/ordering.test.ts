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

test("order by keys are still evaluated lazily: a later key raises only when an earlier key ties", async () => {
  const { parse, InMemoryEngine, DefaultContext, OqxError } = await import("../src/index.ts");
  const distinct = new InMemoryEngine(new DefaultContext({ rows: [{ a: 2 }, { a: 1 }, { a: 3 }] }));
  assert.deepEqual((distinct.run(parse("rows { select a values order by a, boom(a) }"), []) as { rows: unknown[] }).rows, [1, 2, 3]);
  const tied = new InMemoryEngine(new DefaultContext({ rows: [{ a: 1 }, { a: 1 }] }));
  assert.throws(() => tied.run(parse("rows { select a values order by a, boom(a) }"), []), (e: unknown) => e instanceof OqxError);
});
