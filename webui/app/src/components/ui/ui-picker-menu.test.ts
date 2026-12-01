// @vitest-environment happy-dom
import { render } from "lit";
import type { TemplateResult } from "lit";
import { afterEach, describe, expect, it } from "vitest";
import {
  measurePickerMenu,
  renderPickerList,
  type PickerMenuContext,
} from "./ui-picker-menu";
import type { PickerOption } from "./ui-picker-state";

function context(overrides: Partial<PickerMenuContext> = {}): PickerMenuContext {
  return {
    listId: "menu",
    multiple: false,
    create: false,
    virtual: false,
    rowHeight: 30,
    query: "",
    active: -1,
    selectedKey: null,
    totalItems: 2,
    emptyText: "No options",
    noResultsText: "No matches",
    maxHeight: 300,
    onChoose: () => undefined,
    onOptionAction: () => undefined,
    ...overrides,
  };
}

function mount(template: TemplateResult): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  render(template, host);
  return host;
}

function rect(top: number, bottom: number, width = 240): DOMRect {
  return {
    left: 100,
    top,
    right: 100 + width,
    bottom,
    width,
    height: bottom - top,
    x: 100,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("picker menu geometry", () => {
  it("passes single-mode height and width options to the combobox", () => {
    const control = document.createElement("div");
    control.getBoundingClientRect = () => rect(100, 200);

    const position = measurePickerMenu(control, {
      multiple: false,
      searchable: true,
      menuHeight: 300,
      menuMinWidth: 0,
    });
    const available = Math.max(96, window.innerHeight - 200 - 8);

    expect(position.left).toBe(100);
    expect(position.width).toBe(240);
    expect(position.top).toBe(202);
    expect(position.bottom).toBeNull();
    expect(position.maxHeight).toBe(
      Math.max(60, Math.min(300, available) - 38),
    );
  });

  it("keeps the compact multiple panel and flips above when needed", () => {
    const control = document.createElement("div");
    const top = window.innerHeight - 40;
    const bottom = window.innerHeight - 20;
    control.getBoundingClientRect = () => rect(top, bottom);

    const position = measurePickerMenu(control, {
      multiple: true,
      searchable: true,
      menuHeight: 500,
      menuMinWidth: 400,
    });
    const available = Math.max(96, top - 8);

    expect(position.width).toBe(240);
    expect(position.top).toBeNull();
    expect(position.bottom).toBe(window.innerHeight - top + 2);
    expect(position.maxHeight).toBe(
      Math.max(60, Math.min(180, available)),
    );
  });

  it("honors the minimum menu width", () => {
    const control = document.createElement("div");
    control.getBoundingClientRect = () => rect(100, 200, 240);
    const position = measurePickerMenu(control, {
      multiple: false,
      searchable: false,
      menuHeight: 160,
      menuMinWidth: 400,
    });
    expect(position.width).toBe(400);
    expect(position.maxHeight).toBe(160);
  });
});

describe("picker menu list", () => {
  const first: PickerOption = {
    key: "a",
    label: "Alpha",
    actions: [{ label: "copy" }, { label: "remove" }],
  };
  const second: PickerOption = { key: "b", label: "Beta" };

  it("wires option rows, selection, and actions", async () => {
    const chosen: PickerOption[] = [];
    const actions: Array<[PickerOption, number]> = [];
    const host = mount(
      renderPickerList([first, second], context({
        listId: "menu",
        active: 1,
        selectedKey: "b",
        onChoose: (option) => chosen.push(option),
        onOptionAction: (option, index) => actions.push([option, index]),
      })),
    );
    const rows = [...host.querySelectorAll<HTMLElement>("ui-picker-option")];

    expect(rows).toHaveLength(2);
    expect(rows[0].getAttribute("role")).toBe("option");
    expect(rows[0].id).toBe("menu-opt-0");
    expect(rows[0].getAttribute("aria-selected")).toBe("false");
    expect(rows[1].getAttribute("aria-selected")).toBe("true");
    expect(rows[1].hasAttribute("active")).toBe(true);

    await (rows[0] as HTMLElement & { updateComplete: Promise<unknown> }).updateComplete;
    expect(rows[0].shadowRoot!.querySelector(".label")!.textContent).toBe("Alpha");

    rows[0].click();
    expect(chosen).toEqual([first]);

    rows[0].dispatchEvent(
      new CustomEvent("option-action", {
        detail: 1,
        bubbles: true,
        composed: true,
      }),
    );
    expect(actions).toEqual([[first, 1]]);
  });

  it("renders a virtual scroller for long single-mode catalogs", async () => {
    const many = Array.from({ length: 60 }, (_, index) => ({
      key: index,
      label: `Item ${index}`,
    }));
    const host = mount(
      renderPickerList(
        many,
        context({ virtual: true, rowHeight: 30, maxHeight: 300 }),
      ),
    );
    const scroller = host.querySelector("virtual-scroller") as HTMLElement & {
      updateComplete: Promise<unknown>;
      itemSize: number;
    };
    expect(scroller).toBeTruthy();
    await scroller.updateComplete;

    expect(scroller.itemSize).toBe(30);
    expect(host.querySelector(".options.virtual")!.getAttribute("style")).toContain(
      "300px",
    );
    const rows = scroller.shadowRoot!.querySelectorAll("ui-picker-option");
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(60);
  });

  it("renders the empty message for the active mode", () => {
    const host = mount(
      renderPickerList([], context({
        multiple: true,
        create: true,
        query: "zz",
        totalItems: 3,
      })),
    );
    expect(host.querySelector(".empty")!.textContent).toBe("press Enter to add");
  });

  it("renders a plain list when virtual is off", () => {
    const host = mount(
      renderPickerList([first, second], context({ maxHeight: 120 })),
    );
    expect(host.querySelector(".options")!.getAttribute("style")).toContain(
      "max-height:120px",
    );
    expect(host.querySelector("virtual-scroller")).toBeNull();
  });
});
