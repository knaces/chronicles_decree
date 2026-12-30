// What the media files of the own profile take, in words: kinds for the bar and
// the chats and cards that hold the most.
import type { AccountMediaResponse } from '@/contracts/wire.generated';

export interface MediaKindSize {
  key: string;
  label: string;
  bytes: number;
}

const KINDS: readonly { key: string; label: string }[] = [
  { key: 'images', label: 'Pictures in chats' },
  { key: 'audio', label: 'Spoken audio in chats' },
  { key: 'gallery/universe', label: 'Universe galleries' },
  { key: 'gallery/character', label: 'Character galleries' },
];

/** The kinds that hold something, always in the same order; unknown ones as "Other". */
export function mediaKinds(kinds: AccountMediaResponse['kinds']): MediaKindSize[] {
  const known = KINDS.map((kind) => ({ ...kind, bytes: kinds[kind.key] ?? 0 }));
  const other = Object.entries(kinds)
    .filter(([key]) => !KINDS.some((kind) => kind.key === key))
    .reduce((sum, [, bytes]) => sum + bytes, 0);
  return [...known, { key: 'other', label: 'Other', bytes: other }].filter((kind) => kind.bytes > 0);
}

export type MediaHolderType = 'chat' | 'universe' | 'character';

export interface MediaHolder {
  type: MediaHolderType;
  id: string;
  bytes: number;
}

const HOLDERS: Record<string, MediaHolderType> = {
  images: 'chat',
  audio: 'chat',
  'gallery/universe': 'universe',
  'gallery/character': 'character',
};

/** Pictures and audio of one chat are one line, as deleting the chat frees both. */
export function mediaHolders(largest: AccountMediaResponse['largest'], count = 5): MediaHolder[] {
  const holders = new Map<string, MediaHolder>();
  for (const { kind, id, bytes } of largest) {
    const type = HOLDERS[kind];
    if (!type) continue;
    const key = `${type}:${id}`;
    const before = holders.get(key);
    holders.set(key, { type, id, bytes: (before?.bytes ?? 0) + bytes });
  }
  return [...holders.values()].sort((a, b) => b.bytes - a.bytes).slice(0, count);
}
