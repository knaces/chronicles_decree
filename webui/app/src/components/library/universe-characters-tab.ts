// Character-card context of the universe editor: the folder cast list, the
// embedded sheet editor, and create/update/copy/delete/import calls. The
// element owns the card draft and the selected key; these functions own the
// CRUD flow and render the tab.
import { html } from "lit";
import { api } from "../../api/client";
import { displayName } from "../../api/naming";
import { toast } from "../../state/toast";
import { errorMessage } from "../../api/errors";
import { cardToEditorSheet, editorSheetToCard } from "../../state/universe-form";
import type { Character, UniverseCard, UniverseCharacterCard } from "../../api/types";
import { confirmAction } from "../overlays/prompt-dialog";
import "./character-editor";

/** State and callbacks the character tab reads from `universe-editor`. */
export interface UniverseCharactersHost {
  card: UniverseCard | null;
  existing: boolean;
  charactersEditable: boolean;
  tagOptions: string[];
  /** Selected card: "" (none), "new", or the card key. */
  _charKey: string;
  /** Bumped to reset the embedded sheet editor. */
  _charEpoch: number;
  draft(): UniverseCard;
  edit(patch: Partial<UniverseCard>): void;
}

export function renderCharactersTab(host: UniverseCharactersHost, c: UniverseCard) {
  const characters = c.characters ?? [];
  const editable = host.charactersEditable;
  const selected =
    host._charKey && host._charKey !== "new"
      ? characters.find((character) => character.key === host._charKey) ?? null
      : null;
  const editing = host._charKey !== "";
  return html`
    <section class="content-block">
      <div class="block-head">
        <strong>Character cards <span class="hint">${characters.length} in this folder</span></strong>
        <span class="spacer"></span>
        ${editable
          ? html`<button type="button" @click=${() => newCharacterCard(host)}>new card</button>`
          : null}
      </div>
      <div class="hint">
        Cast cards from <code>characters/&lt;key&gt;.json</code> inside the universe folder.
        ${editable
          ? "Editing writes the folder file, so copy, export, and bundles carry the cast. Importing copies a card into your profile library."
          : "Save the universe first to author cards; template universes are read-only (copy one to edit its cast)."}
      </div>
      ${characters.length === 0
        ? html`<div class="muted">No character cards in this universe folder.</div>`
        : html`<div class="card-list">
            ${characters.map(
              (character) => html`<div
                class="card-row ${host._charKey === character.key ? "selected" : ""}"
              >
                <div class="card-main">
                  <strong>${displayName(character.name)}</strong>
                  <span class="hint">
                    ${character.key}${character.note ? ` · ${character.note}` : ""}
                  </span>
                </div>
                ${character.version
                  ? html`<span class="badge">v${character.version}</span>`
                  : null}
                ${(character.tags ?? []).map((tag) => html`<span class="badge">${tag}</span>`)}
                <div class="card-actions">
                  ${editable
                    ? html`<button
                        type="button"
                        title="edit this card file"
                        @click=${() => selectCharacterCard(host, character.key)}
                      >edit</button>`
                    : null}
                  ${host.existing
                    ? html`<button
                        type="button"
                        @click=${() => void importCharacter(c, character.key)}
                      >import into library</button>`
                    : null}
                  ${editable
                    ? html`<button
                        type="button"
                        title="duplicate with a fresh identity slot"
                        @click=${() => void copyCharacter(host, character)}
                      >duplicate</button>
                      <button
                        type="button"
                        class="danger"
                        title="remove the card file"
                        @click=${() => void deleteCharacter(host, character)}
                      >delete</button>`
                    : null}
                </div>
              </div>`,
            )}
          </div>`}
      ${editing
        ? html`<div class="card-editor">
            <div class="block-head">
              <strong>${selected ? "Edit card" : "New card"}</strong>
              <span class="hint">
                ${selected
                  ? `key ${selected.key} · the key stays stable when the name changes`
                  : "saving allocates the file key and today's identity code"}
              </span>
              <span class="spacer"></span>
              <button type="button" @click=${() => closeCharacterCard(host)}>close</button>
            </div>
            <character-editor
              .character=${selected ? cardToEditorSheet(selected) : null}
              .existing=${selected !== null}
              .hideImages=${true}
              .imagesEditable=${false}
              .title=${selected
                ? `Card: ${displayName(selected.name)}`
                : "New character card"}
              .footerHint=${"Duplicating and deleting cards happens in the list above."}
              .tagOptions=${host.tagOptions}
              .editorKey=${`card:${host._charKey}#${host._charEpoch}`}
              @save=${(e: CustomEvent<Partial<Character> & { name: string }>) =>
                void saveCharacterCard(host, e)}
            ></character-editor>
          </div>`
        : null}
    </section>
  `;
}

export function newCharacterCard(host: UniverseCharactersHost): void {
  if (!host.charactersEditable) return;
  host._charKey = "new";
  host._charEpoch += 1;
}

export function selectCharacterCard(host: UniverseCharactersHost, key: string): void {
  if (!host.charactersEditable) return;
  host._charKey = key;
  host._charEpoch += 1;
}

export function closeCharacterCard(host: UniverseCharactersHost): void {
  host._charKey = "";
  host._charEpoch += 1;
}

/** Writes one card file (create or update) through the universe manager. */
export async function saveCharacterCard(
  host: UniverseCharactersHost,
  e: CustomEvent<Partial<Character> & { name: string }>,
): Promise<void> {
  const current = host.card;
  if (!current || !host.charactersEditable) return;
  const body = editorSheetToCard(e.detail);
  if (!body.name) {
    toast("character name is required", "error");
    return;
  }
  try {
    const key = host._charKey;
    const res =
      key && key !== "new"
        ? await api.universes.updateCharacter(current.name, key, body)
        : await api.universes.createCharacter(current.name, body);
    applyCharacterWrite(host, res.universe, res.character.key, true);
    toast(`saved card ${displayName(res.character.name)}`, "success");
  } catch (err) {
    toast(errorMessage(err), "error");
  }
}

/** Duplicates a card under a fresh identity slot and key. */
export async function copyCharacter(
  host: UniverseCharactersHost,
  character: UniverseCharacterCard,
): Promise<void> {
  const current = host.card;
  if (!current || !host.charactersEditable) return;
  try {
    const res = await api.universes.copyCharacter(current.name, character.key);
    // Do not steal the selection: an open sheet may hold unsaved edits.
    applyCharacterWrite(host, res.universe, res.character.key, false);
    toast(`duplicated as ${displayName(res.character.name)}`, "success");
  } catch (err) {
    toast(errorMessage(err), "error");
  }
}

export async function deleteCharacter(
  host: UniverseCharactersHost,
  character: UniverseCharacterCard,
): Promise<void> {
  const current = host.card;
  if (!current || !host.charactersEditable) return;
  if (
    !(await confirmAction(
      "Delete character card",
      `Delete "${displayName(character.name)}" from this universe folder? The card file is removed; library imports made from it stay.`,
      true,
      "Delete",
    ))
  ) {
    return;
  }
  try {
    await api.universes.removeCharacter(current.name, character.key);
    const remaining = (host.draft().characters ?? []).filter(
      (card) => card.key !== character.key,
    );
    host.edit({ characters: remaining });
    // Only the open card's reset is required; other sheets keep their drafts.
    if (host._charKey === character.key) closeCharacterCard(host);
    toast(`deleted ${displayName(character.name)}`, "success");
  } catch (err) {
    toast(errorMessage(err), "error");
  }
}

/** Keeps the draft, the folder list, and the shell's card in step. */
export function applyCharacterWrite(
  host: UniverseCharactersHost,
  universe: UniverseCard,
  key: string,
  select: boolean,
): void {
  host.edit({ characters: universe.characters ?? [] });
  if (!select) return;
  host._charKey = key;
  host._charEpoch += 1;
}

export async function importCharacter(
  c: UniverseCard,
  key: string,
): Promise<void> {
  try {
    await api.characters.import(c.name, key);
    toast(`imported ${key} into the character library`, "success");
  } catch (err) {
    toast(errorMessage(err), "error");
  }
}
