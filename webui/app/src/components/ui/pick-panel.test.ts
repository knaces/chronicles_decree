// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { html } from "lit";
import {
  pickVisible,
  PICK_SORTS,
  type PickFilterOption,
  type PickItem,
  type PickSortOption,
} from "./pick-panel";
import "./pick-panel";
import type { PickPanel } from "./pick-panel";
import type { UIMultiSelect } from "./ui-multiselect";

const items: PickItem[] = [
  { key: "b", label: "Beta", tags: ["keyword"], priority: 5 },
  { key: "a", label: "Alpha", tags: ["turn"], priority: 10 },
  { key: "c", label: "Gamma", tags: ["probability"], priority: 1 },
];

afterEach(() => {
  document.body.innerHTML = "";
});

async function mount(): Promise<PickPanel> {
  const el = document.createElement("pick-panel") as PickPanel;
  el.items = items;
  el.selectedKey = "a";
  el.filters = [{ key: "turn", label: "turn", count: 1 }];
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

async function mountFilters(count: number): Promise<PickPanel> {
  const el = document.createElement("pick-panel") as PickPanel;
  el.items = items;
  el.filters = Array.from({ length: count }, (_, index) => ({
    key: `tag-${index}`,
    label: `Tag ${index}`,
    count: index + 1,
  }));
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

describe("pickVisible", () => {
  it("sorts by name and priority", () => {
    expect(pickVisible(items, "", new Set(), "name-asc").map((i) => i.key)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(pickVisible(items, "", new Set(), "name-desc").map((i) => i.key)).toEqual([
      "c",
      "b",
      "a",
    ]);
    expect(pickVisible(items, "", new Set(), "priority-asc").map((i) => i.key)).toEqual([
      "c",
      "b",
      "a",
    ]);
    expect(pickVisible(items, "", new Set(), "priority-desc").map((i) => i.key)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("searches label/meta/note/tags and filters by any active tag", () => {
    expect(pickVisible(items, "gam", new Set(), "name-asc").map((i) => i.key)).toEqual([
      "c",
    ]);
    expect(
      pickVisible(items, "", new Set(["turn", "probability"]), "name-asc").map(
        (i) => i.key,
      ),
    ).toEqual(["a", "c"]);
    expect(
      pickVisible(items, "alpha", new Set(["turn"]), "name-asc").map((i) => i.key),
    ).toEqual(["a"]);
  });

  it("searches hidden keywords without rendering them", () => {
    const withKeywords: PickItem[] = [
      { key: "a", label: "Alpha", keywords: ["7L7_Alpha", "secret description"] },
      { key: "b", label: "Beta" },
    ];
    expect(
      pickVisible(withKeywords, "7L7", new Set(), "name-asc").map((i) => i.key),
    ).toEqual(["a"]);
    expect(
      pickVisible(withKeywords, "secret", new Set(), "name-asc").map((i) => i.key),
    ).toEqual(["a"]);
  });

  it("ORs filters inside a group and ANDs across groups", () => {
    const filters: PickFilterOption[] = [
      { key: "turn", label: "turn", group: "trigger" },
      { key: "keyword", label: "keyword", group: "trigger" },
      { key: "user", label: "user", group: "source" },
      { key: "template", label: "template", group: "source" },
    ];
    const grouped: PickItem[] = [
      { key: "a", label: "A", tags: ["turn", "user"] },
      { key: "b", label: "B", tags: ["keyword", "template"] },
      { key: "c", label: "C", tags: ["probability", "user"] },
    ];
    const pick = (active: string[]) =>
      pickVisible(grouped, "", new Set(active), "name-asc", PICK_SORTS, filters).map(
        (item) => item.key,
      );
    expect(pick(["turn", "keyword"])).toEqual(["a", "b"]);
    expect(pick(["turn", "template"])).toEqual([]);
    expect(pick(["turn", "keyword", "user"])).toEqual(["a"]);
  });

  it("uses custom comparators from the sort list", () => {
    const sorts: PickSortOption[] = [
      {
        key: "updated",
        label: "Recently updated",
        compare: (a, b) => (b.values?.updated ?? 0) - (a.values?.updated ?? 0),
      },
    ];
    const dated: PickItem[] = [
      { key: "old", label: "Old", values: { updated: 1 } },
      { key: "new", label: "New", values: { updated: 9 } },
    ];
    expect(
      pickVisible(dated, "", new Set(), "updated", sorts).map((i) => i.key),
    ).toEqual(["new", "old"]);
  });
});

describe("pick panel", () => {
  it("moves focus across filter chips with the arrow keys", async () => {
    const el = await mountFilters(3);
    const chips = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>(".chips .chip")];
    expect(chips).toHaveLength(3);
    chips[0].focus();
    el.shadowRoot!.querySelector(".chips")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
    expect(el.shadowRoot!.activeElement).toBe(chips[1]);
    el.shadowRoot!.querySelector(".chips")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "End", bubbles: true }),
    );
    expect(el.shadowRoot!.activeElement).toBe(chips[2]);
    el.shadowRoot!.querySelector(".chips")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
    );
    expect(el.shadowRoot!.activeElement).toBe(chips[0]);
  });

  it("toggles filter chips and emits filter-change", async () => {
    const el = await mount();
    const chip = el.shadowRoot!.querySelector(".chip") as HTMLButtonElement;
    let changed: string[] = [];
    el.addEventListener("filter-change", (e) => {
      changed = (e as CustomEvent<string[]>).detail;
    });
    chip.click();
    await el.updateComplete;
    expect(changed).toEqual(["turn"]);
    expect(chip.classList.contains("on")).toBe(true);
    chip.click();
    await el.updateComplete;
    expect(changed).toEqual([]);
  });

  it("changes the sort through the select", async () => {
    const el = await mount();
    const select = el.shadowRoot!.querySelector("select") as HTMLSelectElement;
    select.value = "name-desc";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await el.updateComplete;
    expect((el as unknown as { _sort: string })._sort).toBe("name-desc");
  });

  it("filters through the search box", async () => {
    const el = await mount();
    const input = el.shadowRoot!.querySelector('input[type="search"]') as HTMLInputElement;
    input.value = "beta";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await el.updateComplete;
    expect((el as unknown as { _query: string })._query).toBe("beta");
  });

  it("emits visible-change with the visible and total counts", async () => {
    const el = document.createElement("pick-panel") as PickPanel;
    el.items = items;
    el.resetKey = "counts";
    let detail: { count: number; total: number } | null = null;
    el.addEventListener("visible-change", (e) => {
      detail = (e as CustomEvent<{ count: number; total: number }>).detail;
    });
    document.body.appendChild(el);
    await el.updateComplete;
    expect(detail).toEqual({ count: 3, total: 3 });
  });

  it("renders row actions and emits activate on double-click", async () => {
    const el = document.createElement("pick-panel") as PickPanel;
    el.items = items;
    el.rowActions = (item) => html`<button class="act">${item.key}</button>`;
    document.body.appendChild(el);
    await el.updateComplete;
    const list = el.shadowRoot!.querySelector("virtual-list") as HTMLElement & {
      updateComplete: Promise<unknown>;
      shadowRoot: ShadowRoot;
    };
    await list.updateComplete;
    const row = list.shadowRoot.querySelector(".row") as HTMLElement;
    expect(row.querySelector(".act")?.textContent).toBe("a");
    let activated = "";
    el.addEventListener("activate", (e) => {
      activated = (e as CustomEvent<string>).detail;
    });
    row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, composed: true }));
    expect(activated).toBe("a");
  });

  it("keeps chips at 20 filters and switches to a multiselect above 20", async () => {
    const chips = await mountFilters(20);
    expect(chips.shadowRoot!.querySelectorAll(".chip")).toHaveLength(20);
    expect(chips.shadowRoot!.querySelector("ui-multiselect")).toBeNull();

    document.body.innerHTML = "";
    const select = await mountFilters(21);
    expect(select.shadowRoot!.querySelector(".chips")).toBeNull();
    expect(select.shadowRoot!.querySelector("ui-multiselect")).not.toBeNull();
  });

  it("honors forced filter display modes", async () => {
    const chips = await mountFilters(21);
    chips.filterDisplay = "chips";
    await chips.updateComplete;
    expect(chips.shadowRoot!.querySelectorAll(".chip")).toHaveLength(21);
    expect(chips.shadowRoot!.querySelector("ui-multiselect")).toBeNull();

    document.body.innerHTML = "";
    const select = await mountFilters(1);
    select.filterDisplay = "multiselect";
    await select.updateComplete;
    expect(select.shadowRoot!.querySelector(".chips")).toBeNull();
    expect(select.shadowRoot!.querySelector("ui-multiselect")).not.toBeNull();
  });

  it("maps multiselect values back to filter keys", async () => {
    const el = await mountFilters(21);
    const select = el.shadowRoot!.querySelector("ui-multiselect") as UIMultiSelect;
    await select.updateComplete;
    let changed: string[] = [];
    el.addEventListener("filter-change", (e) => {
      changed = (e as CustomEvent<string[]>).detail;
    });

    const field = select.shadowRoot!.querySelector("input") as HTMLInputElement;
    field.value = "Tag 2";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await select.updateComplete;
    const option = select.shadowRoot!.querySelector(".option") as HTMLElement;
    expect(option.textContent).toContain("Tag 2");
    option.click();
    await select.updateComplete;
    await el.updateComplete;

    expect(changed).toEqual(["tag-2"]);
    expect(select.currentValues).toEqual(["tag-2"]);
  });

  it("applies external active filters and clears them on reset", async () => {
    const el = await mountFilters(21);
    const select = el.shadowRoot!.querySelector("ui-multiselect") as UIMultiSelect;
    el.activeFilters = ["tag-3"];
    await el.updateComplete;
    await select.updateComplete;
    expect(select.currentValues).toEqual(["tag-3"]);

    el.resetKey = "another-list";
    await el.updateComplete;
    await select.updateComplete;
    expect(select.currentValues).toEqual([]);
    expect((el as unknown as { _active: Set<string> })._active.size).toBe(0);
  });

  it("renders a leading row toggle without selecting the row", async () => {
    const el = document.createElement("pick-panel") as PickPanel;
    el.items = [
      { key: "a", label: "Alpha", toggle: { checked: true, title: "Enable Alpha" } },
      { key: "b", label: "Beta", toggle: { checked: false } },
    ];
    el.selectedKey = "a";
    document.body.appendChild(el);
    await el.updateComplete;
    const list = el.shadowRoot!.querySelector("virtual-list") as HTMLElement & {
      updateComplete: Promise<unknown>;
      shadowRoot: ShadowRoot;
    };
    await list.updateComplete;
    const rows = [...list.shadowRoot.querySelectorAll<HTMLElement>(".row")];
    const toggle = rows[0].querySelector(".row-toggle") as HTMLButtonElement;
    expect(toggle).not.toBeNull();
    expect(toggle.getAttribute("role")).toBe("switch");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(rows[1].querySelector(".row-toggle")!.getAttribute("aria-checked")).toBe("false");

    let toggled = "";
    let selected = 0;
    el.addEventListener("toggle", (e) => (toggled = (e as unknown as CustomEvent<string>).detail));
    el.addEventListener("select", () => selected++);
    toggle.click();
    expect(toggled).toBe("a");
    expect(selected).toBe(0);
  });
});
