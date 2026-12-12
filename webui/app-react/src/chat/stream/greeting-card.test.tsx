// @vitest-environment happy-dom
// Greeting card (ui-chat-stream.md 8, 8.1, 9 A2.2; M-19): same anatomy as a
// turn opener with its ordinal, the dialogue-violet start border, a variant
// control, and the shared menu.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../design/mantine-provider";
import { GreetingCard } from "./greeting-card";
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

const ROW = makeTurn({
  id: 1,
  role: "assistant",
  text: "Welcome, traveller.",
  meta: { slot: "greeting", owner_kind: "greeting", system: true },
});

describe("GreetingCard", () => {
  it("renders the greeting anatomy at its ordinal", async () => {
    const view = await mount(<GreetingCard row={ROW} ordinal={2} />);
    try {
      const card = view.container.querySelector<HTMLElement>(
        '[data-ui-surface="chat-greeting"]',
      );
      expect(card).not.toBeNull();
      expect(card?.getAttribute("data-stream-row")).toBe("1");
      expect(card?.style.borderLeftColor).toBe("var(--ui-dialogue)");
      expect(view.container.textContent).toContain("Turn 2");
      expect(view.container.textContent).toContain("Greeting");
      expect(view.container.textContent).toContain("Welcome, traveller.");
      expect(view.container.querySelector("[data-ui-prose]")).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("swipes and opens the shared menu", async () => {
    const onNext = vi.fn();
    const run = vi.fn();
    const view = await mount(
      <GreetingCard
        row={ROW}
        ordinal={0}
        variants={{ index: 0, total: 2, onNext }}
        actions={[{ id: "delete", label: "Delete greeting", run }]}
      />,
    );
    try {
      expect(view.container.querySelector("[data-variant-count]")?.textContent).toBe(
        "1/2",
      );
      const next = view.container.querySelector<HTMLButtonElement>(
        '[aria-label="Next variant"]',
      );
      await act(async () => {
        next?.click();
      });
      expect(onNext).toHaveBeenCalledTimes(1);

      const kebab = view.container.querySelector<HTMLButtonElement>(
        '[aria-label="Message actions"]',
      );
      await act(async () => {
        kebab?.click();
      });
      const item = Array.from(
        document.body.querySelectorAll<HTMLElement>('[role="menuitem"], button'),
      ).find((node) => node.textContent === "Delete greeting");
      await act(async () => {
        item?.click();
      });
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });
});
