// Pinned user-row persona picker (ui-remaining-surfaces.md 9.1, P5 open item
// O-1). The chat's user row (id 0) stays pinned and non-removable; the only
// command on it is this Mantine `Combobox` over the profile character list,
// which PUTs `{ persona, config }` through the panel's `usePartyWrites.put`
// (the panel preserves the row's raw config and invalidates `['chat', id,
// 'party']` on success). A missing persona (deleted character) keeps the row
// and its picker visible so the operator can repair it.

import { useState } from "react";
import type { ReactElement } from "react";
import { Combobox, InputBase, Stack, Text, useCombobox } from "@mantine/core";
import { partyErrorMessage } from "./party-config";
import { CharacterChoice, matchingCharacters, useProfileCharacters } from "./character-list";

export interface UserPersonaPickerProps {
  /** True when the row's persona id no longer resolves in the profile list. */
  missing: boolean;
  /** `PUT /chats/{id}/party/0`; rejects on failure. */
  pick(persona: number): Promise<void>;
}

export function UserPersonaPicker({ missing, pick }: UserPersonaPickerProps): ReactElement {
  const { characters, loadError } = useProfileCharacters();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const combobox = useCombobox({ onDropdownClose: () => combobox.resetSelectedOption() });

  const options = matchingCharacters(characters, query);

  const choose = (persona: number): void => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void pick(persona)
      .then(() => {
        setQuery("");
        combobox.closeDropdown();
      })
      .catch((failure: unknown) => {
        setError(partyErrorMessage(failure));
      })
      .finally(() => setBusy(false));
  };

  return (
    <Stack gap={2} data-ui-party-user-picker="true">
      <Combobox
        store={combobox}
        withinPortal={false}
        onOptionSubmit={(value) => {
          const persona = Number(value);
          if (Number.isFinite(persona)) choose(persona);
        }}
      >
        <Combobox.Target>
          <InputBase
            size="xs"
            label="User persona"
            placeholder={missing ? "Missing persona - choose a character" : "Choose persona"}
            value={query}
            disabled={busy || loadError !== null}
            data-ui-party-user-persona="true"
            data-ui-party-field="userPersona"
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              combobox.openDropdown();
            }}
            onClick={() => combobox.openDropdown()}
            onFocus={() => combobox.openDropdown()}
            onBlur={() => combobox.closeDropdown()}
          />
        </Combobox.Target>
        <Combobox.Dropdown>
          <Combobox.Options>
            {characters === null && loadError === null ? (
              <Combobox.Empty>Loading characters...</Combobox.Empty>
            ) : null}
            {characters !== null && options.length === 0 ? (
              <Combobox.Empty>No matching characters</Combobox.Empty>
            ) : null}
            {options.map((character) => (
              <Combobox.Option
                key={character.id}
                value={String(character.id)}
                data-ui-party-user-option={character.id}
              >
                <CharacterChoice character={character} />
              </Combobox.Option>
            ))}
          </Combobox.Options>
        </Combobox.Dropdown>
      </Combobox>
      {loadError === null ? null : (
        <Text size="xs" c="red" role="alert" data-ui-party-user-error="true">
          {loadError}
        </Text>
      )}
      {error === null ? null : (
        <Text size="xs" c="red" role="alert" data-ui-party-user-error="true">
          {error}
        </Text>
      )}
      {busy ? (
        <Text size="xs" c="dimmed" data-ui-party-user-pending="true">
          Saving...
        </Text>
      ) : null}
    </Stack>
  );
}
