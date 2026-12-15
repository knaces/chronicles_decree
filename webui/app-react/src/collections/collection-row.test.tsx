// @vitest-environment happy-dom
// One collection row (ui-editor-shell.md 6): fixed height, two badges plus a
// collapsed overflow count, selected = accent start border AND a check icon, and
// an always-mounted kebab whose click never activates the row.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { CollectionRow } from "./collection-row";
import type { CollectionRowProps } from "./collection-row";

function rowStyle(node: Element | null): string {
  return node?.getAttribute("style") ?? "";
}

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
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
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function props(overrides: Partial<CollectionRowProps> = {}): CollectionRowProps {
  return {
    id: "abc",
    title: "Primary connection",
    selected: false,
    rowHeight: 56,
    tabIndex: 0,
    onActivate: () => {},
    ...overrides,
  };
}

describe("CollectionRow", () => {
  it("renders at most two badges and collapses the rest into +N", async () => {
    const view = await mount(
      <CollectionRow
        {...props({ badges: ["alpha", "beta", "gamma", "delta"], meta: "OpenAI - gpt-4" })}
      />,
    );
    try {
      const row = view.container.querySelector("[data-ui-collection-row]");
      expect(row?.querySelectorAll("[data-ui-row-badge]")).toHaveLength(2);
      expect(row?.querySelector("[data-ui-row-badge-overflow]")?.textContent).toBe("+2");
      expect(row?.querySelector("[data-ui-row-meta]")?.textContent).toBe("OpenAI - gpt-4");
    } finally {
      await view.unmount();
    }
  });

  it("renders no overflow count when two or fewer badges exist", async () => {
    const view = await mount(<CollectionRow {...props({ badges: ["alpha"] })} />);
    try {
      expect(view.container.querySelector("[data-ui-row-badge-overflow]")).toBeNull();
      expect(view.container.querySelectorAll("[data-ui-row-badge]")).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it("marks selection with a 2px accent start border and a check icon", async () => {
    const view = await mount(<CollectionRow {...props({ selected: true })} />);
    try {
      const row = view.container.querySelector("[data-ui-collection-row]");
      expect(row?.getAttribute("aria-selected")).toBe("true");
      expect(row?.getAttribute("data-ui-selected")).toBe("true");
      expect(rowStyle(row)).toMatch(/border-inline-start-width:\s*2px/);
      expect(rowStyle(row)).toMatch(/border-inline-start-color:\s*var\(--ui-accent\)/);
      expect(row?.querySelector("[data-ui-row-check] svg")).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("uses a transparent border and no check when unselected (never color alone)", async () => {
    const view = await mount(<CollectionRow {...props()} />);
    try {
      const row = view.container.querySelector("[data-ui-collection-row]");
      expect(row?.getAttribute("aria-selected")).toBe("false");
      expect(rowStyle(row)).toMatch(/border-inline-start-color:\s*transparent/);
      expect(row?.querySelector("[data-ui-row-check] svg")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("takes its fixed height from the rowHeight prop", async () => {
    const short = await mount(<CollectionRow {...props({ rowHeight: 56 })} />);
    try {
      const row = short.container.querySelector("[data-ui-collection-row]");
      expect(rowStyle(row)).toMatch(/height:\s*56px/);
    } finally {
      await short.unmount();
    }

    const tall = await mount(<CollectionRow {...props({ rowHeight: 64 })} />);
    try {
      const row = tall.container.querySelector("[data-ui-collection-row]");
      expect(rowStyle(row)).toMatch(/height:\s*64px/);
    } finally {
      await tall.unmount();
    }
  });

  it("mounts the kebab when actions exist and never activates the row from it", async () => {
    const onActivate = vi.fn();
    const onAction = vi.fn();
    const view = await mount(
      <CollectionRow
        {...props({ onActivate, actions: [{ label: "Duplicate", onClick: onAction }] })}
      />,
    );
    try {
      const kebab = view.container.querySelector<HTMLElement>("[data-ui-row-kebab]");
      expect(kebab).not.toBeNull();
      await act(async () => {
        kebab?.click();
      });
      expect(onActivate).not.toHaveBeenCalled();

      const row = view.container.querySelector<HTMLElement>("[data-ui-collection-row]");
      await act(async () => {
        row?.click();
      });
      expect(onActivate).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });

  it("renders no kebab for a row without actions", async () => {
    const view = await mount(<CollectionRow {...props()} />);
    try {
      expect(view.container.querySelector("[data-ui-row-kebab]")).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
