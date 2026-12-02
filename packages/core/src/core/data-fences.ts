// Data fences (spec/properties §3.5; spec/graph §2.1; spec/surface §1.6). A
// Markdown code fence whose info string is `yaml data`, `json data`,
// `yaml data #<name>` or `json data #<name>` holds authored structured data,
// and its contents become `inline` property rows of its document at ingest:
// a NAMED fence's parsed value is the value of the property `<name>`, an
// UNNAMED fence's top-level keys are properties themselves. The recognition
// is `dataFence` (core/fences.ts, through the one (language, role)
// dispatch); this module parses the contents and names the diagnostic.

import { parseAllDocuments } from "yaml";
import type { DataFence } from "./fences.js";

/** The diagnostics a data fence's node carries as `attrs.error` (spec/graph §2.1). Stable strings, the same in every engine. */
export const DATA_ERROR_YAML = "does not parse as YAML";
export const DATA_ERROR_JSON = "does not parse as JSON";
export const DATA_ERROR_NOT_A_MAPPING = "not a mapping";

/** A data fence's contents, parsed: the mapping its rows are flattened from, or the diagnostic and no rows. */
export type DataFenceValue =
  | { mapping: Record<string, unknown>; error?: undefined }
  | { mapping?: undefined; error: string };

function isMapping(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Parse a data fence's contents (the block's `_source`) by the strict rules
 * of spec/properties §3.4: YAML is a stream whose FIRST document is taken
 * (a stream with no document is the null document), any error is a failed
 * parse; JSON is one strict JSON text. Returns the parsed value, or the
 * diagnostic.
 */
function parseContents(lang: DataFence["lang"], source: string): { value: unknown } | { error: string } {
  if (lang === "json") {
    try {
      return { value: JSON.parse(source) as unknown };
    } catch {
      return { error: DATA_ERROR_JSON };
    }
  }
  try {
    const docs = parseAllDocuments(source);
    const first = Array.isArray(docs) ? docs[0] : undefined;
    if (!first) return { value: null };
    if (first.errors.length > 0) return { error: DATA_ERROR_YAML };
    return { value: (first.toJS() as unknown) ?? null };
  } catch {
    return { error: DATA_ERROR_YAML };
  }
}

/**
 * The mapping a data fence contributes to its document's properties (§3.5),
 * to be flattened as a frontmatter mapping is (§2.3): a named fence
 * contributes `{ <name>: <its value> }` — so a mapping nests under the name
 * as dotted keys, and a scalar or a list is the value of `<name>` itself; an
 * unnamed fence contributes its own top-level mapping, and one whose value
 * is not a mapping contributes nothing (`not a mapping`). A fence that does
 * not parse contributes nothing.
 */
export function dataFenceValue(fence: DataFence, source: string): DataFenceValue {
  const parsed = parseContents(fence.lang, source);
  if ("error" in parsed) return { error: parsed.error };
  if (fence.name !== null) return { mapping: { [fence.name]: parsed.value } };
  return isMapping(parsed.value) ? { mapping: parsed.value } : { error: DATA_ERROR_NOT_A_MAPPING };
}
