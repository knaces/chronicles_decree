// Edits of a card's storage definition (`data.extensions[]`): its tables
// (`namespaces`) with their fields, the entries a new chat starts with
// (`init`), and its displays. Every edit takes the definition as the card has
// it and changes only what it is about, so keys the form does not show stay.
// What names a table or a field (displays, bounds, commands, starting entries,
// the table's schema) follows a new name and goes with a deleted one.
import { cloneValue, isPlainJsonObject } from '@/shared/json';
import { humanizeFieldName } from '@/shared/field-name';
import { moveArrayItem } from '../editor-helpers';
import type { JsonObject } from '@/contracts/common';

export const FIELD_TYPES = [
  { value: 'integer', label: 'Whole number' },
  { value: 'number', label: 'Number' },
  { value: 'string', label: 'Text' },
  { value: 'boolean', label: 'Yes or no' },
  { value: 'array', label: 'List' },
  { value: 'object', label: 'Group (JSON)' },
  { value: 'image', label: 'Picture' },
  { value: 'images', label: 'Pictures' },
];
export const MAX_ACTIONS = 6;
export const MAX_DISPLAYS = 16;

const NAME = /^[a-z][a-z0-9._-]{0,63}$/;

type ListKey = 'namespaces' | 'displays';

function objects(value: unknown): JsonObject[] | null {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) && value.every(isPlainJsonObject) ? value : null;
}

/** The card's definitions, or null when they are not in a form to edit here. */
export function cardStorages(raw: unknown): JsonObject[] | null {
  const list = objects(raw);
  const readable = list?.every(
    (def) =>
      objects(def.namespaces)?.every((table) => objects(table.fields)) &&
      objects(def.displays)?.every((display) => objects(display.actions)) &&
      objects(def.commands) &&
      (def.init === undefined || (isPlainJsonObject(def.init) && Object.values(def.init).every(isPlainJsonObject))),
  );
  return readable ? list : null;
}

export const tablesOf = (def: JsonObject): JsonObject[] => objects(def.namespaces) ?? [];
export const displaysIn = (def: JsonObject): JsonObject[] => objects(def.displays) ?? [];
export const fieldsOf = (table: JsonObject | undefined): JsonObject[] => objects(table?.fields) ?? [];
export const actionsOf = (display: JsonObject): JsonObject[] => objects(display.actions) ?? [];
export const text = (value: unknown): string => (typeof value === 'string' ? value : '');
export const titleOf = (item: JsonObject): string => text(item.label) || humanizeFieldName(text(item.name)) || 'Unnamed';

/** The object with `changes` on top; a change to undefined takes the key out. */
export function patched(item: JsonObject, changes: Record<string, unknown>): JsonObject {
  const next: Record<string, unknown> = { ...item, ...changes };
  for (const [key, value] of Object.entries(changes)) if (value === undefined) delete next[key];
  return next as JsonObject;
}

/** The object with one key named anew, in its old place. */
function renamedKey(item: JsonObject, from: string, to: string): JsonObject {
  if (!Object.hasOwn(item, from)) return item;
  return Object.fromEntries(Object.entries(item).map(([key, value]) => [key === from ? to : key, value])) as JsonObject;
}

function withoutKey(item: JsonObject, key: string): JsonObject {
  return Object.hasOwn(item, key) ? patched(item, { [key]: undefined }) : item;
}

/** A list or object that has become empty leaves the card. */
const unlessEmpty = (value: object): object | undefined => (Object.keys(value).length > 0 ? value : undefined);

function withList(def: JsonObject, key: ListKey, change: (list: JsonObject[]) => JsonObject[]): JsonObject {
  return patched(def, { [key]: unlessEmpty(change(objects(def[key]) ?? [])) });
}

const at = (index: number, change: (item: JsonObject) => JsonObject) => (list: JsonObject[]) =>
  list.map((item, i) => (i === index ? change(item) : item));
const without = (index: number) => (list: JsonObject[]) => list.filter((_, i) => i !== index);
const moved = (from: number, to: number) => (list: JsonObject[]) =>
  moveArrayItem(list, from, to);

/** Free name for a new part: `item`, `item_2`, `item_3`. */
export function freeName(base: string, taken: readonly string[]): string {
  if (!taken.includes(base)) return base;
  let n = 2;
  while (taken.includes(`${base}_${n}`)) n += 1;
  return `${base}_${n}`;
}
const names = (items: readonly JsonObject[]): string[] => items.map((item) => text(item.name));

// --- Names -------------------------------------------------------------------

/** What is typed as the name of a table or display, as commands can write it. */
export const cleanName = (typed: string): string => typed.trim().toLowerCase().replace(/\s+/g, '_');

export function nameError(name: string, others: readonly string[]): string {
  if (!NAME.test(name)) return 'Start with a letter; then letters, digits, _ - and . only';
  return others.includes(name) ? 'This name is taken' : '';
}

export function plainNameError(name: string, others: readonly string[]): string {
  if (!name) return 'A name is required';
  return others.includes(name) ? 'This name is taken' : '';
}

export const namesBeside = (items: readonly JsonObject[], index: number): string[] =>
  names(items.filter((_, i) => i !== index));

/** The storage a card gets with its first table. */
export function newStorage(cardName: string): JsonObject {
  const uid = cardName.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '');
  return { ext_uid: uid || 'card', name: cardName.trim() || 'Stored data' };
}

/** Nothing but its name: a storage that has no reason to stay in the card. */
export const isBareStorage = (def: JsonObject): boolean =>
  Object.keys(def).every((key) => key === 'ext_uid' || key === 'name');

// --- Tables ------------------------------------------------------------------

export function addTable(def: JsonObject): JsonObject {
  return withList(def, 'namespaces', (list) => [...list, { name: freeName('table', names(list)) }]);
}

export const setTable = (def: JsonObject, index: number, changes: Record<string, unknown>): JsonObject =>
  withList(def, 'namespaces', at(index, (table) => patched(table, changes)));

export const moveTable = (def: JsonObject, from: number, to: number): JsonObject =>
  withList(def, 'namespaces', moved(from, to));

export function duplicateTable(def: JsonObject, index: number): JsonObject {
  return withList(def, 'namespaces', (list) => {
    const copy = patched(cloneValue(list[index]!), { name: freeName(`${text(list[index]!.name)}_copy`, names(list)) });
    return [...list.slice(0, index + 1), copy, ...list.slice(index + 1)];
  });
}

export function renameTable(def: JsonObject, index: number, name: string): JsonObject {
  const old = text(tablesOf(def)[index]?.name);
  const follow = (key: string) => (item: JsonObject) => (item[key] === old ? patched(item, { [key]: name }) : item);
  return patched(setTable(def, index, { name }), {
    ...(def.displays && { displays: displaysIn(def).map(follow('data')) }),
    ...(def.commands && { commands: (objects(def.commands) ?? []).map(follow('target')) }),
    ...(isPlainJsonObject(def.init) && { init: renamedKey(def.init, old, name) }),
  });
}

export function removeTable(def: JsonObject, index: number): JsonObject {
  const old = text(tablesOf(def)[index]?.name);
  const keep = (key: string) => (item: JsonObject) => item[key] !== old;
  return patched(withList(def, 'namespaces', without(index)), {
    ...(def.displays && { displays: unlessEmpty(displaysIn(def).filter(keep('data'))) }),
    ...(def.commands && { commands: unlessEmpty((objects(def.commands) ?? []).filter(keep('target'))) }),
    ...(isPlainJsonObject(def.init) && { init: unlessEmpty(withoutKey(def.init, old)) }),
  });
}

// --- Fields ------------------------------------------------------------------

function withFields(def: JsonObject, table: number, change: (list: JsonObject[]) => JsonObject[]): JsonObject {
  return setTable(def, table, { fields: unlessEmpty(change(fieldsOf(tablesOf(def)[table]))) });
}

/** Change the schema's rule for a field, where the table has a schema with fields. */
function withRule(
  def: JsonObject,
  table: number,
  change: (properties: JsonObject, schema: JsonObject) => JsonObject,
): JsonObject {
  const schema = tablesOf(def)[table]?.schema;
  if (!isPlainJsonObject(schema) || !isPlainJsonObject(schema.properties)) return def;
  const next = change(schema.properties, schema);
  return next === schema ? def : setTable(def, table, { schema: next });
}

export function addField(def: JsonObject, table: number): JsonObject {
  const name = freeName('field', names(fieldsOf(tablesOf(def)[table])));
  const next = withFields(def, table, (list) => [...list, { name, type: 'string' }]);
  return withRule(next, table, (properties, schema) =>
    properties[name] ? schema : patched(schema, { properties: { ...properties, [name]: { type: 'string' } } }));
}

export const moveField = (def: JsonObject, table: number, from: number, to: number): JsonObject =>
  withFields(def, table, moved(from, to));

export function duplicateField(def: JsonObject, table: number, index: number): JsonObject {
  const list = fieldsOf(tablesOf(def)[table]);
  const from = text(list[index]?.name);
  const name = freeName(`${from}_copy`, names(list));
  const next = withFields(def, table, () => [
    ...list.slice(0, index + 1), patched(cloneValue(list[index]!), { name }), ...list.slice(index + 1),
  ]);
  return withRule(next, table, (properties, schema) =>
    patched(schema, { properties: { ...properties, [name]: cloneValue(properties[from] ?? {}) } }));
}

/** Follow a field that is renamed, or deleted (`to` undefined), where its table is used. */
function followField(def: JsonObject, table: number, from: string, to: string | undefined): JsonObject {
  const owner = text(tablesOf(def)[table]?.name);
  const key = (item: JsonObject) => (to === undefined ? withoutKey(item, from) : renamedKey(item, from, to));
  const swap = (list: unknown): unknown =>
    Array.isArray(list) ? list.flatMap((name) => (name === from ? (to ?? []) : name)) : list;
  let next = withFields(def, table, (list) =>
    list.map((field) => {
      const bounds = Object.fromEntries(['min', 'max'].filter((bound) => field[bound] === from).map((bound) => [bound, to]));
      return Object.keys(bounds).length > 0 ? patched(field, bounds) : field;
    }));
  next = withRule(next, table, (properties, schema) =>
    patched(schema, { properties: key(properties), ...(schema.required ? { required: swap(schema.required) } : {}) }));
  if (def.displays) {
    next = withList(next, 'displays', (list) =>
      list.map((display) => {
        if (display.data !== owner || !Array.isArray(display.fields) || !display.fields.includes(from)) return display;
        return patched(display, { fields: unlessEmpty(swap(display.fields) as unknown[]) });
      }));
  }
  const entries = isPlainJsonObject(def.init) ? def.init[owner] : undefined;
  if (isPlainJsonObject(entries)) {
    next = withEntries(next, owner, (list) =>
      Object.fromEntries(Object.entries(list).map(([entry, value]) => [entry, isPlainJsonObject(value) ? key(value) : value])) as JsonObject);
  }
  return next;
}

export function renameField(def: JsonObject, table: number, index: number, name: string): JsonObject {
  const from = text(fieldsOf(tablesOf(def)[table])[index]?.name);
  return followField(withFields(def, table, at(index, (field) => patched(field, { name }))), table, from, name);
}

export function removeField(def: JsonObject, table: number, index: number): JsonObject {
  const from = text(fieldsOf(tablesOf(def)[table])[index]?.name);
  return followField(withFields(def, table, without(index)), table, from, undefined);
}

/** What a field's value is in JSON: a picture is named by its id or tags. */
const jsonType = (type: string): string => (type === 'image' ? 'string' : type === 'images' ? 'array' : type);

export const isNumeric = (type: unknown): boolean => type === 'number' || type === 'integer';

/** Whether a value is of a field's type; without a type, any is. */
export function fitsType(declared: unknown, value: unknown): boolean {
  const type = typeof declared === 'string' ? jsonType(declared) : declared;
  if (type === 'integer') return Number.isInteger(value);
  if (type === 'array') return Array.isArray(value);
  if (type === 'object') return isPlainJsonObject(value);
  return typeof type !== 'string' || !type || typeof value === type;
}

export function setField(def: JsonObject, table: number, index: number, changes: Record<string, unknown>): JsonObject {
  const field = fieldsOf(tablesOf(def)[table])[index];
  if (!field) return def;
  const next = withFields(def, table, at(index, (item) => patched(item, changes)));
  return withRule(next, table, (properties, schema) => {
    const name = text(field.name);
    let rule = properties[name];
    if (!isPlainJsonObject(rule)) return schema;
    const before = rule;
    if (typeof changes.type === 'string' && rule.type !== undefined && rule.type !== jsonType(changes.type)) rule = { type: jsonType(changes.type) };
    // A schema that repeats a bound would go on refusing what the field now allows.
    for (const [bound, key] of [['min', 'minimum'], ['max', 'maximum']] as const) {
      if (!(bound in changes) || rule[key] === undefined || rule[key] !== field[bound]) continue;
      rule = patched(rule, { [key]: typeof changes[bound] === 'number' ? changes[bound] : undefined });
    }
    return rule === before ? schema : patched(schema, { properties: { ...properties, [name]: rule } });
  });
}

/** Another type; the default and bounds stay where they still make sense. */
export function setFieldType(def: JsonObject, table: number, index: number, type: string): JsonObject {
  const field = fieldsOf(tablesOf(def)[table])[index];
  return setField(def, table, index, {
    type,
    ...(field?.default !== undefined && !fitsType(type, field.default) && { default: undefined }),
    ...(!isNumeric(type) && { min: undefined, max: undefined }),
  });
}

/** A typed bound: a number, the name of another field, or nothing. */
export function boundOf(typed: string): number | string | undefined {
  const trimmed = typed.trim();
  if (!trimmed) return undefined;
  return Number.isFinite(Number(trimmed)) ? Number(trimmed) : trimmed;
}

export function boundError(typed: string, others: readonly string[]): string {
  const bound = boundOf(typed);
  return typeof bound === 'string' && !others.includes(bound) ? 'A number, or the name of another field of this table' : '';
}

export function valueText(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (Array.isArray(value)) return value.length > 0 ? value.map(valueText).join(', ') : 'empty';
  if (typeof value === 'object') return JSON.stringify(value);
  return value === '' ? 'empty' : String(value);
}

export function fieldSummary(field: JsonObject): string {
  const type = FIELD_TYPES.find((item) => item.value === field.type)?.label ?? 'Any value';
  const { min, max } = field;
  const range =
    min !== undefined && max !== undefined ? `${min} to ${max}`
    : min !== undefined ? `at least ${min}`
    : max !== undefined ? `at most ${max}`
    : '';
  return [type, field.default === undefined ? '' : `starts at ${valueText(field.default)}`, range].filter(Boolean).join(', ');
}

const counted = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export function tableSummary(def: JsonObject, table: JsonObject): string {
  const entries = Object.keys(entriesOf(def, text(table.name))).length;
  return [
    counted(fieldsOf(table).length, 'field'),
    entries > 0 ? counted(entries, 'starting entry', 'starting entries') : '',
    text(table.description),
  ].filter(Boolean).join(' - ');
}

// --- Starting entries ----------------------------------------------------------

export function entriesOf(def: JsonObject, table: string): JsonObject {
  const entries = isPlainJsonObject(def.init) && Object.hasOwn(def.init, table) ? def.init[table] : undefined;
  return isPlainJsonObject(entries) ? entries : {};
}

function withEntries(def: JsonObject, table: string, change: (entries: JsonObject) => JsonObject): JsonObject {
  const init = isPlainJsonObject(def.init) ? def.init : {};
  return patched(def, { init: unlessEmpty(patched(init, { [table]: unlessEmpty(change(entriesOf(def, table))) })) });
}

/** What an entry starts with: every field that has a default. */
export function defaultsOf(table: JsonObject): JsonObject {
  return Object.fromEntries(
    fieldsOf(table).filter((field) => field.default !== undefined).map((field) => [text(field.name), cloneValue(field.default)]),
  ) as JsonObject;
}

export function addEntry(def: JsonObject, table: JsonObject): JsonObject {
  const value = fieldsOf(table).length > 0 ? defaultsOf(table) : '';
  return withEntries(def, text(table.name), (entries) => {
    let name = 'New entry';
    for (let n = 2; Object.hasOwn(entries, name); n += 1) name = `New entry ${n}`;
    return { ...entries, [name]: value };
  });
}

export const setEntry = (def: JsonObject, table: string, entry: string, value: unknown): JsonObject =>
  withEntries(def, table, (entries) => ({ ...entries, [entry]: value }) as JsonObject);

export const renameEntry = (def: JsonObject, table: string, from: string, to: string): JsonObject =>
  withEntries(def, table, (entries) => renamedKey(entries, from, to));

export const removeEntry = (def: JsonObject, table: string, entry: string): JsonObject =>
  withEntries(def, table, (entries) => withoutKey(entries, entry));

export function duplicateEntry(def: JsonObject, table: string, entry: string): JsonObject {
  return withEntries(def, table, (entries) => {
    let name = `${entry} copy`;
    for (let n = 2; Object.hasOwn(entries, name); n += 1) name = `${entry} copy ${n}`;
    return Object.fromEntries(
      Object.entries(entries).flatMap(([key, value]) => (key === entry ? [[key, value], [name, cloneValue(value)]] : [[key, value]])),
    ) as JsonObject;
  });
}

export interface EntryField {
  name: string;
  label: string;
  type: string;
  value: unknown;
}

/** The fields of an entry: the declared ones, then what else it holds. */
export function entryFields(table: JsonObject, value: JsonObject): EntryField[] {
  const declared = fieldsOf(table);
  const known = names(declared);
  return [
    ...declared.map((field) => ({
      name: text(field.name), label: titleOf(field), type: text(field.type), value: Object.hasOwn(value, text(field.name)) ? value[text(field.name)] : undefined,
    })),
    ...Object.keys(value).filter((key) => !known.includes(key)).map((key) => ({
      name: key, label: humanizeFieldName(key), type: '', value: value[key],
    })),
  ];
}

export function entrySummary(value: unknown): string {
  if (!isPlainJsonObject(value)) return valueText(value);
  return Object.entries(value).map(([key, item]) => `${humanizeFieldName(key)} ${valueText(item)}`).join(', ');
}

// --- Displays ------------------------------------------------------------------

export function addDisplay(def: JsonObject): JsonObject {
  const shown = displaysIn(def).map((display) => display.data);
  const tables = names(tablesOf(def));
  const data = tables.find((name) => !shown.includes(name)) ?? tables[0];
  if (!data) return def;
  return withList(def, 'displays', (list) => [...list, { name: freeName(data, names(list)), data }]);
}

export const setDisplay = (def: JsonObject, index: number, changes: Record<string, unknown>): JsonObject =>
  withList(def, 'displays', at(index, (display) => patched(display, changes)));

/** Show another table; the chosen fields were the old one's. */
export const setDisplayTable = (def: JsonObject, index: number, table: string): JsonObject =>
  setDisplay(def, index, { data: table, fields: undefined });

export const moveDisplay = (def: JsonObject, from: number, to: number): JsonObject =>
  withList(def, 'displays', moved(from, to));

export const removeDisplay = (def: JsonObject, index: number): JsonObject =>
  withList(def, 'displays', without(index));

export function duplicateDisplay(def: JsonObject, index: number): JsonObject {
  return withList(def, 'displays', (list) => {
    const copy = patched(cloneValue(list[index]!), { name: freeName(`${text(list[index]!.name)}_copy`, names(list)) });
    return [...list.slice(0, index + 1), copy, ...list.slice(index + 1)];
  });
}

export function displayTitle(def: JsonObject, display: JsonObject): string {
  const table = tablesOf(def).find((item) => item.name === display.data);
  return text(display.label) || (table ? titleOf(table) : humanizeFieldName(text(display.name)));
}

export function displaySummary(def: JsonObject, display: JsonObject): string {
  const table = tablesOf(def).find((item) => item.name === display.data);
  const buttons = actionsOf(display).length;
  return [
    `shows ${table ? titleOf(table) : text(display.data) || 'nothing'}`,
    display.layout ? 'own layout' : display.view === 'table' ? 'as a table' : 'as cards',
    display.show === false ? 'closed at start' : 'open at start',
    buttons > 0 ? counted(buttons, 'button') : '',
  ].filter(Boolean).join(', ');
}

export const setActions = (def: JsonObject, index: number, change: (list: JsonObject[]) => JsonObject[]): JsonObject =>
  setDisplay(def, index, { actions: unlessEmpty(change(actionsOf(displaysIn(def)[index]!))) });

/** A layout to start from, showing what the plain cards show. */
export function starterLayout(table: JsonObject | undefined, chosen: unknown): string {
  const all = fieldsOf(table);
  const fields = Array.isArray(chosen) ? all.filter((field) => chosen.includes(field.name)) : all;
  const escape = (label: string): string => label.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  // Only a plain name can be written after `value.`.
  const lines = fields.filter((field) => /^[A-Za-z_]\w*$/.test(text(field.name))).flatMap((field) => {
    const value = `value.${text(field.name)}`;
    const max = typeof field.max === 'string' ? `value.${field.max}` : field.max;
    const of = max === undefined ? '' : ` / ${typeof max === 'number' ? max : `{{= ${max} }}`}`;
    if (field.type === 'image' || field.type === 'images') {
      return [`<img${field.type === 'image' ? ' class="big"' : ''} src="{{= ${value} }}">`];
    }
    return [
      `<div class="row"><small>${escape(titleOf(field))}</small><span>{{= ${value} }}${of}</span></div>`,
      ...(max === undefined ? [] : [`<progress value="{{= ${value} }}" max="${typeof max === 'number' ? max : `{{= ${max} }}`}"></progress>`]),
    ];
  });
  return ['<h3>{{= entry }}</h3>', ...lines].join('\n');
}

const SAMPLES: Record<string, unknown> = { boolean: false, array: ['one', 'two'], object: {} };

/** Only one display and the values it can use, for the server to draw. */
export function previewDefinition(def: JsonObject, display: JsonObject): { definition: JsonObject; example: boolean } {
  const table = tablesOf(def).find((item) => item.name === display.data);
  const example = Object.keys(entriesOf(def, text(display.data))).length === 0;
  const sample = (field: JsonObject): unknown =>
    field.type === 'image' || field.type === 'images' ? (field.default ?? (field.type === 'image' ? '' : [])) : field.default
    ?? (isNumeric(field.type) ? (typeof field.min === 'number' ? field.min : typeof field.max === 'number' ? field.max : 1)
      : (SAMPLES[text(field.type)] ?? titleOf(field)));
  const value = fieldsOf(table).length > 0
    ? Object.fromEntries(fieldsOf(table).map((field) => [text(field.name), sample(field)]))
    : 'Value';
  // The made-up entry need not satisfy the table's schema.
  const shown = example && table
    ? setEntry(setTable(def, tablesOf(def).indexOf(table), { schema: undefined }), text(table.name), 'Example', value)
    : def;
  return { example, definition: patched(shown, { displays: [display], commands: undefined }) };
}

/** What a command that writes to the table looks like. */
export function writeCommand(def: JsonObject, table: JsonObject): string {
  const own = (objects(def.commands) ?? []).find((command) => command.target === table.name);
  const start = own ? `/${text(own.name)}` : `/store ${text(def.ext_uid)} ${text(table.name)}`;
  const field = fieldsOf(table)[0];
  const value = isNumeric(field?.type) ? '5' : '"..."';
  return `${start} <entry> update {${field ? `"${text(field.name)}": ${value}` : ''}}`;
}
