import { afterEach, describe, expect, it } from "vitest";
import "./lorebook-entry-editor";
import type { LorebookEntryEditor } from "./lorebook-entry-editor";
import type { LorebookSpec } from "../api/types";

function blank(): LorebookSpec {
  return {
    description: "",
    enabled: true,
    keyword: { list: [], fuzzy: true },
    scope: { chat: true, active_party: true },
  };
}

async function mount(): Promise<LorebookEntryEditor> {
  const el = document.createElement("lorebook-entry-editor") as LorebookEntryEditor;
  el.spec = blank();
  el.name = "entry";
  el.entryKey = "k";
  el.nameEditable = true;
  el.showActions = true;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("lorebook entry editor", () => {
  it("emits spec changes for description and keywords", async () => {
    const el = await mount();
    const specs: LorebookSpec[] = [];
    el.addEventListener("spec-change", (e) => specs.push((e as CustomEvent<LorebookSpec>).detail));
    const root = el.shadowRoot!;

    const description = root.querySelector("textarea") as HTMLTextAreaElement;
    description.value = "A dark forest.";
    description.dispatchEvent(new Event("input", { bubbles: true }));
    expect(specs.at(-1)?.description).toBe("A dark forest.");

    const keywordLabel = [...root.querySelectorAll("label")].find((l) =>
      l.textContent?.includes("keywords"),
    );
    const keywords = keywordLabel?.querySelector("input") as HTMLInputElement;
    keywords.value = "forest, fog";
    keywords.dispatchEvent(new Event("input", { bubbles: true }));
    expect(specs.at(-1)?.keyword.list).toEqual(["forest", "fog"]);
  });

  it("commits the name on change and emits save/remove", async () => {
    const el = await mount();
    const root = el.shadowRoot!;
    const names: string[] = [];
    let saved: { name: string; spec: LorebookSpec } | undefined;
    let removed = false;
    el.addEventListener("name-change", (e) => names.push((e as CustomEvent<string>).detail));
    el.addEventListener("save", (e) => (saved = (e as CustomEvent).detail));
    el.addEventListener("remove", () => (removed = true));

    const nameInput = root.querySelector('label:first-child input') as HTMLInputElement;
    nameInput.value = "renamed";
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    nameInput.dispatchEvent(new Event("change", { bubbles: true }));
    expect(names).toEqual(["renamed"]);

    const save = [...root.querySelectorAll("button")].find((b) => b.textContent === "save");
    save?.click();
    expect(saved?.name).toBe("renamed");

    const remove = [...root.querySelectorAll("button")].find((b) => b.textContent === "delete entry");
    remove?.click();
    expect(removed).toBe(true);
  });
});
