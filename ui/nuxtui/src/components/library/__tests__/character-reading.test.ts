import { describe, expect, it } from 'vitest';
import type { SheetData } from '@/contracts/wire.generated';
import { characterTexts, namedSheet } from '../character-reading';

describe('characterTexts', () => {
  it('lists what a character sends, when, with its name filled in', () => {
    const data = {
      description: { description: '{{self}} keeps the light.' },
      notes: { description: 'Afraid of fog.' },
      appearance: 'Grey coat.',
      personality: 'Dry.',
      example: ' ',
      note: 'For people only',
      entries: [
        { key: 'lamp', position: 0, spec: { description: 'Brass.', match: { keyword: { list: ['lamp'] } } } },
        { key: 'old', position: 1, spec: { description: 'Gone.', enabled: false } },
      ],
    } as unknown as SheetData;
    expect(characterTexts(namedSheet(data, 'Mira'), 'Mira').map(({ name, text, labels, keywords, off }) => [name, text, labels, keywords, off])).toEqual([
      ['Description', 'Mira keeps the light.', ['Always active'], [], false],
      ['Reminders', 'Afraid of fog.', ['Keyword', 'At the end'], ['Mira'], false],
      ['Appearance', 'Grey coat.', ['With the description', 'In pictures', 'When the AI plays them'], [], false],
      ['Personality', 'Dry.', ['With the description', 'When the AI plays them'], [], false],
      ['lamp', 'Brass.', ['Keyword'], ['lamp'], false],
      ['old', 'Gone.', ['Triggers off'], [], true],
    ]);
  });
});
