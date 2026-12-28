// Pure chat connection quick-switch resolution and display helpers for the
// composer connection picker and composer send prechecks. No stores/DOM access
// so tests can cover every rule in Node.

import type { ConnectionDTO } from '@/contracts/wire.generated';
import { isRecord } from '@/shared/json';
import { promptCacheKey } from '@/stores/connections-core';

export type ChatConnectionValidity = 'ok' | 'missing' | 'invalid' | 'unknown';

export interface ChatConnectionResolution {
  overrideId: string | null;
  effectiveId: string | null;
  connection: ConnectionDTO | null;
  validity: ChatConnectionValidity;
  locked: boolean;
  lockReason: string | null;
  warning: string | null;
}

export const CONNECTION_LOCKED_REASON =
  'Connection is locked while a text generation is active. Stop or wait for it to finish.';

/** Nuxt UI destinations for connection guidance links. */
export const CONNECTIONS_DEFAULTS_PATH = '/connections/defaults';
export const CONNECTIONS_LIST_PATH = '/connections/connections';

export interface ConnectionGuideLink {
  label: string;
  to: string;
}

function trimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Resolve the chat quick-switch state: the connection the chat holds, else (none
 * was set when it was made) the default for new chats (`chat.connection_id`). No silent substitute
 * when neither exists; a missing/invalid connection blocks sending and surfaces
 * inline guidance.
 */
export function resolveChatConnection(input: {
  overrideId?: string | null;
  profileDefaultId?: string | null;
  connections: readonly ConnectionDTO[];
  settingsLoaded: boolean;
  textJobActive: boolean;
}): ChatConnectionResolution {
  const overrideId = trimmed(input.overrideId) || null;
  const profileDefaultId = trimmed(input.profileDefaultId) || null;
  const effectiveId = overrideId ?? profileDefaultId;
  const locked = input.textJobActive;
  const lockReason = locked ? CONNECTION_LOCKED_REASON : null;
  if (!input.settingsLoaded) {
    return {
      overrideId,
      effectiveId,
      connection: null,
      validity: 'unknown',
      locked,
      lockReason,
      warning: null,
    };
  }
  if (!effectiveId) {
    return {
      overrideId,
      effectiveId: null,
      connection: null,
      validity: 'missing',
      locked,
      lockReason,
      warning:
        'No normal chat connection is configured. Choose a connection or set the Normal chat role.',
    };
  }
  const connection = input.connections.find((row) => row.id === effectiveId) ?? null;
  if (!connection) {
    return {
      overrideId,
      effectiveId,
      connection: null,
      validity: 'invalid',
      locked,
      lockReason,
      warning: 'The selected chat connection no longer exists. Choose another connection.',
    };
  }
  if (trimmed(connection.type).toLowerCase() !== 'chat') {
    return {
      overrideId,
      effectiveId,
      connection: null,
      validity: 'invalid',
      locked,
      lockReason,
      warning: 'The selected connection is not a chat connection. Choose a chat connection.',
    };
  }
  return {
    overrideId,
    effectiveId,
    connection,
    validity: 'ok',
    locked,
    lockReason,
    warning: null,
  };
}

export function chatConnectionLabel(
  connection: Pick<ConnectionDTO, 'id' | 'name' | 'model' | 'context_size'>,
): string {
  const model = trimmed(connection.model) || 'no model';
  const context =
    typeof connection.context_size === 'number' && connection.context_size > 0
      ? ` (ctx ${connection.context_size})`
      : '';
  return `${trimmed(connection.name) || connection.id} - ${model}${context}`;
}

/** The connection's own temperature in short, T1 or T.95; empty when it sets none. */
export function shortTemperature(connection: ConnectionDTO): string {
  const value = connection.options?.temperature;
  return typeof value === 'number' ? `T${String(value).replace(/^0\./, '.')}` : '';
}

export function connectionName(connection: ConnectionDTO): string {
  return trimmed(connection.name) || trimmed(connection.model) || connection.id;
}

/** Values that can set a connection apart from another of the same model and temperature. */
function connectionTraits(connection: ConnectionDTO, apiName: string): Map<string, string> {
  const traits = new Map<string, string>();
  const add = (key: string, value: unknown): void => {
    if (value === undefined || value === null || value === '') return;
    if (typeof value === 'boolean') traits.set(key, value ? 'on' : 'off');
    else if (typeof value === 'object') traits.set(key, JSON.stringify(value));
    else traits.set(key, String(value));
  };
  const { extra_params: extra, temperature: _shown, ...options } = connection.options ?? {};
  add('api', apiName);
  add('context_size', connection.context_size.toLocaleString('en-US'));
  for (const [key, value] of Object.entries({ ...(isRecord(extra) ? extra : {}), ...options })) add(key, value);
  const routing = connection.provider_config ?? {};
  add('provider', [...(routing.order ?? []), ...(routing.allow ?? [])].join(', '));
  add('tokenizer', trimmed(connection.tokenizer));
  const budget = isRecord(connection.scroll?.budget) ? connection.scroll.budget : {};
  add('context_split', budget.mode === 'advanced' ? budget : budget.preset === 'traditional' ? 'traditional' : 'auto');
  return traits;
}

const TRAIT_WORDS: Record<string, string> = {
  api: 'API',
  top_p: 'top P',
  top_k: 'top K',
  top_a: 'top A',
  min_p: 'min P',
  max_tokens: 'response size',
  pdf_input: 'PDF files',
};

function traitText(key: string, value: string | undefined): string {
  const word = TRAIT_WORDS[key] ?? key.replaceAll('_', ' ');
  if (value === undefined) return `${word} not set`;
  return /^[[{]/.test(value) || value.length > 40 ? `own ${word}` : `${word} ${value}`;
}

export interface QuickSwitchItem {
  type?: 'label';
  label: string;
  /** T1, T.95: stands beside the name. */
  temperature?: string;
  /** Model, and what sets it apart from others with the same temperature too. */
  description?: string;
  value?: string;
}

export const KEEPS_CACHE_LABEL = 'Keeps the prompt cache';
export const BREAKS_CACHE_LABEL =
  'Breaks the prompt cache: the next reply usually pays for the whole prompt';

/**
 * The chat connections to pick from, by name. With `cacheGroups` those that go
 * on with the prompt of the current one come first, under a title of their own.
 */
export function quickSwitchItems(input: {
  /** In the order to show. */
  connections: readonly ConnectionDTO[];
  current: ConnectionDTO | null;
  cacheGroups: boolean;
  /** The chat's own context size, which goes before the connection's. */
  chatContextSize?: number | null;
  apiName?: (apiId: string) => string;
}): QuickSwitchItem[][] {
  const chats = input.connections
    .filter((connection) => trimmed(connection.type).toLowerCase() === 'chat')
    .map((connection) => ({
      connection,
      model: trimmed(connection.model),
      temperature: shortTemperature(connection),
      cache: promptCacheKey(connection, input.chatContextSize),
      traits: connectionTraits(connection, input.apiName?.(connection.api_id) ?? ''),
    }));
  const items = chats.map(({ connection, model, temperature, cache, traits }) => {
    const peers = chats.filter((other) => other.model === model && other.temperature === temperature);
    const keys = new Set(peers.flatMap((peer) => [...peer.traits.keys()]));
    const apart = [...keys]
      .filter((key) => peers.some((peer) => peer.traits.get(key) !== traits.get(key)))
      .map((key) => traitText(key, traits.get(key)));
    return {
      cache,
      item: {
        label: connectionName(connection),
        description: [model || 'No model', ...apart].join(' · '),
        value: connection.id,
        ...(temperature ? { temperature } : {}),
      },
    };
  });
  const cache = input.current ? promptCacheKey(input.current, input.chatContextSize) : '';
  if (!input.cacheGroups || !cache || items.length < 2) return [items.map(({ item }) => item)];
  const group = (label: string, keeps: boolean): QuickSwitchItem[] => {
    const rows = items.filter((entry) => (entry.cache === cache) === keeps).map(({ item }) => item);
    return rows.length > 0 ? [{ type: 'label', label }, ...rows] : [];
  };
  return [group(KEEPS_CACHE_LABEL, true), group(BREAKS_CACHE_LABEL, false)].filter((rows) => rows.length > 0);
}

/** List link for an explicit connection; missing defaults link to role defaults. */
export function connectionDeepLink(connectionId?: string | null): string {
  return trimmed(connectionId).length > 0 ? CONNECTIONS_LIST_PATH : CONNECTIONS_DEFAULTS_PATH;
}

/** Inline guidance link for missing/invalid configuration, or null when valid. */
export function connectionGuide(validity: ChatConnectionValidity): ConnectionGuideLink | null {
  if (validity === 'missing') {
    return { label: 'Configure Normal chat role', to: CONNECTIONS_DEFAULTS_PATH };
  }
  if (validity === 'invalid') {
    return { label: 'Configure connections', to: CONNECTIONS_LIST_PATH };
  }
  return null;
}
