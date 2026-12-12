// @vitest-environment happy-dom
// Stream pin controller (ui-chat-stream.md 6.2). happy-dom has no layout, so
// every scroll metric is stubbed on the probe element before the hook's first
// layout effect can read it.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createElement } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { useStreamScroll } from "./use-stream-scroll";
import type { StreamScroll, StreamScrollOptions } from "./use-stream-scroll";
import type { SealedVirtualizerHandle } from "./virtualizer";

const metrics = { scrollHeight: 0, clientHeight: 0, scrollTop: 0 };
const writes: number[] = [];
const scrollToCalls: ScrollToOptions[] = [];
// vitest's happy-dom environment rewrites `import.meta.url`.
const STREAM_DIR = [
  join(process.cwd(), "src", "chat", "stream"),
  join(process.cwd(), "app-react", "src", "chat", "stream"),
].find((candidate) => existsSync(candidate)) as string;

let options: StreamScrollOptions = { pendingTurns: 0 };
let handle: StreamScroll | null = null;

function stubElement(node: HTMLElement): void {
  Object.defineProperty(node, "scrollHeight", {
    configurable: true,
    get: () => metrics.scrollHeight,
  });
  Object.defineProperty(node, "clientHeight", {
    configurable: true,
    get: () => metrics.clientHeight,
  });
  Object.defineProperty(node, "scrollTop", {
    configurable: true,
    get: () => metrics.scrollTop,
    set: (value: number) => {
      metrics.scrollTop = value;
      writes.push(value);
    },
  });
  Object.defineProperty(node, "scrollTo", {
    configurable: true,
    value: (value: ScrollToOptions) => {
      scrollToCalls.push(value);
      if (value.top !== undefined) metrics.scrollTop = value.top;
    },
  });
}

function Probe(): ReactElement {
  const scroll = useStreamScroll(options);
  handle = scroll;
  return createElement("div", {
    "data-scroll-probe": true,
    style: { height: 100, overflowY: "auto" },
    ref: (node: HTMLDivElement | null) => {
      scroll.scrollRef.current = node;
      if (node) stubElement(node);
    },
    ...scroll.scrollHandlers,
  });
}

interface Harness {
  container: HTMLDivElement;
  element: HTMLElement;
  readonly scroll: StreamScroll;
  unmount(): Promise<void>;
}

async function mount(overrides: Partial<StreamScrollOptions> = {}): Promise<Harness> {
  options = { pendingTurns: 0, ...overrides };
  metrics.scrollHeight = 1000;
  metrics.clientHeight = 100;
  metrics.scrollTop = 500;
  writes.length = 0;
  scrollToCalls.length = 0;

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(Probe));
  });
  const element = container.querySelector<HTMLElement>(
    "[data-scroll-probe]",
  ) as HTMLElement;
  return {
    container,
    element,
    get scroll() {
      return handle as StreamScroll;
    },
    async unmount() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

async function frame(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

async function emitScroll(view: Harness, top: number): Promise<void> {
  metrics.scrollTop = top;
  await act(async () => {
    view.element.dispatchEvent(new Event("scroll"));
  });
}

async function emitWheel(view: Harness, deltaY: number): Promise<void> {
  await act(async () => {
    view.element.dispatchEvent(
      new WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true }),
    );
  });
}

async function emitKey(view: Harness, key: string): Promise<void> {
  await act(async () => {
    view.element.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true }),
    );
  });
}

function addRow(view: Harness, id: number, offsetTop: number, height: number): HTMLElement {
  const row = document.createElement("div");
  row.dataset.streamRow = String(id);
  Object.defineProperty(row, "offsetTop", { configurable: true, value: offsetTop });
  Object.defineProperty(row, "offsetHeight", { configurable: true, value: height });
  view.element.appendChild(row);
  return row;
}

function addTurn(
  view: Harness,
  turnKey: string,
  offsetTop: number,
  height: number,
): HTMLElement {
  const node = document.createElement("div");
  node.dataset.streamTurn = turnKey;
  Object.defineProperty(node, "offsetTop", { configurable: true, value: offsetTop });
  Object.defineProperty(node, "offsetHeight", { configurable: true, value: height });
  view.element.appendChild(node);
  return node;
}

function fakeVirtualizer(
  indexFor: (key: string) => number | undefined,
): { handle: SealedVirtualizerHandle; scrollToIndex: ReturnType<typeof vi.fn>; measure: ReturnType<typeof vi.fn> } {
  const scrollToIndex = vi.fn();
  const measure = vi.fn();
  return {
    scrollToIndex,
    measure,
    handle: {
      virtualizer: {} as SealedVirtualizerHandle["virtualizer"],
      virtualItems: [],
      measure,
      scrollToIndex,
      indexForTurnKey: indexFor,
    },
  };
}

describe("useStreamScroll", () => {
  it("pins and scrolls to the bottom on mount", async () => {
    const view = await mount();
    try {
      expect(view.scroll.isPinned).toBe(true);
      expect(metrics.scrollTop).toBe(1000);
      expect(writes).toEqual([1000]);
    } finally {
      await view.unmount();
    }
  });

  it("treats 48 px from the bottom as pinned and 49 px as unpinned", async () => {
    const view = await mount();
    try {
      await emitScroll(view, 1000 - 100 - 48);
      expect(view.scroll.isPinned).toBe(true);
      await emitScroll(view, 1000 - 100 - 49);
      expect(view.scroll.isPinned).toBe(false);
      await emitScroll(view, 1000 - 100 - 48);
      expect(view.scroll.isPinned).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it("unpins on an upward wheel and ignores a downward one", async () => {
    const view = await mount();
    try {
      await emitWheel(view, -3);
      expect(view.scroll.isPinned).toBe(false);
      await emitWheel(view, 3);
      expect(view.scroll.isPinned).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it.each(["PageUp", "ArrowUp", "Home"])("unpins on %s", async (key) => {
    const view = await mount();
    try {
      await emitKey(view, key);
      expect(view.scroll.isPinned).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it("coalesces pinned growth into one frame write", async () => {
    const view = await mount();
    try {
      writes.length = 0;
      metrics.scrollHeight = 1200;
      view.scroll.handleGrowth();
      view.scroll.handleGrowth();
      view.scroll.handleGrowth();
      await frame();
      expect(writes).toEqual([1200]);
    } finally {
      await view.unmount();
    }
  });

  it("does not scroll growth while unpinned", async () => {
    const view = await mount();
    try {
      await emitScroll(view, 100);
      expect(view.scroll.isPinned).toBe(false);
      writes.length = 0;
      metrics.scrollHeight = 1400;
      view.scroll.handleGrowth();
      await frame();
      expect(writes).toEqual([]);
    } finally {
      await view.unmount();
    }
  });

  it("suppresses growth autoscroll under reduced motion", async () => {
    const view = await mount({ reducedMotion: true });
    try {
      writes.length = 0;
      metrics.scrollHeight = 1300;
      view.scroll.handleGrowth();
      await frame();
      expect(writes).toEqual([]);
    } finally {
      await view.unmount();
    }
  });

  it("pins and smooth-scrolls on send", async () => {
    const view = await mount();
    try {
      await emitScroll(view, 100);
      scrollToCalls.length = 0;
      await act(async () => {
        view.scroll.send();
      });
      expect(view.scroll.isPinned).toBe(true);
      expect(scrollToCalls.at(-1)).toMatchObject({ top: 1000, behavior: "smooth" });
      expect(metrics.scrollTop).toBe(1000);
    } finally {
      await view.unmount();
    }
  });

  it("uses an instant write on send under reduced motion", async () => {
    const view = await mount({ reducedMotion: true });
    try {
      await emitScroll(view, 100);
      scrollToCalls.length = 0;
      writes.length = 0;
      await act(async () => {
        view.scroll.send();
      });
      expect(scrollToCalls).toEqual([]);
      expect(writes).toEqual([1000]);
    } finally {
      await view.unmount();
    }
  });

  it("re-pins after a shrink only while pinned", async () => {
    const pinnedView = await mount();
    try {
      metrics.scrollHeight = 900;
      metrics.scrollTop = 400;
      writes.length = 0;
      await act(async () => {
        pinnedView.scroll.handleShrink();
      });
      expect(writes).toEqual([900]);
    } finally {
      await pinnedView.unmount();
    }

    const unpinnedView = await mount();
    try {
      await emitScroll(unpinnedView, 100);
      metrics.scrollHeight = 900;
      metrics.scrollTop = 400;
      writes.length = 0;
      await act(async () => {
        unpinnedView.scroll.handleShrink();
      });
      expect(writes).toEqual([]);
      expect(metrics.scrollTop).toBe(400);
    } finally {
      await unpinnedView.unmount();
    }
  });

  it("captures the first visible row and restores it by delta", async () => {
    const view = await mount();
    try {
      metrics.scrollTop = 500;
      const row = addRow(view, 1, 450, 100);
      addRow(view, 2, 800, 100);

      const anchor = view.scroll.capturePrependAnchor();
      expect(anchor).toEqual({ rowId: 1, offset: 50 });

      Object.defineProperty(row, "offsetTop", { configurable: true, value: 650 });
      expect(view.scroll.restorePrependAnchor(anchor as { rowId: number; offset: number })).toBe(
        "restored",
      );
      expect(metrics.scrollTop).toBe(600);
    } finally {
      await view.unmount();
    }
  });

  it("falls back to the bottom and notices when the anchor row vanished", async () => {
    const onNotice = vi.fn();
    const view = await mount({ onNotice });
    try {
      metrics.scrollTop = 500;
      const row = addRow(view, 1, 450, 100);
      const anchor = view.scroll.capturePrependAnchor();
      row.remove();

      expect(
        view.scroll.restorePrependAnchor(anchor as { rowId: number; offset: number }),
      ).toBe("refreshed");
      expect(metrics.scrollTop).toBe(900);
      expect(onNotice).toHaveBeenCalledWith("History refreshed");
    } finally {
      await view.unmount();
    }
  });

  it("centers a virtualized turn through the handle and measures after", async () => {
    const fake = fakeVirtualizer((key) => (key === "turn:5" ? 3 : undefined));
    const view = await mount({ virtualizer: fake.handle });
    try {
      await act(async () => {
        view.scroll.scrollToTurn("turn:5");
      });
      expect(fake.scrollToIndex).toHaveBeenCalledWith(3, { align: "center" });
      expect(fake.measure).toHaveBeenCalledTimes(1);
      expect(view.scroll.isPinned).toBe(false);
      expect(view.scroll.highlightTurnKey).toBe("turn:5");
    } finally {
      await view.unmount();
    }
  });

  it("falls back to a mounted DOM turn and notices an absent one", async () => {
    const onNotice = vi.fn();
    const fake = fakeVirtualizer(() => undefined);
    const view = await mount({ virtualizer: fake.handle, onNotice });
    try {
      metrics.clientHeight = 100;
      addTurn(view, "turn:7", 900, 40);
      await act(async () => {
        view.scroll.scrollToTurn("turn:7");
      });
      expect(metrics.scrollTop).toBe(870);

      await act(async () => {
        view.scroll.scrollToTurn("turn:99");
      });
      expect(onNotice).toHaveBeenCalledWith("Turn not loaded");
    } finally {
      await view.unmount();
    }
  });

  it.each([undefined, false])(
    "requests an unloaded turn once and notices when the load returns %s",
    async (result) => {
      const onRequestTurn = vi.fn(() => result);
      const onNotice = vi.fn();
      const view = await mount({ onRequestTurn, onNotice });
      try {
        await act(async () => {
          view.scroll.scrollToTurn("turn:99");
        });
        expect(onRequestTurn).toHaveBeenCalledTimes(1);
        expect(onRequestTurn).toHaveBeenCalledWith("turn:99");
        expect(onNotice).toHaveBeenCalledWith("Turn not loaded");
      } finally {
        await view.unmount();
      }
    },
  );

  it("suppresses the notice when the host accepts the load request", async () => {
    const onRequestTurn = vi.fn(() => true);
    const onNotice = vi.fn();
    const view = await mount({ onRequestTurn, onNotice });
    try {
      await act(async () => {
        view.scroll.scrollToTurn("turn:42");
      });
      expect(onRequestTurn).toHaveBeenCalledTimes(1);
      expect(onRequestTurn).toHaveBeenCalledWith("turn:42");
      expect(onNotice).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });

  it("never calls scrollIntoView", () => {
    const source = readFileSync(join(STREAM_DIR, "use-stream-scroll.ts"), "utf8");
    expect(source).not.toContain("scrollIntoView");
  });
});
