// Universe Lorebook tab (ui-collections-guided.md 6.5/6.7). The card's own
// two-pane map owned by the card draft; it is not the book workspace store and
// never writes `/lorebook/entry`.

import type { ReactElement } from "react";
import { Group, Stack, Text } from "@mantine/core";
import type { UniverseCard } from "../../../../api/entities";
import type { DraftController } from "../../../../editor/draft-controller";
import { ChangeMarker, useFieldChanged } from "../../../shared/change-marker";
import { useGuidedMark } from "../../../../guided/origin";
import { LorebookMapEditor } from "../lorebook-editor";

/** Everything the Lorebook tab binds. */
export interface LorebookSectionProps {
  value: UniverseCard;
  patch(patch: Partial<UniverseCard>): void;
  draft: DraftController;
  channelId: string;
  surfaceId: string;
  disabled?: boolean;
}

/** Card-owned lorebook entries (saved with the universe). */
export function LorebookSection({
  value,
  patch,
  draft,
  channelId,
  surfaceId,
  disabled = false,
}: LorebookSectionProps): ReactElement {
  const changed = useFieldChanged(draft, channelId, "lorebook");
  const guided = useGuidedMark(surfaceId, `${channelId}.lorebook`);
  return (
    <Stack gap="sm">
      <Group gap="xs" wrap="nowrap">
        <Text size="sm" fw={600} style={{ flex: "1 1 auto" }}>
          Lorebook
        </Text>
        <ChangeMarker changed={changed} guided={guided} />
      </Group>
      <Text size="xs" c="dimmed">
        Entries live on the card and are applied when the universe is saved.
      </Text>
      <LorebookMapEditor
        entries={value.lorebook ?? {}}
        onChange={(next) => patch({ lorebook: next })}
        idPrefix={`${channelId}:lorebook`}
        disabled={disabled}
      />
    </Stack>
  );
}
