import { describe, expect, it } from 'vitest';
import type { CardData, SheetData } from '@/contracts/wire.generated';
import { cardSizeParts, sheetSizeParts } from '../content-size';

const entry = (key: string, spec: Record<string, unknown>) => ({ key, position: 0, spec: { description: key, ...spec } });
const byKey = (parts: { key: string; label: string; texts: string[] }[]) =>
  Object.fromEntries(parts.map((part) => [part.key, [part.label, part.texts]]));

describe('content size', () => {
  const card = {
    instructions: [
      { name: 'a', instructions: 'core', required: true },
      { name: 'b', instructions: 'party only', default_toggle: true, scope: ['party'] },
      { name: 'c', instructions: 'optional' },
    ],
    post_instructions: [{ name: 'd', instructions: 'post', default_toggle: true }],
    scenarios: [{ name: 'Inn', instruction: 'x', post_instruction: 'y', greetings: ['1', '2'] }],
    lorebook: [
      entry('sky', {}),
      entry('guild', { match: { keyword: { list: ['guild'] } } }),
      entry('rare', { probability: 20 }),
      entry('gone', { enabled: false }),
    ],
    regex: { response: [{}, {}], request: [{}] },
    extensions: [{ ext_uid: 'e', displays: [{}, {}] }],
  } as unknown as CardData;

  it('splits a card into what is always sent and what is chosen or triggered', () => {
    const parts = cardSizeParts(card);
    expect(byKey(parts.always)).toEqual({
      instructions: ['Instructions', ['core']],
      post: ['Post instructions', ['post']],
      'lore-always': ['Always active lore (1)', ['sky']],
    });
    expect(parts.scenarios).toEqual([{ name: 'Inn', text: 'x\n\ny' }]);
    expect(byKey(parts.chosen)).toEqual({
      'instructions-off': ['2 instructions not on by default', ['party only', 'optional']],
      scenarios: ['1 scenario', []],
      greetings: ['2 greetings', []],
      lore: ['2 lore entries', ['guild', 'rare']],
      'lore-off': ['1 lore entry switched off', []],
      regex: ['3 regex rules', []],
      displays: ['2 displays', []],
    });
  });

  it('counts no lore as always sent when chats start without the lorebook', () => {
    const parts = cardSizeParts({ ...card, lorebook_default_off: true });
    expect(byKey(parts.always)['lore-always']).toBeUndefined();
    expect(byKey(parts.chosen).lore).toEqual(['3 lore entries', ['sky', 'guild', 'rare']]);
  });

  it('sends the description of a character always, and the rest when it applies', () => {
    const parts = sheetSizeParts({
      description: { description: 'tall' },
      notes: { description: 'shy', match: { keyword: { list: ['{{self}}'] } } },
      appearance: 'grey coat',
      personality: 'dry',
      example: 'Aye.',
      entries: [entry('home', { match: { keyword: { list: ['home'] } } })],
    } as unknown as SheetData);
    expect(byKey(parts.always)).toEqual({
      description: ['Description, appearance and personality', ['tall', 'grey coat', 'dry']],
    });
    expect(byKey(parts.chosen)).toEqual({
      notes: ['Reminders', ['shy']],
      entries: ['1 entry', ['home']],
      voice: ['Example dialogue', ['Aye.']],
    });
    const off = sheetSizeParts({ description: { description: 'tall', enabled: false }, notes: { description: '' }, personality: 'dry' } as unknown as SheetData);
    expect(off.always).toEqual([]);
    expect(byKey(off.chosen)).toEqual({ voice: ['Appearance, personality and example', ['dry']] });
  });
});
