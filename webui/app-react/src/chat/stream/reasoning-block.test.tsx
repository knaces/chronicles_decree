// @vitest-environment happy-dom
// Reasoning preview (ui-chat-stream.md 8, 9 A2.1): collapsed clamps to two
// lines, expanded shows the full text, and neither state introduces an inner
// scroller. The toggle is an accessible button.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { ReasoningBlock } from "./reasoning-block";

const TEXT = "first line\nsecond line\nthird line";

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mount(element: ReactElement): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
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

function bodyOf(container: HTMLElement): HTMLElement {
  return container.querySelector("[data-reasoning-body]") as HTMLElement;
}

describe("ReasoningBlock", () => {
  it("clamps the collapsed preview without a scroller", async () => {
    const view = await mount(
      <ReasoningBlock text={TEXT} expanded={false} onToggle={() => {}} />,
    );
    try {
      const body = bodyOf(view.container);
      expect(body.getAttribute("data-reasoning-body")).toBe("collapsed");
      expect(body.textContent).toBe(TEXT);
      expect(body.style.overflowY).toBe("");
      expect(body.style.maxHeight).toBe("");
      expect(body.style.getPropertyValue("line-clamp")).toBe("2");
    } finally {
      await view.unmount();
    }
  });

  it("shows the full text when expanded without a scroller", async () => {
    const view = await mount(
      <ReasoningBlock text={TEXT} expanded onToggle={() => {}} />,
    );
    try {
      const body = bodyOf(view.container);
      expect(body.getAttribute("data-reasoning-body")).toBe("expanded");
      expect(body.textContent).toBe(TEXT);
      expect(body.style.overflowY).toBe("");
      expect(body.style.maxHeight).toBe("");
    } finally {
      await view.unmount();
    }
  });

  it("toggles through a button that reports its expanded state", async () => {
    const onToggle = vi.fn();
    const view = await mount(
      <ReasoningBlock text={TEXT} expanded={false} onToggle={onToggle} />,
    );
    try {
      const toggle = view.container.querySelector<HTMLButtonElement>(
        "[data-reasoning-toggle]",
      );
      expect(toggle).not.toBeNull();
      expect(toggle?.getAttribute("aria-expanded")).toBe("false");
      expect(toggle?.textContent).toBe("Show reasoning");
      await act(async () => {
        toggle?.click();
      });
      expect(onToggle).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });

  it("points the toggle at the body it controls", async () => {
    const view = await mount(
      <ReasoningBlock text={TEXT} expanded={false} onToggle={() => {}} />,
    );
    try {
      const toggle = view.container.querySelector<HTMLButtonElement>(
        "[data-reasoning-toggle]",
      );
      const controls = toggle?.getAttribute("aria-controls") ?? "";
      expect(controls).not.toBe("");
      const body = document.getElementById(controls);
      expect(body).toBe(bodyOf(view.container));
      expect(body?.getAttribute("data-reasoning-body")).toBe("collapsed");
    } finally {
      await view.unmount();
    }
  });
});
