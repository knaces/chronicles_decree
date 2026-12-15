// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { AppProviders } from "../design/mantine-provider";
import {
  SurfaceMenu,
  createMenuRegistry,
  renderMenuItems,
  resolveMenuActions,
} from "./menu";
import type { MenuAction, MenuKind } from "./menu";

function action(
  id: string,
  label: string,
  overrides: Partial<MenuAction> = {},
): MenuAction {
  return { id, label, run: () => {}, ...overrides };
}

function labels(): string[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>('[data-menu-dropdown] [data-menu-item-label]'),
  ).map((node) => node.textContent ?? "");
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function stubRect(
  element: HTMLElement,
  left: number,
  top: number,
  width: number,
  height: number,
): void {
  Object.defineProperty(element, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      x: left,
      y: top,
      top,
      left,
      bottom: top + height,
      right: left + width,
      width,
      height,
      toJSON: () => ({}),
    }),
  });
}

describe("menu registry", () => {
  it("drops hidden actions and resolves disabled thunks", () => {
    const hidden = vi.fn(() => true);
    const disabled = vi.fn(() => false);
    const registry = createMenuRegistry();
    registry.register("turn", () => [
      action("keep", "Keep"),
      action("gone", "Gone", { hidden }),
      action("off", "Off", { disabled }),
    ]);

    const actions = registry.resolve("turn", { id: "target" });
    expect(actions.map((entry) => entry.id)).toEqual(["keep", "off"]);
    expect(actions[1].disabled).toBe(false);
    expect(hidden).toHaveBeenCalledTimes(1);
    expect(disabled).toHaveBeenCalledTimes(1);
  });

  it("recurses into children and drops hidden children", () => {
    const registry = createMenuRegistry();
    registry.register("row", () => [
      action("group", "Group", {
        children: [
          action("child", "Child"),
          action("child-gone", "Child gone", { hidden: () => true }),
          action("nested", "Nested", {
            children: [action("leaf", "Leaf")],
          }),
        ],
      }),
    ]);

    const [group] = registry.resolve("row", null);
    expect(group.children?.map((entry) => entry.id)).toEqual(["child", "nested"]);
    expect(group.children?.[1].children?.map((entry) => entry.id)).toEqual(["leaf"]);
  });

  it("unregisters a resolver and keeps later resolvers", () => {
    const registry = createMenuRegistry();
    const first = registry.register("tab", () => [action("a", "A")]);
    registry.register("tab", () => [action("b", "B")]);
    expect(registry.resolve("tab", null).map((entry) => entry.id)).toEqual(["a", "b"]);

    first();
    expect(registry.resolve("tab", null).map((entry) => entry.id)).toEqual(["b"]);
    expect(registry.resolve("stream", null)).toEqual([]);
  });

  it("resolves through an explicit registry", () => {
    const kind: MenuKind = "window";
    const registry = createMenuRegistry({ [kind]: () => [action("x", "X")] });
    expect(resolveMenuActions(kind, "target", registry).map((entry) => entry.id)).toEqual([
      "x",
    ]);
  });

  it("renders nothing for an empty list", () => {
    expect(renderMenuItems([], null)).toBeNull();
  });
});

interface Surfaced {
  container: HTMLDivElement;
  anchor: HTMLElement;
  unmount(): Promise<void>;
}

async function renderSurface(
  actions: MenuAction[],
  target: unknown,
  kind: MenuKind = "row",
): Promise<Surfaced> {
  const registry = createMenuRegistry();
  registry.register(kind, () => actions);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <AppProviders>
        <SurfaceMenu kind={kind} target={target} registry={registry}>
          <button type="button" data-anchor-child>
            row
          </button>
        </SurfaceMenu>
      </AppProviders>,
    );
  });
  const child = container.querySelector<HTMLElement>("[data-anchor-child]");
  return {
    container,
    anchor: child?.parentElement as HTMLElement,
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

const TARGET = { id: "target-object" };

const LABELS = ["Rename", "Duplicate", "Delete"];

function renderedActions(run: (target: unknown) => void): MenuAction[] {
  return [
    action("rename", "Rename", { shortcut: "Ctrl+R", run }),
    action("hidden", "Hidden", { hidden: () => true, run }),
    action("duplicate", "Duplicate", { run }),
    action("delete", "Delete", { danger: true, run }),
  ];
}

describe("SurfaceMenu", () => {
  it("opens on the pointer path with the registered action order", async () => {
    const view = await renderSurface(renderedActions(() => {}), TARGET);
    try {
      await act(async () => {
        view.anchor.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: 12,
            clientY: 12,
          }),
        );
      });
      await flush();
      expect(document.querySelector('[role="menu"]')).not.toBeNull();
      expect(labels()).toEqual(LABELS);
    } finally {
      await view.unmount();
    }
  });

  it("opens on Shift+F10 with the same items in the same order", async () => {
    const view = await renderSurface(renderedActions(() => {}), TARGET);
    try {
      await act(async () => {
        view.anchor.dispatchEvent(
          new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }),
        );
      });
      await flush();
      expect(document.querySelector('[role="menu"]')).not.toBeNull();
      expect(labels()).toEqual(LABELS);
    } finally {
      await view.unmount();
    }
  });

  it("opens on the ContextMenu key like Shift+F10", async () => {
    const view = await renderSurface(renderedActions(() => {}), TARGET);
    try {
      await act(async () => {
        view.anchor.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ContextMenu", bubbles: true }),
        );
      });
      await flush();
      expect(document.querySelector('[role="menu"]')).not.toBeNull();
      expect(labels()).toEqual(LABELS);
    } finally {
      await view.unmount();
    }
  });

  it("passes the exact target object to run", async () => {
    const run = vi.fn();
    const view = await renderSurface(renderedActions(run), TARGET);
    try {
      await act(async () => {
        view.anchor.dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
        );
      });
      await flush();
      const rename = document.querySelector<HTMLElement>('[data-menu-item-label]')
        ?.closest<HTMLElement>("[data-menu-item]");
      expect(rename).not.toBeNull();
      await act(async () => {
        rename?.click();
      });
      expect(run).toHaveBeenCalledTimes(1);
      expect(run.mock.calls[0][0]).toBe(TARGET);
    } finally {
      await view.unmount();
    }
  });
});

async function contextMenuAt(anchor: HTMLElement, clientX = 8, clientY = 8): Promise<void> {
  await act(async () => {
    anchor.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX,
        clientY,
      }),
    );
  });
  await flush();
}

async function keyboardMenuAt(anchor: HTMLElement): Promise<void> {
  await act(async () => {
    anchor.dispatchEvent(
      new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }),
    );
  });
  await flush();
}

async function openPointer(view: Surfaced): Promise<void> {
  await contextMenuAt(view.anchor);
}

async function openKeyboard(view: Surfaced): Promise<void> {
  await keyboardMenuAt(view.anchor);
}

describe("SurfaceMenu context paths", () => {
  it("portals the dropdown out of a window-like container", async () => {
    const view = await renderSurface(renderedActions(() => {}), TARGET);
    view.container.dataset.uiSurface = "window";
    try {
      await openPointer(view);
      const dropdown = document.querySelector<HTMLElement>("[data-menu-dropdown]");
      expect(dropdown).not.toBeNull();
      expect(document.body.contains(dropdown)).toBe(true);
      expect(view.container.contains(dropdown)).toBe(false);
      expect(dropdown?.closest('[data-ui-surface="window"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("opens the same items from the synthetic contextmenu and the keyboard path", async () => {
    const pointer = await renderSurface(renderedActions(() => {}), TARGET);
    let pointerLabels: string[] = [];
    try {
      await openPointer(pointer);
      pointerLabels = labels();
      expect(pointerLabels).toEqual(LABELS);
    } finally {
      await pointer.unmount();
    }

    const keyboard = await renderSurface(renderedActions(() => {}), TARGET);
    try {
      await openKeyboard(keyboard);
      expect(labels()).toEqual(pointerLabels);
    } finally {
      await keyboard.unmount();
    }
  });

  it("renders no dropdown when the resolver is empty", async () => {
    const view = await renderSurface([], TARGET);
    try {
      await openPointer(view);
      expect(document.querySelector('[role="menu"]')).toBeNull();
      await openKeyboard(view);
      expect(document.querySelector('[role="menu"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("opens a window menu on Shift+F10 when the anchor has no box", async () => {
    const view = await renderSurface(renderedActions(() => {}), "window:chat", "window");
    try {
      const focused = view.anchor.querySelector<HTMLElement>("[data-anchor-child]") as HTMLElement;
      stubRect(view.anchor, 0, 0, 0, 0);
      stubRect(focused, 200, 120, 400, 300);
      const dispatched: MouseEvent[] = [];
      view.anchor.addEventListener("contextmenu", (event) => {
        dispatched.push(event as MouseEvent);
      });
      await act(async () => {
        focused.focus();
        focused.dispatchEvent(
          new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }),
        );
      });
      await flush();
      expect(document.querySelector('[role="menu"]')).not.toBeNull();
      expect(labels()).toEqual(LABELS);
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0].clientX).toBe(400);
      expect(dispatched[0].clientY).toBe(270);
    } finally {
      await view.unmount();
    }
  });

  it("renders a submenu and the disabled reason", async () => {
    const actions = [
      action("group", "Group", { children: [action("child", "Child")] }),
      action("off", "Off", { disabled: true, disabledReason: "Not available" }),
    ];
    const view = await renderSurface(actions, TARGET);
    try {
      await openPointer(view);
      const subItem = document.querySelector<HTMLElement>("[data-sub-menu-item]");
      expect(subItem?.textContent).toContain("Group");

      const disabled = document.querySelector<HTMLElement>(
        '[data-menu-item][title="Not available"]',
      );
      expect(disabled).not.toBeNull();
      expect(disabled?.getAttribute("data-disabled")).toBe("true");
      expect(disabled?.getAttribute("aria-disabled")).toBe("true");

      await act(async () => {
        subItem?.focus();
        subItem?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
        );
      });
      await flush();
      const texts = Array.from(
        document.querySelectorAll<HTMLElement>("[data-menu-item-label]"),
      ).map((node) => node.textContent ?? "");
      expect(texts).toContain("Group");
      expect(texts).toContain("Child");
    } finally {
      await view.unmount();
    }
  });
});

// A hand-rolled windowed list (F-10 on a scrolled row list): 60 rows, 10 slots
// keyed by slot index, so scrolling re-targets a slot's DOM node exactly like
// the P3A `@tanstack/react-virtual` recycle will. happy-dom has no layout, so
// any position assertion stubs `getBoundingClientRect` on the row anchor.

const ROW_HEIGHT = 24;
const VIEWPORT_ROWS = 10;
const TOTAL_ROWS = 60;
const SCROLL_TO_45 = 45 * ROW_HEIGHT;

interface RowItem {
  id: string;
  label: string;
}

const ITEMS: RowItem[] = Array.from({ length: TOTAL_ROWS }, (_, index) => ({
  id: `row-${index}`,
  label: `Row ${index}`,
}));

type MenuRegistry = ReturnType<typeof createMenuRegistry>;

function rowRegistry(runs: unknown[] = []): MenuRegistry {
  return createMenuRegistry({
    row: (target) => {
      const item = target as RowItem;
      const run = (picked: unknown): void => {
        runs.push(picked);
      };
      return [
        { id: `${item.id}.open`, label: `${item.label} open`, run },
        { id: `${item.id}.delete`, label: `${item.label} delete`, run },
      ];
    },
  });
}

function WindowedRows({ registry }: { registry: MenuRegistry }) {
  const [top, setTop] = useState(0);
  const first = Math.floor(top / ROW_HEIGHT);
  return (
    <div
      data-row-window
      style={{ height: 240, overflow: "auto" }}
      onScroll={(event) => setTop(event.currentTarget.scrollTop)}
    >
      <div style={{ position: "relative", height: TOTAL_ROWS * ROW_HEIGHT }}>
        {Array.from({ length: VIEWPORT_ROWS }, (_, slot) => {
          const index = first + slot;
          const item = ITEMS[index];
          return (
            <div
              key={slot}
              data-slot={slot}
              data-row-id={item.id}
              style={{ position: "absolute", top: index * ROW_HEIGHT, height: ROW_HEIGHT }}
            >
              <SurfaceMenu kind="row" target={item} registry={registry}>
                <button type="button" data-row-button>
                  {item.label}
                </button>
              </SurfaceMenu>
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface Windowed {
  container: HTMLDivElement;
  list: HTMLElement;
  unmount(): Promise<void>;
}

async function mountWindow(registry: MenuRegistry): Promise<Windowed> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <AppProviders>
        <WindowedRows registry={registry} />
      </AppProviders>,
    );
  });
  const list = container.querySelector<HTMLElement>("[data-row-window]") as HTMLElement;
  return {
    container,
    list,
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

async function scrollList(view: Windowed, top: number): Promise<void> {
  await act(async () => {
    view.list.scrollTop = top;
    view.list.dispatchEvent(new Event("scroll"));
  });
}

function slotNode(view: Windowed, slot: number): HTMLElement {
  return view.container.querySelector<HTMLElement>(`[data-slot="${slot}"]`) as HTMLElement;
}

function slotAnchor(view: Windowed, slot: number): HTMLElement {
  return slotNode(view, slot).querySelector("button")?.parentElement as HTMLElement;
}

function renderedRowIds(view: Windowed): string[] {
  return Array.from(view.container.querySelectorAll<HTMLElement>("[data-row-id]")).map(
    (node) => node.dataset.rowId ?? "",
  );
}

/** Give each rendered anchor the rect its scrolled position implies. */
function stubRowRects(view: Windowed, top: number): void {
  for (const node of Array.from(view.container.querySelectorAll<HTMLElement>("[data-row-id]"))) {
    const index = Number((node.dataset.rowId ?? "").replace("row-", ""));
    const y = index * ROW_HEIGHT - top;
    const anchor = node.querySelector("button")?.parentElement;
    if (!anchor) continue;
    Object.defineProperty(anchor, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        x: 0,
        y,
        top: y,
        left: 0,
        bottom: y + ROW_HEIGHT,
        right: 240,
        width: 240,
        height: ROW_HEIGHT,
        toJSON: () => ({}),
      }),
    });
  }
}

async function clickFirstMenuItem(): Promise<void> {
  const item = document
    .querySelector<HTMLElement>('[data-menu-item-label]')
    ?.closest<HTMLElement>("[data-menu-item]");
  expect(item).not.toBeNull();
  await act(async () => {
    item?.click();
  });
}

describe("SurfaceMenu on a scrolled windowed row list", () => {
  it("opens the row under the window after scrolling to row ~45", async () => {
    const runs: unknown[] = [];
    const view = await mountWindow(rowRegistry(runs));
    try {
      await scrollList(view, SCROLL_TO_45);
      expect(renderedRowIds(view)).toEqual(
        Array.from({ length: VIEWPORT_ROWS }, (_, slot) => `row-${45 + slot}`),
      );

      await contextMenuAt(slotAnchor(view, 0));
      expect(labels()).toEqual(["Row 45 open", "Row 45 delete"]);

      await clickFirstMenuItem();
      expect(runs).toHaveLength(1);
      expect(runs[0]).toBe(ITEMS[45]);
    } finally {
      await view.unmount();
    }
  });

  it("re-targets the open menu when a rendered row recycles", async () => {
    const view = await mountWindow(rowRegistry());
    try {
      await scrollList(view, SCROLL_TO_45);
      const anchor = slotAnchor(view, 2);
      await contextMenuAt(anchor);
      expect(labels()).toEqual(["Row 47 open", "Row 47 delete"]);

      await scrollList(view, 0);
      // Same slot component and DOM node, new target: the open menu follows it.
      expect(slotAnchor(view, 2)).toBe(anchor);
      expect(renderedRowIds(view)[2]).toBe("row-2");
      expect(labels()).toEqual(["Row 2 open", "Row 2 delete"]);
    } finally {
      await view.unmount();
    }
  });

  it("opens the Shift+F10 menu at the focused row's scrolled rect", async () => {
    const view = await mountWindow(rowRegistry());
    try {
      await scrollList(view, SCROLL_TO_45);
      stubRowRects(view, SCROLL_TO_45);

      const button = slotNode(view, 3).querySelector<HTMLElement>(
        "[data-row-button]",
      ) as HTMLElement;
      const anchor = button.parentElement as HTMLElement;
      const dispatched: MouseEvent[] = [];
      anchor.addEventListener("contextmenu", (event) => {
        dispatched.push(event as MouseEvent);
      });

      await act(async () => {
        button.focus();
        button.dispatchEvent(
          new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }),
        );
      });
      await flush();

      expect(document.querySelector('[role="menu"]')).not.toBeNull();
      expect(labels()).toEqual(["Row 48 open", "Row 48 delete"]);
      // Row 48 at scrollTop 1080: top 72, centered in a 24px row.
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0].clientY).toBe(48 * ROW_HEIGHT - SCROLL_TO_45 + ROW_HEIGHT / 2);
      expect(dispatched[0].clientX).toBe(120);
    } finally {
      await view.unmount();
    }
  });
});
