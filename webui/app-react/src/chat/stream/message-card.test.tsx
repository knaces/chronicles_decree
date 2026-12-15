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
import { createMenuRegistry, SurfaceMenu } from "../../shell/menu";
import type { MenuAction } from "../../shell/menu";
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

/** Item labels in the portalled dropdown, in render order. */
function menuLabels(): string[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>("[data-menu-dropdown] [data-menu-item-label]"),
  ).map((node) => node.textContent ?? "");
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Opens the menu the way a user would: right-click, or the menu key. */
async function openAt(anchor: HTMLElement, path: "cursor" | "keyboard"): Promise<string[]> {
  await act(async () => {
    anchor.dispatchEvent(
      path === "cursor"
        ? new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: 6,
            clientY: 6,
          })
        : new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }),
    );
  });
  await settle();
  return menuLabels();
}

/** The `CardMenu` anchor div, which wraps the card paper. */
function cardAnchor(container: HTMLElement): HTMLElement {
  return container.querySelector<HTMLElement>('[data-ui-surface="chat-message"]')
    ?.parentElement as HTMLElement;
}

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
      expect(copy).not.toBeNull();
      expect(copy?.getAttribute("data-ui-copy")).toBe("idle");
      await act(async () => {
        copy?.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(writeText).toHaveBeenCalledWith("reply text");
      // The "Copied" affordance is the Mantine `CopyButton` state, not local.
      expect(copy?.getAttribute("data-ui-copy")).toBe("copied");
      expect(copy?.querySelector("svg")?.getAttribute("class")).toContain(
        "tabler-icon-check",
      );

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

  it("opens the same stream item set from the keyboard and cursor on the card and the shell menu", async () => {
    const run = vi.fn();
    const actions: MenuAction[] = [
      { id: "retry", label: "Retry", run },
      { id: "delete", label: "Delete", run, danger: true },
    ];
    const registry = createMenuRegistry({ stream: () => actions });
    const resolved = registry.resolve("stream", ROW);
    const cardProps = {
      row: ROW,
      stage: "primary" as const,
      provisional: false,
      actions: resolved,
    };

    const cursorCard = await mount(<MessageCard {...cardProps} />);
    const cardCursor = await openAt(cardAnchor(cursorCard.container), "cursor");
    await cursorCard.unmount();

    const keyboardCard = await mount(<MessageCard {...cardProps} />);
    const cardKeyboard = await openAt(cardAnchor(keyboardCard.container), "keyboard");
    await keyboardCard.unmount();

    const shellCursorView = await mount(
      <SurfaceMenu kind="stream" target={ROW} registry={registry}>
        <button type="button" data-anchor-child>
          row
        </button>
      </SurfaceMenu>,
    );
    const cursorAnchor = shellCursorView.container.querySelector("[data-anchor-child]")
      ?.parentElement as HTMLElement;
    const shellCursor = await openAt(cursorAnchor, "cursor");
    await shellCursorView.unmount();

    const shellKeyboardView = await mount(
      <SurfaceMenu kind="stream" target={ROW} registry={registry}>
        <button type="button" data-anchor-child>
          row
        </button>
      </SurfaceMenu>,
    );
    const keyboardAnchor = shellKeyboardView.container.querySelector("[data-anchor-child]")
      ?.parentElement as HTMLElement;
    const shellKeyboard = await openAt(keyboardAnchor, "keyboard");
    await shellKeyboardView.unmount();

    // Parity, not just "it opens": one item set for one target on every path.
    expect(cardCursor).toEqual(["Retry", "Delete"]);
    expect(cardKeyboard).toEqual(cardCursor);
    expect(shellCursor).toEqual(cardCursor);
    expect(shellKeyboard).toEqual(cardCursor);
  });
});
