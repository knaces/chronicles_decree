// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatTurn } from "../../api/types";

const turnsMock = vi.hoisted(() => vi.fn());
const searchMock = vi.hoisted(() => vi.fn());

const storeMock = vi.hoisted(() => ({
  activeChatId: 1 as number | null,
  partyRoster: [{ id: 0, persona: 0 }],
  defaultFilter: "all",
  effectiveHistoryConfig() {
    return {
      main_turns: 200,
      older_turns: 40,
      main_images: 50,
      older_images: 50,
      default_filter: this.defaultFilter,
    };
  },
  memberName: () => "You",
}));

vi.mock("../../api/client", () => ({
  api: { search: searchMock, chats: { turns: turnsMock } },
}));

vi.mock("../../state/store", () => ({
  store: storeMock,
  mergeTurns: (a: ChatTurn[], b: ChatTurn[]) => [...a, ...b],
}));

import "./history-browser";

function turn(id: number): ChatTurn {
  return {
    id,
    ts: 0,
    role: "assistant",
    member: 0,
    text: `reply ${id}`,
    position: id * 1000,
    compressed: false,
  };
}

const hit = {
  chat_id: 1,
  chat_name: "Story",
  turn_id: 9,
  role: "assistant",
  owner: "Mira",
  origin: "party",
  position: 100,
  created_at: 0,
  score: -1,
  snippet: "The dragon sleeps",
  highlights: [{ start: 4, end: 10 }],
};

async function mount(props: Record<string, unknown> = {}) {
  const el = document.createElement("history-browser") as HTMLElement & {
    updateComplete: Promise<unknown>;
  };
  Object.assign(el, props);
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

async function mountLoaded() {
  const el = await mount();
  await vi.waitFor(() => {
    if (!el.shadowRoot?.querySelector("virtual-scroller")) throw new Error("not loaded");
  });
  return el;
}

function type(el: HTMLElement, text: string): void {
  const input = el.shadowRoot!.querySelector(".q input") as HTMLInputElement;
  input.value = text;
  input.dispatchEvent(new Event("input"));
}

function scroller(el: HTMLElement): HTMLElement {
  return el.shadowRoot!.querySelector("virtual-scroller") as HTMLElement;
}

beforeEach(() => {
  storeMock.activeChatId = 1;
  storeMock.defaultFilter = "all";
  turnsMock.mockReset();
  searchMock.mockReset();
  turnsMock.mockResolvedValue({ turns: [turn(1), turn(2)], has_more: false, next_before: 1000 });
  document.body.innerHTML = "";
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("history browser", () => {
  it("starts from the configured role filter and pulls its own window", async () => {
    storeMock.defaultFilter = "assistant";
    const el = await mountLoaded();
    expect(turnsMock).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ role: "assistant", limit: 40 }),
    );
    expect(el.shadowRoot?.textContent).toContain("History browser");
  });

  it("pulls an older window when the scroller asks for one", async () => {
    storeMock.defaultFilter = "assistant";
    turnsMock
      .mockResolvedValueOnce({ turns: [turn(3), turn(4)], has_more: true, next_before: 3000 })
      .mockResolvedValueOnce({ turns: [turn(1), turn(2)], has_more: false, next_before: 1000 });
    const el = await mountLoaded();
    scroller(el).dispatchEvent(new CustomEvent("lazy-load"));
    await vi.waitFor(() => {
      if (turnsMock.mock.calls.length < 2) throw new Error("older window not requested");
    });
    expect(turnsMock).toHaveBeenLastCalledWith(
      1,
      expect.objectContaining({ before: 3000, role: "assistant" }),
    );
  });

  it("runs ranked search from the same field and highlights hits", async () => {
    searchMock.mockResolvedValue({ hits: [hit], chats_searched: 3, truncated: false });
    const el = await mount({ initialSearch: true, initialScope: "profile" });
    type(el, "dragon");
    await vi.waitFor(() => {
      if (!searchMock.mock.calls.length) throw new Error("search not requested");
    });
    await vi.waitFor(() => {
      if (!scroller(el).shadowRoot?.querySelector("mark")) throw new Error("hit not rendered");
    });
    expect(searchMock).toHaveBeenCalledWith(
      expect.objectContaining({ q: "dragon", scope: "profile", limit: 20, offset: 0 }),
    );
    expect(scroller(el).shadowRoot!.querySelector("mark")!.textContent).toBe("dragon");
    expect(scroller(el).shadowRoot!.querySelector(".hit .chat")!.textContent).toBe("Story");
  });

  it("defaults to this chat and searches only the active chat", async () => {
    searchMock.mockResolvedValue({ hits: [hit], chats_searched: 1, truncated: false });
    const el = await mount({ initialSearch: true });
    expect(el.shadowRoot!.querySelector(".scope-toggle")!.textContent?.trim()).toBe("This chat");
    type(el, "dragon");
    await vi.waitFor(() => {
      if (!searchMock.mock.calls.length) throw new Error("search not requested");
    });
    expect(searchMock).toHaveBeenCalledWith(
      expect.objectContaining({ q: "dragon", scope: "chat", chat: 1 }),
    );
  });

  it("toggles the single scope button between this chat and all chats", async () => {
    searchMock.mockResolvedValue({ hits: [hit], chats_searched: 2, truncated: false });
    const el = await mount({ initialSearch: true });
    const toggle = el.shadowRoot!.querySelector(".scope-toggle") as HTMLButtonElement;
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    toggle.click();
    await el.updateComplete;
    expect(toggle.textContent?.trim()).toBe("All chats");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    type(el, "dragon");
    await vi.waitFor(() => {
      if (!searchMock.mock.calls.length) throw new Error("search not requested");
    });
    expect(searchMock).toHaveBeenCalledWith(
      expect.objectContaining({ q: "dragon", scope: "profile" }),
    );
  });

  it("opens a same-chat hit as history focused on the turn", async () => {
    searchMock.mockResolvedValue({ hits: [hit], chats_searched: 1, truncated: false });
    const el = await mount({ initialSearch: true });
    type(el, "dragon");
    await vi.waitFor(() => {
      if (!scroller(el).shadowRoot?.querySelector(".hit")) throw new Error("hit not rendered");
    });
    (scroller(el).shadowRoot!.querySelector(".hit") as HTMLButtonElement).click();
    await vi.waitFor(() => {
      const focus = turnsMock.mock.calls.at(-1)?.[1]?.focus;
      if (focus !== 9) throw new Error("focus pull not requested");
    });
    expect((el.shadowRoot!.querySelector(".q input") as HTMLInputElement).value).toBe("");
  });

  it("hands a cross-chat hit to the shell", async () => {
    searchMock.mockResolvedValue({
      hits: [{ ...hit, chat_id: 2, chat_name: "Other" }],
      chats_searched: 2,
      truncated: false,
    });
    const el = await mount({ initialSearch: true, initialScope: "profile" });
    type(el, "dragon");
    await vi.waitFor(() => {
      if (!scroller(el).shadowRoot?.querySelector(".hit")) throw new Error("hit not rendered");
    });
    const events: Array<{ chatId: number; turnId: number }> = [];
    el.addEventListener("search-jump", (e) => events.push((e as CustomEvent).detail));
    (scroller(el).shadowRoot!.querySelector(".hit") as HTMLButtonElement).click();
    expect(events).toEqual([{ chatId: 2, turnId: 9 }]);
  });
});
