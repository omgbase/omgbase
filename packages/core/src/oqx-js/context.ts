// A store-backed DataContext (oqx-js tier 2): binds `@omgbase/oqx`'s query
// semantics to omgbase's SQLite store, so the InMemoryEngine reproduces the whole
// OQX surface (targets, intrinsics, reach-through, structural relations, the edge
// graph, follow, correlation, lifts) without a bespoke compiler. Rows are the
// store's raw column objects, tagged with their target; `get` routes field /
// intrinsic / relation resolution per target, lazily querying the store for
// relations. Domain functions (text/semantic/under_*/…) are row-scoped, so they
// arrive via `callMethod` on the row as receiver — run.ts's AST rewrite turns
// them into `$it.fn(…)` — rather than as free functions (which see no row).
//
// This is the correctness tier: N+1 queries, materialized collections — fine for
// the corpus and the differential baseline. The tier-3 SQLite planner (planner.ts)
// pushes the hot predicates down; both must agree (conformance suite).

import type { DataContext, CallResult, RowIndex } from "@omgbase/oqx";
import { InMemoryEngine, OqxError, parse, semantics } from "@omgbase/oqx";
import { DATA_HANDLE, DATA_RECORD_METHOD, FENCES_HANDLE, VIEWS_HANDLE, VIEW_DEPTH_LIMIT, ViewRefusal, circularViewMessage, fenceNameSets, fenceNamesSql, newViewRuntime, viewDepthMessage, viewErrorMessage, type FenceNames, type ViewRuntime } from "./views.js";
import { FENCE_KINDS, VIEW_KIND, fenceEvaluator, fenceOfNode, fenceSource, namedFence, viewLabel } from "../graph/views.js";
import { storeIndexFor } from "./store-index.js";
import { ROOTS, ROOT_NAMES, bareTargetMessage, type Root } from "./root-row.js";
import { COLS, FROM, ORDER, guards } from "./sql/scan.js";
import type { Store } from "../core/store/store.js";
import { detectRange } from "../core/store/properties.js";
import { docsRead } from "../core/read/document.js";
import { referencePath, storagePath } from "../core/paths.js";
import { isValidId } from "../core/ids.js";
import { normalizeText, normalizeVisibleText } from "../core/hash.js";
import { FilterInvalid } from "../core/filter-invalid.js";
import { sanitizeFtsQuery } from "../search/fts-query.js";
import { semanticOf } from "../core/capabilities/registry.js";
import { historyReaderForDoc, historyReaderIfAvailable, semanticSwitchedOff } from "../core/store/manifest.js";
import { CapabilityUnavailable } from "../core/capabilities/errors.js";
import type { SemanticScorer, SemanticVec } from "../core/capabilities/types.js";
import { dateFunction, dateMethod } from "./dates.js";

export type Target = "docs" | "blocks" | "nodes" | "links";
/** Every row kind the context tags (spec/surface §1.1): the four targets and
 * `revisions` (4.7) — the history target, whose rows are the `revisions` ×
 * `commits` join. `Target` stays the four kinds the unknown-names pass judges
 * (names.ts keys its tables by it); everything that tags, scans or renders a
 * row is keyed by `Kind`. */
export type Kind = Root;

const TARGET = Symbol("oqx.target");
type Row = Record<string, unknown> & { [TARGET]?: Kind };
const ROOT_ROW = Symbol("oqx.rootRow");
const PROP_SOURCE = Symbol("oqx.propSource");

interface RootRow { [ROOT_ROW]: true }
interface PropSourceRef { [PROP_SOURCE]: true; docId: string; path: string; source: string | null }
/** A value that stands for a record it has not produced yet: a source handle
 * (`_data`, `_frontmatter`, `_inline` — a marker, one read per key) and the
 * `_views` handle (a record of lazy members). The function under this symbol
 * produces the whole record — every key, and for `_data` and `_views` every
 * view — which is what the handle IS when it is observed as a value. */
const LAZY_RECORD = Symbol("oqx.lazyRecord");
interface LazyRecord { [LAZY_RECORD](): Record<string, unknown> }
function isLazyRecord(v: unknown): v is LazyRecord {
  return v !== null && typeof v === "object" && typeof (v as Partial<LazyRecord>)[LAZY_RECORD] === "function";
}
/** The record a handle stands for when it is observed as a value — a projected
 * `_data`, a `_views` in a hit — or null for any other value (run.ts renders
 * a hit's values through it). */
export function lazyRecord(v: unknown): Record<string, unknown> | null {
  return isLazyRecord(v) ? v[LAZY_RECORD]() : null;
}
/** A value with every handle in it replaced by the record it stands for:
 * arrays and plain records are descended (in place — a record keeps whatever
 * else it carries), store rows and every other object are left alone. A view's
 * value is passed through this before it is kept, so a handle the view
 * projected is produced WHILE the view is under evaluation: a view that
 * projects the `_data` or the `_views` of its own document reads itself there,
 * and is the cycle (§1.6). */
function forceLazyRecords(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  if (value === null || typeof value !== "object") return value;
  if (isLazyRecord(value)) return forceLazyRecords(value[LAZY_RECORD](), seen);
  if ((value as Row)[TARGET] || seen.has(value)) return value;
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = forceLazyRecords(value[i], seen);
    return value;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  if (proto !== Object.prototype && proto !== null) return value;
  const o = value as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    const d = Object.getOwnPropertyDescriptor(o, k)!;
    if (!("value" in d) || !d.writable) continue;
    const forced = forceLazyRecords(d.value, seen);
    if (forced !== d.value) o[k] = forced;
  }
  return value;
}
/** A document as its views are read (§1.6): its id and storage path. */
interface ViewsRef { docId: string; path: string }

/** Key order as the properties table lists it (`ORDER BY key`, SQLite's
 * BINARY collation): by UTF-8 bytes. */
function bytewise(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function tag(row: Record<string, unknown> | undefined, t: Kind): Row | undefined {
  if (!row) return undefined;
  (row as Row)[TARGET] = t;
  return row as Row;
}
function tagAll(rows: Record<string, unknown>[], t: Kind): Row[] {
  for (const r of rows) (r as Row)[TARGET] = t;
  return rows as Row[];
}

// THE NAME RULE (spec/surface §1.2, 5.0: "underscore = engine"). On every
// record kind a BARE name is a user-authored entry and an UNDERSCORE-prefixed
// name is engine-provided, however derived — the prefix declares an engine
// field on a record, and the bare namespace is the user's on every kind (any
// record may carry user data later, so docs, blocks, nodes, links, revisions
// and the root row all follow it now). `$` belongs to OQX: `$it`, `$key`,
// `$depth`, `$stop`, `$leaf`, `$frontier`, `$ordinal` are values the LANGUAGE
// injects into a scope; omgbase adds no `$` names. The engine names: every
// row's `_id`/`_path`; docs' and blocks' `_raw`/`_hash`/`_updated_at`/
// `_created_at` (4.10: the commit `ts` of the thing's first revision / earliest
// `block_changes` row — "first observed by omgbase", not a filesystem time);
// docs' `_title` (the computed title) and `_tags` (authored tags ∪ body
// hashtags) and `_format`; a foreign key named for what it is (`_doc_id`,
// `_block_id`, `_via_id`, `_dst_id`, `_dst_path`, `_uri`), a column its column
// (`_type`, `_text`, `_depth`, `_ordinal`, `_kind`, `_predicate`, `_field`); the
// handles `_data`/`_frontmatter`/`_inline`/`_views`/`_fences`, the reach-throughs `_doc`/
// `_block`/`_dst` and the relations (`_blocks`, `_children`, `_out_links`, …).
// A bare name is ALWAYS the author's: on a document a property (frontmatter +
// inline by the property rule — `title`, `tags`, `id`, `path`, `doc` included;
// nothing is reserved) or a NAMED FENCE the document declares (§1.6: a third
// source under the same collision rule — authored values first, then each
// fence of that name in document order, a view contributing its rows and any
// other named fence its node), on a block or node an `attrs` key (`checked`). `_data.<k>` is
// the document's DATA under `<k>` — frontmatter and inline merged, then the
// fences of that name: exactly the bare `<k>` —
// `_frontmatter.<k>` / `_inline.<k>` one authored source each — and the only way to
// reach an authored key that itself begins with `_`; `_views.<k>` is the views
// alone and `_fences.<k>` the fence nodes alone. The self
// aliases (`doc` on a document, `block` on a block, `section` on a node) are
// gone: `$it` is the self. Collections stay bare (`from docs`, `^docs`) — a
// root name names a collection, not a row property — and so do the row
// functions in call position (`text("x")`, `under(…)`): a call is never an
// entry read. A bare target name — `docs`, `links`, … — inside a block is a
// loud error of its own (root-row.ts). `_revisions` on a document is a
// RELATION (its revision list, §1.2, 4.7) in `rel.docs` below, and names.ts's
// `RELATIONS.docs` knows it as one.
const DOC_ATTRIBUTES = new Set(["_id", "_path", "_raw", "_hash", "_updated_at", "_created_at", "_title", "_tags", "_format"]);
// `_name` and `_source` (6.12) are derived when read, from the row's `attrs`
// and `raw`: the name a named fence declares, a code block's authored body.
const BLOCK_ATTRIBUTES = new Set(["_id", "_path", "_raw", "_hash", "_updated_at", "_created_at", "_doc_id", "_type", "_name", "_text", "_source", "_attrs", "_depth", "_ordinal"]);
const NODE_ATTRIBUTES = new Set(["_id", "_path", "_doc_id", "_block_id", "_kind", "_name", "_value", "_attrs"]);
const EDGE_ATTRIBUTES = new Set(["_id", "_path", "_doc_id", "_block_id", "_via_id", "_dst_id", "_dst_path", "_uri", "_field", "_dst_kind", "_predicate", "_provenance", "_anchor"]);
// The history target (spec/surface §1.2, 4.7): a revision row's own columns
// under the names `docs_history` uses (`_rev`, `_seq`, `_commit`, `_origin`,
// `_actor`, `_hash`), the commit's `_ts` and `_reason`, `_is_current`, and (4.9)
// `_archived` — the revision's bodies live in an archive segment (spec/store §7
// "Retention"; `docs_read { at }` reads through it when attached).
const REVISION_ATTRIBUTES = new Set(["_id", "_path", "_rev", "_seq", "_doc_id", "_commit", "_ts", "_origin", "_actor", "_reason", "_hash", "_is_current", "_archived"]);
/** The engine attributes per kind (spec/surface §1.2 table). Exported so the
 * translator's tests pin the two against each other. */
export const ATTRIBUTES: Readonly<Record<Kind, ReadonlySet<string>>> = {
  docs: DOC_ATTRIBUTES, blocks: BLOCK_ATTRIBUTES, nodes: NODE_ATTRIBUTES, links: EDGE_ATTRIBUTES, revisions: REVISION_ATTRIBUTES,
};

// The revisions scan (spec/surface §1.1, 4.7): every revision of every document
// of the repository — tombstoned documents included, history is history — with
// its commit, in the keyset order `(path as of the revision, rev_id)`. The
// `revisions` table carries no `repo_id`, so the repository guard joins `docs`.
// `is_current` is `docs_history`'s `isCurrent`: the revision is the document's
// `head`. The rows come from the recorder (`HistoryRecorder.revisionRows` /
// `docRevisionRows`, Phase 4a — no SQL here names a history table): a store
// without the module, or a database nothing was ever captured in, lists
// nothing; a repository whose capture is off lists what it captured earlier
// (spec/surface §1.1 — never an error; the `hints` line is `run.ts`'s).
/** The source handles of a document (§1.2): `_data` is the document's data —
 * the authored values (frontmatter + inline) merged with its named fences —
 * the other two one authored source each. */
export const SOURCE_HANDLES: ReadonlySet<string> = new Set(["_data", "_frontmatter", "_inline"]);
/** The `properties.source` a handle narrows a read to: `_data` → both authored sources (null). */
export function handleSource(handle: string): string | null {
  return handle === "_data" ? null : handle.slice(1);
}
/** The reach-through handles per kind (§1.2) — each a statically single row of another kind. */
export const REACH_THROUGHS: Readonly<Record<Kind, ReadonlySet<string>>> = {
  docs: new Set(),
  blocks: new Set(["_doc"]),
  nodes: new Set(["_doc", "_block"]),
  links: new Set(["_doc", "_dst", "_block"]),
  revisions: new Set(["_doc"]),
};

/** The value of a statically SINGLE relation that has no row — `dst` on an
 * external or dangling link, `block` on a node without one (oqx 0.20, SEMANTICS
 * §3): an object the engine treats as one row with no rows, so `dst { title }`
 * is absent rather than `[]`, while as a VALUE it is absent (`materialize`),
 * so `dst == null`, `has(dst)` and `dst.title` read as before. */
export const ABSENT_SINGLE: object = Object.freeze({});

export interface StoreContextOptions {
  /** Pre-computed query vectors for `semantic("phrase")`, keyed by phrase (the
   * async runner fills this; the sync path leaves it empty and a semantic() with
   * no entry is a loud error). */
  semanticVectors?: Map<string, SemanticVec>;
  /** Rows a tier-3 plan produced, bound to the residual query's synthetic
   * `ROWS_ROOT` source (planner.ts). The rows are already target-tagged store
   * rows, so `get`/relations/domain-fns resolve against them unchanged. */
  rowsRoot?: { name: string; rows: unknown[] };
  /** What the run shares about views (views.ts, spec/surface §1.6): the
   * declared names, the evaluation stack, the values produced. The runner makes
   * one per run and hands it to the planner too, so a residual context shares
   * it; absent (a context made on its own), the context makes its own, whose
   * view sources are parsed as written. */
  views?: ViewRuntime;
}

export function makeStoreContext(store: Store, repoId: string, opts: StoreContextOptions = {}): DataContext {
  const db = store.db;
  const sv = opts.semanticVectors;

  // One prepared statement per SQL text for the life of this context (one
  // query run). A row read — a property, a relation — runs the same few
  // statements once per row, and preparing one costs more than running it.
  type Prepared = { all(...params: unknown[]): unknown[]; get(...params: unknown[]): unknown };
  const statements = new Map<string, Prepared>();
  const prepared = (sql: string): Prepared => {
    let stmt = statements.get(sql);
    if (!stmt) statements.set(sql, (stmt = db.prepare(sql) as Prepared));
    return stmt;
  };
  const all = (sql: string, ...params: unknown[]): Record<string, unknown>[] =>
    prepared(sql).all(...params) as Record<string, unknown>[];
  const one = (sql: string, ...params: unknown[]): Record<string, unknown> | undefined =>
    prepared(sql).get(...params) as Record<string, unknown> | undefined;
  const scalar = (sql: string, ...params: unknown[]): unknown => {
    const r = prepared(sql).get(...params) as Record<string, unknown> | undefined;
    if (!r) return undefined;
    return Object.values(r)[0];
  };

  // ---- root collections (the shared scan shape of sql/scan.ts: live rows of
  // this repo, ordered for a stable (path, id) default; the revisions scan is
  // its own statement above, in the same (path, id) keyset order) -------------
  const scan = (t: Kind): Row[] => {
    if (t === "revisions") return tagAll((historyReaderIfAvailable(db, repoId)?.revisionRows(repoId) ?? []) as unknown as Row[], t);
    const g = guards(t, repoId);
    return tagAll(all(`SELECT ${COLS[t]} FROM ${FROM[t]} WHERE ${g.sql} ORDER BY ${ORDER[t]}`, ...g.params), t);
  };
  // A document's revisions (the `revisions` relation of a docs row, §1.2, 4.7):
  // oldest first, as `docs_history` lists them. Phase 6a: through the reader of
  // the document's repository — the recorder or an attached provider — and
  // never an error (a provider that cannot run lists nothing).
  const historyReaderForDocIfAvailable = (d: Parameters<typeof historyReaderForDoc>[0], id: string): ReturnType<typeof historyReaderForDoc> => {
    try {
      return historyReaderForDoc(d, id);
    } catch {
      return null;
    }
  };
  const docRevisions = (docId: unknown): Row[] =>
    tagAll((historyReaderForDocIfAvailable(db, String(docId))?.docRevisionRows(String(docId)) ?? []) as unknown as Row[], "revisions");

  // A root scan is handed out LAZILY: an array (a `Proxy` over one — `Array.isArray`,
  // iteration, indexing, `length`, rendering all see a plain array of tagged
  // rows) that runs its SELECT on first use. The engine's optimizer asks
  // `indexFor` about a nested block's receiver BEFORE reading it, so a
  // correlated probe on `^docs` / `^links` / … is answered from the
  // store's indexes (store-index.ts) and the scan never runs; anything else
  // (a top-level `from docs`, a `count { }`, a non-indexable path) reads it
  // whole exactly as before. One handle per target per context: a context lives
  // for one run, during which the store does not change, so `^docs` read
  // from every outer row is one SELECT, not one per row — and the engine, which
  // keys collections by identity, sees the same collection each time.
  // `rootScans` recognizes the handles for `indexFor`. Because the handle IS an
  // array, this context needs no `DataContext.materialize` (the Rust port's
  // marker value does); `spec/surface` `lazy-root-*` pins what the language
  // sees either way.
  const rootScans = new WeakMap<object, { target: Kind; rows(): Row[] }>();
  const handles = new Map<Kind, Row[]>();
  const lazyRoot = (t: Kind): Row[] => {
    let h = handles.get(t);
    if (!h) handles.set(t, (h = makeLazyRoot(t)));
    return h;
  };
  const makeLazyRoot = (t: Kind): Row[] => {
    const backing: Row[] = [];
    let filled = false;
    const fill = (): Row[] => {
      if (!filled) { filled = true; for (const r of scan(t)) backing.push(r); }
      return backing;
    };
    const proxy = new Proxy(backing, {
      get(target, prop, receiver) { fill(); return Reflect.get(target, prop, receiver); },
      has(target, prop) { fill(); return Reflect.has(target, prop); },
      ownKeys(target) { fill(); return Reflect.ownKeys(target); },
      getOwnPropertyDescriptor(target, prop) { fill(); return Reflect.getOwnPropertyDescriptor(target, prop); },
      set(target, prop, value, receiver) { fill(); return Reflect.set(target, prop, value, receiver); },
      defineProperty(target, prop, desc) { fill(); return Reflect.defineProperty(target, prop, desc); },
      deleteProperty(target, prop) { fill(); return Reflect.deleteProperty(target, prop); },
    });
    rootScans.set(proxy, { target: t, rows: fill });
    return proxy;
  };

  const rootFns: Record<string, () => Row[]> = Object.fromEntries(ROOT_NAMES.map((t) => [t, () => lazyRoot(t)]));
  // The root row (spec/surface §1.1, 2.0; spec/oqx 0.18 `rootObject`): the
  // repository, reached as `^$it` from a top-level row (`0^$it` from any depth).
  // Its own enumerable keys are the five collections in `ROOT_NAMES` order —
  // lazy getters, so `entries(^$it)` names them without running a scan and
  // `^$it.docs` is the same handle as `^docs` — and `get` answers `id` with the
  // repository id (an attribute, not an entry). Tagged so `get` recognizes it.
  const rootRow: RootRow = Object.defineProperties(
    { [ROOT_ROW]: true } as RootRow,
    Object.fromEntries(ROOT_NAMES.map((t) => [t, { enumerable: true, get: () => lazyRoot(t) }])),
  );

  // ---- attrs / property decoding --------------------------------------------
  const parseJson = (v: unknown): unknown => {
    if (typeof v !== "string") return v ?? undefined;
    try { return JSON.parse(v); } catch { return v; }
  };
  // A property decodes to a plain scalar. A range-valued string (a frontmatter
  // `1..5` / `2026-01-01..2026-01-31`) stays a STRING here — range behavior is
  // opt-in via the `range(prop)` function (see callFunction), so a value that
  // merely looks rangey is never silently reinterpreted, and projection/equality
  // see the authored text. The store still caches the parsed bounds in val_json
  // (see properties.ts detectRange) as an index substrate; it does not change
  // this decode.
  const decodeProp = (r: Record<string, unknown>): unknown => {
    switch (r.type) {
      case "number": return r.val_num;
      case "bool": return r.val_bool ? true : false;
      case "null": return null;
      case "json": return parseJson(r.val_json);
      default: return r.val_text;
    }
  };
  // A docs property key resolves to a scalar iff it has exactly one row in scope
  // AND that row is card='scalar'; otherwise to the array of values (list-authored,
  // repeated, or frontmatter+inline collision) — reproducing the CEL scalar-vs-list
  // rule so `==` sees a scalar only when authored scalar, and `list()` sees all.
  // A scalar (or absent) answer is remembered for the run: the store does not
  // change under a query, and a fallback scan or a sort asks the same
  // `(document, key)` once per enclosing row. A list or object answer is NOT
  // remembered — each read decodes a fresh one, and OQX compares objects by
  // reference (SEMANTICS §5), so sharing one would change what `==` says.
  // The values of one key across sources come in the property order
  // (docs/properties-table.md "Deterministic ordering"): frontmatter, then
  // inline, then computed, each in `ord` order.
  const SOURCE_RANK = "CASE source WHEN 'frontmatter' THEN 0 WHEN 'inline' THEN 1 ELSE 2 END";
  const scalarProps = new Map<string, unknown>();
  const docProp = (docId: string, key: string, source?: string): unknown => {
    const memoKey = `${docId}\u0000${key}\u0000${source ?? ""}`;
    if (scalarProps.has(memoKey)) return scalarProps.get(memoKey);
    const value = readDocProp(docId, key, source);
    if (value === null || typeof value !== "object") scalarProps.set(memoKey, value);
    return value;
  };
  const readDocProp = (docId: string, key: string, source?: string): unknown => {
    const rows = source
      ? all(`SELECT * FROM properties WHERE doc_id = ? AND key = ? AND source = ? ORDER BY ord`, docId, key, source)
      : all(`SELECT * FROM properties WHERE doc_id = ? AND key = ? ORDER BY ${SOURCE_RANK}, ord`, docId, key);
    if (rows.length === 0) {
      // No exact key: omgbase flattens nested YAML/JSON maps to dotted keys
      // (`logging.level`), so a bare `logging` should reconstruct the nested
      // object for `.level` member navigation.
      return docPropObject(docId, key, source);
    }
    if (rows.length === 1 && rows[0]!.card === "scalar") return decodeProp(rows[0]!);
    return rows.map(decodeProp);
  };
  // All of a doc's authored properties as OQX entries, for `entries(frontmatter)`
  // / `entries(inline)` / `entries(data)`: one entry per TOP-LEVEL key, valued by
  // the same scalar-vs-list rule as a bare read (`docProp`), with flattened dotted
  // keys (`logging.level`) folded back into one nested entry. `data` (source
  // null) is frontmatter ∪ inline — the keys deduped, each valued by the merged
  // read. Keys come in the properties table's deterministic order — by key —
  // because authored key position is not indexed (`ord` is the position WITHIN
  // a list-valued key).
  const authoredKeys = (docId: string, source: string | null): string[] => (source
    ? all(`SELECT DISTINCT key FROM properties WHERE doc_id = ? AND source = ? ORDER BY key`, docId, source)
    : all(`SELECT DISTINCT key FROM properties WHERE doc_id = ? AND source IN ('frontmatter', 'inline') ORDER BY key`, docId)
  ).map((r) => String(r.key));
  const topLevelKeys = (keys: readonly string[]): string[] => {
    const tops: string[] = [];
    const seen = new Set<string>();
    for (const k of keys) {
      const top = k.split(".")[0]!;
      if (!seen.has(top)) { seen.add(top); tops.push(top); }
    }
    return tops;
  };
  const docPropEntries = (docId: string, source: string | null): unknown[] =>
    topLevelKeys(authoredKeys(docId, source)).map((t) => semantics.makeEntry(t, docProp(docId, t, source ?? undefined)));
  // Reconstruct a nested object from flattened dotted keys under `prefix.`
  // (undefined when there are none). Leaves are decoded property values.
  const docPropObject = (docId: string, prefix: string, source?: string): unknown => {
    const rows = source
      ? all(`SELECT * FROM properties WHERE doc_id = ? AND key LIKE ? AND source = ? ORDER BY ord`, docId, `${prefix}.%`, source)
      : all(`SELECT * FROM properties WHERE doc_id = ? AND key LIKE ? ORDER BY ${SOURCE_RANK}, ord`, docId, `${prefix}.%`);
    if (rows.length === 0) return undefined;
    // Each leaf is valued by the property rule, as a read of its full key is
    // (`readDocProp`): one scalar row is the scalar, anything else the list of
    // the key's rows — frontmatter first, then inline, each in `ord` order.
    const byKey = new Map<string, Record<string, unknown>[]>();
    for (const r of rows) {
      const k = String(r.key);
      const group = byKey.get(k);
      if (group) group.push(r);
      else byKey.set(k, [r]);
    }
    const out: Record<string, unknown> = {};
    for (const [key, group] of byKey) {
      const rest = key.slice(prefix.length + 1).split(".");
      let cur = out;
      for (let i = 0; i < rest.length - 1; i++) {
        const seg = rest[i]!;
        if (typeof cur[seg] !== "object" || cur[seg] == null || Array.isArray(cur[seg])) cur[seg] = {};
        cur = cur[seg] as Record<string, unknown>;
      }
      cur[rest[rest.length - 1]!] = group.length === 1 && group[0]!.card === "scalar" ? decodeProp(group[0]!) : group.map(decodeProp);
    }
    return out;
  };

  // ---- views (spec/surface §1.6, 6.9) ---------------------------------------
  // A view is declared by an `md:view` node (spec/graph §2.1): `name` the
  // view's name, `value` the OQX source. Its value is that query's result,
  // produced HERE, when a row read asks for it: in this context (so the lazy
  // roots, the prepared statements, the store indexes and the property memo
  // are the reader's), in memory (the view runs as a top-level query over the
  // repository — its roots — with no access to the row that asked), and
  // remembered for the rest of the run only.
  const views: ViewRuntime = opts.views ?? newViewRuntime(parse);
  // The names any live document of the repository declares as a NAMED FENCE —
  // a view or any other (§1.6) — one statement per run, served by
  // `idx_nodes_kind`. The planner (planner.ts) and `indexFor` below stand
  // aside for these names; a read of any other name never looks for a fence.
  // Two sets (views.ts `FenceNames`): `declaredFenceNames` is every declared
  // name — what `_fences` knows; `fenceNames` is the names a fence ANSWERS at
  // read time (a view's value, an inert fence's node). A name only data
  // fences declare is in the first and not the second: its value is property
  // rows (spec/properties §3.5), so its read is the authored one.
  const fenceNameSetsOf = (): FenceNames => {
    if (views.names === null) {
      const g = guards("nodes", repoId);
      views.names = fenceNameSets(all(fenceNamesSql(FROM.nodes, g.sql), ...g.params, ...FENCE_KINDS) as { name: unknown; kind: unknown; attrs: unknown }[]);
    }
    return views.names;
  };
  const fenceNames = (): ReadonlySet<string> => fenceNameSetsOf().contributing;
  const declaredFenceNames = (): ReadonlySet<string> => fenceNameSetsOf().all;
  // Declaring nodes in DOCUMENT order (the declaring fences' pre-order rank; a
  // single declaration needs no ranking).
  const inDocumentOrder = (rows: Row[], docId: string, path: string): Row[] => {
    if (rows.length < 2) return rows;
    const rank = new Map<string, number>();
    docBlocksPreorder(docId, path).forEach((x, i) => rank.set(x.row.block_id as string, i));
    const pos = (n: Row): number => rank.get(n.block_id as string) ?? Number.MAX_SAFE_INTEGER;
    return rows.sort((a, b) => pos(a) - pos(b) || (String(a.node_id) < String(b.node_id) ? -1 : 1));
  };
  // A document's named-fence declarations — every one, or those of one name —
  // views included, in document order. One keyed statement on the document's
  // nodes: no fence of any other document is read. Each is the engine's own
  // nodes row — the columns and the tagging of the `_nodes` relation and of
  // the `nodes` root — so its `_id` is the node's, every node attribute and
  // relation reads on it (`_value`, `_attrs.lang`, `_block`), and it renders
  // like any row.
  const docFenceNodes = (docId: string, path: string, name?: string): Row[] => {
    const rows = (name === undefined
      ? all(`SELECT n.*, ? AS __path FROM nodes n WHERE n.doc_id = ? AND n.kind IN (?, ?)`, path, docId, ...FENCE_KINDS)
      : all(`SELECT n.*, ? AS __path FROM nodes n WHERE n.doc_id = ? AND n.kind IN (?, ?) AND n.name = ?`, path, docId, ...FENCE_KINDS, name)) as Row[];
    return inDocumentOrder(tagAll(rows, "nodes"), docId, path);
  };
  // A document's view declarations — every one, or those of one name — in
  // DOCUMENT order (the declaring fences' pre-order rank; a single declaration
  // needs no ranking).
  const docViewNodes = (docId: string, path: string, name?: string): Row[] => {
    const rows = (name === undefined
      ? all(`SELECT node_id, block_id, name, value FROM nodes WHERE doc_id = ? AND kind = ?`, docId, VIEW_KIND)
      : all(`SELECT node_id, block_id, name, value FROM nodes WHERE doc_id = ? AND kind = ? AND name = ?`, docId, VIEW_KIND, name)) as Row[];
    return inDocumentOrder(rows, docId, path);
  };
  // One view's value: what its query yields (the language's own shapes — a
  // list of rows for a collection query, the engine's own rows when the body
  // has no `select`; a number for `count`, a boolean for `exists`/`none`, a
  // record or null for `first`/`single`). A view already under evaluation is a
  // cycle; more than `VIEW_DEPTH_LIMIT` under evaluation is refused; a source
  // that does not parse, or raises, makes THIS read raise, naming the view.
  const viewValue = (node: Row, path: string): unknown => {
    const id = String(node.node_id);
    const parent = views.stack[views.stack.length - 1];
    // The nesting bound counts the views that WOULD be under evaluation: the
    // stack plus the chain a remembered value nested, so the answer does not
    // depend on what this run happened to read first.
    const bound = (chain: readonly string[]): void => {
      if (views.stack.length + chain.length > VIEW_DEPTH_LIMIT) {
        throw new ViewRefusal(viewDepthMessage([...views.stack.map((f) => f.label), ...chain].slice(0, VIEW_DEPTH_LIMIT + 1)), "OQX");
      }
      if (parent && chain.length > parent.below.length) parent.below = chain;
    };
    const known = views.values.get(id);
    if (known) {
      bound(known.chain);
      return known.value;
    }
    const label = viewLabel(referencePath(path), String(node.name));
    const at = views.stack.findIndex((f) => f.id === id);
    if (at >= 0) throw new ViewRefusal(circularViewMessage([...views.stack.slice(at).map((f) => f.label), label]), "OQX");
    bound([label]);
    const frame = { id, label, below: [] as readonly string[] };
    views.stack.push(frame);
    let value: unknown;
    try {
      const res = new InMemoryEngine(self).run(views.prepare(String(node.value ?? "")), []);
      switch (res.consumer) {
        case "collect": value = res.single ? (res.rows[0] ?? null) : res.rows; break;
        case "count": value = res.count; break;
        case "exists": value = res.exists; break;
        case "none": value = res.none; break;
        case "first": case "single": value = res.row ?? null; break;
      }
      // A handle the view projected (`select d: _data`, `select v: _views`)
      // is the record it stands for, produced here, under this view's frame.
      value = forceLazyRecords(value);
    } catch (e) {
      if (e instanceof ViewRefusal) throw e;
      if (e instanceof OqxError || e instanceof FilterInvalid) throw new FilterInvalid(viewErrorMessage(label, e.message), "OQX");
      throw e;
    } finally {
      views.stack.pop();
    }
    const chain = [label, ...frame.below];
    views.values.set(id, { value, chain });
    if (parent && chain.length > parent.below.length) parent.below = chain;
    return value;
  };
  const isDataFenceNode = (node: Row): boolean => {
    const fence = fenceOfNode(String(node.kind), String(node.name), parseJson(node.attrs));
    return fenceEvaluator(fence.lang, fence.role) === "data";
  };
  // What ONE named fence contributes to its document's members: the single
  // dispatch on its (language, role) pair (graph/views.ts `fenceEvaluator`).
  // The pair that evaluates — `oqx view` — contributes the view's value; every
  // other named fence is inert and contributes its NODE (the row of
  // `docFenceNodes`) — except a DATA fence (`yaml data`, `json data`), which
  // contributes nothing here: its contents are property rows already, so the
  // authored read carries them.
  const fenceContribution = (node: Row, path: string): unknown => {
    const fence = fenceOfNode(String(node.kind), String(node.name), parseJson(node.attrs));
    switch (fenceEvaluator(fence.lang, fence.role)) {
      case "oqx-view": return viewValue(node, path);
      case "data": return undefined;
      case null: return node;
    }
  };
  // The collision rule (§1.6), the one frontmatter and inline already follow:
  // one contributor is its value as it is; more than one is ONE FLAT LIST —
  // the authored values first, then each fence's contribution in document
  // order (a view's rows spliced in; a view that is not a list, and a fence
  // node, one element each).
  const mergeViews = (authored: unknown, values: unknown[]): unknown => {
    if (values.length === 0) return authored;
    if (authored === undefined && values.length === 1) return values[0];
    const out: unknown[] = authored === undefined ? [] : Array.isArray(authored) ? [...authored] : [authored];
    for (const v of values) {
      if (Array.isArray(v)) out.push(...v);
      else out.push(v);
    }
    return out;
  };
  // A bare name on a document: the authored property, merged with the named
  // fences of that name the document declares.
  // `_data.<name>` reads exactly the same thing (§1.2), for every name. Only
  // the views of THIS name are produced.
  const docRead = (ref: ViewsRef, key: string): unknown => {
    const authored = docProp(ref.docId, key);
    if (!fenceNames().has(key)) return authored;
    const contributions = docFenceNodes(ref.docId, ref.path, key).map((n) => fenceContribution(n, ref.path)).filter((v) => v !== undefined);
    return mergeViews(authored, contributions);
  };
  // `_views.<name>`: the views alone.
  const docViewRead = (ref: ViewsRef, key: string): unknown => {
    if (!fenceNames().has(key)) return undefined;
    return mergeViews(undefined, docViewNodes(ref.docId, ref.path, key).map((n) => viewValue(n, ref.path)));
  };
  // The `_views` handle (§1.2): the record name → value of the views a
  // document declares, in name order (as `entries(_frontmatter)` is in key
  // order). Each member is LAZY — a getter that produces that view when it is
  // read — so `_views.<name>` evaluates that view alone, while `entries(_views)`
  // and a projected `_views` (which enumerate it) read them all.
  const docViewBag = (ref: ViewsRef): Record<string, unknown> => {
    const names = [...new Set(docViewNodes(ref.docId, ref.path).map((n) => String(n.name)))].sort();
    const bag = Object.defineProperties(
      Object.create(null) as Record<string, unknown>,
      Object.fromEntries(names.map((name) => [name, { enumerable: true, get: () => docViewRead(ref, name) }])),
    );
    // Observed as a value it is the plain record, every view produced.
    Object.defineProperty(bag, LAZY_RECORD, { value: () => {
      const out = Object.create(null) as Record<string, unknown>;
      for (const name of names) out[name] = bag[name];
      return out;
    } });
    return bag;
  };
  // The whole `_data` bag as entries (`entries(_data)`, a projected `_data`):
  // the authored top-level keys and the names of the document's named fences
  // — views and every other — together, in key order (bytewise, the
  // properties table's — a fence name takes the place an authored key of that
  // spelling would), each once, valued by `docRead`. Every view the document
  // declares is produced; a fence that is not a view evaluates nothing.
  const docDataEntries = (ref: ViewsRef): unknown[] => {
    const authored = authoredKeys(ref.docId, null);
    // A data fence's name is no key of its own: its rows are among the
    // authored keys (and a data fence with no rows adds nothing).
    const names = fenceNames().size === 0 ? [] : docFenceNodes(ref.docId, ref.path).filter((n) => !isDataFenceNode(n)).map((n) => String(n.name));
    const keys = names.length === 0 ? authored : [...new Set([...authored, ...names])].sort(bytewise);
    return topLevelKeys(keys).map((t) => semantics.makeEntry(t, docRead(ref, t)));
  };
  // A source handle (§1.2): a marker — one read per key, nothing produced
  // until it is observed whole (`entries(…)`, a projection), when it is the
  // record of its entries.
  const sourceHandle = (ref: ViewsRef, source: string | null): PropSourceRef => {
    const handle = { [PROP_SOURCE]: true, docId: ref.docId, path: ref.path, source } as PropSourceRef;
    Object.defineProperty(handle, LAZY_RECORD, { value: () => {
      const out = Object.create(null) as Record<string, unknown>;
      for (const e of sourceEntries(handle) as { key: string; value: unknown }[]) out[e.key] = e.value;
      return out;
    } });
    return handle;
  };
  const sourceEntries = (p: PropSourceRef): unknown[] =>
    p.source === null ? docDataEntries({ docId: p.docId, path: p.path }) : docPropEntries(p.docId, p.source);
  // `_fences.<name>`: the nodes of the fences that declare the name — one
  // fence its node row, several the list of them in document order, none
  // absent. A view's fence is its `md:view` node: nothing is evaluated.
  const docFenceRead = (ref: ViewsRef, key: string): unknown => {
    if (!declaredFenceNames().has(key)) return undefined;
    const rows = docFenceNodes(ref.docId, ref.path, key);
    return rows.length === 0 ? undefined : rows.length === 1 ? rows[0] : rows;
  };
  // The `_fences` handle (§1.2): the record name → node(s) of every named
  // fence a document declares, in name order. Members are getters, so a
  // member read and the whole record go through the same path.
  const docFenceBag = (ref: ViewsRef): Record<string, unknown> => {
    const names = [...new Set(docFenceNodes(ref.docId, ref.path).map((n) => String(n.name)))].sort();
    return Object.defineProperties(
      Object.create(null) as Record<string, unknown>,
      Object.fromEntries(names.map((name) => [name, { enumerable: true, get: () => docFenceRead(ref, name) }])),
    );
  };
  // `_source` on a code block (§1.2): the authored body cut from the row's
  // `raw` (graph/views.ts `fenceSource`). The blockquote markers of the
  // block's `blockquote` ancestors are not the body's; a top-level block has
  // none and asks nothing.
  const blockSource = (row: Row): unknown => {
    if (row.type !== "code_fence") return undefined;
    if (typeof row.raw !== "string") return null;
    const ancestors = String(row.ancestor_path ?? "").split("/").filter(Boolean);
    const quoteDepth = ancestors.length === 0 ? 0
      : Number(scalar(`SELECT COUNT(*) FROM blocks WHERE block_id IN (${ancestors.map(() => "?").join(",")}) AND type = 'blockquote'`, ...ancestors) ?? 0);
    return fenceSource(row.raw, quoteDepth);
  };
  // `_name` on a block (§1.2): the name its fence declares; absent on an
  // unnamed fence and on every other block.
  const blockName = (row: Row): unknown => {
    if (row.type !== "code_fence") return undefined;
    const attrs = parseJson(row.attrs);
    return attrs !== null && typeof attrs === "object" ? namedFence(attrs as Record<string, unknown>)?.name : undefined;
  };

  // ---- top-ordinal of a block's top-level ancestor (for section ranges) -----
  const topOrdinal = (block: Row): number => {
    if (block.parent_block == null) return block.ordinal as number;
    // ancestor_path is '/b_x/b_y/…'; first segment is the top-level ancestor.
    const ap = String(block.ancestor_path);
    const first = ap.split("/").filter(Boolean)[0];
    if (!first) return block.ordinal as number;
    const r = one(`SELECT ordinal FROM blocks WHERE doc_id = ? AND block_id = ?`, block.doc_id, first);
    return (r?.ordinal as number) ?? (block.ordinal as number);
  };

  // ---- a document's live blocks in DOCUMENT order (spec/surface §1.2) --------
  // Pre-order over the containment forest (children by parent_block, siblings by
  // (ordinal, block_id)); each row is paired with its top-level ancestor's
  // ordinal, which is what section ranges are expressed in.
  const docBlocksPreorder = (docId: unknown, path: unknown): { row: Row; top: number }[] => {
    const rows = all(`SELECT b.*, ? AS __path FROM blocks b WHERE b.doc_id = ? AND b.deleted_at IS NULL ORDER BY b.ordinal, b.block_id`, path, docId) as Row[];
    const ids = new Set(rows.map((r) => r.block_id));
    const byParent = new Map<string | null, Row[]>();
    for (const r of rows) {
      const parent = r.parent_block != null && ids.has(r.parent_block as string) ? (r.parent_block as string) : null;
      let list = byParent.get(parent);
      if (!list) byParent.set(parent, (list = []));
      list.push(r);
    }
    const out: { row: Row; top: number }[] = [];
    const walk = (parent: string | null, top: number | null): void => {
      for (const r of byParent.get(parent) ?? []) {
        const t = top ?? (r.ordinal as number);
        out.push({ row: r, top: t });
        walk(r.block_id as string, t);
      }
    };
    walk(null, null);
    return out;
  };

  // A document's nodes in DOCUMENT order: by the owning block's pre-order rank
  // (block-less nodes first), then span_start, then node_id. Node ids are content
  // hashes over random doc ids, so an id order would differ per ingest.
  const docNodesInOrder = (docId: unknown, path: unknown): Row[] => {
    const rank = new Map<string, number>();
    docBlocksPreorder(docId, path).forEach((x, i) => rank.set(x.row.block_id as string, i));
    const rows = all(`SELECT n.*, ? AS __path FROM nodes n WHERE n.doc_id = ?`, path, docId) as Row[];
    const pos = (n: Row): number => (n.block_id == null ? -1 : rank.get(n.block_id as string) ?? Number.MAX_SAFE_INTEGER);
    const span = (n: Row): number => (typeof n.span_start === "number" ? n.span_start : -1);
    rows.sort((a, b) => pos(a) - pos(b) || span(a) - span(b) || (a.node_id as string < (b.node_id as string) ? -1 : a.node_id === b.node_id ? 0 : 1));
    return tagAll(rows, "nodes");
  };

  // ---- relations (return row arrays) ----------------------------------------
  const rel: Record<Kind, Record<string, (row: Row) => Row[] | Row | undefined>> = {
    docs: {
      _nodes: (r) => docNodesInOrder(r.doc_id, r.path),
      _blocks: (r) => tagAll(docBlocksPreorder(r.doc_id, r.path).map((x) => x.row), "blocks"),
      // A document's revision list (spec/surface §1.2, 4.7), oldest first.
      _revisions: (r) => docRevisions(r.doc_id),
      // The linked / linking DOCUMENTS are reached through the link rows (3.0
      // follow-up, §9: the `out` / `in` relations are gone): `_out_links collect
      // distinct { from _dst }` and `_in_links collect distinct { from _doc }`.
      _out_links: (r) => tagAll(all(`SELECT e.*, ? AS __path FROM edges e WHERE e.src_doc = ? ORDER BY e.predicate, e.edge_id`, r.path, r.doc_id), "links"),
      _in_links: (r) => tagAll(all(
        `SELECT e.*, d.path AS __path FROM edges e JOIN docs d ON d.doc_id = e.src_doc
         WHERE e.dst_node = ? AND d.deleted_at IS NULL ORDER BY e.predicate, e.edge_id`, r.doc_id), "links"),
    },
    blocks: {
      _children: (r) => tagAll(all(`SELECT b.*, ? AS __path FROM blocks b WHERE b.parent_block = ? AND b.deleted_at IS NULL ORDER BY b.ordinal, b.block_id`, r.__path, r.block_id), "blocks"),
      _nodes: (r) => tagAll(all(`SELECT n.*, ? AS __path FROM nodes n WHERE n.block_id = ? ORDER BY n.span_start, n.node_id`, r.__path, r.block_id), "nodes"),
      _out_links: (r) => tagAll(all(`SELECT e.*, ? AS __path FROM edges e WHERE e.src_block = ? ORDER BY e.predicate, e.edge_id`, r.__path, r.block_id), "links"),
      // enclosing section node(s): md:section whose range contains this block's top ordinal.
      _section: (r) => {
        const top = topOrdinal(r);
        return tagAll(all(
          `SELECT n.*, ? AS __path FROM nodes n WHERE n.doc_id = ? AND n.kind = 'md:section'
             AND json_extract(n.attrs,'$.first_ordinal') <= ? AND json_extract(n.attrs,'$.last_ordinal') >= ?
           ORDER BY json_extract(n.attrs,'$.first_ordinal'), n.node_id`, r.__path, r.doc_id, top, top), "nodes");
      },
    },
    nodes: {
      // the node interpreted as a section (range attrs).
      _blocks: (r) => {
        const f = jattr(r, "first_ordinal"), l = jattr(r, "last_ordinal");
        if (f == null || l == null) return [];
        // blocks whose top-level ancestor's ordinal falls in the section range, in document order.
        const kept = docBlocksPreorder(r.doc_id, r.__path).filter((x) => x.top >= (f as number) && x.top <= (l as number)).map((x) => x.row);
        return tagAll(kept, "blocks");
      },
      _subsections: (r) => {
        const f = jattr(r, "first_ordinal"), l = jattr(r, "last_ordinal"), lvl = jattr(r, "level");
        if (f == null) return [];
        return tagAll(all(
          `SELECT n.*, ? AS __path FROM nodes n WHERE n.doc_id = ? AND n.kind = 'md:section'
             AND json_extract(n.attrs,'$.first_ordinal') >= ? AND json_extract(n.attrs,'$.last_ordinal') <= ?
             AND json_extract(n.attrs,'$.level') > ? ORDER BY json_extract(n.attrs,'$.first_ordinal'), n.node_id`,
          r.__path, r.doc_id, f, l, lvl), "nodes");
      },
      _children: (r) => {
        const f = jattr(r, "first_ordinal"), l = jattr(r, "last_ordinal"), lvl = jattr(r, "level");
        if (f == null) return [];
        // immediate child sections: contained, deeper, with no intervening section.
        return tagAll(all(
          `SELECT i.*, ? AS __path FROM nodes i WHERE i.doc_id = ? AND i.kind = 'md:section'
             AND json_extract(i.attrs,'$.level') > ?
             AND json_extract(i.attrs,'$.first_ordinal') >= ? AND json_extract(i.attrs,'$.last_ordinal') <= ?
             AND NOT EXISTS (SELECT 1 FROM nodes m WHERE m.doc_id = i.doc_id AND m.kind = 'md:section'
               AND json_extract(m.attrs,'$.level') > ? AND json_extract(m.attrs,'$.level') < json_extract(i.attrs,'$.level')
               AND json_extract(m.attrs,'$.first_ordinal') <= json_extract(i.attrs,'$.first_ordinal')
               AND json_extract(m.attrs,'$.last_ordinal') >= json_extract(i.attrs,'$.last_ordinal'))
           ORDER BY json_extract(i.attrs,'$.first_ordinal'), i.node_id`,
          r.__path, r.doc_id, lvl, f, l, lvl), "nodes");
      },
    },
    links: {},
    revisions: {},
  };

  const jattr = (row: Row, k: string): unknown => {
    const a = row.attrs;
    const o = typeof a === "string" ? parseJson(a) : a;
    return o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined;
  };

  // Owning-entity reach-through (single row) with FOREIGN-KEY ELIMINATION
  // (spec/surface §1, 3.0): the owner is handed out as a LAZY row whose identity
  // columns are already known from the child — a block's/node's `doc_id` and
  // `__path` name its document, an edge's `src_doc` and `__path` its source doc,
  // a node's `block_id` (+ `doc_id`, `__path`) its block — so `_doc._id` and
  // `_doc._path` (and `_block._id`/`_block._path`/`_block._doc_id` on a node)
  // read those columns and run NO statement, exactly like the bare `_doc_id`;
  // the full owner row is loaded on the first read of anything else
  // (`_doc.layer`, `_block._text`). The translator mirrors this in SQL
  // (`_doc._id` → the FK column). A Proxy over the backing object so the engine sees a plain tagged
  // row either way (indexing, rendering, `rowRef`).
  const lazyOwner = (known: Record<string, unknown>, t: Kind, load: () => Record<string, unknown> | undefined): Row | undefined => {
    const backing: Row = tag({ ...known }, t)!;
    const knownKeys = new Set<string>(Object.keys(known));
    let filled = false;
    const fill = (): void => {
      if (filled) return;
      filled = true;
      const full = load();
      if (full) Object.assign(backing, full);
    };
    // Only an unknown STRING key is a column read worth the load: symbols (the
    // target tag, the context's own row markers, `Symbol.iterator` probes) are
    // never store columns.
    const loads = (prop: string | symbol): boolean => typeof prop === "string" && !knownKeys.has(prop);
    const proxy = new Proxy(backing, {
      get(target, prop, receiver) {
        if (loads(prop)) fill();
        return Reflect.get(target, prop, receiver);
      },
      has(target, prop) { if (loads(prop)) fill(); return Reflect.has(target, prop); },
      ownKeys(target) { fill(); return Reflect.ownKeys(target); },
      getOwnPropertyDescriptor(target, prop) { if (loads(prop)) fill(); return Reflect.getOwnPropertyDescriptor(target, prop); },
    });
    return proxy;
  };
  const owningDoc = (row: Row): Row | undefined => {
    const id = row.doc_id ?? row.src_doc;
    if (id == null) return undefined;
    const path = row.__path;
    if (typeof path !== "string") return tag(one(`SELECT * FROM docs WHERE doc_id = ?`, id), "docs");
    return lazyOwner({ doc_id: id, path }, "docs", () => one(`SELECT * FROM docs WHERE doc_id = ?`, id));
  };
  // `_dst` on a link row (spec/surface §1.2, 3.0 follow-up): the destination
  // DOCUMENT row when the link points at one (`_dst_kind == "document"` and the
  // document exists — a phantom target has the kind and no row), read by
  // `_dst_id` exactly as `_dst_path` is; absent for a `block` or `external`
  // destination (never reached into). `_doc` stays the source document.
  const destinationDoc = (row: Row): Row | undefined => {
    if (row.dst_kind !== "document") return undefined;
    return tag(one(`SELECT * FROM docs WHERE doc_id = ?`, row.dst_node), "docs");
  };
  // `_doc` on a revision row (spec/surface §1.2, 4.7): the document's CURRENT
  // live row — the revision's `_path` may be an earlier one — and absent (the
  // single-with-no-row marker, as `_dst` on a dangling link) for a tombstoned
  // document: its revisions are rows, `_doc == null` tells them apart.
  const revisionDoc = (row: Row): Row | undefined =>
    tag(one(`SELECT * FROM docs WHERE doc_id = ? AND deleted_at IS NULL`, row.doc_id), "docs");
  const owningBlock = (row: Row): Row | undefined => {
    if (!row.block_id) return undefined;
    const load = (): Record<string, unknown> | undefined =>
      one(`SELECT b.*, d.path AS __path FROM blocks b JOIN docs d ON d.doc_id = b.doc_id WHERE b.block_id = ?`, row.block_id);
    if (typeof row.__path !== "string") return tag(load(), "blocks");
    return lazyOwner({ block_id: row.block_id, doc_id: row.doc_id, __path: row.__path }, "blocks", load);
  };
  // `_block` on a link row (spec/surface §1.2, 4.11): the SOURCE block the link
  // was written in — the blocks row `_block_id` (the edge's `src_block`) names,
  // in the source document (`__path` is already the block's document path) —
  // mirroring `_doc`; absent when the link has none (a frontmatter link).
  const linkBlock = (row: Row): Row | undefined => {
    if (!row.src_block) return undefined;
    const load = (): Record<string, unknown> | undefined =>
      one(`SELECT b.*, d.path AS __path FROM blocks b JOIN docs d ON d.doc_id = b.doc_id WHERE b.block_id = ?`, row.src_block);
    if (typeof row.__path !== "string") return tag(load(), "blocks");
    return lazyOwner({ block_id: row.src_block, doc_id: row.src_doc, __path: row.__path }, "blocks", load);
  };

  // ---- engine attributes -----------------------------------------------------
  // `_`-prefixed, snake_case (see the name rule above; spec/surface §1.2, 5.0).
  // `_path` (and the edge field `_dst_path`) is the REFERENCE form (`/a/b.md`,
  // §1 "Paths", 2.0): the rows carry the storage form (`path`, the `__path` join
  // column) and the read roots it, so nothing below the binding changes. run.ts
  // roots the string literals a query compares them with. `undefined` means
  // "not an attribute" — the caller falls through to the handles, relations and
  // the author's data.
  const attribute = (row: Row, t: Kind, name: string): unknown => {
    if (t === "docs") switch (name) {
      case "_id": return row.doc_id;
      case "_path": return referencePath(String(row.path));
      case "_hash": return row.file_hash == null ? null : hex(row.file_hash);
      // `_updated_at` / `_created_at` are the row's own columns since store
      // 17.0 (M2, D6; spec/surface §1.2): `updated_at` is the ts of the commit
      // that last minted the head — content, structure, path or liveness, so a
      // rename counts — and `created_at` the identity's birth (when omgbase
      // first observed the document, not a filesystem time), kept across a
      // tombstone and its revival and independent of any revision row.
      case "_updated_at": return row.updated_at ?? null;
      case "_created_at": return row.created_at ?? null;
      // `_raw`: the exact file bytes (spec/store §6.1, frontmatter included).
      case "_raw": return docsRead(store, String(row.doc_id))?._raw ?? null;
      // `_title`: the computed title (spec/properties §3.3 — the authored
      // title, else the first H1, else absent → null). The bare `title` is the
      // authored key alone.
      case "_title": return docProp(String(row.doc_id), "_title", "computed") ?? null;
      // `_tags`: the union of the authored tags (frontmatter + inline, by the
      // property rule) and the body `#hashtags` (the computed `_tags` row,
      // spec/properties §3.3), deduped, authored first in authored order, then
      // the hashtags in document order; null when both are absent. The bare
      // `tags` is the authored list alone.
      case "_tags": return docTags(String(row.doc_id));
      case "_format": return row.format;
    }
    if (t === "blocks") switch (name) {
      case "_id": return row.block_id;
      case "_path": return referencePath(String(row.__path));
      // `_raw`: the block's raw source bytes — its own row's `raw` (store 17.0,
      // D10; a container's raw holds its children verbatim); `_text` is the
      // normalized text.
      case "_raw": return row.raw ?? null;
      case "_hash": return row.raw_hash == null ? null : hex(row.raw_hash);
      // `_updated_at` / `_created_at` (store 17.0, M2/D6): the block's own
      // columns — `updated_at` the ts of the commit that last changed THIS
      // block (14.2's meaning kept: a `same` carry does not move it; a
      // container's moves when its raw changes), `created_at` the commit that
      // first wrote the id, carried across resurrection (the pool row keeps
      // it) and cross-document moves (the evicted row keeps it).
      case "_updated_at": return row.updated_at ?? null;
      case "_created_at": return row.created_at ?? null;
      case "_doc_id": return row.doc_id;
      case "_type": return row.type;
      case "_name": return blockName(row);
      case "_text": return row.text;
      case "_source": return blockSource(row);
      case "_attrs": return parseJson(row.attrs);
      case "_ordinal": return row.ordinal;
      case "_depth": return row.depth;
    }
    if (t === "nodes") switch (name) {
      case "_id": return row.node_id;
      case "_path": return referencePath(String(row.__path));
      case "_doc_id": return row.doc_id;
      case "_block_id": return row.block_id ?? null;
      case "_kind": return row.kind;
      case "_name": return row.name;
      case "_value": return row.value;
      case "_attrs": return parseJson(row.attrs);
    }
    if (t === "links") switch (name) {
      // the store's columns under the surface's names (spec/surface §1.2).
      case "_id": return row.edge_id;
      case "_path": return referencePath(String(row.__path));
      case "_doc_id": return row.src_doc;
      case "_block_id": return row.src_block ?? null;
      case "_via_id": return row.via_node ?? null;
      case "_dst_id": return row.dst_node;
      case "_dst_path": {
        const p = scalar(`SELECT path FROM docs WHERE doc_id = ?`, row.dst_node);
        return p == null ? null : referencePath(String(p));
      }
      case "_uri": return scalar(`SELECT uri FROM external_nodes WHERE node_id = ?`, row.dst_node) ?? null;
      case "_field": return row.src_field ?? null;
      case "_predicate": case "_provenance": case "_dst_kind": case "_anchor": return row[name.slice(1)];
    }
    if (t === "revisions") switch (name) {
      // the `revisions` × `commits` columns under docs_history's names, `_`-prefixed (spec/surface §1.2, 4.7).
      case "_id": case "_rev": return row.rev_id;
      case "_path": return referencePath(String(row.path));
      case "_seq": return row.seq;
      case "_doc_id": return row.doc_id;
      case "_commit": return row.commit_id;
      case "_ts": return row.ts;
      case "_origin": return row.origin;
      case "_actor": return row.actor ?? null;
      case "_reason": return row.reason ?? null;
      case "_hash": return hex(row.rendered_hash);
      case "_is_current": return row.is_current === 1 || row.is_current === true;
      case "_archived": return row.archived === 1 || row.archived === true;
    }
    return undefined;
  };
  // `_tags` on a document: authored ∪ hashtags, each list as the property rule
  // reads it (a scalar-authored `tags: x` is one element), deduped by value
  // (canonical JSON, so both engines agree on non-string elements).
  const docTags = (docId: string): unknown => {
    const asList = (v: unknown): unknown[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
    const authored = asList(docProp(docId, "tags"));
    const hashtags = asList(docProp(docId, "_tags", "computed"));
    if (authored.length === 0 && hashtags.length === 0) return null;
    const seen = new Set<string>();
    const out: unknown[] = [];
    for (const v of [...authored, ...hashtags]) {
      const k = JSON.stringify(v) ?? "undefined";
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(v);
    }
    return out;
  };

  // ---- get ------------------------------------------------------------------
  const getFrom = (row: unknown, key: string): unknown => {
    if (row == null) return undefined;
    // The root row: `^$it._id` is the repository id, `^$it.<target>` the lazy
    // root scan (the same handle `^<target>` / `root(name)` hands out).
    if ((row as RootRow)[ROOT_ROW]) {
      if (key === "_id") return repoId;
      return rootFns[key] ? rootFns[key]!() : undefined;
    }
    if ((row as PropSourceRef)[PROP_SOURCE]) {
      const p = row as PropSourceRef;
      // `_data.<k>` is the authored value merged with the fences of that
      // name, as the bare `<k>` is; `_frontmatter.<k>` / `_inline.<k>` one
      // authored source.
      return p.source === null ? docRead({ docId: p.docId, path: p.path }, key) : docProp(p.docId, key, p.source);
    }
    const t = (row as Row)[TARGET];
    if (!t) {
      // a plain value (parsed attrs/json object, or a lifted array element): plain access.
      return (row as Record<string, unknown>)[key];
    }
    const r = row as Row;

    // A `$` name is OQX's (`$it`, `$key`, … — resolved by the engine before
    // the row) or unknown — never an omgbase attribute. Row-scoped domain
    // functions (text/semantic/under_*/…) never arrive here: run.ts rewrites
    // them to `$it.fn(…)`, so they reach callMethod with the row as receiver.

    // An underscore-prefixed name is the engine's (the name rule above): an
    // attribute, a reach-through, a relation or a source handle — never the
    // author's.
    if (key.startsWith("_")) {
      if (ATTRIBUTES[t].has(key)) return attribute(r, t, key);

      // reach-through to owning entities, from a link row to its destination and
      // from a revision to its document's current row — statically single
      // relations: absent is the single-with-no-row marker.
      if (t === "revisions" && key === "_doc") return revisionDoc(r) ?? ABSENT_SINGLE;
      if (t !== "docs" && key === "_doc") return owningDoc(r) ?? ABSENT_SINGLE;
      if (t === "nodes" && key === "_block") return owningBlock(r) ?? ABSENT_SINGLE;
      if (t === "links" && key === "_dst") return destinationDoc(r) ?? ABSENT_SINGLE;
      if (t === "links" && key === "_block") return linkBlock(r) ?? ABSENT_SINGLE;

      // relations.
      const rels = rel[t];
      if (rels[key]) return rels[key]!(r);

      // The source handles of a document: `_data` is the document's data —
      // the authored values (frontmatter + inline) merged with its named
      // fences (a view's value, any other fence's node) — the other two one
      // authored source each; `_data.<k>` is the bare `<k>`, and the one way
      // to an authored key spelled `_x`.
      if (t === "docs" && SOURCE_HANDLES.has(key)) return sourceHandle({ docId: String(r.doc_id), path: String(r.path) }, handleSource(key));
      // `_views`: the document's views alone (§1.6) — `_views.<name>`, `entries(_views)`.
      if (t === "docs" && key === VIEWS_HANDLE) return docViewBag({ docId: String(r.doc_id), path: String(r.path) });
      // `_fences`: the document's named fences as nodes (§1.6) — `_fences.<name>`, `entries(_fences)`.
      if (t === "docs" && key === FENCES_HANDLE) return docFenceBag({ docId: String(r.doc_id), path: String(r.path) });
      // Any other `_name` is no engine name of this kind (names.ts refuses it
      // statically, before any row is read): absent.
      return undefined;
    }

    // A bare target name that is not one of this row's relations reads a
    // property the row has none of (spec/surface §1.1, 2.0): loud, naming the
    // root-row spelling. `docs`/`links` never get here (run.ts refuses them
    // statically); `blocks` on a block or edge row, `nodes` on a node or edge
    // row and `revisions` on anything but a document do.
    if (ROOTS.has(key)) throw new FilterInvalid(bareTargetMessage(key, null), "OQX");

    // the author's data — every bare name; on a document, merged with the
    // named fences it declares under that name (§1.6).
    if (t === "docs") return docRead({ docId: String(r.doc_id), path: String(r.path) }, key);
    // blocks / nodes: a bare identifier flattens into attrs: `checked` reads
    // `_attrs.checked`. An absent key is undefined (silently false in a
    // predicate), matching a doc's missing frontmatter key.
    if (t === "blocks" || t === "nodes") return jattr(r, key);
    return undefined;
  };


  // ---- domain functions (row-scoped, via callMethod on `$it`) ---------------
  const method = (name: string, recv: unknown, args: unknown[]): CallResult => {
    const r = recv as Row;
    const t = r?.[TARGET];
    switch (name) {
      case "text": return { handled: true, value: textMatch(t, r, String(args[0] ?? "")) };
      case "semantic": return { handled: true, value: semanticScore(t, r, String(args[0] ?? "")) };
      case "has_anchor": {
        requireTarget(t, "blocks", "has_anchor");
        return { handled: true, value: !!one(`SELECT 1 FROM edges WHERE src_block = ? AND anchor IS NOT NULL LIMIT 1`, r.block_id) };
      }
      case "child_count": {
        requireTarget(t, "blocks", "child_count");
        return { handled: true, value: (scalar(`SELECT COUNT(*) FROM blocks WHERE parent_block = ? AND deleted_at IS NULL`, r.block_id) as number) };
      }
      case "parent_type": {
        requireTarget(t, "blocks", "parent_type");
        return { handled: true, value: scalar(`SELECT type FROM blocks WHERE block_id = ?`, r.parent_block) ?? null };
      }
      case "has_edge": {
        const pred = String(args[0]);
        const srcCol = t === "blocks" ? "src_block = ?" : "src_doc = ?";
        const srcVal = t === "blocks" ? r.block_id : r.doc_id;
        if (args.length >= 2) return { handled: true, value: !!one(`SELECT 1 FROM edges WHERE ${srcCol} AND predicate = ? AND dst_node = ? LIMIT 1`, srcVal, pred, args[1]) };
        return { handled: true, value: !!one(`SELECT 1 FROM edges WHERE ${srcCol} AND predicate = ? LIMIT 1`, srcVal, pred) };
      }
      case "under": { requireTarget(t, "blocks", "under"); return { handled: true, value: underSubtree(r, String(args[0])) }; }
      case "under_heading": { requireTarget(t, "blocks", "under_heading"); return { handled: true, value: underHeading(r, String(args[0])) }; }
      case "within": { requireTarget(t, "blocks", "within"); return { handled: true, value: within(r, String(args[0])) }; }
      case "under_kind": { requireTarget(t, "blocks", "under_kind"); return { handled: true, value: underKind(r, String(args[0]), args[1] as string | undefined) }; }
      case "yaml_path": { requireTarget(t, "blocks", "yaml_path"); return { handled: true, value: keyPath(r, String(args[0]), "yaml") }; }
      case "json_pointer": { requireTarget(t, "blocks", "json_pointer"); return { handled: true, value: keyPath(r, String(args[0]), "json") }; }
      default: return { handled: false };
    }
  };

  const textMatch = (t: Kind | undefined, r: Row, terms: string): boolean => {
    if (t === "links" || t === "revisions") throw new FilterInvalid(`text(...) is not available on the ${t} target`, "10 §5");
    const match = sanitizeFtsQuery(terms);
    if (match === "") return false;
    if (t === "docs") return !!one(`SELECT 1 FROM blocks_fts JOIN blocks b ON b.rowid = blocks_fts.rowid WHERE b.doc_id = ? AND blocks_fts MATCH ? LIMIT 1`, r.doc_id, match);
    if (t === "nodes") return !!one(`SELECT 1 FROM nodes_fts WHERE rowid = (SELECT rowid FROM nodes WHERE node_id = ?) AND nodes_fts MATCH ? `, r.node_id, match);
    // blocks
    return !!one(`SELECT 1 FROM blocks_fts WHERE rowid = (SELECT rowid FROM blocks WHERE block_id = ?) AND blocks_fts MATCH ?`, r.block_id, match);
  };

  // `semantic("phrase")` is the semantic capability's scorer (README §6; Phase
  // 2): a block's score is the cosine of the cache row for its CURRENT
  // (raw_hash, ctx_hash) against the query vector (spec/surface §1.3,
  // spec/search §3 — since search 1.1), a document's that of its doc vector;
  // the scorer is built once per query. The target check comes first (a
  // `semantic()` on nodes/links/revisions is `filter_invalid` on every
  // composition); on a store without the module the call is
  // `capability_unavailable { semantic, disabled }` (phase-1-contracts §2.1).
  const semantic = semanticOf(db);
  let scorer: SemanticScorer | undefined;
  const semanticScore = (t: Kind | undefined, r: Row, phrase: string): number | null => {
    if (t === "nodes" || t === "links" || t === "revisions") throw new FilterInvalid("semantic(...) is available on the docs and blocks targets", "OQX semantic");
    if (!semantic) throw CapabilityUnavailable.semanticDisabled();
    // spec/store §5.10 (Phase 4b): the row switched off by `omg embed disable`
    // with a provider configured → `{ semantic, disabled, fix: "omg embed enable" }`.
    if (semanticSwitchedOff(db, repoId)) throw CapabilityUnavailable.semanticSwitchedOff();
    const resolved = sv?.get(phrase);
    if (!resolved) throw new FilterInvalid(`semantic(${JSON.stringify(phrase)}) needs an embedding provider; none is configured for this query`, "OQX semantic");
    scorer ??= semantic.scorer(repoId);
    if (t === "docs") return scorer.doc(String(r.doc_id), resolved);
    const path = typeof r.__path === "string" ? r.__path : String(scalar(`SELECT path FROM docs WHERE doc_id = ?`, r.doc_id) ?? "");
    return scorer.block({ doc_id: String(r.doc_id), path, ordinal: Number(r.ordinal), type: String(r.type), raw_hash: r.raw_hash as Buffer }, resolved);
  };

  const underSubtree = (r: Row, target: string): boolean => {
    const ap = String(r.ancestor_path ?? "");
    return ap.includes(`/${target}/`) || r.block_id === target;
  };
  const underHeading = (r: Row, text: string): boolean => {
    const top = topOrdinal(r);
    return !!one(
      `SELECT 1 FROM sections s JOIN blocks hb ON hb.block_id = s.heading_block
       WHERE s.doc_id = ? AND lower(hb.text) LIKE '%' || lower(?) || '%' AND s.first_ordinal <= ? AND s.last_ordinal >= ? LIMIT 1`,
      r.doc_id, text, top, top);
  };
  // `within(t)`: a doc id, else a path in either form (`/texts/*`, `texts/*`,
  // `texts/x.md`) matched against the storage path.
  const within = (r: Row, target: string): boolean => {
    if (target.startsWith("d_")) return r.doc_id === target;
    const path = storagePath(target);
    if (path.includes("*")) {
      const like = path.replace(/[%_]/g, "\\$&").replace(/\*/g, "%");
      return !!one(`SELECT 1 WHERE ? LIKE ? ESCAPE '\\'`, r.__path, like);
    }
    return r.__path === path;
  };
  const underKind = (r: Row, kind: string, name?: string): boolean => {
    const ap = String(r.ancestor_path ?? "").split("/").filter(Boolean);
    if (ap.length === 0) return false;
    const placeholders = ap.map(() => "?").join(",");
    if (name != null) {
      return !!one(
        `SELECT 1 FROM blocks WHERE block_id IN (${placeholders}) AND type = ? AND (lower(text) LIKE '%' || lower(?) || '%' OR json_extract(attrs,'$.key') = ?) LIMIT 1`,
        ...ap, kind, name, name);
    }
    return !!one(`SELECT 1 FROM blocks WHERE block_id IN (${placeholders}) AND type = ? LIMIT 1`, ...ap, kind);
  };
  const keyPath = (r: Row, path: string, kind: "yaml" | "json"): boolean => {
    const key = kind === "json" ? path.replace(/^#?\/?/, "").split("/").join(".") : path;
    const leaf = key.split(".").pop()!;
    if (String(r.type ?? "").startsWith(`${kind}:`) === false) return false;
    return jattr(r, "key") === leaf || jattr(r, "key") === key;
  };

  // ---- refs(x): document references held in a property (spec/surface §1.3, 1.5)
  // `x` is a string, a list, or absent; every string element that names a live
  // document of this repo — a doc id (`d_…`), a repo-root-absolute path
  // (`/a/b.md`) or a bare repo-relative path (`a/b.md`) — resolves to that
  // document's row; anything else (a dangling reference, a non-string element)
  // is dropped. Order preserved, duplicates kept. Each element is one indexed
  // lookup under the root scan's guards and columns (`sql/scan.ts`), so the rows
  // are indistinguishable from scanned ones and the docs root is never read.
  const refDoc = (ref: string): Row | undefined => {
    const g = guards("docs", repoId);
    const path = storagePath(ref);
    const byPath = one(`SELECT ${COLS.docs} FROM ${FROM.docs} WHERE ${g.sql} AND d.path = ?`, ...g.params, path);
    if (byPath) return tag(byPath, "docs");
    if (!ref.startsWith("d_")) return undefined;
    return tag(one(`SELECT ${COLS.docs} FROM ${FROM.docs} WHERE ${g.sql} AND d.doc_id = ?`, ...g.params, ref), "docs");
  };
  const refs = (x: unknown): Row[] => {
    const items = x == null ? [] : Array.isArray(x) ? x : [x];
    const out: Row[] = [];
    for (const item of items) {
      if (typeof item !== "string") continue;
      const row = refDoc(item);
      if (row) out.push(row);
    }
    return out;
  };

  // Store indexes by (target, path) — one object, one set of prepared statements,
  // for the whole run (`null`: the path is not indexable).
  const indexes = new Map<string, RowIndex | null>();
  const storeIndex = (collection: object, path: readonly string[]): RowIndex | undefined => {
    const root = rootScans.get(collection);
    // The revisions scan has no store index (4.7): the engine builds its own
    // over the materialized rows (one SELECT per context).
    if (!root || root.target === "revisions") return undefined;
    const key = `${root.target}\u0000${JSON.stringify(path)}`;
    let index = indexes.get(key);
    if (index === undefined) {
      index = storeIndexFor(root.target, path, { db, repoId, tag: (rows, t) => tagAll(rows, t), get: getFrom, rows: root.rows, identity }) ?? null;
      indexes.set(key, index);
    }
    return index ?? undefined;
  };
  // A row's identity — `$key` (spec/oqx §16, 0.20): its id column for every
  // kind. Anything else (a record a query or a view projected, a property bag,
  // a lifted value) is answered with the value ITSELF, which is how the engine
  // reads "this context does not name it" (spec/oqx 0.34, spec/surface §1.1):
  // it is then known by its own `$key` member when it carries a present one,
  // else structurally. Never answer anything else for a value that is not a
  // row of this context.
  const identity = (row: unknown): unknown => {
    const t = (row as Row)?.[TARGET];
    if (t === "docs") return (row as Row).doc_id;
    if (t === "blocks") return (row as Row).block_id;
    if (t === "nodes") return (row as Row).node_id;
    if (t === "links") return (row as Row).edge_id;
    if (t === "revisions") return (row as Row).rev_id;
    return row;
  };

  // ---- the resolver behind `@` (spec/surface §1.7, 6.10; spec/oqx §26) -------
  // Given one present, non-list value: a row this context handed out comes
  // back unchanged; a string is an ADDRESS — a `d_` / `b_` / `n_` id, a
  // document path in either form, or `path#fragment` (the block a heading's
  // text or a `^anchor` locates in that document) — and everything else is
  // nothing. A row is fetched through the store indexes of the root scans
  // (store-index.ts: the same statements, guards, columns and tagging as a
  // probe on `_id` / `_path`), so it is indistinguishable from a scanned row,
  // a deleted document or another repository's row is nothing, and the root
  // is never read. Each distinct address is looked up ONCE per run, misses
  // included (the store does not change under a query), and two addresses of
  // one row hand out ONE object.
  const resolved = new Map<string, Row | undefined>();
  const canonical = new Map<string, Row>();
  const rowBy = (t: "docs" | "blocks" | "nodes", key: "_id" | "_path", value: string): Row | undefined => {
    for (const r of storeIndex(lazyRoot(t), [key])!.lookupRows!(value)) {
      const id = `${t}\u0000${String(identity(r))}`;
      const known = canonical.get(id);
      if (known) return known;
      canonical.set(id, r as Row);
      return r as Row;
    }
    return undefined;
  };
  const NODE_ID = /^n_[0-9a-f]{12}$/;
  const resolveAddress = (address: string): Row | undefined => {
    if (address.startsWith("d_") && isValidId(address, "d")) return rowBy("docs", "_id", address);
    if (address.startsWith("b_") && isValidId(address, "b")) return rowBy("blocks", "_id", address);
    if (address.startsWith("n_") && NODE_ID.test(address)) return rowBy("nodes", "_id", address);
    const doc = rowBy("docs", "_path", referencePath(address));
    if (doc) return doc;
    const at = address.indexOf("#");
    if (at < 0) return undefined;
    const owner = rowBy("docs", "_path", referencePath(address.slice(0, at)));
    const fragment = address.slice(at + 1);
    if (!owner || fragment === "") return undefined;
    const ids = fragmentBlocks(String(owner.doc_id), fragment);
    if (ids.length === 0) return undefined;
    if (ids.length > 1) throw new FilterInvalid(ambiguousAddressMessage(address, ids), "OQX");
    return rowBy("blocks", "_id", ids[0]!);
  };
  // The live blocks a fragment locates in a document, by id: `^name` — the
  // blocks carrying an `md:anchor` node of that name; anything else — the
  // headings whose normalized text equals the fragment's (the rule of
  // `docs_append`'s `section`: an ATX spelling loses its hashes). Exact only.
  const fragmentBlocks = (docId: string, fragment: string): string[] => {
    if (fragment.startsWith("^")) {
      return all(
        `SELECT DISTINCT n.block_id AS block_id FROM nodes n JOIN blocks b ON b.block_id = n.block_id
         WHERE n.doc_id = ? AND n.kind = 'md:anchor' AND n.name = ? AND b.deleted_at IS NULL ORDER BY n.block_id`,
        docId, fragment.slice(1)).map((r) => String(r.block_id));
    }
    const needle = /^[ \t]*#/.test(fragment) ? normalizeVisibleText(fragment, "heading") : normalizeText(fragment);
    return all(`SELECT block_id, text FROM blocks WHERE doc_id = ? AND type = 'heading' AND deleted_at IS NULL ORDER BY block_id`, docId)
      .filter((r) => normalizeText(String(r.text ?? "")) === needle)
      .map((r) => String(r.block_id));
  };
  const resolve = (value: unknown): unknown => {
    if (typeof value === "string") {
      if (resolved.has(value)) return resolved.get(value);
      const row = resolveAddress(value);
      resolved.set(value, row);
      return row;
    }
    // Pass-through: a row of any kind this context handed out is itself.
    if (value !== null && typeof value === "object" && (value as Row)[TARGET]) return value;
    return undefined;
  };

  const self: DataContext = {
    // The root scope's names (spec/oqx §2 step 5 at the root): the five lazy
    // scans and `_id`, the repository id — so `^docs` / `0^docs` from any row is
    // the scan and `^_id` / `0^_id` the id.
    root(name: string): unknown {
      if (opts.rowsRoot && name === opts.rowsRoot.name) return opts.rowsRoot.rows;
      if (name === "_id") return repoId;
      return rootFns[name] ? rootFns[name]!() : undefined;
    },
    // The root scope's row (oqx 0.18): the repository, so `^$it` from a
    // top-level row is the root row and `^$it.docs` the docs scan.
    rootObject(): unknown {
      return rootRow;
    },
    get: getFrom,
    // Row position (spec/oqx §3): a tagged row is ONE row (single — the engine's
    // default for a non-iterable object), a lazy scan (an iterable Proxy) a
    // collection, the absent-single marker one row with none.
    toRows(value: unknown): Iterable<unknown> {
      if (value == null || value === ABSENT_SINGLE) return [];
      if (Array.isArray(value)) return value;
      if (typeof value === "object" && (value as Row)[TARGET]) return [value];
      if (typeof value === "object" && Symbol.iterator in (value as object)) return value as Iterable<unknown>;
      return [value];
    },
    // Value position: the absent-single marker is absent.
    materialize(value: unknown): unknown {
      return value === ABSENT_SINGLE ? undefined : value;
    },
    identityOf: identity,
    // `@x` (spec/surface §1.7): the resolver above.
    resolve,
    // A store-backed equality index for a ROOT SCAN handle on a column or
    // property SQLite indexes (store-index.ts); `undefined` for any other
    // collection (a relation's rows, a lifted array) or path, so the engine
    // builds its own over the materialized rows.
    indexFor(collection: unknown, path: readonly string[]): RowIndex | undefined {
      if (collection === null || typeof collection !== "object") return undefined;
      const root = rootScans.get(collection);
      if (!root) return undefined;
      // The key lookup `docs["d_14"]` (spec/oqx §27, spec/surface §1.8) asks
      // for an index on the rows' IDENTITY, the path `$key`: every kind is
      // known by its id column, so the `_id` index is that index (and the
      // revisions scan, which has none, is scanned).
      if (path.length === 1 && path[0] === "$key") return storeIndex(collection, ["_id"]);
      // A bare docs name some document declares as a named fence (§1.6) has
      // no store index: the properties table holds the authored half only, so
      // the engine builds its own over the rows, whose reads merge the fences.
      if (root.target === "docs" && path.length === 1 && !/^[_$]/.test(path[0]!) && fenceNames().has(path[0]!)) return undefined;
      return storeIndex(collection, path);
    },
    // Free functions: oqx-js builtins (list/size/has) plus `range(s)`, which
    // coerces a string value to a range so `<point> in range(prop)` tests
    // coverage. range() is the explicit opt-in over the store's plain string;
    // it delegates here (rather than only to the oqx-js builtin) so a future
    // pushdown can serve the property's autopromoted/cached bounds — see
    // detectRange + val_json in store/properties.ts.
    callFunction(name: string, args: unknown[]): CallResult {
      // `entries(_data)` / `entries(_frontmatter)` / `entries(_inline)`: the source
      // handle is lazy (a PropSourceRef, not a plain object), so materialize its
      // property bag as entries here; any other argument falls through to the
      // oqx builtin.
      // `keys(…)` (oqx 0.35) and `size(…)` read the same bag: its keys, its
      // key count — never the handle's own fields (the Rust host hands the bag
      // over as a plain object, so both engines answer alike).
      if ((args[0] as PropSourceRef | undefined)?.[PROP_SOURCE]) {
        if (name === "entries") return { handled: true, value: sourceEntries(args[0] as PropSourceRef) };
        if (name === "keys") return { handled: true, value: (sourceEntries(args[0] as PropSourceRef) as { key: string }[]).map((e) => e.key) };
        if (name === "size") return { handled: true, value: sourceEntries(args[0] as PropSourceRef).length };
      }
      if (name === "refs") return { handled: true, value: refs(args[0]) };
      // `date(x)` / `dur(x)` (spec/surface §1.3 "Dates and durations", 4.8):
      // pure over their argument except the named points, which read the host
      // clock (pinned by the spec clock seam). run.ts folds a literal argument
      // before planning, so the arm here serves the non-literal ones.
      const dated = dateFunction(name, args);
      if (dated.handled) return dated;
      if (name === "range") {
        const s = args[0];
        if (semantics.isRange(s)) return { handled: true, value: s };
        const rv = typeof s === "string" ? detectRange(s) : null;
        return { handled: true, value: rv ? semantics.makeRange(rv.lo, rv.hi, rv.exclusiveEnd) : null };
      }
      const fn = semantics.BUILTIN_FUNCTIONS[name];
      return fn ? { handled: true, value: fn(args) } : { handled: false };
    },
    // Domain methods first, then the date methods (`plus`/`minus`/`until`/the
    // fields/`format` on a date string, `dur_text`/`dur_iso` on a number —
    // §1.3 4.8; total: any other receiver is absent); fall back to oqx-js
    // builtin methods (contains/startsWith/endsWith/matches/size/lower/upper).
    callMethod(name: string, recv: unknown, args: unknown[]): CallResult {
      // The whole `_data` (§1.2), as the runner rewrote it: on a document row
      // the record of its authored keys and views, every view produced; on
      // anything else, the plain navigation it was.
      if (name === DATA_RECORD_METHOD) {
        const row = recv as Row | null | undefined;
        if (row?.[TARGET] === "docs") return { handled: true, value: lazyRecord(sourceHandle({ docId: String(row.doc_id), path: String(row.path) }, null)) };
        return { handled: true, value: getFrom(recv, DATA_HANDLE) };
      }
      const r = method(name, recv, args);
      if (r.handled) return r;
      const dated = dateMethod(name, recv, args);
      if (dated.handled) return dated;
      const fn = semantics.BUILTIN_METHODS[name];
      return fn ? { handled: true, value: fn(recv, args) } : { handled: false };
    },
  };
  return self;
}

/** The eval error of an address whose fragment locates more than one block (spec/surface §1.7): the address as written and the blocks' ids in id order. */
export function ambiguousAddressMessage(address: string, ids: readonly string[]): string {
  return `\`@\` cannot resolve ${JSON.stringify(address)}: the fragment locates ${ids.length} blocks (${ids.join(", ")}) — address one by its id`;
}

function requireTarget(t: Kind | undefined, want: Target, fn: string): void {
  if (t !== want) throw new FilterInvalid(`${fn}() is only available on the ${want} target`, "10 §5");
}
function hex(b: unknown): string {
  return Buffer.isBuffer(b) ? b.toString("hex") : String(b);
}

/** Tag SQL rows with their target so the store context resolves them (used by the
 * tier-3 planner to hand produced rows back for residual evaluation). */
export function tagRows(rows: Record<string, unknown>[], target: Kind): unknown[] {
  return tagAll(rows, target);
}

/**
 * A store row surfacing as a VALUE in a result (spec/surface §1.4, rows as
 * values, 1.2) is rendered as `{ _id, _path }` (5.0) — its id column and its
 * document's path in the reference form (`/a.md`, §1 "Paths"), the same two keys
 * every hit carries, spelled as the attributes that read them — never the store
 * row itself.
 * Returns undefined for anything that is not a tagged row (run.ts leaves those
 * alone).
 */
export function rowRef(value: unknown): { _id: string; _path: string } | undefined {
  const t = (value as Row | null | undefined)?.[TARGET];
  if (!t) return undefined;
  const r = value as Row;
  const id = t === "docs" ? r.doc_id : t === "blocks" ? r.block_id : t === "nodes" ? r.node_id : t === "revisions" ? r.rev_id : r.edge_id;
  // a revision's path is `revisions.path` — the path it was committed under
  // (a move re-paths the current revision; §1.2, 4.7).
  const path = t === "docs" || t === "revisions" ? r.path : r.__path;
  return { _id: String(id), _path: path == null ? "" : referencePath(String(path)) };
}

export { TARGET };
