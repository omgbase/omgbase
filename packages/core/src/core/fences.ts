// Named fences and views (spec/graph §2.1; spec/surface §1.6). A Markdown code
// fence whose info string is `<language> #<name>` or `<language> <role>
// #<name>` is a NAMED FENCE: an addressable block of its document. What a
// named fence contributes to its document's members is decided by ONE
// dispatch on its (language, role) pair — `fenceEvaluator` below. Exactly one
// pair evaluates: (`oqx`, `view`), a VIEW, whose value is the result of
// running the fence's body as an OQX query, produced when the name is read.
// Every other named fence is inert and contributes its node.
//
// The declaration is a projected node (spec/graph §2.1): `md:view` for a view,
// `md:named_fence` for every other named fence. Both carry the same four
// things: `name`, `attrs` = `{ lang, role? }` and `value` = the fence's
// contents, exactly the block's `_source` (`fenceSource` below). The
// evaluation lives in the query binding (`oqx-js/context.ts`).

/** The node kind a view declaration projects. */
export const VIEW_KIND = "md:view";

/** The node kind a named fence that is not a view projects. */
export const NAMED_FENCE_KIND = "md:named_fence";

/** The node kinds that declare a named fence, a view included. */
export const FENCE_KINDS: readonly string[] = [VIEW_KIND, NAMED_FENCE_KIND];

/** The rest of the info string after the language word: an optional role and one space, `#`, the name. */
const FENCE_INFO = /^(?:([A-Za-z_][A-Za-z0-9_-]*) )?#([A-Za-z_][A-Za-z0-9_-]*)$/;

/** A named fence's declaration: its language word, its role when it states one, its name. */
export interface NamedFence {
  lang: string;
  role: string | null;
  name: string;
}

/**
 * The named fence a code fence declares, from its attrs (spec/format: `lang`
 * is the info string's first word, `info` the rest): `info` must be exactly
 * `#<name>` or `<role> #<name>` — one space, role and name in the grammar
 * `[A-Za-z_][A-Za-z0-9_-]*` — else null. A fence with no language word, a
 * plain `oqx` fence and every other info string are unnamed.
 */
export function namedFence(attrs: Record<string, unknown>): NamedFence | null {
  if (typeof attrs.lang !== "string" || attrs.lang === "" || typeof attrs.info !== "string") return null;
  const m = FENCE_INFO.exec(attrs.info);
  return m ? { lang: attrs.lang, role: m[1] ?? null, name: m[2]! } : null;
}

/** How a named fence's member value is produced; `null` is the default — the fence contributes its node. */
export type FenceEvaluator = "oqx-view";

/** The (language, role) pairs that evaluate. One entry: only `oqx view` evaluates. */
const EVALUATORS: ReadonlyMap<string, FenceEvaluator> = new Map([["oqx view", "oqx-view"]]);

/**
 * THE dispatch: the evaluator of a (language, role) pair, or null when the
 * pair is inert. Every decision about what a named fence is — which node kind
 * declares it, what it contributes to its document's members — goes through
 * here.
 */
export function fenceEvaluator(lang: string, role: string | null): FenceEvaluator | null {
  return role === null ? null : EVALUATORS.get(`${lang} ${role}`) ?? null;
}

/** The node kind that declares a named fence: `md:view` for a pair that evaluates as a view, else `md:named_fence`. */
export function fenceNodeKind(fence: NamedFence): string {
  return fenceEvaluator(fence.lang, fence.role) === "oqx-view" ? VIEW_KIND : NAMED_FENCE_KIND;
}

/** The attrs of the node that declares a named fence, a view included: `{ lang }`, plus `role` when the info string states one. */
export function fenceNodeAttrs(fence: NamedFence): Record<string, unknown> {
  return fence.role === null ? { lang: fence.lang } : { lang: fence.lang, role: fence.role };
}

/** The (language, role) pair a declaring node stands for: an `md:view` node is (`oqx`, `view`) by its kind (so a node written before graph 3.3, whose `attrs` is `{}`, still evaluates); an `md:named_fence` node carries its pair in `attrs`. */
export function fenceOfNode(kind: string, name: string, attrs: unknown): NamedFence {
  if (kind === VIEW_KIND) return { lang: "oqx", role: "view", name };
  const a = (attrs !== null && typeof attrs === "object" ? attrs : {}) as Record<string, unknown>;
  return { lang: typeof a.lang === "string" ? a.lang : "", role: typeof a.role === "string" ? a.role : null, name };
}

/**
 * The view a code fence declares: its name when the fence is named and its
 * (language, role) pair evaluates as a view — today `oqx view #<name>` alone —
 * else null.
 */
export function viewName(attrs: Record<string, unknown>): string | null {
  const fence = namedFence(attrs);
  return fence !== null && fenceNodeKind(fence) === VIEW_KIND ? fence.name : null;
}

/** How a view is named in an error or a chain: its document's reference path, `#`, its name. */
export function viewLabel(referencePath: string, name: string): string {
  return `${referencePath}#${name}`;
}

const LINE_ENDING = /\r\n|\r|\n/g;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const QUOTE_MARKER = /^[ \t]*> ?/;

/**
 * A code block's SOURCE (spec/surface §1.2, `_source`): the authored body
 * between the delimiter lines, cut from the block's `raw` with every line
 * ending kept as written.
 *
 * 1. On every line after the first, up to `quoteDepth` blockquote markers
 *    (`[ \t]*>` and at most one space) are removed — `quoteDepth` is the
 *    number of `blockquote` ancestors of the block.
 * 2. When the first line opens a fence (up to three spaces, then three or
 *    more backticks or tildes) that line and its line ending are dropped, and
 *    the last line is dropped when it closes the fence: after its leading
 *    spaces and tabs, the opener's character at least as many times, then
 *    only spaces and tabs. The line ending BEFORE a closing line stays — it
 *    ends the last content line.
 * 3. Otherwise (indented code) nothing is dropped.
 *
 * Everything else is as written: indentation, trailing whitespace, blank
 * lines, `\r\n`. An empty fence is `""`; an unclosed fence runs to the end of
 * `raw`, which never ends in a line ending (spec/format §1 inv. 4).
 */
export function fenceSource(raw: string, quoteDepth = 0): string {
  // Lines with their terminators: [text, eol] pairs.
  const lines: { text: string; eol: string }[] = [];
  let at = 0;
  for (const m of raw.matchAll(LINE_ENDING)) {
    lines.push({ text: raw.slice(at, m.index), eol: m[0] });
    at = m.index + m[0].length;
  }
  lines.push({ text: raw.slice(at), eol: "" });
  if (quoteDepth > 0) {
    for (let i = 1; i < lines.length; i++) {
      let text = lines[i]!.text;
      for (let q = 0; q < quoteDepth; q++) {
        const m = QUOTE_MARKER.exec(text);
        if (!m) break;
        text = text.slice(m[0].length);
      }
      lines[i]!.text = text;
    }
  }
  const open = FENCE_OPEN.exec(lines[0]!.text);
  let body = lines;
  if (open) {
    body = lines.slice(1);
    const fence = open[1]!;
    const closer = new RegExp(`^[ \\t]*\\${fence[0]}{${fence.length},}[ \\t]*$`);
    if (body.length > 0 && closer.test(body[body.length - 1]!.text)) body.pop();
  }
  return body.map((l) => l.text + l.eol).join("");
}
