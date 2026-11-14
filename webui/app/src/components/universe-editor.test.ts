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
    promptbook: ["base"],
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

afterEach(() => {
  document.body.innerHTML = "";
});

describe("universe editor", () => {
  it("disables the name for an existing universe and switches tabs", async () => {
    const el = await mount();
    const root = el.shadowRoot!;
    const name = root.querySelector('input[name="name"]') as HTMLInputElement;
    expect(name.disabled).toBe(true);

    const lorebookTab = [...root.querySelectorAll(".tabs button")].find(
      (b) => b.textContent === "Lorebook",
    ) as HTMLButtonElement;
    lorebookTab.click();
    await el.updateComplete;
    expect(root.querySelector("universe-lorebook-tab")).not.toBeNull();

    const general = [...root.querySelectorAll(".tabs button")].find(
      (b) => b.textContent === "General",
    ) as HTMLButtonElement;
    general.click();
    await el.updateComplete;
    expect(root.querySelector("universe-lorebook-tab")).toBeNull();
  });

  it("preserves hidden fields when saving from the Lorebook tab", async () => {
    const el = await mount();
    const root = el.shadowRoot!;
    const form = root.querySelector("form") as HTMLFormElement;
    const lorebookTab = [...root.querySelectorAll(".tabs button")].find(
      (b) => b.textContent === "Lorebook",
    ) as HTMLButtonElement;
    lorebookTab.click();
    await el.updateComplete;

    const note = form.querySelector('input[name="note"]') as HTMLInputElement;
    note.value = "new note";
    let saved: UniverseCard | undefined;
    el.addEventListener("save", (e) => (saved = (e as CustomEvent<UniverseCard>).detail));
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    expect(saved?.note).toBe("new note");
    expect(saved?.promptbook).toEqual(["base"]);
    expect(saved?.lorebook).toEqual({});
  });

  it("switches to JSON mode and back", async () => {
    const el = await mount();
    const root = el.shadowRoot!;
    const json = [...root.querySelectorAll(".modes button")].find((b) => b.textContent === "JSON") as HTMLButtonElement;
    json.click();
    await el.updateComplete;
    expect(root.querySelector('textarea[name="instructions"]')).not.toBeNull();

    const form = [...root.querySelectorAll(".modes button")].find((b) => b.textContent === "Form") as HTMLButtonElement;
    form.click();
    await el.updateComplete;
    expect(root.querySelector(".tabs")).not.toBeNull();
  });
});
