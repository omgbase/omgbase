// The OQX spec conformance runner: executes every fixture under spec/oqx/cases
// against the reference implementation. The fixture format, canonicalization
// rules, and what may appear in a fixture are defined in spec/oqx/README.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseString, parseTemplate } from "../src/parser.ts";
import { run, OqxError, stripSpans, print, printTemplate, transform, references } from "../src/index.ts";
import type { OqxResult, Query, Reference } from "../src/index.ts";

const CASES_DIR = join(import.meta.dirname, "../../../spec/oqx/cases");

// ---- fixture shape -----------------------------------------------------------

interface SpecError { stage: "lex" | "parse" | "eval"; includes?: string[] }
interface SpecCase {
  name: string;
  tags?: string[];
  notes?: string;
  roots?: Record<string, unknown>;
  /** Address → value, for `@` (since 0.31): a case that has it runs with the standard resolver; one without runs with none. */
  refs?: Record<string, unknown>;
  query?: string;
  template?: { strings: string[]; values: unknown[] };
  /** With `expect.ast` / `expect.references`: compare spans too (the default strips them). */
  spans?: boolean;
  expect: { result?: unknown; error?: SpecError; ast?: unknown; references?: unknown };
}
interface SpecFile { suite: string; cases: SpecCase[] }

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Validate a parsed fixture file, returning the problems found (empty = valid). */
function validate(file: string, doc: unknown): string[] {
  const problems: string[] = [];
  if (!isRecord(doc)) return [`${file}: not an object`];
  if (typeof doc.suite !== "string" || doc.suite === "") problems.push(`${file}: missing \`suite\``);
  if (!Array.isArray(doc.cases) || doc.cases.length === 0) return [...problems, `${file}: \`cases\` must be a non-empty array`];
  const seen = new Set<string>();
  doc.cases.forEach((c: unknown, i: number) => {
    const at = `${file}#${i}`;
    if (!isRecord(c)) { problems.push(`${at}: not an object`); return; }
    if (typeof c.name !== "string" || c.name === "") problems.push(`${at}: missing \`name\``);
    else if (seen.has(c.name)) problems.push(`${at}: duplicate name '${c.name}'`);
    else seen.add(c.name);
    const hasQuery = typeof c.query === "string";
    const hasTemplate = isRecord(c.template);
    if (hasQuery === hasTemplate) problems.push(`${at}: exactly one of \`query\` / \`template\` is required`);
    if (hasTemplate) {
      const t = c.template as Record<string, unknown>;
      if (!Array.isArray(t.strings) || !Array.isArray(t.values) || t.strings.length !== t.values.length + 1) {
        problems.push(`${at}: \`template.strings\` must have one more element than \`template.values\``);
      }
    }
    if (c.roots !== undefined && !isRecord(c.roots)) problems.push(`${at}: \`roots\` must be an object`);
    if (c.refs !== undefined && !isRecord(c.refs)) problems.push(`${at}: \`refs\` must be an object mapping address strings to values`);
    if (!isRecord(c.expect)) { problems.push(`${at}: missing \`expect\``); return; }
    const kinds = ["result", "error", "ast", "references"].filter((k) => k in (c.expect as Record<string, unknown>));
    const hasError = "error" in c.expect;
    if (kinds.length !== 1) problems.push(`${at}: \`expect\` needs exactly one of \`result\` / \`error\` / \`ast\` / \`references\``);
    if (c.spans !== undefined && (typeof c.spans !== "boolean" || !("ast" in c.expect || "references" in c.expect))) problems.push(`${at}: \`spans\` is a boolean and needs \`expect.ast\` or \`expect.references\``);
    if ("references" in c.expect && !Array.isArray(c.expect.references)) problems.push(`${at}: \`expect.references\` must be an array`);
    if (hasError) {
      const e = c.expect.error;
      if (!isRecord(e) || !["lex", "parse", "eval"].includes(e.stage as string)) problems.push(`${at}: \`expect.error.stage\` must be lex | parse | eval`);
      else if (e.includes !== undefined && (!Array.isArray(e.includes) || !e.includes.every((s) => typeof s === "string"))) {
        problems.push(`${at}: \`expect.error.includes\` must be an array of strings`);
      }
    }
  });
  return problems;
}

// ---- result canonicalization -------------------------------------------------

// Fail loudly on a value the spec forbids in a result: JSON.stringify would turn
// NaN / ±Infinity into null and a fixture could pass by accident.
function assertFinite(v: unknown, path: string): void {
  if (typeof v === "number") {
    assert.ok(Number.isFinite(v), `non-finite number ${v} at ${path} — a spec bug (see README: result canonicalization)`);
  } else if (Array.isArray(v)) {
    v.forEach((x, i) => assertFinite(x, `${path}[${i}]`));
  } else if (isRecord(v)) {
    for (const k of Object.keys(v)) assertFinite(v[k], `${path}.${k}`);
  }
}

/** JSON round trip (drops undefined properties, nulls undefined elements, -0 → 0),
 * with a top-level undefined becoming null as the README specifies. */
function canonicalize(v: unknown): unknown {
  if (v === undefined) return null;
  assertFinite(v, "$");
  return JSON.parse(JSON.stringify(v)) as unknown;
}

/** Recursively rebuild objects with sorted keys so deepStrictEqual ignores key order. */
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (isRecord(v)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) out[k] = sortKeys(v[k]);
    return out;
  }
  return v;
}

// The consumer-shaped value of a result — the same unwrap `oqx` / `execute` apply.
function unwrap(result: OqxResult): unknown {
  switch (result.consumer) {
    // A `collect` over one object is that record or `null` (SEMANTICS §3).
    case "collect": return result.single ? (result.rows[0] ?? null) : result.rows;
    case "exists": return result.exists;
    case "none": return result.none;
    case "count": return result.count;
    case "first": case "single": return result.row;
  }
}

// ---- execution ---------------------------------------------------------------

function parseCase(c: SpecCase): { query: Query; values: unknown[] } {
  if (c.template) {
    const values = c.template.values;
    return { query: parseTemplate(c.template.strings, values.length), values };
  }
  return { query: parseString(c.query!), values: [] };
}

/** The standard resolver of a case's `refs` (spec/oqx/README.md): a string is
 * looked up in `refs`, and every other value that reaches it — a number, a
 * boolean, an inner list — resolves to nothing. (A non-list object never
 * reaches it: `DefaultContext` passes it through.) A case without `refs` gets
 * no resolver at all. */
function resolverOf(c: SpecCase): ((value: unknown) => unknown) | undefined {
  const refs = c.refs;
  if (refs === undefined) return undefined;
  return (value) => (typeof value === "string" && Object.hasOwn(refs, value) ? refs[value] : undefined);
}

function execute(c: SpecCase): unknown {
  const { query, values } = parseCase(c);
  return unwrap(run(query, { values, roots: c.roots ?? {}, resolve: resolverOf(c) }));
}

// The round-trip law of the canonical printer (spec/oqx/AST.md §6), checked on
// every fixture query that parses: strip(parse(print(parse(q)))) ≡ strip(parse(q)).
// A template prints to fragments whose gaps may reorder the bindings; the
// original is renumbered by the printed order before comparing.
function checkRoundTrip(c: SpecCase): void {
  const { query } = parseCase(c);
  if (c.template) {
    const t = printTemplate(query);
    assert.equal(t.strings.length, t.count + 1);
    const position = new Map(t.indices.map((idx, at) => [idx, at]));
    const renumbered = transform(query, (e) => (e.kind === "binding" ? { ...e, index: position.get(e.index)! } : e));
    assert.deepStrictEqual(stripSpans(parseTemplate(t.strings, t.count)), stripSpans(renumbered), `template round trip of ${JSON.stringify(t.strings)}`);
    return;
  }
  const printed = print(query);
  let again: Query;
  try {
    again = parseString(printed);
  } catch (e) {
    throw new Error(`print produced an unparseable query ${JSON.stringify(printed)}: ${String(e)}`);
  }
  assert.deepStrictEqual(stripSpans(again), stripSpans(query), `round trip of ${JSON.stringify(printed)}`);
}

// The `references` pass as the fixture records it (README): each reference with
// its scope's steps printed as canonical source (a `follow` step prints as the
// `follow` clause), spans stripped unless the case asks for them.
function referencesJson(refs: Reference[], spans: boolean): unknown {
  return refs.map((r) => ({
    name: r.name,
    clause: r.clause,
    scope: { depth: r.scope.depth, steps: r.scope.steps.map((s) => ({ expr: print(s.expr), depth: s.depth })) },
    ...(spans ? { span: r.span } : {}),
  }));
}

function runCase(c: SpecCase): void {
  if ("references" in c.expect) {
    const { query } = parseCase(c);
    const actual = sortKeys(canonicalize(referencesJson(references(query), c.spans === true)));
    assert.deepStrictEqual(actual, sortKeys(c.expect.references));
    return;
  }
  if ("ast" in c.expect) {
    const { query } = parseCase(c);
    const actual = sortKeys(canonicalize(c.spans ? query : stripSpans(query)));
    assert.deepStrictEqual(actual, sortKeys(c.expect.ast));
    return;
  }
  if (c.expect.error) {
    const want = c.expect.error;
    let thrown: unknown = null;
    try {
      execute(c);
    } catch (e) {
      thrown = e;
    }
    assert.ok(thrown !== null, "expected an OqxError, but the query succeeded");
    assert.ok(thrown instanceof OqxError, `expected an OqxError, got ${String(thrown)}`);
    assert.equal(thrown.stage, want.stage, `stage: ${thrown.message}`);
    for (const frag of want.includes ?? []) {
      assert.ok(thrown.message.includes(frag), `message should include ${JSON.stringify(frag)}: ${thrown.message}`);
    }
    return;
  }
  const actual = sortKeys(canonicalize(execute(c)));
  const expected = sortKeys(c.expect.result);
  assert.deepStrictEqual(actual, expected);
}

// ---- registration ------------------------------------------------------------

const fileNames = readdirSync(CASES_DIR).filter((f) => f.endsWith(".json")).sort();
const loaded: string[] = [];
const problems: string[] = [];

for (const file of fileNames) {
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(join(CASES_DIR, file), "utf8"));
  } catch (e) {
    problems.push(`${file}: ${String(e)}`);
    continue;
  }
  const found = validate(file, doc);
  if (found.length > 0) { problems.push(...found); continue; }
  const spec = doc as SpecFile;
  loaded.push(file);
  const stem = file.replace(/\.json$/, "");
  for (const c of spec.cases) {
    test(`${stem}::${c.name}`, () => runCase(c));
    // Every query that parses must survive the canonical printer.
    if (!(c.expect.error && c.expect.error.stage !== "eval")) {
      test(`${stem}::${c.name} [print round trip]`, () => checkRoundTrip(c));
    }
  }
}

test("spec: fixture files are well-formed", () => {
  assert.deepEqual(problems, []);
});

test("spec: every case file was loaded", () => {
  assert.ok(fileNames.length > 0, `no case files found under ${CASES_DIR}`);
  assert.deepEqual(loaded, fileNames);
});
