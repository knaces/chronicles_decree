// Single owner for person/agent initials fallbacks (avatars in chat rows,
// party panel, entity gallery). Pure and unicode-safe: names are iterated by
// code point so surrogate pairs are never split mid-pair.

/**
 * Up to two uppercase initials from a name.
 * Blank -> '?'; two+ words -> first code point of each of the first two words;
 * single word -> first two code points. Code-point safe for astral chars.
 */
export function initials(name: string | null | undefined): string {
  const cleaned = typeof name === 'string' ? name.trim() : '';
  if (cleaned.length === 0) return '?';
  const words = cleaned.split(/\s+/).filter((word) => word.length > 0);
  if (words.length >= 2) {
    const first = Array.from(words[0] ?? '')[0] ?? '';
    const second = Array.from(words[1] ?? '')[0] ?? '';
    return `${first}${second}`.toUpperCase();
  }
  return (
    Array.from(words[0] ?? '')
      .slice(0, 2)
      .join('')
      .toUpperCase() || '?'
  );
}
