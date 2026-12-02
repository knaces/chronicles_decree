// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatInfo } from "../../api/types";

const apiMock = vi.hoisted(() => ({
  chats: { get: vi.fn(), updateSettings: vi.fn() },
}));
const syncMock = vi.hoisted(() => ({ post: vi.fn(), on: vi.fn(() => () => {}) }));
const toastMock = vi.hoisted(() => vi.fn());
const storeMock = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const mock = {
    activeChatId: 7 as number | null,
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
  return mock;
});

vi.mock("../../api/client", () => ({ api: apiMock }));
vi.mock("../../state/store", () => ({ store: storeMock }));
vi.mock("../../state/sync", () => ({ sync: syncMock }));
vi.mock("../../state/toast", () => ({ toast: toastMock }));

import { publishChange } from "../../state/changes";
import "./chat-history-panel";
import type { ChatHistoryPanel } from "./chat-history-panel";

function info(overrides: Partial<ChatInfo> = {}): ChatInfo {
  return {
    id: 7,
    universe: "CYOA",
    created_at: 1,
    last_activity: 1,
    turns: 0,
    history: {
      main_turns: 200,
      older_turns: 100,
      main_images: 50,
      older_images: 50,
      default_filter: "all",
    },
    history_inherited: {
      main_turns: 300,
      older_turns: 100,
      main_images: 50,
      older_images: 50,
      default_filter: "all",
    },
    history_overrides: { main_turns: 200 },
    ...overrides,
  };
}

function field(root: ShadowRoot, name: string): HTMLElement {
  const found = [...root.querySelectorAll("label.field")].find((label) =>
    label.querySelector(".name")?.textContent?.includes(name),
  );
  if (!found) throw new Error(`missing field ${name}`);
  return found as HTMLElement;
}

async function mount(data: ChatInfo) {
  storeMock.activeChatId = 7;
  storeMock.chatInfo = data;
  apiMock.chats.updateSettings.mockResolvedValue(data);
  const el = document.createElement("chat-history-panel") as ChatHistoryPanel;
  el.chatId = 7;
  document.body.appendChild(el);
  await el.updateComplete;
  await vi.waitFor(() => {
    if (!el.shadowRoot?.textContent?.includes("Main chat pull")) throw new Error("not loaded");
  });
  return el;
}

beforeEach(() => {
  apiMock.chats.get.mockReset();
  apiMock.chats.updateSettings.mockReset();
  storeMock.refreshChatSettings.mockClear();
  storeMock.setChatInfo.mockClear();
  syncMock.post.mockReset();
  toastMock.mockReset();
});

afterEach(() => {
  document.body.innerHTML = "";
  storeMock.reset();
});

describe("chat history panel", () => {
  it("hydrates from the store without a direct chat read", async () => {
    const el = await mount(info());

    expect(el.shadowRoot!.textContent).toContain("Default: 300");
    expect(apiMock.chats.get).not.toHaveBeenCalled();
    expect(storeMock.refreshChatSettings).not.toHaveBeenCalled();
  });

  it("repaints a store update while a dirty draft survives", async () => {
    const el = await mount(info());
    const root = el.shadowRoot!;
    const input = field(root, "newest turns").querySelector("input") as HTMLInputElement;
    input.value = "120";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await el.updateComplete;

    storeMock.setChatInfo(
      info({
        history: { ...info().history!, main_turns: 260 },
        history_inherited: { ...info().history_inherited!, main_turns: 350 },
        history_overrides: { main_turns: 260 },
      }),
    );
    await el.updateComplete;

    expect((field(root, "newest turns").querySelector("input") as HTMLInputElement).value).toBe(
      "120",
    );
    expect(root.textContent).toContain("Default: 350");
    expect(apiMock.chats.get).not.toHaveBeenCalled();
  });

  it("forces a fresh store read on a remote chat-settings change", async () => {
    await mount(info());
    storeMock.refreshChatSettings.mockResolvedValue(info());

    publishChange("chat-settings", { chatId: 7 }, "other-window");

    await vi.waitFor(() => expect(storeMock.refreshChatSettings).toHaveBeenCalled());
  });

  it("saves only changed history fields", async () => {
    const el = await mount(info());
    const root = el.shadowRoot!;
    const turnsField = field(root, "newest turns");
    const input = turnsField.querySelector("input") as HTMLInputElement;
    input.value = "120";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await el.updateComplete;

    const save = [...root.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("save history overrides"),
    ) as HTMLButtonElement;
    save.click();
    await vi.waitFor(() => expect(apiMock.chats.updateSettings).toHaveBeenCalled());
    expect(apiMock.chats.updateSettings).toHaveBeenCalledWith(7, {
      history: { main_turns: 120 },
    });
  });

  it("resets a field through the clear list", async () => {
    const el = await mount(info());
    const root = el.shadowRoot!;
    const turnsField = field(root, "newest turns");
    const reset = [...turnsField.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("reset"),
    ) as HTMLButtonElement;
    reset.click();
    await el.updateComplete;

    const save = [...root.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("save history overrides"),
    ) as HTMLButtonElement;
    save.click();
    await vi.waitFor(() => expect(apiMock.chats.updateSettings).toHaveBeenCalled());
    expect(apiMock.chats.updateSettings).toHaveBeenCalledWith(7, {
      history: { clear: ["main_turns"] },
    });
  });
});
