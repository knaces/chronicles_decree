// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Connection, UniverseCard, UniverseScenario } from "../../api/types";
import { api } from "../../api/client";
import { connections } from "../../state/connections";
import { GuidedGreetingForm } from "./guided-greeting-form";
import type { GuidedGreetingStep } from "./guided-greeting-step";
import "./guided-greeting-form";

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
    scenarios: [{ name: "low_tide", instruction: "Fog.", first_messages: ["The bell rings."] }],
    lorebook: { bell: { description: "The bell rings before storms." } },
  };
}

function scenario(): UniverseScenario {
  return {
    name: "low_tide",
    instruction: "Fog crawls over the pier.",
    first_messages: ["The bell rings."],
  };
}

function step(el: GuidedGreetingForm): GuidedGreetingStep {
  return el.shadowRoot!.querySelector("guided-greeting-step") as GuidedGreetingStep;
}

function primary(el: GuidedGreetingForm): HTMLButtonElement {
  return step(el).shadowRoot!.querySelector<HTMLButtonElement>(".primary")!;
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("guided-greeting-form", () => {
  it("drafts a greeting set through the shared step and emits the edited list", async () => {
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
    const call = vi.spyOn(api.guided, "card").mockResolvedValue({
      kind: "greeting",
      greetings: ["The bell rings.", "The lamp is out."],
    });

    const el = document.createElement("guided-greeting-form") as GuidedGreetingForm;
    el.card = card();
    el.scenario = scenario();
    document.body.appendChild(el);
    await el.updateComplete;
    await new Promise((resolve) => setTimeout(resolve, 0));
    await step(el).updateComplete;

    primary(el).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await step(el).updateComplete;

    expect(call).toHaveBeenCalledTimes(1);
    const [_kind, _brief, connectionId, body] = call.mock.calls[0];
    expect(connectionId).toBe(7);
    expect(body?.greeting?.scenario.name).toBe("low_tide");
    expect(body?.greeting?.existing).toEqual(["The bell rings."]);

    const boxes = [...step(el).shadowRoot!.querySelectorAll<HTMLTextAreaElement>(".greetings textarea")];
    expect(boxes).toHaveLength(2);
    boxes[1].value = "The lamp is out upstairs.";
    boxes[1].dispatchEvent(new Event("input", { bubbles: true }));
    await step(el).updateComplete;

    const used: string[][] = [];
    el.addEventListener("guided-greetings", (e) => used.push((e as CustomEvent<string[]>).detail));
    primary(el).click();
    expect(used).toEqual([["The bell rings.", "The lamp is out upstairs."]]);
  });
});
