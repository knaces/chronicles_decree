import type { ConnectionDTO } from '../contracts/wire.generated';
import { cloneValue, getByPath, isRecord } from './helpers';
import type { FieldIssue } from './types';
import { connectionOptionLabel, connectionTypeWord } from './connections-core';
import type { ConnectionType } from './connections-core';

// Pure connection-role catalog, effective/stored resolution, draft overlay,
// and role validation. Uses the exact six profile role keys; universe
// reaction is an optional read-only role resolved from the party generation
// key (no invented profile path). No Vue/sync/Dexie imports.

export const CONNECTION_ROLE_KEYS = [
  'chat.connection_id',
  'party.role.response_connection_id',
  'party.role.generation_connection_id',
  'image.connection_id',
  'image.text_connection_id',
  'guided.connection_id',
  'reword.connection_id',
  'speech.connection_id',
  'music.connection_id',
  'vectors.connection_id',
] as const;
export type ConnectionRoleKey = (typeof CONNECTION_ROLE_KEYS)[number];

export const EDITABLE_ROLE_KINDS = [
  'chat',
  'party.response',
  'party.generation',
  'image',
  'image.text',
  'guided',
  'reword',
  'speech',
  'music',
  'vectors',
] as const;
export type EditableRoleKind = (typeof EDITABLE_ROLE_KINDS)[number];

export const UNIVERSE_REACTION_KIND = 'universe.reaction' as const;
export type RoleKind = EditableRoleKind | typeof UNIVERSE_REACTION_KIND;
export const ROLE_KINDS: readonly RoleKind[] = [
  ...EDITABLE_ROLE_KINDS,
  UNIVERSE_REACTION_KIND,
];

export interface RoleDefaultDef {
  kind: EditableRoleKind;
  key: ConnectionRoleKey;
  label: string;
  description: string;
  connectionType: ConnectionType;
  pairGroup?: 'party';
}

export const ROLE_DEFAULT_DEFS: readonly RoleDefaultDef[] = [
  {
    kind: 'chat',
    key: 'chat.connection_id',
    label: 'Chat',
    description: 'The model new chats start with. Each chat can use another one.',
    connectionType: 'chat',
  },
  {
    kind: 'party.response',
    key: 'party.role.response_connection_id',
    label: 'Party replies',
    description: 'The model that writes party members one by one. Set together with the one for consolidated calls.',
    connectionType: 'chat',
    pairGroup: 'party',
  },
  {
    kind: 'party.generation',
    key: 'party.role.generation_connection_id',
    label: 'Party consolidated calls',
    description: 'The model that writes the whole party at once, and the world reacting to them.',
    connectionType: 'chat',
    pairGroup: 'party',
  },
  {
    kind: 'image',
    key: 'image.connection_id',
    label: 'Pictures',
    description: 'The service that makes pictures.',
    connectionType: 'image',
  },
  {
    kind: 'image.text',
    key: 'image.text_connection_id',
    label: 'Picture descriptions',
    description: 'The text model that describes a scene for the picture. A cheap one is enough.',
    connectionType: 'chat',
  },
  {
    kind: 'guided',
    key: 'guided.connection_id',
    label: 'Guided add',
    description: 'The model that drafts cards, scenarios and greetings.',
    connectionType: 'chat',
  },
  {
    kind: 'reword',
    key: 'reword.connection_id',
    label: 'Rewording',
    description:
      'The model that writes a finished reply again in better words. Pick one, then use "Reword this reply" in the menu of the last reply, or switch on the rule "Reword every reply" in Settings > Regex.',
    connectionType: 'chat',
  },
  {
    kind: 'speech',
    key: 'speech.connection_id',
    label: 'Reading aloud',
    description: 'The speech service that reads messages aloud. Without one, the voices of the browser are used.',
    connectionType: 'tts',
  },
  {
    kind: 'music',
    key: 'music.connection_id',
    label: 'Making music',
    description: 'The model that makes tracks, for your own music, for universes and in chats that have new tracks made.',
    connectionType: 'music',
  },
  {
    kind: 'vectors',
    key: 'vectors.connection_id',
    label: 'Lore by meaning',
    description: 'The embedding model that finds lore by meaning. Without one, the small model of the compression program is used.',
    connectionType: 'embedding',
  },
];

export interface UniverseReactionRoleDef {
  kind: typeof UNIVERSE_REACTION_KIND;
  resolvesFromKey: ConnectionRoleKey;
  label: string;
  description: string;
  connectionType: 'chat';
}

export const UNIVERSE_REACTION_ROLE: UniverseReactionRoleDef = {
  kind: UNIVERSE_REACTION_KIND,
  resolvesFromKey: 'party.role.generation_connection_id',
  label: 'World reactions',
  description: 'Uses the connection for party consolidated calls. Set another one per chat.',
  connectionType: 'chat',
};

export const PARTY_ROLE_PAIR_MESSAGE =
  'party.role.response_connection_id and party.role.generation_connection_id must be set together';

export const PARTY_PAIR_COMBINED_LABEL = 'Party';

interface ResolvedRoleDef {
  kind: RoleKind;
  key: ConnectionRoleKey;
  resolvesFromKey?: ConnectionRoleKey;
  label: string;
  description: string;
  connectionType: ConnectionType;
  optional: boolean;
}

function resolveRoleDef(kind: RoleKind): ResolvedRoleDef {
  if (kind === UNIVERSE_REACTION_KIND) {
    return {
      kind,
      key: UNIVERSE_REACTION_ROLE.resolvesFromKey,
      resolvesFromKey: UNIVERSE_REACTION_ROLE.resolvesFromKey,
      label: UNIVERSE_REACTION_ROLE.label,
      description: UNIVERSE_REACTION_ROLE.description,
      connectionType: UNIVERSE_REACTION_ROLE.connectionType,
      optional: true,
    };
  }
  const def = ROLE_DEFAULT_DEFS.find((entry) => entry.kind === kind);
  if (!def) {
    throw new Error(`Unknown connection role kind: ${String(kind)}`);
  }
  return {
    kind: def.kind,
    key: def.key,
    label: def.label,
    description: def.description,
    connectionType: def.connectionType,
    optional: false,
  };
}

function article(word: string): string {
  return word === 'image' ? 'an' : 'a';
}

/**
 * Read a trimmed string role value from profile values. Supports dotted nested
 * paths (`chat.connection_id`) and a literal flat key fallback.
 */
export function readRoleConnectionId(
  values: Record<string, unknown> | null | undefined,
  key: string,
): string {
  if (!values || key.length === 0) return '';
  const nested = getByPath(values, key);
  const raw = typeof nested === 'string' ? nested : values[key];
  return typeof raw === 'string' ? raw.trim() : '';
}

export interface ResolveRoleDefaultInput {
  effectiveValues?: Record<string, unknown> | null;
  storedValues?: Record<string, unknown> | null;
  connections?: readonly ConnectionDTO[] | null;
}

export type RoleDefaultSource = 'stored' | 'default' | 'unset';
export type RoleDefaultState = 'ok' | 'unset' | 'missing' | 'incompatible';

export interface RoleDefaultResolution {
  kind: RoleKind;
  key: ConnectionRoleKey;
  resolvesFromKey?: ConnectionRoleKey;
  optional: boolean;
  label: string;
  expectedType: ConnectionType;
  value: string;
  storedValue: string;
  source: RoleDefaultSource;
  connection: ConnectionDTO | null;
  state: RoleDefaultState;
  effectiveLabel: string;
  warning: string | null;
}

/**
 * Resolve one role default from effective values, stored values, and loaded
 * connections. `stored` indicates a stored profile leaf; `default` means an
 * inherited/shipped value; `unset` means neither. Universe reaction resolves
 * from the party generation key and is flagged optional.
 */
export function resolveRoleDefault(
  kind: RoleKind,
  input: ResolveRoleDefaultInput,
): RoleDefaultResolution {
  const def = resolveRoleDef(kind);
  const effectiveId = readRoleConnectionId(input.effectiveValues, def.key);
  const storedId = readRoleConnectionId(input.storedValues, def.key);
  const value = effectiveId || storedId;
  const source: RoleDefaultSource =
    storedId.length > 0 ? 'stored' : value.length > 0 ? 'default' : 'unset';
  const connections = input.connections ?? [];
  const connection = value
    ? connections.find((candidate) => candidate.id === value) ?? null
    : null;
  let state: RoleDefaultState;
  if (value.length === 0) {
    state = 'unset';
  } else if (!connection) {
    state = 'missing';
  } else if (connection.type !== def.connectionType) {
    state = 'incompatible';
  } else {
    state = 'ok';
  }
  let warning: string | null = null;
  if (state === 'missing') {
    warning = def.optional
      ? `${def.label} is optional; party generation default "${value}" was not found.`
      : `${def.label} default connection "${value}" was not found.`;
  } else if (state === 'incompatible' && connection) {
    warning = `${def.label} requires ${article(def.connectionType)} ${connectionTypeWord(def.connectionType)} connection, but "${connection.name || value}" is ${article(connection.type)} ${connectionTypeWord(connection.type)} connection.`;
  }
  const effectiveLabel = connection ? connection.name || connection.id : value || 'Not set';
  const resolution: RoleDefaultResolution = {
    kind,
    key: def.key,
    optional: def.optional,
    label: def.label,
    expectedType: def.connectionType,
    value,
    storedValue: storedId,
    source,
    connection,
    state,
    effectiveLabel,
    warning,
  };
  if (def.resolvesFromKey) resolution.resolvesFromKey = def.resolvesFromKey;
  return resolution;
}

function overlayInto(
  base: Record<string, unknown>,
  overlay: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(overlay)) {
    if (value === undefined || value === null) continue;
    const existing = out[key];
    if (isRecord(value)) {
      const current = isRecord(existing) ? existing : {};
      const merged = overlayInto(current, value);
      if (Object.keys(merged).length > 0 || isRecord(existing)) {
        out[key] = merged;
      }
    } else {
      out[key] = cloneValue(value);
    }
  }
  return out;
}

/**
 * Deep sparse overlay: plain objects merge recursively; arrays and scalars
 * replace; null/undefined draft entries are treated as absent and keep the
 * effective value.
 */
export function overlayDraftOnEffective(
  effectiveValues: Record<string, unknown> | null | undefined,
  draftValues: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const base: Record<string, unknown> = isRecord(effectiveValues)
    ? cloneValue(effectiveValues)
    : {};
  if (!isRecord(draftValues)) return base;
  return overlayInto(base, draftValues);
}

/** Whether a connection's declared type fits the role kind. */
export function connectionRoleFit(
  connection: Pick<ConnectionDTO, 'type'> | null | undefined,
  kind: RoleKind,
): boolean {
  if (!connection) return false;
  const expected = resolveRoleDef(kind).connectionType;
  const type = typeof connection.type === 'string' ? connection.type.trim().toLowerCase() : '';
  return type === expected;
}

export interface RoleConnectionOption {
  value: string;
  label: string;
  type: string;
  fit: boolean;
  assigned: boolean;
}

/**
 * Connection picker options for one role: only matching-type connections plus
 * any assigned incompatible connection (so the picker can display it), labeled
 * and sorted case-insensitively.
 */
export function roleConnectionOptions(
  connections: readonly ConnectionDTO[] | null | undefined,
  kind: RoleKind,
  assignedId?: string | null,
): RoleConnectionOption[] {
  const assigned = typeof assignedId === 'string' ? assignedId.trim() : '';
  const options: RoleConnectionOption[] = [];
  for (const connection of connections ?? []) {
    const fit = connectionRoleFit(connection, kind);
    if (!fit && connection.id !== assigned) continue;
    options.push({
      value: connection.id,
      label: connectionOptionLabel(connection),
      type: connection.type,
      fit,
      assigned: connection.id === assigned,
    });
  }
  options.sort((a, b) => {
    const labelOrder = a.label.toLowerCase().localeCompare(b.label.toLowerCase());
    if (labelOrder !== 0) return labelOrder;
    return a.value < b.value ? -1 : a.value > b.value ? 1 : 0;
  });
  return options;
}

/**
 * Validate non-empty role references against loaded connections and enforce
 * the party pair (both set or both empty). Messages match the server contract.
 */
export function validateRoleValues(
  prospectiveValues: Record<string, unknown> | null | undefined,
  connections: readonly ConnectionDTO[] | null | undefined,
): FieldIssue[] {
  const issues: FieldIssue[] = [];
  const list = connections ?? [];
  const values = prospectiveValues ?? undefined;
  for (const def of ROLE_DEFAULT_DEFS) {
    const id = readRoleConnectionId(values, def.key);
    if (id.length === 0) continue;
    const connection = list.find((candidate) => candidate.id === id);
    if (!connection) {
      issues.push({ path: def.key, message: `${def.key}: connection not found` });
      continue;
    }
    if (connection.type !== def.connectionType) {
      issues.push({
        path: def.key,
        message: `${def.key}: must reference ${article(def.connectionType)} ${connectionTypeWord(def.connectionType)} connection`,
      });
    }
  }
  const response = readRoleConnectionId(values, 'party.role.response_connection_id');
  const generation = readRoleConnectionId(values, 'party.role.generation_connection_id');
  if ((response.length > 0) !== (generation.length > 0)) {
    issues.push({
      path:
        response.length > 0
          ? 'party.role.generation_connection_id'
          : 'party.role.response_connection_id',
      message: PARTY_ROLE_PAIR_MESSAGE,
    });
  }
  return issues;
}

/** The default that only the compression settings name. */
const COMPRESSION_CONNECTION_KEY = 'compression.llm.connection_id';

/** Names of the profile defaults that name a connection, for its delete window. */
export function connectionDefaultLabels(keys: readonly string[]): string[] {
  return keys.map(
    (key) =>
      ROLE_DEFAULT_DEFS.find((def) => def.key === key)?.label ??
      (key === COMPRESSION_CONNECTION_KEY ? 'Compression' : key),
  );
}

/**
 * Labels of role defaults assigned to one connection. The party pair is
 * labeled once when both halves point at the connection; universe reaction is
 * not starred separately.
 */
export function assignedRoleLabels(
  connectionId: string,
  effectiveValues: Record<string, unknown> | null | undefined,
): string[] {
  const id = typeof connectionId === 'string' ? connectionId.trim() : '';
  if (id.length === 0) return [];
  const values = effectiveValues ?? undefined;
  const response = readRoleConnectionId(values, 'party.role.response_connection_id');
  const generation = readRoleConnectionId(values, 'party.role.generation_connection_id');
  const bothParty = response === id && generation === id;
  const labels: string[] = [];
  for (const def of ROLE_DEFAULT_DEFS) {
    if (def.pairGroup === 'party') {
      if (bothParty) {
        if (!labels.includes(PARTY_PAIR_COMBINED_LABEL)) {
          labels.push(PARTY_PAIR_COMBINED_LABEL);
        }
      } else if (readRoleConnectionId(values, def.key) === id) {
        labels.push(def.label);
      }
      continue;
    }
    if (readRoleConnectionId(values, def.key) === id) labels.push(def.label);
  }
  if (readRoleConnectionId(values, COMPRESSION_CONNECTION_KEY) === id) labels.push('Compression');
  return labels;
}
