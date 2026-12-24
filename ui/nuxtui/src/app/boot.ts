// App boot sequence (carried from the legacy default UI): ui init ->
// health init -> session bootstrap -> authed store init (chats/jobs).
// Capability notice state comes from session.supported (set by
// session.bootstrap via sync.isSupported); boot error + retry are owned here.
import { computed, watch } from 'vue';
import type { ComputedRef } from 'vue';
import {
  resolveWorkerBootError,
  useChatsStore,
  useCompressionStore,
  useHealthStore,
  useJobsStore,
  useSessionStore,
  useUiStateStore,
} from '@/stores';
import type { UiError } from '@/stores';
import { closeOverlay } from '@/surfaces/overlay';
import { useChatDeletedHandler } from './chat-deleted';

export interface AppBoot {
  booting: ComputedRef<boolean>;
  bootError: ComputedRef<UiError | null>;
  initAuthedStores: () => void;
  retryBoot: () => Promise<void>;
  start: () => Promise<void>;
}

export function useAppBoot(): AppBoot {
  const ui = useUiStateStore();
  const health = useHealthStore();
  const session = useSessionStore();
  const chats = useChatsStore();
  const jobs = useJobsStore();
  const compression = useCompressionStore();

  useChatDeletedHandler();

  function initAuthedStores(): void {
    chats.init();
    jobs.init();
    compression.init();
  }

  const bootError = computed<UiError | null>(() => {
    if (!session.supported) return null;
    // Worker/boot liveness errors (errored status, boot timeout, unavailable
    // client, stale persisted status over a failed connect) win over a stale
    // authenticated shell; auth-screen inline errors are excluded by the helper.
    const liveness = resolveWorkerBootError(session);
    if (liveness) return liveness;
    if (session.initialized && session.state === 'booting' && session.error) {
      return session.error;
    }
    return null;
  });

  const booting = computed(
    () => !session.initialized || (session.state === 'booting' && bootError.value === null),
  );

  async function retryBoot(): Promise<void> {
    session.clearError();
    await session.bootstrap();
    if (session.authenticated) {
      initAuthedStores();
      return;
    }
    // The worker boot latch clears on failure/timeout and a client reconnect
    // resets its bounded recovery budget, so a fresh bootstrap re-runs boot
    // without reloading the page.
  }

  async function start(): Promise<void> {
    ui.init();
    health.init();
    await session.bootstrap();
    if (session.authenticated) initAuthedStores();
  }

  watch(
    () => session.authenticated,
    (authed, was) => {
      if (authed) {
        initAuthedStores();
        return;
      }
      if (was) closeOverlay();
    },
  );

  return { booting, bootError, initAuthedStores, retryBoot, start };
}
