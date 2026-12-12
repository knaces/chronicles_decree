// @vitest-environment happy-dom
// Media group (ui-chat-stream.md 8, 9 A2.1): every frame reserves its ratio
// before load, the height is capped in `dvh`, and no frame scrolls. Collapsed
// is a summary plus a thumbnail strip.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { MediaBlock } from "./media-block";
import type { MediaItem } from "./media-block";

const ITEMS: MediaItem[] = [
  { id: "1", url: "/a.png", alt: "A", width: 800, height: 600 },
  { id: "2", url: "/b.png", alt: "B" },
];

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

describe("MediaBlock", () => {
  it("reserves the aspect ratio and a dvh cap on every expanded frame", async () => {
    const view = await mount(
      <MediaBlock items={ITEMS} expanded onToggle={() => {}} />,
    );
    try {
      const frames = view.container.querySelectorAll<HTMLElement>("[data-media-item]");
      expect(frames).toHaveLength(2);
      expect(frames[0].style.aspectRatio).toBe("800 / 600");
      expect(frames[0].style.maxHeight).toBe("60dvh");
      expect(frames[0].style.overflowY).toBe("");
      expect(frames[1].style.aspectRatio).toBe("16 / 9");
      expect(frames[1].style.overflowY).toBe("");
      expect(
        view.container.querySelector<HTMLImageElement>('[data-media-item="1"] img')?.alt,
      ).toBe("A");
    } finally {
      await view.unmount();
    }
  });

  it("renders a one-line summary and a thumbnail strip when collapsed", async () => {
    const onToggle = vi.fn();
    const view = await mount(
      <MediaBlock items={ITEMS} expanded={false} onToggle={onToggle} />,
    );
    try {
      expect(view.container.querySelector("[data-media-item]")).toBeNull();
      const strip = view.container.querySelector("[data-media-strip]");
      expect(strip).not.toBeNull();
      expect(view.container.querySelectorAll("[data-media-thumb]")).toHaveLength(2);
      const thumb = view.container.querySelector<HTMLElement>("[data-media-thumb]");
      expect(thumb?.style.aspectRatio).toBe("800 / 600");
      expect(thumb?.style.overflowY).toBe("");
      expect(view.container.textContent).toContain("2 images");

      const toggle = view.container.querySelector<HTMLButtonElement>(
        "[data-media-toggle]",
      );
      expect(toggle?.getAttribute("aria-expanded")).toBe("false");
      await act(async () => {
        toggle?.click();
      });
      expect(onToggle).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });

  it("opens an item through the host hook only when it is provided", async () => {
    const onOpen = vi.fn();
    const view = await mount(
      <MediaBlock items={ITEMS} expanded onToggle={() => {}} onOpen={onOpen} />,
    );
    try {
      const open = view.container.querySelector<HTMLButtonElement>(
        '[data-media-open="1"]',
      );
      expect(open?.getAttribute("aria-label")).toBe("A");
      await act(async () => {
        open?.click();
      });
      expect(onOpen).toHaveBeenCalledWith(ITEMS[0]);
    } finally {
      await view.unmount();
    }
  });

  it("renders nothing for an empty group", async () => {
    const view = await mount(<MediaBlock items={[]} expanded onToggle={() => {}} />);
    try {
      expect(view.container.querySelector("[data-media-block]")).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
