// @vitest-environment happy-dom
// The list pane (ui-editor-shell.md 6): header/count, 0 / 1 / 50 / 500 rows, the
// virtualizer threshold, filter-empty, loading, error, debounced query, keyboard
// selection, and the bottom bulk slot.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import {
  CollectionList,
  QUERY_DEBOUNCE_MS,
  VIRTUALIZE_THRESHOLD,
} from "./collection-list";
import type { CollectionListProps, CollectionRowData } from "./collection-list";

/** Fake viewport for the virtualizer test (happy-dom has no layout). */
const VIEWPORT_HEIGHT = 400;

afterEach(() => {
  vi.useRealTimers();
});

interface Mounted {
  container: HTMLDivElement;
  render(next: ReactElement): Promise<void>;
  unmount(): Promise<void>;
}

function listProps(overrides: Partial<CollectionListProps> = {}): CollectionListProps {
  return {
    kind: "connection",
    rows: [],
    selection: null,
    rowHeight: 56,
    query: "",
    onQueryChange: () => {},
    totalCount: 0,
    onSelect: () => {},
    ...overrides,
  };
}

async function mount(node: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<MantineProvider>{node}</MantineProvider>);
  });
  return {
    container,
    async render(next) {
      await act(async () => {
        root.render(<MantineProvider>{next}</MantineProvider>);
      });
    },
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function rows(count: number, prefix = "row"): CollectionRowData[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index}`,
    title: `Row ${index}`,
  }));
}

function rowCount(container: HTMLElement): number {
  return container.querySelectorAll("[data-ui-collection-row]").length;
}

function searchInput(container: HTMLElement): HTMLInputElement | null {
  return container.querySelector<HTMLInputElement>('input[aria-label="Search connection"]');
}

async function type(input: HTMLInputElement | null, value: string): Promise<void> {
  if (!input) throw new Error("search input missing");
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (!setter) throw new Error("HTMLInputElement value setter missing");
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function press(target: Element | null, key: string): Promise<void> {
  if (!target) throw new Error("keyboard target missing");
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

describe("CollectionList", () => {
  it("renders the empty state outside the virtualizer with zero rows", async () => {
    const view = await mount(<CollectionList {...listProps({ totalCount: 0 })} />);
    try {
      expect(rowCount(view.container)).toBe(0);
      expect(view.container.querySelector("[data-collection-virtual]")).toBeNull();
      const scroll = view.container.querySelector("[data-collection-scroll]");
      expect(scroll?.querySelector('[data-ui-state="empty"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("renders one row plainly and reports the count", async () => {
    const view = await mount(
      <CollectionList {...listProps({ rows: rows(1), totalCount: 12 })} />,
    );
    try {
      expect(rowCount(view.container)).toBe(1);
      expect(view.container.querySelector("[data-collection-virtual]")).toBeNull();
      expect(view.container.querySelector("[data-collection-count]")?.textContent).toBe("1 of 12");
    } finally {
      await view.unmount();
    }
  });

  it("renders exactly the threshold count without a virtualizer", async () => {
    const view = await mount(
      <CollectionList {...listProps({ rows: rows(VIRTUALIZE_THRESHOLD), totalCount: 50 })} />,
    );
    try {
      expect(rowCount(view.container)).toBe(VIRTUALIZE_THRESHOLD);
      expect(view.container.querySelector("[data-collection-virtual]")).toBeNull();
      expect(view.container.querySelector("[data-collection-count]")?.textContent).toBe("50 of 50");
    } finally {
      await view.unmount();
    }
  });

  it("virtualizes above the threshold and keeps the rendered row count bounded", async () => {
    // happy-dom has no layout, so the scroll element reports clientHeight 0 and
    // tanstack would render an empty window. Give the collection's own scroll
    // owner a viewport height for this test only (the repo's usual DOM stub).
    const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get(this: HTMLElement) {
        if (this.hasAttribute("data-collection-scroll")) {
          return VIEWPORT_HEIGHT;
        }
        return descriptor?.get ? (descriptor.get.call(this) as number) : 0;
      },
    });
    const view = await mount(
      <CollectionList {...listProps({ rows: rows(500), totalCount: 500 })} />,
    );
    try {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(view.container.querySelector("[data-collection-virtual]")).not.toBeNull();
      const rendered = rowCount(view.container);
      expect(rendered).toBeGreaterThan(0);
      expect(rendered).toBeLessThan(500);
      // Fixed row height + overscan: a bounded window, never 500 nodes.
      expect(rendered).toBeLessThanOrEqual(VIEWPORT_HEIGHT / 56 + 2 * 6 + 2);
      expect(view.container.querySelector("[data-collection-count]")?.textContent).toBe(
        "500 of 500",
      );
    } finally {
      await view.unmount();
      if (descriptor) Object.defineProperty(HTMLElement.prototype, "clientHeight", descriptor);
    }
  });

  it("shows the filter-empty state with Clear filters", async () => {
    const onQueryChange = vi.fn();
    const onFiltersChange = vi.fn();
    const view = await mount(
      <CollectionList
        {...listProps({
          query: "zzz",
          onQueryChange,
          onFiltersChange,
          totalCount: 9,
          filters: [{ id: "open", label: "Open", active: true }],
        })}
      />,
    );
    try {
      expect(view.container.querySelector('[data-ui-state="empty"]')).not.toBeNull();
      const clear = view.container.querySelector<HTMLElement>("[data-collection-clear-filters]");
      expect(clear?.textContent).toBe("Clear filters");
      await act(async () => {
        clear?.click();
      });
      expect(onQueryChange).toHaveBeenCalledWith("");
      expect(onFiltersChange).toHaveBeenCalledWith([]);
    } finally {
      await view.unmount();
    }
  });

  it("renders skeleton rows at the collection row height", async () => {
    const view = await mount(
      <CollectionList {...listProps({ loading: true, rowHeight: 64, totalCount: 4 })} />,
    );
    try {
      expect(view.container.querySelector('[data-ui-state="loading"]')).not.toBeNull();
      const skeletons = view.container.querySelectorAll("[data-collection-skeleton-row]");
      expect(skeletons.length).toBeGreaterThan(0);
      for (const skeleton of Array.from(skeletons)) {
        expect(skeleton.getAttribute("style") ?? "").toMatch(/height:\s*64px/);
      }
      expect(view.container.querySelector("[data-collection-virtual]")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("keeps filters and selection on the error state", async () => {
    const onSelect = vi.fn();
    const onRetry = vi.fn();
    const view = await mount(
      <CollectionList
        {...listProps({
          rows: [],
          totalCount: 3,
          selection: "connection:row-1",
          onSelect,
          query: "keep",
          filters: [{ id: "open", label: "Open", active: true }],
          error: { message: "The server rejected the request.", onRetry },
        })}
      />,
    );
    try {
      expect(view.container.querySelector('[data-ui-state="error"]')).not.toBeNull();
      expect(view.container.querySelector('[data-collection-filter="open"]')).not.toBeNull();
      expect(searchInput(view.container)?.value).toBe("keep");
      expect(onSelect).not.toHaveBeenCalled();
      const retry = Array.from(view.container.querySelectorAll("button")).find(
        (button) => (button.textContent ?? "").trim() === "Retry",
      );
      await act(async () => {
        retry?.click();
      });
      expect(onRetry).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });

  it("debounces the query through one hook and never drops the commit", async () => {
    const onQueryChange = vi.fn();
    const view = await mount(
      <CollectionList {...listProps({ rows: rows(3), totalCount: 3, onQueryChange })} />,
    );
    try {
      vi.useFakeTimers();
      await type(searchInput(view.container), "abc");
      await act(async () => {
        vi.advanceTimersByTime(QUERY_DEBOUNCE_MS - 1);
      });
      expect(onQueryChange).not.toHaveBeenCalled();
      await act(async () => {
        vi.advanceTimersByTime(1);
      });
      expect(onQueryChange).toHaveBeenCalledTimes(1);
      expect(onQueryChange).toHaveBeenCalledWith("abc");
    } finally {
      await view.unmount();
    }
  });

  it("emits the full active filter id list when a chip toggles", async () => {
    const onFiltersChange = vi.fn();
    const view = await mount(
      <CollectionList
        {...listProps({
          rows: rows(2),
          totalCount: 2,
          onFiltersChange,
          filters: [
            { id: "open", label: "Open" },
            { id: "default", label: "Default", active: true },
          ],
        })}
      />,
    );
    try {
      const inactive = view.container.querySelector<HTMLInputElement>(
        '[data-collection-filter="open"] input',
      );
      await act(async () => {
        inactive?.click();
      });
      expect(onFiltersChange).toHaveBeenLastCalledWith(["default", "open"]);

      const active = view.container.querySelector<HTMLInputElement>(
        '[data-collection-filter="default"] input',
      );
      await act(async () => {
        active?.click();
      });
      expect(onFiltersChange).toHaveBeenLastCalledWith([]);
    } finally {
      await view.unmount();
    }
  });

  it("moves the selection with Up/Down/Home/End and activates with Enter", async () => {
    const onSelect = vi.fn();
    const onActivate = vi.fn();
    const data = rows(5);
    const view = await mount(
      <CollectionList
        {...listProps({
          rows: data,
          totalCount: 5,
          selection: "connection:row-2",
          onSelect,
          onActivate,
        })}
      />,
    );
    try {
      const rowsHost = view.container.querySelector('[data-collection-rows]');
      expect(rowsHost?.getAttribute("aria-label")).toBe("connection");

      await press(rowsHost, "ArrowDown");
      expect(onSelect).toHaveBeenLastCalledWith("connection:row-3");

      await view.render(
        <CollectionList
          {...listProps({
            rows: data,
            totalCount: 5,
            selection: "connection:row-3",
            onSelect,
            onActivate,
          })}
        />,
      );
      await press(view.container.querySelector('[data-collection-rows]'), "ArrowUp");
      expect(onSelect).toHaveBeenLastCalledWith("connection:row-2");

      await press(view.container.querySelector('[data-collection-rows]'), "Home");
      expect(onSelect).toHaveBeenLastCalledWith("connection:row-0");

      await press(view.container.querySelector('[data-collection-rows]'), "End");
      expect(onSelect).toHaveBeenLastCalledWith("connection:row-4");

      await press(view.container.querySelector('[data-collection-rows]'), "Enter");
      expect(onActivate).toHaveBeenCalledWith("connection:row-3");
    } finally {
      await view.unmount();
    }
  });

  it("keeps the selected row as the only tab stop", async () => {    const view = await mount(
      <CollectionList
        {...listProps({ rows: rows(3), totalCount: 3, selection: "connection:row-1" })}
      />,
    );
    try {
      const stops = Array.from(
        view.container.querySelectorAll<HTMLElement>("[data-ui-collection-row]"),
      ).filter((row) => row.tabIndex === 0);
      expect(stops).toHaveLength(1);
      expect(stops[0].getAttribute("data-ui-selected")).toBe("true");
    } finally {
      await view.unmount();
    }
  });

  it("renders the bulk bar below the list scroll owner", async () => {
    const view = await mount(
      <CollectionList
        {...listProps({
          rows: rows(2),
          totalCount: 2,
          selection: "connection:row-0",
          bulk: <span data-test-bulk>2 selected</span>,
        })}
      />,
    );
    try {
      const list = view.container.querySelector("[data-ui-collection-list]");
      const children = Array.from(list?.children ?? []);
      const scrollIndex = children.findIndex(
        (child) => child.hasAttribute("data-collection-scroll") === true,
      );
      const bulkIndex = children.findIndex(
        (child) => child.hasAttribute("data-ui-collection-bulk") === true,
      );
      expect(scrollIndex).toBeGreaterThanOrEqual(0);
      expect(bulkIndex).toBeGreaterThan(scrollIndex);
      expect(view.container.querySelector("[data-test-bulk]")?.textContent).toBe("2 selected");
    } finally {
      await view.unmount();
    }
  });
});
