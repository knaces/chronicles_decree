// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

const searchMock = vi.hoisted(() => vi.fn());
vi.mock("../../api/client", () => ({ api: { search: searchMock } }));

import "./history-search";
import type { HistorySearch } from "./history-search";

afterEach(() => {
  document.body.innerHTML = "";
  searchMock.mockReset();
});

async function mount(props: Partial<HistorySearch>): Promise<HistorySearch> {
  const el = document.createElement("history-search") as HistorySearch;
  Object.assign(el, props);
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

const hit = {
  chat_id: 5,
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

describe("history search", () => {
  it("searches chat scope by default and renders highlighted snippets", async () => {
    searchMock.mockResolvedValue({ hits: [hit], chats_searched: 1, truncated: false });
    const el = await mount({ chatId: 5, initialQuery: "dragon" });
    await el.updateComplete;

    expect(searchMock).toHaveBeenCalledWith(
      expect.objectContaining({ q: "dragon", scope: "chat", chat: 5, offset: 0 }),
    );
    expect(el.shadowRoot!.querySelector("select")!.value).toBe("chat");
    expect(el.shadowRoot!.querySelector("mark")!.textContent).toBe("dragon");
    expect(el.shadowRoot!.textContent).toContain("Mira");
  });

  it("emits the jump target when a hit is clicked", async () => {
    searchMock.mockResolvedValue({ hits: [hit], chats_searched: 1, truncated: false });
    const el = await mount({ initialQuery: "dragon" });
    await el.updateComplete;
    const events: Array<{ chatId: number; turnId: number }> = [];
    el.addEventListener("search-jump", (e) => events.push((e as CustomEvent).detail));
    (el.shadowRoot!.querySelector(".hit") as HTMLButtonElement).click();
    expect(events).toEqual([{ chatId: 5, turnId: 9 }]);
  });

  it("does not query until asked when opened empty", async () => {
    const el = await mount({});
    await el.updateComplete;
    expect(searchMock).not.toHaveBeenCalled();
    expect(el.shadowRoot!.textContent).toContain("Search committed turns");
  });
});
