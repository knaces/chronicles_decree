// History index list and turn row (ui-remaining-surfaces.md 13 P5.4a row 10,
// 9.6). One list component serves both modes: the turn index and the search
// hits. It reuses the app's only virtualizer (`chat/stream/virtualizer.ts`) with
// the history threshold (50; C-5) and renders a plain list when the hook is
// disabled, so the DOM path is what a small chat and every test see.
//
// `getScrollElement` must be the frame's body: `SurfaceFrame` owns the one
// scroller, and the browser provides its ref through `HistoryScrollProvider`
// instead of letting this module query the DOM or build a second scroller.

import { createContext, useCallback, useContext } from "react";
import type { ReactElement, ReactNode, RefObject } from "react";
import { ActionIcon, Badge, Text } from "@mantine/core";
import { IconInfoCircle } from "@tabler/icons-react";
import { useSealedVirtualizer } from "../../chat/stream/virtualizer";
import type { HistoryRow } from "./history-rows";

/** Loaded rows above which the index virtualizes (9.6 locked 50; C-5). */
export const HISTORY_VIRTUALIZE_THRESHOLD = 50;
/** Row estimate until `measureElement` reports a real height. */
export const HISTORY_ROW_ESTIMATE = 64;

/** One list entry: both modes build these, the list only lays them out. */
export interface IndexRow {
  key: string;
  node: ReactNode;
  ariaLabel?: string;
}

export interface IndexListProps {
  rows: readonly IndexRow[];
  estimate?: number;
  threshold?: number;
  label: string;
}

const ScrollBodyContext = createContext<RefObject<HTMLDivElement | null> | null>(null);

/** Hands the frame's scroll body to every list below it (one owner, no query). */
export function HistoryScrollProvider({
  bodyRef,
  children,
}: {
  bodyRef: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}): ReactElement {
  return <ScrollBodyContext.Provider value={bodyRef}>{children}</ScrollBodyContext.Provider>;
}

const LIST_STYLE = {
  display: "flex",
  flexDirection: "column",
  minWidth: 0,
} as const;

const ROW_STYLE = {
  display: "flex",
  alignItems: "flex-start",
  gap: "var(--ui-space-1)",
  borderBottom: "1px solid var(--ui-border)",
  minWidth: 0,
} as const;

const JUMP_STYLE = {
  display: "flex",
  flexDirection: "column",
  alignItems: "flex-start",
  gap: 2,
  flex: "1 1 auto",
  minWidth: 0,
  padding: "6px 8px",
  background: "none",
  border: 0,
  color: "inherit",
  font: "inherit",
  textAlign: "left",
  cursor: "pointer",
} as const;

const PREVIEW_STYLE = {
  minWidth: 0,
  maxWidth: "100%",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
} as const;

const TAIL_STYLE = {
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  gap: "var(--ui-space-1)",
  minWidth: 0,
} as const;

/** Seconds -> the operator's local date/time; empty for a provisional row. */
export function formatHistoryTime(seconds: number): string {
  if (!seconds) return "";
  return new Date(seconds * 1000).toLocaleString();
}

export function IndexList({
  rows,
  estimate = HISTORY_ROW_ESTIMATE,
  threshold = HISTORY_VIRTUALIZE_THRESHOLD,
  label,
}: IndexListProps): ReactElement {
  const bodyRef = useContext(ScrollBodyContext);
  const getScrollElement = useCallback(() => bodyRef?.current ?? null, [bodyRef]);
  const virtualizer = useSealedVirtualizer({
    enabled: rows.length > threshold,
    items: rows,
    getScrollElement,
    estimateSize: estimate,
  });

  if (virtualizer === null) {
    return (
      <div role="list" aria-label={label} data-ui-history-list="plain" style={LIST_STYLE}>
        {rows.map((row) => (
          <div key={row.key} role="listitem" aria-label={row.ariaLabel}>
            {row.node}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div role="list" aria-label={label} data-ui-history-list="virtual" style={LIST_STYLE}>
      <div style={{ position: "relative", height: virtualizer.virtualizer.getTotalSize() }}>
        {virtualizer.virtualItems.map((item) => {
          const row = rows[item.index];
          if (row === undefined) return null;
          return (
            <div
              key={item.key}
              role="listitem"
              aria-label={row.ariaLabel}
              aria-setsize={rows.length}
              aria-posinset={item.index + 1}
              data-index={item.index}
              ref={virtualizer.virtualizer.measureElement}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                transform: `translateY(${item.start}px)`,
              }}
            >
              {row.node}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export interface TurnRowProps {
  row: HistoryRow;
  onJump(): void;
  onDetail(): void;
}

/**
 * One turn row: ordinal, preview, the tail summary chips, the badges, and the
 * time. The primary button is the jump (native Enter/Space); the secondary icon
 * opens the turn-detail window for the same opener id.
 */
export function TurnRow({ row, onJump, onDetail }: TurnRowProps): ReactElement {
  const chips: string[] = [];
  if (row.tail.universe) chips.push("Universe");
  if (row.tail.partyCount > 0) chips.push(`Party ${row.tail.partyCount}`);
  if (row.tail.followup) chips.push("Follow-up");

  return (
    <div data-ui-history-turn={row.openerId} style={ROW_STYLE}>
      <button type="button" data-ui-history-jump="true" onClick={onJump} style={JUMP_STYLE}>
        <span
          data-ui-history-ordinal="true"
          title={`Turn ${row.ordinal}`}
          style={{ color: "var(--ui-text-dim)", fontSize: "var(--ui-font-caption, 11px)" }}
        >
          {`Turn ${row.ordinal}`}
        </span>
        <span data-ui-history-preview="true" style={PREVIEW_STYLE}>
          {row.preview === "" ? "(empty)" : row.preview}
        </span>
        <span data-ui-history-tail="true" style={TAIL_STYLE}>
          {chips.map((chip) => (
            <Badge
              key={chip}
              component="span"
              size="xs"
              variant="light"
              data-ui-history-chip={chip}
            >
              {chip}
            </Badge>
          ))}
          {row.live ? (
            <Badge
              component="span"
              size="xs"
              variant="filled"
              color="green"
              data-ui-history-live="true"
            >
              Live
            </Badge>
          ) : null}
          {row.stale ? (
            <Badge
              component="span"
              size="xs"
              variant="light"
              color="yellow"
              data-ui-history-stale="true"
            >
              Stale
            </Badge>
          ) : null}
          {row.imageCount > 0 ? (
            <Badge
              component="span"
              size="xs"
              variant="light"
              data-ui-history-images={row.imageCount}
            >
              {`${row.imageCount} img`}
            </Badge>
          ) : null}
          {row.tokens !== undefined ? (
            <Badge
              component="span"
              size="xs"
              variant="light"
              data-ui-history-tokens={row.tokens}
            >
              {`${row.tokens.toLocaleString()} tok`}
            </Badge>
          ) : null}
          <Text component="span" size="xs" c="dimmed" data-ui-history-time="true">
            {formatHistoryTime(row.ts)}
          </Text>
        </span>
      </button>
      <ActionIcon
        variant="subtle"
        size="sm"
        aria-label={`Turn ${row.ordinal} details`}
        data-ui-history-detail={row.openerId}
        onClick={onDetail}
      >
        <IconInfoCircle size={14} />
      </ActionIcon>
    </div>
  );
}
