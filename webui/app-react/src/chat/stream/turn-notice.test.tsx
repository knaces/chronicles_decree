// @vitest-environment happy-dom
// Turn notice (ui-chat-stream.md 9 Phase B2): the terminal job state above the
// turn it belongs to. Error keeps the request id + copy and offers the repair
// menu; cancelled is neutral and says the kept reply is still usable.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../design/mantine-provider";
import { TurnNotice } from "./turn-notice";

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

function menuItem(label: string): HTMLElement | null {
  return (
    Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"], button')).find(
      (node) => (node.textContent ?? "").trim() === label,
    ) ?? null
  );
}

describe("TurnNotice", () => {
  it("renders the failed generation with its request id and repair menu", async () => {
    const repair = vi.fn();
    const view = await mount(
      <TurnNotice
        kind="error"
        message="provider down"
        requestId="req-9"
        repair={[{ id: "regenerate", label: "Regenerate reply", run: repair }]}
      />,
    );
    try {
      const root = view.container.querySelector<HTMLElement>(
        '[data-ui-surface="chat-turn-notice"]',
      );
      expect(root?.getAttribute("data-ui-state")).toBe("error");
      expect(view.container.textContent).toContain("Generation failed");
      expect(view.container.textContent).toContain("provider down");
      expect(view.container.querySelector("[data-ui-request-id]")?.textContent).toBe(
        "req-9",
      );

      await act(async () => {
        view.container
          .querySelector<HTMLButtonElement>('[data-ui-action="repair"]')
          ?.click();
      });
      const entry = menuItem("Regenerate reply");
      expect(entry).not.toBeNull();
      await act(async () => {
        entry?.click();
      });
      expect(repair).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });

  it("falls back to the outcome copy without a server message and skips an empty repair", async () => {
    const view = await mount(<TurnNotice kind="error" repair={[]} />);
    try {
      expect(view.container.textContent).toContain(
        "The generation failed before it produced a reply.",
      );
      expect(view.container.querySelector('[data-ui-action="repair"]')).toBeNull();
      expect(view.container.querySelector("[data-ui-request-id]")).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("renders a neutral cancelled notice with no badges or marker", async () => {
    const view = await mount(<TurnNotice kind="cancelled" requestId="req-9" />);
    try {
      const root = view.container.querySelector<HTMLElement>(
        '[data-ui-surface="chat-turn-notice"]',
      );
      expect(root?.getAttribute("data-turn-notice")).toBe("cancelled");
      expect(root?.getAttribute("data-ui-state")).toBeNull();
      expect(view.container.textContent).toContain("Generation stopped");
      expect(view.container.textContent).toContain(
        "The reply was kept as written. You can regenerate or delete it.",
      );
      expect(view.container.querySelector("[data-ui-request-id]")).toBeNull();
      expect(view.container.querySelector(".mantine-Badge-root")).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
