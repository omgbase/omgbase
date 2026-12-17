import { describe, it, expect, afterEach } from "vitest";
import { Store } from "../core/store/store.js";
import { ensureRepo } from "../core/attach.js";
import { ingestFile } from "../core/ingest.js";
import { FilterInvalid } from "../core/filter-invalid.js";
import { oqxRun } from "./run.js";
import { docsWhere } from "./scope.js";

// The `where` scope of the resolve tools (spec/surface §4 "Scope", 6.21). The
// cross-engine contract is `reads::resolve-scoped-by-where`; these pin what a
// fixture's error outcome does not record — the messages — and that the scope
// is the `docs { where … }` block and nothing else.

let store: Store | undefined;
afterEach(() => { store?.close(); store = undefined; });

function seed(): string {
  store = new Store({ path: ":memory:" });
  const repoId = ensureRepo(store, "t", "/tmp");
  ingestFile(store, repoId, "projects/kiln/hearth.md", "---\nlayer: canon\ntype: feature\n---\n# Hearth\n");
  ingestFile(store, repoId, "projects/kiln/flue.md", "---\nlayer: draft\ntype: feature\n---\n# Flue\n");
  ingestFile(store, repoId, "projects/forge/anvil.md", "---\nlayer: canon\n---\n# Anvil\n");
  return repoId;
}

const paths = (ids: Set<string>): string[] =>
  [...ids].map((id) => (store!.db.prepare("SELECT path FROM docs WHERE doc_id = ?").get(id) as { path: string }).path).sort();

async function refusal(repoId: string, predicate: string, request?: Record<string, unknown>): Promise<FilterInvalid> {
  try {
    await docsWhere(store!, repoId, predicate, request ? { request } : {});
  } catch (e) {
    if (e instanceof FilterInvalid) return e;
    throw e;
  }
  throw new Error(`expected ${JSON.stringify(predicate)} to be refused`);
}

describe("docsWhere", () => {
  it("yields exactly the documents `docs { where <predicate> }` yields, unpaged", async () => {
    const repoId = seed();
    for (const predicate of [
      'layer == "canon"',
      '_path.startsWith("/projects/kiln/") and layer in ("proposed", "canon")',
      'not _path.startsWith("/projects/kiln/")',
      "type == null",
      '_title == "Flue" or _title == "Anvil"',
      '_path.startsWith("/nowhere/")',
    ]) {
      const viaQuery = oqxRun(store!, repoId, `docs { where ${predicate} }`, { limit: 1000 }).hits.map((h) => String(h._id)).sort();
      expect([...(await docsWhere(store!, repoId, predicate))].sort(), predicate).toEqual(viaQuery);
    }
    expect(paths(await docsWhere(store!, repoId, '  layer == "canon" and type == "feature"  '))).toEqual(["projects/kiln/hearth.md"]);
  });

  it("refuses a parse error with the parser's message, its offset counted in the predicate as written", async () => {
    const repoId = seed();
    const e = await refusal(repoId, "layer ==");
    expect(e.reason.startsWith("where: ")).toBe(true);
    expect(e.hint).toBe("OQX");
    // The parser stopped at the wrapper's closing brace: the end of the predicate (8), not 21 in the wrapped block —
    // and the caller wrote no `}`, so the message does not name one.
    expect(e.reason).toBe("where: unexpected end of the predicate — expected a value (at offset 8)");
    expect((await refusal(repoId, "nosuch ==")).reason).toBe("where: unexpected end of the predicate — expected a value (at offset 9)");
  });

  it("refuses the keyword repeated, with the corrected call as `fix`; and anything beyond the predicate", async () => {
    const repoId = seed();
    const kw = await refusal(repoId, 'where layer == "canon"', { query: "x", where: 'where layer == "canon"' });
    expect(kw.reason).toBe("where: the value is the predicate itself — drop the leading `where`");
    expect(kw.fix).toBe('{"query":"x","where":"layer == \\"canon\\""}');
    for (const smuggled of ['layer == "canon" order by _path', 'layer == "canon" limit 1', "select _title where true", 'layer == "canon" } blocks { where true']) {
      const e = await refusal(repoId, smuggled);
      expect(e.reason.startsWith("where: "), smuggled).toBe(true);
    }
    expect((await refusal(repoId, "   ")).reason).toContain("where: empty");
  });

  it("refuses a name no document carries (a scope does not hint)", async () => {
    const repoId = seed();
    const e = await refusal(repoId, 'layerr == "canon"');
    expect(e.reason.startsWith("where: ")).toBe(true);
    expect(e.reason).toContain("layerr");
  });
});
