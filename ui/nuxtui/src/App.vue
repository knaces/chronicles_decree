<script setup lang="ts">
// App root: boot sequence (uiState -> health -> session/bootstrap -> authed
// stores), capability notice, boot error + retry, auth gate/layout selection
// (minimal routes vs shell layout with top bar), session-driven navigation,
// and the single root overlay host (Nuxt UI useOverlay stack).
import { computed, onMounted, watch } from 'vue';
import { RouterView, useRoute, useRouter } from 'vue-router';
import type { RouteLocationNormalizedLoaded, RouteLocationRaw } from 'vue-router';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UApp from '@nuxt/ui/components/App.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UProgress from '@nuxt/ui/components/Progress.vue';
import { useAppBoot } from '@/app/boot';
import { routeLayout, safeRedirectTarget } from '@/app/guards';
import { modalDialogOpen } from '@/app/hotkeys';
import { buildTopBarMenuItems } from '@/app/menus';
import { useWindowIntentHandler } from '@/app/window-intents';
import AppTopBar from '@/components/container/AppTopBar.vue';
import ChatMainBar from '@/components/chat/ChatMainBar.vue';
import { useChatPanelToggle } from '@/components/chat/chat-panel-drawer';
import DraftGuardHost from '@/components/shell/DraftGuardHost.vue';
import OverlayHost from '@/components/shell/OverlayHost.vue';
import SelfDialogHost from '@/components/shell/SelfDialogHost.vue';
import TerminalToasts from '@/components/shell/TerminalToasts.vue';
import ProfileMenu from '@/components/shell/ProfileMenu.vue';
import StatusPopover from '@/components/shell/StatusPopover.vue';
import { useUnloadGuard } from '@/composables/drafts';
import { useHotkeys } from '@/composables/hotkeys';
import SurfaceHost from '@/surfaces/SurfaceHost.vue';
import { closeOverlay, overlayState } from '@/surfaces/overlay';
import {
  activityChatIdFor,
  closeCommandPalette,
  openActivity,
  openCommandPalette,
  openNewChat,
  openRestoreWindows,
  openShortcuts,
} from '@/surfaces/openers';
import { openWindowCount } from '@/surfaces/windows';
import { useChatWorkspaceStore, useSessionStore } from '@/stores';

const route = useRoute();
const router = useRouter();
const session = useSessionStore();
const chatWorkspace = useChatWorkspaceStore();
const chatPanelToggle = useChatPanelToggle();
const boot = useAppBoot();
const { booting, bootError, retryBoot, start } = boot;

useUnloadGuard();
// Main window owns close/dock intent handling over ui.windows tombstones;
// popout minimal routes never install the handler.
useWindowIntentHandler();

onMounted(async () => {
  await start();
});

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

// A chat switch must mount a fresh ChatView so local state never leaks across
// chats; other routes keep one instance per route name so tab/param navigation
// preserves local state.
function viewKey(target: RouteLocationNormalizedLoaded): string {
  if (target.name === 'chat') {
    const raw = target.params.id;
    const id = Array.isArray(raw) ? raw[0] ?? '' : (raw ?? '');
    return `chat:${id}`;
  }
  return String(target.name ?? target.path);
}

const publicRoute = computed(() => route.meta.public === true);
const layoutKind = computed(() => routeLayout(route.meta, session.authenticated));
const awaitingAuthRedirect = computed(() => !session.authenticated && !publicRoute.value);
const showShell = computed(
  () => session.authenticated && layoutKind.value === 'shell' && !awaitingAuthRedirect.value,
);

const restoreCount = computed(() => openWindowCount());

const menuItems = computed(() =>
  buildTopBarMenuItems(
    {
      navigate: (target) => {
        void router.push(target);
      },
      newChat: () => {
        openNewChat();
      },
      commandPalette: () => {
        openCommandPalette();
      },
      helpShortcuts: () => {
        openShortcuts();
      },
      restoreWindows: () => {
        if (restoreCount.value > 0) openRestoreWindows();
      },
    },
    { restoreCount: restoreCount.value },
  ),
);

// Single global shortcut listener for the shell: Mod+K opens the palette, '?'
// opens shortcut help, Mod+, navigates to settings (dirty-leave guard
// authoritative), Mod+B / Mod+Shift+B toggle chat panels only on the chat route
// with an active chat (below md they open/close the ephemeral overlay drawer;
// at md+ they toggle the persisted inline panel collapse), and Mod+J toggles
// the chat.activity flat overlay.
// `global.escape` is intentionally not registered: topmost overlay Esc stays
// owned by the vendor overlay dismiss stack plus the palette's explicit
// input-target handler (a second window listener would race them). Disabled
// outside the authenticated shell layout (auth/minimal screens, popouts,
// boot/error screens never trigger it).
function chatPanelToggleActive(): boolean {
  return route.name === 'chat' && Boolean(chatWorkspace.activeChatId);
}

function isRailToggleShortcut(id: string): boolean {
  return id === 'global.toggleLeftRail' || id === 'global.toggleRightRail';
}

function toggleChatPanel(side: 'left' | 'right'): boolean {
  const chatId = chatWorkspace.activeChatId;
  if (route.name !== 'chat' || !chatId) return false;
  chatPanelToggle.togglePanel(chatId, side);
  return true;
}

function toggleActivityOverlay(): boolean {
  if (overlayState.value?.surfaceId === 'chat.activity') {
    closeOverlay();
    return true;
  }
  return openActivity(activityChatIdFor(route.name, chatWorkspace.activeChatId));
}

useHotkeys(
  {
    'global.spotlight': () => openCommandPalette(),
    'global.settings': () => {
      void router.push('/settings').catch(() => {
        // Dirty-leave abort or redundant navigation is harmless here.
      });
      return true;
    },
    'global.toggleLeftRail': () => toggleChatPanel('left'),
    'global.toggleRightRail': () => toggleChatPanel('right'),
    'global.toggleJobs': () => toggleActivityOverlay(),
    'global.help': () => openShortcuts(),
  },
  {
    enabled: () => showShell.value,
    // Modal/overlay dialogs own the keyboard while open: `?`, Mod+K/,/J stay
    // inert with no preventDefault and no handler firing. The narrow panel
    // drawer is itself a focus-trapping vendor slideover, so the rail toggles
    // (Mod+B / Mod+Shift+B) stay exempt from the panel-drawer dialog and can
    // close the drawer they opened; real modals still block them. Overlay Esc
    // stays vendor-owned (no listener here).
    active: (id) => {
      if (isRailToggleShortcut(id)) {
        return chatPanelToggleActive() && !modalDialogOpen({ exceptPanelDrawer: true });
      }
      return !modalDialogOpen();
    },
  },
);

// Route changes and leaving the shell dismiss the ephemeral palette self-dialog.
watch(
  () => route.fullPath,
  () => {
    closeCommandPalette();
  },
);
watch(showShell, (visible) => {
  if (!visible) closeCommandPalette();
});
</script>

<template>
  <UApp :toaster="{ position: 'top-right' }">
    <div
      v-if="!session.supported"
      class="flex min-h-dvh items-center justify-center overflow-y-auto p-6"
      role="alert"
    >
      <UCard class="w-full max-w-md" title="Browser not supported">
        <div class="flex flex-col gap-2 text-sm">
          <p class="text-default">
            Chronicles Decree needs <strong>SharedWorker</strong> to synchronize its windows, and
            this browser does not provide it.
          </p>
          <p class="text-muted">
            There is no in-page fallback. Open the app in a current Chromium- or Firefox-based
            desktop browser.
          </p>
        </div>
      </UCard>
    </div>

    <div
      v-else-if="booting"
      class="flex min-h-dvh flex-col items-center justify-center gap-3 p-6"
      aria-busy="true"
      aria-live="polite"
    >
      <UProgress class="w-48" />
      <p class="text-sm text-muted">Connecting to your local library...</p>
    </div>

    <div
      v-else-if="bootError"
      class="flex min-h-dvh items-center justify-center p-6"
      role="alert"
    >
      <div class="flex w-full max-w-md flex-col gap-3">
        <UAlert
          color="error"
          variant="subtle"
          title="Unable to start Chronicles Decree"
          :description="bootError.message"
        />
        <p v-if="bootError.code" class="text-meta text-muted">
          Error code: {{ bootError.code }}
        </p>
        <UButton label="Retry" :loading="session.loading" class="self-start" @click="retryBoot" />
      </div>
    </div>

    <div v-else-if="showShell" class="flex h-dvh min-h-0 flex-col">
      <a
        href="#app-main"
        class="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:border focus:border-default focus:bg-elevated focus:px-3 focus:py-2 focus:text-sm focus:text-highlighted"
      >
        Skip to main content
      </a>

      <AppTopBar :menu-items="menuItems">
        <template #chat><ChatMainBar v-if="route.name === 'chat'" /></template>
        <template #status><StatusPopover /></template>
        <template #profile><ProfileMenu /></template>
      </AppTopBar>

      <main
        id="app-main"
        tabindex="-1"
        class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
        <RouterView v-slot="{ Component, route: viewRoute }">
          <component :is="Component" :key="viewKey(viewRoute)" />
        </RouterView>
      </main>
    </div>

    <div
      v-else-if="awaitingAuthRedirect"
      class="flex min-h-dvh flex-col items-center justify-center gap-3 p-6"
      aria-busy="true"
      aria-live="polite"
    >
      <UProgress class="w-48" />
      <p class="text-sm text-muted">Redirecting to sign in...</p>
    </div>

    <RouterView v-else v-slot="{ Component, route: viewRoute }">
      <component :is="Component" :key="viewKey(viewRoute)" />
    </RouterView>

    <OverlayHost />
    <SelfDialogHost />
    <DraftGuardHost />
    <TerminalToasts />
  </UApp>
</template>
