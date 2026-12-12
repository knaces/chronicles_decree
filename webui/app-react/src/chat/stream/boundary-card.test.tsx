// @vitest-environment happy-dom
// Boundary card (ui-chat-stream.md 8, 8.1, 9 A2.2): full width, `min-width:0`,
// the DB row as the only source, and the shared single-menu action surface.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../design/mantine-provider";
import { BoundaryCard } from "./boundary-card";
import type { MenuAction } from "../../shell/menu";
import { makeTurn } from "../../test/stream-fixtures";

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mount(element: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<AppProviders>{element}</AppProviders>);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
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

afterEach(() => {
  document.body.innerHTML = "";
});

const ROW = makeTurn({ id: 12, role: "user", text: "**prompt** text" });

describe("BoundaryCard", () => {
  it("renders the row as a full-width card with its hooks", async () => {
    const view = await mount(<BoundaryCard row={ROW} ordinal={3} />);
    try {
      const card = view.container.querySelector<HTMLElement>(
        '[data-ui-surface="chat-boundary"]',
      );
      expect(card).not.toBeNull();
      expect(card?.getAttribute("data-role")).toBe("boundary");
      expect(card?.getAttribute("data-stream-row")).toBe("12");
      expect(card?.style.width).toBe("100%");
      expect(card?.style.minWidth).toBe("0");
      expect(view.container.textContent).toContain("You");
      expect(view.container.textContent).toContain("#12");
      expect(view.container.textContent).toContain("Turn 3");
      expect(view.container.querySelector("[data-ui-prose] strong")?.textContent).toBe(
        "prompt",
      );
      // No measure cap: the prose wrapper carries no width limit.
      const prose = view.container.querySelector<HTMLElement>("[data-ui-prose]");
      expect(prose?.style.maxWidth).toBe("");
    } finally {
      await view.unmount();
    }
  });

  it("opens one menu from the kebab and runs the shared action", async () => {
    const run = vi.fn();
    const actions: MenuAction[] = [{ id: "delete", label: "Delete turn", run }];
    const view = await mount(
      <BoundaryCard row={ROW} ordinal={1} actions={actions} />,
    );
    try {
      const kebab = view.container.querySelector<HTMLButtonElement>(
        '[aria-label="Message actions"]',
      );
      expect(kebab).not.toBeNull();
      await act(async () => {
        kebab?.click();
      });
      const item = Array.from(
        document.body.querySelectorAll<HTMLElement>('[role="menuitem"], button'),
      ).find((node) => node.textContent === "Delete turn");
      expect(item).not.toBeUndefined();
      await act(async () => {
        item?.click();
      });
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });
});
