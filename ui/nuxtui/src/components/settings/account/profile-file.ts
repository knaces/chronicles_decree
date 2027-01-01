// The parts of a profile file as the export and import dialogs offer them.
import type { ProfileImportResult, ProfilePartResult } from '@/contracts/wire.generated';
import type { ProfileLeftOut } from '@/stores/types';
import { tallyEntries } from '@/components/library/import/import-helpers';

export const PROFILE_PARTS = [
  {
    value: 'settings',
    label: 'Settings',
    description: 'Everything in Settings, with the appearance and your other preferences.',
  },
  {
    value: 'connections',
    label: 'Connections',
    description: 'Providers and models, with how each is set up.',
  },
  { value: 'keys', label: 'API keys', description: 'The keys those connections use.' },
  {
    value: 'library',
    label: 'Library',
    description: 'Universes, characters, lorebooks, promptbook and quick replies.',
  },
  { value: 'chats', label: 'Chats', description: 'Every chat with its messages and settings.' },
  {
    value: 'pictures',
    label: 'Pictures',
    description: 'The galleries of the library, with the music of universes, and the pictures in chats.',
  },
  { value: 'music', label: 'Music', description: 'Your own tracks, with their moods and categories, and those made in chats.' },
] as const;

export type ProfilePart = (typeof PROFILE_PARTS)[number]['value'];

const LEFT_OUT_REASONS: Record<string, string> = {
  older: 'made with an older version',
  newer: 'made with a newer version',
  damaged: 'damaged',
  missing: 'its file is missing',
};

/** One line for each chat an export could not read, and one for those without a name here. */
export function leftOutLines({ count, chats }: ProfileLeftOut): string[] {
  const lines = chats.map((chat) => `${chat.name || 'Untitled chat'}: ${LEFT_OUT_REASONS[chat.reason] ?? 'cannot be read'}`);
  return count > chats.length ? [...lines, `and ${count - chats.length} more`] : lines;
}

/** Parts that mean nothing without another one. */
export function partAvailable(part: ProfilePart, chosen: readonly ProfilePart[]): boolean {
  if (part === 'keys') return chosen.includes('connections');
  if (part === 'pictures') return chosen.includes('library') || chosen.includes('chats');
  return true;
}

/** The chosen parts that hold: a part without the one it needs is left out. */
export function effectiveParts(chosen: readonly ProfilePart[]): ProfilePart[] {
  return chosen.filter((part) => partAvailable(part, chosen));
}

/** What a choice leaves out that something in it uses. */
export function missingNotes(chosen: readonly ProfilePart[]): string[] {
  const has = (part: ProfilePart) => chosen.includes(part);
  const notes: string[] = [];
  if (has('chats') && !has('library')) {
    notes.push(
      'Chats use the universe, characters and lorebooks of the same name where they are imported. A chat opens without the ones that are not there.',
    );
  }
  if ((has('chats') || has('settings')) && !has('connections')) {
    notes.push(
      `${has('chats') && has('settings') ? 'Settings and chats' : has('chats') ? 'Chats' : 'Settings'} use the connections of the same name where they are imported.`,
    );
  }
  if ((has('chats') || has('library')) && !has('pictures')) {
    notes.push(
      `${has('chats') && has('library') ? 'Cards and chats' : has('chats') ? 'Chats' : 'Cards'} come without their pictures.`,
    );
  }
  if (has('connections') && !has('keys')) {
    notes.push('API keys are not included. Enter them again where they are missing.');
  }
  return notes;
}

export function partLabel(part: string): string {
  return PROFILE_PARTS.find((row) => row.value === part)?.label ?? part;
}

/** "3 added, 1 skipped" */
export function partOutcome(result: ProfilePartResult): string {
  if (result.part === 'settings') return 'replaced';
  const counts = tallyEntries(result.tally)
    .filter((entry) => entry.count > 0)
    .map((entry) => `${entry.count} ${entry.key === 'duplicate' ? 'already here' : entry.label.toLowerCase()}`);
  return counts.join(', ') || 'nothing to import';
}

export function failureLines(result: ProfileImportResult): string[] {
  return result.failures.map(
    (row) => `${partLabel(row.part)}${row.name ? `, ${row.name}` : ''}: ${row.error}`,
  );
}
