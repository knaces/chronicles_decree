// What a character puts into the prompt, as texts to read. `{{self}}` shows as
// its name, as the server fills it in.
import type { EntryVariant } from '@/composables/entry-form';
import { entryDescription, entryKeywords, entryReadingLabels, entrySpecFlags } from '@/components/panels/lore-helpers';
import type { SheetData } from '@/contracts/wire.generated';

export interface CharacterText {
  key: string;
  name: string;
  text: string;
  labels: string[];
  keywords: string[];
  off: boolean;
}

/** Text with the character's name filled in. */
export function named(text: string, character: string): string {
  return text.replaceAll('{{self}}', character);
}

/** A sheet with the character's name filled into every text. */
export function namedSheet(data: SheetData, character: string): SheetData {
  return JSON.parse(named(JSON.stringify(data), JSON.stringify(character).slice(1, -1))) as SheetData;
}

/** The texts of a sheet from `namedSheet`. */
export function characterTexts(data: SheetData, character: string): CharacterText[] {
  const entry = (id: string, name: string, key: string, spec: unknown, variant: EntryVariant): CharacterText => ({
    key: id,
    name,
    text: entryDescription({ key, spec }),
    labels: entryReadingLabels({ key, spec }, variant),
    keywords: entryKeywords({ key, spec }, variant).map((word) => named(word, character)),
    off: !entrySpecFlags({ key, spec }).enabled,
  });
  const played = (key: string, name: string, text: string | undefined, ...also: string[]): CharacterText => ({
    key,
    name,
    text: text ?? '',
    labels: ['When the AI plays them', ...also],
    keywords: [],
    off: false,
  });
  return [
    entry('description', 'Description', 'description', data.description, 'character-block'),
    entry('notes', 'Notes', 'notes', data.notes, 'character-block'),
    played('appearance', 'Appearance', data.appearance, 'In pictures'),
    played('personality', 'Personality', data.personality),
    played('example', 'Example dialogue', data.example),
    ...(data.entries ?? []).map((row) => entry(`entry:${row.key}`, row.key, row.key, row.spec, 'lorebook')),
  ].filter((item) => item.text.trim());
}
