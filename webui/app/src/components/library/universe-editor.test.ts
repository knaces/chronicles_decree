import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import { connections } from "../../state/connections";
import "./universe-editor";
import {
  RULE_TEXT_MAX_PX,
  cardToEditorSheet,
  editorSheetToCard,
  ruleTextHeight,
  type UniverseEditor,
} from "./universe-editor";
import type { InstructionScope } from "./instruction-scope";
import type { Character, UniverseCard, UniverseCharacterCard } from "../../api/types";

/** Canonical card name (the editor strips the date-code prefix for display). */
const testCardName = "7L7_Mira";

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
  vi.restoreAllMocks();
});

function scenarioBlock(root: ShadowRoot): Element {
  return [...root.querySelectorAll(".block")].find(
    (candidate) => candidate.querySelector("h4")?.textContent?.trim() === "Scenarios",
  )!;
}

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

  it("edits card regex rules on their own tab", async () => {
    const el = await mount();
    const root = el.shadowRoot!;
    const regex = await tabButton(el, "Regex");
    regex.click();
    await el.updateComplete;
    expect(root.querySelector("regex-rules-editor")).not.toBeNull();
  });

  it("puts images and character cards on their own tabs", async () => {    const el = await mount();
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
          name: testCardName,
          tags: ["npc"],
          version: "1.2",
          description: { content: "Scout." },
          notes: { content: "" },
        } as never,
      ],
    };
    el.existing = true;
    el.charactersEditable = true;
    el.editorKey = "test#chars";
    document.body.appendChild(el);
    await el.updateComplete;
    const characters = await tabButton(el, "Characters");
    characters.click();
    await el.updateComplete;
    const root = el.shadowRoot!;
    // The identity prefix is hidden in the list.
    expect(root.textContent).toContain("Mira");
    expect(root.textContent).not.toContain(testCardName);
    expect(root.textContent).toContain("v1.2");
    expect(root.textContent).toContain("import into library");
    expect(root.textContent).toContain("new card");
    expect(root.textContent).toContain("duplicate");
    expect(root.textContent).toContain("delete");
  });

  it("authors a card through the shared sheet editor", async () => {
    const el = document.createElement("universe-editor") as UniverseEditor;
    el.card = {
      ...card(),
      characters: [
        {
          key: "mira",
          name: testCardName,
          description: { content: "Scout." },
          notes: { content: "" },
        } as never,
      ],
    };
    el.existing = true;
    el.charactersEditable = true;
    el.editorKey = "test#authoring";
    document.body.appendChild(el);
    await el.updateComplete;
    const characters = await tabButton(el, "Characters");
    characters.click();
    await el.updateComplete;
    const root = el.shadowRoot!;

    // New card: the sheet editor opens with images hidden (folder cards have
    // no gallery) and no database-id title.
    root.querySelector<HTMLButtonElement>(".block-head button")!.click();
    await el.updateComplete;
    let editor = root.querySelector("character-editor") as
      | (HTMLElement & { title: string; hideImages: boolean; character: unknown; existing: boolean })
      | null;
    expect(editor).not.toBeNull();
    expect(editor!.title).toBe("New character card");
    expect(editor!.hideImages).toBe(true);
    expect(editor!.character).toBeNull();
    expect(editor!.existing).toBe(false);

    // Editing an existing card loads the sheet shape under the same editor.
    const edit = [...root.querySelectorAll<HTMLButtonElement>(".card-row button")].find(
      (button) => button.textContent?.trim() === "edit",
    )!;
    edit.click();
    await el.updateComplete;
    editor = root.querySelector("character-editor") as typeof editor;
    expect(editor!.title).toBe("Card: Mira");
    expect(editor!.existing).toBe(true);
    expect((editor!.character as { description: { content: string } }).description.content).toBe(
      "Scout.",
    );
  });

  it("keeps template universes read-only for cards", async () => {
    const el = document.createElement("universe-editor") as UniverseEditor;
    el.card = {
      ...card(),
      characters: [
        { key: "mira", name: testCardName, description: { content: "" }, notes: { content: "" } },
      ],
    };
    el.existing = true;
    el.charactersEditable = false;
    el.editorKey = "test#template";
    document.body.appendChild(el);
    await el.updateComplete;
    const characters = await tabButton(el, "Characters");
    characters.click();
    await el.updateComplete;
    const root = el.shadowRoot!;
    expect(root.textContent).toContain("import into library");
    expect(root.textContent).not.toContain("new card");
    expect(root.textContent).not.toContain("duplicate");
    expect(root.textContent).not.toContain("delete</button>");
    expect(root.querySelector("character-editor")).toBeNull();
  });

  it("maps folder cards to the sheet shape and back", () => {
    const sheet = cardToEditorSheet({
      key: "mira",
      name: testCardName,
      note: "scout",
      version: "1.2",
      tags: ["npc"],
      description: { content: "Scout." },
      notes: { content: "Notes." },
    });
    expect(sheet.id).toBe(0);
    expect(sheet.name).toBe(testCardName);
    expect(sheet.description.content).toBe("Scout.");
    expect(sheet.tags).toEqual(["npc"]);

    const body = editorSheetToCard({
      ...sheet,
      name: " Mira Vance ",
      images: [{ file: "ignored.png" }],
      source: "universe:X",
      source_key: "mira",
    } as Partial<Character> & { name: string }) as UniverseCharacterCard & Partial<Character>;
    expect(body.key).toBe("");
    expect(body.name).toBe("Mira Vance");
    expect(body.description.content).toBe("Scout.");
    expect(body.images).toBeUndefined();
    expect(body.source).toBeUndefined();
    expect(body.source_key).toBeUndefined();
  });

  it("renders compact rule headers and opens rules collapsed", async () => {
    const el = document.createElement("universe-editor") as UniverseEditor;
    el.card = {
      ...card(),
      instructions: [
        {
          name: "core_rules",
          note: "always on",
          instructions: "You are the narrator.",
          required: true,
          default_toggle: true,
        },
        { name: "style", note: "", instructions: "Be vivid.", default_toggle: true },
      ],
    };
    el.existing = true;
    el.editorKey = "test#rules";
    document.body.appendChild(el);
    await el.updateComplete;
    const root = el.shadowRoot!;

    // Name and note sit on the same header row, above the instruction body.
    const heads = [...root.querySelectorAll(".rule-head")];
    expect(heads).toHaveLength(2);
    expect(heads[0].querySelector(".rule-name input")).not.toBeNull();
    expect(heads[0].querySelector(".rule-note input")).not.toBeNull();

    const modes = [...root.querySelectorAll<HTMLButtonElement>(".rule-mode")];
    expect(modes.map((button) => button.textContent?.trim())).toEqual(["Required", "Toggled"]);
    const defaults = [...root.querySelectorAll<HTMLInputElement>(".rule-default input")];
    expect(defaults[0].disabled).toBe(true);
    expect(defaults[1].checked).toBe(true);

    // A card opens with every rule collapsed to its header.
    expect(root.querySelectorAll(".rule textarea")).toHaveLength(0);
    const collapseAll = root.querySelector<HTMLButtonElement>(".rule-collapse-all")!;
    expect(collapseAll.textContent?.trim()).toBe("expand all");
    collapseAll.click();
    await el.updateComplete;
    expect(root.querySelectorAll(".rule textarea")).toHaveLength(2);
    expect(root.querySelector(".rule-collapse-all")!.textContent?.trim()).toBe("collapse all");

    // One rule collapses on its own without hiding its header.
    root.querySelector<HTMLButtonElement>(".rule-collapse")!.click();
    await el.updateComplete;
    expect(root.querySelectorAll(".rule textarea")).toHaveLength(1);
    expect(root.querySelectorAll(".rule-head")).toHaveLength(2);

    // The mode button flips required, which enables the default toggle again.
    root.querySelectorAll<HTMLButtonElement>(".rule-mode")[0].click();
    await el.updateComplete;
    expect(root.querySelectorAll<HTMLButtonElement>(".rule-mode")[0].textContent?.trim()).toBe(
      "Toggled",
    );
    const nextDefaults = [...root.querySelectorAll<HTMLInputElement>(".rule-default input")];
    expect(nextDefaults[0].disabled).toBe(false);

    // Collapse state follows the rule when it is moved.
    root.querySelector<HTMLButtonElement>('button[title="move down"]')!.click();
    await el.updateComplete;
    expect(root.querySelectorAll(".rule textarea")).toHaveLength(1);
    const rows = [...root.querySelectorAll(".rule")];
    expect(rows[1].querySelector("textarea")).toBeNull();
  });

  it("adds a new rule expanded while the loaded rules stay collapsed", async () => {
    const el = document.createElement("universe-editor") as UniverseEditor;
    el.card = {
      ...card(),
      instructions: [
        { name: "core_rules", note: "", instructions: "You are the narrator." },
        { name: "style", note: "", instructions: "Be vivid." },
      ],
    };
    el.existing = true;
    el.editorKey = "test#add";
    document.body.appendChild(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    expect(root.querySelectorAll(".rule textarea")).toHaveLength(0);

    const instructionsBlock = [...root.querySelectorAll(".block")].find(
      (block) => block.querySelector("h4")?.textContent?.trim() === "Instructions",
    )!;
    const add = [...instructionsBlock.querySelectorAll<HTMLButtonElement>(".block-head button")].find(
      (button) => button.textContent?.trim() === "+ add",
    )!;
    add.click();
    await el.updateComplete;

    const rows = [...root.querySelectorAll(".rule")];
    expect(rows).toHaveLength(3);
    expect(rows[2].querySelector("textarea")).not.toBeNull();
    expect(rows[1].querySelector("textarea")).toBeNull();
  });

  it("defaults new rules and scenarios to every surface and patches the scope", async () => {
    const el = await mount();
    const root = el.shadowRoot!;
    const instructionsBlock = [...root.querySelectorAll(".block")].find(
      (block) => block.querySelector("h4")?.textContent?.trim() === "Instructions",
    )!;
    [...instructionsBlock.querySelectorAll<HTMLButtonElement>(".block-head button")]
      .find((button) => button.textContent?.trim() === "+ add")!
      .click();
    await el.updateComplete;

    const row = [...root.querySelectorAll(".rule")].at(-1)!;
    expect(el.draft().instructions?.[0]?.scope).toEqual(["user", "party", "universe"]);
    expect(row.textContent).toContain("all surfaces");
    const scope = row.querySelector("instruction-scope") as InstructionScope;
    await scope.updateComplete;
    const checks = [
      ...scope.shadowRoot!.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    ];
    expect(checks.map((input) => input.checked)).toEqual([true, true, true]);
    checks[1].checked = false;
    checks[1].dispatchEvent(new Event("change", { bubbles: true }));
    await el.updateComplete;
    expect(el.draft().instructions?.[0]?.scope).toEqual(["user", "universe"]);
    expect(row.textContent).toContain("user (main reply) · universe reaction");

    const scenarioBlock = [...root.querySelectorAll(".block")].find(
      (block) => block.querySelector("h4")?.textContent?.trim() === "Scenarios",
    )!;
    [...scenarioBlock.querySelectorAll<HTMLButtonElement>(".block-head button")]
      .find((button) => button.textContent?.trim() === "+ add")!
      .click();
    await el.updateComplete;
    expect(el.draft().scenarios?.[0]?.scope).toEqual(["user", "party", "universe"]);
  });

  it("collapses scenarios like rules and keeps new ones expanded", async () => {
    const el = document.createElement("universe-editor") as UniverseEditor;
    el.card = {
      ...card(),
      scenarios: [
        { name: "Fantasy", note: "high magic", instruction: "Adventure." },
        { name: "Noir", note: "", instruction: "Rain." },
      ],
    };
    el.existing = true;
    el.editorKey = "test#scenarios";
    document.body.appendChild(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    const block = [...root.querySelectorAll(".block")].find(
      (candidate) => candidate.querySelector("h4")?.textContent?.trim() === "Scenarios",
    )!;

    // Scenarios open collapsed to their name/note header.
    expect(root.querySelectorAll(".scenario-body")).toHaveLength(0);
    const all = block.querySelector<HTMLButtonElement>(".rule-collapse-all")!;
    expect(all.textContent?.trim()).toBe("expand all");
    expect(block.querySelector<HTMLInputElement>(".rule-name input")!.value).toBe("Fantasy");

    all.click();
    await el.updateComplete;
    expect(root.querySelectorAll(".scenario-body")).toHaveLength(2);
    expect(block.querySelector(".rule-collapse-all")!.textContent?.trim()).toBe("collapse all");

    // One scenario collapses on its own.
    block.querySelector<HTMLButtonElement>(".rule-collapse")!.click();
    await el.updateComplete;
    expect(root.querySelectorAll(".scenario-body")).toHaveLength(1);

    // A new scenario starts expanded; the existing collapse is kept.
    const add = [...block.querySelectorAll<HTMLButtonElement>(".block-head button")].find(
      (button) => button.textContent?.trim() === "+ add",
    )!;
    add.click();
    await el.updateComplete;
    expect(root.querySelectorAll(".rule-head")).toHaveLength(3);
    expect(root.querySelectorAll(".scenario-body")).toHaveLength(2);
    expect(root.querySelectorAll(".rule")[0].querySelector(".scenario-body")).toBeNull();
    expect(root.querySelectorAll(".rule")[2].querySelector(".scenario-body")).not.toBeNull();
  });

  it("opens G.Add, adds the reviewed scenario, and closes from the X", async () => {
    vi.spyOn(connections, "subscribe").mockReturnValue(() => {});
    vi.spyOn(connections, "load").mockResolvedValue([]);
    vi.spyOn(api.guided, "get").mockResolvedValue({
      catalog: { marker: "UR", macros: [], scopes: [] },
      scopes: [],
    });
    const el = await mount();
    const root = el.shadowRoot!;
    const block = scenarioBlock(root);
    const gadd = [...block.querySelectorAll<HTMLButtonElement>(".block-head button")].find(
      (button) => button.textContent?.trim() === "G.Add",
    )!;
    gadd.click();
    await el.updateComplete;
    const dialog = root.querySelector("guided-scenario-form") as HTMLElement & {
      updateComplete: Promise<unknown>;
    };
    expect(dialog).not.toBeNull();
    await dialog.updateComplete;
    const shell = dialog.shadowRoot!.querySelector("ui-dialog") as HTMLElement & {
      updateComplete: Promise<unknown>;
    };
    await shell.updateComplete;
    (shell.shadowRoot!.querySelector(".close") as HTMLButtonElement).click();
    await el.updateComplete;
    expect(root.querySelector("guided-scenario-form")).toBeNull();

    gadd.click();
    await el.updateComplete;
    const reopened = root.querySelector("guided-scenario-form") as HTMLElement;
    reopened.dispatchEvent(
      new CustomEvent("guided-scenario-add", {
        detail: {
          name: "guided_scene",
          note: "",
          instruction: "Fog.",
          post_instruction: "",
          image_style: "",
          first_messages: ["The bell rings."],
        },
        bubbles: true,
        composed: true,
      }),
    );
    await el.updateComplete;
    const rules = root.querySelectorAll(".rule");
    expect(rules).toHaveLength(1);
    expect(rules[0].querySelector<HTMLInputElement>(".rule-name input")!.value).toBe("guided_scene");
    expect(rules[0].querySelector(".scenario-body")).not.toBeNull();
    expect(root.querySelector("guided-scenario-form")).toBeNull();
  });

  it("rejects a guided scenario name that already exists", async () => {
    vi.spyOn(connections, "subscribe").mockReturnValue(() => {});
    vi.spyOn(connections, "load").mockResolvedValue([]);
    vi.spyOn(api.guided, "get").mockResolvedValue({
      catalog: { marker: "UR", macros: [], scopes: [] },
      scopes: [],
    });
    const el = document.createElement("universe-editor") as UniverseEditor;
    el.card = {
      ...card(),
      scenarios: [{ name: "existing", instruction: "Rain." }],
    };
    el.existing = true;
    el.editorKey = "test#guided-collision";
    document.body.appendChild(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    const block = scenarioBlock(root);
    [...block.querySelectorAll<HTMLButtonElement>(".block-head button")]
      .find((button) => button.textContent?.trim() === "G.Add")!
      .click();
    await el.updateComplete;
    const dialog = root.querySelector("guided-scenario-form") as HTMLElement;
    dialog.dispatchEvent(
      new CustomEvent("guided-scenario-add", {
        detail: { name: "existing", instruction: "Fog.", first_messages: ["The bell rings."] },
        bubbles: true,
        composed: true,
      }),
    );
    await el.updateComplete;
    expect(root.querySelectorAll(".rule")).toHaveLength(1);
    expect(root.querySelector("guided-scenario-form")).not.toBeNull();
  });

  it("caps the auto-grown instruction height", () => {
    expect(ruleTextHeight(0)).toEqual({ height: 0, scroll: false });
    expect(ruleTextHeight(58)).toEqual({ height: 60, scroll: false });
    expect(ruleTextHeight(RULE_TEXT_MAX_PX + 100)).toEqual({
      height: RULE_TEXT_MAX_PX,
      scroll: true,
    });
  });
});
