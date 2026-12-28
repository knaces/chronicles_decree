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
  // Appearance and personality are sent with the description.
  const joining = entrySpecFlags({ key: 'description', spec: data.description }).enabled ? ['With the description'] : [];
  const played = (key: string, name: string, text: string | undefined, ...also: string[]): CharacterText => ({
    key,
    name,
    text: text ?? '',
    labels: [...also, 'When the AI plays them'],
    keywords: [],
    off: false,
  });
  return [
    entry('description', 'Description', 'description', data.description, 'character-block'),
    entry('notes', 'Reminders', 'notes', data.notes, 'character-block'),
    played('appearance', 'Appearance', data.appearance, ...joining, 'In pictures'),
    played('personality', 'Personality', data.personality, ...joining),
    played('example', 'Example dialogue', data.example),
    ...(data.entries ?? []).map((row) => entry(`entry:${row.key}`, row.key, row.key, row.spec, 'lorebook')),
  ].filter((item) => item.text.trim());
}
