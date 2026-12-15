// Shared profile-character list + Combobox option body for the party's two
// persona pickers (add-member dialog and the pinned user row, 9.1). One
// `listCharacters` read, one filter rule, one option rendering; neither picker
// owns its own decoder or request shape.

import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { Group, Text } from "@mantine/core";
import { listCharacters } from "../../api/entities";
import type { Character } from "../../api/entities";
import { displayName } from "../../collections/identity";
import { partyErrorMessage } from "./party-config";

export interface ProfileCharacters {
  /** `null` until the one profile list read settles. */
  characters: Character[] | null;
  loadError: string | null;
}

/** Reads the profile character list once per mount; cancels on unmount. */
export function useProfileCharacters(): ProfileCharacters {
  const [characters, setCharacters] = useState<Character[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setCharacters(null);
    setLoadError(null);
    void listCharacters().then(
      (list) => {
        if (!cancelled) setCharacters(list);
      },
      (failure: unknown) => {
        if (!cancelled) setLoadError(partyErrorMessage(failure));
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  return { characters, loadError };
}

/** Search by display name, excluding persona ids already on the roster. */
export function matchingCharacters(
  characters: readonly Character[] | null,
  query: string,
  exclude: readonly number[] = [],
): Character[] {
  const needle = query.trim().toLowerCase();
  return (characters ?? []).filter(
    (character) =>
      !exclude.includes(character.id) &&
      (needle === "" || displayName(character.name).toLowerCase().includes(needle)),
  );
}

/** One Combobox option body: display name + persona/NPC tag. */
export function CharacterChoice({ character }: { character: Character }): ReactElement {
  return (
    <Group gap="xs" wrap="nowrap">
      <Text size="sm" truncate>
        {displayName(character.name)}
      </Text>
      <Text size="xs" c="dimmed">
        {character.persona === true ? "persona" : "NPC"}
      </Text>
    </Group>
  );
}
