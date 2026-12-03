// Container prefixes (spec/mutate §3.1). A block's `raw` is a slice of the
// source (spec/format), so the raw of a block INSIDE a container carries, on
// every line after its first, what its containers put in front of that line: a
// blockquote's `>` marker, a list item's content indentation. These helpers
// name those prefixes (`Lead`), take them off (`containerFree`), put them back
// (`reprefix`), and read the one a block's first line implies (`continuationOf`).

/** What one container puts before a continuation line: `">"` a blockquote's marker, a number the columns of a list item's content indentation. */
export type Lead = ">" | number;

const ITEM_MARKER = /^[ \t]*(?:[-*+]|\d{1,9}[.)])/;

/** The lead a container of this type and raw gives its children's continuation lines; null for a kind that gives none (`list`, `table`, a leaf). */
export function leadOf(type: string, raw: string): Lead | null {
  if (type === "blockquote") return ">";
  if (type !== "list_item" && type !== "task") return null;
  const nl = raw.indexOf("\n");
  const first = (nl < 0 ? raw : raw.slice(0, nl)).replace(/\r$/, "");
  const m = ITEM_MARKER.exec(first);
  if (!m) return 2;
  const rest = first.slice(m[0].length);
  const ws = /^[ \t]*/.exec(rest)![0].length;
  // CommonMark: the content column is the marker plus its 1–4 following
  // spaces; an empty first line or five and more spaces count one.
  return m[0].length + (ws === 0 || ws > 4 || ws === rest.length ? 1 : ws);
}

function isBlank(s: string): boolean {
  return /^[ \t]*\r?$/.test(s);
}

/** One line without its leads. `full` is false for a lazy line — one that stops carrying them partway (a paragraph continuation). A line blank past the point it stops is full. */
export function stripLeads(line: string, leads: readonly Lead[]): { text: string; full: boolean } {
  let pos = 0;
  for (const lead of leads) {
    if (lead === ">") {
      let i = pos;
      while (i - pos < 3 && line[i] === " ") i++;
      if (line[i] !== ">") {
        if (isBlank(line.slice(pos))) return { text: line.endsWith("\r") ? "\r" : "", full: true };
        return { text: line.slice(pos), full: false };
      }
      pos = i + 1;
      if (line[pos] === " ") pos++;
    } else {
      let n = 0;
      while (n < lead && line[pos + n] === " ") n++;
      if (n < lead && line[pos + n] === "\t") { pos += n + 1; continue; }
      if (n < lead) {
        if (isBlank(line.slice(pos))) return { text: line.endsWith("\r") ? "\r" : "", full: true };
        return { text: line.slice(pos + n), full: false };
      }
      pos += n;
    }
  }
  return { text: line.slice(pos), full: true };
}

/** `raw` without its containers' prefixes: every line after the first loses its leads (a lazy line what it carries of them). */
export function containerFree(raw: string, leads: readonly Lead[] | undefined): string {
  if (!leads || leads.length === 0 || !raw.includes("\n")) return raw;
  return raw.split("\n").map((ln, i) => (i === 0 ? ln : stripLeads(ln, leads).text)).join("\n");
}

/** Does a line after the first of `raw` stop carrying its leads (a lazy continuation line)? */
export function hasLazyLine(raw: string, leads: readonly Lead[]): boolean {
  return raw.split("\n").some((ln, i) => i > 0 && !stripLeads(ln, leads).full);
}

/**
 * The content of an `update` as the kernel parses it (spec/mutate §2.2 "Nested
 * content"): op-supplied markdown for a block whose raw carries `leads` may be
 * written as that raw is. It is taken so — the leads dropped — when every line
 * after the first carries them in full, or line by line when the block's
 * current raw already has a lazy line; otherwise it is container-free and
 * taken as given.
 */
export function nestedContent(markdown: string, leads: readonly Lead[] | undefined, currentRaw: string): string {
  if (!leads || leads.length === 0 || !markdown.includes("\n")) return markdown;
  const lines = markdown.split("\n");
  const stripped = lines.slice(1).map((ln) => stripLeads(ln, leads));
  if (!stripped.every((s) => s.full) && !hasLazyLine(currentRaw, leads)) return markdown;
  return [lines[0]!, ...stripped.map((s) => s.text)].join("\n");
}

/** Put `prefix` before every line after the first; a blank line takes it without its trailing blanks. */
export function reprefix(text: string, prefix: string): string {
  if (prefix === "" || !text.includes("\n")) return text;
  const bare = prefix.replace(/[ \t]+$/, "");
  return text.split("\n").map((ln, i) => (i === 0 ? ln : isBlank(ln) ? bare + ln : prefix + ln)).join("\n");
}

/**
 * The continuation prefix of a block whose first line is preceded, on its
 * source line, by `head`: quote markers stay, a list marker becomes blanks of
 * its width, indentation stays, a task checkbox ends it (it belongs to the
 * item's text, not to its indentation).
 */
export function continuationOf(head: string): string {
  let out = "";
  let rest = head;
  for (;;) {
    const quote = /^[ \t]*>[ ]?/.exec(rest);
    if (quote) { out += quote[0].endsWith(" ") ? quote[0] : quote[0] + " "; rest = rest.slice(quote[0].length); continue; }
    const marker = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+/.exec(rest);
    if (marker) { out += marker[0].replace(/[^ \t]/g, " "); rest = rest.slice(marker[0].length); continue; }
    const blanks = /^[ \t]+/.exec(rest);
    if (blanks) out += blanks[0];
    return out;
  }
}
