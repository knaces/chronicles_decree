import { describe, expect, it } from 'vitest';
import { documentArtifact, documentEntries, mergeEntries, splitDocument } from '../document-lore';

describe('document lore', () => {
  it('cuts at blank lines, then inside a paragraph that is too long', () => {
    const paragraph = (mark: string) => `${mark} `.repeat(100).trim();
    const parts = splitDocument([paragraph('a'), paragraph('b'), paragraph('c')].join('\n\n'), 250);
    expect(parts).toHaveLength(3);
    const long = splitDocument('word '.repeat(200), 250);
    expect(long.every((part) => part.length <= 250)).toBe(true);
    expect(long.join(' ').split(/\s+/)).toHaveLength(200);
  });

  it('joins one subject by name, or when each names the other', () => {
    const merged = mergeEntries([
      { key: 'The Guild', description: 'Runs the docks.', keywords: ['guild'] },
      { key: 'Guild', description: 'Takes a tenth.', keywords: ['Guild', 'dockers'] },
      { key: 'Oda', description: 'Keeps the ledger.', keywords: ['Venn'] },
      { key: 'Venn', description: 'Keeps the ledger.', keywords: ['Oda'] },
      { key: 'Mara', description: 'Dislikes Oda.', keywords: ['Oda'] },
    ]);
    expect(merged.map((entry) => entry.key)).toEqual(['The Guild', 'Oda', 'Mara']);
    expect(merged[0]?.description).toBe('Runs the docks.\nTakes a tenth.');
    expect(merged[0]?.keywords).toEqual(['guild', 'dockers']);
    expect(merged[1]?.description).toBe('Keeps the ledger.');
  });

  it('reads back the draft it writes, with the name as the keyword of last resort', () => {
    const artifact = documentArtifact('Harbor', [{ key: 'Fog', description: 'Every night.', keywords: [] }]);
    expect(documentEntries(artifact)).toEqual([{ key: 'Fog', description: 'Every night.', keywords: ['Fog'] }]);
    expect(documentEntries({ entries: [{ key: 'empty', spec: {} }] })).toEqual([]);
  });
});
