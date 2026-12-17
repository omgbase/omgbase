// The surface's rules applied at its boundary. Two of them:
//
// Paths (spec/surface §1 "Paths", 2.0): every path a tool or verb returns is
// `/`-rooted. The surface-owned readers (`core/read`, `graph/history`,
// `graph/link-health`, the query binding) root their own output; the results
// that belong to another spec — `spec/mutate`'s apply and document-operation
// results and opsets, `spec/store`'s observe outcomes, `spec/search`'s hits,
// `spec/sync`'s sweep — keep their storage-form paths in the library (their
// own fixtures pin them) and are re-shaped HERE.
//
// Row names (spec/surface §1.2, 5.0 "underscore = engine"): a result that
// renders a document, block or link row spells it the way the query binding
// does — `_id`, `_path`, `_hash`, `_raw`, `_updated_at`, the foreign keys
// `_doc_id`/`_block_id`; a key naming a ROLE (`rev`, `target`, `locator`,
// `commitId`, `oldRaw`/`newRaw`) keeps its name. The shapes other specs own
// under their own names — `spec/store`'s observe outcome, a move's dangling
// inbound links — are re-shaped HERE too (`SurfaceObserveResult`,
// `surfaceInboundLink`, …).
//
// Both the MCP server and the `omg` verbs call these, so the two clients
// cannot drift. Each function returns a new value; the input is not mutated.

import type { ApplyResult } from "./mutate/apply.js";
import type { RetargetHit } from "./mutate/macros.js";
import type { Plan, Receipt } from "./mutate/plan.js";
import type { InboundLink } from "./graph/inbound-links.js";
import type { ObserveResult, ObserveDeleteResult } from "./sync/observe.js";
import type { SweepResult } from "./sync/freshness.js";
import type { TextSearchResult } from "./search/text.js";
import type { ResolveDocHit, ResolveHit } from "./search/resolve.js";
import { referencePath, referenceKeyed } from "./core/paths.js";

/** `spec/mutate` §4's kernel result (the library's `apply`; no tool returns it since 4.0): `revisions[]._path` and the dry-run `diffs` keys. */
export function surfaceApplyResult<T extends ApplyResult>(res: T): T {
  return {
    ...res,
    revisions: res.revisions.map((r) => ({ ...r, _path: referencePath(r._path) })),
    ...(res.diffs ? { diffs: referenceKeyed(res.diffs) } : {}),
  };
}

/** An inbound link on the wire (`docs_move.dangling[]`, `omg mv`): a link row
 *  under the `links` target's names (spec/surface §1.2, 5.0) — `_doc_id`,
 *  `_path` (rooted), `_block_id`, `target` (as authored; a role), `_anchor`,
 *  `_field?`. */
export interface SurfaceInboundLink {
  _doc_id: string;
  _path: string;
  _block_id: string | null;
  target: string;
  _anchor: string | null;
  _field?: string;
}

export function surfaceInboundLink(l: InboundLink): SurfaceInboundLink {
  const { _path, ...rest } = l;
  return { _doc_id: rest._doc_id, _path: referencePath(_path), _block_id: rest._block_id, target: rest.target, _anchor: rest._anchor, ...(rest._field !== undefined ? { _field: rest._field } : {}) };
}

/** An observe outcome on the wire (spec/surface §4, 5.0): `spec/store` §5's
 *  `{ docId, path, … }` (unchanged there) renamed to the document's row
 *  attributes `_id`/`_path`, the path rooted. */
export type SurfaceObserveResult<T extends { docId: string | null; path: string }> = Omit<T, "docId" | "path"> & { _id: T["docId"]; _path: string };

/** `observe` / `observe_many` outcomes. */
export function surfaceObserveResult<T extends ObserveResult>(res: T): SurfaceObserveResult<T> {
  const { docId, path, ...rest } = res;
  return { _id: docId, _path: referencePath(path), ...rest };
}

/** `observe_delete`. */
export function surfaceObserveDeleteResult(res: ObserveDeleteResult): SurfaceObserveResult<ObserveDeleteResult> {
  const { docId, path, ...rest } = res;
  return { _id: docId, _path: referencePath(path), ...rest };
}

/** `blocks_search` hits (`_path` rooted). */
export function surfaceTextSearch(res: TextSearchResult): TextSearchResult {
  return { ...res, hits: res.hits.map((h) => ({ ...h, _path: referencePath(h._path) })) };
}

/** `resolve` hits: the locator is `<path>#<type>[<ordinal>]`; its path half is
 *  rooted (a locator without `#` names no path and is left alone). */
export function surfaceResolveHits(hits: ResolveHit[]): ResolveHit[] {
  return hits.map((h) => {
    const i = h.locator.indexOf("#");
    return i < 0 ? h : { ...h, locator: referencePath(h.locator.slice(0, i)) + h.locator.slice(i) };
  });
}

/** `docs_resolve` hits (surface 6.19): `_path` rooted, the best block's
 *  locator rooted as a `blocks_resolve` hit's is. */
export function surfaceResolveDocHits(hits: ResolveDocHit[]): ResolveDocHit[] {
  return hits.map((h) => ({ ...h, _path: referencePath(h._path), best: surfaceResolveHits([h.best])[0]! }));
}

/** `links_retarget` / `links_repair` hits (`_path` is the block's document). */
export function surfaceRetargetHits(hits: RetargetHit[]): RetargetHit[] {
  return hits.map((h) => ({ ...h, _path: referencePath(h._path) }));
}

/**
 * A Plan on the wire (spec/surface §4, 3.1): the executable core — `effects`,
 * `opset`, `preconditions`, `new_ids`, `plan_id` — is returned VERBATIM in the
 * storage form, because `plan_id` digests exactly those bytes and the client
 * hands the object back to `execute` (spec/mutate §11.5; the one result the
 * path rule exempts, like `dangling[].target`). Only the un-digested `preview`
 * is rooted: its `revisions[]._path`, `diffs` keys, `retarget[].hits[]._path`
 * and `frontmatter_dropped[]._path` (`identity` is keyed by document id and
 * carries no path).
 */
export function surfacePlan(plan: Plan): Plan {
  if (!plan.preview) return plan;
  return {
    ...plan,
    preview: {
      ...plan.preview,
      revisions: plan.preview.revisions.map((r) => ({ ...r, _path: referencePath(r._path) })),
      diffs: referenceKeyed(plan.preview.diffs),
      ...(plan.preview.retarget !== undefined ? { retarget: plan.preview.retarget.map((r) => ({ ...r, hits: surfaceRetargetHits(r.hits) })) } : {}),
      ...(plan.preview.frontmatter_dropped !== undefined ? { frontmatter_dropped: plan.preview.frontmatter_dropped.map((w) => ({ ...w, _path: referencePath(w._path) })) } : {}),
    },
  };
}

/** A Receipt on the wire: `revisions[]._path` and `frontmatter_dropped[]._path` rooted (the same shape as an apply revision). */
export function surfaceReceipt(receipt: Receipt): Receipt {
  return {
    ...receipt,
    revisions: receipt.revisions.map((r) => ({ ...r, _path: referencePath(r._path) })),
    frontmatter_dropped: receipt.frontmatter_dropped.map((w) => ({ ...w, _path: referencePath(w._path) })),
  };
}

/** `omg sync`'s one-shot sweep: the ingested / suppressed / deleted / conflicted paths. */
export function surfaceSweepResult(res: SweepResult): SweepResult {
  return {
    ...res,
    ingested: res.ingested.map(referencePath),
    suppressed: res.suppressed.map(referencePath),
    deleted: res.deleted.map(referencePath),
    conflicted: res.conflicted.map(referencePath),
    materialized: res.materialized.map(referencePath),
    repaired: res.repaired.map(referencePath),
  };
}
