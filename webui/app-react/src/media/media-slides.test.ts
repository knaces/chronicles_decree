// Media slides (ui-remaining-surfaces.md 9.5, Phase 3 P5.3a): one ordered list
// from gallery rows, variants grouped and contiguous so the lightbox arrows walk
// a family and then leave it, and an id lookup that answers -1 rather than a
// wrong index.

import { describe, expect, it } from "vitest";
import type { ChatImage } from "../chat/data/wire";
import { mediaSlides, slideIndexOf } from "./media-slides";

function image(overrides: Partial<ChatImage> & { id: number; position: number }): ChatImage {
  return {
    url: `/chats/1/images/${overrides.id}`,
    ts: 1,
    member: 0,
    status: "ready",
    origin: "manual",
    created_at: 1,
    updated_at: 1,
    ...overrides,
  };
}

function ids(images: readonly ChatImage[]): number[] {
  return mediaSlides(images).map((slide) => slide.id);
}

describe("mediaSlides", () => {
  it("sorts by (position, id) and pulls a late variant up beside its parent", () => {
    const rows = [
      image({ id: 7, position: 30, variant_of: 1, prompt: "shadow" }),
      image({ id: 1, position: 10, prompt: "first" }),
      image({ id: 8, position: 20, prompt: "second" }),
    ];
    const slides = mediaSlides(rows);
    // Group 1 keeps slot 0 (its oldest member); its variant 7 joins it there
    // even though 8 sorts between them by position.
    expect(slides.map((slide) => slide.id)).toEqual([1, 7, 8]);
    expect(slides.map((slide) => slide.group)).toEqual([1, 1, 8]);
    expect(slides.map((slide) => slide.alt)).toEqual(["first", "shadow", "second"]);
  });

  it("orders groups by their oldest member and sorts members inside a group", () => {
    const rows = [
      image({ id: 3, position: 30, variant_of: 2 }),
      image({ id: 1, position: 10 }),
      image({ id: 2, position: 20 }),
      image({ id: 4, position: 25, variant_of: 2 }),
    ];
    expect(ids(rows)).toEqual([1, 2, 4, 3]);
  });

  it("keeps two families contiguous when their rows interleave", () => {
    const rows = [
      image({ id: 1, position: 10 }),
      image({ id: 2, position: 20 }),
      image({ id: 8, position: 25, variant_of: 2 }),
      image({ id: 9, position: 30, variant_of: 1 }),
    ];
    expect(ids(rows)).toEqual([1, 9, 2, 8]);
  });

  it("drops a row with no asset and keeps the rest in place", () => {
    const rows = [
      image({ id: 1, position: 10, url: "" }),
      image({ id: 2, position: 20, prompt: "" }),
    ];
    const slides = mediaSlides(rows);
    expect(slides.map((slide) => slide.id)).toEqual([2]);
    // A row without a prompt reads as the neutral alt, not an empty string.
    expect(slides[0].alt).toBe("Image");
    expect(slideIndexOf(slides, 1)).toBe(-1);
  });

  it("copies width/height for the caller's reserved ratio", () => {
    const slides = mediaSlides([image({ id: 1, position: 10, width: 1024, height: 768 })]);
    expect(slides[0].width).toBe(1024);
    expect(slides[0].height).toBe(768);
    expect(slides[0].src).toBe("/chats/1/images/1");
  });
});

describe("slideIndexOf", () => {
  const slides = mediaSlides([
    image({ id: 1, position: 10 }),
    image({ id: 7, position: 20, variant_of: 1 }),
    image({ id: 2, position: 30 }),
  ]);

  it("answers the slide position of a known image id", () => {
    expect(slideIndexOf(slides, 1)).toBe(0);
    expect(slideIndexOf(slides, 7)).toBe(1);
    expect(slideIndexOf(slides, 2)).toBe(2);
  });

  it("answers -1 for an id outside the list", () => {
    expect(slideIndexOf(slides, 99)).toBe(-1);
  });
});
