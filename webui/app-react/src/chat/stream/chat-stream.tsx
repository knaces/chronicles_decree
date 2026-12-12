// Chat stream root (ui-chat-stream.md 6.1, 6.2, 8.1). One scroll owner: the
// viewport below is the only element that sets `overflow-y`. Sealed turns above
// the threshold render through the single sealed virtualizer; the hot region
// (last sealed turn, the boundary, the live tail, placeholders) always mounts,
// so streaming and jump-to-latest never target an unmounted node. The root
// never subscribes to text: it re-renders only when `model` or `pendingTurns`
// changes. A host `renderTurn` replaces only the inner turn body; the wrapper,
// the virtualizer positioning, hot-region membership, and the hooks are the
// same in both paths (A2.1).

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactElement, ReactNode } from "react";
import { JumpToLatest } from "./jump-to-latest";
import {
  PLACEHOLDER_RESERVED_HEIGHT,
  SEALED_VIRTUALIZE_THRESHOLD,
} from "./project-stream";
import { useSealedVirtualizer } from "./virtualizer";
import { useStreamScroll } from "./use-stream-scroll";
import { createStreamUi } from "../state/stream-ui";
import type { StreamUiStore } from "../state/stream-ui";
import type { Placeholder, Stage, StreamModel, TailRow, TurnItem } from "./types";

/** Per-turn facts a `renderTurn` host needs (A2.1). */
export interface StreamTurnContext {
  isLive: boolean;
  highlight: boolean;
  placeholders: Placeholder[];
  onGrowth(): void;
  /** Selection/regenerate keeps the pin and never scrolls (6.2). */
  onPreserveSelection(): void;
}

export interface ChatStreamProps {
  /** Projection output; fixture-supplied until B1 supplies the real overlay. */
  model: StreamModel;
  /** Out-of-sync / error banner, rendered as a sibling of the viewport. */
  notice?: ReactNode;
  pendingTurns?: number;
  reducedMotion?: boolean;
  /** Default: one store per mount. A2 cards consume it. */
  uiStore?: StreamUiStore;
  renderRow?: (row: TailRow) => ReactNode;
  renderPlaceholder?: (placeholder: Placeholder) => ReactNode;
  /** `true` means the host accepted the load and a repaint is coming. */
  onRequestTurn?: (turnKey: string) => boolean | void;
  /** Forwarded to the scroll controller; absent keeps A1's silent behavior. */
  onNotice?: (message: "Turn not loaded" | "History refreshed") => void;
  /** Replaces the whole inner turn body; the A1 wrapper stays (A2.1). */
  renderTurn?: (item: TurnItem, ctx: StreamTurnContext) => ReactNode;
}

const ROOT_STYLE: CSSProperties = {
  position: "relative",
  display: "flex",
  flexDirection: "column",
  height: "100%",
  minHeight: 0,
  minWidth: 0,
};

const VIEWPORT_STYLE: CSSProperties = {
  flex: 1,
  minHeight: 0,
  overflowY: "auto",
  overflowAnchor: "none",
};

const NOTICE_STYLE: CSSProperties = {
  padding: "var(--ui-space-2) var(--ui-space-3)",
  borderBottom: "1px solid var(--ui-border)",
  background: "var(--ui-panel-raised)",
  color: "var(--ui-danger)",
};

// Identical reserved height on the row shell and the placeholder it replaces,
// so the swap is height-neutral (6.2).
const ROW_STYLE: CSSProperties = { minHeight: PLACEHOLDER_RESERVED_HEIGHT };
const PLACEHOLDER_STYLE: CSSProperties = { height: PLACEHOLDER_RESERVED_HEIGHT };

function RowShell({
  id,
  stage,
  text,
}: {
  id: number;
  stage: Stage;
  text: string;
}): ReactElement {
  return (
    <div data-stream-row={id} data-stream-stage={stage} data-ui-prose style={ROW_STYLE}>
      {text}
    </div>
  );
}

function defaultRenderRow(row: TailRow): ReactNode {
  return <RowShell id={row.row.id} stage={row.stage} text={row.row.text} />;
}

function defaultRenderPlaceholder(placeholder: Placeholder): ReactNode {
  return (
    <div
      data-stream-placeholder
      data-stream-stage={placeholder.stage}
      aria-hidden
      style={PLACEHOLDER_STYLE}
    />
  );
}

function placeholderKey(placeholder: Placeholder): string {
  return `${placeholder.stage}:${placeholder.member ?? "x"}:${placeholder.afterRowId}:${placeholder.reservedPosition}`;
}

/** Last sealed turn plus the boundary turn; both stay mounted (6.3). */
function hotTurns(model: StreamModel): TurnItem[] {
  const turns: TurnItem[] = [];
  if (model.sealedCount > 0) {
    const last = model.items[model.sealedCount - 1];
    if (last) turns.push(last);
  }
  const boundary = model.items[model.sealedCount];
  if (boundary) turns.push(boundary);
  return turns;
}

/** Row ids a turn owns: its opener plus every tail row. */
function turnRowIds(turn: TurnItem): Set<number> {
  const ids = new Set<number>();
  if (turn.opener) ids.add(turn.opener.id);
  for (const row of turn.tail) ids.add(row.row.id);
  return ids;
}

/** Placeholders reserved after this turn's rows, in projection order. */
function turnPlaceholders(
  turn: TurnItem,
  placeholders: readonly Placeholder[],
): Placeholder[] {
  const ids = turnRowIds(turn);
  return placeholders.filter((placeholder) => ids.has(placeholder.afterRowId));
}

interface TurnRenderArgs {
  turn: TurnItem;
  isCurrent: boolean;
  renderRow: (row: TailRow) => ReactNode;
  renderTurn?: (item: TurnItem, ctx: StreamTurnContext) => ReactNode;
  placeholders: readonly Placeholder[];
  highlightTurnKey: string | null;
  onGrowth(): void;
  onPreserveSelection(): void;
}

/**
 * The A1 wrapper is identical in both paths; only the inner body differs. A
 * host `renderTurn` receives the turn's own placeholders, so a turn body can
 * draw its reservation without the hot region drawing it twice.
 */
function renderTurnItem(args: TurnRenderArgs): ReactElement {
  const {
    turn,
    isCurrent,
    renderRow,
    renderTurn,
    placeholders,
    highlightTurnKey,
    onGrowth,
    onPreserveSelection,
  } = args;
  const openerStage: Stage = turn.tail[0]?.stage ?? "primary";
  return (
    <div
      key={turn.key}
      data-stream-turn={turn.key}
      data-stream-greeting={turn.kind === "greeting" ? turn.key : undefined}
      data-stream-boundary={
        isCurrent && turn.kind === "turn" ? turn.key : undefined
      }
    >
      {renderTurn ? (
        renderTurn(turn, {
          isLive: turn.annotation !== null,
          highlight: highlightTurnKey === turn.key,
          placeholders: turnPlaceholders(turn, placeholders),
          onGrowth,
          onPreserveSelection,
        })
      ) : (
        <>
          {turn.opener ? (
            <RowShell
              id={turn.opener.id}
              stage={openerStage}
              text={turn.opener.text}
            />
          ) : null}
          {turn.tail.map((row) => (
            <Fragment key={row.row.id}>{renderRow(row)}</Fragment>
          ))}
        </>
      )}
    </div>
  );
}

export function ChatStream({
  model,
  notice,
  pendingTurns = 0,
  reducedMotion,
  uiStore,
  renderRow = defaultRenderRow,
  renderPlaceholder = defaultRenderPlaceholder,
  onRequestTurn,
  onNotice,
  renderTurn,
}: ChatStreamProps): ReactElement {
  // One memory-only store per mount; A2 cards read it through selectors.
  const [createdUi] = useState(createStreamUi);
  const ui = uiStore ?? createdUi;
  void ui;

  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(true);
  }, []);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const getScrollElement = useCallback(() => viewportRef.current, []);

  // Memoized on the projection: a fresh array per render would re-anchor the
  // virtualizer (6.3).
  const sealedItems = useMemo(
    () => model.items.slice(0, Math.max(0, model.sealedCount - 1)),
    [model],
  );
  const virtualized = model.sealedCount > SEALED_VIRTUALIZE_THRESHOLD;
  const virtualizer = useSealedVirtualizer({
    enabled: virtualized,
    items: sealedItems,
    getScrollElement,
  });
  const scroll = useStreamScroll({
    pendingTurns,
    reducedMotion,
    virtualizer,
    onRequestTurn,
    onNotice,
  });
  const hot = useMemo(() => hotTurns(model), [model]);

  // A host turn body draws its own reservations; the hot region then renders
  // only placeholders no turn claims, so none renders twice (A2.1).
  const topLevelPlaceholders = useMemo(() => {
    if (!renderTurn) return model.placeholders;
    const claimed = new Set<number>();
    for (const turn of model.items) {
      if (turn.opener) claimed.add(turn.opener.id);
      for (const row of turn.tail) claimed.add(row.row.id);
    }
    return model.placeholders.filter(
      (placeholder) => !claimed.has(placeholder.afterRowId),
    );
  }, [model, renderTurn]);

  const turnArgs = {
    renderRow,
    renderTurn,
    placeholders: model.placeholders,
    highlightTurnKey: scroll.highlightTurnKey,
    onGrowth: scroll.handleGrowth,
    onPreserveSelection: scroll.preserveOnSelection,
  };

  // Structural growth only while pinned; text growth is the live tail's call
  // (the root must not subscribe to text).
  useEffect(() => {
    scroll.handleGrowth();
  }, [model, scroll.handleGrowth]);

  const attachViewport = (node: HTMLDivElement | null): void => {
    viewportRef.current = node;
    scroll.scrollRef.current = node;
  };

  return (
    <div
      data-ui-surface="chat-stream"
      data-ui-state={notice ? "error" : model.status}
      data-ui-ready={ready ? "surface" : undefined}
      style={ROOT_STYLE}
    >
      {notice ? (
        <div data-stream-notice role="status" style={NOTICE_STYLE}>
          {notice}
        </div>
      ) : null}
      <div
        ref={attachViewport}
        data-stream-viewport
        {...scroll.scrollHandlers}
        style={VIEWPORT_STYLE}
      >
        {virtualized && virtualizer ? (
          <div
            data-stream-virtualized
            style={{
              height: virtualizer.virtualizer.getTotalSize(),
              position: "relative",
            }}
          >
            {virtualizer.virtualItems.map((item) => {
              const turn = sealedItems[item.index];
              if (!turn) return null;
              return (
                <div
                  key={item.key}
                  data-index={item.index}
                  data-stream-turn={turn.key}
                  ref={virtualizer.virtualizer.measureElement}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${item.start}px)`,
                  }}
                >
                  {renderTurnItem({ ...turnArgs, turn, isCurrent: false })}
                </div>
              );
            })}
          </div>
        ) : sealedItems.length > 0 ? (
          <div data-stream-sealed>
            {sealedItems.map((turn) =>
              renderTurnItem({ ...turnArgs, turn, isCurrent: false }),
            )}
          </div>
        ) : null}
        <div data-stream-hot>
          {hot.map((turn) =>
            renderTurnItem({
              ...turnArgs,
              turn,
              isCurrent: turn.annotation !== null,
            }),
          )}
          {topLevelPlaceholders.map((placeholder) => (
            <Fragment key={placeholderKey(placeholder)}>
              {renderPlaceholder(placeholder)}
            </Fragment>
          ))}
        </div>
      </div>
      <JumpToLatest
        visible={!scroll.isPinned && pendingTurns > 0}
        onClick={scroll.scrollToLatest}
      />
    </div>
  );
}
