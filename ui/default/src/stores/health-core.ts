import type { ChatHealth, SyncConnectionState } from './types';

// Pure offline/send-block rules for the health store (no DOM/sync access).

export const OFFLINE_BLOCK_MS = 30_000;

export const SEND_BLOCK_REASONS = {
  offline: 'You are offline. Sending is disabled until the connection returns.',
  chatOffline: 'This chat is out of sync. Refresh the chat before sending.',
  chatResyncing: 'This chat is resyncing. Wait a moment before sending.',
  notConnected: 'Not connected to the server. Sign in to send messages.',
} as const;

export interface SendBlockInput {
  /** navigator.onLine-derived connectivity. */
  online: boolean;
  /** Timestamp when the browser went offline (ms), or null while online. */
  offlineSince: number | null;
  /** Current wall-clock time (ms). */
  now: number;
  /** Chat being checked; omit for the global check. */
  chatId?: string | null;
  chatHealth: Record<string, ChatHealth>;
  /** Sync layer state; omitted when not yet known. */
  syncState?: SyncConnectionState | null;
  thresholdMs?: number;
}

/** True when the browser has been continuously offline for the block threshold. */
export function isOfflineBlocked(
  online: boolean,
  offlineSince: number | null,
  now: number,
  thresholdMs = OFFLINE_BLOCK_MS,
): boolean {
  if (online) return false;
  if (offlineSince === null) return true;
  return Math.max(0, now - offlineSince) >= thresholdMs;
}

/** Per-chat outage reason only for that chat id (never affects other chats). */
export function chatSendBlockReason(
  chatHealth: Record<string, ChatHealth>,
  chatId: string | null | undefined,
): string | null {
  if (!chatId) return null;
  const health = chatHealth[chatId];
  if (health === 'offline') return SEND_BLOCK_REASONS.chatOffline;
  if (health === 'resyncing') return SEND_BLOCK_REASONS.chatResyncing;
  return null;
}

/**
 * Reason text that disables Send, or null when sending is allowed.
 * A chat's outage only blocks that chat; global offline/auth blocks all chats.
 */
export function computeSendBlockReason(input: SendBlockInput): string | null {
  const threshold = input.thresholdMs ?? OFFLINE_BLOCK_MS;
  if (isOfflineBlocked(input.online, input.offlineSince, input.now, threshold)) {
    return SEND_BLOCK_REASONS.offline;
  }
  const chatReason = chatSendBlockReason(input.chatHealth, input.chatId);
  if (chatReason) return chatReason;
  if (input.syncState && input.syncState !== 'authenticated') {
    return SEND_BLOCK_REASONS.notConnected;
  }
  return null;
}
