// Media slides (ui-remaining-surfaces.md 9.5, Phase 3 P5.3a). Pure projection:
// one ordered slide list from gallery rows, grouped by variant family so the
// lightbox arrows walk a group and then leave it, never jumping back into it.
//
// A row with no asset (`url === ""`: queued or generating) is not a slide. The
// lightbox can never paint it, and leaving it in would point the variant arrows
// at a blank frame; dropping it lets `slideIndexOf` answer -1 and the caller
// open a single-slide fallback instead.
//
// Order: rows sort by `(position, id)`; a group is keyed `variant_of ?? id`; the
// groups keep their oldest member's slot (Map insertion order) and every member
// is appended to its group, so a late variant is pulled up beside its parent.

import type { ChatImage } from "../chat/data/wire";

export interface MediaSlide {
  /** Source image id; the lightbox never sees it, the opener compares it. */
  id: number;
  src: string;
  alt: string;
  /** Group key, `variant_of ?? id`; siblings share one. */
  group: number;
  width?: number;
  height?: number;
}

/** Alt text for a row that carries no prompt. */
export const FALLBACK_ALT = "Image";

export function mediaSlides(images: readonly ChatImage[]): MediaSlide[] {
  const ordered = images
    .filter((image) => image.url !== "")
    .slice()
    .sort((a, b) => a.position - b.position || a.id - b.id);

  const groups = new Map<number, MediaSlide[]>();
  for (const image of ordered) {
    const group = image.variant_of ?? image.id;
    const slide: MediaSlide = {
      id: image.id,
      src: image.url,
      alt: image.prompt !== undefined && image.prompt !== "" ? image.prompt : FALLBACK_ALT,
      group,
    };
    if (image.width !== undefined) slide.width = image.width;
    if (image.height !== undefined) slide.height = image.height;
    const bucket = groups.get(group);
    if (bucket) bucket.push(slide);
    else groups.set(group, [slide]);
  }

  return [...groups.values()].flat();
}

/** Index of `imageId`, or -1 when the id has no slide (caller falls back). */
export function slideIndexOf(slides: readonly MediaSlide[], imageId: number): number {
  return slides.findIndex((slide) => slide.id === imageId);
}
