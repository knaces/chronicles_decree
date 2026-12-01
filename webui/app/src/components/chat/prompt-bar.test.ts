// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

// The composer only needs the active-chat flag and a quiet store; the rest of
// the surface is irrelevant to the responsive/Enter behavior pinned here.
vi.mock("../../state/store", () => ({
  store: {
    activeChatId: 1,
    turns: [],
    drafts: {},
    generation: { streaming: false },
    queue: [],
    promptDraft: null,
    subscribe: () => () => {},
  },
}));
vi.mock("../../api/client", () => ({ api: {} }));
vi.mock("../../state/sync", () => ({
  sync: { post: vi.fn(), on: () => () => {} },
}));
vi.mock("../../state/toast", () => ({ toast: vi.fn() }));
vi.mock("../../state/generation-control", () => ({ cancelActiveGeneration: vi.fn(async () => 1) }));
vi.mock("../../state/quick-replies", () => ({
  loadQuickReplies: vi.fn(async () => {}),
  quickRepliesSnapshot: () => [],
  quickReplySuggestions: () => [],
  subscribeQuickReplies: () => () => {},
  findQuickReply: () => null,
}));
vi.mock("../../state/selection", () => ({
  beginSelection: vi.fn(),
  cancelSelection: vi.fn(),
  selectedCount: () => 0,
  selectionState: () => ({ active: false, fromTurnId: null }),
  subscribeSelection: () => () => {},
}));
vi.mock("../overlays/prompt-dialog", () => ({ confirmAction: vi.fn(async () => true) }));
vi.mock("../overlays/command-help", () => ({}));
vi.mock("../menu/app-menu", () => ({}));

import "./prompt-bar";
import type { PromptBar } from "./prompt-bar";
import { store } from "../../state/store";
import { composerPrefs } from "../../state/composer";
import { cancelActiveGeneration } from "../../state/generation-control";

function pointerMatcher(coarse: boolean) {
  return vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: coarse && query.includes("coarse"),
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  );
}

async function mount(): Promise<PromptBar> {
  const el = document.createElement("prompt-bar") as PromptBar;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

function type(el: PromptBar, text: string): HTMLTextAreaElement {
  const area = el.shadowRoot!.querySelector("textarea") as HTMLTextAreaElement;
  area.value = text;
  area.dispatchEvent(new Event("input", { bubbles: true }));
  return area;
}

function pressEnter(area: HTMLTextAreaElement): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
  });
  area.dispatchEvent(event);
  return event;
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  store.generation.streaming = false;
  store.queue = [];
  composerPrefs.set({ confirm_cancel: true });
});

describe("prompt bar mobile composer", () => {
  it("renders a dedicated send button and a newline Enter-key hint", async () => {
    const el = await mount();
    const root = el.shadowRoot!;
    expect(root.querySelector("button.send")?.textContent?.trim()).toBe("Send");
    // The textarea asks the touch keyboard for a newline key; the button sends.
    expect(root.querySelector("textarea")?.getAttribute("enterkeyhint")).toBe("enter");
  });

  it("sends on Enter for a fine pointer", async () => {
    pointerMatcher(false);
    const el = await mount();
    const area = type(el, "hello");
    const sent: string[] = [];
    el.addEventListener("send-prompt", (e) => sent.push((e as CustomEvent<string>).detail));
    const event = pressEnter(area);
    expect(event.defaultPrevented).toBe(true);
    expect(sent).toEqual(["hello"]);
  });

  it("wraps the slash autocomplete with the shared active-index helper", async () => {
    const el = await mount();
    const area = type(el, "/");
    await el.updateComplete;
    const rows = () => [...el.shadowRoot!.querySelectorAll(".suggest-row")];
    expect(rows().length).toBeGreaterThan(1);
    expect(rows()[0].getAttribute("aria-selected")).toBe("true");

    const down = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      bubbles: true,
      cancelable: true,
    });
    area.dispatchEvent(down);
    await el.updateComplete;
    expect(down.defaultPrevented).toBe(true);
    expect(rows()[1].getAttribute("aria-selected")).toBe("true");

    area.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }),
    );
    await el.updateComplete;
    expect(rows()[0].getAttribute("aria-selected")).toBe("true");

    area.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }),
    );
    await el.updateComplete;
    expect(rows()[rows().length - 1].getAttribute("aria-selected")).toBe("true");
  });

  it("keeps Enter as a newline on a touch-first device", async () => {
    pointerMatcher(true);
    const el = await mount();
    const area = type(el, "first line");
    const sent: string[] = [];
    el.addEventListener("send-prompt", (e) => sent.push((e as CustomEvent<string>).detail));
    const event = pressEnter(area);
    expect(event.defaultPrevented).toBe(false);
    expect(sent).toEqual([]);
    // The send button remains the submit path.
    el.shadowRoot!.querySelector<HTMLButtonElement>("button.send")!.click();
    expect(sent).toEqual(["first line"]);
  });

  it("shows Stop & Send while active and sends after cancelling", async () => {
    composerPrefs.set({ confirm_cancel: false });
    store.generation.streaming = true;
    const el = await mount();
    const sent: string[] = [];
    el.addEventListener("send-prompt", (e) => sent.push((e as CustomEvent<string>).detail));
    type(el, "next prompt");
    await el.updateComplete;
    const button = el.shadowRoot!.querySelector<HTMLButtonElement>("button.send")!;
    expect(button.textContent?.trim()).toBe("Stop & Send");
    button.click();
    await vi.waitFor(() => expect(cancelActiveGeneration).toHaveBeenCalledWith(1));
    await vi.waitFor(() => expect(sent).toEqual(["next prompt"]));
  });

  it("shows Stop with an empty composer and does not send", async () => {
    composerPrefs.set({ confirm_cancel: false });
    store.generation.streaming = true;
    const el = await mount();
    const sent: string[] = [];
    el.addEventListener("send-prompt", (e) => sent.push((e as CustomEvent<string>).detail));
    const button = el.shadowRoot!.querySelector<HTMLButtonElement>("button.send")!;
    expect(button.textContent?.trim()).toBe("Stop");
    button.click();
    await vi.waitFor(() => expect(cancelActiveGeneration).toHaveBeenCalledWith(1));
    expect(sent).toEqual([]);
  });
});
