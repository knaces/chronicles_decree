// Character Extra Lore tab (ui-collections-guided.md 6.7, Lit
// `character-editor.ts` entries panel). The sheet's extra lorebook entries use
// the same two-pane card map and trigger fields; they are saved with the sheet.

import type { ReactElement } from "react";
import { Stack, Text } from "@mantine/core";
import type { Character } from "../../../../api/entities";
import { LorebookMapEditor } from "../../universes/lorebook-editor";

/** Everything the Extra Lore tab binds. */
export interface CharacterExtraLoreSectionProps {
  value: Character;
  patch(patch: Partial<Character>): void;
}

/** Optional extra lorebook entries stored on the sheet. */
export function CharacterExtraLoreSection({
  value,
  patch,
}: CharacterExtraLoreSectionProps): ReactElement {
  return (
    <Stack gap="sm">
      <Text size="xs" c="dimmed">
        Optional extra lorebook entries for greater fidelity. They use the standard trigger
        fields and are saved with the character.
      </Text>
      <LorebookMapEditor
        entries={value.entries ?? {}}
        onChange={(next) => patch({ entries: next })}
        idPrefix={`character:${value.id}:entries`}
      />
    </Stack>
  );
}
