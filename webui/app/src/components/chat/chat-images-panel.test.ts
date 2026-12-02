// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatInfo, Connection } from "../../api/types";

const apiMock = vi.hoisted(() => ({
  chats: { get: vi.fn(), updateSettings: vi.fn() },
  connections: { list: vi.fn() },
}));
const syncMock = vi.hoisted(() => ({ post: vi.fn(), on: vi.fn(() => () => {}) }));
const toastMock = vi.hoisted(() => vi.fn());
const effectiveMock = vi.hoisted(() => ({ load: vi.fn() }));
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

vi.mock("../../api/client", () => ({ api: apiMock }));
vi.mock("../../state/store", () => ({ store: storeMock }));
vi.mock("../../state/sync", () => ({ sync: syncMock }));
vi.mock("../../state/toast", () => ({ toast: toastMock }));
// The panel inherits the server-resolved profile image layer; there is no
// client-side baseline any more, so the cache starts empty and the loader is
// the only source.
vi.mock("../../state/effective", () => ({
  cachedEffectiveConfig: () => undefined,
  loadEffectiveConfig: effectiveMock.load,
}));

import "./chat-images-panel";
import type { ChatImagesPanel } from "./chat-images-panel";

const connections: Connection[] = [
  { id: 2, type: "image", name: "image-target", api_id: 1, config: { model: "img" } },
  { id: 3, type: "chat", name: "chat-model", api_id: 1, config: { model: "chat" } },
];

function info(overrides: Partial<ChatInfo> = {}): ChatInfo {
  return {
    id: 7,
    universe: "CYOA",
    created_at: 1,
    last_activity: 1,
    turns: 0,
    image: {
      image_connection: 2,
      image_text_connection: 0,
      image_style: "",
      focus: "freefocus",
      focus_text: "",
      max_tokens: 4000,
      max_turns: 8,
      image_textgen_pre: "PRE",
      image_textgen_post: "POST",
      image_width: 640,
      image_height: 1024,
      image_steps: 28,
      image_cfg: 6.5,
      image_prompt: "{{prompt}}",
      image_negativeprompt: "",
      trust_proxy: false,
    },
    image_inherited: {
      image_connection: 2,
      image_text_connection: 0,
      image_style: "",
      focus: "freefocus",
      focus_text: "",
      max_tokens: 4000,
      max_turns: 8,
      image_textgen_pre: "PRE",
      image_textgen_post: "POST",
      image_width: 1024,
      image_height: 1024,
      image_steps: 28,
      image_cfg: 6.5,
      image_prompt: "{{prompt}}",
      image_negativeprompt: "",
      trust_proxy: false,
    },
    image_overrides: { image_width: 640 },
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
  apiMock.connections.list.mockResolvedValue({ connections });
  const el = document.createElement("chat-images-panel") as ChatImagesPanel;
  el.chatId = 7;
  document.body.appendChild(el);
  await el.updateComplete;
  await vi.waitFor(() => {
    // Wait for the shared connections load to land as well as the chat data.
    const text = el.shadowRoot?.textContent ?? "";
    const picker = el.shadowRoot
      ?.querySelector("label.field ui-picker") as (HTMLElement & {
      items?: Array<{ label: string }>;
    }) | null;
    if (!text.includes("Connections") || !picker?.items?.some((item) => item.label === "image-target")) {
      throw new Error("not loaded");
    }
  });
  return el;
}

beforeEach(() => {
  apiMock.chats.get.mockReset();
  apiMock.chats.updateSettings.mockReset();
  apiMock.connections.list.mockReset();
  storeMock.refreshChatSettings.mockClear();
  storeMock.setChatInfo.mockClear();
  syncMock.post.mockReset();
  toastMock.mockReset();
  effectiveMock.load.mockReset();
  effectiveMock.load.mockResolvedValue({ image: {} });
});

afterEach(() => {
  document.body.innerHTML = "";
  storeMock.reset();
});

describe("chat images panel", () => {
  it("hydrates from the store without a direct chat read", async () => {
    const el = await mount(info());

    expect(el.shadowRoot!.textContent).toContain("Connections");
    expect(apiMock.chats.get).not.toHaveBeenCalled();
    expect(storeMock.refreshChatSettings).not.toHaveBeenCalled();
  });

  it("repaints a store update while a dirty draft survives", async () => {
    const el = await mount(info());
    const root = el.shadowRoot!;
    const input = field(root, "width").querySelector("input") as HTMLInputElement;
    input.value = "768";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await el.updateComplete;

    storeMock.setChatInfo(
      info({
        image: { ...info().image!, image_width: 900 },
        image_inherited: { ...info().image_inherited!, image_width: 900 },
        image_overrides: { image_width: 900 },
      }),
    );
    await el.updateComplete;

    expect((field(root, "width").querySelector("input") as HTMLInputElement).value).toBe("768");
    expect(field(root, "width").textContent).toContain("Default: 900");
    expect(apiMock.chats.get).not.toHaveBeenCalled();
  });

  it("shows an inherited field and saves a sparse override", async () => {
    const el = await mount(info());
    const root = el.shadowRoot!;
    const width = field(root, "width");
    expect(width.textContent).toContain("override");

    const input = width.querySelector("input") as HTMLInputElement;
    input.value = "768";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await el.updateComplete;

    const save = [...root.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("save image overrides"),
    ) as HTMLButtonElement;
    save.click();
    await vi.waitFor(() => expect(apiMock.chats.updateSettings).toHaveBeenCalled());
    expect(apiMock.chats.updateSettings).toHaveBeenCalledWith(7, {
      image: { image_width: 768 },
    });
  });

  it("resets a field through the clear list", async () => {
    const el = await mount(info());
    const root = el.shadowRoot!;
    const width = field(root, "width");
    const reset = [...width.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("reset"),
    ) as HTMLButtonElement;
    reset.click();
    await el.updateComplete;

    const save = [...root.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("save image overrides"),
    ) as HTMLButtonElement;
    save.click();
    await vi.waitFor(() => expect(apiMock.chats.updateSettings).toHaveBeenCalled());
    expect(apiMock.chats.updateSettings).toHaveBeenCalledWith(7, {
      image: { clear: ["image_width"] },
    });
  });
});
