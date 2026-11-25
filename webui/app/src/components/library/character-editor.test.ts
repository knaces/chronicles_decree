// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import "./character-editor";
import type { CharacterEditor } from "./character-editor";
import type { Character, LorebookSpec } from "../../api/types";

function character(overrides: Partial<Character> = {}): Character {
  return {
    id: 3,
    name: "7L7_Mira",
    note: "meta note",
    created_by: "kn",
    version: "1.0",
    persona: false,
    description: { content: "A traveller.", enabled: true },
    notes: { content: "Carries a lantern.", enabled: true, transient: true },
    entries: {},
    images: [],
    tags: ["traveller"],
    config: {},
    ...overrides,
  };
}

async function mount(props: Partial<CharacterEditor>): Promise<CharacterEditor> {
  const el = document.createElement("character-editor") as CharacterEditor;
  Object.assign(el, props);
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("character editor", () => {
  it("opens an existing sheet on Content and a new sheet on General", async () => {
    const existing = await mount({
      character: character(),
      existing: true,
      imagesEditable: true,
      editorKey: "3",
    });
    const existingRoot = existing.shadowRoot!;
    expect(existingRoot.querySelector("#character-panel-content")?.hasAttribute("hidden")).toBe(false);
    expect(existingRoot.querySelector("#character-panel-general")?.hasAttribute("hidden")).toBe(true);

    const fresh = await mount({ character: null, existing: false, editorKey: "new" });
    const freshRoot = fresh.shadowRoot!;
    expect(freshRoot.querySelector("#character-panel-general")?.hasAttribute("hidden")).toBe(false);
    expect(freshRoot.querySelector("#character-panel-content")?.hasAttribute("hidden")).toBe(true);
  });

  it("emits the current sheet as a save payload", async () => {
    const el = await mount({
      character: character(),
      existing: true,
      imagesEditable: true,
      editorKey: "3",
    });
    const root = el.shadowRoot!;
    const name = root.querySelector('input[name="name"]') as HTMLInputElement;
    name.value = "Renamed";
    const saves: Array<Partial<Character> & { name: string }> = [];
    el.addEventListener("save", (e) => {
      saves.push((e as CustomEvent<Partial<Character> & { name: string }>).detail);
    });
    root.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(saves).toHaveLength(1);
    expect(saves[0].name).toBe("Renamed");
    expect(saves[0].description).toMatchObject({ content: "A traveller." });
    expect(saves[0].notes).toMatchObject({ content: "Carries a lantern." });
    expect(saves[0].tags).toEqual(["traveller"]);
  });

  it("puts trigger badges on the Content section headers", async () => {
    const el = await mount({
      character: character({ description: { content: "A traveller.", enabled: true, on_turn_count: 2 } }),
      existing: true,
      imagesEditable: true,
      editorKey: "3",
    });
    const root = el.shadowRoot!;
    const section = [...root.querySelectorAll("section.section")].find((node) =>
      node.querySelector(".section-title")?.textContent?.includes("Description"),
    )!;
    const head = section.querySelector(".section-head")!;
    expect(head.querySelector(".badge")?.textContent).toContain("every 2 turns");

    const editor = section.querySelector("lorebook-entry-editor")!;
    await (editor as unknown as { updateComplete: Promise<unknown> }).updateComplete;
    expect(editor.shadowRoot!.querySelector(".entry-head")).toBeNull();
  });

  it("maps a flat sheet trigger to the nested editor spec and back", async () => {
    const el = await mount({
      character: character({
        notes: {
          content: "Carries a lantern.",
          enabled: true,
          transient: true,
          match_turns: 3,
          keyword: { list: ["lantern"], fuzzy: true },
          score_match: { k: 1.2, b: 0.4, tk: 5 },
        },
      }),
      existing: true,
      editorKey: "3",
    });
    const root = el.shadowRoot!;
    const notesSection = [...root.querySelectorAll("section.section")].find((node) =>
      node.querySelector(".section-title")?.textContent?.includes("Notes"),
    )!;
    const editor = notesSection.querySelector("lorebook-entry-editor") as HTMLElement & {
      spec: LorebookSpec;
    };
    expect(editor.spec.match?.keyword?.list).toEqual(["lantern"]);
    expect(editor.spec.match?.match_turns).toBe(3);
    expect(editor.spec.match?.score_match?.BM25).toEqual({ k: 1.2, b: 0.4, tk: 5 });
    expect(editor.spec).not.toHaveProperty("keyword");

    const saves: Array<Partial<Character> & { name: string }> = [];
    el.addEventListener("save", (e) => {
      saves.push((e as CustomEvent<Partial<Character> & { name: string }>).detail);
    });
    root.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(saves[0].notes).toMatchObject({
      content: "Carries a lantern.",
      match_turns: 3,
      keyword: { list: ["lantern"], fuzzy: true },
      score_match: { k: 1.2, b: 0.4, tk: 5 },
    });
    expect(saves[0].notes).not.toHaveProperty("match");
  });

  it("hides the gallery and overrides the heading for folder cards", async () => {
    const el = await mount({
      character: character(),
      existing: true,
      editorKey: "card:3",
      hideImages: true,
      title: "Card: Mira",
      footerHint: "Duplicating happens in the list above.",
    });
    const root = el.shadowRoot!;
    expect(root.querySelector("h3")?.textContent).toContain("Card: Mira");
    expect(root.querySelector("h3")?.textContent).not.toContain("#3");
    expect(root.querySelector("image-gallery")).toBeNull();
    expect(root.textContent).toContain("Duplicating happens in the list above.");
  });

  it("reloads its draft when the editor key changes", async () => {
    const el = await mount({
      character: character(),
      existing: true,
      editorKey: "3",
    });
    const descriptionOf = (el: CharacterEditor) =>
      (el.shadowRoot!.querySelector("lorebook-entry-editor") as
        | (HTMLElement & { spec?: { description?: string } })
        | null)?.spec?.description;
    expect(descriptionOf(el)).toBe("A traveller.");
    el.character = character({
      id: 4,
      name: "7L7_Ash",
      description: { content: "A quiet stranger.", enabled: true },
    });
    el.editorKey = "4";
    await el.updateComplete;
    expect(descriptionOf(el)).toBe("A quiet stranger.");
  });
});
