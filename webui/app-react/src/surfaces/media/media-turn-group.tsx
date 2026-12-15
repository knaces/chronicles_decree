// One turn's media (ui-remaining-surfaces.md 13 P5.3b row 4). Header carries the
// ordinal label, the tile count, the collapse toggle, and "Open turn"; the body
// is the grid of tiles. Nothing here scrolls: the rail body is the only scroll
// owner, and "Open turn" hands the target to `surfaces/intents.ts` (the stream's
// `ChatStream` still owns the actual scroll).
//
// The label uses the caller's ordinal (`turnOrdinals`) and never re-derives an
// order; a turn that the loaded turn pages do not hold is "Earlier turn", and the
// unanchored bucket (turn id 0) is "No turn" and offers no jump.

import type { CSSProperties, ReactElement } from "react";
import { useId } from "react";
import { Button } from "@mantine/core";
import { IconChevronDown } from "@tabler/icons-react";
import type { ChatImage } from "../../chat/data/wire";
import type { MediaGroup } from "./media-queries";
import { MediaTile } from "./media-tile";

export interface MediaTurnGroupProps {
  chatId: number;
  group: MediaGroup;
  collapsed: boolean;
  onToggle(): void;
  onOpenTurn(): void;
  /** Ready tile -> the panel's `openMediaLightbox(rows, image.id)`. */
  onOpen(image: ChatImage): void;
  /** Every tile status -> the panel's `openMediaInspector(image, chatId)`. */
  onInspect(image: ChatImage): void;
  /** Missing/404 tile Retry -> refetch the one gallery query. */
  onRetry(image: ChatImage): void;
  /** Image id -> variant family size over the loaded rows. */
  variants: ReadonlyMap<number, number>;
}

const HEADER_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "var(--ui-space-1)",
  padding: "4px 2px",
  minWidth: 0,
};

const TOGGLE_STYLE: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 2,
  border: "none",
  background: "transparent",
  color: "var(--ui-muted)",
  cursor: "pointer",
};

const LABEL_STYLE: CSSProperties = {
  color: "var(--ui-text)",
  fontFamily: "var(--ui-font)",
  fontSize: "var(--ui-font-label)",
  fontWeight: 600,
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
};

const COUNT_STYLE: CSSProperties = {
  color: "var(--ui-muted)",
  fontFamily: "var(--ui-font)",
  fontSize: "var(--ui-font-label)",
};

function groupLabel(group: MediaGroup): string {
  if (group.ordinal !== null) return `Turn ${group.ordinal}`;
  return group.turnId === 0 ? "No turn" : "Earlier turn";
}

export function MediaTurnGroup({
  chatId,
  group,
  collapsed,
  onToggle,
  onOpenTurn,
  onOpen,
  onInspect,
  onRetry,
  variants,
}: MediaTurnGroupProps): ReactElement {
  const gridId = useId();
  const label = groupLabel(group);

  return (
    <div data-ui-media-group={group.turnId}>
      <div style={HEADER_STYLE}>
        <button
          type="button"
          data-ui-media-collapse={group.turnId}
          aria-expanded={!collapsed}
          aria-controls={gridId}
          aria-label={`${collapsed ? "Expand" : "Collapse"} ${label}`}
          onClick={onToggle}
          style={TOGGLE_STYLE}
        >
          <IconChevronDown
            size={14}
            aria-hidden
            style={{ transform: collapsed ? "rotate(-90deg)" : undefined }}
          />
        </button>
        <span data-ui-media-group-label={group.turnId} style={LABEL_STYLE}>
          {label}
        </span>
        <span data-ui-media-group-count={group.images.length} style={COUNT_STYLE}>
          {group.images.length}
        </span>
        <span style={{ flex: 1 }} />
        {group.turnId === 0 ? null : (
          <Button
            size="compact-xs"
            variant="subtle"
            data-ui-media-open-turn={group.turnId}
            aria-label={`Open turn ${label}`}
            onClick={onOpenTurn}
          >
            Open turn
          </Button>
        )}
      </div>
      <div
        id={gridId}
        data-ui-media-grid={group.turnId}
        data-ui-media-collapsed={collapsed ? "true" : undefined}
        hidden={collapsed}
      >
        {group.images.map((image: ChatImage) => (
          <MediaTile
            key={image.id}
            chatId={chatId}
            image={image}
            variantCount={variants.get(image.id) ?? 1}
            onOpen={onOpen}
            onInspect={onInspect}
            onRetry={onRetry}
          />
        ))}
      </div>
    </div>
  );
}
