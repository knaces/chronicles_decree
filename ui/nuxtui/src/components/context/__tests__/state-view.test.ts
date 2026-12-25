import { describe, expect, it } from 'vitest';
import type { ExtensionRecordView } from '@/contracts/wire.generated';
import { fillActionText, stateSections } from '../state-view';

const rec = (entry: string, value: unknown, namespace = 'stats'): ExtensionRecordView => ({
  ext_uid: 'demo', namespace, entry, value, revision: 1, created_at: 1, updated_at: 1,
});
const definition = (namespace: Record<string, unknown>) => [
  { ext_uid: 'demo', name: 'Demo', namespaces: [{ name: 'stats', ...namespace }] },
];
const FIELDS = [
  { name: 'hp', label: 'HP' }, { name: 'max_hp' }, { name: 'items' }, { name: 'awake' },
];

describe('stateSections', () => {
  it('shows any record without a declared display', () => {
    const [section] = stateSections(
      [rec('hero', { hp: 3, awake: true, items: ['rope', 2], deep: { a: 1 } })],
      definition({}),
    );
    expect(section).toMatchObject({ title: 'stats', view: 'cards', undeclared: false });
    expect(section!.entries[0]!.fields.map((field) => [field.label, field.cell.kind, field.cell.text])).toEqual([
      ['Hp', 'text', '3'], ['Awake', 'text', 'Yes'], ['Items', 'badges', 'rope, 2'], ['Deep', 'text', '{"a":1}'],
    ]);
    expect(stateSections([rec('day', 4)], definition({}))[0]!.entries[0]!.fields[0]!.cell.text).toBe('4');
  });

  it('follows columns, meters, and actions of the card', () => {
    const [section] = stateSections(
      [rec('Mira', { hp: 12, max_hp: 10, items: ['rope'] })],
      definition({
        label: 'Party', fields: FIELDS, columns: ['items', 'hp'],
        display: { view: 'table', meters: { hp: { max: 'max_hp' } }, actions: [{ label: 'Use', text: '{entry} uses {items} {nope}' }] },
      }),
    );
    expect(section).toMatchObject({ title: 'Party', view: 'table' });
    const entry = section!.entries[0]!;
    expect(entry.fields.map((field) => field.key)).toEqual(['items', 'hp']);
    expect(entry.fields[1]!.cell).toEqual({ kind: 'meter', value: 10, max: 10, text: '12 / 10' });
    expect(entry.actions).toEqual([{ label: 'Use', text: 'Mira uses rope {nope}' }]);
  });

  it('hides hidden namespaces, marks undeclared ones, and survives malformed displays', () => {
    expect(stateSections([rec('a', 1)], definition({ display: { view: 'hidden' } }))).toEqual([]);
    expect(stateSections([rec('a', 1)], [])[0]).toMatchObject({ undeclared: true, view: 'cards' });
    const bad = { view: 'script', meters: [], actions: [{ label: 1 }, 'x', { label: 'a' }] };
    expect(stateSections([rec('a', { hp: 1 })], definition({ fields: FIELDS, display: bad }))[0]).toMatchObject({
      view: 'cards', entries: [{ actions: [], fields: [{ cell: { kind: 'text', text: '1' } }] }],
    });
  });

  it('takes action values only from the record and bounds the text', () => {
    expect(fillActionText('{constructor} {__proto__} {entry}', 'x', {})).toBe('{constructor} {__proto__} x');
    expect(fillActionText('{long}', 'x', { long: 'y'.repeat(5000) })).toHaveLength(2000);
  });
});
