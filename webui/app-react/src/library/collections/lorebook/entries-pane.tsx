// The entries pane (ui-collections-guided.md 6.5, 8.1). One header (search,
// trigger filters, sort, add, book token total, count), one row list, and the
// bulk bar. Rows are 56px and virtualized above the collection threshold.
//
// The enable switch is the one two-mode control: the open entry's switch edits
// the draft, any other row's switch is a command. Bulk enable/disable is a
// command run serially through `runBulk` (cap 100, partial failure reported,
// the rows updated locally and the book reloaded once). Bulk delete is not
// offered (8.1).
//
// The list is custom rather than `CollectionList` because a row carries an
// inline switch and a bulk checkbox, and the book/entry keys are composite
// (`book:<type>:<id>`, `entry:<bookKey>:<name>`), which the base selection
// helper does not parse. The virtualizer settings are the base's.

import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactElement } from "react";
import { Badge, Button, Checkbox, Group, Menu, Switch, Text } from "@mantine/core";
import { ActionIcon } from "@mantine/core";
import { useVirtualizer } from "@tanstack/react-virtual";
import { IconBook, IconDotsVertical, IconDownload, IconPlus, IconTrash } from "@tabler/icons-react";
import { apiJSON } from "../../../api/http";
import { BULK_CAP } from "../../../collections/bulk";
import type { BulkResult } from "../../../collections/bulk";
import { VIRTUALIZE_THRESHOLD, VIRTUAL_OVERSCAN } from "../../../collections/collection-list";
import { EmptyStateBlock, SkeletonBlock } from "../../../panels/state-blocks";
import { ENTRY_NEW, ENTRY_SORTS, entryTagChips } from "./rows";
import type { EntryRowView } from "./rows";
import { LevelBack, PaneHeader, PaneList } from "./workspace";
import type { LorebookView } from "./workspace";

const TOKEN_DEBOUNCE_MS = 320;

/** `POST /tokens` for one book's entry texts; a failure renders no total. */
function useBookTokenTotal(texts: readonly string[]): string | null {
  const [total, setTotal] = useState<number | null>(null);
  const key = texts.join("\u0000");
  useEffect(() => {
    if (key === "") {
      setTotal(0);
      return undefined;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void apiJSON<{ tokens?: unknown }>("/tokens", {
        method: "POST",
        body: { texts: [...texts] },
        signal: controller.signal,
      })
        .then((body) => {
          setTotal(typeof body.tokens === "number" ? body.tokens : null);
        })
        .catch(() => {
          setTotal(null);
        });
    }, TOKEN_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // `key` stands in for `texts`; the array is rebuilt on every render.
  }, [key]);
  return total === null ? null : `${total} tok`;
}

const SCROLL_STYLE: CSSProperties = {
  flex: "1 1 auto",
  minHeight: 0,
  minWidth: 0,
  overflowY: "auto",
  overflowX: "hidden",
};

const ROW_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 6,
  height: 56,
  minHeight: 56,
  minWidth: 0,
  paddingInline: "var(--ui-space-2)",
  borderInlineStartWidth: 2,
  borderInlineStartStyle: "solid",
  cursor: "pointer",
};

const STOP = (event: { stopPropagation(): void }): void => {
  event.stopPropagation();
};

/** The entries pane's view and compact flag. */
export interface EntriesPaneProps {
  view: LorebookView;
  compact: boolean;
}

interface BulkState {
  progress: { done: number; total: number } | null;
  result: BulkResult | null;
  running: boolean;
  /** The gate the run wrote, so "Retry failed" repeats the same command. */
  enabled: boolean;
}

/** The entries list: header, New row, rows, and the bulk bar. */
export function EntriesPane({ view, compact }: EntriesPaneProps): ReactElement {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState<BulkState>({
    progress: null,
    result: null,
    running: false,
    enabled: true,
  });
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const bookKey = view.book?.key ?? "";
  useEffect(() => {
    setSelected(new Set());
    setBulk({ progress: null, result: null, running: false, enabled: true });
  }, [bookKey]);

  const allTexts = useMemo(
    () =>
      view.entries.length === 0
        ? []
        : Object.values(view.book?.entries ?? {}).map((spec) => spec.description ?? ""),
    [view.entries, view.book],
  );
  const tokenTotal = useBookTokenTotal(allTexts);

  const chips = entryTagChips(view.entries).map((chip) => ({
    ...chip,
    active: view.entryFilters.includes(chip.id),
  }));

  const rows: Array<EntryRowView | null> = [null, ...view.entryRows];
  const ids = [ENTRY_NEW, ...view.entryRows.map((row) => row.name)];
  const selectedId = view.entrySelection;

  const shouldVirtualize =
    rows.length > VIRTUALIZE_THRESHOLD && !view.entriesLoading && view.book !== null;
  const virtualizer = useVirtualizer({
    count: shouldVirtualize ? rows.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 56,
    overscan: VIRTUAL_OVERSCAN,
    getItemKey: (index) => ids[index] ?? index,
    enabled: shouldVirtualize,
  });

  const resetKey = `${bookKey}\u0000${view.entryQuery}\u0000${[...view.entryFilters].sort().join(",")}\u0000${view.entrySort}`;
  useEffect(() => {
    if (!shouldVirtualize) return;
    virtualizer.measure();
  }, [resetKey, shouldVirtualize, virtualizer]);

  const openDirtySelected =
    view.draft.isDirty &&
    !view.entryCreate &&
    view.entrySelection !== null &&
    selected.has(view.entrySelection);
  const overCap = selected.size > BULK_CAP;
  const canRun = selected.size > 0 && !overCap && !bulk.running && !openDirtySelected;

  const run = async (names: readonly string[], enabled: boolean): Promise<void> => {
    if (names.length === 0 || bulk.running) return;
    setBulk({
      progress: { done: 0, total: names.length },
      result: null,
      running: true,
      enabled,
    });
    const result = await view.onBulkFlip(names, enabled, (done, total) =>
      setBulk({ progress: { done, total }, result: null, running: true, enabled }),
    );
    setBulk({ progress: null, result, running: false, enabled });
    setSelected(new Set());
  };

  const toggle = (name: string): void => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const renderRow = (row: EntryRowView): ReactElement => {
    const isOpen = view.entrySelection === row.name && !view.entryCreate;
    return (
      <div
        key={row.name}
        role="option"
        aria-selected={isOpen}
        data-ui-lorebook-entry-row={row.name}
        data-ui-row-key={row.name}
        data-ui-selected={isOpen ? "true" : "false"}
        tabIndex={isOpen ? 0 : -1}
        onClick={() => view.onSelectEntry(row.name)}
        style={{
          ...ROW_STYLE,
          borderInlineStartColor: isOpen ? "var(--ui-accent)" : "transparent",
          background: isOpen ? "var(--ui-accent-soft)" : "transparent",
        }}
      >
        <span onClick={STOP} data-ui-lorebook-entry-bulk>
          <Checkbox
            size="xs"
            aria-label={`Select ${row.name}`}
            checked={selected.has(row.name)}
            onChange={() => toggle(row.name)}
            data-ui-lorebook-entry-check
          />
        </span>
        <div style={{ display: "flex", flexDirection: "column", minWidth: 0, flex: "1 1 auto" }}>
          <Text size="sm" fw={isOpen ? 600 : 500} truncate>
            {row.title}
          </Text>
          <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
            <Text size="xs" c="dimmed" truncate data-ui-lorebook-entry-meta>
              {row.meta}
            </Text>
            {row.enabled ? null : (
              <Badge size="xs" variant="light" color="gray" data-ui-lorebook-entry-off>
                off
              </Badge>
            )}
            {row.badges.map((badge) => (
              <Badge key={badge} size="xs" variant="light" data-ui-lorebook-entry-badge>
                {badge}
              </Badge>
            ))}
          </Group>
        </div>
        <span onClick={STOP} data-ui-lorebook-entry-toggle>
          <Switch
            size="xs"
            aria-label={`Enable ${row.name}`}
            checked={row.enabled}
            disabled={bulk.running}
            onChange={(event) => view.onToggleEntry(row.name, event.currentTarget.checked)}
            data-ui-lorebook-entry-switch={row.name}
          />
        </span>
      </div>
    );
  };

  const newRow = (
    <div
      key={ENTRY_NEW}
      role="option"
      aria-selected={view.entryCreate}
      data-ui-lorebook-new-row
      data-ui-row-key={ENTRY_NEW}
      data-ui-selected={view.entryCreate ? "true" : "false"}
      tabIndex={view.entryCreate ? 0 : -1}
      onClick={view.onCreateEntry}
      style={{
        ...ROW_STYLE,
        borderInlineStartColor: view.entryCreate ? "var(--ui-accent)" : "transparent",
        background: view.entryCreate ? "var(--ui-accent-soft)" : "transparent",
      }}
    >
      <IconPlus size={14} aria-hidden />
      <Text size="sm" fw={view.entryCreate ? 600 : 500} truncate>
        New entry
      </Text>
    </div>
  );

  let body: ReactElement;
  if (view.book === null) {
    body = (
      <div data-ui-lorebook-entries-empty>
        <EmptyStateBlock
          icon={<IconBook size={28} />}
          title="Select a book"
          description="Entries belong to one book."
          minHeight={140}
        />
      </div>
    );
  } else if (view.entriesLoading) {
    body = <SkeletonBlock variant="rows" label="Loading entries" />;
  } else if (view.entryRows.length === 0 && view.entryQuery.trim() === "" && view.entryFilters.length === 0) {
    body = (
      <div data-ui-lorebook-entries-none>
        <EmptyStateBlock
          icon={<IconBook size={28} />}
          title="No entries in this book"
          description="Add one to start writing."
          minHeight={140}
        />
      </div>
    );
  } else if (view.entryRows.length === 0) {
    body = (
      <div data-ui-lorebook-entries-nomatch>
        <EmptyStateBlock
          icon={<IconBook size={28} />}
          title="No entries match"
          description="Adjust the search or the trigger filters."
          action={
            <Button
              size="compact-sm"
              variant="subtle"
              onClick={() => {
                view.onEntryQuery("");
                view.onEntryFilters([]);
              }}
              data-ui-lorebook-entries-clear
            >
              Clear filters
            </Button>
          }
          minHeight={140}
        />
      </div>
    );
  } else if (shouldVirtualize) {
    body = (
      <PaneList
        label="entries"
        ids={ids}
        selectedId={selectedId}
        onSelect={(id) => (id === ENTRY_NEW ? view.onCreateEntry() : view.onSelectEntry(id))}
      >
        <div
          style={{ position: "relative", height: virtualizer.getTotalSize(), width: "100%" }}
          data-ui-lorebook-virtual
        >
          {virtualizer.getVirtualItems().map((item) => {
            const row = rows[item.index];
            return (
              <div
                key={ids[item.index] ?? item.index}
                data-ui-lorebook-virtual-row
                style={{
                  position: "absolute",
                  insetInline: 0,
                  top: 0,
                  height: item.size,
                  transform: `translateY(${item.start}px)`,
                }}
              >
                {row === null ? newRow : renderRow(row)}
              </div>
            );
          })}
        </div>
      </PaneList>
    );
  } else {
    body = (
      <PaneList
        label="entries"
        ids={ids}
        selectedId={selectedId}
        onSelect={(id) => (id === ENTRY_NEW ? view.onCreateEntry() : view.onSelectEntry(id))}
      >
        {newRow}
        {view.entryRows.map(renderRow)}
      </PaneList>
    );
  }

  const failure = bulk.result;
  const failedNames = failure?.failed.map((entry) => entry.key) ?? [];
  const failureCopy =
    failure !== null && failedNames.length > 0
      ? `Updated ${failure.ok.length} of ${failure.ok.length + failedNames.length} entries. Failed: ${failedNames.join(", ")}.`
      : null;

  return (
    <>
      <PaneHeader
        label="entries"
        count={view.book === null ? 0 : view.entryRows.length}
        query={view.entryQuery}
        onQuery={view.onEntryQuery}
        placeholder="Search entries"
        chips={chips}
        onChipsChange={view.onEntryFilters}
        sort={ENTRY_SORTS}
        sortId={view.entrySort}
        onSortChange={view.onEntrySort}
        onAdd={view.book === null ? undefined : view.onCreateEntry}
        addLabel="New entry"
        leading={
          <Group gap={2} wrap="nowrap">
            {compact ? <LevelBack label="Back to books" onClick={view.onBackToBooks} /> : null}
            {view.book === null ? null : (
              <Menu withinPortal position="bottom-start" shadow="md">
                <Menu.Target>
                  <ActionIcon
                    aria-label="Book actions"
                    variant="subtle"
                    size="sm"
                    data-ui-lorebook-book-actions
                  >
                    <IconDotsVertical size={14} aria-hidden />
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  {view.book.type === "user" ? (
                    <Menu.Item
                      leftSection={<IconDownload size={14} aria-hidden />}
                      disabled={view.draft.isDirty}
                      onClick={view.onExportBook}
                      data-ui-lorebook-book-export
                    >
                      Export book
                    </Menu.Item>
                  ) : null}
                  <Menu.Item
                    color="red"
                    leftSection={<IconTrash size={14} aria-hidden />}
                    onClick={view.onClearBook}
                    data-ui-lorebook-book-clear
                  >
                    {view.book.type === "user" ? "Delete book" : "Clear book"}
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
            )}
          </Group>
        }
        extra={
          tokenTotal === null ? null : (
            <Text
              size="xs"
              c="dimmed"
              style={{ whiteSpace: "nowrap" }}
              data-ui-lorebook-token-total
            >
              {tokenTotal}
            </Text>
          )
        }
      />
      {view.hiddenByFilter ? (
        <Text size="xs" c="orange" px="xs" py={2} data-ui-lorebook-hidden>
          Selected entry hidden by filters
        </Text>
      ) : null}
      <div ref={scrollRef} data-ui-lorebook-entry-scroll style={SCROLL_STYLE}>
        {body}
      </div>
      <div
        data-ui-lorebook-bulk
        style={{
          flex: "0 0 auto",
          borderTop: "1px solid var(--ui-border)",
          padding: "4px var(--ui-space-2)",
          display: "flex",
          flexDirection: "column",
          gap: 2,
        }}
      >
        <Group gap={6} wrap="nowrap">
          <Text size="xs" c="dimmed" data-ui-lorebook-bulk-count>
            {`${selected.size} selected`}
          </Text>
          <Button
            size="compact-xs"
            variant="default"
            disabled={!canRun}
            onClick={() => void run([...selected], true)}
            data-ui-lorebook-bulk-enable
          >
            Enable
          </Button>
          <Button
            size="compact-xs"
            variant="default"
            disabled={!canRun}
            onClick={() => void run([...selected], false)}
            data-ui-lorebook-bulk-disable
          >
            Disable
          </Button>
        </Group>
        {overCap ? (
          <Text size="xs" c="orange" data-ui-lorebook-bulk-cap>
            {`Select at most ${BULK_CAP}`}
          </Text>
        ) : null}
        {openDirtySelected ? (
          <Text size="xs" c="orange" data-ui-lorebook-bulk-dirty>
            Save or discard the open entry first.
          </Text>
        ) : null}
        {bulk.progress === null ? null : (
          <Text size="xs" c="dimmed" data-ui-lorebook-bulk-progress>
            {`${bulk.progress.done} of ${bulk.progress.total}`}
          </Text>
        )}
        {failureCopy === null ? null : (
          <Group gap={6} wrap="nowrap" data-ui-lorebook-bulk-failure>
            <Text size="xs" c="red" style={{ flex: "1 1 auto", minWidth: 0 }}>
              {failureCopy}
            </Text>
            <Button
              size="compact-xs"
              variant="subtle"
              disabled={bulk.running}
              onClick={() => void run(failedNames, bulk.enabled)}
              data-ui-lorebook-bulk-retry
            >
              Retry failed
            </Button>
          </Group>
        )}
        {failure !== null && failure.capped === true ? (
          <Text size="xs" c="orange" data-ui-lorebook-bulk-cap>
            {`Select at most ${BULK_CAP}`}
          </Text>
        ) : null}
      </div>
    </>
  );
}
