// The collection list pane (ui-editor-shell.md 6). It owns the pane's only
// scroll element, the header (search / filters / sort / add / count), the list
// semantics, and the bottom bulk slot. It owns no data: rows arrive filtered and
// the selection arrives as a typed key.
//
// Virtualization is `@tanstack/react-virtual`, only above 50 rows, with a fixed
// row height (a collection's rows never vary). The search box keeps the typed
// text locally and commits through Mantine's `useDebouncedValue`, so the
// `onQueryChange` prop stays the wire format and is never debounced away.
//
// The search input carries `data-collection-search`: it is the one workspace
// search a page may have, and a detail pane never renders a second one.

import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, ReactElement, ReactNode } from "react";
import {
  ActionIcon,
  Chip,
  Group,
  Menu,
  Skeleton,
  Text,
  TextInput,
  Tooltip,
} from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import {
  IconCheck,
  IconFilter,
  IconPlus,
  IconSearch,
  IconSortAscending,
} from "@tabler/icons-react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { EmptyStateBlock, ErrorBlock } from "../panels/state-blocks";
import { CollectionRow } from "./collection-row";
import type { CollectionRowAction, CollectionRowHeight } from "./collection-row";
import { CollectionWorkspaceBulkContext } from "./collection-workspace";
import { isSelected, parseSelectionKey, selectionKey } from "./selection";
import type { CollectionSelection } from "./selection";

/** Rows above this count are virtualized; at or below it they render plainly. */
export const VIRTUALIZE_THRESHOLD = 50;
export const VIRTUAL_OVERSCAN = 6;
export const QUERY_DEBOUNCE_MS = 150;
export const SKELETON_ROWS = 6;
/** At most this many filter chips render inline; the rest live in a menu. */
export const FILTER_CHIP_LIMIT = 3;

export interface CollectionRowData {
  id: string;
  title: string;
  meta?: string;
  badges?: string[];
  actions?: CollectionRowAction[];
}

export interface FilterChip {
  id: string;
  label: string;
  count?: number;
  /** The list is stateless about filters; `onFiltersChange` carries the ids. */
  active?: boolean;
}

export interface SortOption {
  id: string;
  label: string;
}

export interface CollectionListProps {
  kind: string;
  rows: readonly CollectionRowData[];
  selection: CollectionSelection;
  rowHeight: CollectionRowHeight;
  query: string;
  onQueryChange(query: string): void;
  filters?: FilterChip[];
  onFiltersChange?(activeIds: string[]): void;
  sort?: SortOption[];
  sortId?: string;
  onSortChange?(id: string): void;
  totalCount: number;
  onAdd?(): void;
  onSelect(key: string): void;
  onActivate?(key: string): void;
  empty?: ReactNode;
  loading?: boolean;
  error?: { message: string; onRetry(): void } | null;
  bulk?: ReactNode;
}

/**
 * Locally typed text -> debounced `onQueryChange`. `useDebouncedValue` owns the
 * timer; this hook only decides when the settled value becomes a commit. An
 * external query change (Clear filters, a parent reset) syncs the box; a commit
 * echoes back as the same value and is a no-op, so typing is never clobbered.
 */
export function useDebouncedQuery(
  query: string,
  onQueryChange: (query: string) => void,
  delay = QUERY_DEBOUNCE_MS,
): { searchText: string; onSearchChange(next: string): void } {
  const [searchText, setSearchText] = useState(query);
  const [settled] = useDebouncedValue(searchText, delay);
  const committed = useRef(query);
  const callback = useRef(onQueryChange);

  useEffect(() => {
    callback.current = onQueryChange;
  }, [onQueryChange]);

  useEffect(() => {
    if (settled === committed.current) return;
    committed.current = settled;
    callback.current(settled);
  }, [settled]);

  useEffect(() => {
    if (query === committed.current) return;
    committed.current = query;
    setSearchText(query);
  }, [query]);

  const onSearchChange = useCallback((next: string): void => {
    setSearchText(next);
  }, []);

  return { searchText, onSearchChange };
}

const HEADER_STYLE: CSSProperties = {
  flex: "0 0 auto",
  minWidth: 0,
  minHeight: 40,
  borderBottom: "1px solid var(--ui-border)",
  paddingInline: "var(--ui-space-2)",
};

const SCROLL_STYLE: CSSProperties = {
  flex: "1 1 auto",
  minHeight: 0,
  minWidth: 0,
  overflowY: "auto",
  overflowX: "hidden",
};

const BULK_STYLE: CSSProperties = {
  flex: "0 0 auto",
  borderTop: "1px solid var(--ui-border)",
};

const LINK_BUTTON_STYLE: CSSProperties = {
  border: "none",
  background: "transparent",
  color: "var(--ui-accent)",
  cursor: "pointer",
  font: "inherit",
};

const EMPTY_FILTERS: FilterChip[] = [];

export function CollectionList(props: CollectionListProps): ReactElement {
  const {
    kind,
    rows,
    selection,
    rowHeight,
    query,
    onQueryChange,
    filters,
    onFiltersChange,
    sort,
    sortId,
    onSortChange,
    totalCount,
    onAdd,
    onSelect,
    onActivate,
    empty,
    loading = false,
    error = null,
    bulk,
  } = props;

  const workspaceBulk = useContext(CollectionWorkspaceBulkContext);
  const { searchText, onSearchChange } = useDebouncedQuery(query, onQueryChange);

  const filterList = filters ?? EMPTY_FILTERS;
  const inlineChips = filterList.slice(0, FILTER_CHIP_LIMIT);
  const overflowChips = filterList.slice(FILTER_CHIP_LIMIT);
  const activeIds = useMemo(
    () => filterList.filter((chip) => chip.active === true).map((chip) => chip.id),
    [filterList],
  );

  const toggleFilter = (id: string): void => {
    if (!onFiltersChange) return;
    onFiltersChange(
      activeIds.includes(id) ? activeIds.filter((entry) => entry !== id) : [...activeIds, id],
    );
  };

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const listboxRef = useRef<HTMLDivElement | null>(null);

  const shouldVirtualize = rows.length > VIRTUALIZE_THRESHOLD && !loading && error === null;
  const virtualizer = useVirtualizer({
    count: shouldVirtualize ? rows.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: VIRTUAL_OVERSCAN,
    getItemKey: (index) => rows[index]?.id ?? index,
    enabled: shouldVirtualize,
  });

  // A query/filter/sort change rebases the scroll math: tanstack has no
  // `resetKey`, `measure()` is its reset. Filter ids are sorted so their order
  // in the header cannot churn the key.
  const resetKey = `${query}\u0000${[...activeIds].sort().join(",")}\u0000${sortId ?? ""}`;

  useEffect(() => {
    if (!shouldVirtualize) return;
    virtualizer.measure();
  }, [resetKey, shouldVirtualize, virtualizer]);

  const selectedId = useMemo(() => {
    if (selection === null) return null;
    const parsed = parseSelectionKey(selection);
    return parsed !== null && parsed.kind === kind ? parsed.id : null;
  }, [selection, kind]);

  const focusRow = (id: string): void => {
    const host = listboxRef.current;
    if (host === null) return;
    const node = Array.from(host.querySelectorAll<HTMLElement>("[data-ui-row-key]")).find(
      (candidate) => candidate.dataset.uiRowKey === id,
    );
    if (node) {
      node.focus();
      return;
    }
    // A virtualized target outside the window: scroll it in and keep the
    // listbox focused; the row is not mounted to receive focus.
    const index = rows.findIndex((row) => row.id === id);
    if (shouldVirtualize && index >= 0) virtualizer.scrollToIndex(index);
    host.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (rows.length === 0) return;
    const index = selectedId === null ? -1 : rows.findIndex((row) => row.id === selectedId);
    let next = index;
    switch (event.key) {
      case "ArrowDown":
        next = index < 0 ? 0 : Math.min(rows.length - 1, index + 1);
        break;
      case "ArrowUp":
        next = index < 0 ? rows.length - 1 : Math.max(0, index - 1);
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = rows.length - 1;
        break;
      case "Enter":
        if (selection !== null) {
          event.preventDefault();
          onActivate?.(selection);
        }
        return;
      default:
        return;
    }
    event.preventDefault();
    const row = rows[next];
    if (row === undefined) return;
    if (row.id !== selectedId) onSelect(selectionKey(kind, row.id));
    focusRow(row.id);
  };

  const rowTabIndex = (id: string): number =>
    selectedId === null ? (rows[0]?.id === id ? 0 : -1) : selectedId === id ? 0 : -1;

  const renderRow = (row: CollectionRowData): ReactElement => (
    <CollectionRow
      key={row.id}
      id={row.id}
      title={row.title}
      {...(row.meta === undefined ? {} : { meta: row.meta })}
      {...(row.badges === undefined ? {} : { badges: row.badges })}
      {...(row.actions === undefined ? {} : { actions: row.actions })}
      selected={isSelected(selection, kind, row.id)}
      rowHeight={rowHeight}
      tabIndex={rowTabIndex(row.id)}
      onActivate={() => {
        onSelect(selectionKey(kind, row.id));
        onActivate?.(selectionKey(kind, row.id));
      }}
    />
  );

  const filterActive = query.trim() !== "" || activeIds.length > 0;
  const clearFilters = (): void => {
    onQueryChange("");
    onFiltersChange?.([]);
  };

  let body: ReactNode;
  if (loading) {
    body = (
      <div
        data-ui-state="loading"
        aria-busy="true"
        aria-label={`Loading ${kind}`}
        style={{
          display: "flex",
          flexDirection: "column",
          gap: "var(--ui-space-1)",
          padding: "var(--ui-space-1)",
        }}
      >
        {Array.from({ length: SKELETON_ROWS }, (_, index) => (
          <Skeleton
            key={index}
            data-collection-skeleton-row
            height={rowHeight}
            radius="sm"
            style={{ height: rowHeight, minHeight: rowHeight }}
          />
        ))}
      </div>
    );
  } else if (error !== null) {
    body = (
      <div style={{ padding: "var(--ui-space-2)" }}>
        <ErrorBlock title={`Could not load ${kind}`} message={error.message} retry={error.onRetry} />
      </div>
    );
  } else if (rows.length === 0) {
    body =
      empty !== undefined ? (
        <div data-ui-collection-empty>{empty}</div>
      ) : filterActive ? (
        <EmptyStateBlock
          icon={<IconSearch size={28} />}
          title="No matches"
          description="Adjust the search or the filters."
          action={
            <button
              type="button"
              data-collection-clear-filters
              onClick={clearFilters}
              style={LINK_BUTTON_STYLE}
            >
              Clear filters
            </button>
          }
        />
      ) : (
        <EmptyStateBlock
          icon={<IconFilter size={28} />}
          title={`No ${kind} yet`}
          action={
            onAdd === undefined ? undefined : (
              <button
                type="button"
                data-collection-empty-add
                onClick={onAdd}
                style={LINK_BUTTON_STYLE}
              >
                Add
              </button>
            )
          }
        />
      );
  } else if (shouldVirtualize) {
    body = (
      <div
        ref={listboxRef}
        role="listbox"
        tabIndex={-1}
        aria-label={kind}
        data-collection-virtual
        style={{ position: "relative", height: virtualizer.getTotalSize(), width: "100%" }}
        onKeyDown={onKeyDown}
      >
        {virtualizer.getVirtualItems().map((item) => {
          const row = rows[item.index];
          if (row === undefined) return null;
          return (
            <div
              key={row.id}
              data-collection-virtual-row
              style={{
                position: "absolute",
                insetInline: 0,
                top: 0,
                height: item.size,
                transform: `translateY(${item.start}px)`,
              }}
            >
              {renderRow(row)}
            </div>
          );
        })}
      </div>
    );
  } else {
    body = (
      <div
        ref={listboxRef}
        role="listbox"
        tabIndex={-1}
        aria-label={kind}
        data-collection-rows
        onKeyDown={onKeyDown}
      >
        {rows.map(renderRow)}
      </div>
    );
  }

  return (
    <div
      data-ui-collection-list
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        minWidth: 0,
      }}
    >
      <Group data-collection-list-header gap="xs" wrap="nowrap" style={HEADER_STYLE} align="center">
        <TextInput
          aria-label={`Search ${kind}`}
          data-collection-search
          placeholder="Search"
          size="xs"
          value={searchText}
          onChange={(event) => onSearchChange(event.currentTarget.value)}
          leftSection={<IconSearch size={14} aria-hidden />}
          style={{ flex: "1 1 auto", minWidth: 0 }}
          styles={{ input: { minWidth: 0 } }}
        />
        {inlineChips.map((chip) => (
          <span
            key={chip.id}
            data-collection-filter={chip.id}
            data-collection-filter-active={chip.active === true ? "true" : "false"}
          >
            <Chip
              size="xs"
              checked={chip.active === true}
              onChange={() => toggleFilter(chip.id)}
              disabled={onFiltersChange === undefined}
            >
              {chip.count === undefined ? chip.label : `${chip.label} (${chip.count})`}
            </Chip>
          </span>
        ))}
        {overflowChips.length > 0 ? (
          <Menu withinPortal position="bottom-end" shadow="md">
            <Menu.Target>
              <ActionIcon
                aria-label="More filters"
                variant="subtle"
                size="sm"
                data-collection-filter-overflow
              >
                <IconFilter size={16} aria-hidden />
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              {overflowChips.map((chip) => (
                <Menu.Item
                  key={chip.id}
                  onClick={() => toggleFilter(chip.id)}
                  leftSection={
                    chip.active === true ? (
                      <IconCheck size={14} aria-hidden />
                    ) : (
                      <span style={{ width: 14 }} />
                    )
                  }
                >
                  {chip.label}
                </Menu.Item>
              ))}
            </Menu.Dropdown>
          </Menu>
        ) : null}
        {sort !== undefined && sort.length > 0 && onSortChange !== undefined ? (
          <Menu withinPortal position="bottom-end" shadow="md">
            <Menu.Target>
              <ActionIcon aria-label="Sort" variant="subtle" size="sm" data-collection-sort>
                <IconSortAscending size={16} aria-hidden />
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              {sort.map((option) => (
                <Menu.Item
                  key={option.id}
                  onClick={() => onSortChange(option.id)}
                  leftSection={
                    option.id === sortId ? (
                      <IconCheck size={14} aria-hidden />
                    ) : (
                      <span style={{ width: 14 }} />
                    )
                  }
                >
                  {option.label}
                </Menu.Item>
              ))}
            </Menu.Dropdown>
          </Menu>
        ) : null}
        {onAdd === undefined ? null : (
          <Tooltip label={`Add ${kind}`}>
            <ActionIcon
              aria-label={`Add ${kind}`}
              variant="subtle"
              size="sm"
              onClick={onAdd}
              data-collection-add
            >
              <IconPlus size={16} aria-hidden />
            </ActionIcon>
          </Tooltip>
        )}
        <Text size="xs" c="dimmed" data-collection-count style={{ whiteSpace: "nowrap" }}>
          {`${rows.length} of ${totalCount}`}
        </Text>
      </Group>

      <div ref={scrollRef} data-collection-scroll style={SCROLL_STYLE}>
        {body}
      </div>

      {bulk !== undefined && bulk !== null && workspaceBulk?.bulkActive !== true ? (
        <div data-ui-collection-bulk style={BULK_STYLE}>
          {bulk}
        </div>
      ) : null}
    </div>
  );
}
