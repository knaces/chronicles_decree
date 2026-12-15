// The only media import the chat and job integrations use
// (ui-remaining-surfaces.md 9.5, Phase 3 P5.3a). Three openers; each pulls its
// viewer chunk dynamically, so neither `lightbox.tsx` nor `media-inspector.tsx`
// reaches the entry bundle, and one `reportMediaError` seam owns a failed chunk
// load (P6's announcer replaces it; nothing here swallows the failure).
//
// The gallery comes from the document Query singleton, not a hook: a job
// thumbnail has no chat id until its URL is parsed, and the cache is the one
// copy of the paged images.

import type { ChatImage } from "../chat/data/wire";
import { chatKeys } from "../chat/data/keys";
import { flattenImages } from "../chat/data/paging";
import type { ImagePages } from "../chat/data/paging";
import { getChatQueryClient } from "../chat/data/query-client";
import { FALLBACK_ALT, mediaSlides, slideIndexOf } from "./media-slides";
import type { MediaSlide } from "./media-slides";

/** `imageView` builds `/chats/<chat>/images/<image>`; anything else is opaque. */
const IMAGE_URL = /^\/chats\/(\d+)\/images\/(\d+)$/;

/** A URL the cache cannot resolve becomes one slide with no identity. */
const SINGLE_SLIDE_ID = 0;
const SINGLE_SLIDE_GROUP = 0;

function parsedImageUrl(url: string): { chatId: number; imageId: number } | null {
  const match = IMAGE_URL.exec(url);
  if (match === null) return null;
  return { chatId: Number(match[1]), imageId: Number(match[2]) };
}

function reportMediaError(error: unknown): void {
  console.error("media: the viewer chunk failed to load", error);
}

function openSlides(slides: MediaSlide[], index: number): void {
  void import("./lightbox")
    .then((module) => module.openLightbox(slides, index))
    .catch(reportMediaError);
}

/**
 * One slide from a bare URL: the job-card thumbnail fallback and the group-less
 * tile. An absent or empty URL opens nothing.
 */
function openSingleSlide(url: string | undefined): void {
  if (url === undefined || url === "") return;
  openSlides(
    [
      {
        id: SINGLE_SLIDE_ID,
        src: url,
        alt: FALLBACK_ALT,
        group: SINGLE_SLIDE_GROUP,
      },
    ],
    0,
  );
}

/**
 * Opens the lightbox at the clicked image's slide. `images` is the caller's
 * group (the stream block passes the rows behind its media group); an id that is
 * not among them opens nothing rather than a wrong index.
 */
export function openMediaLightbox(images: readonly ChatImage[], imageId: number): void {
  const slides = mediaSlides(images);
  const index = slideIndexOf(slides, imageId);
  if (index < 0) return;
  openSlides(slides, index);
}

/**
 * Opens the image a thumbnail URL names, inside its variant group when the
 * loaded gallery holds it, else as a single slide. A URL that does not parse
 * (`imageView` is the only producer) still opens its own single slide.
 */
export function openMediaThumbnail(url: string | undefined): void {
  const target = url === undefined ? null : parsedImageUrl(url);
  if (target === null) {
    openSingleSlide(url);
    return;
  }
  const gallery = getChatQueryClient().getQueryData<ImagePages>(chatKeys.images(target.chatId));
  const slides = mediaSlides(flattenImages(gallery));
  const index = slideIndexOf(slides, target.imageId);
  if (index < 0) {
    openSingleSlide(url);
    return;
  }
  openSlides(slides, index);
}

export function openMediaInspector(image: ChatImage, chatId: number): void {
  void import("./media-inspector")
    .then((module) => module.openInspectorDialog(image, chatId))
    .catch(reportMediaError);
}
