// @vitest-environment happy-dom
// The app-root announcement channel (P5 Phase 6, ui-foundation.md F-21): two
// atomic live regions, politeness routing, the 1500 ms triple dedupe, message
// replacement, empty-input suppression, pre-mount announcements, and the
// test-only reset.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ANNOUNCE_DEDUPE_MS,
  AnnounceHost,
  announce,
  resetAnnouncer,
} from "./announcer";

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mountHost(): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<AnnounceHost />);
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

function region(
  container: HTMLElement,
  politeness: "polite" | "assertive",
): HTMLElement | null {
  return container.querySelector<HTMLElement>(
    `[data-a11y-announcer="${politeness}"]`,
  );
}

function text(container: HTMLElement, politeness: "polite" | "assertive"): string {
  return region(container, politeness)?.textContent ?? "";
}

beforeEach(() => {
  resetAnnouncer();
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("AnnounceHost", () => {
  it("renders one atomic, visually hidden region per politeness", async () => {
    const view = await mountHost();
    try {
      const polite = region(view.container, "polite");
      const assertive = region(view.container, "assertive");
      expect(polite?.getAttribute("aria-live")).toBe("polite");
      expect(polite?.getAttribute("role")).toBe("status");
      expect(assertive?.getAttribute("aria-live")).toBe("assertive");
      expect(assertive?.getAttribute("role")).toBe("alert");
      for (const node of [polite, assertive]) {
        expect(node).not.toBeNull();
        expect(node?.getAttribute("aria-atomic")).toBe("true");
        expect(node?.style.position).toBe("absolute");
        expect(node?.style.width).toBe("1px");
        expect(node?.style.height).toBe("1px");
        expect(node?.style.overflow).toBe("hidden");
      }
    } finally {
      await view.unmount();
    }
  });

  it("routes polite and assertive messages to their own region", async () => {
    const view = await mountHost();
    try {
      await act(async () => {
        announce("Saved");
      });
      expect(text(view.container, "polite")).toBe("Saved");
      expect(text(view.container, "assertive")).toBe("");

      await act(async () => {
        announce("Generation failed", { politeness: "assertive" });
      });
      expect(text(view.container, "assertive")).toBe("Generation failed");
      // The regions are independent: speaking one never clears the other.
      expect(text(view.container, "polite")).toBe("Saved");
    } finally {
      await view.unmount();
    }
  });

  it("replaces the region text instead of queueing", async () => {
    const view = await mountHost();
    try {
      await act(async () => {
        announce("First message", { key: "one" });
      });
      await act(async () => {
        announce("Second message", { key: "two" });
      });
      expect(text(view.container, "polite")).toBe("Second message");
    } finally {
      await view.unmount();
    }
  });

  it("ignores empty and whitespace-only messages", async () => {
    const view = await mountHost();
    try {
      await act(async () => {
        announce("");
        announce("   ");
      });
      expect(text(view.container, "polite")).toBe("");
      expect(text(view.container, "assertive")).toBe("");
    } finally {
      await view.unmount();
    }
  });

  it("dedupes one triple inside 1500 ms and lets it through after", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_700_000_000_000);
    const view = await mountHost();
    try {
      await act(async () => {
        announce("Saved", { key: "save:x" });
      });
      expect(text(view.container, "polite")).toBe("Saved");

      // A different message replaces the region, so a suppression is visible.
      await act(async () => {
        announce("Working", { key: "other" });
      });
      expect(text(view.container, "polite")).toBe("Working");

      await act(async () => {
        announce("Saved", { key: "save:x" });
      });
      expect(text(view.container, "polite")).toBe("Working");

      vi.setSystemTime(1_700_000_000_000 + ANNOUNCE_DEDUPE_MS + 1);
      await act(async () => {
        announce("Saved", { key: "save:x" });
      });
      expect(text(view.container, "polite")).toBe("Saved");
    } finally {
      await view.unmount();
    }
  });

  it("paints an announcement made before the host mounts", async () => {
    announce("Early status", { key: "early" });
    const view = await mountHost();
    try {
      expect(text(view.container, "polite")).toBe("Early status");
    } finally {
      await view.unmount();
    }
  });

  it("clears text and dedupe through resetAnnouncer", async () => {
    const view = await mountHost();
    try {
      await act(async () => {
        announce("Saved", { key: "save:x" });
      });
      expect(text(view.container, "polite")).toBe("Saved");

      await act(async () => {
        resetAnnouncer();
      });
      expect(text(view.container, "polite")).toBe("");

      // The dedupe memory is gone with the text: the same triple speaks again.
      await act(async () => {
        announce("Saved", { key: "save:x" });
      });
      expect(text(view.container, "polite")).toBe("Saved");
    } finally {
      await view.unmount();
    }
  });
});
