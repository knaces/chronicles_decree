// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  GuidedPreview,
  GuidedScopeGuide,
  GuidedView,
  UniverseCard,
  UniverseScenario,
} from "../../api/types";
import { api } from "../../api/client";
import type { GuidedGreetingStep } from "./guided-greeting-step";
import type { GuidedScenarioStep } from "./guided-scenario-step";
import type { GuidedUniverseStep } from "./guided-universe-step";
import "./guided-universe-step";
import "./guided-scenario-step";
import "./guided-greeting-step";

const GUIDE_TEMPLATE = "profile template";
const GUIDE_SCHEMA = "profile schema";

function view(scopes: GuidedScopeGuide[]): GuidedView {
  return {
    catalog: { marker: "UR", macros: [], scopes: [] },
    scopes,
  };
}

function scope(kind: GuidedScopeGuide["kind"]): GuidedScopeGuide {
  return { kind, template: GUIDE_TEMPLATE, schema: GUIDE_SCHEMA, custom: false };
}

function preview(overrides: Partial<GuidedPreview> = {}): GuidedPreview {
  return {
    tokens: 100,
    encoding: "cl100k_base",
    context_size: 32000,
    output_cap: 1000,
    sections: [],
    ...overrides,
  };
}

function card(): UniverseCard {
  return {
    name: "Harbor",
    instructions: [{ name: "core", instructions: "Keep the harbor moving." }],
    post_instructions: [{ name: "guard", instructions: "End on a hook." }],
  };
}

function scenario(name = "low_tide"): UniverseScenario {
  return { name, instruction: "Fog." };
}

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function settle(el: HTMLElement): Promise<void> {
  await (el as GuidedUniverseStep).updateComplete;
  await tick();
  await (el as GuidedUniverseStep).updateComplete;
}

async function waitForDebounce(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 400));
}

function typeInto(textarea: HTMLTextAreaElement, value: string): void {
  textarea.value = value;
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

function textareas(el: HTMLElement): HTMLTextAreaElement[] {
  return Array.from(el.shadowRoot!.querySelectorAll("textarea"));
}

function primary(el: HTMLElement): HTMLButtonElement {
  return el.shadowRoot!.querySelector<HTMLButtonElement>(".actions .primary")!;
}

async function mountUniverse(getView = view([scope("universe")])): Promise<GuidedUniverseStep> {
  vi.spyOn(api.guided, "get").mockResolvedValue(getView);
  const el = document.createElement("guided-universe-step") as GuidedUniverseStep;
  el.connectionId = 9;
  document.body.appendChild(el);
  await settle(el);
  return el;
}

async function mountScenario(cardValue: UniverseCard | null): Promise<GuidedScenarioStep> {
  vi.spyOn(api.guided, "get").mockResolvedValue(view([scope("scenario")]));
  const el = document.createElement("guided-scenario-step") as GuidedScenarioStep;
  el.connectionId = 9;
  el.card = cardValue;
  document.body.appendChild(el);
  await settle(el);
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("guided step contract", () => {
  it("prefills the guide from the profile and sends overrides only when edited", async () => {
    const previews = vi
      .spyOn(api.guided, "preview")
      .mockResolvedValue(preview());
    const el = await mountUniverse();
    const [briefField, templateField, schemaField] = textareas(el);
    expect(templateField.value).toBe(GUIDE_TEMPLATE);
    expect(schemaField.value).toBe(GUIDE_SCHEMA);

    typeInto(briefField, "a fogbound harbor");
    await waitForDebounce();

    expect(previews).toHaveBeenCalled();
    const baseline = previews.mock.lastCall![0];
    expect(baseline).toMatchObject({ kind: "universe", input: "a fogbound harbor" });
    expect(baseline).not.toHaveProperty("template");
    expect(baseline).not.toHaveProperty("schema");

    typeInto(templateField, "edited template");
    await waitForDebounce();

    const edited = previews.mock.lastCall![0];
    expect(edited.template).toBe("edited template");
    expect(edited).not.toHaveProperty("schema");

    const revert = el.shadowRoot!.querySelector<HTMLButtonElement>(".prompt button")!;
    revert.click();
    await waitForDebounce();

    const reverted = previews.mock.lastCall![0];
    expect(reverted).not.toHaveProperty("template");
    expect(reverted).not.toHaveProperty("schema");
  });

  it("ignores a stale preview response", async () => {
    const resolvers: Array<(value: GuidedPreview) => void> = [];
    vi.spyOn(api.guided, "preview").mockImplementation(
      () => new Promise((resolve) => resolvers.push(resolve)),
    );
    const el = await mountUniverse();
    const [briefField] = textareas(el);

    typeInto(briefField, "first");
    await waitForDebounce();
    expect(resolvers).toHaveLength(1);

    typeInto(briefField, "second");
    await waitForDebounce();
    expect(resolvers).toHaveLength(2);

    resolvers[1](preview({ tokens: 200 }));
    await tick();
    expect(el._tokens).toBe(200);

    resolvers[0](preview({ tokens: 100 }));
    await tick();
    expect(el._tokens).toBe(200);
  });

  it("renders the server-owned fit text and gates generation", async () => {
    const previews = vi
      .spyOn(api.guided, "preview")
      .mockResolvedValue(preview({ tokens: 31000, context_size: 32000, output_cap: 2048 }));
    const el = await mountUniverse();
    const [briefField] = textareas(el);

    typeInto(briefField, "a fogbound harbor");
    await waitForDebounce();
    await el.updateComplete;
    expect(previews).toHaveBeenCalled();

    const warning = el.shadowRoot!.querySelector(".payload .warn")!;
    expect(warning.textContent).toContain("2,048 output");
    expect(primary(el).disabled).toBe(true);
  });

  it("shows the generation error on the brief step and retries", async () => {
    vi.spyOn(api.guided, "preview").mockResolvedValue(preview());
    const generate = vi
      .spyOn(api.guided, "card")
      .mockRejectedValueOnce(new Error("provider down"))
      .mockResolvedValueOnce({ kind: "universe", name: "Harbor", universe: card() });
    const el = await mountUniverse();
    const [briefField] = textareas(el);

    typeInto(briefField, "a fogbound harbor");
    await el.updateComplete;
    primary(el).click();
    await settle(el);
    expect(el.shadowRoot!.querySelector(".error")!.textContent).toContain("provider down");
    expect(el._step).toBe("brief");

    primary(el).click();
    await settle(el);
    expect(el._step).toBe("review");
    expect(el.shadowRoot!.querySelector(".summary h2")!.textContent).toContain("Harbor");
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it("returns to the brief step with cleared state", async () => {
    vi.spyOn(api.guided, "preview").mockResolvedValue(preview());
    vi.spyOn(api.guided, "card").mockResolvedValue({
      kind: "universe",
      name: "Harbor",
      universe: card(),
    });
    const el = await mountUniverse();
    const [briefField] = textareas(el);

    typeInto(briefField, "a fogbound harbor");
    await el.updateComplete;
    primary(el).click();
    await settle(el);
    expect(el._step).toBe("review");

    const back = el.shadowRoot!.querySelector<HTMLButtonElement>(".actions button")!;
    back.click();
    await el.updateComplete;
    expect(el._step).toBe("brief");
    expect(el._error).toBe("");
    expect(textareas(el)[0].value).toBe("a fogbound harbor");
  });

  it("keeps the greeting step requestable without a brief", async () => {
    const previews = vi.spyOn(api.guided, "preview").mockResolvedValue(preview());
    vi.spyOn(api.guided, "get").mockResolvedValue(view([scope("greeting")]));
    const el = document.createElement("guided-greeting-step") as GuidedGreetingStep;
    el.connectionId = 9;
    el.scenario = scenario();
    document.body.appendChild(el);
    await settle(el);

    await waitForDebounce();
    expect(previews).toHaveBeenCalled();
    expect(previews.mock.lastCall![0]).toMatchObject({ kind: "greeting", input: "" });
  });
});

describe("guided step markup", () => {
  it("scenario: renders the brief references and the optional count", async () => {
    const el = await mountScenario({
      ...card(),
      lorebook: { harbor: { description: "Fog." } },
      characters: [{ name: "Mira" } as never],
      scenarios: [scenario()],
    });
    expect(el.shadowRoot!.querySelector(".lead")!.textContent).toContain("single-select");
    expect(el.shadowRoot!.querySelectorAll("ui-toggle")).toHaveLength(2);
    expect(el.shadowRoot!.querySelector('input[type="number"]')).toBeNull();

    el.showCount = true;
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector('input[type="number"]')).not.toBeNull();
  });

  it("scenario: renders the review draft through scenario-fields", async () => {
    const el = await mountScenario(card());
    el.value = scenario();
    await settle(el);
    expect(el._step).toBe("review");
    const fields = el.shadowRoot!.querySelector("scenario-fields");
    expect(fields).not.toBeNull();
    expect(fields!.hasAttribute("hide-greetings")).toBe(true);
    expect(fields!.hasAttribute("hide-scope")).toBe(true);
  });

  it("greeting: renders existing greetings as angles to avoid", async () => {
    vi.spyOn(api.guided, "get").mockResolvedValue(view([scope("greeting")]));
    const el = document.createElement("guided-greeting-step") as GuidedGreetingStep;
    el.scenario = { ...scenario(), first_messages: ["One.", "Two."] };
    document.body.appendChild(el);
    await settle(el);
    expect(el.shadowRoot!.querySelector(".refs .hint")!.textContent).toContain("2");
    expect(el.shadowRoot!.querySelector("textarea")!.placeholder).toContain("Late-night");
  });
});
