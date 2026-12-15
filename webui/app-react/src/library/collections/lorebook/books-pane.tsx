// The books pane (ui-collections-guided.md 6.5). One header (type chips, search,
// sort, add, count), the chat attachment strip when a chat context exists, and
// one scrolling row list. The pane owns no data and no writer: every row
// activates `view.onSelectBook` and every header control calls a view callback.

import type { CSSProperties, ReactElement } from "react";
import { Badge, Button, Group, Text } from "@mantine/core";
import { IconBook } from "@tabler/icons-react";
import type { LorebookType } from "../../../api/entities";
import { EmptyStateBlock, ErrorBlock, SkeletonBlock } from "../../../panels/state-blocks";
import { LorebookAttachments } from "./attachments";
import { BOOK_SORTS, bookTypeChips } from "./rows";
import type { BookRowView } from "./rows";
import { PaneHeader, PaneList } from "./workspace";
import type { LorebookView } from "./workspace";

/** The books pane's view and compact flag. */
export interface BooksPaneProps {
  view: LorebookView;
  compact: boolean;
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
  gap: "var(--ui-space-2)",
  height: 56,
  minHeight: 56,
  minWidth: 0,
  paddingInline: "var(--ui-space-2)",
  borderInlineStartWidth: 2,
  borderInlineStartStyle: "solid",
  cursor: "pointer",
};

/** One chip row's type: `all` clears the type filter. */
export function typeFromChips(ids: readonly string[]): LorebookType | null {
  const last = ids[ids.length - 1];
  return last === "chat" || last === "universe" || last === "user" ? last : null;
}

/** One book row: display name, entry count, type and `attached` badges. */
export function BookRow({
  row,
  selected,
  tabIndex,
  onActivate,
}: {
  row: BookRowView;
  selected: boolean;
  tabIndex: number;
  onActivate(): void;
}): ReactElement {
  return (
    <div
      role="option"
      aria-selected={selected}
      data-ui-lorebook-book-row
      data-ui-row-key={row.key}
      data-ui-selected={selected ? "true" : "false"}
      tabIndex={tabIndex}
      onClick={onActivate}
      style={{
        ...ROW_STYLE,
        borderInlineStartColor: selected ? "var(--ui-accent)" : "transparent",
        background: selected ? "var(--ui-accent-soft)" : "transparent",
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", minWidth: 0, flex: "1 1 auto" }}>
        <Text size="sm" fw={selected ? 600 : 500} truncate>
          {row.title}
        </Text>
        <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
          <Text size="xs" c="dimmed" truncate data-ui-lorebook-book-meta>
            {row.meta}
          </Text>
          {row.badges.map((badge) => (
            <Badge key={badge} size="xs" variant="light" data-ui-lorebook-book-badge>
              {badge}
            </Badge>
          ))}
        </Group>
      </div>
    </div>
  );
}

/** The books list: rows, header, and the chat attachment strip. */
export function BooksPane({ view }: BooksPaneProps): ReactElement {
  const chips = bookTypeChips(view.books).map((chip) => ({
    ...chip,
    active: chip.id === "all" ? view.bookType === null : view.bookType === chip.id,
  }));

  const ids = view.bookRows.map((row) => row.key);
  const selectedKey = view.book === null ? null : view.book.key;
  const filtered = view.bookQuery.trim() !== "" || view.bookType !== null;

  let body: ReactElement;
  if (view.booksLoading) {
    body = <SkeletonBlock variant="rows" label="Loading lorebooks" />;
  } else if (view.booksError !== null) {
    body = (
      <div style={{ padding: "var(--ui-space-2)" }}>
        <ErrorBlock
          title="Could not load lorebooks"
          message={view.booksError}
          retry={view.onReloadBooks}
        />
      </div>
    );
  } else if (view.bookRows.length === 0) {
    body = (
      <div data-ui-lorebook-books-empty>
        <EmptyStateBlock
          icon={<IconBook size={28} />}
          title={filtered ? "No books match" : "No books yet"}
          description={filtered ? "Adjust the search or the type filter." : undefined}
          action={
            filtered ? (
              <Button
                size="compact-sm"
                variant="subtle"
                onClick={() => {
                  view.onBookQuery("");
                  view.onBookType(null);
                }}
                data-ui-lorebook-books-clear
              >
                Clear filters
              </Button>
            ) : (
              <Button
                size="compact-sm"
                variant="light"
                onClick={view.onCreateBook}
                data-ui-lorebook-books-empty-add
              >
                New book
              </Button>
            )
          }
          minHeight={140}
        />
      </div>
    );
  } else {
    body = (
      <PaneList label="lorebooks" ids={ids} selectedId={selectedKey} onSelect={view.onSelectBook}>
        {view.bookRows.map((row) => (
          <BookRow
            key={row.key}
            row={row}
            selected={row.key === selectedKey}
            tabIndex={row.key === selectedKey ? 0 : -1}
            onActivate={() => view.onSelectBook(row.key)}
          />
        ))}
      </PaneList>
    );
  }

  return (
    <>
      <PaneHeader
        label="books"
        count={view.bookRows.length}
        query={view.bookQuery}
        onQuery={view.onBookQuery}
        placeholder="Search books"
        chips={chips}
        onChipsChange={(active) => view.onBookType(typeFromChips(active))}
        sort={BOOK_SORTS}
        sortId={view.bookSort}
        onSortChange={view.onBookSort}
        onAdd={view.onCreateBook}
        addLabel="New user book"
      />
      {view.attachments.available ? (
        <LorebookAttachments
          refs={view.attachments.refs}
          options={view.attachments.options}
          busy={view.attachments.busy}
          error={view.attachments.error}
          onAttach={view.onAttach}
          onDetach={view.onDetach}
        />
      ) : null}
      <div data-ui-lorebook-book-scroll style={SCROLL_STYLE}>
        {body}
      </div>
    </>
  );
}
