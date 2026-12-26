import { describe, expect, it } from 'vitest';
import * as core from '../storage/storage-core';
import type { JsonObject } from '@/contracts/common';

const card = (): JsonObject => ({
  ext_uid: 'demo',
  'x-note': 'kept',
  namespaces: [
    {
      name: 'people',
      section: 'kept',
      fields: [
        { name: 'hp', type: 'integer', default: 20, min: 0, max: 'max_hp' },
        { name: 'max_hp', type: 'integer', default: 20 },
        { name: 'status', type: 'string', label: 'Status' },
      ],
      schema: {
        type: 'object',
        properties: { hp: { type: 'integer', minimum: 0 }, max_hp: { type: 'integer' }, status: { type: 'string', maxLength: 9 } },
        required: ['hp'],
        additionalProperties: false,
      },
    },
    { name: 'world' },
  ],
  displays: [
    { name: 'a', data: 'people', fields: ['status', 'hp'] },
    { name: 'b', data: 'world' },
  ],
  commands: [{ name: 'person', target: 'people' }, { name: 'note' }],
  init: { people: { Mira: { hp: 5, status: 'fine' } }, world: { place: 'Harrow' } },
});

describe('storage definition edits', () => {
  it('reads only what the form can show', () => {
    expect(core.cardStorages(undefined)).toEqual([]);
    expect(core.cardStorages([card()])).toEqual([card()]);
    for (const bad of [{}, ['x'], [{ namespaces: {} }], [{ namespaces: [{ fields: [1] }] }], [{ init: { a: 1 } }]]) {
      expect(core.cardStorages(bad)).toBeNull();
    }
  });

  it('gives back the same card when an edit is undone', () => {
    const renamed = core.renameTable(card(), 0, 'crew');
    expect(core.renameTable(renamed, 0, 'people')).toEqual(card());
    const field = core.renameField(card(), 0, 0, 'health');
    expect(core.renameField(field, 0, 0, 'hp')).toEqual(card());
    expect(core.removeField(core.addField(card(), 0), 0, 3)).toEqual(card());
    expect(core.removeTable(core.addTable(card()), 2)).toEqual(card());
    expect(core.removeDisplay(core.addDisplay(card()), 2)).toEqual(card());
    expect(core.moveTable(core.moveTable(card(), 0, 1), 1, 0)).toEqual(card());
    expect(core.tablesOf(core.moveTable(card(), 1, 0))[0]).toEqual(core.tablesOf(card())[1]);
    expect(core.removeEntry(core.addEntry(card(), core.tablesOf(card())[0]!), 'people', 'New entry')).toEqual(card());
  });

  it('follows a new table name everywhere', () => {
    const next = core.renameTable(card(), 0, 'crew');
    expect(core.displaysIn(next)[0]!.data).toBe('crew');
    expect((next.commands as JsonObject[])[0]!.target).toBe('crew');
    expect(Object.keys(next.init as JsonObject)).toEqual(['crew', 'world']);
  });

  it('follows a new field name in bounds, displays, entries and the schema', () => {
    const next = core.renameField(core.renameField(card(), 0, 0, 'health'), 0, 1, 'most');
    const table = core.tablesOf(next)[0]!;
    expect(core.fieldsOf(table)[0]).toMatchObject({ name: 'health', max: 'most' });
    expect(core.displaysIn(next)[0]!.fields).toEqual(['status', 'health']);
    expect(core.entriesOf(next, 'people').Mira).toEqual({ health: 5, status: 'fine' });
    expect(table.schema).toMatchObject({ required: ['health'] });
    expect(Object.keys((table.schema as JsonObject).properties as JsonObject)).toEqual(['health', 'most', 'status']);
  });

  it('takes a deleted table or field out of everything that names it', () => {
    const noField = core.removeField(card(), 0, 1);
    expect(core.fieldsOf(core.tablesOf(noField)[0])[0]).not.toHaveProperty('max');
    const noTable = core.removeTable(card(), 0);
    expect(core.displaysIn(noTable)).toEqual([{ name: 'b', data: 'world' }]);
    expect(noTable.commands).toEqual([{ name: 'note' }]);
    expect(noTable.init).toEqual({ world: { place: 'Harrow' } });
    const empty = core.removeTable(core.patched(noTable, { commands: undefined, 'x-note': undefined }), 0);
    expect(empty).toEqual({ ext_uid: 'demo' });
    expect(core.isBareStorage(empty)).toBe(true);
  });

  it('keeps the schema in step, so a new or changed field can be stored', () => {
    const rules = (def: JsonObject) => (core.tablesOf(def)[0]!.schema as JsonObject).properties as JsonObject;
    expect(rules(core.addField(card(), 0)).field).toEqual({ type: 'string' });
    expect(rules(core.setFieldType(card(), 0, 2, 'array')).status).toEqual({ type: 'array' });
    expect(rules(core.setField(card(), 0, 0, { min: -5 })).hp).toEqual({ type: 'integer', minimum: -5 });
    expect(rules(core.setField(card(), 0, 0, { min: undefined })).hp).toEqual({ type: 'integer' });
    expect(rules(core.setField(card(), 0, 2, { label: 'State' })).status).toEqual({ type: 'string', maxLength: 9 });
  });

  it('drops the default and bounds a new type cannot have', () => {
    const next = core.fieldsOf(core.tablesOf(core.setFieldType(card(), 0, 0, 'string'))[0])[0];
    expect(next).toEqual({ name: 'hp', type: 'string' });
  });

  it('reads a bound as a number or another field', () => {
    expect(core.boundOf(' 12 ')).toBe(12);
    expect(core.boundOf('')).toBeUndefined();
    expect(core.boundError('max_hp', ['max_hp'])).toBe('');
    expect(core.boundError('nope', ['max_hp'])).not.toBe('');
  });

  it('names a storage after its card, within what the server takes', () => {
    expect(core.newStorage('The Lantern Road!').ext_uid).toBe('the-lantern-road');
    expect(core.newStorage('\u3042').ext_uid).toBe('card');
    expect(core.newStorage('x'.repeat(90)).ext_uid).toHaveLength(48);
  });

  it('previews an empty table with an example that its schema cannot refuse', () => {
    const { definition, example } = core.previewDefinition(core.patched(card(), { init: undefined }), core.displaysIn(card())[0]!);
    expect(example).toBe(true);
    expect(definition.displays).toHaveLength(1);
    expect(core.tablesOf(definition)[0]).not.toHaveProperty('schema');
    expect(core.entriesOf(definition, 'people').Example).toEqual({ hp: 20, max_hp: 20, status: 'Status' });
    expect(core.previewDefinition(card(), core.displaysIn(card())[0]!).example).toBe(false);
  });

  it('writes a layout to start from', () => {
    expect(core.starterLayout(core.tablesOf(card())[0], ['hp'])).toBe([
      '<h3>{{= entry }}</h3>',
      '<div class="row"><small>Hp</small><span>{{= value.hp }} / {{= value.max_hp }}</span></div>',
      '<progress value="{{= value.hp }}" max="{{= value.max_hp }}"></progress>',
    ].join('\n'));
  });

  it('shows the command that writes to a table', () => {
    expect(core.writeCommand(card(), core.tablesOf(card())[0]!)).toBe('/person <entry> update {"hp": 5}');
    expect(core.writeCommand(card(), core.tablesOf(card())[1]!)).toBe('/store demo world <entry> update {}');
  });
});
