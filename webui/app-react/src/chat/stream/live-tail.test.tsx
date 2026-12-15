// @vitest-environment happy-dom
// Live-tail wrapper (ui-chat-stream.md 5, 9 A2.3): one surface hook, the state
// from the caller, the progress pair forwarded verbatim, and no layout of its
// own.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { AppProviders } from "../../design/mantine-provider";
import { LiveTail } from "./live-tail";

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

function progressVar(container: HTMLElement): number {
  const ring = container.querySelector<HTMLElement>(
    '[style*="--border-animate-progress"]',
  );
  const raw = ring?.style.getPropertyValue("--border-animate-progress") ?? "";
  return Number(raw);
}

describe("LiveTail", () => {
  it("reports the caller's state and forwards the progress pair", async () => {
    const view = await mount(
      <LiveTail state="streaming" progress={{ steps: 4, done: 1 }}>
        <span>tail</span>
      </LiveTail>,
    );
    try {
      const surface = view.container.querySelector<HTMLElement>(
        '[data-ui-surface="live-tail"]',
      );
      expect(surface).not.toBeNull();
      expect(surface?.getAttribute("data-ui-state")).toBe("streaming");
      expect(surface?.style.padding).toBe("");
      expect(surface?.style.margin).toBe("");
      expect(surface?.style.height).toBe("");
      expect(view.container.textContent).toContain("tail");
      expect(progressVar(view.container)).toBeCloseTo(0.25);
    } finally {
      await view.unmount();
    }
  });

  it("mounts the beam state while pending", async () => {
    const view = await mount(
      <LiveTail state="pending" progress={{ steps: 2, done: 0 }}>
        <span>tail</span>
      </LiveTail>,
    );
    try {
      expect(
        view.container
          .querySelector('[data-ui-surface="live-tail"]')
          ?.getAttribute("data-ui-state"),
      ).toBe("pending");
      expect(view.container.querySelector('[data-variant="beam"]')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("is busy only while the generation is pending, with no live region", async () => {
    const pending = await mount(
      <LiveTail state="pending" progress={{ steps: 2, done: 0 }}>
        <span>tail</span>
      </LiveTail>,
    );
    try {
      const wrap = pending.container.querySelector<HTMLElement>(
        '[data-ui-surface="live-tail"]',
      );
      expect(wrap?.getAttribute("aria-busy")).toBe("true");
      // Tokens are never announced: the tail is busy, not a status region.
      expect(wrap?.querySelector("[aria-live]")).toBeNull();
      expect(wrap?.querySelector('[role="status"]')).toBeNull();
    } finally {
      await pending.unmount();
    }

    const streaming = await mount(
      <LiveTail state="streaming" progress={{ steps: 4, done: 1 }}>
        <span>tail</span>
      </LiveTail>,
    );
    try {
      const wrap = streaming.container.querySelector<HTMLElement>(
        '[data-ui-surface="live-tail"]',
      );
      expect(wrap?.hasAttribute("aria-busy")).toBe(false);
    } finally {
      await streaming.unmount();
    }
  });
});
