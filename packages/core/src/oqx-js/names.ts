// Unknown names (spec/surface §1.5, 4.6; simplified in 5.0). A query that
// projects, filters or orders by a name no row of the scope's kind can carry —
// `select _path, target from links` (links have `_dst_path`), `where preview !=
// ""` on blocks — used to run silently: an absent column in every row, a
// predicate true or false of every row. This pass judges every name the query
// reads (`@omgbase/oqx`'s `references`, AST.md §5b) against the row kind it is
// read from, statically — before any row is read, so the verdict never depends
// on the query's own filter — and either records a hint or refuses the query.
//
// The name rule (§1.2, 5.0) makes the judgement two-sided:
//   • an UNDERSCORE-prefixed name is an engine name — an attribute, a
//     reach-through, a source handle or a relation of the kind, a CLOSED set —
//     so a `_x` that is none of them is `filter_invalid` naming the kind's
//     engine names (the one loud error of this pass; both modes);
//   • a BARE name is the author's — on a document a frontmatter or inline key,
//     on a block or node a key of its `attrs` — and is judged against the
//     VOCABULARY of the kind in this repository: a name at least one live object
//     carries is known (however partial: `stage` on three processes out of
//     twenty documents is the data model working); a name no object carries is
//     the complaint — on a read the result carries one hint per offending name
//     and the rows still come back; a write selector (the AST entry,
//     `unknownNames: "refuse"`) is refused, since a name no row carries would
//     select every row. The hint's nearest match is drawn from the authored keys
//     AND the engine names, so the one hint worth keeping survives: a bare
//     `title` / `id` / `path` / `tags` / `format` that spells an engine attribute
//     without its prefix says "did you mean `_title`?". A `links` or `revisions`
//     row carries no authored data at all, so a bare name there is
//     `filter_invalid` either way (closed row shape). A repository with no live
//     object of an open kind has no vocabulary: the check is skipped for that
//     kind. The vocabulary is read once per (repository, kind) and cached on the
//     repository's head commit (`MAX(commits.seq)`), the one thing every
//     property or attrs change moves.
//
// A `$`-prefixed name that is not one of the language's recognized intrinsics
// (`@omgbase/oqx`'s `references` already excludes `$it`/`$key`/`$rows`/
// `$depth`/`$stop`/`$leaf`/`$frontier`/`$ordinal`) reaches this pass as an
// ordinary bare name — notably the pre-5.0 (in fact pre-3.0) `$`-spelled
// engine attributes (`$path`, `$title`, …): `nearest` treats a leading `$`
// the same way it treats a leading `_` (both strip to the same bare form), so
// `$path` is pointed at `_path` exactly as the bare `path` would be.

import type { Expr, Follow, Query, ReferenceStep } from "@omgbase/oqx";
import { references } from "@omgbase/oqx";
import { ATTRIBUTES, REACH_THROUGHS, SOURCE_HANDLES, type Kind } from "./context.js";
import { DATA_HANDLE, FENCES_HANDLE, VIEWS_HANDLE, fenceNameSets, fenceNamesSql } from "./views.js";
import { FENCE_KINDS, VIEW_KIND } from "../graph/views.js";
import { ROOTS } from "./root-row.js";
import { FROM, guards } from "./sql/scan.js";
import type { Store } from "../core/store/store.js";
import { feedStatus } from "../core/store/feed.js";
import { FilterInvalid } from "../core/filter-invalid.js";
import { isValidId } from "../core/ids.js";

/** What to do with an unknown bare name on an open kind: record it in `hints` (every read) or refuse the query (a write selector). */
export type UnknownNames = "hint" | "refuse";

/** The relations of each kind and the kind of the rows they yield (spec/surface §1.2). */
export const RELATIONS: Readonly<Record<Kind, Readonly<Record<string, Kind>>>> = {
  docs: { _blocks: "blocks", _nodes: "nodes", _out_links: "links", _in_links: "links", _revisions: "revisions" },
  blocks: { _children: "blocks", _nodes: "nodes", _out_links: "links", _section: "nodes" },
  nodes: { _blocks: "blocks", _subsections: "nodes", _children: "nodes" },
  links: {},
  revisions: {},
};

/** The reach-through handles of each kind and the kind of the row they reach (§1.2; the self aliases are gone in 5.0 — `$it` is the self). */
export const HANDLES: Readonly<Record<Kind, Readonly<Record<string, Kind>>>> = {
  docs: {},
  blocks: { _doc: "docs" },
  nodes: { _doc: "docs", _block: "blocks" },
  links: { _doc: "docs", _dst: "docs", _block: "blocks" },
  revisions: { _doc: "docs" },
};

/** The kinds whose row shape is closed: no authored data reaches a row by bare name. */
const CLOSED: ReadonlySet<Kind> = new Set<Kind>(["links", "revisions"]);

const NOUN: Readonly<Record<Kind, string>> = { docs: "document", blocks: "block", nodes: "node", links: "link", revisions: "revision" };

/** Every engine name of a kind, in the §1.2 table's order: attributes, reach-throughs, source handles, the views handle and the fences handle (docs), relations. */
export function engineNames(target: Kind): string[] {
  return [...ATTRIBUTES[target], ...REACH_THROUGHS[target], ...(target === "docs" ? [...SOURCE_HANDLES, VIEWS_HANDLE, FENCES_HANDLE] : []), ...Object.keys(RELATIONS[target])];
}

// ---- vocabulary ------------------------------------------------------------

interface Vocabulary {
  /** whether the repository has a live object of the kind at all */
  present: boolean;
  /** the authored keys (flattened, dotted) and every dotted prefix of them */
  keys: ReadonlySet<string>;
  /** the authored keys alone — the names that HOLD a value (a scalar or a list), as opposed to the prefixes of a nested map */
  leaves: ReadonlySet<string>;
  /** the authored keys alone, in `key` order — the nearest-match candidates */
  list: readonly string[];
}

interface RepoCache {
  head: number;
  vocab: Partial<Record<Kind, Vocabulary>>;
  /** the view names any live document declares (spec/surface §1.6), in name order */
  views?: readonly string[];
  /** the names any live document declares as a named fence, a view included (§1.6), in name order */
  fences?: { all: readonly string[]; contributing: readonly string[] };
}

const CACHE = new WeakMap<Store, Map<string, RepoCache>>();

// The feed's head as the vocabulary cache's clock (spec/store §3.1 `feed`, 17.0 — M5/D7): the core's own sequence, read from `feed`.
function headSeq(store: Store, repoId: string): number {
  return feedStatus(store.db, repoId).head;
}

function repoCache(store: Store, repoId: string): RepoCache {
  let repos = CACHE.get(store);
  if (!repos) CACHE.set(store, (repos = new Map()));
  const head = headSeq(store, repoId);
  let c = repos.get(repoId);
  if (!c || c.head !== head) repos.set(repoId, (c = { head, vocab: {} }));
  return c;
}

/** The authored vocabulary of a kind: docs — every live frontmatter or inline
 * key (the merged read a bare name performs); blocks and nodes — every key a
 * live row's `attrs` holds (the bare-name read of those kinds). Computed keys
 * (`_title`, `_tags`) are engine attributes, not authored keys. */
function authoredKeys(store: Store, repoId: string, target: Kind): string[] {
  let sql: string;
  switch (target) {
    case "docs":
      sql = "SELECT DISTINCT key FROM properties WHERE repo_id = ? AND source IN ('frontmatter', 'inline') ORDER BY key";
      return (store.db.prepare(sql).all(repoId) as { key: string }[]).map((r) => r.key);
    case "blocks":
    case "nodes": {
      const g = guards(target, repoId);
      const alias = target === "blocks" ? "b" : "n";
      sql = `SELECT DISTINCT j.key AS key FROM ${FROM[target]}, json_each(${alias}.attrs) j WHERE ${g.sql} ORDER BY key`;
      return (store.db.prepare(sql).all(...g.params) as { key: string }[]).map((r) => r.key);
    }
    case "links":
    case "revisions": return [];
  }
}

function present(store: Store, repoId: string, target: Kind): boolean {
  // A closed kind has no authored vocabulary to be absent; the question never reaches it.
  if (target === "revisions") return true;
  const g = guards(target, repoId);
  return store.db.prepare(`SELECT 1 FROM ${FROM[target]} WHERE ${g.sql} LIMIT 1`).get(...g.params) !== undefined;
}

/** The vocabulary of a kind in a repository (cached on the head commit; the SQL runs only when a name is not intrinsic). */
export function vocabulary(store: Store, repoId: string, target: Kind): { present: boolean; keys: readonly string[] } {
  const v = vocabularyOf(store, repoId, target);
  return { present: v.present, keys: v.list };
}

function vocabularyOf(store: Store, repoId: string, target: Kind): Vocabulary {
  const c = repoCache(store, repoId);
  let v = c.vocab[target];
  if (v) return v;
  const list = authoredKeys(store, repoId, target);
  const keys = new Set<string>();
  for (const k of list) {
    const segs = k.split(".");
    for (let i = 1; i <= segs.length; i++) keys.add(segs.slice(0, i).join("."));
  }
  v = { present: list.length > 0 || present(store, repoId, target), keys, leaves: new Set(list), list };
  c.vocab[target] = v;
  return v;
}

/** The view names any live document of the repository declares (spec/surface
 * §1.6): a declared view name is a known name on a document. Cached with the
 * vocabulary, on the head. */
function declaredViews(store: Store, repoId: string): readonly string[] {
  const c = repoCache(store, repoId);
  if (c.views === undefined) {
    const g = guards("nodes", repoId);
    c.views = (store.db.prepare(`SELECT DISTINCT n.name AS name FROM ${FROM.nodes} WHERE ${g.sql} AND n.kind = ? ORDER BY name`).all(...g.params, VIEW_KIND) as { name: string }[]).map((r) => r.name);
  }
  return c.views;
}

/** The names any live document of the repository declares as a named fence —
 * a view's or any other named fence's (spec/surface §1.6): a declared fence
 * name is a known name on a document. Cached with the vocabulary, on the
 * head. */
function declaredFences(store: Store, repoId: string): readonly string[] {
  return fenceSets(store, repoId).all;
}

/** The declared fence names a fence answers at read time — a view's value, an
 * inert fence's node: the names known as a bare name (and under `_data`) by
 * their fence. A name only data fences declare is not among them; its keys
 * are authored properties and are known by the vocabulary. */
function contributingFences(store: Store, repoId: string): readonly string[] {
  return fenceSets(store, repoId).contributing;
}

function fenceSets(store: Store, repoId: string): { all: readonly string[]; contributing: readonly string[] } {
  const c = repoCache(store, repoId);
  if (c.fences === undefined) {
    const g = guards("nodes", repoId);
    const sets = fenceNameSets(store.db.prepare(fenceNamesSql(FROM.nodes, g.sql)).all(...g.params, ...FENCE_KINDS) as { name: string; kind: string; attrs: string | null }[]);
    c.fences = { all: [...sets.all], contributing: [...sets.contributing] };
  }
  return c.fences;
}

// ---- the kind of a scope ---------------------------------------------------

/** `"root"` is the root scope; `{ group: k }` a GROUP scope (oqx 0.24): the
 * groups of rows of kind `k`, whose only row-yielding name is `rows`. */
type RowKind = Kind | "root" | { group: Kind | null };

/** One step of a navigation: a name (`.name`, a bare or outer head) or — `key`
 * — a string-key bracket (`["name"]`, spec/oqx §27). Read on ONE row a key is
 * the member of that name, exactly as `.name`; read on a COLLECTION it names a
 * row by its id (§1.8). */
interface Seg { name: string; key: boolean }
const seg = (name: string): Seg => ({ name, key: false });

/** The kind of the rows an expression yields when read on rows of `on` (`"root"`: the root scope), or null when unknown. */
function kindOfExpr(e: Expr, on: RowKind | null, readDepth: number, byDepth: ReadonlyMap<number, RowKind | null>): Kind | null {
  switch (e.kind) {
    case "ident": return kindOfPath(on, [seg(e.name)]);
    case "outer": {
      const k = readDepth - e.levels;
      return kindOfPath(k <= 0 ? "root" : byDepth.get(k) ?? null, [seg(e.name)]);
    }
    case "member": case "lookup": {
      // A chain headed by a literal address (`@"/a.md"._blocks`): the address's kind, then the path.
      const addressed = addressChain(e);
      if (addressed !== null) return kindOfPath(addressed.kind, addressed.rest);
      const path = dotted(e);
      if (path === null) return null;
      const head = path.head;
      const base: RowKind | null = head.kind === "ident" ? on : (readDepth - head.levels <= 0 ? "root" : byDepth.get(readDepth - head.levels) ?? null);
      return kindOfPath(base, [seg(head.name), ...path.rest]);
    }
    // `refs(x)` resolves document references to live document rows (§1.3).
    case "call": return e.recv === null && e.name === "refs" ? "docs" : null;
    // `@x` (§1.7): the kind of the row an address resolves to is the data's —
    // unknown — unless the operand is a string LITERAL, whose form names it.
    case "deref": return addressChain(e)?.kind ?? null;
    // A value-position block with no projection passes its receiver's rows through (then its own `from`).
    case "op": {
      if (e.sub.select.some((it) => it.name !== "$key") || e.sub.values) return null;
      let k: Kind | null = kindOfExpr(e.receiver, on, readDepth, byDepth);
      for (const f of e.sub.from) k = k === null ? null : kindOfExpr(f, k, readDepth + 1, byDepth);
      return k;
    }
    default: return null; // a literal, a binding, a tuple (mixed), a template, an operator
  }
}

/** The kind of the row a literal address names by its form (spec/surface §1.7):
 * a well-formed `d_` / `b_` / `n_` id its kind, a string with a `#` unknown (a
 * document path that holds one, or a block in a document), any other string a
 * document path. */
export function kindOfAddress(address: string): Kind | null {
  if (address.startsWith("d_") && isValidId(address, "d")) return "docs";
  if (address.startsWith("b_") && isValidId(address, "b")) return "blocks";
  if (/^n_[0-9a-f]{12}$/.test(address)) return "nodes";
  return address.includes("#") ? null : "docs";
}

/** A member chain headed by a dereferenced literal address whose kind is known (`@"/a.md"`, `@"/a.md"._blocks`): that kind and the path after it. */
function addressChain(e: Expr): { kind: Kind; rest: Seg[] } | null {
  if (e.kind === "deref") {
    const kind = e.expr.kind === "lit" && typeof e.expr.value === "string" ? kindOfAddress(e.expr.value) : null;
    return kind === null ? null : { kind, rest: [] };
  }
  if (e.kind !== "member" && e.kind !== "lookup") return null;
  const inner = addressChain(e.recv);
  return inner === null ? null : { kind: inner.kind, rest: [...inner.rest, { name: e.name, key: e.kind === "lookup" }] };
}

/** A navigation headed by a name — dotted, or through string-key brackets. */
function dotted(e: Expr): { head: Expr & { kind: "ident" | "outer" }; rest: Seg[] } | null {
  if (e.kind === "ident" || e.kind === "outer") return { head: e, rest: [] };
  if (e.kind !== "member" && e.kind !== "lookup") return null;
  const inner = dotted(e.recv);
  return inner === null ? null : { head: inner.head, rest: [...inner.rest, { name: e.name, key: e.kind === "lookup" }] };
}

/** Follow a navigation from a row kind through reach-throughs and relations
 * (`_doc._blocks` on a link → blocks). A string key on a COLLECTION — a root,
 * a relation, a group's rows — names one of its rows by id, so the kind stands
 * (`^docs["d_14"]` → docs, `_blocks["b_1"]._doc` → docs); on one row it is the
 * member of that name. */
function kindOfPath(on: RowKind | null, path: readonly Seg[]): Kind | null {
  let cur: RowKind | null = on;
  let plural = false;
  for (let i = 0; i < path.length; i++) {
    const { name, key } = path[i]!;
    if (cur === null) return null;
    if (key && plural) { plural = false; continue; }
    if (cur === "root") {
      if (name === "$it") continue;
      if (!ROOTS.has(name)) return null;
      cur = name as Kind;
      plural = true;
      continue;
    }
    // At a group scope `$rows` yields the grouped rows (their kind); a key is a
    // value the language built, not a row of any kind.
    if (typeof cur === "object") {
      if (name !== "$rows" || i !== 0) return null;
      cur = cur.group;
      plural = true;
      continue;
    }
    if (name === "$it" && i === 0) continue;
    // `_fences.<name>` / `_fences["<name>"]` on a document (§1.6): that
    // name's fence nodes.
    if (cur === "docs" && name === FENCES_HANDLE && i + 1 < path.length) {
      i++;
      cur = "nodes";
      plural = false;
      continue;
    }
    const handle: Kind | undefined = HANDLES[cur][name];
    const next: Kind | undefined = handle ?? RELATIONS[cur][name];
    if (next === undefined) return null;
    cur = next;
    plural = handle === undefined;
  }
  return cur === "root" || typeof cur === "object" ? null : cur;
}

/** The kind of the frontier rows of a walk: the seeds' kind when every destination yields rows of that same kind, else unknown. */
function kindOfFrontier(seed: Kind | null, f: Follow, readDepth: number, byDepth: ReadonlyMap<number, RowKind | null>): Kind | null {
  if (seed === null) return null;
  // A destination block is a value-position `op`: its receiver on the frontier row, then its own `from`.
  for (const d of f.destinations) if (kindOfExpr(d, seed, readDepth, byDepth) !== seed) return null;
  return seed;
}

/** The kind of the rows a scope holds, from its row chain (AST.md §5b); null when the chain reaches a value no kind describes. */
export function kindOfScope(steps: readonly ReferenceStep[]): Kind | null {
  if (steps.length === 0) return null; // the root scope: root names are judged elsewhere
  const byDepth = new Map<number, RowKind | null>([[0, "root"]]);
  let cur: RowKind | null = "root";
  let readDepth = 0;
  for (const step of steps) {
    const e = step.expr;
    if (e.kind === "follow") cur = kindOfFrontier(cur === "root" || typeof cur === "object" ? null : cur, e, readDepth, byDepth);
    // A `group by` step (oqx 0.24): the rows at this depth become groups of them.
    else if (e.kind === "groupBy") cur = { group: cur === "root" || typeof cur === "object" ? null : cur };
    else cur = kindOfExpr(e, cur, readDepth, byDepth);
    byDepth.set(step.depth, cur);
    readDepth = step.depth;
  }
  return cur === "root" || typeof cur === "object" ? null : cur;
}

// ---- judging a name --------------------------------------------------------

interface Verdict {
  target: Kind;
  /** the dotted name judged (the path after any reach-through or relation) */
  name: string;
  /** `engine`: an underscore name that is no engine name of the kind; `closed`: a bare name on a kind that carries no authored data; `authored`: a bare name no object of the kind carries; `view`: a name under `_views` no document declares; `fence`: a name under `_fences` no document declares */
  why: "engine" | "closed" | "authored" | "view" | "fence";
  /** the source handle the name was read through (`_data`, `_frontmatter`, `_inline`), when it was */
  handle?: string;
}

/** Judge a navigation read on rows of `target`; null = known. A string key is
 * judged as the member of the same name (`$it["my-key"]` as `my-key`,
 * `_frontmatter["my-key"]` as `_frontmatter.my-key`), with the two cases where
 * the key is not a member at all: on a RELATION it names a row by id and is
 * skipped (`_blocks["b_1"]._type` judges `_type` against blocks), and in an
 * authored VALUE — a property that holds a scalar or a list — it names an
 * element (`judgeAuthored`). */
function judge(store: Store, repoId: string, target: Kind, path: readonly Seg[]): Verdict | null {
  const [first, ...rest] = path as [Seg, ...Seg[]];
  const head = first.name;
  if (head.startsWith("_")) {
    // An engine attribute: what follows it (`_attrs.checked`, `_tags.size`) is the value's own navigation.
    if (ATTRIBUTES[target].has(head)) return null;
    // The source handles reach the authored data under them.
    if (target === "docs" && SOURCE_HANDLES.has(head)) return rest.length === 0 ? null : judgeAuthored(store, repoId, "docs", rest, head);
    // The views handle (§1.6): the name under it is a view some document
    // declares — what follows is the value's own navigation — or the complaint.
    if (target === "docs" && head === VIEWS_HANDLE) {
      if (rest.length === 0 || declaredViews(store, repoId).includes(rest[0]!.name)) return null;
      return { target, name: rest[0]!.name, why: "view" };
    }
    const handle = HANDLES[target][head];
    if (handle !== undefined) return rest.length === 0 ? null : judge(store, repoId, handle, rest);
    const relation = RELATIONS[target][head];
    if (relation !== undefined) {
      // A key on a relation's rows is a row id, not a name of the kind.
      const under = rest[0]?.key ? rest.slice(1) : rest;
      return under.length === 0 ? null : judge(store, repoId, relation, under);
    }
    // The fences handle (§1.6): the name under it — `.name` or a string key
    // alike — is a named fence some document declares, and what follows is
    // read on its node; or the complaint.
    if (target === "docs" && head === FENCES_HANDLE) {
      if (rest.length === 0) return null;
      if (!declaredFences(store, repoId).includes(rest[0]!.name)) return { target, name: rest[0]!.name, why: "fence" };
      return rest.length === 1 ? null : judge(store, repoId, "nodes", rest.slice(1));
    }
    // Not an engine name of this kind: the closed set is the whole set.
    return { target, name: head, why: "engine" };
  }
  // A bare target name on a row is the context's own loud error (root-row.ts); not doubled here.
  if (ROOTS.has(head)) return null;
  return judgeAuthored(store, repoId, target, path);
}

function judgeAuthored(store: Store, repoId: string, target: Kind, path: readonly Seg[], handle?: string): Verdict | null {
  const names = path.map((s) => s.name);
  const name = names.join(".");
  if (CLOSED.has(target)) return { target, name, why: "closed", ...(handle !== undefined ? { handle } : {}) };
  const v = vocabularyOf(store, repoId, target);
  if (!v.present) return null; // no object of the kind: no vocabulary to judge by
  if (v.keys.has(name)) return null;
  // A key looked up in an authored VALUE — a property that holds a scalar or a
  // list (`tags["urgent"]`) — names an element of that value, not a nested
  // property: known. Under a nested map the key is a member and is judged
  // (`meta["ownr"]` as `meta.ownr`).
  const k = path.findIndex((s, i) => i > 0 && s.key);
  if (k > 0 && v.leaves.has(names.slice(0, k).join("."))) return null;
  // A bare name some document declares as a named fence — a view or any other
  // — is known (§1.6); whatever follows it (`leads.customer_status`,
  // `packages._value`) navigates the member's value. Under `_data` it is known
  // too (`_data.<k>` reads what the bare `<k>` reads); under `_frontmatter` /
  // `_inline` the read is the authored one, which a fence never answers.
  if (target === "docs" && (handle === undefined || handle === DATA_HANDLE) && contributingFences(store, repoId).includes(path[0]!.name)) return null;
  return { target, name, why: "authored", ...(handle !== undefined ? { handle } : {}) };
}

// ---- messages --------------------------------------------------------------

/** Optimal string alignment distance (Damerau–Levenshtein with adjacent transpositions, each edit 1). */
export function editDistance(a: string, b: string): number {
  const s = Array.from(a), t = Array.from(b);
  const m = s.length, n = t.length;
  const d: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) d[i]![0] = i;
  for (let j = 0; j <= n; j++) d[0]![j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  }
  return d[m]![n]!;
}

/**
 * The nearest match of `name` among `candidates` (§1.5). First, the one hint
 * the name rule makes certain: a candidate that is exactly `name` with the
 * engine prefix added or removed (`id` → `_id`, `_layer` → `layer`) wins
 * outright, whatever its length — and a leading `$` strips the same way as a
 * leading `_` (never the reverse: candidates are never `$`-spelled), since a
 * `$`-name is omgbase's pre-5.0 (in fact pre-3.0) engine-attribute spelling
 * (`$path`, `$title`, …): `$path` is one `_` away from `_path` exactly as the
 * bare `path` is. Otherwise case-insensitive and **prefix-blind** — the `_`
 * (or legacy `$`) is a declaration, not spelling, so `commited` is one edit
 * from `_commit` and `titel` one from `_title` as from `title`: a candidate
 * qualifies when its distance is ≤ 2, or when one of the two is a substring of
 * the other and the shorter has at least three characters; the lowest distance
 * wins, ties broken by the shorter candidate (so the bare authored `title`
 * beats `_title` when both are one edit away), then alphabetically. Null when
 * nothing qualifies.
 */
export function nearest(name: string, candidates: readonly string[]): string | null {
  const lower = name.toLowerCase();
  const hadPrefix = /^[_$]/.test(lower);
  const bare = hadPrefix ? lower.slice(1) : lower;
  const prefixed = `_${bare}`;
  for (const c of candidates) {
    const hay = c.toLowerCase();
    if (hay === prefixed || (hadPrefix && hay === bare)) return c;
  }
  const needle = bare;
  // A name under three characters is within distance 2 of nearly anything, so
  // only a substring match (which needs three characters anyway) could qualify.
  if (needle.length < 3) return null;
  let best: { c: string; d: number; sub: boolean } | null = null;
  for (const c of new Set(candidates)) {
    const hay = c.toLowerCase().replace(/^_/, "");
    if (hay === needle) continue;
    const d = editDistance(needle, hay);
    const shorter = needle.length <= hay.length ? needle : hay;
    const longer = shorter === needle ? hay : needle;
    const sub = shorter.length >= 3 && longer.includes(shorter);
    if (!(d <= 2 || sub)) continue;
    // One typo (distance 1) wins first; then a substring match outranks a
    // distance-2 match (`_via` → `_via_id`, not `_id`; `_dst_pth` → `_dst_path`,
    // not `_dst`); within a class the lowest distance, then the shorter
    // candidate, then alphabetical.
    const rank = (x: { d: number; sub: boolean }): number => (x.d === 1 ? 0 : x.sub ? 1 : 2);
    const better =
      best === null ||
      rank({ d, sub }) < rank(best) ||
      (rank({ d, sub }) === rank(best) && (d < best.d || (d === best.d && (c.length < best.c.length || (c.length === best.c.length && c < best.c)))));
    if (better) best = { c, d, sub };
  }
  return best === null ? null : best.c;
}

function suggestion(name: string, candidates: readonly string[]): string {
  const c = nearest(name, candidates);
  return c === null ? "" : `; did you mean \`${c}\`?`;
}

/** The candidates of a bare name: the kind's engine names (so `title` finds `_title`), its authored keys and, on a document, the declared fence names (views included). */
function candidates(store: Store, repoId: string, target: Kind): string[] {
  const out = engineNames(target);
  if (!CLOSED.has(target)) out.push(...vocabularyOf(store, repoId, target).list);
  if (target === "docs") out.push(...contributingFences(store, repoId));
  return out;
}

/** The dotted reach-through names of a kind: each handle (`_doc`, `_block`, …)
 * paired with every attribute of the kind it reaches (`_block._ordinal`).
 * A name that belongs to a RELATED kind, not this one (`_ordinal` on a node —
 * the attribute is the owner block's), is best corrected by naming the
 * reach-through, not by a coincidental match among this kind's own authored
 * keys (§1.5; the bug a `nodes { select _ordinal }` surfaced: without this,
 * the nearest match was drawn from an unrelated authored key like
 * `last_ordinal` instead of the real `_block._ordinal`). */
function reachThroughNames(target: Kind): string[] {
  const out: string[] = [];
  for (const [handle, via] of Object.entries(HANDLES[target])) {
    for (const attr of ATTRIBUTES[via]) out.push(`${handle}.${attr}`);
  }
  return out;
}

/** An exact reach-through correction for an unknown engine name (`_ordinal` on
 * nodes → `_block._ordinal`): the name, stripped of its engine prefix, equals
 * the final segment of a reach-through name exactly. Certain by construction
 * (no fuzzy distance), so it is tried before the general `suggestion` fuzzy
 * match over flat candidates, and wins over any coincidental substring match
 * among this kind's own authored vocabulary. */
function reachThroughSuggestion(target: Kind, name: string): string | null {
  const bare = name.toLowerCase().replace(/^[_$]/, "");
  for (const dotted of reachThroughNames(target)) {
    const tail = dotted.slice(dotted.lastIndexOf(".") + 1).toLowerCase().replace(/^_/, "");
    if (tail === bare) return dotted;
  }
  return null;
}

/** Names that are no engine name of a kind but have one certain correction no
 * spelling distance finds (§1.5): `_named_blocks` on a document is `_fences`
 * (the nearest match by spelling would be `_blocks`, a different thing). Tried
 * first, before the reach-through correction and the fuzzy match. */
const OTHER_SPELLINGS: Readonly<Record<Kind, Readonly<Record<string, string>>>> = {
  docs: { _named_blocks: FENCES_HANDLE },
  blocks: {},
  nodes: {},
  links: {},
  revisions: {},
};

/** The error of an unknown engine name: `` `_target` is not an engine name of links (engine names: _id, _path, …); did you mean `_dst_path`? ``
 * — the nearest match drawn, in order, from an exact reach-through correction, then the engine names and the authored keys, so a `_layer` written for the authored `layer` is pointed at it. */
export function engineNameErrorMessage(store: Store, repoId: string, target: Kind, name: string): string {
  const reach = OTHER_SPELLINGS[target][name] ?? reachThroughSuggestion(target, name);
  const hint = reach !== null ? `; did you mean \`${reach}\`?` : suggestion(name, candidates(store, repoId, target));
  return `\`${name}\` is not an engine name of ${target} (engine names: ${engineNames(target).join(", ")})${hint}`;
}

/** The error of a bare name on a closed kind: `` `target` reads an authored property, and a link carries none (engine names: _id, _path, …); did you mean `_dst_path`? ``. */
export function closedKindErrorMessage(target: Kind, name: string, handle?: string): string {
  const shown = handle !== undefined ? ` (\`${handle}.${name}\`)` : "";
  return `\`${name}\`${shown} reads an authored property, and a ${NOUN[target]} carries none (engine names: ${engineNames(target).join(", ")})${suggestion(name, engineNames(target))}`;
}

/** The hint of an open kind: `` no block in this repository carries a property `preview`; did you mean `_text`? ``.
 * Under a source handle the name is shown with it — `` no document in this repository carries a property `x` (`_data.x`); did you mean `y`? `` —
 * and the nearest match is drawn from the authored keys alone (under `_data`, from the authored keys and the declared fence names, views included). */
export function propertyHintMessage(store: Store, repoId: string, target: Kind, name: string, handle?: string): string {
  if (handle !== undefined) {
    // Under `_data` a named fence is read too: its names are candidates.
    const known = handle === DATA_HANDLE && target === "docs" ? [...vocabularyOf(store, repoId, target).list, ...contributingFences(store, repoId)] : vocabularyOf(store, repoId, target).list;
    return `no ${NOUN[target]} in this repository carries a property \`${name}\` (\`${handle}.${name}\`)${suggestion(name, known)}`;
  }
  return `no ${NOUN[target]} in this repository carries a property \`${name}\`${suggestion(name, candidates(store, repoId, target))}`;
}

/** The hint of a name under the views handle: `` no document in this repository declares a view `leeds` (`_views.leeds`); did you mean `leads`? `` — the nearest match drawn from the declared view names alone. */
export function viewHintMessage(store: Store, repoId: string, name: string): string {
  return `no document in this repository declares a view \`${name}\` (\`${VIEWS_HANDLE}.${name}\`)${suggestion(name, declaredViews(store, repoId))}`;
}

/** The hint of a name under the fences handle: `` no document in this repository declares a named fence `packges` (`_fences.packges`); did you mean `packages`? `` — the nearest match drawn from the declared fence names alone. */
export function fenceHintMessage(store: Store, repoId: string, name: string): string {
  return `no document in this repository declares a named fence \`${name}\` (\`${FENCES_HANDLE}.${name}\`)${suggestion(name, declaredFences(store, repoId))}`;
}

// ---- the pass --------------------------------------------------------------

/** The segments of a reference, from its node: the head's name (a `$it` head
 * dropped, as `references` drops it), then each `.name` and each `["key"]`.
 * A reference whose node is not such a chain is read off its dotted name. */
function segments(e: Expr, name: string): Seg[] {
  const chain = dotted(e);
  if (chain === null) return name.split(".").map(seg);
  const all = [seg(chain.head.name), ...chain.rest];
  // A member written `a.b` whose name holds no dot is one segment; an authored
  // key is dotted by flattening, so a key holding dots is its segments.
  const flat = (chain.head.name === "$it" ? all.slice(1) : all).flatMap((s) => (s.key ? s.name.split(".").map((n) => ({ name: n, key: true })) : [s]));
  return flat.length === 0 ? name.split(".").map(seg) : flat;
}

/**
 * Judge every name the query reads. Returns the hints (one per unknown bare
 * name of an open kind, first-reference order, deduplicated) under `"hint"`;
 * throws `FilterInvalid` for an unknown engine name (`_x`) and for a bare name
 * on a closed kind in either mode, and for an unknown bare name on an open kind
 * under `"refuse"`.
 */
export function checkNames(store: Store, repoId: string, raw: Query, mode: UnknownNames): string[] {
  const hints: string[] = [];
  const seen = new Set<string>();
  for (const ref of references(raw)) {
    if (ref.scope.steps.length === 0) continue; // a root name
    const kind = kindOfScope(ref.scope.steps);
    if (kind === null) continue;
    const verdict = judge(store, repoId, kind, segments(ref.expr, ref.name));
    if (verdict === null) continue;
    if (verdict.why === "engine") throw new FilterInvalid(engineNameErrorMessage(store, repoId, verdict.target, verdict.name), "OQX");
    if (verdict.why === "closed") throw new FilterInvalid(closedKindErrorMessage(verdict.target, verdict.name, verdict.handle), "OQX");
    const message = verdict.why === "view" ? viewHintMessage(store, repoId, verdict.name)
      : verdict.why === "fence" ? fenceHintMessage(store, repoId, verdict.name)
      : propertyHintMessage(store, repoId, verdict.target, verdict.name, verdict.handle);
    if (mode === "refuse") throw new FilterInvalid(message, "OQX");
    if (!seen.has(message)) {
      seen.add(message);
      hints.push(message);
    }
  }
  return hints;
}
