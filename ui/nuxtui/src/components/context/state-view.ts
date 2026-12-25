// View model of the State panel: stored records shown through a fixed set of
// parts (text, badges, meters, buttons) chosen by the card's declared
// `display`. A card supplies data only, never markup or code.
import { humanizeFieldName } from '@/shared/field-name';
import type { ExtensionRecordView } from '@/contracts/wire.generated';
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
import type { ExtensionColumn } from './extension-helpers';

const MAX_FIELDS = 40;
const MAX_ACTIONS = 6;
const MAX_ACTION_CHARS = 2000;

export type StateCell =
  | { kind: 'text'; text: string }
  | { kind: 'badges'; items: string[]; text: string }
  | { kind: 'meter'; value: number; max: number; text: string };

export interface StateField {
  key: string;
  label: string;
  cell: StateCell;
}

export interface StateAction {
  label: string;
  text: string;
}

export interface StateEntry {
  key: string;
  entry: string;
  fields: StateField[];
  actions: StateAction[];
}

export interface StateSection {
  key: string;
  extUid: string;
  namespace: string;
  title: string;
  description: string;
  /** The card no longer declares these records, so the model does not see them. */
  undeclared: boolean;
  view: 'cards' | 'table';
  columns: { key: string; label: string }[];
  entries: StateEntry[];
}

function plainObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function own(value: Record<string, unknown> | null, key: string): unknown {
  return value && Object.hasOwn(value, key) ? value[key] : undefined;
}

function cellText(value: unknown): string {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value) && value.every((item) => plainObject(item) === null)) {
    return value.length > 0 ? value.map((item) => formatExtensionCell(item)).join(', ') : '-';
  }
  return formatExtensionCell(value);
}

function stateCell(value: unknown, meterMax: unknown): StateCell {
  if (typeof value === 'number' && typeof meterMax === 'number' && meterMax > 0) {
    return {
      kind: 'meter',
      value: Math.min(Math.max(value, 0), meterMax),
      max: meterMax,
      text: `${value} / ${meterMax}`,
    };
  }
  const text = cellText(value);
  if (Array.isArray(value) && value.length > 0 && value.every((item) => typeof item !== 'object')) {
    return { kind: 'badges', items: value.map((item) => String(item)), text };
  }
  return { kind: 'text', text };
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

function parseActions(display: Record<string, unknown> | null): StateAction[] {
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

/** Fields to show: the declared ones, otherwise the keys the records have. */
function sectionColumns(
  declared: ExtensionColumn[],
  order: string[] | undefined,
  records: readonly ExtensionRecordView[],
): ExtensionColumn[] {
  if (declared.length > 0) {
    if (!order) return declared;
    return order.flatMap((name) => declared.filter((column) => column.key === name));
  }
  const keys = new Set<string>();
  for (const record of records) {
    for (const key of Object.keys(plainObject(record.value) ?? {})) keys.add(key);
  }
  return [...keys].slice(0, MAX_FIELDS).map((key) => ({ key, label: humanizeFieldName(key) }));
}

export function stateSections(
  records: readonly ExtensionRecordView[] | null | undefined,
  rawDefinitions: readonly unknown[] | null | undefined,
): StateSection[] {
  const definitions = parseExtensionDefinitions(rawDefinitions);
  const sections: StateSection[] = [];
  for (const group of groupExtensionRecords(records)) {
    const definition = definitionForExtUid(definitions, group.extUid);
    const namespace = namespaceForDefinition(definition, group.namespace);
    const display = plainObject(namespace?.display);
    const view = own(display, 'view');
    if (view === 'hidden') continue;
    const meters = plainObject(own(display, 'meters'));
    const actions = parseActions(display);
    const columns = sectionColumns(extensionColumns(namespace), namespace?.columns, group.records);
    sections.push({
      key: group.key,
      extUid: group.extUid,
      namespace: group.namespace,
      title: namespace?.label ?? `${extensionDisplayTitle(definition, group.extUid)}: ${group.namespace}`,
      description: namespace?.description ?? '',
      undeclared: !namespace,
      view: view === 'table' ? 'table' : 'cards',
      columns,
      entries: group.records.map((record) => {
        const value = plainObject(record.value);
        const fields: StateField[] = value
          ? columns
              .filter((column) => own(value, column.key) !== undefined)
              .map((column) => {
                const max = own(plainObject(own(meters, column.key)), 'max');
                return {
                  key: column.key,
                  label: column.label,
                  cell: stateCell(own(value, column.key), typeof max === 'string' ? own(value, max) : max),
                };
              })
          : [{ key: 'value', label: 'Value', cell: stateCell(record.value, null) }];
        return {
          key: extensionRecordKey(record),
          entry: record.entry,
          fields,
          actions: actions.map((action) => ({
            label: action.label,
            text: fillActionText(action.text, record.entry, record.value),
          })),
        };
      }),
    });
  }
  return sections;
}
