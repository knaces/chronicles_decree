// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  Connection,
  GuidedCardResult,
  UniverseCard,
  UniverseScenario,
} from "../../api/types";
import { api } from "../../api/client";
import { connections } from "../../state/connections";
import { GuidedWizard } from "./guided-wizard";
import type { GuidedUniverseStep } from "./guided-universe-step";
import type { GuidedScenarioStep } from "./guided-scenario-step";
import type { GuidedGreetingStep } from "./guided-greeting-step";
import "./guided-wizard";

function chatConnection(): Connection {
  return {
    id: 9,
    name: "Guided chat",
    api_id: 1,
    type: "chat",
    config: { model: "mock" },
  } as Connection;
}

function universe(): UniverseCard {
  return {
    name: "Harbor",
    instructions: [{ name: "core", instructions: "Keep the harbor moving." }],
    post_instructions: [{ name: "guard", instructions: "End on a hook." }],
  };
}

function scenario(): UniverseScenario {
  return { name: "low_tide", instruction: "Fog." };
}

function body<T>(el: GuidedWizard, tag: string): T {
  return el.shadowRoot!.querySelector(tag) as T;
}

function primary(el: HTMLElement): HTMLButtonElement {
  return el.shadowRoot!.querySelector<HTMLButtonElement>(".primary")!;
}

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function mount(): Promise<GuidedWizard> {
  vi.spyOn(connections, "subscribe").mockReturnValue(() => {});
  vi.spyOn(connections, "load").mockResolvedValue([chatConnection()]);
  vi.spyOn(api.guided, "get").mockResolvedValue({
    catalog: { marker: "UR", macros: [], scopes: [] },
    scopes: [],
  });
  vi.spyOn(api.guided, "preview").mockResolvedValue({
    tokens: 100,
    encoding: "cl100k_base",
    context_size: 32000,
    sections: [],
  });
  vi.spyOn(api.guided, "card").mockImplementation(async (kind) => {
    if (kind === "universe") return { kind, name: "Harbor", universe: universe() };
    if (kind === "scenario") return { kind, name: "low_tide", scenario: scenario() };
    return { kind, greetings: ["The bell rings."] };
  });
  const el = document.createElement("guided-wizard") as GuidedWizard;
  document.body.appendChild(el);
  await el.updateComplete;
  await tick();
  await el.updateComplete;
  return el;
}

async function generateUniverse(el: GuidedWizard): Promise<void> {
  const step = body<GuidedUniverseStep>(el, "guided-universe-step");
  await step.updateComplete;
  const textarea = step.shadowRoot!.querySelector("textarea") as HTMLTextAreaElement;
  textarea.value = "a fogbound harbor";
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
  await step.updateComplete;
  primary(step).click();
  await tick();
  await step.updateComplete;
  primary(step).click();
  await tick();
  await el.updateComplete;
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("guided-wizard", () => {
  it("assembles universe, scenario, and greeting and emits the card", async () => {
    const el = await mount();
    await generateUniverse(el);
    expect(body<GuidedScenarioStep>(el, "guided-scenario-step")).not.toBeNull();

    const scenarioStep = body<GuidedScenarioStep>(el, "guided-scenario-step");
    await scenarioStep.updateComplete;
    const textarea = scenarioStep.shadowRoot!.querySelector("textarea") as HTMLTextAreaElement;
    textarea.value = "fogbound";
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    await scenarioStep.updateComplete;
    primary(scenarioStep).click();
    await tick();
    await scenarioStep.updateComplete;
    primary(scenarioStep).click();
    await tick();
    await el.updateComplete;
    (el.shadowRoot!.querySelector(".foot .primary") as HTMLButtonElement).click();
    await el.updateComplete;

    const greetingStep = body<GuidedGreetingStep>(el, "guided-greeting-step");
    await greetingStep.updateComplete;
    primary(greetingStep).click();
    await tick();
    await greetingStep.updateComplete;
    primary(greetingStep).click();
    await tick();
    await el.updateComplete;
    (el.shadowRoot!.querySelector(".foot .primary") as HTMLButtonElement).click();
    await el.updateComplete;

    const results: GuidedCardResult[] = [];
    el.addEventListener("guided-generated", (e) =>
      results.push((e as CustomEvent<GuidedCardResult>).detail),
    );
    (el.shadowRoot!.querySelector(".foot .primary") as HTMLButtonElement).click();
    expect(results).toHaveLength(1);
    expect(results[0].universe?.scenarios?.[0].name).toBe("low_tide");
    expect(results[0].universe?.scenarios?.[0].first_messages).toEqual(["The bell rings."]);
  });

  it("allows skipping scenarios and greetings", async () => {
    const el = await mount();
    await generateUniverse(el);
    (el.shadowRoot!.querySelector(".foot .primary") as HTMLButtonElement).click();
    await el.updateComplete;
    (el.shadowRoot!.querySelector(".foot .primary") as HTMLButtonElement).click();
    await el.updateComplete;

    const results: GuidedCardResult[] = [];
    el.addEventListener("guided-generated", (e) =>
      results.push((e as CustomEvent<GuidedCardResult>).detail),
    );
    (el.shadowRoot!.querySelector(".foot .primary") as HTMLButtonElement).click();
    expect(results).toHaveLength(1);
    expect(results[0].universe?.scenarios).toEqual([]);
  });
});
