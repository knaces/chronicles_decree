// App boot sequence ported from ui/default App.vue: ui init -> health init ->
// session bootstrap -> authed store init (chats/jobs). Capability notice state
// comes from session.supported (set by session.bootstrap via sync.isSupported);
// boot error + retry are owned here.
import { computed, watch } from 'vue';
import type { ComputedRef } from 'vue';
import { useChatsStore, useHealthStore, useJobsStore, useSessionStore, useUiStateStore } from '@/stores';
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

  useChatDeletedHandler();

  function initAuthedStores(): void {
    chats.init();
    jobs.init();
  }

  const bootError = computed<UiError | null>(() => {
    if (!session.supported) return null;
    if (session.state === 'error') {
      return (
        session.statusError ??
        session.error ?? { message: 'Unable to connect to the server.', code: 'boot_error' }
      );
    }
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
    // The worker boot promise latches after a failed first handshake; an
    // explicit Retry reloads the page so boot runs again from scratch.
    if (session.state === 'error' && typeof window !== 'undefined') {
      window.location.reload();
    }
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
