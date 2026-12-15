// One attached lorebook row in the Lore rail (ui-remaining-surfaces.md 9.2,
// Phase 2 P5.2b). Read-only apart from selecting the row (preview) and detaching;
// there is no enable toggle, no entry edit, and no drag, because the ref array
// carries none of those and the rail must not become a second editor.
//
// A stale ref (`book === undefined`) still renders and can be detached: the
// stored name is the only identity the chat has for it.

import type { CSSProperties, ReactElement } from "react";
import { ActionIcon, Badge, Group, Stack, Text } from "@mantine/core";
import { IconBook, IconX } from "@tabler/icons-react";
import type { AttachedBookRow } from "./lore-queries";

export interface AttachmentRowProps {
  row: AttachedBookRow;
  selected: boolean;
  busy: boolean;
  onSelect(): void;
  onDetach(): void;
}

const ROW_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "var(--ui-space-2)",
  minWidth: 0,
  padding: "6px 8px",
  borderInlineStartWidth: 2,
  borderInlineStartStyle: "solid",
  cursor: "pointer",
};

export function AttachmentRow({
  row,
  selected,
  busy,
  onSelect,
  onDetach,
}: AttachmentRowProps): ReactElement {
  return (
    <div
      role="option"
      aria-selected={selected}
      tabIndex={selected ? 0 : -1}
      data-ui-lore-row={row.name}
      data-ui-selected={selected ? "true" : "false"}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        onSelect();
      }}
      style={{
        ...ROW_STYLE,
        borderInlineStartColor: selected ? "var(--ui-accent)" : "transparent",
        background: selected ? "var(--ui-accent-soft)" : "transparent",
      }}
    >
      <IconBook size={16} aria-hidden />
      <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
        <Text size="sm" fw={selected ? 600 : 500} truncate>
          {row.label}
        </Text>
        <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
          <Text size="xs" c="dimmed" truncate data-ui-lore-count>
            {row.count} {row.count === 1 ? "entry" : "entries"}
          </Text>
          {row.book === undefined ? (
            <Badge size="xs" variant="light" color="yellow" data-ui-lore-missing="true">
              not in library
            </Badge>
          ) : null}
        </Group>
      </Stack>
      <ActionIcon
        size="sm"
        variant="subtle"
        aria-label={`Detach ${row.label}`}
        disabled={busy}
        data-ui-lore-detach={row.name}
        onClick={(event) => {
          event.stopPropagation();
          onDetach();
        }}
      >
        <IconX size={12} aria-hidden />
      </ActionIcon>
    </div>
  );
}
