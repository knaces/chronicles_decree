// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Connection, UniverseCard, UniverseScenario } from "../../api/types";
import { api } from "../../api/client";
import { connections } from "../../state/connections";
import { GuidedScenarioForm } from "./guided-scenario-form";
import "./guided-scenario-form";

function chatConnection(): Connection {
  return {
    id: 7,
    name: "Guided chat",
    api_id: 1,
    type: "chat",
    config: { model: "mock" },
  } as Connection;
}

function card(): UniverseCard {
  return {
    name: "Harbor",
    instructions: [{ name: "core", instructions: "Keep the harbor moving." }],
    post_instructions: [],
    scenarios: [
      { name: "low_tide", instruction: "Fog.", first_messages: ["The bell rings."] },
      { name: "high_tide", instruction: "Storm.", first_messages: ["The dock shakes."] },
    ],
    lorebook: { bell: { description: "The bell rings before storms." } },
    characters: [
      {
        key: "mira",
        name: "Mira",
        description: { content: "The harbor pilot." },
        notes: { content: "Checks the tide." },
      },
    ],
  };
}

function draft(): UniverseScenario {
  return {
    name: "fogbound_arrival",
    note: "a quiet arrival",
    instruction: "Fog crawls over the pier.",
    post_instruction: "End on the bell.",
    image_style: "",
    first_messages: ["The bell rings."],
  };
}

async function mount(): Promise<GuidedScenarioForm> {
  vi.spyOn(api.guided, "get").mockResolvedValue({
    catalog: { marker: "UR", macros: [], scopes: [] },
    scopes: [],
  });
  const el = document.createElement("guided-scenario-form") as GuidedScenarioForm;
  el.card = card();
  document.body.appendChild(el);
  await el.updateComplete;
  await new Promise((resolve) => setTimeout(resolve, 0));
  await el.updateComplete;
  return el;
}

function generateButton(el: GuidedScenarioForm): HTMLButtonElement {
  return [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>(".actions button")].find(
    (button) => button.textContent?.trim() === "Generate" || button.textContent?.trim() === "Drafting…",
  )!;
}

function actionButton(el: GuidedScenarioForm, label: string): HTMLButtonElement {
  const found = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>(".actions button")].find(
    (button) => button.textContent?.trim() === label,
  );
  if (!found) throw new Error(`button ${label} not found`);
  return found;
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("guided-scenario-form", () => {
  it("sends the selected references and adds the reviewed scenario", async () => {
    vi.spyOn(connections, "subscribe").mockReturnValue(() => {});
    vi.spyOn(connections, "load").mockResolvedValue([chatConnection()]);
    const preview = vi.spyOn(api.guided, "preview").mockResolvedValue({
      tokens: 1234,
      encoding: "cl100k_base",
      context_size: 32000,
      sections: [],
    });
    const cardCall = vi.spyOn(api.guided, "card").mockResolvedValue({
      kind: "scenario",
      name: "fogbound_arrival",
      scenario: draft(),
    });

    const el = await mount();
    const textarea = el.shadowRoot!.querySelector("textarea") as HTMLTextAreaElement;
    textarea.value = "a fogbound arrival";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    await el.updateComplete;
    await new Promise((resolve) => setTimeout(resolve, 420));
    await el.updateComplete;
    expect(preview).toHaveBeenCalled();
    expect(el.shadowRoot!.querySelector(".payload")!.textContent).toContain("1,234");

    generateButton(el).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await el.updateComplete;

    expect(cardCall).toHaveBeenCalledTimes(1);
    const [kind, brief, connectionId, options] = cardCall.mock.calls[0];
    expect(kind).toBe("scenario");
    expect(brief).toBe("a fogbound arrival");
    expect(connectionId).toBe(7);
    if (!options?.scenario) throw new Error("scenario source was not sent");
    const source = options.scenario;
    expect(source.lore).toEqual(card().lorebook);
    expect(source.characters).toHaveLength(1);
    expect(source.examples).toHaveLength(2);
    expect(source.taken_names).toEqual(["core", "low_tide", "high_tide"]);
    expect(el.shadowRoot!.querySelector("scenario-fields")).not.toBeNull();

    const added: UniverseScenario[] = [];
    el.addEventListener("guided-scenario-add", (e) => added.push((e as CustomEvent<UniverseScenario>).detail));
    actionButton(el, "Add scenario").click();
    expect(added).toHaveLength(1);
    expect(added[0].name).toBe("fogbound_arrival");
    expect(added[0].first_messages).toEqual(["The bell rings."]);
  });

  it("goes back to the brief with input and settings preserved", async () => {
    vi.spyOn(connections, "subscribe").mockReturnValue(() => {});
    vi.spyOn(connections, "load").mockResolvedValue([chatConnection()]);
    vi.spyOn(api.guided, "preview").mockResolvedValue({
      tokens: 100,
      encoding: "cl100k_base",
      context_size: 32000,
      sections: [],
    });
    const cardCall = vi.spyOn(api.guided, "card").mockResolvedValue({
      kind: "scenario",
      name: "fogbound_arrival",
      scenario: draft(),
    });

    const el = await mount();
    const textarea = el.shadowRoot!.querySelector("textarea") as HTMLTextAreaElement;
    textarea.value = "a fogbound arrival";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    await el.updateComplete;
    generateButton(el).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector("scenario-fields")).not.toBeNull();

    actionButton(el, "Back").click();
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector("scenario-fields")).toBeNull();
    const again = el.shadowRoot!.querySelector("textarea") as HTMLTextAreaElement;
    expect(again.value).toBe("a fogbound arrival");
    expect(el.shadowRoot!.querySelector("select")).not.toBeNull();

    generateButton(el).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await el.updateComplete;
    expect(cardCall).toHaveBeenCalledTimes(2);
  });

  it("closes from the top-right X but ignores an outside click", async () => {
    vi.spyOn(connections, "subscribe").mockReturnValue(() => {});
    vi.spyOn(connections, "load").mockResolvedValue([chatConnection()]);
    const el = await mount();
    let closed = 0;
    el.addEventListener("guided-close", () => closed++);
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(closed).toBe(0);
    const close = el.shadowRoot!.querySelector(".close") as HTMLButtonElement;
    expect(close.getAttribute("aria-label")).toBe("Close guided scenario");
    close.click();
    expect(closed).toBe(1);
  });

  it("closes on Escape", async () => {
    vi.spyOn(connections, "subscribe").mockReturnValue(() => {});
    vi.spyOn(connections, "load").mockResolvedValue([chatConnection()]);
    const el = await mount();
    let closed = 0;
    el.addEventListener("guided-close", () => closed++);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(closed).toBe(1);
  });

  it("disables Generate without a chat connection", async () => {
    vi.spyOn(connections, "subscribe").mockReturnValue(() => {});
    vi.spyOn(connections, "load").mockResolvedValue([]);
    const el = await mount();
    const textarea = el.shadowRoot!.querySelector("textarea") as HTMLTextAreaElement;
    textarea.value = "a fogbound arrival";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    await el.updateComplete;
    expect(generateButton(el).disabled).toBe(true);
  });

  it("drops lore from the payload when the toggle is off", async () => {
    vi.spyOn(connections, "subscribe").mockReturnValue(() => {});
    vi.spyOn(connections, "load").mockResolvedValue([chatConnection()]);
    vi.spyOn(api.guided, "preview").mockResolvedValue({
      tokens: 100,
      encoding: "cl100k_base",
      context_size: 32000,
      sections: [],
    });
    const cardCall = vi.spyOn(api.guided, "card").mockResolvedValue({
      kind: "scenario",
      name: "fogbound_arrival",
      scenario: draft(),
    });

    const el = await mount();
    const toggles = [...el.shadowRoot!.querySelectorAll("ui-toggle")] as HTMLElement[];
    toggles[0].dispatchEvent(new CustomEvent("change", { detail: false }));
    const textarea = el.shadowRoot!.querySelector("textarea") as HTMLTextAreaElement;
    textarea.value = "a fogbound arrival";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    await el.updateComplete;
    generateButton(el).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await el.updateComplete;
    expect(cardCall.mock.calls[0][3]?.scenario?.lore).toBeUndefined();
  });
});
