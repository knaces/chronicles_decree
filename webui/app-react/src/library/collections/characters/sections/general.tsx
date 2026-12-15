// Character General tab (ui-collections-guided.md 6.7, Lit
// `character-editor.ts` general panel). Identity fields, sharing metadata,
// party text, the persona flag, and the gallery slot. No heading: the shell and
// detail header own the title.

import type { ReactElement } from "react";
import {
  Checkbox,
  Group,
  Stack,
  TagsInput,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import type { Character } from "../../../../api/entities";
import { displayName } from "../../../../collections/identity";
import { FieldMarker } from "./markers";
import type { CharacterMarkers } from "./markers";

/** Everything the General tab binds. */
export interface CharacterGeneralSectionProps {
  value: Character;
  patch(patch: Partial<Character>): void;
  existing: boolean;
  tagOptions: readonly string[];
  markers?: CharacterMarkers;
  /** The gallery node when the sheet is persisted and the host allows images. */
  gallery?: ReactElement | null;
}

/** Identity, sharing metadata, party text, persona flag, gallery. */
export function CharacterGeneralSection({
  value,
  patch,
  existing,
  tagOptions,
  markers,
  gallery,
}: CharacterGeneralSectionProps): ReactElement {
  return (
    <Stack gap="sm">
      <Group gap="xs" wrap="nowrap" align="flex-end">
        <FieldMarker markers={markers} field="name" />
        <TextInput
          label="name"
          required
          value={existing ? displayName(value.name) : value.name}
          disabled={existing}
          style={{ flex: "1 1 auto", minWidth: 0 }}
          onChange={(event) => patch({ name: event.currentTarget.value })}
          description={
            existing
              ? "The stored identity prefix is hidden; the canonical name is never rebuilt."
              : "Display name; the server allocates the identity prefix."
          }
          data-ui-character-name
        />
      </Group>
      <Group gap="xs" wrap="nowrap" align="flex-end">
        <FieldMarker markers={markers} field="note" />
        <TextInput
          label="note"
          value={value.note ?? ""}
          style={{ flex: "1 1 auto", minWidth: 0 }}
          onChange={(event) => patch({ note: event.currentTarget.value })}
          description="Library summary; never sent to the model."
          data-ui-character-note
        />
      </Group>
      <Group gap="xs" grow align="flex-end">
        <TextInput
          label="created_by"
          value={value.created_by ?? ""}
          placeholder="creator label"
          onChange={(event) => patch({ created_by: event.currentTarget.value })}
        />
        <TextInput
          label="version"
          value={value.version ?? ""}
          placeholder="1.0"
          onChange={(event) => patch({ version: event.currentTarget.value })}
        />
      </Group>
      {existing && value.created ? (
        <Text size="xs" c="dimmed">
          created {value.created}
        </Text>
      ) : null}
      <Group gap="xs" wrap="nowrap" align="flex-end">
        <FieldMarker markers={markers} field="tags" />
        <TagsInput
          label="tags"
          value={[...(value.tags ?? [])]}
          data={[...tagOptions]}
          style={{ flex: "1 1 auto", minWidth: 0 }}
          onChange={(next) => patch({ tags: next })}
          description="Library filter labels; they never reach the prompt."
        />
      </Group>

      <Group gap="xs" wrap="nowrap" align="flex-start">
        <FieldMarker markers={markers} field="personality" />
        <Textarea
          label="party personality"
          autosize
          minRows={3}
          style={{ flex: "1 1 auto", minWidth: 0 }}
          value={value.personality ?? ""}
          placeholder="Plain party-generation text; description/notes stay in the lore pipeline."
          onChange={(event) => patch({ personality: event.currentTarget.value })}
        />
      </Group>
      <Group gap="xs" wrap="nowrap" align="flex-start">
        <FieldMarker markers={markers} field="example" />
        <Textarea
          label="party example"
          autosize
          minRows={3}
          style={{ flex: "1 1 auto", minWidth: 0 }}
          value={value.example ?? ""}
          placeholder="Example lines for this character's party voice."
          onChange={(event) => patch({ example: event.currentTarget.value })}
        />
      </Group>

      <Checkbox
        size="xs"
        label="self persona (player character)"
        checked={value.persona === true}
        onChange={(event) => patch({ persona: event.currentTarget.checked })}
        description="Personas are hidden from the party NPC picker and shown in the user-persona selector."
      />
      <Text size="xs" c="dimmed">
        created_by + version drive sharing: a same-creator higher version updates on import;
        identical content is a duplicate.
      </Text>

      {gallery}
    </Stack>
  );
}
