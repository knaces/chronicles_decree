import { defineStore } from 'pinia';
import { computed, onScopeDispose, ref, watch } from 'vue';
import { sync } from '@/sync';
import type { ConnectionState } from '@/sync';
import { errorMessage } from '@/shared/errors';
import { unrefTimer } from '@/shared/timers';
import { computeSendBlockReason, isOfflineBlocked, OFFLINE_BLOCK_MS } from './health-core';
import { toUiError } from './helpers';
import { useSessionStore } from './session';
import type { ChatHealth, UiError } from './types';

// Health store: browser online/offline + per-chat sync health + error/request
// id reporting. Send is blocked globally only after the offline threshold; a
// single chat's outage blocks only that chat.

export const useHealthStore = defineStore('health', () => {
  const initialOnline =
    typeof navigator === 'undefined' ? true : navigator.onLine !== false;

  const online = ref(initialOnline);
  const offlineSince = ref<number | null>(initialOnline ? null : Date.now());
  const clock = ref(Date.now());
  const chatHealth = ref<Record<string, ChatHealth>>({});
  const lastError = ref<UiError | null>(null);
  const requestId = ref<string | null>(null);
  const initialized = ref(false);

  const session = useSessionStore();

  /** Whether windows still get fresh data; drives the connection bar. */
  const connection = ref<ConnectionState>('ok');
  let stopConnection: (() => void) | null = null;

  let blockTimer: ReturnType<typeof setTimeout> | null = null;
  let listenersAttached = false;

  function clearBlockTimer(): void {
    if (blockTimer !== null) {
      clearTimeout(blockTimer);
      blockTimer = null;
    }
  }

  function scheduleBlockTimer(): void {
    clearBlockTimer();
    if (online.value || offlineSince.value === null) return;
    const remaining = OFFLINE_BLOCK_MS - (Date.now() - offlineSince.value);
    const delay = Math.max(0, remaining) + 10;
    blockTimer = setTimeout(() => {
      blockTimer = null;
      clock.value = Date.now();
    }, delay);
    unrefTimer(blockTimer);
  }

  const syncState = computed(() => session.syncStatus.state);
  const syncOnline = computed(() => session.syncStatus.online);
  const workerKey = computed(() => {
    const epoch = session.workerEpoch;
    if (!epoch) return '';
    return `${epoch}:${session.workerProtocol}`;
  });
  const isOnline = computed(() => online.value);
  const offlineForMs = computed(() =>
    online.value || offlineSince.value === null
      ? 0
      : Math.max(0, clock.value - offlineSince.value),
  );
  const offlineThresholdReached = computed(() =>
    isOfflineBlocked(online.value, offlineSince.value, clock.value, OFFLINE_BLOCK_MS),
  );

  /**
   * Reason that disables Send for a chat (null = allowed). Global offline past
   * the threshold or auth state blocks all chats; chat health blocks only the
   * given chat id.
   */
  function sendBlockReason(chatId?: string | null): string | null {
    return computeSendBlockReason({
      online: online.value,
      offlineSince: offlineSince.value,
      now: clock.value,
      chatId: chatId ?? null,
      chatHealth: chatHealth.value,
      syncState: syncState.value,
      thresholdMs: OFFLINE_BLOCK_MS,
    });
  }

  const isSendBlocked = computed(() => sendBlockReason(null) !== null);

  function markOnline(): void {
    online.value = true;
    offlineSince.value = null;
    clock.value = Date.now();
    clearBlockTimer();
  }

  function markOffline(): void {
    const now = Date.now();
    online.value = false;
    if (offlineSince.value === null) offlineSince.value = now;
    clock.value = now;
    scheduleBlockTimer();
  }

  function onOnline(): void {
    markOnline();
  }

  function onOffline(): void {
    markOffline();
  }

  /** Attach window online/offline listeners and the connection watch once. */
  function init(): void {
    if (initialized.value) return;
    initialized.value = true;
    const watching = sync.connection$.subscribe((next) => {
      connection.value = next;
    });
    stopConnection = () => watching.unsubscribe();
    if (typeof navigator !== 'undefined') {
      if (navigator.onLine === false && online.value) markOffline();
      else if (navigator.onLine !== false && !online.value) markOnline();
    }
    if (
      !listenersAttached &&
      typeof window !== 'undefined' &&
      typeof window.addEventListener === 'function'
    ) {
      listenersAttached = true;
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
    }
    scheduleBlockTimer();
  }

  /** Drop diagnostics bound to the previous worker instance (phased resyncs/errors). */
  function invalidateWorkerDiagnostics(): void {
    chatHealth.value = {};
    lastError.value = null;
    requestId.value = null;
    clock.value = Date.now();
    scheduleBlockTimer();
  }

  watch(workerKey, (key, previous) => {
    if (!key || !previous || key === previous) return;
    invalidateWorkerDiagnostics();
  });

  onScopeDispose(() => {
    if (listenersAttached && typeof window !== 'undefined') {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      listenersAttached = false;
    }
    clearBlockTimer();
    stopConnection?.();
  });

  function getChatHealth(chatId: string | null | undefined): ChatHealth {
    if (!chatId) return 'ok';
    return chatHealth.value[chatId] ?? 'ok';
  }

  function setChatHealth(chatId: string, health: ChatHealth): void {
    const next = { ...chatHealth.value };
    if (health === 'ok') delete next[chatId];
    else next[chatId] = health;
    chatHealth.value = next;
  }

  function markResyncing(chatId: string): void {
    setChatHealth(chatId, 'resyncing');
  }

  function markResynced(chatId: string): void {
    setChatHealth(chatId, 'ok');
  }

  /** Record an error (and its request id when present) for notices/debug. */
  function noteError(error: unknown): UiError {
    const ui = toUiError(error);
    lastError.value = ui;
    requestId.value = ui.requestId ?? null;
    return ui;
  }

  function clearError(): void {
    lastError.value = null;
    requestId.value = null;
  }

  /** Ping /healthz through the worker; success marks the browser online state healthy. */
  async function ping(): Promise<boolean> {
    try {
      await sync.ping();
      if (!online.value) markOnline();
      return true;
    } catch (err) {
      noteError(err);
      return false;
    }
  }

  return {
    // state
    online,
    offlineSince,
    chatHealth,
    lastError,
    requestId,
    initialized,
    connection,
    // getters
    isOnline,
    syncState,
    syncOnline,
    offlineForMs,
    offlineThresholdReached,
    isSendBlocked,
    // helpers/actions
    sendBlockReason,
    getChatHealth,
    init,
    markOnline,
    markOffline,
    setChatHealth,
    markResyncing,
    markResynced,
    noteError,
    clearError,
    ping,
  };
});

export { OFFLINE_BLOCK_MS };
export type { ChatHealth };
