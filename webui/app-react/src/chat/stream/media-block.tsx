// Media group inside a message card (ui-chat-stream.md 8, 9 A2.1). Every frame
// reserves its ratio before the image loads, so a late image never reflows the
// stream, and `dvh` caps its height without an inner scroller. Collapsed is a
// one-line summary plus a thumbnail strip.
//
// No viewer lives here (ui-remaining-surfaces.md 9.5, P5.3a): a tile opens the
// shared facade with the gallery rows behind this group, and the inspector
// affordance exists only for a tile that carries its source row and chat scope.
// `onOpen` stays an embedding override for tests and the dev kitchen sink.

import { useId } from "react";
import type { CSSProperties, ReactElement } from "react";
import { IconChevronDown, IconInfoCircle } from "@tabler/icons-react";
import type { ChatImage } from "../data/wire";
import { openMediaInspector, openMediaLightbox, openMediaThumbnail } from "../../media/media-facade";

export interface MediaItem {
  id: string;
  url: string;
  alt: string;
  width?: number;
  height?: number;
  /** The gallery row behind the tile; absent in the kitchen sink and tests. */
  image?: ChatImage;
  /** Chat scope for the inspector; the row itself carries no chat id. */
  chatId?: number;
}

export interface MediaBlockProps {
  items: MediaItem[];
  expanded: boolean;
  onToggle(): void;
  onOpen?(item: MediaItem): void;
}

const FALLBACK_RATIO = "16 / 9";
const FRAME_MAX_HEIGHT = "60dvh";
const THUMB_HEIGHT = 48;

const ROOT_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--ui-space-2)",
  minWidth: 0,
};

const TOGGLE_STYLE: CSSProperties = {
  alignSelf: "flex-start",
  display: "inline-flex",
  alignItems: "center",
  gap: "var(--ui-space-1)",
  padding: 0,
  border: "none",
  background: "transparent",
  color: "var(--ui-muted)",
  fontFamily: "var(--ui-font)",
  fontSize: "var(--ui-font-label)",
  cursor: "pointer",
};

const LIST_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--ui-space-2)",
  minWidth: 0,
};

const FRAME_STYLE: CSSProperties = {
  display: "block",
  width: "100%",
  maxHeight: FRAME_MAX_HEIGHT,
  minWidth: 0,
  borderRadius: "var(--ui-radius-md)",
  border: "1px solid var(--ui-border)",
  background: "var(--ui-panel)",
};

const IMAGE_STYLE: CSSProperties = {
  display: "block",
  width: "100%",
  height: "100%",
  objectFit: "cover",
};

const OPEN_STYLE: CSSProperties = {
  display: "block",
  width: "100%",
  height: "100%",
  padding: 0,
  border: "none",
  background: "transparent",
  cursor: "zoom-in",
};

const STRIP_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "row",
  gap: "var(--ui-space-1)",
  minWidth: 0,
};

const THUMB_STYLE: CSSProperties = {
  flex: "0 0 auto",
  height: THUMB_HEIGHT,
  maxHeight: "8dvh",
  minWidth: 0,
  borderRadius: "var(--ui-radius-sm)",
  border: "1px solid var(--ui-border)",
  background: "var(--ui-panel)",
};

const INSPECT_STYLE: CSSProperties = {
  position: "absolute",
  top: "var(--ui-space-1)",
  right: "var(--ui-space-1)",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 4,
  border: "1px solid var(--ui-border)",
  borderRadius: "var(--ui-radius-sm)",
  background: "var(--ui-panel)",
  color: "var(--ui-muted)",
  cursor: "pointer",
};

function ratioOf(item: MediaItem): string {
  const { width, height } = item;
  if (width && height && width > 0 && height > 0) return `${width} / ${height}`;
  return FALLBACK_RATIO;
}

function summaryOf(items: MediaItem[]): string {
  return `${items.length} ${items.length === 1 ? "image" : "images"}`;
}

/**
 * Default tile open: the gallery rows behind the group, positioned at the
 * clicked slide. A group with no source rows (tests, the kitchen sink) opens one
 * slide from the tile's URL through the same facade.
 */
function openItem(items: readonly MediaItem[], item: MediaItem): void {
  if (item.image !== undefined) {
    const sources = items.flatMap((entry) => (entry.image !== undefined ? [entry.image] : []));
    openMediaLightbox(sources, item.image.id);
    return;
  }
  openMediaThumbnail(item.url);
}

function MediaFrame({
  item,
  onOpen,
  onInspect,
}: {
  item: MediaItem;
  onOpen: (item: MediaItem) => void;
  onInspect?: (item: MediaItem) => void;
}): ReactElement {
  return (
    <div
      data-media-item={item.id}
      style={{ ...FRAME_STYLE, position: "relative", aspectRatio: ratioOf(item) }}
    >
      <button
        type="button"
        data-media-open={item.id}
        aria-label={item.alt}
        onClick={() => onOpen(item)}
        style={OPEN_STYLE}
      >
        <img src={item.url} alt={item.alt} style={IMAGE_STYLE} />
      </button>
      {onInspect === undefined || item.image === undefined ? null : (
        <button
          type="button"
          data-media-inspect={item.image.id}
          aria-label={`Inspect image ${item.image.id}`}
          onClick={() => onInspect(item)}
          style={INSPECT_STYLE}
        >
          <IconInfoCircle size={14} aria-hidden />
        </button>
      )}
    </div>
  );
}

export function MediaBlock({
  items,
  expanded,
  onToggle,
  onOpen,
}: MediaBlockProps): ReactElement | null {
  if (items.length === 0) return null;

  const open = onOpen ?? ((item: MediaItem) => openItem(items, item));
  const inspect = (item: MediaItem): void => {
    if (item.image === undefined || item.chatId === undefined) return;
    openMediaInspector(item.image, item.chatId);
  };
  const summary = summaryOf(items);
  // `useId` yields `:r0:`; the colons are stripped so the id is selector-safe.
  const bodyId = `media-${useId().replace(/:/g, "")}`;
  return (
    <div data-media-block style={ROOT_STYLE}>
      <button
        type="button"
        data-media-toggle
        aria-expanded={expanded}
        aria-controls={bodyId}
        onClick={onToggle}
        style={TOGGLE_STYLE}
      >
        <span>{summary}</span>
        <IconChevronDown
          size={16}
          aria-hidden
          style={{ transform: expanded ? "rotate(180deg)" : undefined }}
        />
      </button>
      {expanded ? (
        <div id={bodyId} data-media-list style={LIST_STYLE}>
          {items.map((item) => (
            <MediaFrame
              key={item.id}
              item={item}
              onOpen={open}
              onInspect={item.image !== undefined && item.chatId !== undefined ? inspect : undefined}
            />
          ))}
        </div>
      ) : (
        <div id={bodyId} data-media-strip style={STRIP_STYLE}>
          {items.map((item) => (
            <div
              key={item.id}
              data-media-thumb={item.id}
              style={{ ...THUMB_STYLE, aspectRatio: ratioOf(item) }}
            >
              <img src={item.url} alt={item.alt} style={IMAGE_STYLE} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
