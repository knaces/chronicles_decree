// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import "./inline-edit";
import type { InlineEdit } from "./inline-edit";

afterEach(() => {
  document.body.innerHTML = "";
});

async function mount(value: string, editable = true) {
  const el = document.createElement("inline-edit") as InlineEdit;
  el.value = value;
  el.editable = editable;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

describe("inline edit", () => {
  it("saves edited text", async () => {
    const el = await mount("hello");
    const root = el.shadowRoot!;
    const edit = [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === "edit") as HTMLButtonElement;
    edit.click();
    await el.updateComplete;
    const textarea = root.querySelector("textarea") as HTMLTextAreaElement;
    textarea.value = "hello there";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    let saved = "";
    el.addEventListener("save", (e) => (saved = (e as CustomEvent<{ text: string }>).detail.text));
    const save = [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === "save") as HTMLButtonElement;
    save.click();
    expect(saved).toBe("hello there");
  });

  it("cancels without saving", async () => {
    const el = await mount("hello");
    const root = el.shadowRoot!;
    ([...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === "edit") as HTMLButtonElement).click();
    await el.updateComplete;
    const cancel = [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === "cancel") as HTMLButtonElement;
    cancel.click();
    await el.updateComplete;
    const rich = root.querySelector("rich-text") as (HTMLElement & { updateComplete?: Promise<unknown> }) | null;
    await rich?.updateComplete;
    expect(rich?.shadowRoot?.textContent).toContain("hello");
  });

  it("hides the edit button when not editable", async () => {
    const el = await mount("hello", false);
    const root = el.shadowRoot!;
    expect([...root.querySelectorAll("button")].some((b) => b.textContent?.trim() === "edit")).toBe(false);
  });

  it("hides the edit button when hideAction is set but still edits programmatically", async () => {
    const el = await mount("hello");
    el.hideAction = true;
    await el.updateComplete;
    const root = el.shadowRoot!;
    expect([...root.querySelectorAll("button")].some((b) => b.textContent?.trim() === "edit")).toBe(false);
    el.beginEdit();
    await el.updateComplete;
    expect(root.querySelector("textarea")).toBeTruthy();
  });
});
