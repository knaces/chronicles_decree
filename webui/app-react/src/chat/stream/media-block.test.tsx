// @vitest-environment happy-dom
// Media group (ui-chat-stream.md 8, 9 A2.1): every frame reserves its ratio
// before load, the height is capped in `dvh`, and no frame scrolls. Collapsed
// is a summary plus a thumbnail strip. P5.3a: a tile opens the shared media
// facade (never a local viewer) and the inspector affordance exists only for a
// tile that carries its source row and chat scope.

import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatImage } from "../data/wire";
import { MediaBlock } from "./media-block";
import type { MediaItem } from "./media-block";

const media = vi.hoisted(() => ({
  openMediaLightbox: vi.fn(),
  openMediaThumbnail: vi.fn(),
  openMediaInspector: vi.fn(),
}));

vi.mock("../../media/media-facade", () => ({
  openMediaLightbox: media.openMediaLightbox,
  openMediaThumbnail: media.openMediaThumbnail,
  openMediaInspector: media.openMediaInspector,
}));

const ITEMS: MediaItem[] = [
  { id: "1", url: "/a.png", alt: "A", width: 800, height: 600 },
  { id: "2", url: "/b.png", alt: "B" },
];

const ROW: ChatImage = {
  id: 7,
  url: "/chats/1/images/7",
  ts: 1,
  position: 2,
  member: 1,
  status: "ready",
  origin: "manual",
  prompt: "a keep",
  created_at: 1,
  updated_at: 1,
};

const SOURCED: MediaItem[] = [
  { id: "7", url: ROW.url, alt: "a keep", width: 800, height: 600, image: ROW, chatId: 1 },
  { id: "8", url: "/chats/1/images/8", alt: "a keep", width: 800, height: 600, image: ROW, chatId: 1 },
];

afterEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = "";
});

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

  it("points the toggle at the body it controls in either state", async () => {
    const collapsed = await mount(
      <MediaBlock items={ITEMS} expanded={false} onToggle={() => {}} />,
    );
    try {
      const toggle = collapsed.container.querySelector<HTMLButtonElement>("[data-media-toggle]");
      const controls = toggle?.getAttribute("aria-controls") ?? "";
      expect(controls).not.toBe("");
      expect(document.getElementById(controls)).toBe(
        collapsed.container.querySelector("[data-media-strip]"),
      );
    } finally {
      await collapsed.unmount();
    }

    const expanded = await mount(<MediaBlock items={ITEMS} expanded onToggle={() => {}} />);
    try {
      const toggle = expanded.container.querySelector<HTMLButtonElement>("[data-media-toggle]");
      const controls = toggle?.getAttribute("aria-controls") ?? "";
      expect(document.getElementById(controls)).toBe(
        expanded.container.querySelector("[data-media-list]"),
      );
    } finally {
      await expanded.unmount();
    }
  });
});

describe("MediaBlock media facade (P5.3a)", () => {
  it("opens the lightbox through the facade with the group's source rows", async () => {
    const view = await mount(<MediaBlock items={SOURCED} expanded onToggle={() => {}} />);
    try {
      await act(async () => {
        view.container.querySelector<HTMLButtonElement>('[data-media-open="7"]')?.click();
      });
      expect(media.openMediaLightbox).toHaveBeenCalledTimes(1);
      expect(media.openMediaLightbox).toHaveBeenCalledWith([ROW, ROW], 7);
      expect(media.openMediaThumbnail).not.toHaveBeenCalled();
      // The block renders no viewer of its own.
      expect(document.querySelector("[data-media-inspector]")).toBeNull();
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it("opens a single slide through the facade when a tile has no source row", async () => {
    const view = await mount(<MediaBlock items={ITEMS} expanded onToggle={() => {}} />);
    try {
      await act(async () => {
        view.container.querySelector<HTMLButtonElement>('[data-media-open="2"]')?.click();
      });
      expect(media.openMediaThumbnail).toHaveBeenCalledTimes(1);
      expect(media.openMediaThumbnail).toHaveBeenCalledWith("/b.png");
      expect(media.openMediaLightbox).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });

  it("offers the inspector only where the tile carries its row and chat scope", async () => {
    const view = await mount(
      <MediaBlock
        items={[{ ...ITEMS[0] }, { ...SOURCED[0], id: "7" }]}
        expanded
        onToggle={() => {}}
      />,
    );
    try {
      expect(view.container.querySelector('[data-media-inspect="7"]')).not.toBeNull();
      // The tile without `image`/`chatId` has no affordance.
      expect(view.container.querySelectorAll("[data-media-inspect]")).toHaveLength(1);
      await act(async () => {
        view.container.querySelector<HTMLButtonElement>('[data-media-inspect="7"]')?.click();
      });
      expect(media.openMediaInspector).toHaveBeenCalledTimes(1);
      expect(media.openMediaInspector).toHaveBeenCalledWith(ROW, 1);
    } finally {
      await view.unmount();
    }
  });
});
