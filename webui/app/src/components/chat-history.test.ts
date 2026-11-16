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
    partyJobs: {} as Record<number, unknown>,
    generation: { streaming: false, buffer: "", reasoning: "", error: "" },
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
    }, {
      id: 2,
      ts: 0,
      role: "user",
      member: 0,
      text: "next",
      position: 2000,
      origin: "",
      compressed: false,
    }];
    const { scroller } = await mount();
    const root = scroller.shadowRoot!;
    const row = root.querySelector("chat-turn-row") as HTMLElement & {
      shadowRoot: ShadowRoot | null;
      updateComplete: Promise<unknown>;
    };
    expect(row).toBeTruthy();
    await row.updateComplete;
    const rowRoot = row.shadowRoot!;
    expect(rowRoot.querySelector("inline-edit")).toBeTruthy();
    expect(rowRoot.querySelector(".turn-head .turn-no")?.textContent).toContain("#1");
    expect(rowRoot.querySelector(".turn-head .owner")?.textContent).toContain("You");
    expect(rowRoot.querySelector(".turn-head .time")).toBeTruthy();
  });

  it("reserves the newest assistant group for the tail row", async () => {
    store.turns = [{
      id: 1,
      ts: 0,
      role: "user",
      member: 0,
      text: "prompt",
      position: 1000,
      origin: "",
      compressed: false,
    }, {
      id: 2,
      ts: 0,
      role: "assistant",
      member: null,
      text: "tail reply",
      position: 2000,
      origin: "",
      compressed: false,
      meta: { group_id: "g1", owner_kind: "universe", target_kind: "user", source: "llm" },
    }];
    const { scroller } = await mount();
    const rows = scroller.shadowRoot!;
    const historyRows = [...rows.querySelectorAll<HTMLElement & { turn?: { text?: string } }>("chat-turn-row")];
    expect(historyRows.some((row) => row.turn?.text?.includes("tail reply"))).toBe(false);
    expect(historyRows).toHaveLength(1);
    const tail = rows.querySelector("last-reply") as (HTMLElement & {
      shadowRoot: ShadowRoot | null;
      updateComplete: Promise<unknown>;
    });
    expect(tail).toBeTruthy();
    await tail.updateComplete;
    const editor = tail.shadowRoot?.querySelector("inline-edit") as
      | (HTMLElement & { shadowRoot: ShadowRoot | null; updateComplete: Promise<unknown> })
      | null;
    await editor?.updateComplete;
    const body = editor?.shadowRoot?.querySelector("rich-text") as
      | (HTMLElement & { shadowRoot: ShadowRoot | null; updateComplete: Promise<unknown> })
      | null;
    await body?.updateComplete;
    expect(body?.shadowRoot?.textContent).toContain("tail reply");
    expect(tail.shadowRoot?.textContent).toContain("#2");
  });

  it("keeps streaming output out of history", async () => {
    store.turns = turns(1);
    store.generation = { streaming: true, buffer: "partial reply", reasoning: "", error: "" };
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
    }, {
      id: 3,
      ts: 0,
      role: "user",
      member: 0,
      text: "later",
      position: 2000,
      origin: "",
      compressed: false,
    }];
    const { scroller } = await mount();
    const row = scroller.shadowRoot!.querySelector("chat-turn-row") as HTMLElement & {
      shadowRoot: ShadowRoot | null;
      updateComplete: Promise<unknown>;
    };
    await row.updateComplete;
    const details = row.shadowRoot!.querySelector("details.thinking");
    expect(details).toBeTruthy();
    expect(details!.textContent).toContain("why it matters");
    expect(details!.hasAttribute("open")).toBe(false);
  });

  it("opens chat settings on the History tab", async () => {
    const { el, scroller } = await mount();
    const events: Array<{ tab?: string } | undefined> = [];
    el.addEventListener("open-chat-settings", (e) => events.push((e as CustomEvent).detail));
    const settings = el.shadowRoot!.querySelector<HTMLButtonElement>('.head button[title="Chat settings"]');
    expect(settings).toBeTruthy();
    settings!.click();
    expect(events).toEqual([{ tab: "history" }]);
    expect(scroller.shadowRoot!.querySelectorAll(".row").length).toBeGreaterThan(0);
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
