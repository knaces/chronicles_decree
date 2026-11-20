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

  it("puts images and character cards on their own tabs", async () => {
    const el = await mount();
    const root = el.shadowRoot!;
    // Gallery moved out of General.
    expect(root.querySelector("image-gallery")).toBeNull();

    const images = await tabButton(el, "Images");
    images.click();
    await el.updateComplete;
    expect(root.querySelector("image-gallery")).not.toBeNull();

    const characters = await tabButton(el, "Characters");
    characters.click();
    await el.updateComplete;
    expect(root.querySelector("image-gallery")).toBeNull();
    expect(root.textContent).toContain("No character cards");

    const general = await tabButton(el, "General");
    general.click();
    await el.updateComplete;
    // Examples start collapsed.
    const examples = root.querySelector("details.content-block") as HTMLDetailsElement | null;
    expect(examples).not.toBeNull();
    expect(examples!.open).toBe(false);
    expect(examples!.textContent).toContain("Examples");
  });

  it("lists universe character cards and offers an import", async () => {
    const el = document.createElement("universe-editor") as UniverseEditor;
    el.card = {
      ...card(),
      characters: [
        {
          key: "mira",
          name: "Mira",
          tags: ["npc"],
          description: { content: "Scout." },
          notes: { content: "" },
        } as never,
      ],
    };
    el.existing = true;
    el.editorKey = "test#chars";
    document.body.appendChild(el);
    await el.updateComplete;
    const characters = await tabButton(el, "Characters");
    characters.click();
    await el.updateComplete;
    const root = el.shadowRoot!;
    expect(root.textContent).toContain("Mira");
    expect(root.textContent).toContain("import into library");
    expect(root.textContent).toContain("D-089");
  });
});
