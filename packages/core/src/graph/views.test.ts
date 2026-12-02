// Named fences (spec/graph §2.1, 3.2; spec/surface §1.2 `_source`): the info
// parser, the one dispatch on (language, role), and the source rule. The
// fixtures (spec/graph `named-fences.json`, spec/surface `named-fences.json`)
// are the contract both engines run; these pin the functions they go through.
import { describe, it, expect } from "vitest";
import { DATA_KIND, NAMED_FENCE_KIND, VIEW_KIND, dataFence, fenceEvaluator, fenceNodeAttrs, fenceNodeKind, fenceOfNode, fenceSource, namedFence, viewName } from "./views.js";
import { DATA_ERROR_JSON, DATA_ERROR_NOT_A_MAPPING, DATA_ERROR_YAML, dataFenceValue } from "../core/data-fences.js";

describe("namedFence — the complete info shape", () => {
  it("reads `<language> #<name>` and `<language> <role> #<name>`", () => {
    expect(namedFence({ lang: "liquid", info: "#packages" })).toEqual({ lang: "liquid", role: null, name: "packages" });
    expect(namedFence({ lang: "liquid", info: "template #open-items" })).toEqual({ lang: "liquid", role: "template", name: "open-items" });
    expect(namedFence({ lang: "oqx", info: "view #leads" })).toEqual({ lang: "oqx", role: "view", name: "leads" });
    expect(namedFence({ lang: "c++", info: "my-role #_x9" })).toEqual({ lang: "c++", role: "my-role", name: "_x9" });
  });

  it("leaves every other info string unnamed", () => {
    for (const attrs of [
      {}, { lang: "liquid" }, { info: "#x" }, { lang: "", info: "#x" },
      { lang: "liquid", info: "#1x" }, { lang: "liquid", info: "9role #x" }, { lang: "liquid", info: "a b #x" },
      { lang: "liquid", info: "#x y" }, { lang: "liquid", info: "role  #x" }, { lang: "liquid", info: "role\t#x" },
      { lang: "liquid", info: "# x" }, { lang: "liquid", info: "#" }, { lang: "liquid", info: "#x\n" },
    ]) expect(namedFence(attrs), JSON.stringify(attrs)).toBeNull();
  });
});

describe("the dispatch on (language, role)", () => {
  it("has one evaluating entry: `oqx view`", () => {
    expect(fenceEvaluator("oqx", "view")).toBe("oqx-view");
    for (const [lang, role] of [["oqx", null], ["oqx", "View"], ["oqx", "example"], ["sql", "view"], ["liquid", "template"], ["liquid", null]] as const) {
      expect(fenceEvaluator(lang, role), `${lang} ${role}`).toBeNull();
    }
  });

  it("has two data entries: `yaml data` and `json data` (spec/graph 3.4)", () => {
    expect(fenceEvaluator("yaml", "data")).toBe("data");
    expect(fenceEvaluator("json", "data")).toBe("data");
    for (const [lang, role] of [["yaml", null], ["yml", "data"], ["YAML", "data"], ["yaml", "Data"], ["toml", "data"], ["yaml", "view"], ["oqx", "data"]] as const) {
      expect(fenceEvaluator(lang, role), `${lang} ${role}`).toBeNull();
    }
    // a named data fence is a named fence: its node kind is md:named_fence
    expect(fenceNodeKind(namedFence({ lang: "yaml", info: "data #rec" })!)).toBe(NAMED_FENCE_KIND);
    expect(DATA_KIND).toBe("md:data");
  });

  it("recognizes a data fence, named or not, and nothing near it", () => {
    expect(dataFence({ lang: "yaml", info: "data" })).toEqual({ lang: "yaml", name: null });
    expect(dataFence({ lang: "json", info: "data #my-record" })).toEqual({ lang: "json", name: "my-record" });
    for (const attrs of [
      { lang: "yaml" }, { lang: "yaml", info: "#x" }, { lang: "yml", info: "data #x" }, { lang: "yaml", info: "Data #x" },
      { lang: "toml", info: "data #x" }, { lang: "toml", info: "data" }, { lang: "yaml", info: "data  #x" },
      { lang: "yaml", info: "data extra #x" }, { lang: "yaml", info: "data extra" }, { info: "data" }, { lang: "yaml", info: "view #x" },
    ]) {
      expect(dataFence(attrs), JSON.stringify(attrs)).toBeNull();
    }
  });

  it("parses a data fence's contents strictly and names what went wrong", () => {
    expect(dataFenceValue({ lang: "yaml", name: "rec" }, "a: 1\n")).toEqual({ mapping: { rec: { a: 1 } } });
    expect(dataFenceValue({ lang: "yaml", name: "rec" }, "42\n")).toEqual({ mapping: { rec: 42 } });
    expect(dataFenceValue({ lang: "yaml", name: "rec" }, "")).toEqual({ mapping: { rec: null } });
    expect(dataFenceValue({ lang: "yaml", name: "rec" }, "a: [1\n")).toEqual({ error: DATA_ERROR_YAML });
    expect(dataFenceValue({ lang: "yaml", name: null }, "a: 1\n---\nb: 2\n")).toEqual({ mapping: { a: 1 } });
    expect(dataFenceValue({ lang: "yaml", name: null }, "- a\n")).toEqual({ error: DATA_ERROR_NOT_A_MAPPING });
    expect(dataFenceValue({ lang: "yaml", name: null }, "")).toEqual({ error: DATA_ERROR_NOT_A_MAPPING });
    expect(dataFenceValue({ lang: "json", name: null }, '{ "a": 1, }')).toEqual({ error: DATA_ERROR_JSON });
    expect(dataFenceValue({ lang: "json", name: null }, "")).toEqual({ error: DATA_ERROR_JSON });
    expect(dataFenceValue({ lang: "json", name: null }, "7")).toEqual({ error: DATA_ERROR_NOT_A_MAPPING });
    expect(dataFenceValue({ lang: "json", name: "n" }, "7")).toEqual({ mapping: { n: 7 } });
  });

  it("decides the declaring node kind, its attrs and the view name", () => {
    const view = namedFence({ lang: "oqx", info: "view #leads" })!;
    expect(fenceNodeKind(view)).toBe(VIEW_KIND);
    expect(fenceNodeAttrs(view)).toEqual({ lang: "oqx", role: "view" });
    expect(viewName({ lang: "oqx", info: "view #leads" })).toBe("leads");
    const inert = namedFence({ lang: "sql", info: "view #totals" })!;
    expect(fenceNodeKind(inert)).toBe(NAMED_FENCE_KIND);
    expect(fenceNodeAttrs(inert)).toEqual({ lang: "sql", role: "view" });
    expect(fenceNodeAttrs(namedFence({ lang: "liquid", info: "#packages" })!)).toEqual({ lang: "liquid" });
    expect(viewName({ lang: "sql", info: "view #totals" })).toBeNull();
    expect(viewName({ lang: "oqx", info: "#query" })).toBeNull();
  });

  it("recovers the pair from a declaring node", () => {
    // a view node is (`oqx`, `view`) by its kind: with today's attrs, and with the `{}` a node written before graph 3.3 carries
    expect(fenceOfNode(VIEW_KIND, "leads", { lang: "oqx", role: "view" })).toEqual({ lang: "oqx", role: "view", name: "leads" });
    expect(fenceOfNode(VIEW_KIND, "leads", {})).toEqual({ lang: "oqx", role: "view", name: "leads" });
    expect(fenceOfNode(NAMED_FENCE_KIND, "card", { lang: "liquid", role: "template" })).toEqual({ lang: "liquid", role: "template", name: "card" });
    expect(fenceOfNode(NAMED_FENCE_KIND, "x", { lang: "liquid" })).toEqual({ lang: "liquid", role: null, name: "x" });
  });
});

describe("fenceSource — the authored body, line endings kept", () => {
  it("drops the delimiter lines and keeps the last content line's ending", () => {
    expect(fenceSource("```js\na\n```")).toBe("a\n");
    expect(fenceSource("```js\na\n\n  b  \n\tc\n```")).toBe("a\n\n  b  \n\tc\n");
    expect(fenceSource("```js\r\na\r\nb\r\n```")).toBe("a\r\nb\r\n");
    expect(fenceSource("~~~~js\na\n```\n~~~\n~~~~~  ")).toBe("a\n```\n~~~\n");
    expect(fenceSource("````md\n```\nx\n```\n````")).toBe("```\nx\n```\n");
  });

  it("is empty for an empty fence and runs to the end of an unclosed one", () => {
    expect(fenceSource("```js\n```")).toBe("");
    expect(fenceSource("```js")).toBe("");
    expect(fenceSource("```js\na\nb")).toBe("a\nb");
    expect(fenceSource("```js\na\n``")).toBe("a\n``");
  });

  it("removes the quote markers of a quoted fence and keeps a list item's indentation", () => {
    expect(fenceSource("```js\n> a\n>   b\n> ```", 1)).toBe("a\n  b\n");
    expect(fenceSource("```js\n> > a\n> > ```", 2)).toBe("a\n");
    expect(fenceSource("```js\n> a\n> ```", 0)).toBe("> a\n> ```");
    expect(fenceSource("```js\n  a\n    b\n  ```")).toBe("  a\n    b\n");
    expect(fenceSource("```js\n    a\n    ```")).toBe("    a\n");
  });

  it("is the raw of an indented code block", () => {
    expect(fenceSource("    a\n      b")).toBe("    a\n      b");
    expect(fenceSource("\ta")).toBe("\ta");
  });
});
