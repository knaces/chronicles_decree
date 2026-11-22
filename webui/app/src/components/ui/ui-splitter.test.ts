// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "./ui-splitter";
import type { UISplitter } from "./ui-splitter";

const memory = new Map<string, string>();
const memoryStorage = {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => void memory.set(key, String(value)),
  removeItem: (key: string) => void memory.delete(key),
  clear: () => memory.clear(),
  key: (index: number) => [...memory.keys()][index] ?? null,
  get length() {
    return memory.size;
  },
};

beforeEach(() => {
  memory.clear();
  vi.stubGlobal("localStorage", memoryStorage);
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function mount(overrides: Partial<UISplitter> = {}): Promise<UISplitter> {
  const el = document.createElement("ui-splitter") as UISplitter;
  el.axis = "x";
  el.value = 300;
  el.min = 200;
  el.max = 400;
  el.defaultValue = 300;
  Object.assign(el, overrides);
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

function bar(el: UISplitter): HTMLElement {
  return el.shadowRoot!.querySelector(".bar") as HTMLElement;
}

describe("ui splitter", () => {
  it("emits resize on arrow keys and clamps to the bounds", async () => {
    const el = await mount();
    const values: number[] = [];
    el.addEventListener("resize", (e) =>
      values.push((e as unknown as CustomEvent<number>).detail),
    );
    bar(el).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(values.at(-1)).toBe(312);
    bar(el).dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    expect(values.at(-1)).toBe(400);
    bar(el).dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    expect(values.at(-1)).toBe(200);
  });

  it("resets to the default on double-click", async () => {
    const el = await mount();
    bar(el).dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    bar(el).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await el.updateComplete;
    expect(bar(el).getAttribute("aria-valuenow")).toBe("300");
  });

  it("restores and persists a stored size", async () => {
    localStorage.setItem("test.split", "275");
    const el = await mount({ storageKey: "test.split" });
    await el.updateComplete;
    expect(bar(el).getAttribute("aria-valuenow")).toBe("275");
    bar(el).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(localStorage.getItem("test.split")).toBe("287");
  });
});
