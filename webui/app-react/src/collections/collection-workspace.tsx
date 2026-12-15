// The collection workspace base (ui-editor-shell.md 6). Three slots -- icon
// rail, list, detail -- plus the bulk/footer swap. It owns geometry only: no
// data, no fetch, no writer, no `ui_state` row.
//
// The list <-> detail switch is a container query, never a viewport media query:
// one CSS block (id `ui-collection-css`, injected once) puts
// `container-type: inline-size` on the root and `@container ui-collection
// (width < 760px)` collapses the panes. That is why a 520px window-hosted or
// popout-hosted collection behaves exactly like a narrow page.
//
// The side-by-side layout is Mantine `Splitter` + `Splitter.Pane` (design spec
// 0.4): the list is a fixed pane (min 200, max 380) and the detail takes the
// rest. 9.9.1 has no per-pane `size` and no `defaultSizes`, so both sizes are
// controlled strings and the list width is px state. Its default is
// `clamp(220px, 22vw, 320px)` resolved to px against the measured workspace
// width, so a narrow host gets the floor instead of 22% of a wide monitor.
// `collapsible`/`collapse` are never used (C-03).
//
// The measured width seeds that px and nothing else: *which* pane layout shows
// stays a CSS decision, and the same query hides the splitter handle, so the
// attribute and the layout cannot disagree on the first frame. A compact or
// mode-forced layout renders both panes in the root grid and mounts no
// Splitter, so there is no handle to drag.

import { createContext, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactElement, ReactNode, RefObject } from "react";
import { ActionIcon, Splitter, Text, Tooltip } from "@mantine/core";
import type { SplitterPaneSize } from "@mantine/hooks";
import { IconArrowLeft } from "@tabler/icons-react";
import { toPixels } from "../shell/split-guard";
import type { CollectionSelection } from "./selection";

export type CollectionMode = "split" | "list" | "detail";

/** Container width at which the panes stop being side by side (E-14). */
export const COLLECTION_CONTAINER_BREAKPOINT = 760;
export const COLLECTION_RAIL_WIDTH = 48;
export const COLLECTION_LIST_MIN = 200;
export const COLLECTION_LIST_MAX = 380;
/** The detail never gets squeezed below this by the splitter handle. */
export const COLLECTION_DETAIL_MIN = 320;
/**
 * The default list pane, `clamp(220px, 22vw, 320px)` in numbers: `ratio` is
 * taken from the measured workspace width, not the browser viewport.
 */
export const COLLECTION_LIST_DEFAULT = { min: 220, ratio: 0.22, max: 320 } as const;

export const COLLECTION_CSS_ID = "ui-collection-css";

/**
 * The single injected block. Pane `display` and the split width bounds live
 * here, not in inline styles: an inline `display` or `min-width` would beat the
 * query that collapses one pane.
 */
export const COLLECTION_CSS = `[data-ui-collection-workspace] {
  container-type: inline-size;
  container-name: ui-collection;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  height: 100%;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}
[data-ui-collection-rail-slot] { display: flex; }
[data-ui-collection-rail-slot]:empty { display: none; }
[data-ui-collection-pane] { display: flex; flex-direction: column; min-height: 0; min-width: 0; overflow: hidden; }
[data-ui-collection-back] { display: none; }
@container ui-collection (width < ${COLLECTION_CONTAINER_BREAKPOINT}px) {
  [data-ui-collection-workspace][data-collection-view="list"] [data-ui-collection-pane="detail"] { display: none; }
  [data-ui-collection-workspace][data-collection-view="detail"] [data-ui-collection-pane="list"] { display: none; }
  [data-ui-collection-workspace] [data-ui-collection-back] { display: flex; }
  [data-ui-collection-workspace] [data-ui-collection-handle] { display: none; }
}
@container ui-collection (width >= ${COLLECTION_CONTAINER_BREAKPOINT}px) {
  [data-ui-collection-workspace][data-collection-split="true"] [data-ui-collection-pane="list"] { min-width: ${COLLECTION_LIST_MIN}px; max-width: ${COLLECTION_LIST_MAX}px; }
  [data-ui-collection-workspace][data-collection-split="true"] [data-ui-collection-pane="detail"] { min-width: ${COLLECTION_DETAIL_MIN}px; }
}
[data-ui-collection-workspace][data-collection-compact="true"] [data-ui-collection-back] { display: flex; }
[data-ui-collection-workspace][data-collection-compact="true"][data-collection-view="list"] [data-ui-collection-pane="detail"] { display: none; }
[data-ui-collection-workspace][data-collection-compact="true"][data-collection-view="detail"] [data-ui-collection-pane="list"] { display: none; }
[data-ui-collection-workspace][data-collection-mode="list"] [data-ui-collection-pane="detail"] { display: none; }
[data-ui-collection-workspace][data-collection-mode="detail"] [data-ui-collection-pane="list"] { display: none; }
[data-ui-collection-workspace][data-collection-mode="detail"] [data-ui-collection-back] { display: flex; }
`;

/** Writes `<style id="ui-collection-css">` once; repeated mounts are no-ops. */
export function ensureCollectionCss(
  doc: Document | undefined = typeof document === "undefined" ? undefined : document,
): void {
  if (!doc) return;
  if (doc.getElementById(COLLECTION_CSS_ID)) return;
  const style = doc.createElement("style");
  style.id = COLLECTION_CSS_ID;
  style.textContent = COLLECTION_CSS;
  doc.head.appendChild(style);
}

/** Rounds and clamps any proposed width into the documented list bounds. */
export function clampListWidth(width: number): number {
  return Math.min(COLLECTION_LIST_MAX, Math.max(COLLECTION_LIST_MIN, Math.round(width)));
}

/**
 * The list pane width in px: a clamped host `listWidth`, else the documented
 * default resolved against the workspace's own width. An unmeasured container
 * (0) yields the default's floor, never the ratio of a guessed viewport.
 */
export function resolveListWidth(listWidth: number | undefined, containerWidth: number): number {
  if (listWidth !== undefined && Number.isFinite(listWidth)) return clampListWidth(listWidth);
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return COLLECTION_LIST_DEFAULT.min;
  const scaled = Math.round(containerWidth * COLLECTION_LIST_DEFAULT.ratio);
  return Math.min(COLLECTION_LIST_DEFAULT.max, Math.max(COLLECTION_LIST_DEFAULT.min, scaled));
}

/**
 * The workspace's own width, for the default list px only. Mantine's
 * `useElementSize` starts at 0 and waits for the observer, which would paint the
 * floor first and jump; `useShellMetrics` is not reusable here (it mirrors the
 * shell class and falls back to the viewport). Zero and non-finite widths are
 * ignored so a hidden host cannot reset the seed.
 */
function useContainerWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const apply = (next: number): void => {
      if (!Number.isFinite(next) || next <= 0) return;
      setWidth(next);
    };
    apply(element.clientWidth);
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) apply(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);

  return width;
}

/**
 * The bulk swap seam. The workspace renders the one bulk bar and sets
 * `bulkActive`; the detail then renders no footer (bulk replaces it) and a list
 * that carries its own bulk node stays silent. Two bars are impossible.
 */
export const CollectionWorkspaceBulkContext = createContext<{ bulkActive: boolean } | null>(null);

export interface CollectionRailSection {
  id: string;
  label: string;
  icon: ReactNode;
  count?: number;
}

export interface CollectionRailProps {
  sections: CollectionRailSection[];
  activeId: string;
  onSelect(id: string): void;
}

/**
 * 48px icon rail: icon + tooltip + count + active marker. Hidden entirely for a
 * single-section collection (the workspace's `:empty` rule collapses the track).
 */
export function CollectionRail({
  sections,
  activeId,
  onSelect,
}: CollectionRailProps): ReactElement | null {
  if (sections.length <= 1) return null;
  return (
    <nav
      aria-label="Collection sections"
      data-ui-collection-rail
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: "var(--ui-space-1)",
        width: "100%",
        minHeight: 0,
        padding: "var(--ui-space-1) 0",
        borderRight: "1px solid var(--ui-border)",
      }}
    >
      {sections.map((section) => {
        const active = section.id === activeId;
        return (
          <Tooltip
            key={section.id}
            label={section.count === undefined ? section.label : `${section.label} (${section.count})`}
            position="right"
          >
            <div style={{ position: "relative", display: "flex", justifyContent: "center" }}>
              <ActionIcon
                aria-label={section.label}
                aria-current={active ? "true" : undefined}
                variant={active ? "light" : "subtle"}
                size="lg"
                data-ui-collection-rail-item={section.id}
                data-ui-rail-active={active ? "true" : "false"}
                onClick={() => onSelect(section.id)}
                style={{
                  borderInlineStartWidth: 2,
                  borderInlineStartStyle: "solid",
                  borderInlineStartColor: active ? "var(--ui-accent)" : "transparent",
                  borderRadius: 0,
                }}
              >
                {section.icon}
              </ActionIcon>
              {section.count === undefined ? null : (
                <Text
                  size="xs"
                  c="dimmed"
                  data-ui-rail-count
                  style={{ position: "absolute", insetBlockEnd: 0, insetInlineEnd: 2 }}
                >
                  {section.count}
                </Text>
              )}
            </div>
          </Tooltip>
        );
      })}
    </nav>
  );
}

export interface CollectionWorkspaceProps {
  rail?: ReactNode;
  list: ReactNode;
  detail: ReactNode;
  selection: CollectionSelection;
  /** Runs the leave guard first; returning `false` keeps the detail open. */
  onBack?(): void | boolean;
  bulk?: ReactNode;
  /** Force the single-pane layout without waiting for a narrow container. */
  compact?: boolean;
  listWidth?: number;
  mode?: CollectionMode;
  onModeChange?(mode: CollectionMode): void;
}

// The injected CSS owns `display`, `flex-direction`, and the min sizes, because
// an inline value would beat the container query that collapses one pane. Only
// `overflow` is inline: it must beat Mantine's pane class (`overflow: auto`), so
// the list's own scroller stays the one scroll owner.
const PANE_STYLE: CSSProperties = { overflow: "hidden" };
const BODY_STYLE: CSSProperties = {
  flex: "1 1 auto",
  minHeight: 0,
  minWidth: 0,
  display: "flex",
  flexDirection: "column",
};
const SPLITTER_STYLE: CSSProperties = { minWidth: 0, minHeight: 0, overflow: "hidden" };
const BULK_STYLE: CSSProperties = { flex: "0 0 auto", borderTop: "1px solid var(--ui-border)" };
const BACK_STYLE: CSSProperties = {
  flex: "0 0 auto",
  alignItems: "center",
  padding: "var(--ui-space-1) var(--ui-space-2)",
  borderBottom: "1px solid var(--ui-border)",
};

export function CollectionWorkspace({
  rail,
  list,
  detail,
  selection,
  onBack,
  bulk,
  compact = false,
  listWidth,
  mode,
  onModeChange,
}: CollectionWorkspaceProps): ReactElement {
  const [view, setView] = useState<"list" | "detail">(selection === null ? "list" : "detail");
  const lastSelection = useRef(selection);

  useLayoutEffect(() => {
    ensureCollectionCss();
  }, []);

  // The splitter is the one owner of the list width while it is mounted; a host
  // prop change resets the user's drag, an unchanged prop never does.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const containerWidth = useContainerWidth(rootRef);
  const [listOverride, setListOverride] = useState<number | null>(null);
  const defaultListWidth = resolveListWidth(listWidth, containerWidth);
  const listPx = listOverride ?? defaultListWidth;

  useEffect(() => {
    setListOverride(null);
  }, [listWidth]);

  // Selecting a row shows the detail; clearing the selection (a delete) returns
  // to the list. Anything else keeps the user's own pane choice.
  useEffect(() => {
    if (lastSelection.current === selection) return;
    lastSelection.current = selection;
    const next = selection === null ? "list" : "detail";
    setView(next);
    onModeChange?.(next);
  }, [selection, onModeChange]);

  const handleBack = useCallback((): void => {
    const result = onBack?.();
    if (result === false) return;
    setView("list");
    onModeChange?.("list");
  }, [onBack, onModeChange]);

  const handleSizeChange = useCallback(
    (next: SplitterPaneSize[]): void => {
      const width = clampListWidth(toPixels(next[0], containerWidth, listPx));
      if (width === listPx) return;
      setListOverride(width);
    },
    [containerWidth, listPx],
  );

  const bulkActive = bulk !== undefined && bulk !== null && selection !== null;
  // Compact and a forced single-pane mode render the panes in the root grid:
  // no splitter, therefore no handle, in either case.
  const splitLayout = !compact && (mode === undefined || mode === "split");

  const listPane = (
    <>
      <div style={BODY_STYLE}>{list}</div>
      {bulkActive ? (
        <div data-ui-collection-bulk style={BULK_STYLE}>
          {bulk}
        </div>
      ) : null}
    </>
  );

  const detailPane = (
    <>
      {onBack === undefined ? null : (
        <div data-ui-collection-back style={BACK_STYLE}>
          <Tooltip label="Back to list">
            <ActionIcon
              aria-label="Back to list"
              data-ui-collection-back-button
              variant="subtle"
              size="sm"
              onClick={handleBack}
            >
              <IconArrowLeft size={16} aria-hidden />
            </ActionIcon>
          </Tooltip>
        </div>
      )}
      <div style={BODY_STYLE}>{detail}</div>
    </>
  );

  return (
    <CollectionWorkspaceBulkContext.Provider value={{ bulkActive }}>
      <div
        ref={rootRef}
        data-ui-collection-workspace
        data-collection-mode={mode ?? "auto"}
        data-collection-view={view}
        data-collection-compact={compact ? "true" : undefined}
        data-collection-split={splitLayout ? "true" : undefined}
      >
        <div
          data-ui-collection-rail-slot
          style={{ width: COLLECTION_RAIL_WIDTH, minWidth: COLLECTION_RAIL_WIDTH }}
        >
          {rail ?? null}
        </div>

        {splitLayout ? (
          <Splitter
            sizes={[`${listPx}px`, "100%"]}
            lineSize={1}
            withHandle={false}
            onSizeChange={handleSizeChange}
            style={SPLITTER_STYLE}
            getHandleProps={() => ({
              "aria-label": "Resize list pane",
              "data-ui-collection-handle": "",
            })}
          >
            <Splitter.Pane
              data-ui-collection-pane="list"
              defaultSize={`${defaultListWidth}px`}
              min={`${COLLECTION_LIST_MIN}px`}
              max={`${COLLECTION_LIST_MAX}px`}
              style={PANE_STYLE}
            >
              {listPane}
            </Splitter.Pane>
            <Splitter.Pane
              data-ui-collection-pane="detail"
              defaultSize="100%"
              min={`${COLLECTION_DETAIL_MIN}px`}
              style={PANE_STYLE}
            >
              {detailPane}
            </Splitter.Pane>
          </Splitter>
        ) : (
          <>
            <div data-ui-collection-pane="list" style={PANE_STYLE}>
              {listPane}
            </div>
            <div data-ui-collection-pane="detail" style={PANE_STYLE}>
              {detailPane}
            </div>
          </>
        )}
      </div>
    </CollectionWorkspaceBulkContext.Provider>
  );
}
