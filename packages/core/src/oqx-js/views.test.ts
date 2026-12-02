// Named views at the query surface (views.ts, context.ts; spec/surface §1.6).
// The behavior is pinned by `spec/surface/cases/views.json` and the planned ==
// in-memory proof by corpus/oqx/conformance.test.ts; this file pins the WORK:
// that the planner and the store index stand aside for a view name and for
// nothing else, that a view nobody reads is never evaluated, and that a view
// is evaluated once per run.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { parse } from "@omgbase/oqx";
import { Store } from "../core/store/store.js";
import { ensureRepo } from "../core/attach.js";
import { ingestFile } from "../core/ingest.js";
import { makeStoreContext } from "./context.js";
import { SQLiteQueryPlanner } from "./planner.js";
import { oqxRun } from "./run.js";
import { newViewRuntime, readsViewName, VIEW_DEPTH_LIMIT } from "./views.js";
import { viewName } from "../graph/views.js";
import { rebuildIndex } from "../core/store/rebuild.js";
import "../format/index.js";

const fence = (name: string, body: string): string => "```oqx view #" + name + "\n" + body + "\n```\n";

/** Every SQL text prepared on `store.db` while `fn` runs. */
function prepared(store: Store, fn: () => void): string[] {
  const db = store.db as unknown as { prepare: (sql: string) => unknown };
  const orig = db.prepare.bind(store.db);
  const seen: string[] = [];
  db.prepare = (sql: string) => { seen.push(sql.replace(/\s+/g, " ").trim()); return orig(sql); };
  try { fn(); } finally { db.prepare = orig; }
  return seen;
}

describe("named views", () => {
  let store: Store, repoId: string;
  beforeAll(() => {
    store = new Store({ path: ":memory:" });
    repoId = ensureRepo(store, "views", null);
    ingestFile(store, repoId, "contacts/ada.md", "---\ntype: contact\nstage: lead\n---\n# Ada\n");
    ingestFile(store, repoId, "contacts/ben.md", "---\ntype: contact\nstage: customer\n---\n# Ben\n");
    ingestFile(store, repoId, "board.md", "---\ntype: board\n---\n# Board\n\n" + fence("leads", 'docs { where type == "contact" and stage == "lead" }') + "\n" + fence("broken", "docs { where }"));
  });
  afterAll(() => store.close());

  it("the declaring info string is exactly `oqx view #<name>`", () => {
    expect(viewName({ lang: "oqx", info: "view #leads" })).toBe("leads");
    expect(viewName({ lang: "oqx", info: "view #open-leads" })).toBe("open-leads");
    for (const attrs of [{ lang: "oqx" }, { lang: "oqx", info: "#leads" }, { lang: "oqx", info: "view leads" }, { lang: "oqx", info: "view #1x" }, { lang: "oqx", info: "view #a b" }, { lang: "omg", info: "view #a" }, { info: "view #a" }]) {
      expect(viewName(attrs)).toBeNull();
    }
  });

  it("readsViewName sees a name at any depth, as a bare name, an outer name or a member, and the handle", () => {
    const names = new Set(["leads"]);
    for (const q of ['docs { leads count > 0 }', 'docs { select n: _blocks count { ^leads count > 0 } }', 'blocks { _doc.leads count > 0 }', 'docs { select _data.leads }', 'docs { select x: _views.other }', 'docs { order by leads count }', 'docs { select x: $it["leads"] }', 'docs { select x: _views["other"] }', 'docs { select x: _fences.other }', 'docs { select x: _fences["other"]._value }', 'docs { select e: entries(_fences) }']) {
      expect(readsViewName(parse(q), names), q).toBe(true);
    }
    for (const q of ['docs { type == "contact" }', 'docs { select lead, stage where _title == "leads" }']) {
      expect(readsViewName(parse(q), names), q).toBe(false);
    }
    // 6.13: the whole `_data` holds its document's views, so in a repository
    // that declares a fence it counts; `_data.<k>` for a name no fence carries
    // is the authored read.
    for (const q of ['docs { select d: _data }', 'docs { select e: entries(_data) }', 'docs { _data != null and type == "contact" }', 'blocks { select d: _doc._data }', 'docs { select n: _blocks count { ^_data != null } }', 'docs { select d: _data, t: _data.type }', 'docs { select x: _data["leads"] }']) {
      expect(readsViewName(parse(q), names), q).toBe(true);
    }
    for (const q of ['docs { _data.type == "contact" }', 'docs { select t: _data["type"], o: _doc._data.owner }', 'docs { select f: _frontmatter, i: entries(_inline) }']) {
      expect(readsViewName(parse(q), names), q).toBe(false);
    }
    expect(readsViewName(parse("docs { select d: _data }"), new Set())).toBe(false);
  });

  it("the planner declines a query that reads a view name, and plans the same shape over any other name", () => {
    const planner = new SQLiteQueryPlanner(store, repoId);
    expect(planner.plan(parse('docs { where type == "board" }'), [])).not.toBeNull();
    expect(planner.plan(parse('docs { where type == "board" and leads count > 0 }'), [])).toBeNull();
    expect(planner.plan(parse('docs { select n: _views.leads count where type == "board" }'), [])).toBeNull();
    // 6.13: views are part of `_data` — a `_data` read of a view name and the
    // whole bag decline; a `_data` read of any other name is still pushed.
    expect(planner.plan(parse('docs { where type == "board" and _data.leads count > 0 }'), [])).toBeNull();
    expect(planner.plan(parse('docs { select n: _data["leads"] count where type == "board" }'), [])).toBeNull();
    expect(planner.plan(parse('docs { select d: _data where type == "board" }'), [])).toBeNull();
    expect(planner.plan(parse('docs { select e: entries(_data) where type == "board" }'), [])).toBeNull();
    expect(planner.plan(parse('docs { where _data.type == "board" }'), [])).not.toBeNull();
    expect(planner.plan(parse('docs { select s: _data.stage where _data.type == "contact" }'), [])).not.toBeNull();
  });

  it("`_data.<name>` produces the views of that name alone; the whole `_data` produces them all", () => {
    const one = oqxRun(store, repoId, 'docs { select n: _data.leads count, t: _data.type, k: _data["leads"] { select _path values } where _path == "/board.md" }');
    expect(one.hits).toEqual([{ _id: expect.any(String), _path: "/board.md", n: 1, t: "board", k: ["/contacts/ada.md"] }]);
    // the broken sibling is read by the whole bag only
    expect(() => oqxRun(store, repoId, 'docs { select d: _data where _path == "/board.md" }')).toThrow(/view \/board\.md#broken: /);
    expect(() => oqxRun(store, repoId, 'docs { select e: entries(_data) where _path == "/board.md" }')).toThrow(/view \/board\.md#broken: /);
    // a document without views: the authored keys, as before
    expect(oqxRun(store, repoId, 'docs { select d: _data where _path == "/contacts/ada.md" }').hits[0]!.d).toEqual({ stage: "lead", type: "contact" });
  });

  // spec/graph §2.4: a repository indexed before graph 3.3 holds fence nodes
  // of the old shape until `rebuild-index` or the next ingest of each
  // document — a view's `value` is its body with lines joined by `\n` and no
  // final line ending, its `attrs` is `{}`; a plain fence's `value` is null. A
  // view evaluates the same either way; the rebuild writes today's shape.
  it("a view node of the pre-3.3 shape evaluates identically, and rebuild-index writes today's shape", () => {
    const s = new Store({ path: ":memory:" });
    try {
      const r = ensureRepo(s, "old-shape", null);
      ingestFile(s, r, "contacts/ada.md", "---\ntype: contact\n---\n# Ada\n");
      ingestFile(s, r, "board.md", "# Board\r\n\r\n```oqx view #leads\r\ndocs {\r\n  where type == \"contact\"\r\n}\r\n```\r\n\r\n```liquid template #card\r\nx\r\n```\r\n");
      const q = 'docs { select n: leads count, paths: leads { _path values }, d: _data.leads count, card: card._attrs.lang where _path == "/board.md" }';
      const nodes = (): unknown[] => s.db.prepare("SELECT kind, name, value, attrs FROM nodes WHERE kind IN ('md:view', 'md:named_fence') ORDER BY kind, name").all();
      const now = oqxRun(s, r, q);
      const shaped = nodes();
      expect(shaped).toEqual([
        { kind: "md:named_fence", name: "card", value: "x\r\n", attrs: '{"lang":"liquid","role":"template"}' },
        { kind: "md:view", name: "leads", value: 'docs {\r\n  where type == "contact"\r\n}\r\n', attrs: '{"lang":"oqx","role":"view"}' },
      ]);
      expect(now.hits).toEqual([{ _id: expect.any(String), _path: "/board.md", n: 1, paths: ["/contacts/ada.md"], d: 1, card: "liquid" }]);
      s.db.prepare("UPDATE nodes SET value = ?, attrs = '{}' WHERE kind = 'md:view'").run('docs {\n  where type == "contact"\n}');
      s.db.prepare("UPDATE nodes SET value = NULL WHERE kind = 'md:named_fence'").run();
      expect(oqxRun(s, r, q).hits).toEqual(now.hits);
      expect(oqxRun(s, r, 'docs { select v: _fences.leads._value, c: _fences.card._value where _path == "/board.md" }').hits[0]).toMatchObject({ v: 'docs {\n  where type == "contact"\n}', c: null });
      rebuildIndex(s, "all");
      expect(nodes()).toEqual(shaped);
      expect(oqxRun(s, r, q).hits).toEqual(now.hits);
    } finally {
      s.close();
    }
  });

  it("the store index answers a property probe, and offers none for a view name", () => {
    const ctx = makeStoreContext(store, repoId);
    const docs = ctx.root("docs");
    expect(ctx.indexFor!(docs, ["stage"])).toBeDefined();
    expect(ctx.indexFor!(docs, ["leads"])).toBeUndefined();
    expect(ctx.indexFor!(docs, ["_path"])).toBeDefined();
    // …nor for a path through `_data`, whatever the name (6.13: `_data.leads` is the view too).
    expect(ctx.indexFor!(docs, ["_data", "leads"])).toBeUndefined();
    expect(ctx.indexFor!(docs, ["_data", "stage"])).toBeUndefined();
  });

  it("a view nobody reads is never evaluated: no statement reads a view's node", () => {
    const sql = prepared(store, () => {
      expect(oqxRun(store, repoId, 'docs { select _path, type where type == "board" }').hits).toEqual([{ _id: expect.any(String), _path: "/board.md", type: "board" }]);
    });
    expect(sql.filter((s) => /FROM nodes WHERE doc_id = \? AND kind = \?/.test(s))).toEqual([]);
  });

  it("a view is evaluated once per run, and again in the next run", () => {
    let prepares = 0;
    const views = newViewRuntime((source) => { prepares++; return parse(source); });
    const ctx = makeStoreContext(store, repoId, { views });
    const board = (ctx.toRows(ctx.root("docs")) as unknown[]).find((r) => ctx.get(r, "_path") === "/board.md");
    const first = ctx.get(board, "leads") as unknown[];
    expect(first.map((r) => ctx.get(r, "_path"))).toEqual(["/contacts/ada.md"]);
    expect(ctx.get(board, "leads")).toBe(first);
    expect(prepares).toBe(1);
    // A new run (a new runtime) produces it again: nothing outlives the query.
    oqxRun(store, repoId, 'docs { select n: leads count where _path == "/board.md" }');
    expect(views.values.size).toBe(1);
    expect(views.stack).toEqual([]);
  });

  it("a failed view leaves the evaluation stack empty and is not remembered", () => {
    const views = newViewRuntime(parse);
    const ctx = makeStoreContext(store, repoId, { views });
    const board = (ctx.toRows(ctx.root("docs")) as unknown[]).find((r) => ctx.get(r, "_path") === "/board.md");
    expect(() => ctx.get(board, "broken")).toThrow(/^view \/board\.md#broken: /);
    expect(views.stack).toEqual([]);
    expect(views.values.size).toBe(0);
    expect(VIEW_DEPTH_LIMIT).toBe(8);
  });
});
