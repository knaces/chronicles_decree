// Identity of the characters bundled with a universe card. A key names one
// character inside its card and never follows a rename, so its pictures stay.

const KEY_MAX = 56;

/** A free key (`[a-z0-9_-]`) for a character of this name. */
export function bundledCharacterKey(name: string, taken: readonly string[]): string {
  const root =
    name
      .normalize('NFKD')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, KEY_MAX)
      .replace(/^-+|-+$/g, '') || 'character';
  let key = root;
  for (let n = 2; taken.includes(key); n += 1) key = `${root}-${n}`;
  return key;
}

/** The universe of a gallery id, whoever's gallery it is. */
export function mediaUniverseId(mediaId: string): string {
  return mediaId.split('.', 1)[0] ?? mediaId;
}

/** The gallery of a bundled character belongs to its universe. */
export function bundledCharacterMediaId(universeId: string, key: string): string {
  return `${universeId}.${key}`;
}
