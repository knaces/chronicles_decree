import { describe, expect, it } from 'vitest';
import type { CardData, SheetData } from '@/contracts/wire.generated';
import { cardSizeParts, sheetSizeParts } from '../content-size';
import type { OptionalGroup } from '../content-size';

const entry = (key: string, spec: Record<string, unknown>) => ({ key, position: 0, spec: { description: key, ...spec } });
const byKey = (parts: { key: string; label: string; texts: string[] }[]) =>
  Object.fromEntries(parts.map((part) => [part.key, [part.label, part.texts]]));

const listed = (groups: OptionalGroup[]) =>
  Object.fromEntries(groups.map((group) => [group.key, group.items.map((item) => [item.name, item.text, item.when])]));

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
      'lore-always': ['Lore on every turn (1)', ['sky']],
    });
    expect(parts.scenarios).toEqual([{ name: 'Inn', text: 'x\n\ny' }]);
    expect(listed(parts.optional)).toEqual({
      instructions: [
        ['b', 'party only', 'Scope: Party members'],
        ['c', 'optional', 'When switched on in a chat'],
      ],
      scenarios: [['Inn', 'x\n\ny', 'Chosen when a chat starts']],
      greetings: [
        ['1', '1', 'Chosen when a chat starts with Inn'],
        ['2', '2', 'Chosen when a chat starts with Inn'],
      ],
      lore: [
        ['guild', 'guild', 'Joins when "guild" comes up.'],
        ['rare', 'rare', 'Joins by a 20% chance.'],
        ['gone', 'gone', 'Triggers are off, so it never joins.'],
      ],
    });
    expect(parts.free).toEqual(['3 regex rules', '2 displays']);
  });

  it('counts no lore as always sent when chats start without the lorebook', () => {
    const parts = cardSizeParts({ ...card, lorebook_default_off: true });
    expect(byKey(parts.always)['lore-always']).toBeUndefined();
    expect(listed(parts.optional).lore?.[0]).toEqual(['sky', 'sky', 'Only with the lorebook switched on. Joins every turn.']);
  });

  it('sends the description of a character always, and the rest when it applies', () => {
    const parts = sheetSizeParts({
      description: { description: 'tall' },
      appearance: 'grey coat',
      personality: 'dry',
      example: 'Aye.',
      entries: [entry('home', { match: { keyword: { list: ['home'] } } })],
    } as unknown as SheetData);
    expect(byKey(parts.always)).toEqual({
      description: ['Description, appearance and personality', ['tall', 'grey coat', 'dry']],
    });
    expect(listed(parts.optional)).toEqual({
      entries: [['home', 'home', 'Joins when "home" comes up.']],
      voice: [['Example dialogue', 'Aye.', 'Only in the replies of this character']],
    });
    const off = sheetSizeParts({ description: { description: 'tall', enabled: false }, personality: 'dry' } as unknown as SheetData);
    expect(off.always).toEqual([]);
    expect(listed(off.optional)).toEqual({
      voice: [['Appearance, personality and example', 'dry', 'Only in the replies of this character']],
    });
  });
});
