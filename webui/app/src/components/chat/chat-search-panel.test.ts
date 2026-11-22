// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

const searchMock = vi.hoisted(() => vi.fn());
vi.mock("../../api/client", () => ({ api: { search: searchMock } }));
vi.mock("../../state/store", () => ({
  store: {
    activeChatId: 4,
    subscribe: () => () => {},
  },
}));

import "./chat-search-panel";
import type { ChatSearchPanel } from "./chat-search-panel";

const hit = {
  chat_id: 4,
  chat_name: "Story",
  turn_id: 12,
  role: "assistant",
  owner: "Mira",
  origin: "party",
  position: 100,
  created_at: 0,
  score: -1,
  snippet: "The dragon sleeps",
  highlights: [{ start: 4, end: 10 }],
};

async function mount(): Promise<ChatSearchPanel> {
  const el = document.createElement("chat-search-panel") as ChatSearchPanel;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
  searchMock.mockReset();
});

describe("chat search panel", () => {
  it("opens empty without querying and focuses the field", async () => {
    const el = await mount();
    el.show();
    await el.updateComplete;
    expect(searchMock).not.toHaveBeenCalled();
    expect(el.shadowRoot!.activeElement?.tagName).toBe("INPUT");
  });

  it("runs a this-chat search and renders the best hit", async () => {
    searchMock.mockResolvedValue({ hits: [hit], chats_searched: 1, truncated: false });
    const el = await mount();
    el.show("dragon");
    await vi.waitFor(() => {
      if (!el.shadowRoot?.querySelector(".hit")) throw new Error("hit not rendered");
    });
    expect(searchMock).toHaveBeenCalledWith(
      expect.objectContaining({ q: "dragon", scope: "chat", chat: 4, limit: 6 }),
    );
    expect(el.shadowRoot!.querySelector("mark")!.textContent).toBe("dragon");
  });

  it("jumps to the matching turn and hides", async () => {
    searchMock.mockResolvedValue({ hits: [hit], chats_searched: 1, truncated: false });
    const el = await mount();
    el.show("dragon");
    await vi.waitFor(() => {
      if (!el.shadowRoot?.querySelector(".hit")) throw new Error("hit not rendered");
    });
    const events: Array<{ id: number }> = [];
    el.addEventListener("jump-to-turn", (e) => events.push((e as CustomEvent).detail));
    (el.shadowRoot!.querySelector(".hit") as HTMLButtonElement).click();
    expect(events).toEqual([{ id: 12 }]);
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector(".panel")).toBeNull();
  });
});
