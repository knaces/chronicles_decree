// @vitest-environment happy-dom
// The one lightbox (ui-remaining-surfaces.md 9.5, Phase 3 P5.3a). Asserted
// through `lightboxStore` and `overlayStack`, never through Mantine classes: the
// host owns one store entry, one overlay entry while open, and Escape closes
// exactly that entry.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MantineProvider } from "@mantine/core";
import { Lightbox, lightboxStore } from "@mantine/lightbox";
import { overlayStack } from "../shell/overlay-stack";
import { LightboxHost, openLightbox } from "./lightbox";
import type { MediaSlide } from "./media-slides";

const SLIDES: MediaSlide[] = [
  { id: 1, src: "/1.png", alt: "one", group: 1 },
  { id: 2, src: "/2.png", alt: "two", group: 1 },
  { id: 3, src: "/3.png", alt: "three", group: 3 },
];

interface Mounted {
  container: HTMLDivElement;
  unmount(): Promise<void>;
}

async function mountHost(): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <MantineProvider>
        <LightboxHost />
      </MantineProvider>,
    );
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

async function pressEscape(): Promise<void> {
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
}

afterEach(() => {
  Lightbox.close();
  overlayStack.clear();
  document.body.innerHTML = "";
});

describe("LightboxHost", () => {
  it("opens at the clicked index and pushes one lightbox layer", async () => {
    const view = await mountHost();
    const dispose = overlayStack.bind();
    try {
      await act(async () => {
        openLightbox(SLIDES, 1);
      });
      const state = lightboxStore.getState();
      expect(state.opened).toBe(true);
      expect(state.currentIndex).toBe(1);
      expect(state.slides).toHaveLength(3);
      expect(
        state.slides.map((slide) => (slide.type === "image" ? slide.src : slide.type)),
      ).toEqual(["/1.png", "/2.png", "/3.png"]);
      expect(overlayStack.top()?.kind).toBe("lightbox");
      expect(overlayStack.size()).toBe(1);
    } finally {
      dispose();
      await view.unmount();
    }
  });

  it("moves to the sibling inside the group before leaving it", async () => {
    const view = await mountHost();
    try {
      await act(async () => {
        openLightbox(SLIDES, 0);
      });
      expect(lightboxStore.getState().currentIndex).toBe(0);
      await act(async () => {
        Lightbox.next();
      });
      // Slide 1 is the sibling of slide 0 (same `group`), so the first step
      // stays in the family the caller opened.
      expect(lightboxStore.getState().currentIndex).toBe(1);
      await act(async () => {
        Lightbox.next();
      });
      expect(lightboxStore.getState().currentIndex).toBe(2);
    } finally {
      await view.unmount();
    }
  });

  it("closes only the lightbox on Escape, never the window beneath", async () => {
    const view = await mountHost();
    const dispose = overlayStack.bind();
    const windowEsc = vi.fn();
    try {
      overlayStack.push({ kind: "window", onEsc: windowEsc });
      await act(async () => {
        openLightbox(SLIDES, 0);
      });
      expect(overlayStack.top()?.kind).toBe("lightbox");
      expect(overlayStack.size()).toBe(2);

      await pressEscape();

      expect(lightboxStore.getState().opened).toBe(false);
      expect(windowEsc).not.toHaveBeenCalled();
      expect(overlayStack.top()?.kind).toBe("window");
      expect(overlayStack.size()).toBe(1);
    } finally {
      dispose();
      await view.unmount();
    }
  });

  it("releases its layer when the host unmounts while open", async () => {
    const view = await mountHost();
    await act(async () => {
      openLightbox(SLIDES, 2);
    });
    expect(overlayStack.size()).toBe(1);
    await view.unmount();
    expect(overlayStack.size()).toBe(0);
    document.body.innerHTML = "";
  });
});
