// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatInfo } from "../../api/types";

const apiMock = vi.hoisted(() => ({
  chats: { get: vi.fn(), updateSettings: vi.fn() },
}));
const toastMock = vi.hoisted(() => vi.fn());
const storeMock = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const mock = {
    activeChatId: 7 as number | null,
    chatInfo: null as unknown,
    refreshChatSettings: vi.fn(async (): Promise<unknown> => null),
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
const connectionsMock = vi.hoisted(() => {
  const list = [
    { id: 2, type: "chat", name: "Local", api_id: 1 },
    { id: 3, type: "chat", name: "Remote", api_id: 1 },
  ];
  return {
    connections: {
      subscribe: vi.fn((cb: (items: typeof list) => void) => {
        cb(list);
        return () => {};
      }),
      reload: vi.fn(async () => list),
    },
    connectionsFor: (items: typeof list) => items,
    connectionOptions: (
      items: typeof list,
      spec: { head?: Array<{ key: string; label: string }> } = {},
    ) => [
      ...(spec.head ?? []),
      ...items.map((connection) => ({
        key: String(connection.id),
        label: connection.name,
      })),
    ],
  };
});

vi.mock("../../api/client", () => ({ api: apiMock }));
vi.mock("../../state/store", () => ({ store: storeMock }));
vi.mock("../../state/connections", () => connectionsMock);
vi.mock("../../state/toast", () => ({ toast: toastMock }));

import "./chat-connection";
import type { ChatConnection } from "./chat-connection";

function info(overrides: Partial<ChatInfo> = {}): ChatInfo {
  return {
    id: 7,
    universe: "CYOA",
    created_at: 1,
    last_activity: 1,
    turns: 0,
    connection_id: 2,
    ...overrides,
  };
}

function pickers(el: ChatConnection): Array<HTMLElement & { value: string | number | null }> {
  return [...el.shadowRoot!.querySelectorAll<HTMLElement & { value: string | number | null }>(
    "ui-picker",
  )];
}

async function mount(data: ChatInfo): Promise<ChatConnection> {
  storeMock.activeChatId = 7;
  storeMock.chatInfo = data;
  const el = document.createElement("chat-connection") as ChatConnection;
  document.body.appendChild(el);
  await el.updateComplete;
  await new Promise((resolve) => setTimeout(resolve, 0));
  await el.updateComplete;
  return el;
}

beforeEach(() => {
  apiMock.chats.get.mockReset();
  apiMock.chats.updateSettings.mockReset();
  storeMock.refreshChatSettings.mockClear();
  storeMock.setChatInfo.mockClear();
  toastMock.mockReset();
});

afterEach(() => {
  document.body.innerHTML = "";
  storeMock.reset();
});

describe("chat connection", () => {
  it("hydrates from the store without a direct chat read", async () => {
    const el = await mount(info());

    expect(String(pickers(el)[0].value)).toBe("2");
    expect(apiMock.chats.get).not.toHaveBeenCalled();
    expect(storeMock.refreshChatSettings).not.toHaveBeenCalled();
  });

  it("repaints a same-window chat update without a request", async () => {
    const el = await mount(info());

    storeMock.setChatInfo(info({ connection_id: 3 }));
    await el.updateComplete;

    expect(String(pickers(el)[0].value)).toBe("3");
    expect(apiMock.chats.get).not.toHaveBeenCalled();
  });
});
