// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import "./ui-rich-text";
import type { RichText } from "./ui-rich-text";

async function mount(text: string): Promise<RichText> {
  const el = document.createElement("rich-text") as RichText;
  el.text = text;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("rich text renderer", () => {
  it("never renders HTML comments", async () => {
    const el = await mount("visible <!-- secret --> text");
    const root = el.shadowRoot!;
    expect(root.textContent).toContain("visible");
    expect(root.textContent).not.toContain("secret");
    expect(root.textContent).not.toContain("<!--");
  });

  it("renders headings, tables, and code blocks", async () => {
    const el = await mount("# Title\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```\ncode\n```");
    const root = el.shadowRoot!;
    expect(root.querySelector("h1")?.textContent).toContain("Title");
    expect(root.querySelectorAll("table th")).toHaveLength(2);
    expect(root.querySelector("pre code")?.textContent).toContain("code");
  });

  it("marks dialogue spans without dropping the quote characters", async () => {
    const el = await mount('He said "hello" quietly.');
    const dialogue = el.shadowRoot!.querySelector(".dialogue");
    expect(dialogue?.textContent).toContain('"hello"');
  });

  it("escapes raw HTML instead of executing it", async () => {
    const el = await mount("<img src=x onerror=alert(1)>");
    const root = el.shadowRoot!;
    expect(root.querySelector("img")).toBeNull();
    expect(root.textContent).toContain("<img");
  });

  it("renders preserved blank lines as spacers", async () => {
    const el = await mount("a\n\n\nb");
    const root = el.shadowRoot!;
    const blank = root.querySelector(".blank") as HTMLElement | null;
    expect(blank).toBeTruthy();
    expect(blank!.getAttribute("style")).toContain("height:2.8em");
  });

  it("renders nested lists and aligned table columns", async () => {
    const el = await mount("- one\n  - child\n- two\n\n| L | R |\n| :--- | ---: |\n| a | b |");
    const root = el.shadowRoot!;
    expect(root.querySelectorAll("ul > li > ul > li")).toHaveLength(1);
    const cells = root.querySelectorAll("table td");
    expect(cells[0].getAttribute("style")).toContain("text-align:left");
    expect(cells[1].getAttribute("style")).toContain("text-align:right");
  });

  it("offers a copy button on code blocks", async () => {
    const el = await mount("```\ncode here\n```");
    expect(el.shadowRoot!.querySelector(".code-block button.copy")).toBeTruthy();
  });
});
