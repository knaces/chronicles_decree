// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import "./ui-picker";
import type {
  PickerChangeDetail,
  PickerKey,
  PickerOption,
  UIPicker,
} from "./ui-picker";

const items: PickerOption[] = [
  { key: 0, label: "original user", meta: "no persona" },
  { key: 1, label: "Mira", meta: "scout", keywords: ["ranger"] },
  { key: 2, label: "Doc", badge: "3" },
  { key: 3, label: "Disabled", disabled: true },
];

async function settle(el: UIPicker): Promise<void> {
  await el.updateComplete;
  await new Promise((resolve) => setTimeout(resolve, 0));
  await el.updateComplete;
}

async function mount(props: Partial<UIPicker> = {}): Promise<UIPicker> {
  const el = document.createElement("ui-picker") as UIPicker;
  el.items = items;
  Object.assign(el, props);
  document.body.appendChild(el);
  await settle(el);
  return el;
}

async function mountMulti(
  props: Partial<UIPicker> = {},
  values: PickerKey[] = [],
): Promise<UIPicker> {
  const el = document.createElement("ui-picker") as UIPicker;
  el.multiple = true;
  el.items = ["alpha", "beta", "gamma"];
  el.values = values;
  Object.assign(el, props);
  document.body.appendChild(el);
  await settle(el);
  return el;
}

function optionRows(el: UIPicker): HTMLElement[] {
  return [...el.shadowRoot!.querySelectorAll<HTMLElement>("ui-picker-option")];
}

function rowLabel(row: HTMLElement): string {
  return row.shadowRoot!.querySelector(".label")!.textContent ?? "";
}

function input(el: UIPicker): HTMLInputElement {
  return el.shadowRoot!.querySelector(".chip-input") as HTMLInputElement;
}

function type(el: UIPicker, value: string): void {
  const field = input(el);
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("ui-picker single", () => {
  it("shows the placeholder and then the selected label", async () => {
    const el = await mount({ placeholder: "pick one" });
    expect(el.shadowRoot!.querySelector(".value")!.textContent).toContain("pick one");
    el.value = 1;
    await settle(el);
    expect(el.shadowRoot!.querySelector(".value")!.textContent).toContain("Mira");
  });

  it("opens the dropdown and selects an option", async () => {
    const el = await mount();
    const changes: PickerChangeDetail[] = [];
    el.addEventListener("change", (event) =>
      changes.push((event as CustomEvent<PickerChangeDetail>).detail),
    );
    await el.open();
    await settle(el);
    expect(optionRows(el)).toHaveLength(4);
    expect(optionRows(el)[0].getAttribute("role")).toBe("option");
    expect(optionRows(el)[0].getAttribute("aria-selected")).toBe("false");
    optionRows(el)[1].click();
    await settle(el);
    expect(el.value).toBe(1);
    expect(changes).toEqual([{ key: 1, option: items[1] }]);
    expect(el.shadowRoot!.querySelector(".dropdown")).toBeNull();
  });

  it("keeps the menu open while a pointer press blurs the trigger", async () => {
    const el = await mount({ searchable: true });
    await el.open();
    await settle(el);
    const search = el.shadowRoot!.querySelector<HTMLInputElement>("#picker-search")!;
    search.focus();
    const row = optionRows(el)[1].shadowRoot!.querySelector(".row")!;
    row.dispatchEvent(new Event("pointerdown", { bubbles: true, composed: true }));
    search.dispatchEvent(new FocusEvent("focusout", { bubbles: true, composed: true }));
    expect(el.shadowRoot!.querySelector(".dropdown")).toBeTruthy();
    row.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    await settle(el);
    expect(el.value).toBe(1);
    expect(el.shadowRoot!.querySelector(".dropdown")).toBeNull();
  });

  it("keeps a non-searchable menu open when the trigger blurs", async () => {
    const el = await mount();
    await el.open();
    await settle(el);
    const trigger = el.shadowRoot!.querySelector<HTMLButtonElement>(".trigger")!;
    trigger.focus();
    const row = optionRows(el)[1].shadowRoot!.querySelector(".row")!;
    row.dispatchEvent(new Event("pointerdown", { bubbles: true, composed: true }));
    trigger.dispatchEvent(new FocusEvent("focusout", { bubbles: true, composed: true }));
    expect(el.shadowRoot!.querySelector(".dropdown")).toBeTruthy();
    row.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    await settle(el);
    expect(el.value).toBe(1);
    expect(el.shadowRoot!.querySelector(".dropdown")).toBeNull();
  });

  it("filters options through the search box", async () => {
    const el = await mount({ searchable: true, searchPlaceholder: "find" });
    await el.open();
    await settle(el);
    const search = el.shadowRoot!.querySelector<HTMLInputElement>("#picker-search")!;
    expect(search).toBeTruthy();
    search.value = "ranger";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await settle(el);
    expect(optionRows(el).map(rowLabel)).toEqual(["Mira"]);
  });

  it("emits select-action from the right button without opening", async () => {
    const el = await mount({ actionLabel: "attach" });
    let actions = 0;
    el.addEventListener("select-action", () => actions++);
    const action = el.shadowRoot!.querySelector<HTMLButtonElement>(".action")!;
    expect(action.textContent).toContain("attach");
    action.click();
    await settle(el);
    expect(actions).toBe(1);
    expect(el.shadowRoot!.querySelector(".dropdown")).toBeNull();
  });

  it("navigates with the keyboard and skips disabled options", async () => {
    const el = await mount();
    await el.open();
    await settle(el);
    el.shadowRoot!.querySelector(".select")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, composed: true }),
    );
    await settle(el);
    el.shadowRoot!.querySelector(".select")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, composed: true }),
    );
    await settle(el);
    expect(el.value).toBe(1);
  });

  it("exposes the active option through aria-activedescendant", async () => {
    const el = await mount();
    await el.open();
    await settle(el);
    const active = el.shadowRoot!.querySelector(".trigger")!.getAttribute("aria-activedescendant");
    expect(active).toBe(`${(el as unknown as { listId: string }).listId}-opt-0`);
  });

  it("virtualizes long option lists", async () => {
    const many = Array.from({ length: 200 }, (_, index) => ({ key: index, label: `item ${index}` }));
    const el = await mount({ items: many, virtual: true });
    await el.open();
    await settle(el);
    const scroller = el.shadowRoot!.querySelector("virtual-scroller") as HTMLElement | null;
    expect(scroller).toBeTruthy();
    const rows = scroller!.shadowRoot!.querySelectorAll("ui-picker-option");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(200);
  });

  it("create mode emits a custom value and still picks catalog options", async () => {
    const el = await mount({ create: true });
    const changes: PickerChangeDetail[] = [];
    el.addEventListener("change", (event) =>
      changes.push((event as CustomEvent<PickerChangeDetail>).detail),
    );

    const field = el.shadowRoot!.querySelector<HTMLInputElement>(".trigger-input")!;
    field.value = "custom-model";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await settle(el);
    expect(changes.at(-1)).toEqual({ key: "custom-model", custom: true });

    el.close();
    await settle(el);
    await el.open();
    await settle(el);
    optionRows(el)[1].click();
    await settle(el);
    expect(el.value).toBe(1);
    expect(changes.at(-1)).toEqual({ key: 1, option: items[1] });
    expect(el.shadowRoot!.querySelector<HTMLInputElement>(".trigger-input")!.value).toBe("Mira");
  });

  it("does not render an editable trigger unless create is set", async () => {
    const el = await mount();
    expect(el.shadowRoot!.querySelector(".trigger-input")).toBeNull();
    expect(el.shadowRoot!.querySelector(".trigger")).toBeTruthy();
  });

  it("emits a per-option action without selecting the row", async () => {
    const withAction: PickerOption[] = [
      { key: "a", label: "A", tooltip: "first", actions: [{ label: "copy" }] },
    ];
    const el = await mount({ items: withAction });
    let actions = 0;
    el.addEventListener("option-action", () => actions++);
    await el.open();
    await settle(el);
    const row = optionRows(el)[0];
    expect(row.getAttribute("title")).toBeNull();
    const action = row.shadowRoot!.querySelector<HTMLButtonElement>(".action")!;
    action.click();
    await settle(el);
    expect(actions).toBe(1);
    expect(el.value).toBeNull();
  });
});

describe("ui-picker multiple", () => {
  it("adds typed values on Enter and emits change", async () => {
    const el = await mountMulti({ create: true });
    const changes: PickerKey[][] = [];
    el.addEventListener("change", (e) => changes.push((e as CustomEvent<PickerKey[]>).detail));
    type(el, "delta");
    input(el).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await el.updateComplete;
    expect(changes.at(-1)).toEqual(["delta"]);
    expect(el.currentValues).toEqual(["delta"]);
  });

  it("adds the active suggestion with the arrow keys", async () => {
    const el = await mountMulti({ create: true });
    const changes: PickerKey[][] = [];
    el.addEventListener("change", (e) => changes.push((e as CustomEvent<PickerKey[]>).detail));
    type(el, "be");
    await el.updateComplete;
    input(el).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await el.updateComplete;
    expect(changes.at(-1)).toEqual(["beta"]);
  });

  it("refuses unknown values when create is off", async () => {
    const el = await mountMulti();
    const changes: PickerKey[][] = [];
    el.addEventListener("change", (e) => changes.push((e as CustomEvent<PickerKey[]>).detail));
    type(el, "delta");
    input(el).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await el.updateComplete;
    expect(changes).toEqual([]);
    expect(el.currentValues).toEqual([]);
  });

  it("dedupes case-insensitively and splits comma input", async () => {
    const el = await mountMulti({ create: true }, ["Alpha"]);
    const changes: PickerKey[][] = [];
    el.addEventListener("change", (e) => changes.push((e as CustomEvent<PickerKey[]>).detail));
    type(el, "alpha, beta");
    input(el).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await el.updateComplete;
    expect(changes.at(-1)).toEqual(["Alpha", "beta"]);
  });

  it("removes a chip and clears on demand without emitting on clear", async () => {
    const el = await mountMulti({ create: true }, ["alpha", "beta"]);
    const changes: PickerKey[][] = [];
    el.addEventListener("change", (e) => changes.push((e as CustomEvent<PickerKey[]>).detail));
    const remove = el.shadowRoot!.querySelector(".chip button") as HTMLButtonElement;
    expect(remove.getAttribute("aria-label")).toBe("Remove alpha");
    remove.click();
    await el.updateComplete;
    expect(changes.at(-1)).toEqual(["beta"]);
    const beforeClear = changes.length;
    el.clear();
    await el.updateComplete;
    expect(el.currentValues).toEqual([]);
    expect(changes).toHaveLength(beforeClear);
  });

  it("backspace removes the last value when the query is empty", async () => {
    const el = await mountMulti({ create: true }, ["alpha", "beta"]);
    const changes: PickerKey[][] = [];
    el.addEventListener("change", (e) => changes.push((e as CustomEvent<PickerKey[]>).detail));
    input(el).dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
    await el.updateComplete;
    expect(changes.at(-1)).toEqual(["alpha"]);
  });

  it("re-seeds only when the values prop actually changes", async () => {
    const el = await mountMulti({ create: true }, ["alpha"]);
    type(el, "beta");
    input(el).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await el.updateComplete;
    expect(el.currentValues).toEqual(["alpha", "beta"]);

    el.values = ["alpha"];
    await el.updateComplete;
    expect(el.currentValues).toEqual(["alpha", "beta"]);

    el.values = ["gamma"];
    await el.updateComplete;
    expect(el.currentValues).toEqual(["gamma"]);
  });

  it("keeps the first Escape for an open menu", async () => {
    const el = await mountMulti();
    input(el).dispatchEvent(new FocusEvent("focus"));
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector(".dropdown")).toBeTruthy();

    const bubbled = vi.fn();
    el.addEventListener("keydown", bubbled);
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    input(el).dispatchEvent(escape);
    await el.updateComplete;

    expect(escape.defaultPrevented).toBe(true);
    expect(bubbled).not.toHaveBeenCalled();
    expect(el.shadowRoot!.querySelector(".dropdown")).toBeNull();
  });

  it("anchors the suggestion menu with fixed coordinates", async () => {
    const el = await mountMulti();
    input(el).dispatchEvent(new FocusEvent("focus"));
    await el.updateComplete;
    const menu = el.shadowRoot!.querySelector<HTMLElement>(".dropdown");
    expect(menu).toBeTruthy();
    expect(menu!.style.left).toBe("8px");
    expect(menu!.style.width).toBe("160px");
  });

  it("renders option labels and meta while emitting keys", async () => {
    const el = document.createElement("ui-picker") as UIPicker;
    el.multiple = true;
    el.items = [
      { key: "turn", label: "Turn cadence", meta: "(3)" },
      { key: "keyword", label: "Keyword match" },
    ];
    document.body.appendChild(el);
    await el.updateComplete;

    const changes: PickerKey[][] = [];
    el.addEventListener("change", (e) => changes.push((e as CustomEvent<PickerKey[]>).detail));
    type(el, "cad");
    await el.updateComplete;
    const option = el.shadowRoot!.querySelector("ui-picker-option") as HTMLElement;
    expect(rowLabel(option)).toContain("Turn cadence");
    expect(option.shadowRoot!.querySelector(".meta")!.textContent).toContain("(3)");
    option.click();
    await el.updateComplete;
    expect(changes.at(-1)).toEqual(["turn"]);
    expect(el.currentValues).toEqual(["turn"]);
    expect(el.shadowRoot!.querySelector(".chip")!.textContent).toContain("Turn cadence");
  });

  it("shows the selected value's option label in its chip", async () => {
    const el = document.createElement("ui-picker") as UIPicker;
    el.multiple = true;
    el.values = ["turn"];
    el.items = [{ key: "turn", label: "Turn cadence", meta: "(3)" }];
    document.body.appendChild(el);
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector(".chip")!.textContent).toContain("Turn cadence");
  });

  it("matches option meta text", async () => {
    const el = document.createElement("ui-picker") as UIPicker;
    el.multiple = true;
    el.items = [
      { key: "night", label: "Night", meta: "state:night" },
      { key: "day", label: "Day", meta: "state:day" },
    ];
    document.body.appendChild(el);
    await el.updateComplete;
    type(el, "state:night");
    await el.updateComplete;
    const options = [...el.shadowRoot!.querySelectorAll("ui-picker-option")];
    expect(options).toHaveLength(1);
    expect(rowLabel(options[0] as HTMLElement)).toContain("Night");
  });

  it("jumps to the first/last suggestion with Home/End", async () => {
    const el = await mountMulti({ create: true });
    const changes: PickerKey[][] = [];
    el.addEventListener("change", (e) => changes.push((e as CustomEvent<PickerKey[]>).detail));
    type(el, "a");
    await el.updateComplete;
    input(el).dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    input(el).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await el.updateComplete;
    expect(changes.at(-1)).toEqual(["gamma"]);
  });

  it("skips disabled suggestions and refuses their exact key", async () => {
    const el = document.createElement("ui-picker") as UIPicker;
    el.multiple = true;
    el.items = [
      { key: "alpha", label: "Alpha" },
      { key: "beta", label: "Beta", disabled: true },
      { key: "gamma", label: "Gamma" },
    ];
    document.body.appendChild(el);
    await el.updateComplete;

    const changes: PickerKey[][] = [];
    el.addEventListener("change", (e) => changes.push((e as CustomEvent<PickerKey[]>).detail));
    type(el, "be");
    await el.updateComplete;
    input(el).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await el.updateComplete;
    expect(changes).toEqual([]);
  });

  it("exposes multiselect listbox relationships", async () => {
    const el = await mountMulti();
    input(el).dispatchEvent(new FocusEvent("focus"));
    await el.updateComplete;
    const list = el.shadowRoot!.querySelector('[role="listbox"]')!;
    expect(list.getAttribute("aria-multiselectable")).toBe("true");
    expect(input(el).getAttribute("aria-controls")).toBe(list.id);
    expect(input(el).getAttribute("aria-haspopup")).toBe("listbox");
  });
});
