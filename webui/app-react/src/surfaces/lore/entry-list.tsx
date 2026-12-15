// Read-only entry preview for one attached book (ui-remaining-surfaces.md 9.2,
// Phase 2 P5.2b). The rail shows the first `PREVIEW_ENTRIES` names and one-line
// descriptions and hands the full editor to the lorebook surface through one
// "Open book" action. There is no edit control, enable toggle, or drag here.
//
// A book with no authored entries says so and still offers the window; a stale
// ref (no list row) has no entries to preview.

import type { ReactElement } from "react";
import { Button, Group, Stack, Text } from "@mantine/core";
import { PREVIEW_ENTRIES, previewEntries } from "./lore-queries";
import type { AttachedBookRow } from "./lore-queries";

export interface EntryListProps {
  row: AttachedBookRow;
  onOpenBook(): void;
}

export function EntryList({ row, onOpenBook }: EntryListProps): ReactElement {
  const entries = previewEntries(row.book);

  return (
    <Stack gap={4} data-ui-lore-preview={row.name}>
      <Group justify="space-between" gap="xs" wrap="nowrap">
        <Text size="xs" fw={600} truncate>
          {row.label}
        </Text>
        <Button size="compact-xs" variant="subtle" onClick={onOpenBook} data-ui-lore-open-book>
          Open book
        </Button>
      </Group>

      {row.book === undefined ? (
        <Text size="xs" c="dimmed" data-ui-lore-preview-empty="missing">
          This book is not in the library.
        </Text>
      ) : entries.length === 0 && row.count === 0 ? (
        <Text size="xs" c="dimmed" data-ui-lore-preview-empty="none">
          No entries in this book.
        </Text>
      ) : entries.length === 0 ? (
        <Text size="xs" c="dimmed" data-ui-lore-preview-empty="unloaded">
          Open the book to view its {row.count} {row.count === 1 ? "entry" : "entries"}.
        </Text>
      ) : (
        <>
          {entries.map((entry) => (
            <Stack key={entry.name} gap={0} data-ui-lore-entry={entry.name}>
              <Text size="xs" fw={500} truncate>
                {entry.name}
              </Text>
              {entry.excerpt === "" ? null : (
                <Text size="xs" c="dimmed" truncate>
                  {entry.excerpt}
                </Text>
              )}
            </Stack>
          ))}
          {entries.length === PREVIEW_ENTRIES ? (
            <Text size="xs" c="dimmed">
              Showing the first {PREVIEW_ENTRIES} entries.
            </Text>
          ) : null}
        </>
      )}
    </Stack>
  );
}
