// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import "./ui-select";
import type { SelectChangeDetail, SelectOption, UISelect } from "./ui-select";

const items: SelectOption[] = [
  { key: 0, label: "original user", meta: "no persona" },
  { key: 1, label: "Mira", meta: "scout", keywords: ["ranger"] },
  { key: 2, label: "Doc", badge: "3" },
  { key: 3, label: "Disabled", disabled: true },
];

async function settle(el: UISelect): Promise<void> {
  await el.updateComplete;
  await new Promise((resolve) => setTimeout(resolve, 0));
  await el.updateComplete;
}

async function mount(props: Partial<UISelect> = {}): Promise<UISelect> {
  const el = document.createElement("ui-select") as UISelect;
  el.items = items;
  Object.assign(el, props);
  document.body.appendChild(el);
  await settle(el);
  return el;
}

function optionRows(el: UISelect): HTMLElement[] {
  return [...el.shadowRoot!.querySelectorAll<HTMLElement>("ui-select-option")];
}

function rowLabel(row: HTMLElement): string {
  return row.shadowRoot!.querySelector(".label")!.textContent ?? "";
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("ui-select", () => {
  it("shows the placeholder and then the selected label", async () => {
    const el = await mount({ placeholder: "pick one" });
    expect(el.shadowRoot!.querySelector(".value")!.textContent).toContain("pick one");
    el.value = 1;
    await settle(el);
    expect(el.shadowRoot!.querySelector(".value")!.textContent).toContain("Mira");
  });

  it("opens the dropdown and selects an option", async () => {
    const el = await mount();
    const changes: SelectChangeDetail[] = [];
    el.addEventListener("change", (event) => changes.push((event as CustomEvent<SelectChangeDetail>).detail));
    await el.open();
    await settle(el);
    expect(optionRows(el)).toHaveLength(4);
    // Rows expose listbox semantics on the host so they survive shadow roots.
    expect(optionRows(el)[0].getAttribute("role")).toBe("option");
    expect(optionRows(el)[0].getAttribute("aria-selected")).toBe("false");
    optionRows(el)[1].click();
    await settle(el);
    expect(el.value).toBe(1);
    expect(changes).toEqual([{ key: 1, option: items[1] }]);
    expect(el.shadowRoot!.querySelector(".dropdown")).toBeNull();
  });

  it("filters options through the search box", async () => {
    const el = await mount({ searchable: true, searchPlaceholder: "find" });
    await el.open();
    await settle(el);
    const search = el.shadowRoot!.querySelector<HTMLInputElement>("#select-search")!;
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

  it("virtualizes long option lists", async () => {
    const many = Array.from({ length: 200 }, (_, index) => ({ key: index, label: `item ${index}` }));
    const el = await mount({ items: many, virtual: true });
    await el.open();
    await settle(el);
    const scroller = el.shadowRoot!.querySelector("virtual-scroller") as HTMLElement | null;
    expect(scroller).toBeTruthy();
    const rows = scroller!.shadowRoot!.querySelectorAll("ui-select-option");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(200);
  });

  it("editable mode emits a custom value and still picks catalog options", async () => {
    const el = await mount({ editable: true });
    const changes: SelectChangeDetail[] = [];
    el.addEventListener("change", (event) => changes.push((event as CustomEvent<SelectChangeDetail>).detail));

    const input = el.shadowRoot!.querySelector<HTMLInputElement>(".trigger-input")!;
    input.value = "custom-model";
    input.dispatchEvent(new Event("input", { bubbles: true }));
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

  it("emits a per-option action without selecting the row", async () => {
    const withAction: SelectOption[] = [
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
