// View model of the State panel: stored records shown through a fixed set of
// parts (text, badges, meters, groups, buttons). A card lists its `displays`;
// without that list every record shows in a general way. A card supplies data
// only; its own layout arrives as a tree the server has read (StateLayout).
import { humanizeFieldName } from '@/shared/field-name';
import { displaysOf } from '@/shared/state-displays';
import type { ExtensionLayoutView, ExtensionOwnerView, ExtensionPictureView, ExtensionRecordView } from '@/contracts/wire.generated';
import {
  extensionColumns,
  extensionDisplayTitle,
  extensionRecordKey,
  formatExtensionCell,
  groupExtensionRecords,
  namespaceForDefinition,
  definitionForExtUid,
  parseExtensionDefinitions,
} from './extension-helpers';
import type { ExtensionColumn, ExtensionDefinition, ExtensionRecordGroup } from './extension-helpers';

const MAX_FIELDS = 40;
const MAX_ACTIONS = 6;
const MAX_ACTION_CHARS = 2000;
const MAX_DEPTH = 6;

export type StateCell =
  | { kind: 'text'; text: string }
  | { kind: 'badges'; items: string[]; text: string }
  | { kind: 'meter'; value: number; max: number; text: string }
  | { kind: 'pictures'; items: StatePicture[]; many: boolean; text: string }
  | { kind: 'group'; fields: StateField[]; text: string };

/** Where a gallery picture is. */
export type PictureRef = Pick<ExtensionPictureView, 'entity_kind' | 'entity_id' | 'media_id'>;

/** A picture by the id or tags a value names it with; null when none fits. */
export interface StatePicture {
  name: string;
  picture: PictureRef | null;
}

export interface StateField {
  key: string;
  label: string;
  cell: StateCell;
  /** The stored value the cell shows, and where it is in its record. */
  value: unknown;
  record: ExtensionRecordView;
  path: (string | number)[];
}

export interface StateAction {
  label: string;
  text: string;
}

/** One part of a card's own layout: a tag with children, or text. */
export interface StateLayoutNode {
  tag?: string;
  class?: string[];
  value?: number;
  max?: number;
  children?: StateLayoutNode[];
  text?: string;
  /** The gallery picture an `img` draws. */
  picture?: PictureRef;
  /** Where the text is in the entry's value, when it is that value alone. */
  field?: string[];
}

export interface StateEntry {
  key: string;
  /** The stored record, and its declared field labels, for a layout. */
  record: ExtensionRecordView | null;
  labels: ExtensionColumn[];
  /** The card's own layout filled in for this entry. */
  layout: StateLayoutNode[] | null;
  /** Empty for the card that gathers entries holding a single value. */
  entry: string;
  fields: StateField[];
  actions: StateAction[];
}

export interface StateSection {
  /** Storage, namespace and display name: the same in every chat with the card. */
  key: string;
  extUid: string;
  namespace: string;
  title: string;
  description: string;
  /** The card no longer declares these records, so the model does not see them. */
  undeclared: boolean;
  /** Open until the person closes it. */
  show: boolean;
  view: 'cards' | 'table';
  /** What is wrong with the card's own layout; the plain list shows instead. */
  layoutError: string;
  columns: { key: string; label: string }[];
  entries: StateEntry[];
}

type PlainObject = Record<string, unknown>;

function plainObject(value: unknown): PlainObject | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as PlainObject)
    : null;
}

function own(value: PlainObject | null, key: string): unknown {
  return value && Object.hasOwn(value, key) ? value[key] : undefined;
}

function cellText(value: unknown): string {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) {
    return value.length > 0 ? value.map(cellText).join(', ') : '-';
  }
  const fields = plainObject(value);
  if (fields) {
    const parts = Object.entries(fields).map(([key, item]) => `${humanizeFieldName(key)}: ${cellText(item)}`);
    return parts.length > 0 ? parts.join(', ') : '-';
  }
  return formatExtensionCell(value);
}

function stateField(
  record: ExtensionRecordView,
  path: (string | number)[],
  label: string,
  value: unknown,
  meterMax: unknown = undefined,
): StateField {
  const text = cellText(value);
  const field = { key: path.join('.') || record.entry, label, value, record, path };
  if (typeof value === 'number' && typeof meterMax === 'number' && meterMax > 0) {
    const shown = Math.min(Math.max(value, 0), meterMax);
    return { ...field, cell: { kind: 'meter', value: shown, max: meterMax, text: `${value} / ${meterMax}` } };
  }
  if (typeof value === 'object' && value !== null) {
    if (Array.isArray(value) && value.every((item) => typeof item !== 'object')) {
      return { ...field, cell: { kind: 'badges', items: value.map((item) => String(item)), text } };
    }
    if (path.length < MAX_DEPTH) {
      const children: [string | number, unknown][] = Array.isArray(value)
        ? value.map((item, index) => [index, item])
        : Object.entries(value);
      const fields = children
        .slice(0, MAX_FIELDS)
        .map(([key, item]) =>
          stateField(record, [...path, key], typeof key === 'number' ? `${key + 1}` : humanizeFieldName(key), item),
        );
      return { ...field, cell: { kind: 'group', fields, text } };
    }
  }
  return { ...field, cell: { kind: 'text', text } };
}

/** The field when it holds pictures: one name, or a list of them. */
function pictureField(field: StateField, many: boolean, pictures: readonly ExtensionPictureView[]): StateField {
  const names = (Array.isArray(field.value) ? field.value : [field.value]).filter(
    (name): name is string => typeof name === 'string' && name.trim() !== '',
  );
  const { ext_uid, namespace, entry } = field.record;
  const items = names.map((name) => ({
    name,
    picture: pictures.find((item) =>
      item.name === name && item.entry === entry && item.namespace === namespace && item.ext_uid === ext_uid) ?? null,
  }));
  return { ...field, cell: { kind: 'pictures', items, many: many || Array.isArray(field.value), text: names.join(', ') } };
}

/** A place for a picture in what the chat stores. */
export interface PicturePlace {
  key: string;
  label: string;
  record: ExtensionRecordView;
  field: string;
  many: boolean;
}

/** Every image field of the chat's records, filled or not. */
export function picturePlaces(
  records: readonly ExtensionRecordView[] | null | undefined,
  rawDefinitions: readonly unknown[] | null | undefined,
  owners: readonly ExtensionOwnerView[] = [],
): PicturePlace[] {
  const definitions = parseExtensionDefinitions(rawDefinitions);
  const at = (record: ExtensionRecordView): number => definitions.findIndex((item) => item.extUid === record.ext_uid);
  return [...(records ?? [])].sort((a, b) => at(a) - at(b)).flatMap((record) => {
    if (!plainObject(record.value)) return [];
    const namespace = namespaceForDefinition(definitions[at(record)], record.namespace);
    const owner = owners.find((item) => item.ext_uid === record.ext_uid);
    return (namespace?.fields ?? [])
      .filter((field) => field.type === 'image' || field.type === 'images')
      .map((field) => ({
        key: JSON.stringify([extensionRecordKey(record), field.name]),
        label: [owner?.name, record.entry, field.label || humanizeFieldName(field.name)].filter(Boolean).join(': '),
        record,
        field: field.name,
        many: field.type === 'images',
      }));
  });
}

/** The value of a place's record with the picture in it: set, or added to a list. */
export function withPicture(place: PicturePlace, name: string): unknown {
  const held = own(plainObject(place.record.value), place.field);
  const next = place.many ? [...(Array.isArray(held) ? held.filter((item) => item !== name) : []), name] : name;
  return { ...plainObject(place.record.value), [place.field]: next };
}

/** The stored value a layout shows at `path`, or null when it is not one to edit. */
export function layoutField(entry: StateEntry, path: readonly string[]): StateField | null {
  if (!entry.record) return null;
  let value: unknown = entry.record.value;
  for (const key of path) value = own(plainObject(value), key);
  if (value === undefined) return null;
  const last = path.at(-1);
  const label = path.length === 1 ? entry.labels.find((column) => column.key === last)?.label : undefined;
  const field = stateField(entry.record, [...path], label ?? (last ? humanizeFieldName(last) : entry.entry), value);
  return field.cell.kind === 'group' ? null : field;
}

/** A record's value with the part at `path` replaced. */
export function withValueAt(value: unknown, path: readonly (string | number)[], next: unknown): unknown {
  const [key, ...rest] = path;
  if (key === undefined) return next;
  if (Array.isArray(value)) {
    return value.map((item, index) => (index === key ? withValueAt(item, rest, next) : item));
  }
  const fields = plainObject(value) ?? {};
  return Object.fromEntries(
    Object.entries(fields).map(([name, item]) => [name, name === key ? withValueAt(item, rest, next) : item]),
  );
}

/** Put a record into an action's text: `{entry}` or `{field}`; unknown names stay. */
export function fillActionText(text: string, entry: string, value: unknown): string {
  const fields = plainObject(value);
  return text
    .replace(/\{([^{}\s]+)\}/g, (match, name: string) => {
      const found = own(fields, name);
      if (found !== undefined) return cellText(found);
      return name === 'entry' ? entry : match;
    })
    .slice(0, MAX_ACTION_CHARS);
}

function parseActions(display: PlainObject | null): StateAction[] {
  const raw = own(display, 'actions');
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MAX_ACTIONS).flatMap((item) => {
    const action = plainObject(item);
    const label = own(action, 'label');
    const text = own(action, 'text');
    return typeof label === 'string' && label && typeof text === 'string' && text
      ? [{ label, text }]
      : [];
  });
}

/** Fields to show: the chosen or declared ones, otherwise the keys the records have. */
function sectionColumns(
  declared: ExtensionColumn[],
  chosen: unknown,
  records: readonly ExtensionRecordView[],
): ExtensionColumn[] {
  if (declared.length > 0) {
    if (!Array.isArray(chosen)) return declared;
    return chosen.flatMap((name) => declared.filter((column) => column.key === name));
  }
  const keys = new Set<string>();
  for (const record of records) {
    for (const key of Object.keys(plainObject(record.value) ?? {})) keys.add(key);
  }
  return [...keys].slice(0, MAX_FIELDS).map((key) => ({ key, label: humanizeFieldName(key) }));
}

function stateSection(
  group: ExtensionRecordGroup,
  definition: ExtensionDefinition | null,
  display: PlainObject | null,
  layout: ExtensionLayoutView | undefined,
  pictures: readonly ExtensionPictureView[],
  owners: readonly ExtensionOwnerView[],
): StateSection {
  const namespace = namespaceForDefinition(definition, group.namespace);
  const actions = parseActions(display);
  const columnsOf = extensionColumns(namespace);
  const columns = sectionColumns(columnsOf, own(display, 'fields'), group.records);
  const label = own(display, 'label');
  const layoutError = layout?.error ?? '';
  const filled = new Map(layout && !layoutError ? layout.entries.map((item) => [item.entry, item.nodes]) : []);
  const view = filled.size === 0 && own(display, 'view') === 'table' ? 'table' : 'cards';
  const entries: StateEntry[] = [];
  // Entries that hold one value each read as one list, not a card apiece.
  const single: StateEntry = { key: `${group.key}\u0000`, entry: '', record: null, labels: [], layout: null, fields: [], actions: [] };
  for (const record of group.records) {
    const value = plainObject(record.value);
    const nodes = filled.get(record.entry);
    if (!value && !nodes && view === 'cards' && actions.length === 0) {
      if (single.fields.length === 0) entries.push(single);
      single.fields.push(stateField(record, [], record.entry, record.value));
      continue;
    }
    entries.push({
      key: extensionRecordKey(record),
      entry: record.entry,
      record,
      labels: columnsOf,
      layout: Array.isArray(nodes) ? (nodes as StateLayoutNode[]) : null,
      fields: value
        ? columns.flatMap((column) => {
            const item = own(value, column.key);
            if (item === undefined) return [];
            const declared = namespace?.fields.find((field) => field.name === column.key);
            const max = declared?.max;
            const field = stateField(
              record, [column.key], column.label, item, typeof max === 'string' ? own(value, max) : max,
            );
            return declared?.type === 'image' || declared?.type === 'images'
              ? pictureField(field, declared.type === 'images', pictures)
              : field;
          })
        : [{ ...stateField(record, [], 'Value', record.value), key: 'value' }],
      actions: actions.map((action) => ({
        label: action.label,
        text: fillActionText(action.text, record.entry, record.value),
      })),
    });
  }
  const owner = owners.find((item) => item.ext_uid === group.extUid);
  const valueOnly = group.records.some((record) => !plainObject(record.value));
  return {
    key: [group.extUid, group.namespace, own(display, 'name') ?? ''].join('/'),
    extUid: group.extUid,
    namespace: group.namespace,
    title: (owner ? `${owner.name}: ` : '') +
      (typeof label === 'string' && label
        ? label
        : (namespace?.label ?? `${extensionDisplayTitle(definition, group.extUid)}: ${group.namespace}`)),
    description: namespace?.description ?? '',
    undeclared: !namespace,
    show: own(display, 'show') !== false,
    view,
    layoutError,
    columns: valueOnly ? [...columns, { key: 'value', label: 'Value' }] : columns,
    entries,
  };
}

export function stateSections(
  records: readonly ExtensionRecordView[] | null | undefined,
  rawDefinitions: readonly unknown[] | null | undefined,
  layouts: readonly ExtensionLayoutView[] | null | undefined = [],
  pictures: readonly ExtensionPictureView[] = [],
  owners: readonly ExtensionOwnerView[] = [],
): StateSection[] {
  const definitions = parseExtensionDefinitions(rawDefinitions);
  const groups = groupExtensionRecords(records);
  const listed = definitions.flatMap((definition) =>
    (displaysOf(definition?.raw) ?? []).flatMap((display) =>
      groups
        .filter((group) => group.extUid === definition.extUid && group.namespace === own(display, 'data'))
        .map((group) =>
          stateSection(
            group,
            definition,
            display,
            layouts?.find((item) => item.ext_uid === group.extUid && item.display === own(display, 'name')),
            pictures,
            owners,
          ),
        ),
    ),
  );
  const others = groups.flatMap((group) => {
    const definition = definitionForExtUid(definitions, group.extUid);
    return displaysOf(definition?.raw) ? [] : stateSection(group, definition, null, undefined, pictures, owners);
  });
  return [...listed, ...others];
}
