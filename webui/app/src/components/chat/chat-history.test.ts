import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatTurn, ImageView } from "../../api/types";

vi.mock("../../state/store", () => {
  const store = {
    activeChatId: 1 as number | null,
    turns: [] as ChatTurn[],
    images: [] as ImageView[],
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
import { store } from "../../state/store";
import { chatSync } from "../../state/chat-sync";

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

/** Descends through the row wrapper into the shared turn view. */
async function turnViewRoot(
  row: HTMLElement & { shadowRoot: ShadowRoot | null },
): Promise<ShadowRoot> {
  const view = row.shadowRoot!.querySelector("turn-view") as HTMLElement & {
    shadowRoot: ShadowRoot | null;
    updateComplete: Promise<unknown>;
  };
  await view.updateComplete;
  return view.shadowRoot!;
}

beforeEach(() => {
  store.activeChatId = 1;
  (store as unknown as { chatInfo: unknown }).chatInfo = { turns: 150 };
  store.turns = turns(150);
  store.images = [];
  store.turnsHasMore = true;
  store.focusedTurnId = null;
  store.generation = { streaming: false, buffer: "", error: "" };
});

afterEach(() => {
  chatSync.reset();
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
    const rowRoot = await turnViewRoot(row);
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
      meta: { owner_kind: "universe", target_kind: "user", source: "llm" },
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
    const view = tail.shadowRoot?.querySelector("turn-view") as
      | (HTMLElement & { shadowRoot: ShadowRoot | null; updateComplete: Promise<unknown> })
      | null;
    await view?.updateComplete;
    const editor = view?.shadowRoot?.querySelector("inline-edit") as
      | (HTMLElement & { shadowRoot: ShadowRoot | null; updateComplete: Promise<unknown> })
      | null;
    await editor?.updateComplete;
    const body = editor?.shadowRoot?.querySelector("rich-text") as
      | (HTMLElement & { shadowRoot: ShadowRoot | null; updateComplete: Promise<unknown> })
      | null;
    await body?.updateComplete;
    expect(body?.shadowRoot?.textContent).toContain("tail reply");
    expect(view?.shadowRoot?.querySelector(".turn-no")?.textContent).toContain("#2");
  });

  it("renders images anchored to the tail after the reserved reply", async () => {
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
      meta: { owner_kind: "universe", target_kind: "user", source: "llm" },
    }];
    store.images = [{
      id: 11,
      url: "/images/11",
      ts: 0,
      position: 3000,
      anchor_turn_id: 2,
      member: 0,
      status: "ready",
      origin: "manual",
      created_at: 0,
      updated_at: 0,
    }];
    const { scroller } = await mount();
    const tail = scroller.shadowRoot!.querySelector("last-reply") as HTMLElement | null;
    expect(tail).toBeTruthy();
    const wrap = tail!.closest(".tail")!;
    expect(wrap.querySelector("chat-image-row")).toBeTruthy();
    expect(scroller.shadowRoot!.querySelectorAll("chat-image-row")).toHaveLength(1);
  });

  it("collapses regenerated variants into one image row", async () => {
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
      meta: { owner_kind: "universe", target_kind: "user", source: "llm" },
    }];
    const base = {
      url: "/images/11",
      ts: 0,
      anchor_turn_id: 2,
      member: 0,
      origin: "manual",
      created_at: 0,
      updated_at: 0,
    };
    store.images = [
      { ...base, id: 11, position: 3000, status: "ready" as const },
      { ...base, id: 12, position: 3100, status: "ready" as const, variant_of: 11 },
      { ...base, id: 13, position: 3200, status: "ready" as const, variant_of: 11 },
    ];
    const { scroller } = await mount();
    const rows = scroller.shadowRoot!.querySelectorAll("chat-image-row");
    expect(rows).toHaveLength(1);
    const row = rows[0] as HTMLElement & { variants?: ImageView[]; variantIndex?: number };
    expect(row.variants?.map((img) => img.id)).toEqual([11, 12, 13]);
    expect(row.variantIndex).toBe(2);
  });

  it("takes a trailing user prompt as the tail with a generate action", async () => {
    store.turns = [{
      id: 1,
      ts: 0,
      role: "assistant",
      member: null,
      text: "earlier reply",
      position: 1000,
      origin: "",
      compressed: false,
      meta: { owner_kind: "universe", target_kind: "user", source: "llm" },
    }, {
      id: 2,
      ts: 0,
      role: "user",
      member: 0,
      text: "orphaned prompt",
      position: 2000,
      origin: "",
      compressed: false,
    }];
    const { scroller } = await mount();
    const rows = scroller.shadowRoot!;
    const historyRows = [...rows.querySelectorAll<HTMLElement & { turn?: { text?: string } }>("chat-turn-row")];
    expect(historyRows.some((row) => row.turn?.text?.includes("orphaned prompt"))).toBe(false);
    expect(historyRows.some((row) => row.turn?.text?.includes("earlier reply"))).toBe(true);
    const tail = rows.querySelector("last-reply") as (HTMLElement & {
      shadowRoot: ShadowRoot | null;
      updateComplete: Promise<unknown>;
    });
    expect(tail).toBeTruthy();
    await tail.updateComplete;
    const view = tail.shadowRoot?.querySelector("turn-view") as
      | (HTMLElement & { shadowRoot: ShadowRoot | null; updateComplete: Promise<unknown> })
      | null;
    await view?.updateComplete;
    expect(view?.shadowRoot?.querySelector(".turn-no")?.textContent).toContain("#2");
    expect(view?.shadowRoot?.textContent).toContain("awaiting reply");
    expect(tail.shadowRoot?.textContent).toContain("generate reply");
  });

  it("takes a committed greeting as the tail with greeting swipe controls", async () => {
    store.turns = [{
      id: 1,
      ts: 0,
      role: "assistant",
      member: null,
      text: "greeting one",
      position: 1000,
      origin: "greeting",
      compressed: false,
      meta: {
        owner_kind: "greeting",
        target_kind: "user",
        source: "injected",
        system: true,
      },
    }];
    (store as unknown as { chatInfo: unknown }).chatInfo = {
      turns: 1,
      greetings: ["greeting one", "greeting two"],
      greeting_index: 0,
    };
    const { scroller } = await mount();
    const rows = scroller.shadowRoot!;
    expect(rows.querySelectorAll("chat-turn-row")).toHaveLength(0);
    const tail = rows.querySelector("last-reply") as (HTMLElement & {
      shadowRoot: ShadowRoot | null;
      updateComplete: Promise<unknown>;
    });
    expect(tail).toBeTruthy();
    await tail.updateComplete;
    expect(tail.shadowRoot?.textContent).toContain("greeting 1/2");
    expect(tail.shadowRoot?.textContent).toContain("›");
  });

  it("moves a trailing prompt into history while its reply generates", async () => {
    store.turns = [{
      id: 7,
      ts: 0,
      role: "user",
      member: 0,
      text: "retransmitted prompt",
      position: 1000,
      origin: "",
      compressed: false,
    }];
    store.generation = { streaming: true, buffer: "", reasoning: "", error: "" };
    const { scroller } = await mount();
    const rows = scroller.shadowRoot!;
    const historyRows = [...rows.querySelectorAll<HTMLElement & { turn?: { text?: string } }>("chat-turn-row")];
    expect(historyRows.some((row) => row.turn?.text?.includes("retransmitted prompt"))).toBe(true);
    const tail = rows.querySelector("last-reply") as (HTMLElement & {
      shadowRoot: ShadowRoot | null;
      updateComplete: Promise<unknown>;
    });
    expect(tail).toBeTruthy();
    await tail.updateComplete;
    expect(tail.shadowRoot?.textContent).toContain("pending");
  });

  it("keeps the committed tail visible while the next reply streams", async () => {
    store.turns = [{
      id: 3,
      ts: 0,
      role: "assistant",
      member: null,
      text: "kept reply",
      position: 1000,
      origin: "",
      compressed: false,
      meta: { owner_kind: "universe", target_kind: "user", source: "llm" },
    }];
    store.generation = { streaming: true, buffer: "next reply", reasoning: "", error: "" };
    const { scroller } = await mount();
    const rows = scroller.shadowRoot!;
    const tail = rows.querySelector("last-reply") as (HTMLElement & {
      shadowRoot: ShadowRoot | null;
      updateComplete: Promise<unknown>;
    });
    expect(tail).toBeTruthy();
    await tail.updateComplete;
    // The committed post stays in the tail; the pending reply follows it.
    const view = tail.shadowRoot?.querySelector("turn-view") as
      | (HTMLElement & { shadowRoot: ShadowRoot | null; updateComplete: Promise<unknown> })
      | null;
    expect(view).toBeTruthy();
    await view?.updateComplete;
    expect(view?.shadowRoot?.querySelector(".turn-no")?.textContent).toContain("#3");
    expect(tail.shadowRoot?.querySelector(".turn.pending")?.textContent).toContain("pending");
  });

  it("keeps streaming output out of history", async () => {
    store.turns = turns(1);
    store.generation = { streaming: true, buffer: "partial reply", reasoning: "", error: "" };
    const { scroller } = await mount();
    expect(scroller.shadowRoot!.textContent).not.toContain("partial reply");
  });

  it("never renders a preplan opener in history while the panel streams", async () => {
    chatSync.applySnapshot(1, {
      epoch: 2,
      seq: 1,
      history: [
        { id: 1, ts: 0, role: "user", member: 0, text: "hello", position: 1000, compressed: false },
      ],
      current_turn: {
        anchor_id: 1,
        position: 1000,
        slots: [
          {
            key: "user", member: 0, target_id: 0,
            candidates: [{ id: "user:0", text: "hello" }],
            index: 0, committed: 1, position: 1000, pending: false,
          },
          {
            key: "main", member: 0, target_id: 1,
            candidates: [{ id: "main:0", text: "<preplan>leak" }],
            index: 0, committed: 0, position: 2000, pending: true,
          },
        ],
      },
    });
    const { scroller } = await mount();
    expect(scroller.shadowRoot!.textContent).not.toContain("<pre");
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
    const rowRoot = await turnViewRoot(row);
    const details = rowRoot.querySelector("details.thinking");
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
