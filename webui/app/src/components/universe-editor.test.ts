import { afterEach, describe, expect, it } from "vitest";
import "./universe-editor";
import type { UniverseEditor } from "./universe-editor";
import type { UniverseCard } from "../api/types";

function card(): UniverseCard {
  return {
    name: "Test Universe",
    note: "old note",
    instructions: [],
    post_instructions: [],
    scenarios: [],
    lorebook: {},
  };
}

async function mount(): Promise<UniverseEditor> {
  const el = document.createElement("universe-editor") as UniverseEditor;
  el.card = card();
  el.existing = true;
  el.editorKey = "test#1";
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

/** Finds a tab button inside one of the editor's ui-tabs strips. */
async function tabButton(el: UniverseEditor, label: string): Promise<HTMLButtonElement> {
  const strips = [...el.shadowRoot!.querySelectorAll("ui-tabs")] as Array<
    HTMLElement & { shadowRoot: ShadowRoot | null; updateComplete: Promise<unknown> }
  >;
  for (const strip of strips) {
    await strip.updateComplete;
    const button = [...strip.shadowRoot!.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === label,
    );
    if (button) return button;
  }
  throw new Error(`tab ${label} not found`);
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("universe editor", () => {
  it("disables the name for an existing universe and switches tabs", async () => {
    const el = await mount();
    const root = el.shadowRoot!;
    const name = root.querySelector('input[name="name"]') as HTMLInputElement;
    expect(name.disabled).toBe(true);

    const lorebookTab = await tabButton(el, "Lorebook");
    lorebookTab.click();
    await el.updateComplete;
    expect(root.querySelector("universe-lorebook-tab")).not.toBeNull();

    const general = await tabButton(el, "General");
    general.click();
    await el.updateComplete;
    expect(root.querySelector("universe-lorebook-tab")).toBeNull();
  });

  it("preserves hidden fields when saving from the Lorebook tab", async () => {
    const el = await mount();
    const root = el.shadowRoot!;
    const form = root.querySelector("form") as HTMLFormElement;
    const lorebookTab = await tabButton(el, "Lorebook");
    lorebookTab.click();
    await el.updateComplete;

    const note = form.querySelector('input[name="note"]') as HTMLInputElement;
    note.value = "new note";
    let saved: UniverseCard | undefined;
    el.addEventListener("save", (e) => (saved = (e as CustomEvent<UniverseCard>).detail));
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    expect(saved?.note).toBe("new note");
    expect(saved?.lorebook).toEqual({});
  });

  it("switches to JSON mode and back", async () => {
    const el = await mount();
    const root = el.shadowRoot!;
    const json = await tabButton(el, "JSON");
    json.click();
    await el.updateComplete;
    expect(root.querySelector('textarea[name="instructions"]')).not.toBeNull();

    const form = await tabButton(el, "Form");
    form.click();
    await el.updateComplete;
    expect(root.querySelectorAll("ui-tabs")).toHaveLength(2);
  });
});
