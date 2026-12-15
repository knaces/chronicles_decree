// One navigator panel and its one scroll owner (ui-collections-guided.md 6.2).
//
// The connections settings screen stacks three panels, so it cannot use the
// full-pane `CollectionList` header: each panel owns its title/count/+, its
// search row, and (under a 200px panel) one filter/sort menu. The list body is
// shared by all three kinds and virtualizes above the collection threshold.
//
// Heights follow 6.2: secrets 56, APIs 56, connections 60, cache headers 60.
// The base `CollectionRow` is reused for the two 56px kinds; a connection row
// is 60px and carries the leading default star, so it has its own thin view
// with the same selection affordances (2px accent border + check).

import { useCallback, useEffect, useRef } from "react";
import type { CSSProperties, KeyboardEvent, ReactElement, ReactNode } from "react";
import {
  ActionIcon,
  Badge,
  Chip,
  Group,
  Menu,
  Skeleton,
  Text,
  TextInput,
  Tooltip,
} from "@mantine/core";
import { useElementSize } from "@mantine/hooks";
import {
  IconCheck,
  IconChevronDown,
  IconDotsVertical,
  IconFilter,
  IconPlus,
  IconSearch,
  IconSortAscending,
} from "@tabler/icons-react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { EmptyStateBlock, ErrorBlock } from "../../../panels/state-blocks";
import { VIRTUAL_OVERSCAN } from "../../../collections/collection-list";
import type { RowSort } from "./rows";

/** A panel narrower than this folds its filters and sort into one menu. */
export const PANEL_MENU_WIDTH = 200;
/** Rows above this count are virtualized (the collection threshold). */
export const PANEL_VIRTUALIZE_THRESHOLD = 50;
const SKELETON_ROWS = 4;

const HEADER_STYLE: CSSProperties = {
  flex: "0 0 auto",
  minWidth: 0,
  padding: "2px var(--ui-space-2)",
  borderBottom: "1px solid var(--ui-border)",
};

const SEARCH_STYLE: CSSProperties = {
  flex: "0 0 auto",
  minWidth: 0,
  padding: "2px var(--ui-space-2) 4px",
};

const SCROLL_STYLE: CSSProperties = {
  flex: "1 1 auto",
  minHeight: 0,
  minWidth: 0,
  overflowY: "auto",
  overflowX: "hidden",
};

export interface PanelFilterOption {
  id: string;
  label: string;
  count?: number;
}

export interface PanelFilterSpec {
  label: string;
  options: readonly PanelFilterOption[];
  activeId: string;
  onChange(id: string): void;
}

export interface PanelSortSpec {
  options: readonly RowSort[];
  activeId: string;
  onChange(id: string): void;
}

export interface NavigatorPanelProps {
  /** Stable id for the panel and its data-* hook (`data-ui-panel`). */
  id: string;
  title: string;
  count: number;
  addLabel: string;
  onAdd(): void;
  query: string;
  onQueryChange(value: string): void;
  searchPlaceholder: string;
  filters?: PanelFilterSpec;
  sort?: PanelSortSpec;
  /** Extra header content (the Connections `Cache (N)` toggle). */
  headerExtra?: ReactNode;
  children: ReactNode;
}

/**
 * One panel frame: title + count + `+`, one search row, and the filter/sort
 * controls either inline or folded into one menu when the panel is < 200px.
 * The body slot is the panel's only scroll owner.
 */
export function NavigatorPanel(props: NavigatorPanelProps): ReactElement {
  const {
    id,
    title,
    count,
    addLabel,
    onAdd,
    query,
    onQueryChange,
    searchPlaceholder,
    filters,
    sort,
    headerExtra,
    children,
  } = props;
  const { ref, width } = useElementSize();
  const narrow = width > 0 && width < PANEL_MENU_WIDTH;
  const showFilters = filters !== undefined;
  const showSort = sort !== undefined;

  return (
    <section
      ref={ref}
      data-ui-panel={id}
      style={{
        display: "flex",
        flexDirection: "column",
        flex: "1 1 auto",
        minWidth: 0,
        minHeight: 0,
        overflow: "hidden",
        border: "1px solid var(--ui-border)",
        borderRadius: "var(--ui-radius, 6px)",
      }}
    >
      <Group gap={6} wrap="nowrap" align="center" style={HEADER_STYLE} data-ui-panel-header>
        <Text size="xs" fw={600} truncate style={{ flex: "1 1 auto", minWidth: 0 }}>
          {title}
        </Text>
        <Text size="xs" c="dimmed" data-ui-panel-count>
          {count}
        </Text>
        {headerExtra}
        <Tooltip label={addLabel}>
          <ActionIcon
            aria-label={addLabel}
            data-ui-panel-add
            variant="subtle"
            size="sm"
            onClick={onAdd}
          >
            <IconPlus size={14} aria-hidden />
          </ActionIcon>
        </Tooltip>
      </Group>

      <div style={SEARCH_STYLE}>
        <TextInput
          aria-label={`Search ${title}`}
          placeholder={searchPlaceholder}
          size="xs"
          value={query}
          leftSection={<IconSearch size={13} aria-hidden />}
          onChange={(event) => onQueryChange(event.currentTarget.value)}
          data-ui-panel-search={id}
        />
      </div>

      {showFilters || showSort ? (
        narrow ? (
          <Group gap={4} wrap="nowrap" style={{ padding: "0 var(--ui-space-2) 4px" }}>
            <PanelMenu
              id={id}
              {...(filters === undefined ? {} : { filters })}
              {...(sort === undefined ? {} : { sort })}
            />
          </Group>
        ) : (
          <Group gap={4} wrap="nowrap" style={{ padding: "0 var(--ui-space-2) 4px" }}>
            {filters?.options.map((option) => (
              <Chip
                key={option.id}
                size="xs"
                checked={filters.activeId === option.id}
                onChange={() => filters.onChange(option.id)}
                data-ui-panel-filter={`${id}:${option.id}`}
              >
                {option.count === undefined ? option.label : `${option.label} (${option.count})`}
              </Chip>
            ))}
            {showSort ? <PanelSortMenu id={id} sort={sort} /> : null}
          </Group>
        )
      ) : null}

      <div style={{ display: "flex", flexDirection: "column", flex: "1 1 auto", minHeight: 0 }}>
        {children}
      </div>
    </section>
  );
}

function PanelMenu({
  id,
  filters,
  sort,
}: {
  id: string;
  filters?: PanelFilterSpec;
  sort?: PanelSortSpec;
}): ReactElement {
  return (
    <Menu withinPortal position="bottom-end" shadow="md">
      <Menu.Target>
        <ActionIcon aria-label="Filter and sort" variant="subtle" size="sm" data-ui-panel-menu={id}>
          <IconFilter size={14} aria-hidden />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        {filters === undefined ? null : (
          <>
            <Menu.Label>{filters.label}</Menu.Label>
            {filters.options.map((option) => (
              <Menu.Item
                key={option.id}
                onClick={() => filters.onChange(option.id)}
                leftSection={
                  filters.activeId === option.id ? (
                    <IconCheck size={13} aria-hidden />
                  ) : (
                    <span style={{ width: 13 }} />
                  )
                }
              >
                {option.count === undefined ? option.label : `${option.label} (${option.count})`}
              </Menu.Item>
            ))}
          </>
        )}
        {sort === undefined ? null : (
          <>
            <Menu.Label>Sort</Menu.Label>
            {sort.options.map((option) => (
              <Menu.Item
                key={option.id}
                onClick={() => sort.onChange(option.id)}
                leftSection={
                  sort.activeId === option.id ? (
                    <IconCheck size={13} aria-hidden />
                  ) : (
                    <span style={{ width: 13 }} />
                  )
                }
              >
                {option.label}
              </Menu.Item>
            ))}
          </>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}

function PanelSortMenu({ id, sort }: { id: string; sort: PanelSortSpec }): ReactElement {
  return (
    <Menu withinPortal position="bottom-end" shadow="md">
      <Menu.Target>
        <ActionIcon aria-label="Sort" variant="subtle" size="sm" data-ui-panel-sort={id}>
          <IconSortAscending size={14} aria-hidden />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        {sort.options.map((option) => (
          <Menu.Item
            key={option.id}
            onClick={() => sort.onChange(option.id)}
            leftSection={
              sort.activeId === option.id ? (
                <IconCheck size={13} aria-hidden />
              ) : (
                <span style={{ width: 13 }} />
              )
            }
          >
            {option.label}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}

// ------------------------------------------------------------------- rows ---

export interface PanelRow {
  key: string;
  kind: "row" | "header";
  height: 56 | 60;
  /** Present only for a selectable row (the entity id segment). */
  rowId?: string;
}

export interface PanelRowsProps {
  /** Accessible name of the listbox (`secrets`, `APIs`, `connections`). */
  kind: string;
  rows: readonly PanelRow[];
  /** The selected row id, or null. */
  selectedId: string | null;
  onSelect(rowId: string): void;
  renderRow(rowId: string, selected: boolean, tabIndex: number): ReactNode;
  renderHeader(row: PanelRow): ReactNode;
  empty?: ReactNode;
  loading?: boolean;
  error?: { message: string; onRetry(): void } | null;
}

/**
 * The shared list body for the three panels: one scroll owner, fixed-height
 * rows, virtualization above 50 rows, and listbox keyboard navigation that
 * skips the non-selectable cache headers.
 */
export function PanelRows(props: PanelRowsProps): ReactElement {
  const {
    kind,
    rows,
    selectedId,
    onSelect,
    renderRow,
    renderHeader,
    empty,
    loading = false,
    error = null,
  } = props;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const listboxRef = useRef<HTMLDivElement | null>(null);
  const rowHeight = rows[0]?.height ?? 56;

  const shouldVirtualize =
    rows.length > PANEL_VIRTUALIZE_THRESHOLD && !loading && error === null;
  const virtualizer = useVirtualizer({
    count: shouldVirtualize ? rows.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => rows[index]?.height ?? rowHeight,
    overscan: VIRTUAL_OVERSCAN,
    getItemKey: (index) => rows[index]?.key ?? index,
    enabled: shouldVirtualize,
  });

  const resetKey = `${kind}\u0000${rows.length}\u0000${rows[0]?.key ?? ""}\u0000${
    rows[rows.length - 1]?.key ?? ""
  }`;
  useEffect(() => {
    if (!shouldVirtualize) return;
    virtualizer.measure();
  }, [resetKey, shouldVirtualize, virtualizer]);

  const selectable = rows.filter((row) => row.kind === "row" && row.rowId !== undefined);
  const position = selectable.findIndex((row) => row.rowId === selectedId);

  const focusRow = useCallback(
    (rowId: string): void => {
      const host = listboxRef.current;
      if (host === null) return;
      const node = Array.from(host.querySelectorAll<HTMLElement>("[data-ui-row-key]")).find(
        (candidate) => candidate.dataset.uiRowKey === rowId,
      );
      if (node) {
        node.focus();
        return;
      }
      const index = rows.findIndex((row) => row.rowId === rowId);
      if (shouldVirtualize && index >= 0) virtualizer.scrollToIndex(index);
      host.focus();
    },
    [rows, shouldVirtualize, virtualizer],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (selectable.length === 0) return;
    let next = position;
    switch (event.key) {
      case "ArrowDown":
        next = position < 0 ? 0 : Math.min(selectable.length - 1, position + 1);
        break;
      case "ArrowUp":
        next = position < 0 ? selectable.length - 1 : Math.max(0, position - 1);
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = selectable.length - 1;
        break;
      case "Enter":
        if (selectedId !== null) {
          event.preventDefault();
          onSelect(selectedId);
        }
        return;
      default:
        return;
    }
    event.preventDefault();
    const row = selectable[next];
    if (row?.rowId === undefined) return;
    if (row.rowId !== selectedId) onSelect(row.rowId);
    focusRow(row.rowId);
  };

  const tabIndexFor = (rowId: string): number => {
    if (position < 0) return selectable[0]?.rowId === rowId ? 0 : -1;
    return selectedId === rowId ? 0 : -1;
  };

  let body: ReactNode;
  if (loading) {
    body = (
      <div
        data-ui-state="loading"
        aria-busy="true"
        aria-label={`Loading ${kind}`}
        style={{ display: "flex", flexDirection: "column", gap: 2, padding: 2 }}
      >
        {Array.from({ length: SKELETON_ROWS }, (_, index) => (
          <Skeleton key={index} height={rowHeight} radius="sm" data-ui-panel-skeleton />
        ))}
      </div>
    );
  } else if (error !== null) {
    body = (
      <div style={{ padding: "var(--ui-space-2)" }}>
        <ErrorBlock title={`Could not load ${kind}`} message={error.message} retry={error.onRetry} minHeight={0} />
      </div>
    );
  } else if (rows.length === 0) {
    body = <div data-ui-panel-empty>{empty}</div>;
  } else if (shouldVirtualize) {
    body = (
      <div
        ref={listboxRef}
        role="listbox"
        tabIndex={-1}
        aria-label={kind}
        data-ui-panel-rows
        data-ui-panel-virtual="true"
        onKeyDown={onKeyDown}
        style={{ position: "relative", height: virtualizer.getTotalSize(), width: "100%" }}
      >
        {virtualizer.getVirtualItems().map((item) => {
          const row = rows[item.index];
          if (row === undefined) return null;
          return (
            <div
              key={row.key}
              data-ui-panel-slot
              style={{
                position: "absolute",
                insetInline: 0,
                top: 0,
                height: item.size,
                transform: `translateY(${item.start}px)`,
              }}
            >
              {row.kind === "header"
                ? renderHeader(row)
                : renderRow(row.rowId ?? row.key, row.rowId === selectedId, row.rowId === undefined ? -1 : tabIndexFor(row.rowId))}
            </div>
          );
        })}
      </div>
    );
  } else {
    body = (
      <div ref={listboxRef} role="listbox" tabIndex={-1} aria-label={kind} onKeyDown={onKeyDown} data-ui-panel-rows>
        {rows.map((row) =>
          row.kind === "header" ? (
            <div key={row.key}>{renderHeader(row)}</div>
          ) : (
            <div key={row.key}>
              {renderRow(
                row.rowId ?? row.key,
                row.rowId === selectedId,
                row.rowId === undefined ? -1 : tabIndexFor(row.rowId),
              )}
            </div>
          ),
        )}
      </div>
    );
  }

  return (
    <div ref={scrollRef} data-ui-panel-scroll style={SCROLL_STYLE}>
      {body}
    </div>
  );
}

// ---------------------------------------------------------- connection row ---

export interface ConnectionRowAction {
  label: string;
  onClick(): void;
}

export interface ConnectionRowViewProps {
  row: { key: string; id: number; title: string; meta: string; type: string; badges: string[] };
  selected: boolean;
  tabIndex: number;
  onActivate(): void;
  /** The leading default star (a popover trigger); omitted when read-only. */
  leading?: ReactNode;
  actions?: readonly ConnectionRowAction[];
}

const ROW_STYLE = (selected: boolean): CSSProperties => ({
  display: "flex",
  alignItems: "center",
  gap: 6,
  height: 60,
  minHeight: 60,
  minWidth: 0,
  paddingInlineEnd: "var(--ui-space-1)",
  paddingInlineStart: "var(--ui-space-1)",
  borderInlineStartWidth: 2,
  borderInlineStartStyle: "solid",
  borderInlineStartColor: selected ? "var(--ui-accent)" : "transparent",
  background: selected ? "var(--ui-accent-soft)" : "transparent",
  cursor: "pointer",
});

const STOP = (event: { stopPropagation(): void }): void => {
  event.stopPropagation();
};

/** A 60px connection row: star, selection check, title/meta, two badges, kebab. */
export function ConnectionRowView({
  row,
  selected,
  tabIndex,
  onActivate,
  leading,
  actions,
}: ConnectionRowViewProps): ReactElement {
  const shown = row.badges.slice(0, 2);
  const overflow = row.badges.length - shown.length;
  const rowActions = actions ?? [];
  return (
    <div
      role="option"
      aria-selected={selected}
      data-ui-connection-row
      data-ui-row-key={String(row.id)}
      data-ui-selected={selected ? "true" : "false"}
      tabIndex={tabIndex}
      style={ROW_STYLE(selected)}
      onClick={onActivate}
    >
      {leading === undefined ? null : (
        <span onClick={STOP} data-ui-row-star style={{ display: "inline-flex" }}>
          {leading}
        </span>
      )}
      <span
        aria-hidden
        data-ui-row-check
        style={{
          display: "inline-flex",
          width: 14,
          minWidth: 14,
          justifyContent: "center",
          color: "var(--ui-accent)",
        }}
      >
        {selected ? <IconCheck size={13} /> : null}
      </span>
      <div style={{ display: "flex", flexDirection: "column", minWidth: 0, flex: "1 1 auto" }}>
        <Text size="sm" fw={selected ? 600 : 500} truncate>
          {row.title}
        </Text>
        <Group gap={4} wrap="nowrap" style={{ minWidth: 0 }}>
          <Text size="xs" c="dimmed" truncate data-ui-row-meta>
            {row.meta}
          </Text>
          {shown.map((badge) => (
            <Badge key={badge} size="xs" variant="light" data-ui-row-badge>
              {badge}
            </Badge>
          ))}
          {overflow > 0 ? (
            <Text size="xs" c="dimmed">{`+${overflow}`}</Text>
          ) : null}
        </Group>
      </div>
      {rowActions.length === 0 ? null : (
        <span onClick={STOP} data-ui-row-actions style={{ display: "inline-flex" }}>
          <Menu withinPortal position="bottom-end" shadow="md">
            <Menu.Target>
              <ActionIcon
                aria-label={`Actions for ${row.title}`}
                variant="subtle"
                size="sm"
                data-ui-row-kebab
              >
                <IconDotsVertical size={15} aria-hidden />
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              {rowActions.map((action) => (
                <Menu.Item key={action.label} onClick={action.onClick}>
                  {action.label}
                </Menu.Item>
              ))}
            </Menu.Dropdown>
          </Menu>
        </span>
      )}
    </div>
  );
}

/** A non-selectable 60px header: cache group, cache variant, or "Ungrouped". */
export function CacheHeader({
  id,
  title,
  caption,
  badge,
}: {
  id: string;
  title: string;
  caption?: string;
  badge?: string;
}): ReactElement {
  return (
    <div
      data-ui-cache-header={id}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 6,
        height: 60,
        minHeight: 60,
        paddingInline: "var(--ui-space-2)",
        borderTop: "1px dashed var(--ui-border)",
        minWidth: 0,
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", minWidth: 0, flex: "1 1 auto" }}>
        <Text size="xs" fw={600} truncate>
          {title}
        </Text>
        {caption === undefined ? null : (
          <Text size="xs" c="dimmed" truncate>
            {caption}
          </Text>
        )}
      </div>
      {badge === undefined ? null : (
        <Badge size="xs" variant="light" color="gray">
          {badge}
        </Badge>
      )}
      <IconChevronDown size={14} aria-hidden style={{ color: "var(--ui-muted)" }} />
    </div>
  );
}

/** The shared empty-state copy for a panel with no rows and no filter. */
export function PanelEmpty({
  title,
  description,
  onAdd,
  addLabel,
}: {
  title: string;
  description: string;
  onAdd(): void;
  addLabel: string;
}): ReactElement {
  return (
    <EmptyStateBlock
      icon={<IconPlus size={24} />}
      title={title}
      description={description}
      minHeight={120}
      action={
        <button
          type="button"
          onClick={onAdd}
          data-ui-panel-empty-add
          style={{
            border: "none",
            background: "transparent",
            color: "var(--ui-accent)",
            cursor: "pointer",
            font: "inherit",
          }}
        >
          {addLabel}
        </button>
      }
    />
  );
}

/** The pinned create row at index 0 of a non-empty panel. */
export function CreateRow({
  title,
  selected,
  height,
  tabIndex,
  onActivate,
}: {
  title: string;
  selected: boolean;
  height: 56 | 60;
  tabIndex: number;
  onActivate(): void;
}): ReactElement {
  return (
    <div
      role="option"
      aria-selected={selected}
      data-ui-create-row
      data-ui-row-key="new"
      data-ui-selected={selected ? "true" : "false"}
      tabIndex={tabIndex}
      onClick={onActivate}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 6,
        height,
        minHeight: height,
        minWidth: 0,
        paddingInline: "var(--ui-space-2)",
        borderInlineStartWidth: 2,
        borderInlineStartStyle: "solid",
        borderInlineStartColor: selected ? "var(--ui-accent)" : "transparent",
        background: selected ? "var(--ui-accent-soft)" : "transparent",
        cursor: "pointer",
      }}
    >
      <IconPlus size={14} aria-hidden style={{ color: "var(--ui-accent)" }} />
      <Text size="sm" fw={selected ? 600 : 500} truncate>
        {title}
      </Text>
    </div>
  );
}

