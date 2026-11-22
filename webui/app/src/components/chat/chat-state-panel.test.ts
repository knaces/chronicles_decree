// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  chats: {
    state: vi.fn(),
    putState: vi.fn(),
    updateSettings: vi.fn(),
  },
}));
const toastMock = vi.hoisted(() => vi.fn());

vi.mock("../../api/client", () => ({ api: apiMock }));
vi.mock("../../state/toast", () => ({ toast: toastMock }));

import "./chat-state-panel";
import type { ChatStatePanel } from "./chat-state-panel";

function state(entries: ChatStatePanel["_entries"] = []) {
  return { entries, enabled: true };
}

async function mount(entries: Parameters<typeof state>[0] = []): Promise<ChatStatePanel> {
  apiMock.chats.state.mockResolvedValue(state(entries));
  apiMock.chats.putState.mockImplementation(async (_id: number, list: unknown[]) =>
    state(list as ChatStatePanel["_entries"]),
  );
  const el = document.createElement("chat-state-panel") as ChatStatePanel;
  el.chatId = 1;
  document.body.appendChild(el);
  await el.updateComplete;
  await vi.waitFor(() => expect(el._entries.length).toBe(entries.length));
  return el;
}

beforeEach(() => {
  apiMock.chats.state.mockReset();
  apiMock.chats.putState.mockReset();
  apiMock.chats.updateSettings.mockReset();
  toastMock.mockReset();
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("chat state panel", () => {
  it("puts the enable switch and name on one row and drops the order field", async () => {
    const el = await mount([
      { name: "Scene", text: "A dark hall.", section: "volatile", order: 10, enabled: true },
    ]);
    const root = el.shadowRoot!;
    const head = root.querySelector(".entry-head")!;
    expect(head.querySelector("ui-toggle")?.getAttribute("label")).toBe("enabled");
    expect((head.querySelector(".entry-name") as HTMLInputElement).value).toBe("Scene");
    expect(head.querySelector(".entry-index")?.textContent).toContain("#1");
    expect(root.querySelector('input[type="number"]')).toBeNull();
    expect(root.textContent).toContain("model-writable");
    const helps = [...root.querySelectorAll("ui-help")] as unknown as Array<{ text: string }>;
    expect(helps.some((help) => help.text.includes("<state>"))).toBe(true);
  });

  it("collapses a note to its header row", async () => {
    const el = await mount([
      { name: "Scene", text: "A dark hall.", section: "volatile", order: 10, enabled: true },
    ]);
    const root = el.shadowRoot!;
    expect(root.querySelector("textarea")).toBeTruthy();
    root.querySelector<HTMLButtonElement>('button[title="collapse note"]')!.click();
    await el.updateComplete;
    expect(root.querySelector("textarea")).toBeNull();
    expect(root.querySelector(".entry-name")).toBeTruthy();
  });

  it("autosaves edits in display order", async () => {
    const el = await mount([
      { name: "Scene", text: "", section: "volatile", order: 0, enabled: true },
      { name: "Clock", text: "", section: "static", order: 10, enabled: true },
    ]);
    const name = el.shadowRoot!.querySelector<HTMLInputElement>(".entry-name")!;
    name.value = "Scene updated";
    name.dispatchEvent(new Event("input", { bubbles: true }));

    await vi.waitFor(() => expect(apiMock.chats.putState).toHaveBeenCalled(), { timeout: 1500 });
    const [, entries] = apiMock.chats.putState.mock.calls[0];
    expect(entries.map((entry: { name: string }) => entry.name)).toEqual([
      "Scene updated",
      "Clock",
    ]);
    expect(entries.map((entry: { order: number }) => entry.order)).toEqual([0, 10]);
  });

  it("reorders with the arrow buttons and persists the new order", async () => {
    const el = await mount([
      { name: "Scene", text: "", section: "volatile", order: 0, enabled: true },
      { name: "Clock", text: "", section: "static", order: 10, enabled: true },
    ]);
    const root = el.shadowRoot!;
    const down = root.querySelector<HTMLButtonElement>('button[title="move down"]')!;
    down.click();
    await el.updateComplete;
    expect(el._entries.map((entry) => entry.name)).toEqual(["Clock", "Scene"]);
    await vi.waitFor(() => expect(apiMock.chats.putState).toHaveBeenCalled(), { timeout: 1500 });
    const [, entries] = apiMock.chats.putState.mock.calls[0];
    expect(entries.map((entry: { order: number }) => entry.order)).toEqual([0, 10]);
  });

  it("flushes a pending edit when the overlay closes", async () => {
    const el = await mount([
      { name: "Scene", text: "", section: "volatile", order: 0, enabled: true },
    ]);
    const name = el.shadowRoot!.querySelector<HTMLInputElement>(".entry-name")!;
    name.value = "Flushed";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    expect(apiMock.chats.putState).not.toHaveBeenCalled();
    el.remove();
    await vi.waitFor(() => expect(apiMock.chats.putState).toHaveBeenCalledTimes(1));
    const [, entries] = apiMock.chats.putState.mock.calls[0];
    expect(entries[0].name).toBe("Flushed");
  });

  it("keeps newer edits when an earlier save is still in flight", async () => {
    const el = await mount([
      { name: "Scene", text: "", section: "volatile", order: 0, enabled: true },
    ]);
    let resolveFirst!: (value: unknown) => void;
    apiMock.chats.putState.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveFirst = resolve;
      }),
    );
    const name = el.shadowRoot!.querySelector<HTMLInputElement>(".entry-name")!;
    name.value = "First";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(apiMock.chats.putState).toHaveBeenCalledTimes(1), {
      timeout: 1500,
    });
    name.value = "Second";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    resolveFirst(
      state([{ name: "First", text: "", section: "volatile", order: 0, enabled: true }]),
    );
    await vi.waitFor(() => expect(apiMock.chats.putState).toHaveBeenCalledTimes(2), {
      timeout: 2500,
    });
    expect(el._entries[0].name).toBe("Second");
  });
});
