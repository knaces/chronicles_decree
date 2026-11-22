// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const storeMock = vi.hoisted(() => ({
  activeChatId: 7,
  chatInfo: { universe: "CYOA", scenario: "Fantasy" },
  context: null as unknown,
  refreshContext: vi.fn(async () => {}),
  subscribe: vi.fn(() => () => {}),
}));

vi.mock("../../state/store", () => ({ store: storeMock }));

import "./context-inspector";
import type { ContextInspector } from "./context-inspector";

const payload = {
  blocks: [
    { section: "static", source: "card-instruction", name: "core_rules", role: "system", tokens: 12, text: "Narrate vividly." },
    { section: "scroll", source: "summary-head", name: "summary", role: "system", tokens: 40, text: "LOC: lab" },
    { section: "scroll", source: "chat-turn", role: "user", turn_id: 3, member: 0, tokens: 25, text: "history", compressed: true },
    { section: "volatile", source: "chat-turn", role: "assistant", turn_id: 9, member: null as unknown, tokens: 30, text: "latest" },
  ],
  total_tokens: 107,
  max_window: 40000,
  rebuild_turns: 16,
  turns_since_rebuild: 4,
};

async function mount() {
  const el = document.createElement("context-inspector") as ContextInspector;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

beforeEach(() => {
  document.body.innerHTML = "";
  storeMock.context = null;
  storeMock.refreshContext.mockClear();
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("context inspector", () => {
  it("renders budget metrics and section groups with compressed and summary markers", async () => {
    storeMock.context = payload;
    const el = await mount();
    let text = el.shadowRoot!.textContent ?? "";
    expect(text).toContain("107 / 40k tokens");
    expect(text).toContain("rebuild in 12 turn(s) of 16");
    expect(text).toContain("compressed turns: 1");
    expect(text).toContain("summary head: 40 tokens");

    (el as unknown as { _tab: string })._tab = "static";
    await el.updateComplete;
    text = el.shadowRoot!.textContent ?? "";
    expect(text).toContain("static");
    expect(text).toContain("scroll");
    expect(text).toContain("compressed");
    expect(text).toContain("turn 3");
    // No data for transient -> no transient group on any tab.
    expect(text).not.toContain("transient");

    (el as unknown as { _tab: string })._tab = "volatile";
    await el.updateComplete;
    text = el.shadowRoot!.textContent ?? "";
    expect(text).toContain("volatile");
    expect(text).toContain("latest");
  });

  it("pulls a context when none is cached", async () => {
    const el = await mount();
    expect(storeMock.refreshContext).toHaveBeenCalled();
    (el as unknown as { _tab: string })._tab = "static";
    await el.updateComplete;
    const text = el.shadowRoot!.textContent ?? "";
    expect(text).toContain("No context yet");
  });

  it("emits close and pop-out events", async () => {
    storeMock.context = payload;
    const el = await mount();
    const closes: number[] = [];
    const pops: number[] = [];
    el.addEventListener("close", () => closes.push(1));
    el.addEventListener("open-context-window", () => pops.push(1));
    const buttons = [...el.shadowRoot!.querySelectorAll("button")];
    buttons.find((b) => b.textContent?.trim() === "close")?.click();
    buttons.find((b) => b.textContent?.trim() === "pop out")?.click();
    expect(closes.length).toBe(1);
    expect(pops.length).toBe(1);
  });
});
