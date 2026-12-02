// The store-backed indexes behind `makeStoreContext().indexFor` (store-index.ts):
// a nested block over a root scan with a correlated or constant equality is
// answered by ONE indexed statement per probe and the root is never read whole.
// The differential suite (corpus/oqx/conformance.test.ts) proves the results do
// not change; this file proves the WORK changed — which statements ran, that the
// scan did not, that typed equality and the absent fallback hold against the
// naive engine — and that the correlated shape stays fast at a few thousand docs.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, InMemoryEngine } from "@omgbase/oqx";
import type { TraceEvent, OqxResult } from "@omgbase/oqx";
import { Store } from "../core/store/store.js";
import { ensureRepo } from "../core/attach.js";
import { ingestFile } from "../core/ingest.js";
import { processCheckpoint } from "../sync/checkpoint.js";
import { makeStoreContext } from "./context.js";
import { indexablePaths } from "./store-index.js";
import { oqxRun } from "./run.js";
import "../format/index.js";

const DIR = fileURLToPath(new URL("../../corpus/oqx/fixtures/alchemy/", import.meta.url));
function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir)) { const f = join(dir, e); if (statSync(f).isDirectory()) out.push(...walk(f)); else if (e.endsWith(".md")) out.push(f); }
  return out.sort();
}

/** Every SQL text prepared on `store.db` while `fn` runs. */
function prepared(store: Store, fn: () => void): string[] {
  const db = store.db as unknown as { prepare: (sql: string) => unknown };
  const orig = db.prepare.bind(store.db);
  const seen: string[] = [];
  db.prepare = (sql: string) => { seen.push(sql.replace(/\s+/g, " ").trim()); return orig(sql); };
  try { fn(); } finally { db.prepare = orig; }
  return seen;
}

// The root-scan shape of sql/scan.ts (`SELECT ${COLS[t]} FROM ${FROM[t]} … ORDER BY`).
const SCAN = /^SELECT (d\.\*|[bne]\.\*, d\.path AS __path) FROM (docs|blocks|nodes|edges) [dbne]\b.*ORDER BY/;
const isScan = (sql: string): boolean => SCAN.test(sql) && !/= \?\s*ORDER BY|IN \(SELECT|CROSS JOIN/.test(sql);

function engineRun(store: Store, repoId: string, q: string, opts: { naive?: boolean } = {}): { result: OqxResult; events: TraceEvent[] } {
  const events: TraceEvent[] = [];
  const engine = new InMemoryEngine(makeStoreContext(store, repoId), opts.naive ? { rules: [] } : { trace: (e) => events.push(e) });
  return { result: engine.run(parse(q), []), events };
}

describe("store-backed indexes for correlated blocks over a root scan", () => {
  let store: Store, repoId: string;
  beforeAll(() => {
    store = new Store({ path: ":memory:" });
    repoId = ensureRepo(store, "alchemy", DIR);
    processCheckpoint(store, repoId, DIR, walk(DIR).map((f) => ({ path: relative(DIR, f) })));
  });
  afterAll(() => store.close());

  it("indexFor answers for a root-scan handle on an indexable path, and for nothing else", () => {
    const ctx = makeStoreContext(store, repoId);
    const repo = ctx.rootObject!();
    const docs = ctx.get(repo, "docs");
    expect(ctx.indexFor!(docs, ["_path"])?.lookupRows).toBeTypeOf("function");
    expect(ctx.indexFor!(docs, ["_path"])).toBe(ctx.indexFor!(docs, ["_path"])); // one index per (target, path)
    expect(ctx.get(repo, "docs")).toBe(docs); // one handle per target per context
    expect(ctx.indexFor!(docs, ["_id"])).toBeDefined();
    expect(ctx.indexFor!(docs, ["type"])).toBeDefined(); // a property
    expect(ctx.indexFor!(docs, ["_title"])).toBeDefined(); // the computed scalar (the `_title` property row)
    expect(ctx.indexFor!(docs, ["title"])).toBeDefined(); // a bare name is an authored-property probe (5.0: nothing is reserved)
    expect(ctx.indexFor!(docs, ["_format"])).toBeUndefined(); // a column without an index
    expect(ctx.indexFor!(docs, ["_tags"])).toBeUndefined(); // list-valued
    expect(ctx.indexFor!(docs, ["_out_links"])).toBeUndefined(); // a relation
    expect(ctx.indexFor!(docs, ["_raw"])).toBeUndefined(); // an attribute without an index, never a property probe
    expect(ctx.indexFor!(docs, ["_data"])).toBeUndefined(); // a source handle
    expect(ctx.indexFor!(docs, ["meta", "id"])).toBeUndefined(); // multi-segment
    expect(ctx.indexFor!(ctx.root("links"), ["_dst_id"])).toBeDefined(); // a bare root at the root scope
    expect(ctx.indexFor!(ctx.get(repo, "links"), ["_predicate"])).toBeUndefined(); // no leading index
    expect(ctx.indexFor!(ctx.get(repo, "blocks"), ["_doc_id"])).toBeDefined();
    expect(ctx.indexFor!(ctx.get(repo, "nodes"), ["_name"])).toBeDefined();
    // a relation's rows are an ordinary array: the engine indexes those itself
    const index = ctx.get((docs as unknown[])[0], "_out_links");
    expect(ctx.indexFor!(index, ["_path"])).toBeUndefined();
    expect(indexablePaths("links")).toEqual(["_id", "_doc_id", "_dst_id", "_path", "_dst_path"]);
    expect(indexablePaths("docs")).toEqual(["_id", "_path", "_title", "<property key>"]);
  });

  it("a correlated block over ^docs probes SQLite per outer row and never runs the docs scan", () => {
    const q = 'select _path, same_type: ^docs collect { _path values where type == ^type && _path != ^_path } from docs';
    let out!: { result: OqxResult; events: TraceEvent[] };
    const sql = prepared(store, () => { out = engineRun(store, repoId, q); });
    const rows = out.result.consumer === "collect" ? out.result.rows : [];
    expect(rows.length).toBeGreaterThan(10);
    // every outer row was answered by a direct lookup (no index built, no bucket probe)
    const lookups = out.events.filter((e) => e.kind === "lookup");
    expect(lookups.length).toBe(rows.length);
    expect(lookups.every((e) => e.kind === "lookup" && e.path[0] === "type")).toBe(true);
    expect(out.events.filter((e) => e.kind === "index" || e.kind === "probe" || e.kind === "fallback")).toEqual([]);
    // the top-level `from docs` scanned docs ONCE; the nested `^docs` never did
    const scans = sql.filter(isScan);
    expect(scans).toHaveLength(1);
    expect(scans[0]).toMatch(/^SELECT d\.\* FROM docs d\b/);
    // the probe statement is the indexed property lookup, prepared once (cached per index)
    const probes = sql.filter((s) => /FROM properties p CROSS JOIN docs d ON d\.doc_id = p\.doc_id WHERE p\.repo_id = \? AND p\.key = \? AND p\.type = 'string' AND p\.val_text = \?/.test(s));
    expect(probes).toHaveLength(1);
    // substances see the other four substances, in (path, id) order
    const salt = rows.find((r) => (r as { _path: string })._path === "/substances/salt.md") as { same_type: string[] };
    expect(salt.same_type).toEqual(["/substances/mercury.md", "/substances/philosophers-stone.md", "/substances/prima-materia.md", "/substances/sulphur.md"]);
    // and the whole thing equals the naive engine
    expect(out.result).toEqual(engineRun(store, repoId, q, { naive: true }).result);
  });

  it("an `or` of two equalities over ^docs is the union of two indexed probes: no property read per scanned row", () => {
    // a rollup: each document with itself and the documents of its own type
    const q = 'select _path, n: ^docs count { where _path == ^_path or type == ^type } from docs';
    let out!: { result: OqxResult; events: TraceEvent[] };
    const sql = prepared(store, () => { out = engineRun(store, repoId, q); });
    const rows = out.result.consumer === "collect" ? (out.result.rows as { _path: string; n: number }[]) : [];
    expect(rows.length).toBeGreaterThan(10);
    // one union per outer row, over both arms; nothing fell back to the scan
    const unions = out.events.filter((e) => e.kind === "union");
    expect(unions).toHaveLength(rows.length);
    expect(unions.every((e) => e.kind === "union" && e.paths.map((p) => p[0]).join() === "_path,type")).toBe(true);
    expect(out.events.filter((e) => e.kind === "fallback")).toEqual([]);
    // the arms are the two indexed statements, each prepared once …
    expect(sql.filter((s) => /FROM docs d WHERE .*d\.path = \? ORDER BY/.test(s))).toHaveLength(1);
    expect(sql.filter((s) => /FROM properties p CROSS JOIN docs d .*p\.val_text = \?/.test(s))).toHaveLength(1);
    // … and the residual reads `type` only for the united rows: the per-row property statement is prepared once, not once per row
    expect(sql.filter((s) => s.startsWith("SELECT * FROM properties WHERE doc_id = ? AND key = ?")).length).toBeLessThanOrEqual(2);
    // the five substances count each other; a document alone in its type counts itself
    expect(rows.find((r) => r._path === "/substances/salt.md")!.n).toBe(5);
    expect(Math.min(...rows.map((r) => r.n))).toBe(1);
    expect(out.result).toEqual(engineRun(store, repoId, q, { naive: true }).result);
  });

  it("a property read is prepared once per run and a scalar answer is read once per document and key", () => {
    // a scan that cannot use an index (`!=`): every enclosing row reads `type` of every document
    const q = 'select _path, n: ^docs count { where type != ^type } from docs';
    let out!: { result: OqxResult; events: TraceEvent[] };
    const sql = prepared(store, () => { out = engineRun(store, repoId, q); });
    const docs = (out.result.consumer === "collect" ? out.result.rows : []).length;
    expect(docs).toBeGreaterThan(10);
    // one statement text, however many of the docs × docs reads ran
    expect(sql.filter((s) => s.startsWith("SELECT * FROM properties WHERE doc_id = ? AND key = ? ORDER BY ") && s.endsWith(", ord"))).toHaveLength(1);
    expect(out.result).toEqual(engineRun(store, repoId, q, { naive: true }).result);
    // a list-valued key is decoded afresh on every read: two reads are two arrays (SEMANTICS §5 compares by reference)
    const lists = engineRun(store, repoId, 'docs { select _path where tags == tags }').result;
    expect(lists.consumer === "collect" ? lists.rows.filter((r) => (r as { _path: string })._path === "/processes/calcination.md") : []).toEqual([]);
  });

  it("an edges-target correlated block is answered from idx_edges_dst; blocks from idx_blocks_doc; nodes from idx_nodes_kind", () => {
    const cases: [string, RegExp][] = [
      ['select _path, inbound: ^links collect { _doc_id values where _dst_id == ^_id } from docs', /e\.dst_node = \? ORDER BY/],
      ['select _id, paragraphs: ^blocks collect { _ordinal values where _doc_id == ^_doc_id && _type == "paragraph" } from blocks where _type == "heading"', /b\.doc_id = \? ORDER BY/],
      ['select _name, same_kind: ^nodes collect { _name values where _kind == ^_kind && _doc_id == ^_doc_id } from nodes where _kind == "md:section"', /n\.kind = \? ORDER BY/],
    ];
    for (const [q, probe] of cases) {
      let out!: { result: OqxResult; events: TraceEvent[] };
      const sql = prepared(store, () => { out = engineRun(store, repoId, q); });
      expect(sql.filter(isScan), q).toHaveLength(1); // the top-level source only
      expect(sql.some((s) => probe.test(s)), q).toBe(true);
      expect(out.events.filter((e) => e.kind === "lookup").length, q).toBeGreaterThan(0);
      expect(out.events.filter((e) => e.kind === "index" || e.kind === "fallback"), q).toEqual([]);
      expect(out.result, q).toEqual(engineRun(store, repoId, q, { naive: true }).result);
    }
  });

  it("a key lookup over a root is one id probe: `docs[\"<id>\"]` never reads the root whole (spec/surface §1.8)", () => {
    const ctx = makeStoreContext(store, repoId);
    const docs = ctx.get(ctx.rootObject!(), "docs");
    // The identity index IS the `_id` index; the revisions scan has none.
    expect(ctx.indexFor!(docs, ["$key"])).toBe(ctx.indexFor!(docs, ["_id"]));
    expect(ctx.indexFor!(ctx.get(ctx.rootObject!(), "blocks"), ["$key"])?.lookupRows).toBeTypeOf("function");
    expect(ctx.indexFor!(ctx.get(ctx.rootObject!(), "revisions"), ["$key"])).toBeUndefined();
    const id = String(oqxRun(store, repoId, 'docs first { select _id values where _path == "/texts/emerald-tablet.md" }').values![0]);
    const cases: [string, string, number][] = [
      [`docs["${id}"] { select _title }`, `docs { select _title where _id == "${id}" }`, 0],
      [`blocks { select t: ^docs["${id}"]._title where _type == "heading" }`, `blocks { select t: ^docs[_id == "${id}"]._title where _type == "heading" }`, 1],
      [`docs["d_nope"] { select _title }`, `docs { select _title where _id == "d_nope" }`, 0],
    ];
    for (const [q, same, scans] of cases) {
      let out!: { result: OqxResult; events: TraceEvent[] };
      const sql = prepared(store, () => { out = engineRun(store, repoId, q); });
      expect(sql.filter(isScan), q).toHaveLength(scans); // at most the top-level source
      expect(sql.some((s) => /d\.doc_id = \? ORDER BY/.test(s)), q).toBe(true);
      expect(out.events.filter((e) => e.kind === "lookup" && e.path.join() === "$key").length, q).toBeGreaterThan(0);
      // The same rows as the `_id` predicate finds (one row is one record: `single`).
      const rows = (r: OqxResult): unknown[] => (r.consumer === "collect" ? r.rows : []);
      expect(rows(out.result), q).toEqual(rows(engineRun(store, repoId, same, { naive: true }).result));
    }
  });

  it("typed equality: a number probe reaches val_num, a string val_text, a boolean val_bool; other kinds match nothing", () => {
    const ctx = makeStoreContext(store, repoId);
    const docs = ctx.get(ctx.rootObject!(), "docs");
    const era = ctx.indexFor!(docs, ["era"])!;
    const paths = (rows: Iterable<unknown>): unknown[] => Array.from(rows, (r) => ctx.get(r, "_path"));
    expect(paths(era.lookupRows!(800))).toEqual(["/practitioners/jabir-ibn-hayyan.md", "/texts/emerald-tablet.md"]);
    expect(paths(era.lookupRows!(-0))).toEqual([]);
    expect(paths(era.lookupRows!("800"))).toEqual([]); // §5: a string never equals a number
    expect(paths(era.lookupRows!(NaN))).toEqual([]);
    expect(paths(era.lookupRows!(true))).toEqual([]);
    expect(paths(era.lookupRows!({}))).toEqual([]);
    const type = ctx.indexFor!(docs, ["type"])!;
    expect(paths(type.lookupRows!("text"))).toEqual(["/texts/emerald-tablet.md", "/texts/mutus-liber.md"]);
    expect(paths(type.lookupRows!(1))).toEqual([]);
    // a column probe: only strings — and for `path` only the reference form
    // (spec/surface §1 "Paths"): `path` reads `/index.md`, so a bare probe equals no row
    const path = ctx.indexFor!(docs, ["_path"])!;
    expect(paths(path.lookupRows!("/index.md"))).toEqual(["/index.md"]);
    expect(paths(path.lookupRows!("index.md"))).toEqual([]);
    expect(paths(path.lookupRows!(5))).toEqual([]);
    // the absent probe is the fallback: the documents LACKING the key (and null scalars)
    const all = Array.from(ctx.toRows(docs));
    const lacking = paths(all.filter((r) => ctx.get(r, "era") == null));
    expect(lacking.length).toBeGreaterThan(5);
    const scan = prepared(store, () => {
      expect(paths(era.lookupRows!(null))).toEqual(lacking);
      expect(paths(era.lookupRows!(undefined))).toEqual(lacking);
    });
    expect(scan.filter(isScan)).toHaveLength(0); // the handle was already read above; the fallback reuses it
    // `lookup` (positions) agrees with `lookupRows`
    expect(era.lookup(800).map((i) => ctx.get(all[i], "_path"))).toEqual(paths(era.lookupRows!(800)));
    expect(type.lookup("nope")).toEqual([]);
  });

  it("the runner path: planned and in-memory agree and the in-memory run uses the indexes", () => {
    const q = 'select _path, cited: ^docs collect { _path where _out_links exists { where _dst_path == ^^_path } } from docs where type == "substance"';
    const planned = oqxRun(store, repoId, q, { limit: 100 });
    const memory = oqxRun(store, repoId, q, { limit: 100, plan: false });
    expect(planned).toEqual(memory);
    expect(planned.hits.length).toBe(5);
    // this shape is NOT index-answerable (the inner block's receiver is a per-row
    // relation), but `^docs` is now ONE handle per run: the top-level
    // `from docs` and the nested receiver share a single SELECT (was one per outer row)
    const sql = prepared(store, () => { oqxRun(store, repoId, q, { limit: 100, plan: false }); });
    expect(sql.filter(isScan).length).toBe(1);
  });
});

describe("foreign-key elimination (spec/surface §1, 3.0) — the owner's identity costs no lookup", () => {
  let store: Store, repoId: string;
  beforeAll(() => {
    store = new Store({ path: ":memory:" });
    repoId = ensureRepo(store, "fk", DIR);
    processCheckpoint(store, repoId, DIR, walk(DIR).map((f) => ({ path: relative(DIR, f) })));
  });
  afterAll(() => store.close());
  const ownerLoad = /^SELECT \* FROM docs WHERE doc_id = \?$/;
  const blockLoad = /^SELECT b\.\*, d\.path AS __path FROM blocks b JOIN docs d ON d\.doc_id = b\.doc_id WHERE b\.block_id = \?$/;

  it("_doc._id / _doc._path on blocks and edges read the row's own columns; _doc.<column> still loads the document", () => {
    for (const target of ["blocks", "links"]) {
      const q = `select a: _doc._id, b: _doc_id, c: _doc._path, d: _path from ${target}`;
      let out!: { result: OqxResult; events: TraceEvent[] };
      const sql = prepared(store, () => { out = engineRun(store, repoId, q); });
      const rows = (out.result.consumer === "collect" ? out.result.rows : []) as { a: string; b: string; c: string; d: string }[];
      expect(rows.length, target).toBeGreaterThan(10);
      expect(rows.every((r) => r.a === r.b && r.c === r.d), target).toBe(true);
      expect(sql.filter((s) => ownerLoad.test(s)), target).toHaveLength(0);
      const viaOwner = prepared(store, () => engineRun(store, repoId, `select f: _doc._format from ${target}`)); // a document COLUMN loads the owner (a property read needs only the id)
      expect(viaOwner.filter((s) => ownerLoad.test(s)).length, target).toBeGreaterThan(0);
    }
  });

  it("_block._id / _block._path / _block._doc_id on nodes read the node's own columns; _block._text still loads the block", () => {
    const q = 'select a: _block._id, b: _block_id, c: _block._path, d: _path, e: _block._doc_id, f: _doc_id from nodes where _kind == "md:task"';
    let out!: { result: OqxResult; events: TraceEvent[] };
    const sql = prepared(store, () => { out = engineRun(store, repoId, q); });
    const rows = (out.result.consumer === "collect" ? out.result.rows : []) as Record<string, string>[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.a === r.b && r.c === r.d && r.e === r.f)).toBe(true);
    expect(sql.filter((s) => blockLoad.test(s))).toHaveLength(0);
    const viaOwner = prepared(store, () => engineRun(store, repoId, 'select t: _block._text from nodes where _kind == "md:task"'));
    expect(viaOwner.filter((s) => blockLoad.test(s)).length).toBeGreaterThan(0);
  });

  it("planned and in-memory agree over the reach-through identity", () => {
    const q = 'select a: _doc._id, p: _doc._path from blocks where _doc._id == "d_0" && _doc._path == "/index.md"';
    expect(oqxRun(store, repoId, q, { limit: 200 })).toEqual(oqxRun(store, repoId, q, { limit: 200, plan: false }));
  });
});

describe.skipIf(!!process.env.CI)("perf: a correlated block over ~5k documents", () => {
  const N = 5000;
  let store: Store, repoId: string;
  beforeAll(() => {
    store = new Store({ path: ":memory:" });
    repoId = ensureRepo(store, "perf", "/tmp");
    const t0 = performance.now();
    store.db.transaction(() => {
      for (let i = 0; i < N; i++) {
        const customer = i % 10 === 0;
        const body = customer
          ? `---\ntype: customer\nname: Customer ${i}\n---\n\n# Customer ${i}\n`
          : `---\ntype: order\ncustomer: /customers/c${i - (i % 10)}.md\nseq: ${i}\n---\n\n# Order ${i}\n`;
        ingestFile(store, repoId, customer ? `customers/c${i}.md` : `orders/o${i}.md`, body);
      }
    })();
    console.info(`ingested ${N} docs in ${(performance.now() - t0).toFixed(0)} ms`);
  });
  afterAll(() => store.close());

  it("orders per customer: 500 outer rows × 4,500 candidates in well under a second (indexed probe, no scan)", () => {
    const q = 'select name, orders: ^docs collect { _path where type == "order" && customer == ^_path } from docs where type == "customer"';
    let out!: { result: OqxResult; events: TraceEvent[] };
    const t0 = performance.now();
    const sql = prepared(store, () => { out = engineRun(store, repoId, q); });
    const ms = performance.now() - t0;
    const rows = out.result.consumer === "collect" ? out.result.rows : [];
    expect(rows).toHaveLength(N / 10);
    expect((rows[0] as { orders: unknown[] }).orders).toHaveLength(9);
    expect(sql.filter(isScan)).toHaveLength(1); // the top-level `from docs` only
    expect(out.events.filter((e) => e.kind === "lookup")).toHaveLength(N / 10);
    expect(out.events.filter((e) => e.kind === "lookup" && e.path[0] === "customer")).toHaveLength(N / 10);
    console.info(`correlated probe over ${N} docs: ${ms.toFixed(0)} ms (${rows.length} probes)`);
    expect(ms).toBeLessThan(3000);
  });
});
