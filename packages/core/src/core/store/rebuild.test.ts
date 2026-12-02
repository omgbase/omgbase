import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "./store.js";
import { ensureRepo } from "../attach.js";
import { processCheckpoint } from "../../sync/checkpoint.js";
import { rebuildIndex } from "./rebuild.js";

let dir: string;
let store: Store;
let repoId: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omgbase-rebuild-"));
  store = new Store({ path: ":memory:" });
  repoId = ensureRepo(store, "t", dir);
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

function seed(): void {
  writeFileSync(join(dir, "a.md"), "# Doc\n\n## Section One\n\nbody with a [link](/b.md)\n\n- [ ] a task\n\n## Section Two\n\nmore body text here\n");
  writeFileSync(join(dir, "b.md"), "# B\n\nreferences [a](/a.md)\n");
  processCheckpoint(store, repoId, dir, [{ path: "a.md" }, { path: "b.md" }]);
}

function snapshot(table: string): unknown[] {
  return store.db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2, 3`).all();
}
function ftsCount(): number {
  return (store.db.prepare("SELECT count(*) c FROM blocks_fts").get() as { c: number }).c;
}

const FENCES = "# Fences\n\n```liquid #packages\n{{ x }}\n```\n\n```liquid template #card\ny\n```\n\n> ```oqx view #leads\n> docs {\n>   // contacts\n>   where type == \"contact\"\n> }\n> ```\n\n```oqx view #caf\u00e9s_x\ndocs count\n```\n\n```oqx view #total\ndocs count { where _title == \"caf\u00e9\" }\n```\n\n```liquid\nplain\n```\n\nSee [b](/b.md) ^anchor\n";

describe("rebuild-index — named-fence nodes from stored blocks (spec/graph §2.4)", () => {
  const fenceNodes = (): unknown[] =>
    store.db.prepare("SELECT node_id, repo_id, doc_id, block_id, kind, name, value, span_start, span_end, attrs FROM nodes WHERE kind IN ('md:view', 'md:named_fence') ORDER BY node_id").all();
  const otherNodes = (): unknown[] =>
    store.db.prepare("SELECT rowid, * FROM nodes WHERE kind NOT IN ('md:view', 'md:named_fence') ORDER BY rowid").all();
  const ftsHits = (term: string): number =>
    (store.db.prepare("SELECT count(*) c FROM nodes_fts WHERE nodes_fts MATCH ?").get(term) as { c: number }).c;
  const seedFences = (): void => {
    writeFileSync(join(dir, "f.md"), FENCES);
    writeFileSync(join(dir, "b.md"), "# B\n");
    processCheckpoint(store, repoId, dir, [{ path: "f.md" }, { path: "b.md" }]);
  };

  it("a document ingested before the kinds existed gains its nodes without an edit", () => {
    seedFences();
    const before = fenceNodes();
    expect(before.length).toBe(4);
    const others = otherNodes();
    // the state an older engine left: no named-fence node, the rest as ingested
    for (const r of store.db.prepare("SELECT rowid, name, value FROM nodes WHERE kind IN ('md:view', 'md:named_fence')").all() as { rowid: number; name: string | null; value: string | null }[]) {
      store.db.prepare("INSERT INTO nodes_fts(nodes_fts, rowid, name, value) VALUES('delete', ?, ?, ?)").run(r.rowid, r.name ?? "", r.value ?? "");
    }
    store.db.prepare("DELETE FROM nodes WHERE kind IN ('md:view', 'md:named_fence')").run();
    expect(ftsHits("packages")).toBe(0);
    rebuildIndex(store, "all");
    expect(fenceNodes()).toEqual(before);
    expect(otherNodes()).toEqual(others);
    expect(ftsHits("packages")).toBe(1);
  });

  it("is a no-op on nodes that already equal the derivation, and repairs a stale one", () => {
    seedFences();
    const before = fenceNodes();
    const rowids = store.db.prepare("SELECT rowid FROM nodes ORDER BY rowid").all();
    rebuildIndex(store, "all");
    expect(fenceNodes()).toEqual(before);
    expect(store.db.prepare("SELECT rowid FROM nodes ORDER BY rowid").all()).toEqual(rowids);
    store.db.prepare("UPDATE nodes SET name = 'stale' WHERE kind = 'md:named_fence' AND name = 'card'").run();
    rebuildIndex(store, "all");
    expect(fenceNodes()).toEqual(before);
    // a single-family rebuild leaves the nodes alone
    store.db.prepare("DELETE FROM nodes WHERE kind = 'md:named_fence'").run();
    rebuildIndex(store, "sections");
    expect(fenceNodes().length).toBe(2);
  });
});

describe("rebuild-index — data-fence nodes from stored blocks (spec/graph §2.4, 3.4)", () => {
  const DATA = "# Data\n\n```yaml data #rec\ncompany: abc corp\n```\n\n```json data\n{ \"team\": \"platform\" }\n```\n\n```yaml data #broken\na: [1\n```\n\n> ```yaml data\n> - not\n> - a mapping\n> ```\n";
  const dataNodes = (): { kind: string; name: string | null; attrs: string }[] =>
    store.db.prepare("SELECT node_id, repo_id, doc_id, block_id, kind, name, value, span_start, span_end, attrs FROM nodes WHERE kind IN ('md:named_fence', 'md:data') ORDER BY node_id").all() as { kind: string; name: string | null; attrs: string }[];

  it("re-derives md:data and the named data fences, with their diagnostics, and repairs a stale one", () => {
    writeFileSync(join(dir, "d.md"), DATA);
    processCheckpoint(store, repoId, dir, [{ path: "d.md" }]);
    const before = dataNodes();
    expect(before.map((n) => [n.kind, n.name, JSON.parse(n.attrs)]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))).toEqual([
      ["md:data", null, { lang: "json", role: "data" }],
      ["md:data", null, { lang: "yaml", role: "data", error: "not a mapping" }],
      ["md:named_fence", "broken", { lang: "yaml", role: "data", error: "does not parse as YAML" }],
      ["md:named_fence", "rec", { lang: "yaml", role: "data" }],
    ]);
    const properties = store.db.prepare("SELECT * FROM properties ORDER BY prop_id").all();
    // the state an engine before graph 3.4 left: no md:data node, no diagnostic
    for (const r of store.db.prepare("SELECT rowid, name, value FROM nodes WHERE kind = 'md:data'").all() as { rowid: number; name: string | null; value: string | null }[]) {
      store.db.prepare("INSERT INTO nodes_fts(nodes_fts, rowid, name, value) VALUES('delete', ?, ?, ?)").run(r.rowid, r.name ?? "", r.value ?? "");
    }
    store.db.prepare("DELETE FROM nodes WHERE kind = 'md:data'").run();
    store.db.prepare("UPDATE nodes SET attrs = '{\"lang\":\"yaml\",\"role\":\"data\"}' WHERE kind = 'md:named_fence'").run();
    rebuildIndex(store, "all");
    expect(dataNodes()).toEqual(before);
    // the rebuild re-derives nodes only: properties are the ingest's
    expect(store.db.prepare("SELECT * FROM properties ORDER BY prop_id").all()).toEqual(properties);
    // equal nodes are left as they are
    const rowids = store.db.prepare("SELECT rowid FROM nodes ORDER BY rowid").all();
    rebuildIndex(store, "all");
    expect(store.db.prepare("SELECT rowid FROM nodes ORDER BY rowid").all()).toEqual(rowids);
  });
});

describe("rebuild-index — drop-and-rebuild equivalence (02 §6, invariant #8)", () => {
  it("sections rebuild byte-identically", () => {
    seed();
    const before = snapshot("sections");
    store.db.prepare("DELETE FROM sections").run();
    rebuildIndex(store, "sections");
    expect(snapshot("sections")).toEqual(before);
  });

  it("doc_edges rebuild byte-identically", () => {
    seed();
    const before = snapshot("doc_edges");
    store.db.prepare("DELETE FROM doc_edges").run();
    rebuildIndex(store, "edges");
    expect(snapshot("doc_edges")).toEqual(before);
  });

  it("block_changes rebuild from dispositions byte-identically", () => {
    seed();
    const before = snapshot("block_changes");
    store.db.prepare("DELETE FROM block_changes").run();
    rebuildIndex(store, "block_changes");
    expect(snapshot("block_changes")).toEqual(before);
  });

  it("fts rebuilds and still matches queries", () => {
    seed();
    const before = ftsCount();
    store.db.exec("INSERT INTO blocks_fts(blocks_fts) VALUES('delete-all')");
    rebuildIndex(store, "fts");
    expect(ftsCount()).toBe(before);
    const hit = store.db.prepare("SELECT count(*) c FROM blocks_fts WHERE blocks_fts MATCH 'task'").get() as { c: number };
    expect(hit.c).toBeGreaterThan(0);
  });

  it("rebuild all leaves every derived table equivalent", () => {
    seed();
    const secs = snapshot("sections");
    const edges = snapshot("doc_edges");
    const changes = snapshot("block_changes");
    store.db.prepare("DELETE FROM sections").run();
    store.db.prepare("DELETE FROM doc_edges").run();
    store.db.prepare("DELETE FROM block_changes").run();
    rebuildIndex(store, "all");
    expect(snapshot("sections")).toEqual(secs);
    expect(snapshot("doc_edges")).toEqual(edges);
    expect(snapshot("block_changes")).toEqual(changes);
  });
});
