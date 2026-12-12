// @vitest-environment happy-dom
import { act, createElement } from "react";
import type { ElementType, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { AppProviders } from "../design/mantine-provider";
import { OverflowToolbar, splitToolbarItems } from "./overflow-toolbar";
import type { ToolbarItem } from "./overflow-toolbar";

function item(overrides: Partial<ToolbarItem> & { id: string; label: string }): ToolbarItem {
  return {
    tier: 0,
    icon: createElement("span", null),
    onSelect: () => {},
    ...overrides,
  };
}

describe("splitToolbarItems", () => {
  it("drops hidden items before splitting", () => {
    const { required, overflow } = splitToolbarItems([
      item({ id: "a", label: "A", tier: 0 }),
      item({ id: "b", label: "B", tier: 0, hidden: true }),
      item({ id: "c", label: "C", tier: 1, required: true, hidden: true }),
    ]);
    expect(required.map((entry) => entry.id)).toEqual([]);
    expect(overflow.map((entry) => entry.id)).toEqual(["a"]);
  });

  it("keeps required items in declaration order regardless of tier", () => {
    const { required, overflow } = splitToolbarItems([
      item({ id: "r2", label: "R2", tier: 2, required: true }),
      item({ id: "o0", label: "O0", tier: 0 }),
      item({ id: "r0", label: "R0", tier: 0, required: true }),
      item({ id: "o1", label: "O1", tier: 1 }),
      item({ id: "r1", label: "R1", tier: 1, required: true }),
    ]);
    expect(required.map((entry) => entry.id)).toEqual(["r2", "r0", "r1"]);
    expect(overflow.map((entry) => entry.id)).toEqual(["o0", "o1"]);
  });

  it("sorts overflow by tier then declaration order", () => {
    const { overflow } = splitToolbarItems([
      item({ id: "two-a", label: "Two A", tier: 2 }),
      item({ id: "one", label: "One", tier: 1 }),
      item({ id: "two-b", label: "Two B", tier: 2 }),
      item({ id: "zero", label: "Zero", tier: 0 }),
    ]);
    expect(overflow.map((entry) => entry.id)).toEqual(["zero", "one", "two-a", "two-b"]);
  });

  it("returns empty groups for an empty toolbar", () => {
    expect(splitToolbarItems([])).toEqual({ required: [], overflow: [] });
  });
});

// Mantine's polymorphic components do not satisfy createElement's overloads.
function el(component: unknown, props: Record<string, unknown>, ...children: ReactNode[]) {
  return createElement(component as ElementType<Record<string, unknown>>, props, ...children);
}

async function renderToolbar(items: ToolbarItem[]) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      el(AppProviders, {}, el(OverflowToolbar, { items, label: "Chat actions" })),
    );
  });
  return {
    container,
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe("OverflowToolbar rendering", () => {
  const items: ToolbarItem[] = [
    item({ id: "pin", label: "Pin", tier: 2, required: true, onSelect: vi.fn() }),
    item({ id: "archive", label: "Archive", tier: 1, onSelect: vi.fn() }),
    item({
      id: "disabled",
      label: "Disabled action",
      tier: 0,
      disabled: true,
      disabledReason: "Not now",
      onSelect: vi.fn(),
    }),
    item({ id: "delete", label: "Delete chat", tier: 0, danger: true, onSelect: vi.fn() }),
  ];

  it("renders required items outside the overflow group", async () => {
    const view = await renderToolbar(items);
    try {
      const required = view.container.querySelector('[aria-label="Pin"]');
      expect(required).not.toBeNull();
      expect(required?.closest('[data-toolbar-group="overflow"]')).toBeNull();
      expect(
        required?.closest('[data-toolbar-group="required"]'),
      ).not.toBeNull();
      expect(view.container.querySelector('[data-toolbar-group="overflow"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("exposes the disabled reason through title and aria-label", async () => {
    const view = await renderToolbar(items);
    try {
      const title = view.container.querySelector('[title="Not now"]');
      expect(title).not.toBeNull();
      const button = view.container.querySelector('[aria-label="Disabled action"]');
      expect(button).not.toBeNull();
      expect((button as HTMLButtonElement).disabled).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it("marks danger items without relying on color alone", async () => {
    const view = await renderToolbar(items);
    try {
      const danger = view.container.querySelector('[aria-label="Delete chat"]');
      expect(danger?.getAttribute("data-toolbar-danger")).toBe("true");
    } finally {
      await view.unmount();
    }
  });
});
