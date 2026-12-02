// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatInfo } from "../../api/types";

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
  const mock = {
    activeChatId: 1 as number | null,
    chatInfo: null as unknown,
    refreshChatSettings: vi.fn(async (): Promise<unknown> => null),
    refreshTurns: vi.fn(async () => {}),
    refreshImages: vi.fn(async () => {}),
    subscribe: vi.fn((cb: () => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    }),
    emit: () => {
      for (const cb of listeners) cb();
    },
    setChatInfo: vi.fn(),
    reset: () => listeners.clear(),
  };
  mock.setChatInfo.mockImplementation((info: unknown) => {
    mock.chatInfo = info;
    mock.emit();
  });
  mock.refreshChatSettings.mockImplementation(async () => {
    const chatId = mock.activeChatId;
    if (!chatId) return null;
    const info = await apiMock.chats.get(chatId);
    if (mock.activeChatId !== chatId) return null;
    mock.chatInfo = info;
    mock.emit();
    return info;
  });
  return mock;
});
vi.mock("../../state/store", () => ({ store: storeMock }));
vi.mock("../../state/sync", () => ({ sync: { post: vi.fn(), on: vi.fn(() => () => {}) } }));
vi.mock("../../state/toast", () => ({ toast: vi.fn() }));
vi.mock("../overlays/prompt-dialog", () => ({ confirmAction: vi.fn(async () => true) }));

import { publishChange } from "../../state/changes";
import "./chat-settings";
import type { ChatSettings } from "./chat-settings";

function info(overrides: Partial<ChatInfo> = {}): ChatInfo {
  return {
    id: 1,
    universe: "Testverse",
    scenario: "Starter",
    connection_id: 2,
    name: "chat",
    instructions: {},
    post_instructions: {},
    promptbook: {},
    promptbook_refs: [],
    created_at: 0,
    last_activity: 0,
    turns: 0,
    ...overrides,
  };
}

beforeEach(() => {
  storeMock.activeChatId = 1;
  storeMock.chatInfo = null;
  apiMock.chats.get.mockResolvedValue(info());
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

async function mount(data = info()): Promise<ChatSettings> {
  storeMock.chatInfo = data;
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
  return [...el.shadowRoot!.querySelectorAll<HTMLElement & { items: { key: string | number }[]; value: string | number | null }>("ui-picker")];
}

function scenarioPicker(el: ChatSettings) {
  return pickers(el).find((picker) =>
    picker.items.some((item) => String(item.key) === "Alternate"),
  )!;
}

describe("chat settings general", () => {
  it("hydrates from the store without a direct chat read", async () => {
    const el = await mount();

    expect(el.shadowRoot!.textContent).toContain("Testverse");
    expect(apiMock.chats.get).not.toHaveBeenCalled();
    expect(storeMock.refreshChatSettings).not.toHaveBeenCalled();
  });

  it("repaints store changes while a dirty draft survives", async () => {
    const el = await mount();
    el.changeScenario("Alternate");
    await el.updateComplete;

    storeMock.setChatInfo(info({ name: "renamed", connection_id: 3 }));
    await el.updateComplete;

    expect(String(scenarioPicker(el).value)).toBe("Alternate");
    expect((el.shadowRoot!.querySelector("input") as HTMLInputElement).value).toBe("renamed");
    const connection = pickers(el).find((picker) =>
      picker.items.some((item) => String(item.key) === "3"),
    )!;
    expect(String(connection.value)).toBe("3");
    expect(apiMock.chats.get).not.toHaveBeenCalled();
  });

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
    const scenario = scenarioPicker(el);
    const connection = all.find((picker) =>
      picker.items.some((item) => String(item.key) === "3"),
    )!;

    expect(String(scenario.value)).toBe("Starter");
    expect(connection).toBeTruthy();
    expect(connection.items.map((item) => String(item.key))).toEqual(["0", "2", "3"]);
    expect(String(connection.value)).toBe("2");
  });

  it("reloads promptbook lists on a remote promptbook change without a chat read", async () => {
    await mount();
    apiMock.promptbook.list.mockClear();
    publishChange("promptbook", {}, "other-window");
    await vi.waitFor(() => expect(apiMock.promptbook.list).toHaveBeenCalled());
    expect(storeMock.refreshChatSettings).not.toHaveBeenCalled();
  });

  it("forces a fresh store read on a remote chat-settings change", async () => {
    await mount();
    publishChange("chat-settings", { chatId: 1 }, "other-window");
    await vi.waitFor(() => expect(storeMock.refreshChatSettings).toHaveBeenCalled());
  });

  it("resets the toggle overrides after confirmation", async () => {
    apiMock.chats.updateSettings.mockResolvedValue(info());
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
    storeMock.chatInfo = null;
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
    apiMock.chats.updateSettings.mockResolvedValue(info({ promptbook_refs: ["Smoke entry"] }));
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
