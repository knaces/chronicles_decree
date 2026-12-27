import { describe, expect, it } from 'vitest';
import type { ExtensionRecordView } from '@/contracts/wire.generated';
import { showsState } from '@/shared/state-displays';
import { fillActionText, picturePlaces, stateSections, withPicture, withValueAt } from '../state-view';

const rec = (entry: string, value: unknown, namespace = 'stats'): ExtensionRecordView => ({
  ext_uid: 'demo', namespace, entry, value, revision: 1, created_at: 1, updated_at: 1,
});
const definition = (namespace: Record<string, unknown>, displays?: unknown) => [
  { ext_uid: 'demo', name: 'Demo', namespaces: [{ name: 'stats', ...namespace }, { name: 'bag' }], displays },
];
const FIELDS = [
  { name: 'hp', label: 'HP', max: 'max_hp' }, { name: 'max_hp' }, { name: 'items' }, { name: 'awake' },
];

describe('stateSections', () => {
  it('shows any record without a declared display', () => {
    const [section] = stateSections(
      [rec('hero', { hp: 3, awake: true, items: ['rope', 2], deep: { a: 1 } })],
      definition({}),
    );
    expect(section).toMatchObject({ title: 'Stats', view: 'cards', undeclared: false });
    expect(section!.entries[0]!.fields.map((field) => [field.label, field.cell.kind, field.cell.text])).toEqual([
      ['Hp', 'text', '3'], ['Awake', 'text', 'Yes'], ['Items', 'badges', 'rope, 2'], ['Deep', 'group', 'A: 1'],
    ]);
  });

  it('gathers entries of one value and groups nested ones', () => {
    const [bag] = stateSections([rec('gold', 12), rec('items', ['rope', 'sword x2'])], definition({}));
    expect(bag!.entries).toHaveLength(1);
    expect(bag!.entries[0]!.fields.map((field) => [field.label, field.cell.kind, field.path])).toEqual([
      ['gold', 'text', []], ['items', 'badges', []],
    ]);
    const [hero] = stateSections([rec('hero', { gear: { head: { armor: 2 } }, log: [{ day: 1 }] })], definition({}));
    const gear = hero!.entries[0]!.fields[0]!;
    const head = gear.cell.kind === 'group' ? gear.cell.fields[0]! : null;
    expect(head?.cell.kind === 'group' && head.cell.fields[0]).toMatchObject({
      label: 'Armor', value: 2, path: ['gear', 'head', 'armor'],
    });
  });

  it('finds the pictures of image fields', () => {
    const value = { look: 'Mira, angry-1', seen: ['harbor', 'nowhere'], hp: 1 };
    const place = { entity_kind: 'universe', entity_id: 'u1', media_id: 'm1' };
    const [section] = stateSections(
      [rec('Mira', value)],
      definition({ fields: [{ name: 'look', type: 'image' }, { name: 'seen', type: 'images' }, { name: 'hp' }] }),
      [],
      [
        { ext_uid: 'demo', namespace: 'stats', entry: 'Mira', name: 'harbor', ...place },
        { ext_uid: 'demo', namespace: 'stats', entry: 'Tom', name: 'nowhere', ...place },
      ],
    );
    expect(section!.entries[0]!.fields.map((field) => field.cell)).toMatchObject([
      { kind: 'pictures', many: false, items: [{ name: 'Mira, angry-1', picture: null }] },
      { kind: 'pictures', many: true, items: [{ name: 'harbor', picture: place }, { name: 'nowhere', picture: null }] },
      { kind: 'text' },
    ]);
  });

  it('shows what the card lists, in its order, and nothing else', () => {
    const records = [rec('Mira', { hp: 12, max_hp: 10, items: ['rope'] }), rec('gold', 3, 'bag'), rec('x', 1, 'secret')];
    const listed = definition({ label: 'Party', fields: FIELDS }, [
      { name: 'purse', data: 'bag', label: 'Purse', show: false },
      {
        name: 'people', data: 'stats', view: 'table', fields: ['items', 'hp'],
        actions: [{ label: 'Use', text: '{entry} uses {items} {nope}' }],
      },
    ]);
    const sections = stateSections(records, listed);
    expect(sections.map((section) => [section.title, section.show, section.view])).toEqual([
      ['Purse', false, 'cards'], ['Party', true, 'table'],
    ]);
    const entry = sections[1]!.entries[0]!;
    expect(entry.fields.map((field) => field.key)).toEqual(['items', 'hp']);
    expect(entry.fields[1]!.cell).toEqual({ kind: 'meter', value: 10, max: 10, text: '12 / 10' });
    expect(entry.fields[1]!.value).toBe(12);
    expect(entry.actions).toEqual([{ label: 'Use', text: 'Mira uses rope {nope}' }]);
    expect(stateSections(records, definition({}, []))).toEqual([]);
    expect([listed, definition({}), definition({}, [{ name: 'a', data: 'bag', show: false }])].map(showsState)).toEqual([
      true, false, false,
    ]);
  });

  it('marks undeclared records and survives malformed displays', () => {
    expect(stateSections([rec('a', 1)], [])[0]).toMatchObject({ undeclared: true, view: 'cards' });
    const bad = [{ name: 'a', data: 'stats', view: 'script', actions: [{ label: 1 }, 'x', { label: 'a' }] }, 'x'];
    expect(stateSections([rec('a', { hp: 1 })], definition({ fields: FIELDS }, bad))).toMatchObject([
      { view: 'cards', entries: [{ actions: [], fields: [{ cell: { kind: 'text', text: '1' } }] }] },
    ]);
  });

  it('replaces one value in a record and leaves the rest', () => {
    const value = { hp: 3, gear: [{ name: 'cap', armor: 1 }, { name: 'boots', armor: 2 }] };
    expect(withValueAt(value, ['gear', 1, 'armor'], 5)).toEqual({
      hp: 3, gear: [{ name: 'cap', armor: 1 }, { name: 'boots', armor: 5 }],
    });
    expect(withValueAt(4, [], 6)).toBe(6);
    expect(value.gear[1]!.armor).toBe(2);
  });

  it('names whose values they are, and where a picture can go', () => {
    const owners = [{ ext_uid: 'demo', character_id: 'c1', name: 'Mira' }];
    const records = [rec('look', { face: '', seen: ['a-1'] })];
    const definitions = definition({ fields: [{ name: 'face', type: 'image' }, { name: 'seen', type: 'images' }, { name: 'hp' }] });
    expect(stateSections(records, definitions, [], [], owners)[0]!.title).toBe('Mira: Stats');
    const places = picturePlaces(records, definitions, owners);
    expect(places.map((place) => place.label)).toEqual(['Mira: look: Face', 'Mira: look: Seen']);
    expect(withPicture(places[0]!, 'b-1')).toEqual({ face: 'b-1', seen: ['a-1'] });
    expect(withPicture(places[1]!, 'a-1')).toEqual({ face: '', seen: ['a-1'] });
  });

  it('takes action values only from the record and bounds the text', () => {
    expect(fillActionText('{constructor} {__proto__} {entry}', 'x', {})).toBe('{constructor} {__proto__} x');
    expect(fillActionText('{long}', 'x', { long: 'y'.repeat(5000) })).toHaveLength(2000);
  });
});
