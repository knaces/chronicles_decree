// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Connection, UniverseCard, UniverseScenario } from "../../api/types";
import { api } from "../../api/client";
import { connections } from "../../state/connections";
import { GuidedScenarioForm } from "./guided-scenario-form";
import type { GuidedScenarioStep } from "./guided-scenario-step";
import type { GuidedGreetingStep } from "./guided-greeting-step";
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

function scenario(): UniverseScenario {
  return { name: "fogbound_arrival", instruction: "Fog crawls over the pier." };
}

function shell(el: GuidedScenarioForm): HTMLElement {
  return el.shadowRoot!.querySelector("ui-dialog") as HTMLElement;
}

function scenarioStep(el: GuidedScenarioForm): GuidedScenarioStep {
  return el.shadowRoot!.querySelector("guided-scenario-step") as GuidedScenarioStep;
}

function greetingStep(el: GuidedScenarioForm): GuidedGreetingStep {
  return el.shadowRoot!.querySelector("guided-greeting-step") as GuidedGreetingStep;
}

function primary(step: GuidedScenarioStep | GuidedGreetingStep): HTMLButtonElement {
  return step.shadowRoot!.querySelector<HTMLButtonElement>(".primary")!;
}

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function mount(list: Connection[] = [chatConnection()]): Promise<GuidedScenarioForm> {
  vi.spyOn(connections, "subscribe").mockReturnValue(() => {});
  vi.spyOn(connections, "load").mockResolvedValue(list);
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
  const el = document.createElement("guided-scenario-form") as GuidedScenarioForm;
  el.card = card();
  document.body.appendChild(el);
  await el.updateComplete;
  await tick();
  await el.updateComplete;
  await scenarioStep(el)?.updateComplete;
  return el;
}

async function enterScenarioBrief(el: GuidedScenarioForm, brief = "a fogbound arrival"): Promise<void> {
  const step = scenarioStep(el);
  await step.updateComplete;
  const textarea = step.shadowRoot!.querySelector("textarea") as HTMLTextAreaElement;
  textarea.value = brief;
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
  await step.updateComplete;
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("guided-scenario-form", () => {
  it("runs scenario -> greetings and emits the scenario", async () => {
    const call = vi.spyOn(api.guided, "card").mockImplementation(async (kind) => {
      if (kind === "scenario") {
        return { kind: "scenario", name: "fogbound_arrival", scenario: scenario() };
      }
      return { kind: "greeting", greetings: ["The bell rings.", "The lamp is out."] };
    });

    const el = await mount();
    await enterScenarioBrief(el);
    primary(scenarioStep(el)).click();
    await tick();
    await scenarioStep(el).updateComplete;

    expect(call).toHaveBeenCalledTimes(1);
    const [_kind, _brief, connectionId, body] = call.mock.calls[0];
    expect(connectionId).toBe(7);
    expect(body?.scenario?.lore).toEqual(card().lorebook);
    expect(body?.scenario?.characters).toHaveLength(1);
    expect(body?.scenario?.examples).toHaveLength(2);
    expect(body?.scenario?.taken_names).toEqual(["core", "low_tide", "high_tide"]);

    primary(scenarioStep(el)).click();
    await tick();
    await el.updateComplete;
    await greetingStep(el).updateComplete;
    expect(greetingStep(el)).not.toBeNull();

    primary(greetingStep(el)).click();
    await tick();
    await greetingStep(el).updateComplete;

    const added: UniverseScenario[] = [];
    el.addEventListener("guided-scenario-add", (e) =>
      added.push((e as CustomEvent<UniverseScenario>).detail),
    );
    primary(greetingStep(el)).click();
    expect(added).toHaveLength(1);
    expect(added[0].name).toBe("fogbound_arrival");
    expect(added[0].first_messages).toEqual(["The bell rings.", "The lamp is out."]);
  });

  it("allows saving a scenario with no greetings", async () => {
    vi.spyOn(api.guided, "card").mockResolvedValue({
      kind: "scenario",
      name: "fogbound_arrival",
      scenario: scenario(),
    });
    const el = await mount();
    await enterScenarioBrief(el);
    primary(scenarioStep(el)).click();
    await tick();
    await scenarioStep(el).updateComplete;
    primary(scenarioStep(el)).click();
    await tick();
    await el.updateComplete;

    const added: UniverseScenario[] = [];
    el.addEventListener("guided-scenario-add", (e) =>
      added.push((e as CustomEvent<UniverseScenario>).detail),
    );
    (el.shadowRoot!.querySelector(".footer .primary") as HTMLButtonElement).click();
    expect(added).toHaveLength(1);
    expect(added[0].first_messages).toEqual([]);
  });

  it("closes from the dialog X, ignores the backdrop, and disables generate without a connection", async () => {
    const el = await mount();
    let closed = 0;
    el.addEventListener("guided-close", () => closed++);
    (shell(el).shadowRoot!.querySelector(".backdrop") as HTMLElement).click();
    expect(closed).toBe(0);
    (shell(el).shadowRoot!.querySelector(".close") as HTMLButtonElement).click();
    expect(closed).toBe(1);

    const empty = await mount([]);
    await enterScenarioBrief(empty);
    expect(primary(scenarioStep(empty)).disabled).toBe(true);
  });
});
