// The one fullscreen image viewer (ui-remaining-surfaces.md 9.5, Phase 3
// P5.3a). `LightboxHost` mounts exactly once, at the app root
// (`design/mantine-provider.tsx` beside the spotlight), and renders the single
// `<Lightbox.Provider/>` that subscribes to the static `lightboxStore`. The
// openers drive the same store's static controller, so the facade can open the
// viewer from any chunk with no context and no second provider.
//
// Load-bearing rules:
// - No `zIndex` prop: the library default 400 is the band `design/z-index.ts`
//   documents, and that file forbids another overlay constant here.
// - One `overlayStack` entry while `opened`, so Escape closes exactly the
//   lightbox and the next Escape reaches the layer beneath. The lightbox also
//   answers Escape itself; closing twice is harmless, closing two layers is not.
// - The package stylesheet is imported here, never in `main.ts`: the entry's CSS
//   list is pinned by `design/layers.test.ts`, and the sheet rides this chunk.
// - Asserted through `lightboxStore`/`overlayStack`, never through Mantine
//   classes.

import "@mantine/lightbox/styles.layer.css";

import { useEffect } from "react";
import type { ReactElement } from "react";
import { Lightbox, lightboxStore, useLightboxStore } from "@mantine/lightbox";
import type { LightboxImageSlide } from "@mantine/lightbox";
import { overlayStack } from "../shell/overlay-stack";
import type { MediaSlide } from "./media-slides";

function toSlideData(slide: MediaSlide): LightboxImageSlide {
  return { type: "image", src: slide.src, alt: slide.alt };
}

/** Opens the one viewer at `index` of `slides`; a no-op when the list is empty. */
export function openLightbox(slides: readonly MediaSlide[], index: number): void {
  if (slides.length === 0) return;
  const start = index >= 0 && index < slides.length ? index : 0;
  Lightbox.open({ slides: slides.map(toSlideData), startIndex: start });
}

export function closeLightbox(): void {
  Lightbox.close();
}

export function LightboxHost(): ReactElement {
  const { opened } = useLightboxStore(lightboxStore);

  useEffect(() => {
    if (!opened) return undefined;
    const id = overlayStack.push({ kind: "lightbox", onEsc: closeLightbox });
    return () => overlayStack.remove(id);
  }, [opened]);

  return <Lightbox.Provider />;
}
