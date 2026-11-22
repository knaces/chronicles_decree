// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  chats: {
    state: vi.fn(async () => ({ entries: [], enabled: true })),
    putState: vi.fn(async (_id: number, entries: unknown[]) => ({ entries, enabled: true })),
    updateSettings: vi.fn(),
  },
}));
const storeMock = vi.hoisted(() => ({ activeChatId: 7 as number | null }));

vi.mock("../../api/client", () => ({ api: apiMock }));
vi.mock("../../state/store", () => ({ store: storeMock }));
vi.mock("../../state/toast", () => ({ toast: vi.fn() }));

import "./chat-state-window";
import type { ChatStateWindow } from "./chat-state-window";

async function mount(): Promise<ChatStateWindow> {
  const el = document.createElement("chat-state-window") as ChatStateWindow;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

beforeEach(() => {
  storeMock.activeChatId = 7;
  apiMock.chats.state.mockClear();
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("chat-state-window", () => {
  it("renders the shared state panel for the active chat", async () => {
    const el = await mount();
    const root = el.shadowRoot!;
    expect(root.querySelector("header h3")?.textContent).toBe("State notes");
    expect(root.textContent).toContain("chat #7");
    const panel = root.querySelector("chat-state-panel") as HTMLElement & { chatId: number };
    expect(panel).toBeTruthy();
    expect(panel.chatId).toBe(7);
    expect(apiMock.chats.state).toHaveBeenCalledWith(7);
  });

  it("asks for a chat when none is open", async () => {
    storeMock.activeChatId = null;
    const el = await mount();
    expect(el.shadowRoot!.querySelector("chat-state-panel")).toBeNull();
    expect(el.shadowRoot!.textContent).toContain("Open a chat");
  });

  it("emits close outside a child window", async () => {
    const el = await mount();
    let closed = 0;
    el.addEventListener("close", () => (closed += 1));
    el.shadowRoot!.querySelector<HTMLButtonElement>("header button")!.click();
    expect(closed).toBe(1);
  });
});
