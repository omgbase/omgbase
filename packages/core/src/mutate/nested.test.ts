import { describe, it, expect } from "vitest";
import { containerFree, continuationOf, hasLazyLine, leadOf, nestedContent, reprefix, stripLeads, type Lead } from "./nested.js";

// spec/mutate §3.1 / §2.2 "Nested content" / §3.2 — the same vectors as
// crates/omgbase-mutate/src/nested.rs.
describe("container prefixes", () => {
  it("leads of containers", () => {
    expect(leadOf("blockquote", "> a")).toBe(">");
    expect(leadOf("list_item", "- a")).toBe(2);
    expect(leadOf("task", "12.  [ ] a")).toBe(5);
    expect(leadOf("list_item", "-      code")).toBe(2);
    expect(leadOf("list_item", "-\n  a")).toBe(2);
    expect(leadOf("list", "- a")).toBeNull();
    expect(leadOf("paragraph", "a")).toBeNull();
  });

  it("strips leads and makes a raw container-free", () => {
    const q: Lead[] = [">"];
    expect(stripLeads("> b", q)).toEqual({ text: "b", full: true });
    expect(stripLeads(">b", q)).toEqual({ text: "b", full: true });
    expect(stripLeads("lazy", q)).toEqual({ text: "lazy", full: false });
    expect(stripLeads(">", q)).toEqual({ text: "", full: true });
    expect(stripLeads("\r", q)).toEqual({ text: "\r", full: true });
    const qi: Lead[] = [">", 2];
    expect(stripLeads(">   para", qi)).toEqual({ text: "para", full: true });
    expect(stripLeads("> x", qi)).toEqual({ text: "x", full: false });
    expect(stripLeads(">", qi)).toEqual({ text: "", full: true });
    expect(containerFree("a\n> b\nc", q)).toBe("a\nb\nc");
    expect(containerFree("a\n> b", [])).toBe("a\n> b");
    expect(hasLazyLine("a\nb", q)).toBe(true);
    expect(hasLazyLine("a\n> b", q)).toBe(false);
  });

  it("nested content reads raw form or takes it as given", () => {
    const q: Lead[] = [">"];
    expect(nestedContent("a\n> b", q, "a\n> x")).toBe("a\nb");
    // Not every line carries the marker: container-free, as given.
    expect(nestedContent("```\n> x\n```", q, "```\n> y\n> ```")).toBe("```\n> x\n```");
    // The current raw has a lazy line: line by line.
    expect(nestedContent("a\nb\n> c", q, "a\nb\n> c")).toBe("a\nb\nc");
    const i: Lead[] = [2];
    expect(nestedContent("```\ndef f():\n  pass\n```", i, "```\n  x\n  ```")).toBe("```\ndef f():\n  pass\n```");
    expect(nestedContent("```\n  x\n\n  y\n  ```", i, "```\n  x\n  ```")).toBe("```\nx\n\ny\n```");
  });

  it("reprefix and the continuation prefix of a head", () => {
    expect(reprefix("a\nb\n\nc", "> ")).toBe("a\n> b\n>\n> c");
    expect(reprefix("a\r\nb", "> ")).toBe("a\r\n> b");
    expect(reprefix("a\nb", "")).toBe("a\nb");
    expect(continuationOf("> ")).toBe("> ");
    expect(continuationOf("> - ")).toBe(">   ");
    expect(continuationOf(">")).toBe("> ");
    expect(continuationOf("- [ ] ")).toBe("  ");
    expect(continuationOf(">   > ")).toBe(">   > ");
    expect(continuationOf("  12. ")).toBe("      ");
    expect(continuationOf("")).toBe("");
  });
});
