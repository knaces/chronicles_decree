import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatTurn } from "../api/types";

vi.mock("../state/store", () => {
  const store = {
    activeChatId: 1 as number | null,
    turns: [] as ChatTurn[],
    images: [],
    swipes: {},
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
  return el;
}

beforeEach(() => {
  store.activeChatId = 1;
  store.turns = turns(150);
  store.images = [];
  store.swipes = {};
  store.generation = { streaming: false, buffer: "", error: "" };
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("chat history window", () => {
  it("renders the newest 120 turns and expands on demand", async () => {
    const el = await mount();
    const root = el.shadowRoot!;
    expect(root.querySelectorAll(".turns .turn").length).toBe(120);
    const loadOlder = [...root.querySelectorAll(".head button")].find((b) =>
      b.textContent?.includes("load older"),
    ) as HTMLButtonElement;
    expect(loadOlder).toBeTruthy();

    loadOlder.click();
    await el.updateComplete;
    expect(root.querySelectorAll(".turns .turn").length).toBe(150);
    const stillThere = [...root.querySelectorAll(".head button")].some((b) =>
      b.textContent?.includes("load older"),
    );
    expect(stillThere).toBe(false);
  });
});
