import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatTurn } from "../api/types";

vi.mock("../state/store", () => {
  const store = {
    activeChatId: 1 as number | null,
    turns: [] as ChatTurn[],
    images: [],
    turnsHasMore: true,
    focusedTurnId: null as number | null,
    chatInfo: { turns: 150 } as Record<string, unknown>,
    drafts: {},
    groups: [],
    generation: { streaming: false, buffer: "", error: "" },
    subscribe: vi.fn(() => () => {}),
    memberName: vi.fn(() => "You"),
  };
  return { store };
});

import "./chat-history";
import type { ChatHistory } from "./chat-history";
import { store } from "../state/store";

function turns(count: number): ChatTurn[] {
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    ts: 0,
    role: "user",
    member: 0,
    text: `turn ${i + 1}`,
    position: (i + 1) * 1000,
    origin: "",
    compressed: false,
  })) as ChatTurn[];
}

async function mount() {
  const el = document.createElement("chat-history") as ChatHistory;
  document.body.appendChild(el);
  await el.updateComplete;
  const scroller = el.shadowRoot!.querySelector("virtual-scroller") as HTMLElement & {
    updateComplete: Promise<unknown>;
  };
  await scroller.updateComplete;
  return { el, scroller };
}

beforeEach(() => {
  store.activeChatId = 1;
  (store as unknown as { chatInfo: unknown }).chatInfo = { turns: 150 };
  store.turns = turns(150);
  store.images = [];
  store.turnsHasMore = true;
  store.focusedTurnId = null;
  store.drafts = {};
  store.groups = [];
  store.generation = { streaming: false, buffer: "", error: "" };
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("chat history virtualization", () => {
  it("renders a header with turn number, owner, time, and inline editing", async () => {
    store.turns = [{
      id: 1,
      ts: 0,
      role: "assistant",
      member: 0,
      text: "hello",
      position: 1000,
      origin: "",
      compressed: false,
      meta: { owner_kind: "universe", target_kind: "user", source: "llm" },
    }];
    const { scroller } = await mount();
    const root = scroller.shadowRoot!;
    expect(root.querySelector("inline-edit")).toBeTruthy();
    expect(root.querySelector(".turn-head .turn-no")?.textContent).toContain("Turn 1");
    expect(root.querySelector(".turn-head .owner")?.textContent).toContain("You");
    expect(root.querySelector(".turn-head .time")).toBeTruthy();
  });

  it("keeps streaming output out of history", async () => {
    store.turns = turns(1);
    store.generation = { streaming: true, buffer: "partial reply", error: "" };
    const { scroller } = await mount();
    expect(scroller.shadowRoot!.textContent).not.toContain("partial reply");
  });

  it("shows saved reasoning as a collapsible block", async () => {
    store.turns = [{
      id: 2,
      ts: 0,
      role: "assistant",
      member: null,
      text: "answer",
      position: 1000,
      origin: "",
      compressed: false,
      meta: { owner_kind: "universe", target_kind: "user", source: "llm", extra: { reasoning: "why it matters" } },
    }];
    const { scroller } = await mount();
    const details = scroller.shadowRoot!.querySelector("details.thinking");
    expect(details).toBeTruthy();
    expect(details!.textContent).toContain("why it matters");
    expect(details!.hasAttribute("open")).toBe(false);
  });

  it("renders only a visible slice and opens the history browser", async () => {
    const { el, scroller } = await mount();
    const root = el.shadowRoot!;
    const rows = scroller.shadowRoot!.querySelectorAll(".row");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(150);
    const browse = [...root.querySelectorAll(".head button")].find((b) =>
      b.textContent?.includes("browse"),
    );
    expect(browse).toBeTruthy();
    const legacy = [...root.querySelectorAll(".head button")].some((b) =>
      b.textContent?.includes("load older"),
    );
    expect(legacy).toBe(false);
  });
});
