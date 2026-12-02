import type { Database } from "better-sqlite3";
import { hashHex } from "../hash.js";
import { DATA_KIND, DERIVED_FENCE_KINDS, dataFence, fenceNodeAttrs, fenceNodeKind, fenceSource, namedFence } from "../fences.js";
import { dataFenceValue } from "../data-fences.js";
import type { ProjectedNode } from "../../format/adapter.js";
import { codeUnitSpanToBytes } from "../utf8.js";

function mintNodeId(docId: string, blockId: string, kind: string, ordinal: number): string {
  return "n_" + hashHex(`${docId}|${blockId}|${kind}|${ordinal}`).slice(0, 12);
}

// Project `md:section` nodes from the derived `sections` table (02 §4). A
// section node surfaces the outline latent in `sections`: it is anchored to the
// heading block (a real `b_` id — so unlike adapter-projected nodes it carries a
// valid block_id), names the heading text, and carries the section's TOP-LEVEL
// ordinal range + level in attrs. Range containment over these attrs is what
// OQX's `section.blocks` / `section.subsections` / `block.section` relations
// correlate on. Derived/rebuildable; not a new source of truth. Non-markdown
// formats have no heading blocks, so `sections` is empty and this returns [].
export function projectSectionNodes(db: Database, docId: string): ProjectedNode[] {
  const rows = db
    .prepare(
      `SELECT s.heading_block AS heading_block, s.level AS level,
              s.first_ordinal AS first_ordinal, s.last_ordinal AS last_ordinal,
              hb.text AS text
       FROM sections s
       JOIN blocks hb ON hb.block_id = s.heading_block AND hb.doc_id = s.doc_id
       WHERE s.doc_id = ? AND hb.deleted_at IS NULL
       ORDER BY s.first_ordinal`,
    )
    .all(docId) as { heading_block: string; level: number; first_ordinal: number; last_ordinal: number; text: string }[];
  return rows.map((r) => ({
    kind: "md:section",
    name: r.text,
    blockId: r.heading_block,
    attrs: { level: r.level, first_ordinal: r.first_ordinal, last_ordinal: r.last_ordinal },
  }));
}

/**
 * Convert adapter-projected spans (JavaScript string indices — UTF-16 code
 * units, spec/graph §2.3) to byte offsets into the block's UTF-8 `raw`, which is
 * what the `nodes` table stores (spec/graph §8 "Fixed"). `rawOf` returns the raw
 * of a block by id; a node whose block raw is unknown keeps no span rather than a
 * wrong one. Nodes without a span (sections) pass through untouched.
 */
export function toByteSpans(projected: ProjectedNode[], rawOf: (blockId: string) => string | undefined): ProjectedNode[] {
  return projected.map((p) => {
    if (p.spanStart === undefined || p.spanEnd === undefined) return p;
    const raw = rawOf(p.blockId);
    if (raw === undefined) return { ...p, spanStart: undefined, spanEnd: undefined };
    const { start, end } = codeUnitSpanToBytes(raw, p.spanStart, p.spanEnd);
    return { ...p, spanStart: start, spanEnd: end };
  });
}

export function deleteDocNodes(db: Database, docId: string): void {
  const rows = db.prepare("SELECT rowid, name, value FROM nodes WHERE doc_id = ?").all(docId) as { rowid: number; name: string | null; value: string | null }[];
  for (const r of rows) {
    db.prepare("INSERT INTO nodes_fts(nodes_fts, rowid, name, value) VALUES('delete', ?, ?, ?)").run(
      r.rowid, r.name ?? "", r.value ?? "",
    );
  }
  db.prepare("DELETE FROM nodes WHERE doc_id = ?").run(docId);
}

/**
 * Replace a document's `nodes` rows (and their FTS rows) with `projected`, in
 * order; `node_id` is the spec/graph §2.3 hash over (doc, block, kind, ordinal).
 * Spans are stored as given — callers convert to bytes first (`toByteSpans`).
 */
export function writeDocNodes(
  db: Database,
  repoId: string,
  docId: string,
  projected: ProjectedNode[],
): number {
  deleteDocNodes(db, docId);

  const insert = db.prepare(
    `INSERT INTO nodes (node_id, repo_id, doc_id, block_id, kind, name, value, span_start, span_end, attrs)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const ftsInsert = db.prepare("INSERT INTO nodes_fts(rowid, name, value) VALUES(?, ?, ?)");

  const kindCounters = new Map<string, number>();
  for (const p of projected) {
    const key = p.kind + "|" + (p.blockId ?? "");
    const ordinal = kindCounters.get(key) ?? 0;
    kindCounters.set(key, ordinal + 1);

    const validBlockId = p.blockId?.startsWith("b_") ? p.blockId : null;
    const nodeId = mintNodeId(docId, validBlockId ?? "", p.kind, ordinal);
    const name = p.name ?? null;
    const value = p.value ?? null;

    insert.run(
      nodeId, repoId, docId, validBlockId, p.kind,
      name, value,
      p.spanStart ?? null, p.spanEnd ?? null,
      JSON.stringify(p.attrs ?? {}),
    );

    const lastRowid = db.prepare("SELECT last_insert_rowid() AS r").get() as { r: number };
    ftsInsert.run(lastRowid.r, name ?? "", value ?? "");
  }

  return projected.length;
}

/**
 * Re-derive a document's FENCE nodes — `md:view`, `md:named_fence` and
 * `md:data` (spec/graph §2.4) — from its stored blocks. Those kinds are a pure
 * function of a `code_fence` block's own row (`attrs` names the fence, `raw`
 * holds its contents and the span, the `blockquote` ancestors the markers to
 * drop), so a document ingested before the kinds existed — or before their
 * `value` and `attrs` took today's shape — gains today's nodes without being
 * edited: `rebuild-index` runs this for every live document
 * (spec/store §7). A document whose nodes already equal the derivation is
 * left untouched; otherwise the rows of these kinds (and their FTS entries)
 * are replaced. Every other kind is the ingest's alone.
 */
export function rebuildFenceNodes(db: Database, docId: string): void {
  const doc = db.prepare("SELECT repo_id FROM docs WHERE doc_id = ?").get(docId) as { repo_id: string } | undefined;
  if (!doc) return;
  const fences = db
    .prepare("SELECT block_id, raw, attrs, ancestor_path FROM blocks WHERE doc_id = ? AND type = 'code_fence' AND deleted_at IS NULL ORDER BY ordinal, block_id")
    .all(docId) as { block_id: string; raw: string | null; attrs: string | null; ancestor_path: string | null }[];
  interface Row { nodeId: string; blockId: string | null; kind: string; name: string | null; value: string | null; spanStart: number | null; spanEnd: number | null; attrs: string | null }
  const want: Row[] = [];
  for (const b of fences) {
    let attrs: unknown;
    try { attrs = JSON.parse(b.attrs ?? "{}"); } catch { continue; }
    if (attrs === null || typeof attrs !== "object") continue;
    const fence = namedFence(attrs as Record<string, unknown>);
    const data = dataFence(attrs as Record<string, unknown>);
    if (fence === null && data === null) continue;
    const raw = b.raw ?? "";
    const kind = fence !== null ? fenceNodeKind(fence) : DATA_KIND;
    const ancestors = (b.ancestor_path ?? "").split("/").filter(Boolean);
    const quoteDepth = ancestors.length === 0 ? 0
      : (db.prepare(`SELECT COUNT(*) AS n FROM blocks WHERE block_id IN (${ancestors.map(() => "?").join(",")}) AND type = 'blockquote'`).get(...ancestors) as { n: number }).n;
    const value = fenceSource(raw, quoteDepth);
    const nodeAttrs: Record<string, unknown> = fence !== null ? fenceNodeAttrs(fence) : { lang: data!.lang, role: "data" };
    const error = data !== null ? dataFenceValue(data, value).error : undefined;
    if (error !== undefined) nodeAttrs.error = error;
    want.push({
      nodeId: mintNodeId(docId, b.block_id, kind, 0), blockId: b.block_id, kind, name: fence !== null ? fence.name : null, value,
      spanStart: 0, spanEnd: Buffer.byteLength(raw, "utf8"), attrs: JSON.stringify(nodeAttrs),
    });
  }
  const have = db
    .prepare("SELECT rowid, node_id, block_id, kind, name, value, span_start, span_end, attrs FROM nodes WHERE doc_id = ? AND kind IN (?, ?, ?)")
    .all(docId, ...DERIVED_FENCE_KINDS) as { rowid: number; node_id: string; block_id: string | null; kind: string; name: string | null; value: string | null; span_start: number | null; span_end: number | null; attrs: string | null }[];
  const key = (n: Row): string => JSON.stringify([n.nodeId, n.blockId, n.kind, n.name, n.value, n.spanStart, n.spanEnd, n.attrs]);
  const wanted = want.map(key).sort();
  const held = have.map((h) => key({ nodeId: h.node_id, blockId: h.block_id, kind: h.kind, name: h.name, value: h.value, spanStart: h.span_start, spanEnd: h.span_end, attrs: h.attrs })).sort();
  if (wanted.length === held.length && wanted.every((w, i) => w === held[i])) return;
  const ftsDelete = db.prepare("INSERT INTO nodes_fts(nodes_fts, rowid, name, value) VALUES('delete', ?, ?, ?)");
  const remove = db.prepare("DELETE FROM nodes WHERE rowid = ?");
  for (const h of have) {
    ftsDelete.run(h.rowid, h.name ?? "", h.value ?? "");
    remove.run(h.rowid);
  }
  const insert = db.prepare(
    `INSERT INTO nodes (node_id, repo_id, doc_id, block_id, kind, name, value, span_start, span_end, attrs)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const ftsInsert = db.prepare("INSERT INTO nodes_fts(rowid, name, value) VALUES(?, ?, ?)");
  for (const w of want) {
    const info = insert.run(w.nodeId, doc.repo_id, docId, w.blockId, w.kind, w.name, w.value, w.spanStart, w.spanEnd, w.attrs);
    ftsInsert.run(info.lastInsertRowid, w.name ?? "", w.value ?? "");
  }
}
