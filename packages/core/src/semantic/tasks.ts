import type { Store } from "../core/store/store.js";
import { reconstructContent } from "../core/read/document.js";
import { docPropertiesMerged } from "../core/store/properties.js";
import { LIVE_LEAF_SQL } from "../core/store/fts.js";
import { contextPrefix, ctxHashHex, shouldEmbedBlock, estimateTokens, type EmbedTask, type DocEmbedTask, type DocEmbedBlockRef } from "./embeddings.js";

/** Narrow a task build to some documents (the drain's catch-up, `indexer.ts`); absent ⇒ every live document of the repo. */
export interface TaskScope { docIds?: readonly string[] }

/** The `AND …` clause (and its bound parameter) restricting `<alias>.doc_id` to the scope — a JSON array through `json_each`, so the id count never hits SQLite's variable limit. */
function scopeClause(alias: string, scope: TaskScope): { sql: string; params: unknown[] } {
  if (!scope.docIds) return { sql: "", params: [] };
  return { sql: ` AND ${alias}.doc_id IN (SELECT value FROM json_each(?))`, params: [JSON.stringify([...scope.docIds])] };
}

// Build the embedding task list for a repo (05 §6). Walks every live block,
// keeps those worth embedding on their own (shouldEmbedBlock), and attaches the
// context prefix the worker embeds with: "{doc title} · {path} · {heading
// chain} · {type}". The heading chain comes from the sections table — the
// sections whose ordinal range contains the block, ordered by heading level.
//
// Keyed by block raw_hash (content_hash), so the worker's cache dedupes across
// identical content and only misses re-embed.

interface BlockRow {
  block_id: string;
  doc_id: string;
  path: string;
  ordinal: number;
  type: string;
  text: string;
  raw_hash: Buffer;
}

interface SectionRow {
  doc_id: string;
  heading_text: string;
  level: number;
  first_ordinal: number;
  last_ordinal: number;
}

function docTitle(titleByDoc: Map<string, string>, firstHeadingByDoc: Map<string, string>, docId: string, path: string): string {
  const t = titleByDoc.get(docId);
  if (t && t.trim()) return t;
  return firstHeadingByDoc.get(docId) ?? path;
}

/** The columns a block's current context (spec/search §2.2) is a function of. */
export interface BlockContextInput {
  doc_id: string;
  path: string;
  ordinal: number;
  type: string;
}

/**
 * Resolves a block's *current* embedding context (spec/search §2.2) — the one
 * rule every reader of the `embeddings` cache keys with: the drain (tasks), the
 * pooled document vector, `vector_search` (§3) and `semantic()` (spec/surface
 * §1.3). Built once per repo (or per doc) and reused across blocks: one scan of
 * the frontmatter titles and one of the sections, then a per-block walk of the
 * doc's sections for the heading chain.
 */
export interface BlockContextResolver {
  ctx(block: BlockContextInput): string;
}

/**
 * Load the title/section facts the context prefix depends on. `scope` narrows
 * the load to one repo (every doc — the drain and vector search) or one doc
 * (a single block's lookup).
 */
export function makeBlockContextResolver(store: Store, scope: { repoId: string } | { docId: string }): BlockContextResolver {
  const byRepo = "repoId" in scope;
  // Frontmatter title per doc (scalar string), for the embed context prefix.
  // One scan of the properties table instead of a per-block metadata parse.
  const titleByDoc = new Map<string, string>();
  for (const r of store.db.prepare(
    `SELECT p.doc_id AS doc_id, p.val_text AS title FROM properties p
     WHERE ${byRepo ? "p.repo_id = ?" : "p.doc_id = ?"} AND p.source = 'frontmatter' AND p.key = 'title'
       AND p.card = 'scalar' AND p.type = 'string'`,
  ).all(byRepo ? scope.repoId : scope.docId) as { doc_id: string; title: string | null }[]) {
    if (r.title) titleByDoc.set(r.doc_id, r.title);
  }

  // The sections in scope with their heading text, for chain lookup. Ordered by
  // first_ordinal so the first per doc is the title fallback (§2.2).
  const sections = store.db
    .prepare(
      `SELECT s.doc_id AS doc_id, hb.text AS heading_text, s.level AS level,
              s.first_ordinal AS first_ordinal, s.last_ordinal AS last_ordinal
       FROM sections s JOIN blocks hb ON hb.block_id = s.heading_block
       WHERE ${byRepo ? "hb.repo_id = ?" : "s.doc_id = ?"}
       ORDER BY s.doc_id, s.first_ordinal, s.rowid`,
    )
    .all(byRepo ? scope.repoId : scope.docId) as SectionRow[];

  const sectionsByDoc = new Map<string, SectionRow[]>();
  for (const s of sections) {
    (sectionsByDoc.get(s.doc_id) ?? sectionsByDoc.set(s.doc_id, []).get(s.doc_id)!).push(s);
  }

  // First heading text per doc, as a title fallback.
  const firstHeadingByDoc = new Map<string, string>();
  for (const s of sections) {
    if (!firstHeadingByDoc.has(s.doc_id)) firstHeadingByDoc.set(s.doc_id, s.heading_text);
  }

  const headingChain = (docId: string, ordinal: number): string[] => {
    const docSections = sectionsByDoc.get(docId);
    if (!docSections) return [];
    // Sections containing this ordinal, shallowest (lowest level) first.
    return docSections
      .filter((s) => ordinal >= s.first_ordinal && ordinal <= s.last_ordinal)
      .sort((a, b) => a.level - b.level)
      .map((s) => s.heading_text);
  };

  return {
    ctx: (b) => contextPrefix({
      docTitle: docTitle(titleByDoc, firstHeadingByDoc, b.doc_id, b.path),
      path: b.path,
      headingChain: headingChain(b.doc_id, b.ordinal),
      blockType: b.type,
    }),
  };
}

/**
 * Build EmbedTask[] for every embeddable live block in the repo: the live
 * LEAF blocks (spec/search §2.1, 1.2 — a container's text is its children's
 * text, so embedding it would pool the same words twice) that `shouldEmbedBlock`
 * keeps: a non-empty heading, or any other leaf at or over the 8-token floor.
 */
export function buildEmbedTasks(store: Store, repoId: string, scope: TaskScope = {}): EmbedTask[] {
  const narrow = scopeClause("b", scope);
  const blocks = store.db
    .prepare(
      `SELECT b.block_id, b.doc_id, d.path AS path,
              b.ordinal, b.type, b.text, b.raw_hash
       FROM blocks b JOIN docs d ON d.doc_id = b.doc_id
       WHERE b.repo_id = ? AND ${LIVE_LEAF_SQL}${narrow.sql}
       ORDER BY d.path, b.ordinal, b.block_id`,
    )
    .all(repoId, ...narrow.params) as BlockRow[];
  const contexts = makeBlockContextResolver(store, { repoId });

  const tasks: EmbedTask[] = [];
  for (const b of blocks) {
    if (!shouldEmbedBlock(b.type, b.text)) continue;
    tasks.push({ blockId: b.block_id, contentHashHex: b.raw_hash.toString("hex"), ctx: contexts.ctx(b), text: b.text });
  }
  return tasks;
}

/**
 * The embedding queue depth without a provider process (spec/search §2.3): the
 * embeddable blocks (`buildEmbedTasks`) whose current `(content_hash, ctx_hash)`
 * has no cached vector — for `model` when one is named (the `embedding.model`
 * setting), else for any model. `omg status` reports it as `embedQueue`;
 * `EmbeddingWorker.staleBlocks` is the same test keyed by the connected
 * provider's model.
 */
export function staleEmbedCount(store: Store, repoId: string, model?: string): number {
  const tasks = buildEmbedTasks(store, repoId);
  const cached = model
    ? store.db.prepare("SELECT 1 FROM embeddings WHERE content_hash = ? AND ctx_hash = ? AND model = ?")
    : store.db.prepare("SELECT 1 FROM embeddings WHERE content_hash = ? AND ctx_hash = ?");
  let stale = 0;
  for (const t of tasks) {
    const key = [Buffer.from(t.contentHashHex, "hex"), Buffer.from(ctxHashHex(t.ctx), "hex")];
    const hit = model ? cached.get(...key, model) : cached.get(...key);
    if (!hit) stale++;
  }
  return stale;
}

// The doc-embedding header: a lightweight identifying line prepended to the
// body so schema-y atomic notes (a two-line canon definition) embed with their
// title + type/layer context rather than as near-empty bodies. Kept minimal and
// consistent with the block embedder's context prefix shape ("title · path ·
// …") so both grains embed in a comparable space.
function docHeader(title: string, path: string, props: Record<string, unknown>): string {
  const bits = [title, path];
  const type = props["type"];
  if (typeof type === "string" && type.trim()) bits.push(`type: ${type}`);
  const layer = props["layer"];
  if (typeof layer === "string" && layer.trim()) bits.push(`layer: ${layer}`);
  return bits.join(" · ");
}

/**
 * Build DocEmbedTask[] for every live document in the repo (doc-grain semantic
 * retrieval). Each task carries the whole-document embed input (header +
 * reconstructed body) and the doc's block references (for the pooled fallback,
 * reusing block vectors already keyed in the embeddings cache with the SAME ctx
 * as buildEmbedTasks). Docs with no reconstructable content are skipped.
 */
export function buildDocEmbedTasks(store: Store, repoId: string, scope: TaskScope = {}): DocEmbedTask[] {
  const blockTasks = buildEmbedTasks(store, repoId, scope);
  const blocksByDoc = new Map<string, DocEmbedBlockRef[]>();
  // Map block tasks back to their owning doc via a block_id → doc_id lookup, so
  // the pooled fallback references exactly the vectors the block embedder cached.
  const docIdByBlock = new Map<string, string>();
  for (const r of store.db.prepare(
    `SELECT block_id, doc_id FROM blocks WHERE repo_id = ? AND deleted_at IS NULL`,
  ).all(repoId) as { block_id: string; doc_id: string }[]) {
    docIdByBlock.set(r.block_id, r.doc_id);
  }
  for (const t of blockTasks) {
    const docId = docIdByBlock.get(t.blockId);
    if (!docId) continue;
    (blocksByDoc.get(docId) ?? blocksByDoc.set(docId, []).get(docId)!).push({
      contentHashHex: t.contentHashHex,
      ctx: t.ctx,
      tokens: estimateTokens(t.text),
    });
  }

  const narrow = scopeClause("docs", scope);
  const docs = store.db
    .prepare(
      `SELECT doc_id, path, lower(hex(file_hash)) AS file_hash FROM docs WHERE repo_id = ? AND deleted_at IS NULL${narrow.sql} ORDER BY path`,
    )
    .all(repoId, ...narrow.params) as { doc_id: string; path: string; file_hash: string | null }[];

  const tasks: DocEmbedTask[] = [];
  for (const d of docs) {
    const body = reconstructContent(store.db, d.doc_id);
    if (body === null) continue;
    const props = docPropertiesMerged(store.db, d.doc_id);
    const title =
      (typeof props["_title"] === "string" && (props["_title"] as string).trim())
        ? (props["_title"] as string)
        : (typeof props["title"] === "string" && (props["title"] as string).trim())
          ? (props["title"] as string)
          : d.path;
    const input = `${docHeader(title, d.path, props)}\n${body}`;
    if (input.trim().length === 0) continue;
    tasks.push({ docId: d.doc_id, input, docHashHex: d.file_hash || null, blocks: blocksByDoc.get(d.doc_id) ?? [] });
  }
  return tasks;
}
