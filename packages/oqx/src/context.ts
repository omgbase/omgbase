// The tier-2 seam: a DataContext binds OQX's query semantics to a concrete data
// model. The engine never touches host objects directly — it asks the context to
// resolve named roots, read properties/relations, coerce a relation result into
// rows (and say which objects are one row rather than a collection), name a
// row's identity (`$key`: `follow` dedup, `distinct`, `is`), and optionally
// supply custom scalar functions/methods. This is what lets the same query semantics run over
// plain objects, a lazy ORM graph, or a remote API without changing the engine.
//
// (Performant execution over a real store is the tier-3 seam — see planner.ts —
// which pushes work into the store instead of driving it row-by-row here.)

import { coerceCollection, regexMatches, BUILTIN_FUNCTIONS, BUILTIN_METHODS } from "./semantics.ts";
import type { RegexDialect } from "./regex.ts";
import type { RowIndex } from "./optimize/hash-index.ts";

// An array's only properties are its integer indices, spelled canonically
// (`"0"`, `"12"`; never `"01"`, `"length"`, or a method name).
function isIndexKey(key: string): boolean {
  return /^(0|[1-9]\d*)$/.test(key);
}

/** Result of a context-provided function/method call: `handled: false` tells the
 * engine to fall back to the builtin table (or error if none). */
export interface CallResult {
  handled: boolean;
  value?: unknown;
}

export interface DataContext {
  /** Resolve a named root collection (the `from <name>` / directive receiver). */
  root(name: string): unknown;
  /** The root scope's row — the host's root object: what `$it` is at the root
   * scope and `^$it` from a top-level row (SEMANTICS §2, since 0.18), so
   * `^$it.people` navigates it through `get` and `entries(^$it)` enumerates it.
   * Bare names at the root still resolve through `root(name)`, so a host with
   * lazy roots is unaffected. Optional: a context without it (or returning
   * `undefined`) has no root row — `$it` at the root is absent, the pre-0.18
   * behavior. `DefaultContext` returns its roots record. */
  rootObject?(): unknown;
  /** Read a property/relation off a row: a bare identifier (`field`), a
   * `.field` segment, or a `^field` outer reference all come through here, each
   * against exactly the row of the scope it names. An absent property is
   * `undefined`; the engine never looks elsewhere for it. A context may throw
   * (an `OqxError` with stage `"eval"`, or any error) to reject a read — a
   * reserved name, a failed store read — and the throw is the query's error. */
  get(row: unknown, key: string): unknown;
  /** Coerce a relation/source value into rows (may be lazy). */
  toRows(value: unknown): Iterable<unknown>;
  /** Optional: whether an object this context handed out in row position is
   * ONE row — a record, not a collection (SEMANTICS §3, since 0.20) — so a block
   * over it yields one result rather than a one-element list (`doc { title }`
   * is a record; `docs { title }` a list). Asked only for non-array objects;
   * absent, any non-iterable object is one row and any iterable (a `Set`, a
   * lazy handle with `Symbol.iterator`) is a collection. */
  isSingle?(value: unknown): boolean;
  /** Optional: a value this context handed out as a stand-in for a collection
   * it has not read yet (a lazy table handle), resolved to what it stands for.
   * The engine calls it on every value it is about to observe AS A VALUE — an
   * operand of `==`/`in`/arithmetic, a function or method argument, a projected
   * item, an `order by` or `distinct` key, a `where` scalar, a lift — and never
   * on a value it reads in ROW POSITION (the query source, a block receiver, a
   * body-level `from`, a `follow` destination), which reaches `toRows` and
   * `indexFor` as handed out, so a store-backed context can answer a probe on
   * the handle without reading the table and still never lets the stand-in be
   * seen by the language. Absent = identity; a context whose handle already
   * behaves as the collection (a `Proxy` over an array) needs none. */
  materialize?(value: unknown): unknown;
  /** Optional: the identity a row is known by — `$key` (SEMANTICS §16, since
   * 0.20): what `follow` cycle detection, the per-step union, `follow distinct`,
   * `distinct` over unprojected rows and `is` compare, and what reading `$key`
   * on the row returns. A store-backed context answers its row id. A context
   * NAMES a row by answering anything other than the row itself; when it
   * answers the row — as a store does for a value that is not one of its rows
   * (a record a query projected) — or has no such member, the row is known by
   * its own `$key` member when it carries a present one (a `$key` a block
   * assigns stays with the record, since 0.34) and otherwise by its structural
   * value. A context that names a row always wins over the member. (An entry's
   * identity is its key either way.) */
  identityOf?(row: unknown): unknown;
  /** @deprecated The pre-0.20 spelling of `identityOf`; read when `identityOf`
   * is absent. Removed in the next minor. */
  identity?(row: unknown): unknown;
  /** Optional custom free function; return `{ handled: false }` to defer. */
  callFunction?(name: string, args: unknown[]): CallResult;
  /** Optional custom method; return `{ handled: false }` to defer. */
  callMethod?(name: string, recv: unknown, args: unknown[]): CallResult;
  /** The regex dialect `matches()` compiles against. `"oqx"` (the default when
   * absent) is the portable baseline the spec tests; `"native"` hands the
   * pattern to the host `RegExp` unvalidated — implementation-defined, not
   * portable. Note the engine dispatches `matches` through `callMethod`, so
   * this is read by the context's own `matches` (`DefaultContext` does;
   * `regexMatches(recv, args, dialect)` is the helper). `BUILTIN_METHODS.matches`
   * is always the baseline. */
  readonly regexDialect?: RegexDialect;
  /** Optional: a pre-built equality index over `collection` (a value this
   * context served as a root or relation) on the property path `path`
   * (`["customer_id"]`, `["meta", "id"]`; `[]` keys by the row itself). The
   * engine asks before building its own hash index for a correlated equality
   * in a nested block (`where id == ^customer_id`); return `undefined` to let
   * it build one. `lookup(value)` must return the ascending positions, into
   * `toRows(collection)` in order, of the rows whose value at `path` equals
   * `value` under OQX equality (SEMANTICS §5: absent ≡ null, `-0` ≡ `0`, `NaN`
   * matches nothing, objects by reference). `IndexedCollection.context()`
   * implements it over its indexes.
   *
   * One path is not a property path: **`["$key"]`** asks for an index on the
   * rows' IDENTITY — what `$key` reads on each row (`identityOf`), never a
   * property spelled `$key` (SEMANTICS §2: none is reachable by name). The key
   * lookup `collection["name"]` (SEMANTICS §27, since 0.32) asks for it, and
   * uses it only when the index implements `lookupRows`: the first row it
   * yields for the string is the answer and the collection is never read. A
   * context that indexes by property path must return `undefined` for it
   * unless it really indexes the identity; the lookup then scans. */
  indexFor?(collection: unknown, path: readonly string[]): RowIndex | undefined;
  /** Optional: the RESOLVER behind the dereference operator `@` (SEMANTICS §26,
   * since 0.31). Given ONE present, non-list value — an address a query wrote
   * (`@"/sales/x.md"`) or a reference held in data (`@customer`) — return what
   * it refers to, or `undefined` when it refers to nothing (`null` is read as
   * nothing too). The engine owns everything else: it evaluates the operand,
   * never calls this for an absent value, and lifts a list pointwise (one call
   * per present member, in order, duplicates included; an inner list arrives
   * here as one value). The contract: a value that is already an object this
   * context would resolve to comes back unchanged (pass-through), and a context
   * with no richer notion returns any non-list object unchanged; the result may
   * be any value, a collection included (in row position it is coerced like any
   * other value, so a lazy handle is fine). Throw (an `OqxError` with stage
   * `"eval"`, or any error) for a target that is ambiguous or malformed — a
   * MISSING target is `undefined`, never a throw. A context WITHOUT this member
   * offers no resolver: every `@` is then an eval error, even over an absent
   * operand, so a query that depends on resolution never reads strings as
   * objects. */
  resolve?(value: unknown): unknown;
}

export interface DefaultContextOptions {
  /** See `DataContext.regexDialect`. Default `"oqx"`. */
  regexDialect?: RegexDialect;
  /** The resolver behind `@` (see `DataContext.resolve`): given one present
   * value that is not a non-list object, return what it refers to or
   * `undefined`. `DefaultContext` applies the pass-through rule itself — a
   * non-list object is returned unchanged without calling this — so the function
   * sees addresses (strings, numbers, …) and inner lists only. Omitted, the
   * context offers no resolver and `@` is an eval error. */
  resolve?: (value: unknown) => unknown;
}

/** The default context: ordinary JavaScript objects. Named roots come from a
 * plain `{ name: collection }` map, which is also the root object (`^$it` from
 * a top-level row); properties are OWN keys only (an array exposes only its
 * integer indices, a primitive has none); it names no identity of its own, so a
 * row's `$key` is the record's own `$key` member when it carries a present one
 * — a query projected it (`$key: id`), or the data spells it — and otherwise
 * its structural value (SEMANTICS §16). */
export class DefaultContext implements DataContext {
  private roots: Record<string, unknown>;
  readonly regexDialect: RegexDialect;
  /** The resolver behind `@` — present only when the options named one, so a
   * context built without it offers none (`DataContext.resolve`). */
  readonly resolve?: (value: unknown) => unknown;

  constructor(roots: Record<string, unknown> = {}, options: DefaultContextOptions = {}) {
    this.roots = roots;
    this.regexDialect = options.regexDialect ?? "oqx";
    const resolver = options.resolve;
    if (resolver) {
      // Pass-through (SEMANTICS §26 rule 6): an object that is not a list is
      // already what an address would resolve to.
      this.resolve = (value) => (typeof value === "object" && value !== null && !Array.isArray(value) ? value : resolver(value));
    }
  }

  root(name: string): unknown {
    return Object.hasOwn(this.roots, name) ? this.roots[name] : undefined;
  }

  rootObject(): unknown {
    return this.roots;
  }

  get(row: unknown, key: string): unknown {
    if (row == null || typeof row !== "object") return undefined;
    if (Array.isArray(row)) return isIndexKey(key) ? row[Number(key)] : undefined;
    return Object.hasOwn(row, key) ? (row as Record<string, unknown>)[key] : undefined;
  }

  toRows(value: unknown): Iterable<unknown> {
    return coerceCollection(value);
  }

  callFunction(name: string, args: unknown[]): CallResult {
    const fn = Object.hasOwn(BUILTIN_FUNCTIONS, name) ? BUILTIN_FUNCTIONS[name] : undefined;
    return fn ? { handled: true, value: fn(args) } : { handled: false };
  }

  callMethod(name: string, recv: unknown, args: unknown[]): CallResult {
    if (name === "matches") return { handled: true, value: regexMatches(recv, args, this.regexDialect) };
    const fn = Object.hasOwn(BUILTIN_METHODS, name) ? BUILTIN_METHODS[name] : undefined;
    return fn ? { handled: true, value: fn(recv, args) } : { handled: false };
  }
}
