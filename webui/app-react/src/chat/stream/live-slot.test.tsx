// @vitest-environment happy-dom
// Live slot (ui-chat-stream.md 4.2, 6.2, 9 A2.2): a reserved placeholder until
// text arrives, then provisional cards (split for grouped party), with growth
// reported once per text change.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../design/mantine-provider";
import { LiveSlot } from "./live-slot";
import type { StageAnnotation } from "./types";

interface Mounted {
  container: HTMLDivElement;
  render(next: ReactElement): Promise<void>;
  unmount(): Promise<void>;
}

async function mount(element: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const render = async (next: ReactElement): Promise<void> => {
    await act(async () => {
      root.render(<AppProviders>{next}</AppProviders>);
    });
  };
  await render(element);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return {
    container,
    render,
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

const PRIMARY: StageAnnotation = {
  stage: "primary",
  member: null,
  candidates: [""],
  index: 0,
  pending: true,
};

const GROUPED: StageAnnotation = {
  stage: "party",
  member: null,
  candidates: [""],
  index: 0,
  pending: true,
};

describe("LiveSlot", () => {
  it("reserves exactly the placeholder height before any text", async () => {
    const onGrowth = vi.fn();
    const view = await mount(
      <LiveSlot stage={PRIMARY} text="" onGrowth={onGrowth} />,
    );
    try {
      const box = view.container.querySelector<HTMLElement>(
        "[data-stream-placeholder]",
      );
      expect(box).not.toBeNull();
      expect(box?.style.height).toBe("72px");
      expect(box?.getAttribute("aria-hidden")).toBe("true");
      expect(box?.getAttribute("data-stream-stage")).toBe("primary");
      expect(box?.children.length).toBe(3);
      expect(view.container.querySelector('[data-ui-surface="chat-message"]')).toBeNull();
      expect(onGrowth).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });

  it("renders one provisional live card with a caret once text arrives", async () => {
    const onGrowth = vi.fn();
    const onText = vi.fn();
    const view = await mount(
      <LiveSlot stage={PRIMARY} text="hello" onGrowth={onGrowth} onText={onText} />,
    );
    try {
      const card = view.container.querySelector<HTMLElement>(
        '[data-ui-surface="chat-message"]',
      );
      expect(card).not.toBeNull();
      expect(card?.getAttribute("data-stream-live")).toBe("true");
      expect(card?.hasAttribute("data-stream-row")).toBe(false);
      expect(view.container.textContent).toContain("hello");
      expect(view.container.querySelector("[data-stream-caret]")).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("splits a grouped party stream into one card per speaker", async () => {
    const text =
      '<turn character="Aria">one</turn><turn character="Bran">two';
    const view = await mount(
      <LiveSlot stage={GROUPED} text={text} onGrowth={() => {}} />,
    );
    try {
      const cards = view.container.querySelectorAll(
        '[data-ui-surface="chat-message"]',
      );
      expect(cards).toHaveLength(2);
      expect(cards[0].textContent).toContain("Aria");
      expect(cards[0].textContent).toContain("one");
      expect(cards[1].textContent).toContain("tw");
      expect(view.container.textContent).not.toContain("<turn");
    } finally {
      await view.unmount();
    }
  });

  it("reports growth only when the text changes, never during render", async () => {
    const onGrowth = vi.fn();
    const onText = vi.fn();
    const view = await mount(
      <LiveSlot stage={PRIMARY} text="" onGrowth={onGrowth} onText={onText} />,
    );
    try {
      expect(onGrowth).not.toHaveBeenCalled();
      expect(onText).toHaveBeenLastCalledWith("");

      await view.render(
        <LiveSlot stage={PRIMARY} text="x" onGrowth={onGrowth} onText={onText} />,
      );
      expect(onGrowth).toHaveBeenCalledTimes(1);
      expect(onText).toHaveBeenLastCalledWith("x");

      onGrowth.mockClear();
      await view.render(
        <LiveSlot stage={PRIMARY} text="x" onGrowth={onGrowth} onText={onText} />,
      );
      expect(onGrowth).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });
});
