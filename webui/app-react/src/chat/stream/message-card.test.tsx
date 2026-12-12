// @vitest-environment happy-dom
// Message card (ui-chat-stream.md 8, 8.1, 9 A2.2): stage badge and start
// border, provisional identity suppression, caret follows the live flag,
// reasoning/media sections, at most three badges plus a details popover, and
// one shared kebab/context menu.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "../../design/mantine-provider";
import { MessageCard } from "./message-card";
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

const ROW = makeTurn({ id: 7, ts: 1700000000, text: "reply text", member: 2 });

describe("MessageCard", () => {
  it("paints the stage badge, the start border, and the identity metadata", async () => {
    const view = await mount(
      <MessageCard row={ROW} stage="party" provisional={false} memberName="Aria" />,
    );
    try {
      const card = view.container.querySelector<HTMLElement>(
        '[data-ui-surface="chat-message"]',
      );
      expect(card).not.toBeNull();
      expect(card?.getAttribute("data-role")).toBe("message");
      expect(card?.getAttribute("data-stream-stage")).toBe("party");
      expect(card?.getAttribute("data-stream-row")).toBe("7");
      expect(card?.style.borderLeftColor).toBe("var(--ui-success)");
      expect(view.container.textContent).toContain("Party");
      expect(view.container.textContent).toContain("Aria");
      expect(view.container.textContent).toContain("#7");
      expect(view.container.textContent).toMatch(/\d\d:\d\d/);
      expect(view.container.textContent).toContain("reply text");
    } finally {
      await view.unmount();
    }
  });

  it("hides identity metadata for a provisional or row-less attempt", async () => {
    const provisional = await mount(
      <MessageCard row={ROW} stage="primary" provisional />,
    );
    try {
      const card = provisional.container.querySelector<HTMLElement>(
        '[data-ui-surface="chat-message"]',
      );
      expect(card?.textContent).not.toContain("#7");
    } finally {
      await provisional.unmount();
    }

    const live = await mount(
      <MessageCard row={null} text="streaming now" stage="primary" provisional live streaming />,
    );
    try {
      const card = live.container.querySelector<HTMLElement>(
        '[data-ui-surface="chat-message"]',
      );
      expect(card?.hasAttribute("data-stream-row")).toBe(false);
      expect(card?.getAttribute("data-stream-live")).toBe("true");
      expect(live.container.textContent).toContain("streaming now");
      expect(live.container.querySelector("[data-stream-caret]")).not.toBeNull();
    } finally {
      await live.unmount();
    }
  });

  it("draws a caret only on a live, streaming card", async () => {
    const finished = await mount(
      <MessageCard row={ROW} stage="primary" provisional={false} live />,
    );
    try {
      expect(finished.container.querySelector("[data-stream-caret]")).toBeNull();
    } finally {
      await finished.unmount();
    }
  });

  it("renders reasoning and media sections under the body", async () => {
    const onToggleReasoning = vi.fn();
    const onToggleMedia = vi.fn();
    const view = await mount(
      <MessageCard
        row={ROW}
        stage="primary"
        provisional={false}
        reasoning={{ text: "because", expanded: false, onToggle: onToggleReasoning }}
        media={{
          items: [{ id: "m1", url: "/a.png", alt: "scene", width: 4, height: 3 }],
          expanded: false,
          onToggle: onToggleMedia,
        }}
      />,
    );
    try {
      const reasoning = view.container.querySelector("[data-reasoning-block]");
      const media = view.container.querySelector("[data-media-block]");
      const prose = view.container.querySelector("[data-ui-prose]");
      expect(reasoning).not.toBeNull();
      expect(media).not.toBeNull();
      expect(
        prose && reasoning && prose.compareDocumentPosition(reasoning) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();

      const toggle = view.container.querySelector<HTMLButtonElement>(
        "[data-reasoning-toggle]",
      );
      await act(async () => {
        toggle?.click();
      });
      expect(onToggleReasoning).toHaveBeenCalledTimes(1);

      const mediaToggle = view.container.querySelector<HTMLButtonElement>(
        "[data-media-toggle]",
      );
      await act(async () => {
        mediaToggle?.click();
      });
      expect(onToggleMedia).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });

  it("keeps three badges visible and pushes the rest into the details popover", async () => {
    const view = await mount(
      <MessageCard
        row={ROW}
        stage="followup"
        provisional={false}
        edited
        compressed
        stale
      />,
    );
    try {
      const badgeText = view.container.textContent ?? "";
      expect(badgeText).toContain("Follow-up");
      expect(badgeText).toContain("Edited");
      expect(badgeText).toContain("Compressed");
      expect(badgeText).not.toContain("Stale");

      const more = view.container.querySelector<HTMLButtonElement>(
        '[aria-label="More badges"]',
      );
      expect(more).not.toBeNull();
      await act(async () => {
        more?.click();
      });
      expect(document.body.textContent).toContain("Stale");
    } finally {
      await view.unmount();
    }
  });

  it("copies through the footer control and opens the shared action menu", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(globalThis.navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const run = vi.fn();
    const view = await mount(
      <MessageCard
        row={ROW}
        stage="primary"
        provisional={false}
        actions={[{ id: "copy", label: "Copy message", run }]}
      />,
    );
    try {
      const copy = view.container.querySelector<HTMLButtonElement>(
        '[aria-label="Copy text"]',
      );
      await act(async () => {
        copy?.click();
      });
      expect(writeText).toHaveBeenCalledWith("reply text");

      const kebab = view.container.querySelector<HTMLButtonElement>(
        '[aria-label="Message actions"]',
      );
      await act(async () => {
        kebab?.click();
      });
      const item = Array.from(
        document.body.querySelectorAll<HTMLElement>('[role="menuitem"], button'),
      ).find((node) => node.textContent === "Copy message");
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
