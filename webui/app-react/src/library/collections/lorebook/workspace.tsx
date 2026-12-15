// The three-pane lorebook workspace (ui-collections-guided.md 6.5). Layout only:
// the surface owns the data, the commands, and the draft; this module owns where
// the regions sit, the one scroll owner inside each region, and the compact
// three-level switch.
//
// This is the one surface where the detail is two sibling regions: the entries
// list and the editor. Each region owns exactly one scroll element -- the books
// list, the entries list, and the editor body (`CollectionDetail`'s body) -- and
// no ancestor scrolls, so a wheel over one pane never moves another.
//
// Wide: Mantine `Splitter` with books (240-320), entries (240-320), editor flex;
// no custom drag code. Compact (< 760px container): one level at a time --
// books -> entries -> editor -- with Back at each deeper level; Back runs the
// host's selection guard before it clears the level.

import { useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, ReactElement, ReactNode, RefObject } from "react";
import {
  ActionIcon,
  Chip,
  Group,
  Menu,
  Splitter,
  Text,
  TextInput,
  Tooltip,
} from "@mantine/core";
import {
  IconArrowLeft,
  IconCheck,
  IconPlus,
  IconSearch,
  IconSortAscending,
} from "@tabler/icons-react";
import type { LorebookBook, LorebookSpec, LorebookType } from "../../../api/entities";
import { useDebouncedQuery } from "../../../collections/collection-list";
import type { FilterChip, SortOption } from "../../../collections/collection-list";
import type { BulkResult } from "../../../collections/bulk";
import { COLLECTION_CONTAINER_BREAKPOINT } from "../../../collections/collection-workspace";
import type { CollectionSelection } from "../../../collections/selection";
import type { DraftController } from "../../../editor/draft-controller";
import type { ActionRegionProps } from "../../../editor/action-region";
import { BooksPane } from "./books-pane";
import { EntriesPane } from "./entries-pane";
import { EntryEditor } from "./entry-editor";
import type { BookRowView, EntryRowView } from "./rows";

/** The lorebook level the compact layout shows; wide shows all three. */
export type LorebookLevel = "books" | "entries" | "editor";

/** The selected book plus its entry map; `null` at the books level. */
export interface SelectedBook {
  key: string;
  type: LorebookType;
  id: string;
  name: string;
  entries: Record<string, LorebookSpec>;
  badges: string[];
}

/** The chat attachment state the strip renders (absent without a chat). */
export interface LorebookAttachmentView {
  available: boolean;
  refs: string[];
  options: LorebookBook[];
  busy: boolean;
  error: string | null;
}

/** Everything the three regions render; the surface builds exactly one. */
export interface LorebookView {
  surfaceId: string;
  actions: ActionRegionProps;
  draft: DraftController;
  selection: CollectionSelection;

  books: BookRowView[];
  /** The visible rows after search/type; `books` stays the chip/count source. */
  bookRows: BookRowView[];
  booksLoading: boolean;
  booksError: string | null;
  bookQuery: string;
  bookType: LorebookType | null;
  bookSort: string;

  book: SelectedBook | null;
  entries: EntryRowView[];
  /** The visible rows after search/filters; `entries` stays the chip source. */
  entryRows: EntryRowView[];
  entriesLoading: boolean;
  entrySelection: string | null;
  entryCreate: boolean;
  /** `${surfaceId}#${selection}`; `""` when no entry channel exists. */
  entryChannelId: string;
  entryQuery: string;
  entryFilters: string[];
  entrySort: string;
  hiddenByFilter: boolean;

  attachments: LorebookAttachmentView;

  onBookQuery(query: string): void;
  onBookType(type: LorebookType | null): void;
  onBookSort(id: string): void;
  onEntryQuery(query: string): void;
  onEntryFilters(ids: string[]): void;
  onEntrySort(id: string): void;
  onSelectBook(key: string): void;
  onSelectEntry(name: string): void;
  onBackToBooks(): void;
  onBackToEntries(): void;
  onCreateBook(): void;
  onCreateEntry(): void;
  onReloadBooks(): void;
  onReloadBook(): void;
  onAttach(name: string): void;
  onDetach(name: string): void;

  /** The open entry's switch edits the draft; any other row is a command. */
  onToggleEntry(name: string, enabled: boolean): void;
  onBulkFlip(
    names: readonly string[],
    enabled: boolean,
    onProgress?: (done: number, total: number) => void,
  ): Promise<BulkResult>;
  onDuplicateEntry(name: string): void;
  onDeleteEntry(name: string): void;
  onExportBook(): void;
  onClearBook(): void;
}

const REGION_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  minHeight: 0,
  minWidth: 0,
  height: "100%",
  overflow: "hidden",
};

const ROOT_STYLE: CSSProperties = {
  display: "flex",
  height: "100%",
  minHeight: 0,
  minWidth: 0,
  overflow: "hidden",
};

const PANE_STYLE: CSSProperties = { overflow: "hidden" };

/** Rounds one pane width into the documented 240-320 bands. */
export function clampPaneWidth(width: number): number {
  return Math.min(320, Math.max(240, Math.round(width)));
}

/** True below the collection container breakpoint; 0 (unmeasured) is wide. */
export function isCompactWidth(width: number): boolean {
  return width > 0 && width < COLLECTION_CONTAINER_BREAKPOINT;
}

/** The workspace's own width, so a window-hosted page switches like a page. */
function useContainerWidth(ref: RefObject<HTMLDivElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    setWidth(element.clientWidth);
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/** The shared header's one-pane control set. */
export interface PaneHeaderProps {
  label: string;
  count: number;
  query: string;
  onQuery(query: string): void;
  placeholder: string;
  chips?: readonly FilterChip[];
  onChipsChange?(ids: string[]): void;
  sort?: readonly SortOption[];
  sortId?: string;
  onSortChange?(id: string): void;
  onAdd?(): void;
  addLabel?: string;
  /** A leading control (a compact Back); rendered before the search box. */
  leading?: ReactNode;
  /** A trailing node (book token total) rendered next to the count. */
  extra?: ReactNode;
}

/**
 * The one pane header for both lists: search (150ms), chips, sort, add, count.
 * Two rows because a 240-320px pane cannot hold them on one line; the search
 * row never wraps and the chip row scrolls horizontally.
 */
export function PaneHeader({
  label,
  count,
  query,
  onQuery,
  placeholder,
  chips = [],
  onChipsChange,
  sort = [],
  sortId,
  onSortChange,
  onAdd,
  addLabel,
  leading,
  extra,
}: PaneHeaderProps): ReactElement {
  const { searchText, onSearchChange } = useDebouncedQuery(query, onQuery);
  const activeIds = chips.filter((chip) => chip.active === true).map((chip) => chip.id);
  const toggle = (id: string): void => {
    if (!onChipsChange) return;
    onChipsChange(
      activeIds.includes(id) ? activeIds.filter((entry) => entry !== id) : [...activeIds, id],
    );
  };

  return (
    <div
      data-ui-lorebook-pane-header
      style={{
        flex: "0 0 auto",
        minWidth: 0,
        borderBottom: "1px solid var(--ui-border)",
        padding: "4px var(--ui-space-2)",
        display: "flex",
        flexDirection: "column",
        gap: 4,
      }}
    >
      <Group gap={4} wrap="nowrap" style={{ minWidth: 0 }}>
        {leading ?? null}
        <TextInput
          aria-label={`Search ${label}`}
          placeholder={placeholder}
          size="xs"
          value={searchText}
          onChange={(event) => onSearchChange(event.currentTarget.value)}
          leftSection={<IconSearch size={12} aria-hidden />}
          style={{ flex: "1 1 auto", minWidth: 0 }}
          data-ui-lorebook-search
        />
        {onSortChange !== undefined && sort.length > 0 ? (
          <Menu withinPortal position="bottom-end" shadow="md">
            <Menu.Target>
              <ActionIcon aria-label="Sort" variant="subtle" size="sm" data-ui-lorebook-sort>
                <IconSortAscending size={14} aria-hidden />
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
          <Tooltip label={addLabel ?? `Add ${label}`}>
            <ActionIcon
              aria-label={addLabel ?? `Add ${label}`}
              variant="subtle"
              size="sm"
              onClick={onAdd}
              data-ui-lorebook-add
            >
              <IconPlus size={14} aria-hidden />
            </ActionIcon>
          </Tooltip>
        )}
      </Group>
      <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
        <Group gap={4} wrap="nowrap" style={{ flex: "1 1 auto", minWidth: 0, overflowX: "auto" }}>
          {chips.map((chip) => (
            <Chip
              key={chip.id}
              size="xs"
              checked={chip.active === true}
              disabled={onChipsChange === undefined}
              onChange={() => toggle(chip.id)}
              data-ui-lorebook-chip={chip.id}
            >
              {chip.count === undefined ? chip.label : `${chip.label} (${chip.count})`}
            </Chip>
          ))}
        </Group>
        {extra ?? null}
        <Text size="xs" c="dimmed" data-ui-lorebook-count style={{ whiteSpace: "nowrap" }}>
          {String(count)}
        </Text>
      </Group>
    </div>
  );
}

/** One listbox's ids, roving selection, and row content. */
export interface PaneListProps {
  label: string;
  ids: readonly string[];
  selectedId: string | null;
  onSelect(id: string): void;
  children: ReactNode;
}

/**
 * The one listbox for both panes: Up/Down/Home/End move the selection by row id;
 * the list itself is not a tab stop and rows carry the roving tab index.
 */
export function PaneList({
  label,
  ids,
  selectedId,
  onSelect,
  children,
}: PaneListProps): ReactElement {
  const ref = useRef<HTMLDivElement | null>(null);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (ids.length === 0) return;
    const index = selectedId === null ? -1 : ids.indexOf(selectedId);
    let next = index;
    switch (event.key) {
      case "ArrowDown":
        next = index < 0 ? 0 : Math.min(ids.length - 1, index + 1);
        break;
      case "ArrowUp":
        next = index < 0 ? ids.length - 1 : Math.max(0, index - 1);
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = ids.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const id = ids[next];
    if (id !== undefined && id !== selectedId) {
      onSelect(id);
      const host = ref.current;
      const node = Array.from(host?.querySelectorAll<HTMLElement>("[data-ui-row-key]") ?? []).find(
        (candidate) => candidate.dataset.uiRowKey === id,
      );
      node?.focus();
    }
  };
  return (
    <div
      ref={ref}
      role="listbox"
      aria-label={label}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      data-ui-lorebook-rows
      style={{ minWidth: 0 }}
    >
      {children}
    </div>
  );
}

/** The view plus an optional forced compact layout (tests and narrow hosts). */
export interface LorebookWorkspaceProps {
  view: LorebookView;
  /** Forces one level per region without waiting for a narrow container. */
  compact?: boolean;
}

/** The books / entries / editor shell, wide (splitter) or compact (levels). */
export function LorebookWorkspace({ view, compact }: LorebookWorkspaceProps): ReactElement {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const measured = useContainerWidth(rootRef);
  const narrow = compact === true || isCompactWidth(measured);
  const level: LorebookLevel =
    view.book === null ? "books" : view.entrySelection === null ? "entries" : "editor";

  const books = (
    <div data-ui-lorebook-region="books" style={REGION_STYLE}>
      <BooksPane view={view} compact={narrow} />
    </div>
  );
  const entries = (
    <div data-ui-lorebook-region="entries" style={REGION_STYLE}>
      <EntriesPane view={view} compact={narrow} />
    </div>
  );
  const editor = (
    <div data-ui-lorebook-region="editor" style={REGION_STYLE}>
      <EntryEditor view={view} compact={narrow} />
    </div>
  );

  if (narrow) {
    return (
      <div ref={rootRef} data-ui-lorebook data-ui-lorebook-compact style={ROOT_STYLE}>
        <div data-ui-lorebook-level={level} style={{ flex: "1 1 auto", minWidth: 0, minHeight: 0 }}>
          {level === "books" ? books : level === "entries" ? entries : editor}
        </div>
      </div>
    );
  }

  const handle = (index: number): { "aria-label": string; "data-ui-lorebook-handle": string } => ({
    "aria-label": index === 0 ? "Resize books pane" : "Resize entries pane",
    "data-ui-lorebook-handle": "",
  });

  return (
    <div ref={rootRef} data-ui-lorebook style={ROOT_STYLE}>
      <Splitter
        lineSize={1}
        withHandle={false}
        style={{ flex: "1 1 auto", minWidth: 0, minHeight: 0, overflow: "hidden" }}
        getHandleProps={handle}
      >
        <Splitter.Pane
          data-ui-lorebook-pane="books"
          defaultSize={`${clampPaneWidth(260)}px`}
          min="240px"
          max="320px"
          style={PANE_STYLE}
        >
          {books}
        </Splitter.Pane>
        <Splitter.Pane
          data-ui-lorebook-pane="entries"
          defaultSize={`${clampPaneWidth(260)}px`}
          min="240px"
          max="320px"
          style={PANE_STYLE}
        >
          {entries}
        </Splitter.Pane>
        <Splitter.Pane data-ui-lorebook-pane="editor" defaultSize="100%" style={PANE_STYLE}>
          {editor}
        </Splitter.Pane>
      </Splitter>
    </div>
  );
}

/** The compact Back control one level up; the editor uses the detail's own Back. */
export function LevelBack({
  label,
  onClick,
}: {
  label: string;
  onClick(): void;
}): ReactElement {
  return (
    <Tooltip label={label}>
      <ActionIcon
        aria-label={label}
        variant="subtle"
        size="sm"
        onClick={onClick}
        data-ui-lorebook-back
      >
        <IconArrowLeft size={14} aria-hidden />
      </ActionIcon>
    </Tooltip>
  );
}
