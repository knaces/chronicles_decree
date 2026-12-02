// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Node 22 exposes an experimental global `localStorage` that shadows the
// happy-dom mirror, so the tests install an explicit in-memory one.
const storage = vi.hoisted(() => {
  const data = new Map<string, string>();
  const mirror: Storage = {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => void data.delete(key),
    setItem: (key, value) => void data.set(key, value),
  };
  Object.defineProperty(globalThis, "localStorage", { value: mirror, configurable: true });
  return mirror;
});

// Child panels own their own behavior; this test pins the shell's layout wiring.
vi.mock("./chat-history", () => ({}));
vi.mock("./current-turn-panel", () => ({}));
vi.mock("./chat-search-panel", () => ({}));
vi.mock("./budget-bar", () => ({}));
vi.mock("./media-rail", () => ({}));
vi.mock("./activity-panel", () => ({}));
vi.mock("./prompt-bar", () => ({}));
vi.mock("./party-manager", () => ({}));
vi.mock("../ui/ui-splitter", () => ({}));

vi.mock("../../state/store", () => ({
  store: {
    context: null,
    subscribe: vi.fn(() => () => {}),
  },
}));

vi.mock("../../state/profile", () => ({
  loadProfile: vi.fn(async () => ({ name: "", note: "", config: {} })),
  configObject: (profile: { config?: Record<string, unknown> }, key: string) =>
    (profile.config?.[key] as Record<string, unknown>) ?? {},
  saveUserConfig: vi.fn(async () => ({})),
}));

vi.mock("../../state/layout", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/layout")>();
  return { ...actual, saveLayout: vi.fn(async () => {}) };
});

import "./chat-workspace";
import type { ChatWorkspace } from "./chat-workspace";
import { LAYOUT_DEFAULTS, layoutConfig, saveLayout, setLayout } from "../../state/layout";

type SizedElement = HTMLElement & { value: number };

beforeEach(() => {
  vi.useFakeTimers();
  storage.clear();
  setLayout(LAYOUT_DEFAULTS);
  vi.mocked(saveLayout).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

async function mount(): Promise<ChatWorkspace> {
  const el = document.createElement("chat-workspace") as ChatWorkspace;
  el.activityOpen = true;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

function splitters(el: ChatWorkspace, axis: "x" | "y"): SizedElement[] {
  return [...el.shadowRoot!.querySelectorAll(`ui-splitter[axis="${axis}"]`)] as SizedElement[];
}

function resize(target: SizedElement, value: number): void {
  target.dispatchEvent(new CustomEvent("resize", { detail: value }));
}

describe("chat workspace layout", () => {
  it("renders rail and prompt sizes from the layout store", async () => {
    setLayout({ partyWidth: 300, activityWidth: 320, promptHeight: 180 });
    const el = await mount();

    const main = el.shadowRoot!.querySelector("main") as HTMLElement;
    expect(main.style.getPropertyValue("--party-w")).toBe("300px");
    expect(main.style.getPropertyValue("--activity-w")).toBe("320px");
    expect(splitters(el, "x")[0].value).toBe(300);
    expect(splitters(el, "y")[0].value).toBe(180);
    expect(splitters(el, "x")[1].value).toBe(320);
    const promptBar = el.shadowRoot!.querySelector("prompt-bar") as HTMLElement;
    expect(promptBar.style.getPropertyValue("--prompt-h")).toBe("180px");
  });

  it("updates the store on resize and persists only after the debounce", async () => {
    const el = await mount();
    resize(splitters(el, "x")[0], 340);
    await el.updateComplete;

    expect(layoutConfig().partyWidth).toBe(340);
    const main = el.shadowRoot!.querySelector("main") as HTMLElement;
    expect(main.style.getPropertyValue("--party-w")).toBe("340px");
    expect(JSON.parse(storage.getItem("chronicles.layout")!)).toMatchObject({
      partyWidth: 340,
    });
    expect(saveLayout).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(299);
    expect(saveLayout).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(saveLayout).toHaveBeenCalledTimes(1);
    expect(saveLayout).toHaveBeenCalledWith({ partyWidth: 340 });
  });

  it("coalesces consecutive resizes into one save", async () => {
    const el = await mount();
    resize(splitters(el, "x")[0], 340);
    resize(splitters(el, "y")[0], 220);
    await vi.advanceTimersByTimeAsync(300);

    expect(layoutConfig()).toMatchObject({ partyWidth: 340, promptHeight: 220 });
    expect(saveLayout).toHaveBeenCalledTimes(1);
    expect(saveLayout).toHaveBeenCalledWith({ partyWidth: 340, promptHeight: 220 });
  });
});
