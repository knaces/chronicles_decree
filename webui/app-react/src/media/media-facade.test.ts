// @vitest-environment happy-dom
// The media facade (ui-remaining-surfaces.md 9.5, Phase 3 P5.3a): the thumbnail
// URL resolves to its variant group only when the loaded gallery holds the row,
// every other shape falls back to one slide, and a failed viewer chunk is
// reported instead of swallowed. The viewer modules are mocked so the arguments
// are asserted directly and no Mantine DOM is mounted. The seeded gallery is the
// infinite `ImagePages` shape the one images query owns (P5.3b D-A).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatImage, ImagesWindow } from "../chat/data/wire";
import { chatKeys } from "../chat/data/keys";
import type { ImagePages } from "../chat/data/paging";
import { getChatQueryClient } from "../chat/data/query-client";
import { waitUntil } from "../test/wait-for";
import { openMediaInspector, openMediaLightbox, openMediaThumbnail } from "./media-facade";
import type { MediaSlide } from "./media-slides";

const viewers = vi.hoisted(() => ({
  openLightbox: vi.fn(),
  closeLightbox: vi.fn(),
  openInspectorDialog: vi.fn(),
}));

vi.mock("./lightbox", () => ({
  LightboxHost: () => null,
  closeLightbox: viewers.closeLightbox,
  openLightbox: viewers.openLightbox,
}));

vi.mock("./media-inspector", () => ({
  MediaInspectorDialog: () => null,
  openInspectorDialog: viewers.openInspectorDialog,
}));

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

const PARENT = image({ id: 1, position: 10, prompt: "parent" });
const SIBLING = image({ id: 8, position: 20, prompt: "sibling" });
const VARIANT = image({ id: 7, position: 30, variant_of: 1, prompt: "variant" });
const PAGE: ImagesWindow = {
  images: [PARENT, SIBLING, VARIANT],
  has_more: false,
  next_before: 0,
};
/** The one images cache shape: infinite pages, newest page first (P5.3b D-A). */
const GALLERY: ImagePages = { pages: [PAGE], pageParams: [undefined] };

function lastOpen(): { slides: MediaSlide[]; index: number } {
  const call = viewers.openLightbox.mock.calls.at(-1);
  if (call === undefined) throw new Error("the lightbox was never opened");
  const [slides, index] = call as [MediaSlide[], number];
  return { slides, index };
}

beforeEach(() => {
  viewers.openLightbox.mockReset();
  viewers.openInspectorDialog.mockReset();
  const client = getChatQueryClient();
  client.clear();
  client.setQueryData<ImagePages>(chatKeys.images(1), GALLERY);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("openMediaThumbnail", () => {
  it("opens the variant group at the thumbnail's image", async () => {
    openMediaThumbnail("/chats/1/images/7");
    await waitUntil(() => viewers.openLightbox.mock.calls.length === 1);

    const { slides, index } = lastOpen();
    // Same projection as the stream block: the late variant sits beside its
    // parent, so the arrows move inside the family.
    expect(slides.map((slide) => slide.id)).toEqual([1, 7, 8]);
    expect(index).toBe(1);
  });

  it("opens one slide when the loaded gallery misses the image", async () => {
    openMediaThumbnail("/chats/1/images/99");
    await waitUntil(() => viewers.openLightbox.mock.calls.length === 1);

    const { slides, index } = lastOpen();
    expect(slides).toHaveLength(1);
    expect(slides[0].src).toBe("/chats/1/images/99");
    expect(index).toBe(0);
  });

  it("opens one slide when no gallery is cached for that chat", async () => {
    openMediaThumbnail("/chats/2/images/5");
    await waitUntil(() => viewers.openLightbox.mock.calls.length === 1);

    const { slides } = lastOpen();
    expect(slides.map((slide) => slide.src)).toEqual(["/chats/2/images/5"]);
  });

  it("opens one slide for a URL that is not an imageView path", async () => {
    openMediaThumbnail("https://img.test/one.png");
    await waitUntil(() => viewers.openLightbox.mock.calls.length === 1);

    const { slides, index } = lastOpen();
    expect(slides.map((slide) => slide.src)).toEqual(["https://img.test/one.png"]);
    expect(index).toBe(0);
  });

  it("opens nothing without a URL", async () => {
    openMediaThumbnail(undefined);
    openMediaThumbnail("");
    await Promise.resolve();
    expect(viewers.openLightbox).not.toHaveBeenCalled();
  });
});

describe("openMediaLightbox", () => {
  it("opens at the clicked image inside the group", async () => {
    openMediaLightbox(PAGE.images, 8);
    await waitUntil(() => viewers.openLightbox.mock.calls.length === 1);

    const { slides, index } = lastOpen();
    expect(slides.map((slide) => slide.id)).toEqual([1, 7, 8]);
    expect(slides[index].id).toBe(8);
  });

  it("opens nothing for an id that has no slide", async () => {
    openMediaLightbox(PAGE.images, 99);
    await Promise.resolve();
    expect(viewers.openLightbox).not.toHaveBeenCalled();
  });
});

describe("openMediaInspector", () => {
  it("hands the row and its chat scope to the inspector chunk", async () => {
    openMediaInspector(PARENT, 1);
    await waitUntil(() => viewers.openInspectorDialog.mock.calls.length === 1);
    expect(viewers.openInspectorDialog).toHaveBeenCalledWith(PARENT, 1);
  });
});

describe("reportMediaError", () => {
  it("reports a failed viewer chunk instead of swallowing it", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    viewers.openLightbox.mockImplementationOnce(() => {
      throw new Error("chunk load failed");
    });

    openMediaThumbnail("/chats/1/images/1");
    await waitUntil(() => report.mock.calls.length === 1);
    expect(String(report.mock.calls[0]?.[0])).toContain("viewer chunk");
  });
});
