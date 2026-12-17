import { OqxError, parse, type Query } from "@omgbase/oqx";
import type { Store } from "../core/store/store.js";
import { FilterInvalid } from "../core/filter-invalid.js";
import { canonicalJson } from "../mutate/canonical.js";
import { float32ToBlob } from "../core/vec.js";
import type { SemanticVec } from "../core/capabilities/types.js";
import { collectSemanticPhrases, oqxRunQuery, type EmbedQuery } from "./run.js";

// The `where` scope of `blocks_resolve` / `docs_resolve` / `omg find --where`
// (spec/surface §4 "Scope", 6.21): an OQX predicate over the DOCUMENT, with
// exactly the names and semantics a `docs { where … }` block gives it — because
// it IS one. The predicate is wrapped into that block, parsed by the language's
// parser and run by the query runner (the same binding, planner and functions
// as the `query` tool); nothing here evaluates an expression. The result is
// the set of documents in scope, which the rankers take their candidates from
// (spec/search §4 `within`).

/** The block a `where` predicate is the body of. */
const PREFIX = "docs { where ";
const SUFFIX = " }";

/**
 * A parse error's `(at offset N)` counts into the wrapped block; re-base it
 * onto the predicate the caller wrote (clamped to its end, in code points — the
 * parser's unit). An error at or past the end of the predicate is the
 * wrapper's closing brace speaking: the caller wrote no `}`, so the parser's
 * `unexpected '}'` is said as `unexpected end of the predicate` (6.22).
 */
function rebaseOffset(message: string, predicate: string): string {
  const length = Array.from(predicate).length;
  const at = /\(at offset (\d+)\)/.exec(message);
  if (!at) return message;
  const offset = Math.min(Math.max(Number(at[1]) - PREFIX.length, 0), length);
  const rebased = message.replace(at[0], `(at offset ${offset})`);
  return offset >= length ? rebased.replace("unexpected '}'", "unexpected end of the predicate") : rebased;
}

/** The wrapped block is a predicate and nothing else: a `where` over `docs`, no other clause, no consumer. */
function isBarePredicate(q: Query): boolean {
  return q.source.kind === "ident" && q.source.name === "docs" && q.from.length === 0 && q.where !== null
    && q.select.length === 0 && q.orderBy === null && q.consumer === "collect" && q.follow === null && q.frontier === null
    && q.flatten.length === 0 && q.groupBy === null && q.having === null && !q.distinct && !q.values && q.limit === null && q.offset === null;
}

export interface ScopeOptions {
  /** Embeds a `semantic("…")` phrase the predicate names; absent ⇒ such a predicate is refused as the `query` tool refuses it. */
  embedQuery?: EmbedQuery;
  /** The call as received, for a corrected `data.fix`. */
  request?: Record<string, unknown>;
}

/**
 * The documents of `repoId` that satisfy `predicate` — the hits of `docs {
 * where <predicate> }`, unpaged. Refusals are `filter_invalid` with the
 * message prefixed `where: `: an empty predicate, one that begins with the
 * `where` keyword (with `fix`: the call with the keyword dropped), a parse
 * error (the parser's message, its offset counted in the predicate), any
 * clause beyond the predicate, and a name no document carries (the write
 * selector's rule: a scope that silently matched nothing — or, negated,
 * everything — would be worse than a refusal).
 */
export async function docsWhere(store: Store, repoId: string, predicate: string, opts: ScopeOptions = {}): Promise<Set<string>> {
  const text = predicate.trim();
  if (text === "") throw new FilterInvalid("where: empty — pass an OQX predicate over the document, e.g. `layer == \"canon\"`", "OQX");
  const keyword = /^where\s+(\S[\s\S]*)$/.exec(text);
  if (keyword) {
    throw new FilterInvalid(
      "where: the value is the predicate itself — drop the leading `where`",
      "OQX",
      opts.request ? canonicalJson({ ...opts.request, where: keyword[1] }) : undefined,
    );
  }
  const source = PREFIX + text + SUFFIX;
  try {
    const raw = parse(source);
    if (!isBarePredicate(raw)) {
      throw new FilterInvalid("where: a predicate over the document and nothing else — no `select`, `order by`, `limit`, `follow` or other clause (it is the body of `docs { where … }`)", "OQX");
    }
    const phrases = collectSemanticPhrases(source);
    const semanticVectors = new Map<string, SemanticVec>();
    if (phrases.length > 0) {
      // The `query` tool's own refusal, verbatim (the server maps it to `provider_unavailable`).
      if (!opts.embedQuery) throw new FilterInvalid("semantic(...) needs an embedding provider; none is configured", "OQX semantic");
      for (const phrase of phrases) {
        const { model, vec } = await opts.embedQuery(phrase);
        semanticVectors.set(phrase, { model, vec: float32ToBlob(vec) });
      }
    }
    const result = oqxRunQuery(store, repoId, raw, { limit: Number.MAX_SAFE_INTEGER, unknownNames: "refuse", semanticVectors });
    return new Set(result.hits.map((h) => String(h._id)));
  } catch (e) {
    if (e instanceof OqxError) throw new FilterInvalid(`where: ${rebaseOffset(e.message, text)}`, "OQX");
    if (e instanceof FilterInvalid && e.hint !== "OQX semantic" && !e.reason.startsWith("where: ")) throw new FilterInvalid(`where: ${e.reason}`, e.hint, e.fix);
    throw e;
  }
}
