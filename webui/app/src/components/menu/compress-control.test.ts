// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

const storeMock = vi.hoisted(() => ({
  compressorConfig: { enabled: false, rate: 0.6 },
  subscribe: vi.fn(() => () => {}),
}));

vi.mock("../../state/store", () => ({ store: storeMock }));

import "./compress-control";
import type { CompressControl } from "./compress-control";

async function mount(stack = false): Promise<CompressControl> {
  const el = document.createElement("compress-control") as CompressControl;
  el.stack = stack;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
  storeMock.compressorConfig = { enabled: false, rate: 0.6 };
});

describe("compress control", () => {
  it("renders the toggle and hides the rate while compression is off", async () => {
    const el = await mount();
    expect(el.shadowRoot!.textContent).toContain("Compress: off");
    expect(el.shadowRoot!.querySelector("ui-slider")).toBeNull();
  });

  it("reflects the stored rate and emits percent changes as a 0-1 rate", async () => {
    storeMock.compressorConfig.enabled = true;
    const el = await mount(true);
    expect(el.hasAttribute("stack")).toBe(true);
    expect(el.shadowRoot!.textContent).toContain("rate 60%");
    const rates: number[] = [];
    el.addEventListener("compressor-rate", (e) => rates.push((e as CustomEvent<number>).detail));
    const slider = el.shadowRoot!.querySelector("ui-slider") as HTMLElement;
    const input = slider.shadowRoot!.querySelector('input[type="range"]') as HTMLInputElement;
    expect(input.value).toBe("60");
    input.value = "75";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    expect(rates).toEqual([0.75]);
  });

  it("toggles through the shared menu command", async () => {
    const el = await mount();
    let toggled = 0;
    el.addEventListener("toggle-compressor", () => toggled++);
    el.shadowRoot!.querySelector("button")!.click();
    expect(toggled).toBe(1);
  });
});
