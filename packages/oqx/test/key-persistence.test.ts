// A `$key` a block assigns stays with the record (SEMANTICS §16, since 0.34) at
// the host seam: what the spec fixtures cannot say, because it depends on a
// `DataContext` rather than on the language — a host that names its rows wins
// over a `$key` member, the rows it does not name fall to the record's own
// `$key` and then to the structural value, and the deprecated `identity`
// spelling behaves as `identityOf` does. (`cases/key-persistence.json` pins the
// rule under the reference `DefaultContext`, which names nothing.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { DefaultContext, InMemoryEngine, parse, resolveAliases } from "../src/index.ts";
import type { DataContext, OqxResult } from "../src/index.ts";

const value = (r: OqxResult): unknown =>
  r.consumer === "collect" ? (r.single ? r.rows[0] : r.rows) : assert.fail("not a collect");
const q = (ctx: DataContext, src: string, rules?: []): unknown =>
  value(new InMemoryEngine(ctx, rules ? { rules } : {}).run(resolveAliases(parse(src)), []));

// Store rows: each is known by its `id`, and two of them carry a `$key` member
// of their own (a host's rows may hold any property).
const docs = [
  { id: "d_1", title: "One", $key: "mine" },
  { id: "d_2", title: "Two", $key: "mine" },
  { id: "d_3", title: "Three" },
];
const named = (row: unknown): unknown =>
  row !== null && typeof row === "object" && !Array.isArray(row) && "id" in row ? (row as { id: unknown }).id : row;

/** A store-like context: an object with an `id` is one of its rows, known by
 * it; of anything else it answers the value itself — it does not name it. */
class Store extends DefaultContext {
  identityOf(row: unknown): unknown { return named(row); }
}

/** The same store through the deprecated pre-0.20 spelling. */
function legacy(roots: Record<string, unknown>): DataContext {
  const base = new DefaultContext(roots);
  return {
    root: (name) => base.root(name),
    rootObject: () => base.rootObject(),
    get: (row, key) => base.get(row, key),
    toRows: (v) => base.toRows(v),
    callFunction: (n, a) => base.callFunction(n, a),
    callMethod: (n, r, a) => base.callMethod(n, r, a),
    identity: named,
  };
}

const contexts: [string, (roots: Record<string, unknown>) => DataContext][] = [
  ["identityOf", (roots) => new Store(roots)],
  ["the deprecated identity", legacy],
];

for (const [label, make] of contexts) {
  test(`a row the host names keeps its id whatever $key it carries (${label})`, () => {
    const ctx = make({ s: { docs } });
    assert.deepEqual(q(ctx, "s { ks: docs { $key values }, n: docs count distinct { }, same: docs[0] is docs[1] }"), {
      ks: ["d_1", "d_2", "d_3"], n: 3, same: false,
    });
    // The lookup is by the host's id; the `$key` member names nothing here.
    assert.deepEqual(q(ctx, 's { a: docs["d_2"].title, b: docs["mine"] }'), { a: "Two", b: undefined });
    // A record a query derives that the host still names (it kept `id`) is the
    // host's row, though the block projected a `$key` onto it.
    assert.deepEqual(q(ctx, 's { rs: docs { $key: title, id }, ks: rs { $key values }, byId: rs["d_2"].id, byKey: rs["Two"] }'), {
      rs: [{ $key: "One", id: "d_1" }, { $key: "Two", id: "d_2" }, { $key: "Three", id: "d_3" }],
      ks: ["d_1", "d_2", "d_3"], byId: "d_2", byKey: undefined,
    });
  });

  test(`a record the host does not name is known by its own $key, then structurally (${label})`, () => {
    const ctx = make({ s: { docs } });
    // No `id` in the projection: the host answers the record itself.
    assert.deepEqual(q(ctx, 's { rs: docs { $key: title, t: title }, ks: rs { $key values }, v: rs["Two"].t, n: rs count distinct { } }'), {
      rs: [{ $key: "One", t: "One" }, { $key: "Two", t: "Two" }, { $key: "Three", t: "Three" }],
      ks: ["One", "Two", "Three"], v: "Two", n: 3,
    });
    // The store rows' own `$key` member, carried into a record the host does
    // not name: two records with one key are the same thing.
    assert.deepEqual(q(ctx, 's { rs: docs { $key: $it["$key"], t: title }, n: rs count distinct { }, kept: rs distinct { t values }, same: rs[0] is rs[1], v: rs["mine"].t }'), {
      rs: [{ $key: "mine", t: "One" }, { $key: "mine", t: "Two" }, { $key: undefined, t: "Three" }],
      n: 2, kept: ["One", "Two", "Three"], same: true, v: "One",
    });
    // No `$key` at all: structural.
    assert.deepEqual(q(ctx, "s { rs: docs { t: title }, ks: rs { $key values } }"), {
      rs: [{ t: "One" }, { t: "Two" }, { t: "Three" }], ks: [{ t: "One" }, { t: "Two" }, { t: "Three" }],
    });
  });

  test(`a walk over host rows and keyed records tells them apart (${label})`, () => {
    // `a` is a host row (known by id); its successors are records the host does
    // not name, recognised by the `$key` they carry: the second `k` is a cycle.
    const tree = [{ id: "a", next: [{ $key: "k", n: 1, next: [{ $key: "k", n: 2, next: [{ $key: "z" }] }] }] }];
    assert.deepEqual(q(make({ tree }), "tree { k: $key, n, s: $stop follow next order by $ordinal }"), [
      { k: "a", n: undefined, s: "interior" }, { k: "k", n: 1, s: "interior" }, { k: "k", n: 2, s: "cycle" },
    ]);
  });
}

test("DefaultContext names nothing: a record's own $key, else its structural value", () => {
  const ctx = new DefaultContext({ s: { docs } });
  assert.deepEqual(q(ctx, 's { ks: docs { $key values }, n: docs count distinct { }, same: docs[0] is docs[1], v: docs["mine"].title }'), {
    ks: ["mine", "mine", { id: "d_3", title: "Three" }], n: 2, same: true, v: "One",
  });
});

test("a context that answers an absent identity names the row by it, as before", () => {
  // `identityOf` is asked first and anything but the row itself is its answer —
  // an absent one included: the rule of a `$key` member is for rows the host
  // hands back unnamed.
  class Lax extends DefaultContext {
    identityOf(row: unknown): unknown { return (row as { id?: unknown } | null)?.id; }
  }
  assert.deepEqual(q(new Lax({ s: { xs: [{ $key: "a" }, { $key: "b" }] } }), "s { ks: xs { k: $key }, n: xs count distinct { } }"), {
    ks: [{ k: undefined }, { k: undefined }], n: 1,
  });
});

test("planned and naive agree on keyed records", () => {
  const roots = { s: { docs }, r: [{ want: "Two" }, { want: "Nope" }] };
  const src = 'r { want, hit: ^s.docs { $key: title, t: title }[t == ^want] { k: $key }, n: ^s.docs { $key: $it["$key"], t: title } count distinct { } }';
  for (const make of [(x: Record<string, unknown>) => new DefaultContext(x), ...contexts.map(([, m]) => m)]) {
    assert.deepEqual(q(make(roots), src), q(make(roots), src, []));
  }
  assert.deepEqual(q(new DefaultContext(roots), src), [
    { want: "Two", hit: { k: "Two" }, n: 2 }, { want: "Nope", hit: null, n: 2 },
  ]);
});
