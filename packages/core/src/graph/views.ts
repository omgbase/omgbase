// Named views (spec/graph §2.1, 3.1; spec/surface §1.6): a Markdown code fence
// whose info string is exactly `oqx view #<name>` declares a view — a name on
// its document whose value is the result of running the fence's body as an OQX
// query, produced when the name is read. The declaration is the `md:view` node
// projected from the fence (`name` = the view's name, `value` = the body); the
// evaluation lives in the query binding (`oqx-js/context.ts`).

/** The node kind a view declaration projects. */
export const VIEW_KIND = "md:view";

/** The rest of the info string after the language word: the role `view`, one space, `#`, the name. */
const VIEW_INFO = /^view #([A-Za-z_][A-Za-z0-9_-]*)$/;

/**
 * The view a code fence declares, from its attrs (spec/format: `lang` is the
 * info string's first word, `info` the rest): its name when `lang` is `oqx`
 * and `info` is exactly `view #<name>`, else null — a plain `oqx` fence, a
 * fence with a name and no `view` role, and every other info string are inert.
 */
export function viewName(attrs: Record<string, unknown>): string | null {
  if (attrs.lang !== "oqx" || typeof attrs.info !== "string") return null;
  const m = VIEW_INFO.exec(attrs.info);
  return m ? m[1]! : null;
}

/** How a view is named in an error or a chain: its document's reference path, `#`, its name. */
export function viewLabel(referencePath: string, name: string): string {
  return `${referencePath}#${name}`;
}
