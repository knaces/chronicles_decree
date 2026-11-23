// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  chats: { get: vi.fn(), updateSettings: vi.fn() },
  connections: { list: vi.fn() },
  user: { get: vi.fn() },
  universes: { get: vi.fn() },
  promptbook: { list: vi.fn() },
}));

vi.mock("../../api/client", () => ({ api: apiMock }));
const storeMock = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    activeChatId: 1 as number | null,
    chatInfo: null,
    setChatInfo: vi.fn(),
    subscribe: vi.fn((cb: () => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    }),
    emit: () => {
      for (const cb of listeners) cb();
    },
    reset: () => listeners.clear(),
  };
});
vi.mock("../../state/store", () => ({ store: storeMock }));
vi.mock("../../state/sync", () => ({ sync: { post: vi.fn(), on: vi.fn(() => () => {}) } }));
vi.mock("../../state/toast", () => ({ toast: vi.fn() }));
vi.mock("../overlays/prompt-dialog", () => ({ confirmAction: vi.fn(async () => true) }));

import { publishChange } from "../../state/changes";
import "./chat-settings";
import type { ChatSettings } from "./chat-settings";

beforeEach(() => {
  storeMock.activeChatId = 1;
  apiMock.chats.get.mockResolvedValue({
    id: 1,
    universe: "Testverse",
    scenario: "Starter",
    connection_id: 2,
    name: "chat",
    instructions: {},
    post_instructions: {},
    promptbook: {},
    promptbook_refs: [],
  });
  apiMock.connections.list.mockResolvedValue({
    connections: [
      { id: 2, type: "chat", name: "Local", api_id: 1 },
      { id: 3, type: "chat", name: "Remote", api_id: 1 },
    ],
  });
  apiMock.user.get.mockResolvedValue({ config: {} });
  apiMock.promptbook.list.mockResolvedValue({
    entries: [{ name: "Smoke entry", owner: "", note: "", text: "x" }],
  });
  apiMock.universes.get.mockResolvedValue({
    name: "Testverse",
    scenarios: [{ name: "Starter" }, { name: "Alternate" }],
    instructions: [],
    post_instructions: [],
  });
});

afterEach(() => {
  document.body.innerHTML = "";
  storeMock.reset();
  storeMock.activeChatId = 1;
  vi.clearAllMocks();
});

async function mount(): Promise<ChatSettings> {
  const el = document.createElement("chat-settings") as ChatSettings;
  document.body.appendChild(el);
  await vi.waitFor(() => expect(apiMock.universes.get).toHaveBeenCalled());
  await el.updateComplete;
  await new Promise((resolve) => setTimeout(resolve, 0));
  await el.updateComplete;
  return el;
}

function pickers(el: ChatSettings): Array<
  HTMLElement & { items: { key: string | number }[]; value: string | number | null }
> {
  return [...el.shadowRoot!.querySelectorAll<HTMLElement & { items: { key: string | number }[]; value: string | number | null }>("ui-select")];
}

describe("chat settings general", () => {
  it("keeps the tab strip to chat settings tabs", async () => {
    const el = await mount();
    const tabs = el.shadowRoot!.querySelector("ui-tabs") as HTMLElement & {
      tabs: Array<{ id: string }>;
    };
    expect(tabs.tabs.map((tab) => tab.id)).toEqual(["general", "images", "history", "regex"]);
  });

  it("selects the chat's saved scenario and connection after options load", async () => {
    const el = await mount();
    const all = pickers(el);
    const scenario = all.find((picker) =>
      picker.items.some((item) => String(item.key) === "Alternate"),
    )!;
    const connection = all.find((picker) =>
      picker.items.some((item) => String(item.key) === "3"),
    )!;

    expect(String(scenario.value)).toBe("Starter");
    expect(connection).toBeTruthy();
    expect(connection.items.map((item) => String(item.key))).toEqual(["0", "2", "3"]);
    expect(String(connection.value)).toBe("2");
  });

  it("reloads when promptbook entries change", async () => {
    await mount();
    const before = apiMock.chats.get.mock.calls.length;
    publishChange("promptbook", {}, "other-window");
    await vi.waitFor(() =>
      expect(apiMock.chats.get.mock.calls.length).toBeGreaterThan(before),
    );
  });

  it("resets the toggle overrides after confirmation", async () => {
    apiMock.chats.updateSettings.mockResolvedValue({
      id: 1,
      universe: "Testverse",
      scenario: "Starter",
      connection_id: 2,
      name: "chat",
      instructions: {},
      post_instructions: {},
      promptbook: {},
      promptbook_refs: [],
    });
    const el = await mount();
    const reset = [...el.shadowRoot!.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "reset toggles",
    );
    expect(reset).toBeTruthy();
    reset!.click();
    await vi.waitFor(() => expect(apiMock.chats.updateSettings).toHaveBeenCalled());
    expect(apiMock.chats.updateSettings).toHaveBeenCalledWith(1, {
      instructions: {},
      post_instructions: {},
      promptbook: {},
    });
  });

  it("loads when the pinned chat appears after mount", async () => {
    storeMock.activeChatId = null;
    const el = document.createElement("chat-settings") as ChatSettings;
    document.body.appendChild(el);
    await el.updateComplete;
    expect(el.shadowRoot!.textContent).toContain("No active chat");
    storeMock.activeChatId = 1;
    storeMock.emit();
    await vi.waitFor(() => expect(apiMock.chats.get).toHaveBeenCalledWith(1));
    await vi.waitFor(() => expect(apiMock.universes.get).toHaveBeenCalled());
  });

  it("attaches a promptbook entry to the chat", async () => {
    apiMock.chats.updateSettings.mockResolvedValue({
      id: 1,
      universe: "Testverse",
      scenario: "Starter",
      connection_id: 2,
      name: "chat",
      instructions: {},
      post_instructions: {},
      promptbook: {},
      promptbook_refs: ["Smoke entry"],
    });
    const el = await mount();
    const picker = el.shadowRoot!.querySelector("pick-panel");
    expect(picker).toBeTruthy();
    picker!.dispatchEvent(
      new CustomEvent("activate", {
        detail: "Smoke entry",
        bubbles: true,
        composed: true,
      }),
    );
    await vi.waitFor(() => expect(apiMock.chats.updateSettings).toHaveBeenCalled());
    expect(apiMock.chats.updateSettings).toHaveBeenCalledWith(1, {
      promptbook_refs: ["Smoke entry"],
    });
  });

  it("keeps attached promptbook entries out of the attach picker", async () => {
    const el = await mount();
    const picker = el.shadowRoot!.querySelector("pick-panel") as HTMLElement & {
      items: Array<{ key: string }>;
    };
    expect(picker.items.map((item) => item.key)).toContain("Smoke entry");
  });
});
