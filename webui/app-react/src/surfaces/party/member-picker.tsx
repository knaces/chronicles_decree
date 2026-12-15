// Add party member (ui-remaining-surfaces.md 9.1, Phase 2 P5.2a): one Mantine
// `Combobox` over the profile character list, single selection, then
// `POST /chats/{id}/party` with the picked character id as `persona` (the server
// assigns the row id and owns the default config, so neither is sent).
//
// Quick-create and card import are library flows: the dialog links to
// `/library/characters` instead of embedding an editor or a second picker. The
// list is the shared `listCharacters` API (same `GET /characters` the roster
// names come from), read once when the dialog opens; the dialog body sits
// outside the chat Query provider, so it keeps that read in local state rather
// than adding a cache entry nothing else would share.

import { useState } from "react";
import type { ReactElement } from "react";
import {
  Anchor,
  Combobox,
  InputBase,
  Stack,
  Text,
  useCombobox,
} from "@mantine/core";
import { dialog } from "../../shell/dialogs";
import { partyErrorMessage } from "./party-config";
import { CharacterChoice, matchingCharacters, useProfileCharacters } from "./character-list";

export interface AddMemberHost {
  /** Roster persona ids; a character already in the party is not offered again. */
  existing: readonly number[];
  /** `POST /chats/{id}/party`; rejects on failure. */
  add(persona: number): Promise<void>;
}

/** The library character workspace; quick-create and card import live there. */
function libraryCharactersHref(): string {
  // The build base carries the UI segment (the router mounts at the same value).
  const base = (import.meta.env?.BASE_URL ?? "/").replace(/\/+$/, "");
  return `${base}/library/characters`;
}

/** One Combobox form; a dialog width, not a surface size (section 6 owns those). */
const ADD_DIALOG_WIDTH = 640;

export function openAddMemberDialog(host: AddMemberHost): void {
  dialog({
    title: "Add party member",
    width: ADD_DIALOG_WIDTH,
    body: (close) => <AddMemberDialog host={host} onClose={close} />,
  });
}

function AddMemberDialog(props: { host: AddMemberHost; onClose(): void }): ReactElement {
  const { characters, loadError } = useProfileCharacters();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const combobox = useCombobox({ onDropdownClose: () => combobox.resetSelectedOption() });

  const options = matchingCharacters(characters, query, props.host.existing);

  const pick = (persona: number): void => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void props.host
      .add(persona)
      .then(() => props.onClose())
      .catch((failure: unknown) => {
        setError(partyErrorMessage(failure));
      })
      .finally(() => setBusy(false));
  };

  return (
    <Stack gap="sm" data-ui-party-dialog="add">
      <Combobox
        store={combobox}
        withinPortal={false}
        onOptionSubmit={(value) => pick(Number(value))}
      >
        <Combobox.Target>
          <InputBase
            label="Character"
            placeholder="Search profile characters"
            value={query}
            disabled={busy || loadError !== null}
            rightSectionPointerEvents="none"
            data-ui-party-field="persona"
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
                data-ui-party-option={character.id}
              >
                <CharacterChoice character={character} />
              </Combobox.Option>
            ))}
          </Combobox.Options>
        </Combobox.Dropdown>
      </Combobox>

      {loadError === null ? null : (
        <Text size="xs" c="red" data-ui-party-dialog-error="true">
          {loadError}
        </Text>
      )}
      {busy ? (
        <Text size="xs" c="dimmed" data-ui-party-dialog-pending="true">
          Adding...
        </Text>
      ) : null}
      {error === null ? null : (
        <Text size="xs" c="red" data-ui-party-dialog-error="true">
          {error}
        </Text>
      )}
      <Text size="xs" c="dimmed">
        New here? Create a character or import a card in the library:{" "}
        <Anchor href={libraryCharactersHref()} size="xs" data-ui-party-library-link="true">
          open the character library
        </Anchor>
        .
      </Text>
    </Stack>
  );
}
