// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Connection, GuidedCardResult, UniverseCard } from "../../api/types";
import { api } from "../../api/client";
import { connections } from "../../state/connections";
import { GuidedChain } from "./guided-chain";
import "./guided-chain";

function chatConnection(): Connection {
  return {
    id: 9,
    name: "Guided chat",
    api_id: 1,
    type: "chat",
    config: { model: "mock" },
  } as Connection;
}

function result(kind: string): GuidedCardResult {
  if (kind === "universe") {
    return {
      kind: "universe",
      name: "Harbor",
      universe: {
        name: "Harbor",
        instructions: [{ name: "core", instructions: "Keep the harbor moving." }],
        post_instructions: [{ name: "guard", instructions: "End on a hook." }],
      },
    };
  }
  if (kind === "scenario") {
    return {
      kind: "scenario",
      name: "low_tide",
      scenario: { name: "low_tide", instruction: "Fog crawls over the pier." },
    };
  }
  return { kind: "greeting", greetings: ["The bell rings.", "The lamp is out."] };
}

async function mount(): Promise<GuidedChain> {
  vi.spyOn(connections, "subscribe").mockReturnValue(() => {});
  vi.spyOn(connections, "load").mockResolvedValue([chatConnection()]);
  vi.spyOn(api.guided, "get").mockResolvedValue({
    catalog: { marker: "UR", macros: [], scopes: [] },
    scopes: [
      { kind: "universe", template: "U {{universe_schema}} {{IF UR:x}}", schema: "{}", custom: false },
      { kind: "scenario", template: "S {{scenario_schema}} {{IF UR:x}}", schema: "{}", custom: false },
      { kind: "greeting", template: "G {{greeting_schema}} {{IF UR:x}}", schema: "{}", custom: false },
    ],
  });
  vi.spyOn(api.guided, "card").mockImplementation(async (kind) => result(kind));
  const el = document.createElement("guided-chain") as GuidedChain;
  document.body.appendChild(el);
  await el.updateComplete;
  await new Promise((resolve) => setTimeout(resolve, 0));
  await el.updateComplete;
  return el;
}

function button(el: GuidedChain, label: string): HTMLButtonElement {
  const found = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent?.trim() === label,
  );
  if (!found) throw new Error(`button ${label} not found`);
  return found;
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("guided-chain", () => {
  it("drafts a shell, parallel scenarios, greetings, and emits the card", async () => {
    const el = await mount();
    const brief = el.shadowRoot!.querySelector("textarea") as HTMLTextAreaElement;
    brief.value = "a fogbound harbor";
    brief.dispatchEvent(new Event("input", { bubbles: true }));
    await el.updateComplete;

    button(el, "Generate shell").click();
    await settle();
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector(".detail-body")!.textContent).toContain("Harbor");

    button(el, "Generate").click();
    await settle();
    await el.updateComplete;
    const rows = [...el.shadowRoot!.querySelectorAll(".scenario-row .name")].map(
      (node) => node.textContent ?? "",
    );
    expect(rows.join(" ")).toContain("low_tide");

    [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>("button")]
      .find((item) => item.textContent?.trim() === "Draft greetings")!
      .click();
    await settle();
    await el.updateComplete;
    expect(el.shadowRoot!.textContent).toContain("Use these greetings");
    button(el, "Use these greetings").click();
    await el.updateComplete;

    const cards: UniverseCard[] = [];
    el.addEventListener("guided-result", (e) => cards.push((e as CustomEvent<UniverseCard>).detail));
    button(el, "Use draft").click();
    expect(cards).toHaveLength(1);
    expect(cards[0].name).toBe("Harbor");
    expect(cards[0].scenarios?.[0].name).toBe("low_tide");
    expect(cards[0].scenarios?.[0].first_messages).toEqual([
      "The bell rings.",
      "The lamp is out.",
    ]);
  });
});
