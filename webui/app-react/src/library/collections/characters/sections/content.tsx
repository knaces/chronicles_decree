// Character Content tab (ui-collections-guided.md 6.7, Lit
// `character-editor.ts` content panel). Description and notes are the sheet's
// two fixed lore entries edited through the shared entry form; a prompt estimate
// sums description, notes, extra lore, party personality, and party example.

import type { ReactElement } from "react";
import { Badge, Group, Stack, Text } from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { useQuery } from "@tanstack/react-query";
import type { Character, CharacterEntry } from "../../../../api/entities";
import { apiJSON } from "../../../../api/http";
import {
  LoreEntryForm,
  lorebookTriggerSummary,
} from "../../universes/lore-entry";
import {
  blankDescription,
  blankNotes,
  entryToSpec,
  specToEntry,
} from "../entry-adapters";
import { FieldMarker } from "./markers";
import type { CharacterMarkers } from "./markers";

/** Everything the Content tab binds. */
export interface CharacterContentSectionProps {
  value: Character;
  patch(patch: Partial<Character>): void;
  markers?: CharacterMarkers;
}

function triggerText(entry: CharacterEntry): string {
  const spec = entryToSpec(entry) ?? blankDescription();
  return lorebookTriggerSummary(spec).join(" / ");
}

function TokenEstimate({ texts }: { texts: string[] }): ReactElement | null {
  const joined = texts.filter((text) => text.trim() !== "").join("\u0001");
  const [debounced] = useDebouncedValue(joined, 320);
  const parts = debounced === "" ? [] : debounced.split("\u0001");
  const query = useQuery({
    queryKey: ["tokens", debounced],
    enabled: parts.length > 0,
    queryFn: async (): Promise<{ tokens: number; encoding: string }> => {
      const body: unknown = await apiJSON("/tokens", {
        method: "POST",
        body: { texts: parts, connection_id: 0 },
      });
      if (typeof body !== "object" || body === null) return { tokens: 0, encoding: "" };
      const record = body as { tokens?: unknown; encoding?: unknown };
      return {
        tokens: typeof record.tokens === "number" ? record.tokens : 0,
        encoding: typeof record.encoding === "string" ? record.encoding : "",
      };
    },
  });
  if (parts.length === 0) return null;
  const tokens = query.data?.tokens;
  return (
    <Text size="xs" c="dimmed" data-ui-token-estimate>
      {tokens === undefined
        ? "Prompt estimate: counting..."
        : `Prompt estimate: ${tokens.toLocaleString()} ${query.data?.encoding ?? ""} tokens`}
    </Text>
  );
}

/** Description, notes, and the prompt estimate. */
export function CharacterContentSection({
  value,
  patch,
  markers,
}: CharacterContentSectionProps): ReactElement {
  const description = entryToSpec(value.description) ?? blankDescription();
  const notes = entryToSpec(value.notes) ?? blankNotes(value.name);

  return (
    <Stack gap="md">
      <Text size="xs" c="dimmed">
        Prompt macros: {"{{user}}"}, {"{{universe}}"}, {"{{self}}"} (this character),{" "}
        {"{{allparty}}"}, {"{{allnotuser}}"}; {"{{party}}"} is party-prompt only.
      </Text>

      <Stack gap="xs">
        <Group gap="xs" wrap="nowrap">
          <FieldMarker markers={markers} field="description" />
          <Text size="sm" fw={600} style={{ flex: "1 1 auto" }}>
            Description
          </Text>
          <Text size="xs" c="dimmed">
            static / cached reference block
          </Text>
          <Badge size="xs" variant="light" data-ui-trigger-summary>
            {triggerText(value.description)}
          </Badge>
        </Group>
        <LoreEntryForm
          spec={description}
          hideHead
          textLabel="description"
          onChange={(next) => patch({ description: specToEntry(next) })}
        />
      </Stack>

      <Stack gap="xs">
        <Group gap="xs" wrap="nowrap">
          <FieldMarker markers={markers} field="notes" />
          <Text size="sm" fw={600} style={{ flex: "1 1 auto" }}>
            Notes
          </Text>
          <Text size="xs" c="dimmed">
            transient / fuzzy name match
          </Text>
          <Badge size="xs" variant="light" data-ui-trigger-summary>
            {triggerText(value.notes)}
          </Badge>
        </Group>
        <Text size="xs" c="dimmed">
          Inserted in the transient reference block when the character name appears in the
          scanned window. The default keyword {"{{self}}"} expands to the character name;
          match_turns keeps it sticky.
        </Text>
        <LoreEntryForm
          spec={notes}
          hideHead
          textLabel="notes"
          onChange={(next) => patch({ notes: specToEntry(next) })}
        />
      </Stack>

      <Group gap="xs" wrap="wrap">
        <TokenEstimate
          texts={[
            description.description ?? "",
            notes.description ?? "",
            ...Object.values(value.entries ?? {}).map((entry) => entry.description ?? ""),
            value.personality ?? "",
            value.example ?? "",
          ]}
        />
        <Text size="xs" c="dimmed">
          description + notes + extra lore + party text
        </Text>
      </Group>
    </Stack>
  );
}
