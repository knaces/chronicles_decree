// Turning a document into lorebook entries: cutting it into parts a model can
// work through, and joining what the parts say about one subject.

export interface DocumentEntry {
  key: string;
  description: string;
  keywords: string[];
}

/**
 * Cut text into parts of at most `max` characters, at blank lines where it can,
 * else at a line, a sentence or a space.
 */
export function splitDocument(text: string, max: number): string[] {
  const limit = Math.max(200, Math.floor(max));
  const parts: string[] = [];
  let part = '';
  const push = (piece: string, joint: string) => {
    if (part && part.length + joint.length + piece.length > limit) {
      parts.push(part);
      part = '';
    }
    part = part ? `${part}${joint}${piece}` : piece;
  };
  for (const paragraph of text.split(/\n{2,}/)) {
    let rest = paragraph.trim();
    while (rest.length > limit) {
      const head = rest.slice(0, limit);
      let cut = -1;
      for (const mark of ['\n', '. ', ' ']) {
        cut = head.lastIndexOf(mark);
        if (cut > limit / 2) break;
      }
      const end = cut > limit / 2 ? cut + 1 : limit;
      push(rest.slice(0, end).trim(), '\n\n');
      rest = rest.slice(end).trim();
    }
    if (rest) push(rest, '\n\n');
  }
  if (part) parts.push(part);
  return parts;
}

/** A name as compared: without case, punctuation or a leading article. */
export function subjectName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
    .trim()
    .replace(/^(the|a|an) /, '');
}

export interface MergedEntry extends DocumentEntry {
  /** How many parts had something on this subject. */
  pieces: number;
}

/**
 * One entry per subject. Two entries are the same subject when their names are,
 * or when each lists the other's name among its keywords.
 */
export function mergeEntries(entries: readonly DocumentEntry[]): MergedEntry[] {
  const merged: MergedEntry[] = [];
  const names = (entry: DocumentEntry) => new Set(entry.keywords.map(subjectName));
  for (const entry of entries) {
    const name = subjectName(entry.key);
    if (!name) continue;
    const found = merged.find(
      (other) =>
        subjectName(other.key) === name ||
        (names(other).has(name) && names(entry).has(subjectName(other.key))),
    );
    if (!found) {
      merged.push({ ...entry, keywords: distinctWords(entry.keywords), pieces: 1 });
      continue;
    }
    const known = found.description.toLowerCase();
    const added = entry.description.trim();
    if (added && !known.includes(added.toLowerCase())) {
      found.description = `${found.description}\n${added}`.trim();
      found.pieces += 1;
    }
    found.keywords = distinctWords([...found.keywords, ...entry.keywords]);
  }
  return merged;
}

export function distinctWords(words: readonly string[]): string[] {
  const seen = new Map<string, string>();
  for (const word of words) {
    const trimmed = word.trim();
    if (trimmed && !seen.has(trimmed.toLowerCase())) seen.set(trimmed.toLowerCase(), trimmed);
  }
  return [...seen.values()];
}

/** The list of what earlier parts gave, so a later part uses the same names. */
export function knownNames(entries: readonly MergedEntry[]): string {
  return entries
    .map((entry) => {
      const other = entry.keywords.filter((word) => subjectName(word) !== subjectName(entry.key));
      return other.length > 0 ? `${entry.key} (also: ${other.join(', ')})` : entry.key;
    })
    .join('\n');
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** The entries of a result or a lorebook draft, as far as they are usable. */
export function documentEntries(artifact: unknown): DocumentEntry[] {
  const list = record(artifact).entries;
  return (Array.isArray(list) ? list : []).flatMap((item) => {
    const entry = record(item);
    const spec = record(entry.spec);
    const words = record(record(spec.match).keyword).list;
    const key = text(entry.key);
    const description = text(spec.description);
    if (!key || !description) return [];
    return [{ key, description, keywords: Array.isArray(words) ? words.map(text).filter(Boolean) : [] }];
  });
}

/** The lorebook draft of the joined entries, with normal lore defaults. */
export function documentArtifact(
  name: string,
  entries: readonly DocumentEntry[],
): Record<string, unknown> {
  return {
    name,
    created_by: '',
    version: '1',
    tags: [],
    entries: entries.map((entry) => ({
      key: entry.key,
      spec: {
        description: entry.description,
        match: { keyword: { list: entry.keywords.length > 0 ? entry.keywords : [entry.key] } },
      },
    })),
  };
}
