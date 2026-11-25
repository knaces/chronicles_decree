// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import "./ui-slider";
import type { UiSlider } from "./ui-slider";

async function mount(attrs: Partial<UiSlider> = {}): Promise<UiSlider> {
  const el = document.createElement("ui-slider") as UiSlider;
  Object.assign(el, attrs);
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("ui-slider", () => {
  it("emits input and change values", async () => {
    const el = await mount({ value: 40, min: 0, max: 100, step: 5 });
    const values: number[] = [];
    el.addEventListener("input", (event) => values.push((event as CustomEvent<number>).detail));
    el.addEventListener("change", (event) => values.push((event as CustomEvent<number>).detail));
    const input = el.shadowRoot!.querySelector("input")!;
    input.value = "65";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    expect(values).toEqual([65, 65]);
    expect(el.value).toBe(65);
  });

  it("renders a label/value and respects disabled", async () => {
    const el = await mount({ label: "Keep", value: 50, showValue: true });
    expect(el.shadowRoot!.textContent).toContain("Keep");
    expect(el.shadowRoot!.querySelector(".value")!.textContent).toBe("50");
    el.disabled = true;
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector("input")!.disabled).toBe(true);
  });
});
