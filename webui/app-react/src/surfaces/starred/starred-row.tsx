// One starred row (ui-remaining-surfaces.md 13 P5.4b row 12): name, note
// excerpt, badges, and the four row actions. `missing` rows are removable only -
// the owning entry/book is gone, so there is nothing to insert or move - and
// Insert hands the note body to the one composer seam (D-4b-1), never to the
// textarea.

import type { ReactElement } from "react";
import { ActionIcon, Badge, Button, Group, Stack, Text } from "@mantine/core";
import { IconArrowDown, IconArrowUp, IconTrash } from "@tabler/icons-react";
import type { FavoriteView } from "../../chat/data/wire";
import { entryExcerpt } from "../lore/lore-queries";

/** Row chrome only; sizes come from the surface table and theme variables. */
const ROW_STYLE = {
  display: "flex",
  alignItems: "flex-start",
  justifyContent: "space-between",
  gap: "var(--ui-space-2)",
  padding: "6px 8px",
  borderBottom: "1px solid var(--ui-border)",
  minWidth: 0,
} as const;

const TEXT_STYLE = {
  minWidth: 0,
  overflowWrap: "anywhere",
} as const;

export interface StarredRowProps {
  favorite: FavoriteView;
  /** First row: Up is disabled at the bound. */
  first: boolean;
  /** Last row: Down is disabled at the bound. */
  last: boolean;
  /** Any write in flight: every action is inert so moves cannot race. */
  busy: boolean;
  onInsert(): void;
  onUp(): void;
  onDown(): void;
  onRemove(): void;
}

export function StarredRow({
  favorite,
  first,
  last,
  busy,
  onInsert,
  onUp,
  onDown,
  onRemove,
}: StarredRowProps): ReactElement {
  const missing = favorite.missing === true;
  const excerpt = favorite.spec === undefined ? "" : entryExcerpt(favorite.spec);
  const transient = favorite.spec?.transient === true;

  return (
    <div data-ui-starred-row={String(favorite.id)} style={ROW_STYLE}>
      <Stack gap={2} style={TEXT_STYLE}>
        <Group gap={6} wrap="nowrap" style={TEXT_STYLE}>
          <Text size="sm" fw={500} truncate>
            {favorite.name}
          </Text>
          {missing ? (
            <Badge size="xs" color="red" variant="light" data-ui-starred-badge="missing">
              missing
            </Badge>
          ) : null}
          {transient ? (
            <Badge size="xs" variant="light" data-ui-starred-badge="transient">
              transient
            </Badge>
          ) : null}
        </Group>
        {missing ? (
          <Text size="xs" c="dimmed">
            The entry no longer exists in its book.
          </Text>
        ) : excerpt === "" ? null : (
          <Text size="xs" c="dimmed" data-ui-starred-excerpt="true" style={TEXT_STYLE}>
            {excerpt}
          </Text>
        )}
      </Stack>
      <Group gap={4} wrap="nowrap">
        {missing ? null : (
          <>
            <Button
              size="compact-xs"
              variant="light"
              data-ui-starred-action="insert"
              disabled={busy}
              onClick={onInsert}
            >
              Insert
            </Button>
            <ActionIcon
              size="sm"
              variant="subtle"
              aria-label={`Move ${favorite.name} up`}
              data-ui-starred-action="up"
              disabled={busy || first}
              onClick={onUp}
            >
              <IconArrowUp size={14} />
            </ActionIcon>
            <ActionIcon
              size="sm"
              variant="subtle"
              aria-label={`Move ${favorite.name} down`}
              data-ui-starred-action="down"
              disabled={busy || last}
              onClick={onDown}
            >
              <IconArrowDown size={14} />
            </ActionIcon>
          </>
        )}
        <ActionIcon
          size="sm"
          variant="subtle"
          color="red"
          aria-label={`Remove ${favorite.name} from starred`}
          data-ui-starred-action="remove"
          disabled={busy}
          onClick={onRemove}
        >
          <IconTrash size={14} />
        </ActionIcon>
      </Group>
    </div>
  );
}
