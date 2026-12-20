<script setup lang="ts">
// App root: boot sequence (uiState -> health -> session/bootstrap -> authed
// stores), capability notice, boot error + retry, auth gate rendering
// (minimal routes vs shell layout), theme pref wiring, and the global
// <Toast />/<ConfirmDialog /> service mounts.
import { computed, onMounted, watch } from 'vue';
import { RouterView, useRoute, useRouter } from 'vue-router';
import type { RouteLocationNormalizedLoaded, RouteLocationRaw } from 'vue-router';
import { Button, Card, ConfirmDialog, Message, ProgressSpinner, Toast } from 'openvue';
import { useTheme } from '@/design';
import {
  UI_NAMESPACE_NAMES,
  useChatStore,
  useChatsStore,
  useHealthStore,
  useJobsStore,
  useSessionStore,
  useUiStateStore,
} from '@/stores';
import type { UiError } from '@/stores';
import { closeOverlay } from '@/surfaces';
import { routeLayout, safeRedirectTarget } from '@/app/guards';
import ShellLayout from '@/app/ShellLayout.vue';
import StepUpDialog from '@/components/shell/StepUpDialog.vue';
import OutboxRecoveryBanner from '@/components/shell/OutboxRecoveryBanner.vue';

const route = useRoute();
const router = useRouter();
const ui = useUiStateStore();
const health = useHealthStore();
const session = useSessionStore();
const chats = useChatsStore();
const jobs = useJobsStore();
const chat = useChatStore();
const theme = useTheme();

// --- Authed store lifecycle -------------------------------------------------

function initAuthedStores(): void {
  chats.init();
  jobs.init();
}

const booting = computed(
  () => !session.initialized || (session.state === 'booting' && bootError.value === null),
);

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

onMounted(async () => {
  ui.init();
  health.init();
  await session.bootstrap();
  if (session.authenticated) initAuthedStores();
});

watch(
  () => session.authenticated,
  (authed, was) => {
    if (authed) {
      initAuthedStores();
      return;
    }
    if (was) {
      chat.closeChat();
      closeOverlay();
    }
  },
);

function replaceSafe(target: RouteLocationRaw): void {
  void router.replace(target).catch(() => {
    // Redundant/aborted navigation is harmless here.
  });
}

// Session changes (login, logout, 401/closing space) drive navigation so every
// entry point lands on the right auth screen.
watch(
  () => session.state,
  (state) => {
    if (!session.initialized) return;
    const current = router.currentRoute.value;
    if (state === 'step_up') {
      if (current.meta.authMode === 'step_up' || current.path === '/step-up') return;
      const fullPath = current.fullPath;
      const query =
        fullPath.length > 0 &&
        fullPath.startsWith('/') &&
        !fullPath.startsWith('//') &&
        fullPath !== '/'
          ? { redirect: fullPath }
          : {};
      replaceSafe({ path: '/step-up', query });
      return;
    }
    if (state === 'anonymous' || state === 'needs_setup') {
      if (current.meta.public === true) return;
      if (state === 'needs_setup') {
        replaceSafe('/setup');
        return;
      }
      const fullPath = current.fullPath;
      const query =
        fullPath.length > 0 &&
        fullPath.startsWith('/') &&
        !fullPath.startsWith('//') &&
        fullPath !== '/'
          ? { redirect: fullPath }
          : {};
      replaceSafe({ path: '/login', query });
      return;
    }
    if (state === 'authenticated' && current.meta.public === true) {
      const target = safeRedirectTarget(current.query.redirect);
      if (target === '/step-up' || target.startsWith('/step-up?')) return;
      replaceSafe(target);
    }
  },
);

// --- Theme pref wiring ------------------------------------------------------

const hasThemePref = computed(
  () => ui.getRow(UI_NAMESPACE_NAMES.prefs, 'theme', 'ui') !== undefined,
);

watch(
  () => [hasThemePref.value, ui.prefs.theme] as const,
  ([has, mode]) => {
    if (has) theme.setMode(mode);
  },
  { immediate: true },
);

// A chat switch must mount a fresh ChatView so local search/selection state
// never leaks across chats; other routes keep one instance per route name so
// tab/param navigation (settings tabs, library kinds) preserves local state.
function viewKey(target: RouteLocationNormalizedLoaded): string {
  if (target.name === 'chat') {
    const raw = target.params.id;
    const id = Array.isArray(raw) ? raw[0] ?? '' : (raw ?? '');
    return `chat:${id}`;
  }
  return String(target.name ?? target.path);
}

// --- Layout selection -------------------------------------------------------

const publicRoute = computed(() => route.meta.public === true);
const layoutKind = computed(() => routeLayout(route.meta, session.authenticated));
const awaitingAuthRedirect = computed(
  () => !session.authenticated && !publicRoute.value,
);
const showShell = computed(
  () => session.authenticated && layoutKind.value === 'shell' && !awaitingAuthRedirect.value,
);
</script>

<template>
  <div
    v-if="!session.supported"
    class="u-col app-gate"
    role="alert"
  >
    <Card style="width: min(32rem, 100%)">
      <template #title>Browser not supported</template>
      <template #content>
        <div class="u-col u-gap-2">
          <p style="margin: 0">
            Chronicles Decree needs <strong>SharedWorker</strong> to synchronize its windows, and
            this browser does not provide it.
          </p>
          <p class="u-muted" style="margin: 0">
            There is no in-page fallback. Open the app in a current Chromium- or Firefox-based
            desktop browser.
          </p>
        </div>
      </template>
    </Card>
  </div>

  <div
    v-else-if="booting"
    class="u-col u-gap-3 app-gate"
    aria-busy="true"
    aria-live="polite"
  >
    <ProgressSpinner />
    <p class="u-muted" style="margin: 0">Connecting to your local library...</p>
  </div>

  <div v-else-if="bootError" class="u-col u-gap-3 app-gate" role="alert">
    <Message severity="error" :closable="false" style="max-width: 32rem">
      <div class="u-col u-gap-1">
        <strong>Unable to start Chronicles Decree</strong>
        <span>{{ bootError.message }}</span>
        <span v-if="bootError.code" class="u-muted" style="font-size: 0.8125rem">
          Error code: {{ bootError.code }}
        </span>
      </div>
    </Message>
    <Button label="Retry" :loading="session.loading" @click="retryBoot" />
  </div>

  <template v-else>
    <ShellLayout v-if="showShell">
      <RouterView v-slot="{ Component, route: viewRoute }">
        <component :is="Component" :key="viewKey(viewRoute)" />
      </RouterView>
    </ShellLayout>
    <div
      v-else-if="awaitingAuthRedirect"
      class="u-col u-gap-3 app-gate"
      aria-busy="true"
      aria-live="polite"
    >
      <ProgressSpinner />
      <p class="u-muted" style="margin: 0">Redirecting to sign in...</p>
    </div>
    <RouterView v-else v-slot="{ Component, route: viewRoute }">
      <component :is="Component" :key="viewKey(viewRoute)" />
    </RouterView>
  </template>

  <Toast position="top-right" />
  <ConfirmDialog />
  <StepUpDialog />
  <OutboxRecoveryBanner />
</template>

<style scoped>
.app-gate {
  height: 100%;
  min-height: 100%;
  overflow-y: auto;
  align-items: center;
  justify-content: center;
  justify-content: safe center;
  padding: 1.5rem;
}
</style>
