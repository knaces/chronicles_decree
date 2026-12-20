import { describe, expect, it } from 'vitest';
import type {
  ExtensionDefinitionView,
  ExtensionNamespaceDef,
  ExtensionRecord,
} from '@/stores';
import {
  extensionColumns,
  extensionDisplayTitle,
  extensionRawJson,
  extensionTableRows,
  formatExtensionValue,
  humanizeFieldName,
  isUndefinedNamespace,
  namespaceDefinition,
  rawExtensionRecord,
  readFieldValue,
} from '../extension-helpers';

const TIMESTAMP = Date.parse('2026-01-01T00:00:00.000Z');

function makeRecord(overrides: Partial<ExtensionRecord> & { entry: string }): ExtensionRecord {
  return {
    ext_uid: 'demo.stats',
    namespace: 'stats',
    value: { hp: 12, mood: 'wary' },
    revision: 1,
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
    ...overrides,
  };
}

const namespaceDefs: ExtensionNamespaceDef[] = [
  {
    name: 'stats',
    label: 'Stats',
    fields: [
      { name: 'hp', type: 'number', label: 'HP' },
      { name: 'mood', type: 'string', label: 'Mood' },
    ],
    columns: ['hp', 'mood'],
  },
  {
    name: 'fields_only',
    label: 'Fields only',
    fields: [{ name: 'mana', label: 'Mana' }],
  },
];

const definition: ExtensionDefinitionView = {
  ext_uid: 'demo.stats',
  title: 'Demo Stats',
  namespaces: namespaceDefs,
};

describe('extension viewer helpers', () => {
  it('builds columns from namespace columns/fields, else infers record keys', () => {
    const records = [makeRecord({ entry: 'hero' })];
    const statsNs = namespaceDefinition(definition, 'stats');
    expect(extensionColumns(definition, statsNs, records)).toEqual([
      { key: 'hp', label: 'HP', type: 'number' },
      { key: 'mood', label: 'Mood', type: 'string' },
    ]);

    const fieldsOnly = extensionColumns(definition, namespaceDefinition(definition, 'fields_only'), []);
    expect(fieldsOnly).toEqual([{ key: 'mana', label: 'Mana' }]);

    const inferred = extensionColumns(null, null, [
      makeRecord({ entry: 'a', value: { mood: 'calm', hp: 3 } }),
      makeRecord({ entry: 'b', value: { extra: true } }),
    ]);
    expect(inferred.map((col) => col.key)).toEqual(['extra', 'hp', 'mood']);
    expect(inferred.find((col) => col.key === 'hp')?.label).toBe('Hp');

    const nonObject = extensionColumns(null, null, [makeRecord({ entry: 'raw', value: 'plain' })]);
    expect(nonObject).toEqual([]);
  });

  it('tolerates malformed namespace definitions and fields', () => {
    const malformed: ExtensionDefinitionView = {
      ext_uid: 'bad.ext',
      title: 42,
      namespaces: [{ name: 'broken', label: 'Broken', fields: 'nope', columns: [1, 'hp'] }],
    };
    const ns = namespaceDefinition(malformed, 'broken');
    expect(extensionColumns(malformed, ns, [makeRecord({ entry: 'x' })])).toEqual([
      { key: 'hp', label: 'Hp' },
    ]);
    expect(extensionColumns(malformed, null, [makeRecord({ entry: 'x' })])).toEqual([
      { key: 'hp', label: 'Hp' },
      { key: 'mood', label: 'Mood' },
    ]);
    expect(extensionColumns(malformed, null, [])).toEqual([]);
  });

  it('reads nested fields and formats values for table cells', () => {
    expect(readFieldValue({ hp: 12, nested: { mood: 'wary' } }, 'hp')).toBe(12);
    expect(readFieldValue({ nested: { mood: 'wary' } }, 'nested.mood')).toBe('wary');
    expect(readFieldValue({ list: [1, 2] }, 'list.1')).toBe(2);
    expect(readFieldValue({ hp: 12 }, 'missing')).toBeUndefined();
    expect(readFieldValue('plain', 'x')).toBeUndefined();

    expect(formatExtensionValue(undefined)).toBe('');
    expect(formatExtensionValue(null)).toBe('--');
    expect(formatExtensionValue('wary')).toBe('wary');
    expect(formatExtensionValue(12)).toBe('12');
    expect(formatExtensionValue(false)).toBe('false');
    expect(formatExtensionValue({ a: 1 })).toBe('{"a":1}');

    const rows = extensionTableRows([makeRecord({ entry: 'hero', revision: 3 })], [
      { key: 'hp', label: 'HP' },
      { key: 'missing', label: 'Missing' },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.entry).toBe('hero');
    expect(rows[0]?.revision).toBe(3);
    expect(rows[0]?.updated_at).toBe(TIMESTAMP);
    expect(rows[0]?.cells).toEqual({ hp: '12', missing: '' });
  });

  it('handles titles, raw JSON, and missing-definition fallback flags', () => {
    expect(extensionDisplayTitle(definition, 'demo.stats')).toBe('Demo Stats');
    expect(extensionDisplayTitle(null, 'demo.stats')).toBe('demo.stats');
    expect(extensionDisplayTitle({ ext_uid: 'x', namespaces: [] }, 'x')).toBe('x');
    expect(humanizeFieldName('body_temp')).toBe('Body temp');
    expect(extensionRawJson({ a: 1 })).toBe('{\n  "a": 1\n}');

    const records = [makeRecord({ entry: 'hero', value: 'plain' })];
    expect(isUndefinedNamespace(null, 'stats', records)).toBe(true);
    expect(isUndefinedNamespace(definition, 'stats', records)).toBe(false);
    expect(isUndefinedNamespace(definition, 'unknown', records)).toBe(false);

    const raw = rawExtensionRecord(records[0]!);
    expect(raw).toMatchObject({
      ext_uid: 'demo.stats',
      namespace: 'stats',
      entry: 'hero',
      value: 'plain',
      revision: 1,
      created_at: TIMESTAMP,
      updated_at: TIMESTAMP,
    });
  });
});
