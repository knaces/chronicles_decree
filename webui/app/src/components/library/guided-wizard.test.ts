// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Connection, GuidedCardResult, UniverseCard, UniverseScenario } from "../../api/types";
import { api } from "../../api/client";
import { connections } from "../../state/connections";
import { guidedDrafts } from "../../state/guided-drafts";
import { GuidedWizard } from "./guided-wizard";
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

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function mount(): Promise<GuidedWizard> {
  vi.spyOn(connections, "subscribe").mockReturnValue(() => {});
  vi.spyOn(connections, "load").mockResolvedValue([chatConnection()]);
  vi.spyOn(api.guided, "card").mockImplementation(async (kind): Promise<GuidedCardResult> => {
    if (kind === "universe") return { kind, name: "Harbor", universe: universe() };
    if (kind === "scenario") return { kind, name: "low_tide", scenario: scenario() };
    return { kind, greetings: ["The bell rings."] };
  });
  vi.spyOn(api.universes, "list").mockResolvedValue({ universes: [] });
  vi.spyOn(api.universes, "save").mockImplementation(async (name, card) => ({
    ...card,
    name,
  }));
  const el = document.createElement("guided-wizard") as GuidedWizard;
  document.body.appendChild(el);
  await el.updateComplete;
  await tick();
  await el.updateComplete;
  return el;
}

function buttonByText(el: ParentNode, text: string): HTMLButtonElement {
  const button = [...el.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === text,
  );
  if (!(button instanceof HTMLButtonElement)) throw new Error(`button ${text} not found`);
  return button;
}

function textarea(el: ParentNode, index: number, value: string): void {
  const areas = el.querySelectorAll("textarea");
  const area = areas[index] as HTMLTextAreaElement | undefined;
  if (!area) throw new Error(`textarea ${index} not found`);
  area.value = value;
  area.dispatchEvent(new Event("input", { bubbles: true }));
}

async function acceptFirst(el: GuidedWizard): Promise<void> {
  await el.updateComplete;
  await tick();
  await el.updateComplete;
  const accept = el.shadowRoot!.querySelector<HTMLButtonElement>(
    ".request .actions .primary:not([disabled])",
  );
  if (!accept) throw new Error("accept button not found");
  accept.click();
  await el.updateComplete;
}

afterEach(() => {
  guidedDrafts.clear();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("guided-wizard", () => {
  it("renders a dual-panel workspace and saves the assembled universe", async () => {
    const el = await mount();
    const root = el.shadowRoot!;
    expect(root.querySelectorAll(".panel")).toHaveLength(4);
    expect(root.querySelector(".col .empty")).toBeTruthy();

    textarea(root, 0, "a fogbound harbor");
    buttonByText(root, "Generate shell").click();
    await acceptFirst(el);

    textarea(root, 1, "fogbound");
    buttonByText(root, "Generate scenario(s)").click();
    await acceptFirst(el);

    textarea(root, 2, "late arrival");
    buttonByText(root, "Generate greetings").click();
    await acceptFirst(el);

    const saved: UniverseCard[] = [];
    el.addEventListener("guided-saved", (event) =>
      saved.push((event as CustomEvent<UniverseCard>).detail),
    );
    buttonByText(root, "Save universe").click();
    await tick();
    await el.updateComplete;

    expect(saved).toHaveLength(1);
    expect(saved[0].name).toBe("Harbor");
    expect(saved[0].scenarios?.[0].name).toBe("low_tide");
    expect(saved[0].scenarios?.[0].first_messages).toEqual(["The bell rings."]);
  });

  it("accepts a completed draft while another request is still running", async () => {
    const el = await mount();
    const root = el.shadowRoot!;
    textarea(root, 0, "a fogbound harbor");
    buttonByText(root, "Generate shell").click();
    await acceptFirst(el);

    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const card = api.guided.card as unknown as ReturnType<typeof vi.fn>;
    card.mockImplementation(async (kind: string, brief: string) => {
      if (kind === "scenario" && brief === "slow") {
        await gate;
      }
      if (kind === "scenario") return { kind, scenario: scenario() };
      return { kind, greetings: ["The bell rings."] };
    });

    textarea(root, 1, "fast");
    buttonByText(root, "Generate scenario(s)").click();
    await acceptFirst(el);
    textarea(root, 1, "slow");
    buttonByText(root, "Generate scenario(s)").click();
    await tick();
    await el.updateComplete;

    expect(root.querySelectorAll(".scenario-row")).toHaveLength(1);
    expect(root.textContent).toContain("thinking");
    release?.();
    await tick();
    await el.updateComplete;
    expect(root.querySelectorAll(".request")).toHaveLength(3);
  });
});
