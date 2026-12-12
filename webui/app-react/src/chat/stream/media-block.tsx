// Media group inside a message card (ui-chat-stream.md 8, 9 A2.1). Every frame
// reserves its ratio before the image loads, so a late image never reflows the
// stream, and `dvh` caps its height without an inner scroller. Collapsed is a
// one-line summary plus a thumbnail strip; `onOpen` is only a hook until P5
// owns the lightbox.

import type { CSSProperties, ReactElement } from "react";
import { IconChevronDown } from "@tabler/icons-react";

export interface MediaItem {
  id: string;
  url: string;
  alt: string;
  width?: number;
  height?: number;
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

function ratioOf(item: MediaItem): string {
  const { width, height } = item;
  if (width && height && width > 0 && height > 0) return `${width} / ${height}`;
  return FALLBACK_RATIO;
}

function summaryOf(items: MediaItem[]): string {
  return `${items.length} ${items.length === 1 ? "image" : "images"}`;
}

function MediaFrame({
  item,
  onOpen,
}: {
  item: MediaItem;
  onOpen?: (item: MediaItem) => void;
}): ReactElement {
  const image = <img src={item.url} alt={item.alt} style={IMAGE_STYLE} />;
  return (
    <div
      data-media-item={item.id}
      style={{ ...FRAME_STYLE, aspectRatio: ratioOf(item) }}
    >
      {onOpen ? (
        <button
          type="button"
          data-media-open={item.id}
          aria-label={item.alt}
          onClick={() => onOpen(item)}
          style={OPEN_STYLE}
        >
          {image}
        </button>
      ) : (
        image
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

  const summary = summaryOf(items);
  return (
    <div data-media-block style={ROOT_STYLE}>
      <button
        type="button"
        data-media-toggle
        aria-expanded={expanded}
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
        <div data-media-list style={LIST_STYLE}>
          {items.map((item) => (
            <MediaFrame key={item.id} item={item} onOpen={onOpen} />
          ))}
        </div>
      ) : (
        <div data-media-strip style={STRIP_STYLE}>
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
