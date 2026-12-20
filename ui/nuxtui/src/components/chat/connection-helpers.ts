// Pure chat connection quick-switch resolution and display helpers for the
// composer connection picker and composer send prechecks. No stores/DOM access
// so tests can cover every rule in Node.

import type { ConnectionDTO } from '@/contracts/wire.generated';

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
 * Resolve the chat quick-switch state: chat connection_id override else the
 * profile Normal chat role default (`chat.connection_id`). No silent substitute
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

/** Options for the connection override select; `''` value = inherit profile default. */
export function quickSwitchOptions(
  connections: readonly ConnectionDTO[],
  profileDefault: ConnectionDTO | null | undefined,
): Array<{ label: string; value: string }> {
  const inherit = profileDefault
    ? `Inherit profile Normal chat default: ${chatConnectionLabel(profileDefault)}`
    : 'Inherit profile Normal chat default (not configured)';
  return [
    { label: inherit, value: '' },
    ...connections
      .filter((connection) => trimmed(connection.type).toLowerCase() === 'chat')
      .map((connection) => ({ label: chatConnectionLabel(connection), value: connection.id })),
  ];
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
