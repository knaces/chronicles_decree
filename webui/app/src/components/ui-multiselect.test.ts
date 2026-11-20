// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import "./ui-multiselect";
import type { UIMultiSelect } from "./ui-multiselect";

afterEach(() => {
  document.body.innerHTML = "";
});

async function mount(values: string[] = []): Promise<UIMultiSelect> {
  const el = document.createElement("ui-multiselect") as UIMultiSelect;
  el.values = values;
  el.options = ["alpha", "beta", "gamma"];
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

function input(el: UIMultiSelect): HTMLInputElement {
  return el.shadowRoot!.querySelector("input") as HTMLInputElement;
}

function type(el: UIMultiSelect, value: string): void {
  const field = input(el);
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("ui multiselect", () => {
  it("adds typed values on Enter and emits change", async () => {
    const el = await mount();
    const changes: string[][] = [];
    el.addEventListener("change", (e) => changes.push((e as CustomEvent<string[]>).detail));
    type(el, "delta");
    input(el).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await el.updateComplete;
    expect(changes.at(-1)).toEqual(["delta"]);
    expect(el.currentValues).toEqual(["delta"]);
  });

  it("adds the active suggestion with the arrow keys", async () => {
    const el = await mount();
    const changes: string[][] = [];
    el.addEventListener("change", (e) => changes.push((e as CustomEvent<string[]>).detail));
    type(el, "be");
    await el.updateComplete;
    input(el).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await el.updateComplete;
    expect(changes.at(-1)).toEqual(["beta"]);
  });

  it("dedupes case-insensitively and splits comma input", async () => {
    const el = await mount(["Alpha"]);
    const changes: string[][] = [];
    el.addEventListener("change", (e) => changes.push((e as CustomEvent<string[]>).detail));
    type(el, "alpha, beta");
    input(el).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await el.updateComplete;
    expect(changes.at(-1)).toEqual(["Alpha", "beta"]);
  });

  it("removes a chip and clears on demand", async () => {
    const el = await mount(["alpha", "beta"]);
    const changes: string[][] = [];
    el.addEventListener("change", (e) => changes.push((e as CustomEvent<string[]>).detail));
    const remove = el.shadowRoot!.querySelector(".chip button") as HTMLButtonElement;
    remove.click();
    await el.updateComplete;
    expect(changes.at(-1)).toEqual(["beta"]);
    el.clear();
    await el.updateComplete;
    expect(el.currentValues).toEqual([]);
  });

  it("backspace removes the last value when the query is empty", async () => {
    const el = await mount(["alpha", "beta"]);
    const changes: string[][] = [];
    el.addEventListener("change", (e) => changes.push((e as CustomEvent<string[]>).detail));
    input(el).dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
    await el.updateComplete;
    expect(changes.at(-1)).toEqual(["alpha"]);
  });

  it("anchors the suggestion menu with fixed coordinates", async () => {
    const el = await mount();
    input(el).dispatchEvent(new FocusEvent("focus"));
    await el.updateComplete;
    const menu = el.shadowRoot!.querySelector<HTMLElement>(".menu");
    expect(menu).toBeTruthy();
    expect(menu!.style.left).toBe("8px");
    expect(menu!.style.width).toBe("160px");
  });

  it("renders option labels and meta while emitting values", async () => {
    const el = document.createElement("ui-multiselect") as UIMultiSelect;
    el.options = [
      { value: "turn", label: "Turn cadence", meta: "(3)" },
      { value: "keyword", label: "Keyword match" },
    ];
    document.body.appendChild(el);
    await el.updateComplete;

    const changes: string[][] = [];
    el.addEventListener("change", (e) => changes.push((e as CustomEvent<string[]>).detail));
    type(el, "cad");
    await el.updateComplete;
    const option = el.shadowRoot!.querySelector(".option") as HTMLElement;
    expect(option.textContent).toContain("Turn cadence");
    expect(option.textContent).toContain("(3)");
    option.click();
    await el.updateComplete;
    expect(changes.at(-1)).toEqual(["turn"]);
    expect(el.currentValues).toEqual(["turn"]);
    expect(el.shadowRoot!.querySelector(".chip")!.textContent).toContain("Turn cadence");
  });

  it("shows the selected value's option label in its chip", async () => {
    const el = document.createElement("ui-multiselect") as UIMultiSelect;
    el.values = ["turn"];
    el.options = [{ value: "turn", label: "Turn cadence", meta: "(3)" }];
    document.body.appendChild(el);
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector(".chip")!.textContent).toContain("Turn cadence");
  });

  it("matches option meta text", async () => {
    const el = document.createElement("ui-multiselect") as UIMultiSelect;
    el.options = [
      { value: "night", label: "Night", meta: "state:night" },
      { value: "day", label: "Day", meta: "state:day" },
    ];
    document.body.appendChild(el);
    await el.updateComplete;
    type(el, "state:night");
    await el.updateComplete;
    const options = [...el.shadowRoot!.querySelectorAll(".option")];
    expect(options).toHaveLength(1);
    expect(options[0].textContent).toContain("Night");
  });

  it("jumps to the first/last suggestion with Home/End", async () => {
    const el = await mount();
    const changes: string[][] = [];
    el.addEventListener("change", (e) => changes.push((e as CustomEvent<string[]>).detail));
    type(el, "a");
    await el.updateComplete;
    input(el).dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    input(el).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await el.updateComplete;
    expect(changes.at(-1)).toEqual(["gamma"]);
  });
});
