import { describe, expect, it } from "vitest";
import { parseInline, parseRichText, parseRichTextIncremental, stripComments } from "./rich-text";

function textOf(nodes: ReturnType<typeof parseRichText>): string {
  return JSON.stringify(nodes);
}

describe("rich text parser", () => {
  it("strips HTML comments, including multi-line ones", () => {
    expect(stripComments("a<!-- hidden -->b")).toBe("ab");
    expect(stripComments("a<!--\nhidden\n-->b")).toBe("ab");
    expect(stripComments("a<!-- unterminated")).toBe("a");
    expect(textOf(parseRichText("hello <!-- note -->world"))).not.toContain("note");
  });

  it("parses headings, rules, and code fences", () => {
    const blocks = parseRichText("# Title\n\n---\n\n```js\nconst x = 1;\n```").filter(
      (block) => block.kind !== "blank",
    );
    expect(blocks[0]).toMatchObject({ kind: "heading", level: 1 });
    expect(blocks[1]).toEqual({ kind: "hr" });
    expect(blocks[2]).toMatchObject({ kind: "code", text: "const x = 1;" });
  });

  it("parses pipe tables", () => {
    const blocks = parseRichText("| Name | Value |\n| --- | --- |\n| Mira | 3 |\n| Kade | 7 |");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      kind: "table",
      header: ["Name", "Value"],
      rows: [
        ["Mira", "3"],
        ["Kade", "7"],
      ],
    });
  });

  it("parses quotes and flat lists", () => {
    const blocks = parseRichText("> quoted line\n\n- one\n- two\n\n1. first\n2. second").filter(
      (block) => block.kind !== "blank",
    );
    expect(blocks[0].kind).toBe("quote");
    expect(blocks[1]).toMatchObject({ kind: "list", ordered: false });
    expect(blocks[2]).toMatchObject({ kind: "list", ordered: true });
  });

  it("parses nested lists by indentation", () => {
    const blocks = parseRichText("- one\n  - child a\n  - child b\n- two");
    expect(blocks).toHaveLength(1);
    const list = blocks[0] as Extract<(typeof blocks)[number], { kind: "list" }>;
    expect(list.kind).toBe("list");
    expect(list.items).toHaveLength(2);
    expect(list.items[0].sub).toHaveLength(1);
    const nested = list.items[0].sub[0] as Extract<(typeof blocks)[number], { kind: "list" }>;
    expect(nested.kind).toBe("list");
    expect(nested.items).toHaveLength(2);
  });

  it("reads pipe-table alignment", () => {
    const blocks = parseRichText("| Left | Center | Right |\n| :--- | :---: | ---: |\n| a | b | c |");
    expect(blocks[0]).toMatchObject({
      kind: "table",
      align: ["left", "center", "right"],
    });
  });

  it("reuses a safe prefix while streaming", () => {
    const first = "hello\n\nworld\n\n";
    const blocks = parseRichText(first);
    const grown = parseRichTextIncremental(first, blocks, first + "next");
    expect(grown).not.toBeNull();
    expect(grown!.map((block) => block.kind)).toEqual([
      "paragraph",
      "blank",
      "paragraph",
      "blank",
      "paragraph",
    ]);
    // Prefix changed → no reuse.
    expect(parseRichTextIncremental(first, blocks, "HELLO\n\nworld")).toBeNull();
  });

  it("marks dialogue and inline formatting", () => {
    const nodes = parseInline('She said "hello" and *left* **angrily**.');
    const kinds = nodes.map((node) => node.kind);
    expect(kinds).toContain("dialogue");
    expect(kinds.filter((kind) => kind === "em")).toHaveLength(1);
    expect(kinds).toContain("strong");
    const dialogue = nodes.find((node) => node.kind === "dialogue");
    expect(JSON.stringify(dialogue)).toContain("hello");
    // The quote characters are content and must survive formatting.
    const children = (dialogue as { children: Array<{ text?: string }> }).children;
    expect(children.map((child) => child.text ?? "").join("")).toBe('"hello"');
  });

  it("keeps paragraph line breaks", () => {
    const blocks = parseRichText("line one\nline two\n\nnew paragraph");
    expect(blocks).toHaveLength(3);
    expect(JSON.stringify(blocks[0])).toContain("line one\\nline two");
  });

  it("preserves consecutive blank lines", () => {
    const blocks = parseRichText("a\n\n\nb");
    expect(blocks.map((block) => block.kind)).toEqual(["paragraph", "blank", "paragraph"]);
    expect(blocks[1]).toMatchObject({ kind: "blank", lines: 2 });
  });

  it("preserves leading indentation", () => {
    const blocks = parseRichText("  indented\n    more");
    expect(JSON.stringify(blocks)).toContain("  indented\\n    more");
  });
});
