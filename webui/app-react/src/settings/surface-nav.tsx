// Grouped settings navigation (ui-editor-shell.md 5.2). Navigation chrome, not
// content: a fixed grouped page list (no splitter, no persisted width, no
// list -> detail step). Rows are real anchors, so middle-click and
// open-in-new-tab work; keyboard Up/Down/Home/End moves a roving focus and
// Enter follows the focused link natively.
//
// `entries` is expected to be `visibleSettingsTabs(...)` output, but the
// component re-drops gated and non-admin rows defensively, so a host cannot
// leak an admin page by passing an unfiltered list. Empty groups never render.
//
// Compact mode: the nav becomes one searchable header `Select` labeled with the
// current page and the body goes full width. `compact` is the host's answer for
// a known container width (the page host owns that measurement); when the host
// does not pass it, the nav measures the nearest editor root or settings/library
// surface, never itself or its 180-240px nav column, so switching modes cannot
// oscillate the measured value -- and switches below `SETTINGS_NAV_COMPACT_WIDTH`,
// the same 760px container rule as the collection workspace. A dirty draft never
// disables navigation: the host's `onNavigate` runs the leave guard and answers
// `false` to cancel.
//
// Icons are one stable icon per group from `@tabler/icons-react`; the module
// imports no page component, router, editor, or channel code.

import { useEffect, useRef, useState } from "react";
import type { CSSProperties, MouseEvent as ReactMouseEvent, ReactElement } from "react";
import { Badge, Select, Text } from "@mantine/core";
import { useRovingIndex } from "@mantine/hooks";
import {
  IconDatabase,
  IconShield,
  IconSparkles,
  IconUser,
  IconUserCog,
} from "@tabler/icons-react";
import { settingsPath } from "../host/url";
import { groupSettingsTabs } from "./tab-map";
import type { SettingsGroup, SettingsTabEntry, SettingsTabId } from "./tab-map";

/** Container width below which the nav collapses to the header Select. */
export const SETTINGS_NAV_COMPACT_WIDTH = 760;

/**
 * The surface-spanning container the compact rule measures. In `EditorShell`
 * the nav's direct parent is the `data-ui-editor-nav` 180-240px column, so the
 * measurement targets the nearest editor root (or the settings/library overlay
 * when mounted outside one) and falls back to the parent only if none exists.
 */
const MEASURE_HOST_SELECTOR =
  '[data-ui-editor-root], [data-ui-surface="settings-page"], [data-ui-surface="library-page"]';

const GROUP_ICONS: Record<SettingsGroup, typeof IconUser> = {
  Profile: IconUser,
  Generation: IconSparkles,
  Data: IconDatabase,
  Account: IconUserCog,
  Admin: IconShield,
};

export interface SettingsNavEvent {
  id: SettingsTabId;
  href: string;
  /** The click that requested the page; absent for the compact Select. */
  event?: ReactMouseEvent;
}

export interface SurfaceNavProps {
  uiId: string;
  entries: SettingsTabEntry[];
  activeId: SettingsTabId;
  isAdmin: boolean;
  counts?: Partial<Record<SettingsTabId, number>>;
  compact?: boolean;
  /** Return `false` to cancel navigation (the leave guard's answer). */
  onNavigate?(event: SettingsNavEvent): boolean;
}

const ROOT_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 2,
  flex: "0 0 auto",
  minWidth: 0,
  height: "100%",
  paddingBlock: 8,
  paddingInline: 4,
  background: "var(--ui-panel)",
};

const EXPANDED_ROOT_STYLE: CSSProperties = {
  ...ROOT_STYLE,
  width: "clamp(180px, 16vw, 240px)",
  overflowY: "auto",
  borderInlineEnd: "1px solid var(--ui-border)",
};

const COMPACT_ROOT_STYLE: CSSProperties = {
  ...ROOT_STYLE,
  width: "100%",
  overflow: "visible",
};

const HEADER_STYLE: CSSProperties = {
  paddingBlock: 8,
  paddingInline: 8,
  letterSpacing: "0.04em",
};

const ROW_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  height: 32,
  paddingInline: 8,
  borderRadius: "var(--ui-radius-sm)",
  borderInlineStart: "2px solid transparent",
  color: "var(--ui-text)",
  fontSize: "var(--ui-font-label)",
  textDecoration: "none",
};

const ACTIVE_ROW_STYLE: CSSProperties = {
  ...ROW_STYLE,
  background: "var(--ui-accent-soft)",
  borderInlineStartColor: "var(--ui-accent)",
};

const LABEL_STYLE: CSSProperties = {
  flex: 1,
  minWidth: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const COUNT_STYLE: CSSProperties = { marginInlineStart: "auto" };

export function SurfaceNav(props: SurfaceNavProps): ReactElement | null {
  const { uiId, entries, activeId, isAdmin, counts, onNavigate } = props;

  const visible = entries.filter(
    (entry) => entry.owner !== "gate" && (isAdmin || entry.scope !== "admin"),
  );

  const rootRef = useRef<HTMLElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    const host = root.closest<HTMLElement>(MEASURE_HOST_SELECTOR) ?? root.parentElement;
    if (!host || typeof ResizeObserver !== "function") return undefined;
    const observer = new ResizeObserver((observed) => {
      const first = observed[0];
      if (first) setContainerWidth(first.contentRect.width);
    });
    observer.observe(host);
    // A zero measurement means "no layout yet" (hidden pane, detached popout).
    if (host.clientWidth > 0) setContainerWidth(host.clientWidth);
    return () => observer.disconnect();
  }, []);

  const activeIndex = Math.max(
    0,
    visible.findIndex((entry) => entry.id === activeId),
  );
  const [focusIndex, setFocusIndex] = useState(activeIndex);

  useEffect(() => {
    setFocusIndex(activeIndex);
  }, [activeIndex]);

  const roving = useRovingIndex({
    total: visible.length,
    orientation: "vertical",
    loop: false,
    focusedIndex: focusIndex,
    onFocusChange: setFocusIndex,
  });

  const isCompact =
    props.compact === true ||
    (containerWidth > 0 && containerWidth < SETTINGS_NAV_COMPACT_WIDTH);

  const navigate = (entry: SettingsTabEntry, event?: ReactMouseEvent): void => {
    const href = settingsPath(uiId, entry.id);
    const intent: SettingsNavEvent = event
      ? { id: entry.id, href, event }
      : { id: entry.id, href };
    if (onNavigate?.(intent) === false) {
      event?.preventDefault();
      return;
    }
    // The expanded nav relies on the anchor's default; the Select has none.
    if (!event) window.location.assign(href);
  };

  if (visible.length === 0) return null;

  if (isCompact) {
    const groups = groupSettingsTabs(visible);
    return (
      <nav
        ref={rootRef}
        aria-label="Settings pages"
        data-ui-surface="settings-nav"
        data-ui-compact="true"
        style={COMPACT_ROOT_STYLE}
      >
        <Select
          aria-label="Settings page"
          data-ui-nav-select="true"
          size="xs"
          searchable
          allowDeselect={false}
          checkIconPosition="right"
          nothingFoundMessage="No settings page"
          value={visible.some((entry) => entry.id === activeId) ? activeId : null}
          data={groups.map((bucket) => ({
            group: bucket.group,
            items: bucket.entries.map((entry) => ({ value: entry.id, label: entry.label })),
          }))}
          onChange={(value) => {
            if (!value) return;
            const entry = visible.find((candidate) => candidate.id === value);
            if (entry) navigate(entry);
          }}
        />
      </nav>
    );
  }

  const groups = groupSettingsTabs(visible);
  let cursor = 0;

  return (
    <nav
      ref={rootRef}
      aria-label="Settings pages"
      data-ui-surface="settings-nav"
      style={EXPANDED_ROOT_STYLE}
    >
      {groups.map((bucket) => {
        const Icon = GROUP_ICONS[bucket.group];
        const start = cursor;
        cursor += bucket.entries.length;
        return (
          <div key={bucket.group}>
            <Text
              size="xs"
              c="dimmed"
              tt="uppercase"
              fw={600}
              data-ui-nav-group={bucket.group}
              style={HEADER_STYLE}
            >
              {bucket.group}
            </Text>
            {bucket.entries.map((entry, offset) => {
              const index = start + offset;
              const item = roving.getItemProps({ index });
              const active = entry.id === activeId;
              const count = counts?.[entry.id];
              return (
                <a
                  key={entry.id}
                  ref={item.ref}
                  href={settingsPath(uiId, entry.id)}
                  tabIndex={item.tabIndex}
                  onKeyDown={item.onKeyDown}
                  onClick={(event) => {
                    item.onClick(event);
                    if (
                      event.defaultPrevented ||
                      event.button !== 0 ||
                      event.metaKey ||
                      event.ctrlKey ||
                      event.shiftKey ||
                      event.altKey
                    ) {
                      return;
                    }
                    navigate(entry, event);
                  }}
                  aria-current={active ? "page" : undefined}
                  data-ui-nav-item={entry.id}
                  data-ui-active={active ? "true" : undefined}
                  style={active ? ACTIVE_ROW_STYLE : ROW_STYLE}
                >
                  <Icon size={14} stroke={1.5} aria-hidden />
                  <span style={LABEL_STYLE}>{entry.label}</span>
                  {typeof count === "number" && count > 0 ? (
                    <Badge size="xs" variant="light" data-ui-nav-count="true" style={COUNT_STYLE}>
                      {count}
                    </Badge>
                  ) : null}
                </a>
              );
            })}
          </div>
        );
      })}
    </nav>
  );
}
