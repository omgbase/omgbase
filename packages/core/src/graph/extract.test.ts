import { describe, it, expect } from "vitest";
import { dataFenceRelations, extractFromBlock, extractFromDataFence, extractFromFrontmatter, normalizeUri, maskCode, rawWithout } from "./extract.js";
import { markdownAdapter } from "../format/markdown.js";
import { parseTree } from "../core/parse/tree.js";
import { retargetDataFenceRaw } from "./inbound-links.js";

describe("extractFromBlock — link matrix (05 §2)", () => {
  it("inline markdown link → references document with anchor", () => {
    const e = extractFromBlock("b_1", "paragraph", "See [the risks](/projects/foo.md#Risks) here.");
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ predicate: "references", dstKind: "document", target: "/projects/foo.md", anchor: "Risks", provenance: "link" });
  });

  it("wikilink with ^ref → block-kind edge", () => {
    const e = extractFromBlock("b_1", "paragraph", "As in [[note^abc123]].");
    expect(e[0]).toMatchObject({ predicate: "references", dstKind: "block", target: "note", anchor: "abc123" });
  });

  it("image → embeds external", () => {
    const e = extractFromBlock("b_1", "paragraph", "![alt](https://example.com/x.png)");
    expect(e[0]).toMatchObject({ predicate: "embeds", dstKind: "external" });
    expect(e[0]!.target).toBe("https://example.com/x.png");
  });

  it("bare URL and autolink → external references", () => {
    const bare = extractFromBlock("b_1", "paragraph", "visit https://example.com/page for more");
    expect(bare[0]).toMatchObject({ predicate: "references", dstKind: "external" });
    const auto = extractFromBlock("b_2", "paragraph", "email <https://ex.com>");
    expect(auto[0]!.dstKind).toBe("external");
  });

  it("inline field key:: [[target]] → typed edge, not double-counted as a link", () => {
    const e = extractFromBlock("b_1", "paragraph", "related:: [[Concept One]]");
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ predicate: "related", srcField: "related", dstKind: "document", target: "Concept One", provenance: "inline_field" });
  });

  it("inline field key:: /path.md", () => {
    const e = extractFromBlock("b_1", "paragraph", "source:: /refs/a.md");
    expect(e[0]).toMatchObject({ predicate: "source", target: "/refs/a.md", provenance: "inline_field" });
  });

  it("dedups repeated identical links in one block", () => {
    const e = extractFromBlock("b_1", "paragraph", "[a](/x.md) and again [b](/x.md)");
    expect(e).toHaveLength(1);
  });
});

describe("extractFromFrontmatter", () => {
  it("path and wikilink relation fields → doc-grain edges with the field recorded", () => {
    const e = extractFromFrontmatter({ depends_on: ["/a.md", "[[B Note]]"], title: "not a link" });
    expect(e).toHaveLength(2);
    expect(e.every((x) => x.predicate === "depends_on" && x.srcBlock === null && x.provenance === "frontmatter")).toBe(true);
    expect(e.map((x) => x.target).sort()).toEqual(["/a.md", "B Note"]);
  });

  it("ignores non-link scalar frontmatter", () => {
    expect(extractFromFrontmatter({ layer: "working", count: 3 })).toHaveLength(0);
  });
});

describe("normalizeUri", () => {
  it("lowercases scheme/host, drops default port + fragment + trailing slash", () => {
    expect(normalizeUri("HTTPS://Example.COM:443/path/#frag")).toBe("https://example.com/path");
  });
});

describe("extractFromBlock — code is not prose (extraction_version x2)", () => {
  it("a code_fence block yields no edges even when it contains links", () => {
    const raw = "```md\nSee [guide](/docs/guide.md) and [[Some Note]] or https://example.com\n```";
    expect(extractFromBlock("b_1", "code_fence", raw)).toHaveLength(0);
  });

  it("a fence nested in a container block's raw is masked too", () => {
    const raw = "- item\n\n  ```\n  [placeholder](/missing.md)\n  ```\n";
    expect(extractFromBlock("b_1", "list_item", raw)).toHaveLength(0);
  });

  it("an inline-code wikilink is not an edge", () => {
    expect(extractFromBlock("b_1", "paragraph", "Write `[[Some Note]]` to link a note.")).toHaveLength(0);
    // multi-backtick span containing single backticks
    expect(extractFromBlock("b_2", "paragraph", "Use `` `[[x]]` `` for literal backticks.")).toHaveLength(0);
    // regex fragment with square brackets + parens
    expect(extractFromBlock("b_3", "paragraph", "Match `[a-z]+(foo)` here.")).toHaveLength(0);
  });

  it("the same link outside code is still an edge", () => {
    const e = extractFromBlock("b_1", "paragraph", "See [[Some Note]] for details.");
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ predicate: "references", target: "Some Note" });
  });

  it("a paragraph mixing prose and code links yields only the prose link", () => {
    const e = extractFromBlock("b_1", "paragraph", "Prose [[Real]] and code `[[Fake]]` plus `[t](/fake.md)` but [t](/real.md).");
    expect(e.map((x) => x.target).sort()).toEqual(["/real.md", "Real"]);
  });

  it("an unmatched backtick run stays literal (CommonMark) and does not swallow the rest", () => {
    const e = extractFromBlock("b_1", "paragraph", "A stray ` here, then [[Real]].");
    expect(e.map((x) => x.target)).toEqual(["Real"]);
  });

  it("maskCode is length-preserving and keeps newlines", () => {
    const raw = "x `[[a]]` y\n```\n[b](/b.md)\n```\nz";
    const masked = maskCode(raw);
    expect(masked.length).toBe(raw.length);
    expect(masked.split("\n").length).toBe(raw.split("\n").length);
    expect(masked).not.toContain("[[a]]");
    expect(masked).not.toContain("/b.md");
    expect(masked.startsWith("x ")).toBe(true);
    expect(masked.endsWith("\nz")).toBe(true);
  });
});

describe("rawWithout — the `_tags` view of a container (spec/properties §3.3)", () => {
  const TAGLESS = new Set(["heading", "code_fence"]);
  const tags = (source: string): string[] => {
    const computed = markdownAdapter.computeProperties!(parseTree(source).children.filter((b) => b.type !== "frontmatter"), {}) as { _tags?: string[] };
    return computed._tags ?? [];
  };

  it("blanks nested fences and headings at any depth, keeping length and lines", () => {
    const [list] = parseTree("- a #top\n  - b #deep\n\n    ```js #snippet\n    // #todo\n    ```\n").children;
    const seen = rawWithout(list!, TAGLESS);
    expect(seen.length).toBe(list!.raw.length);
    expect(seen.split("\n").length).toBe(list!.raw.split("\n").length);
    expect(seen).toContain("#top");
    expect(seen).toContain("#deep");
    expect(seen).not.toContain("#snippet");
    expect(seen).not.toContain("#todo");
  });

  it("a fence nested in a container is not scanned for hashtags; prose around it is", () => {
    expect(tags("- item #before\n\n  ```liquid template #packages\n  {{ x }} #incode\n  ```\n\n  after #after\n")).toEqual(["before", "after"]);
    expect(tags("> q #q1\n>\n> ```yaml data #rec\n> a: 1 #c\n> ```\n>\n> tail #q2\n")).toEqual(["q1", "q2"]);
    expect(tags("> ## Sub #h\n>\n> body #b\n")).toEqual(["b"]);
    expect(tags("- see `x #inl` here\n")).toEqual(["inl"]);
    expect(tags("```liquid template #packages\n#x\n```\n\n#real\n")).toEqual(["real"]);
  });
});

describe("data-fence relations (spec/graph §3.1, 3.5)", () => {
  const yaml = (info: string): Record<string, unknown> => ({ lang: "yaml", info });

  it("every property value is judged by the frontmatter value rule; the field is the row's key", () => {
    const raw = '```yaml data #project\nlead: "[[people/ann.md]]"\nteam:\n  home: /teams/core.md#Top\ncc: ["[[a.md^r1]]", plain, 3]\nsee: "[x](/y.md)"\n```';
    expect(extractFromDataFence("b_1", yaml("data #project"), raw, 0)).toEqual([
      { srcBlock: "b_1", srcField: "project.lead", predicate: "project.lead", dstKind: "document", target: "people/ann.md", anchor: null, provenance: "inline_field" },
      { srcBlock: "b_1", srcField: "project.team.home", predicate: "project.team.home", dstKind: "document", target: "/teams/core.md", anchor: "Top", provenance: "inline_field" },
      { srcBlock: "b_1", srcField: "project.cc", predicate: "project.cc", dstKind: "block", target: "a.md", anchor: "r1", provenance: "inline_field" },
    ]);
  });

  it("a fence that contributes no properties has no relations", () => {
    expect(dataFenceRelations(yaml("data"), '```yaml data\nowner: "[[a.md]]"\nbad: [1, 2\n```', 0)).toEqual([]);
    expect(dataFenceRelations(yaml("data"), '```yaml data\n- "[[a.md]]"\n```', 0)).toEqual([]);
    expect(dataFenceRelations(yaml("#plain"), '```yaml #plain\nowner: "[[a.md]]"\n```', 0)).toEqual([]);
  });

  it("a fence in a blockquote is parsed without its markers", () => {
    expect(dataFenceRelations({ lang: "json", info: "data" }, '```json data\n> { "o": "/a.md" }\n> ```', 1)).toEqual([{ key: "o", value: "/a.md", dest: "/a.md" }]);
  });
});

describe("retargetDataFenceRaw (spec/mutate §6)", () => {
  const attrs = { lang: "yaml", info: "data" };

  it("rewrites each relation value where the text holds it as a scalar", () => {
    const raw = '```yaml data\na: "[[old.md]]"\nb: /old.md#H\nc: [/old.md, "[[./old.md]]"]\nd: \'[[/old.md]]\'\ne: /older.md\nf: x/old.md\n```';
    expect(retargetDataFenceRaw(raw, attrs, 0, "", "", "old.md", "new/n.md")).toBe(
      '```yaml data\na: "[[new/n.md]]"\nb: /new/n.md#H\nc: [/new/n.md, "[[./new/n.md]]"]\nd: \'[[/new/n.md]]\'\ne: /older.md\nf: x/old.md\n```',
    );
  });

  it("leaves a fence with no relation to the path, and a value written with an escape", () => {
    expect(retargetDataFenceRaw("```yaml data\na: /other.md\n```", attrs, 0, "", "", "old.md", "n.md")).toBeNull();
    expect(retargetDataFenceRaw('```json data\n{ "a": "\\/old.md" }\n```', { lang: "json", info: "data" }, 0, "", "", "old.md", "n.md")).toBeNull();
  });
});
