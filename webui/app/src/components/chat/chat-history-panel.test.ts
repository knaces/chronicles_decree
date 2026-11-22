// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatInfo } from "../../api/types";

const apiMock = vi.hoisted(() => ({
  chats: { get: vi.fn(), updateSettings: vi.fn() },
}));
const syncMock = vi.hoisted(() => ({ post: vi.fn(), on: vi.fn(() => () => {}) }));
const toastMock = vi.hoisted(() => vi.fn());

vi.mock("../../api/client", () => ({ api: apiMock }));
vi.mock("../../state/sync", () => ({ sync: syncMock }));
vi.mock("../../state/toast", () => ({ toast: toastMock }));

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
  apiMock.chats.get.mockResolvedValue(data);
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
  syncMock.post.mockReset();
  toastMock.mockReset();
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("chat history panel", () => {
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
