<script setup lang="ts">
// App root: boot sequence (uiState -> health -> session/bootstrap -> authed
// stores), capability notice, boot error + retry, auth gate/layout selection
// (minimal routes vs shell layout with top bar), session-driven navigation,
// and the single root overlay host (Nuxt UI useOverlay stack).
import { computed, onMounted, watch } from 'vue';
import { RouterView, useRoute, useRouter } from 'vue-router';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UApp from '@nuxt/ui/components/App.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UProgress from '@nuxt/ui/components/Progress.vue';
import UMain from '@nuxt/ui/components/Main.vue';
import { applyAppearance } from '@/app/appearance';
import { useAppBoot } from '@/app/boot';
import { routeLayout } from '@/app/guards';
import { useChatRoute } from '@/app/chat-route';
import { modalDialogOpen } from '@/app/hotkeys';
import { buildDestinationMenuItems, buildTopBarNavItems } from '@/app/menus';
import { useAskedAction } from '@/app/guide-jump';
import { closeGuide } from '@/guide/state';
import { useOpenInAppHandler } from '@/app/open-in-app';
import { pendingPath } from '@/app/pending-route';
import { useWindowIntentHandler } from '@/app/window-intents';
import AppTopBar from '@/components/container/AppTopBar.vue';
import ChatMainBar from '@/components/chat/ChatMainBar.vue';
import { useChatPanelToggle } from '@/components/chat/chat-panel-drawer';
import ChatPagePane from '@/components/shell/ChatPagePane.vue';
import ConnectionBar from '@/components/shell/ConnectionBar.vue';
import DraftGuardHost from '@/components/shell/DraftGuardHost.vue';
import LogoutHost from '@/components/shell/LogoutHost.vue';
import LoadingBar from '@/components/shell/LoadingBar.vue';
import OverlayHost from '@/components/shell/OverlayHost.vue';
import SelfDialogHost from '@/components/shell/SelfDialogHost.vue';
import StarterDialog from '@/components/starter/StarterDialog.vue';
import TerminalToasts from '@/components/shell/TerminalToasts.vue';
import ReturnToChat from '@/components/shell/ReturnToChat.vue';
import ProfileMenu from '@/components/shell/ProfileMenu.vue';
import ThemeToggle from '@/components/shell/ThemeToggle.vue';
import MuteButton from '@/components/shell/MuteButton.vue';
import SoundNotices from '@/components/shell/SoundNotices.vue';
import StatusPopover from '@/components/shell/StatusPopover.vue';
import { useUnloadGuard } from '@/composables/drafts';
import { useHotkeys } from '@/composables/hotkeys';
import { closeOverlay, overlayState } from '@/surfaces/overlay';
import {
  activityChatIdFor,
  closeCommandPalette,
  openActivity,
  openCommandPalette,
  openShortcuts,
} from '@/surfaces/openers';
import { useChatWorkspaceStore, useSessionStore, useUiStateStore } from '@/stores';
import { plainConnectionError } from '@/stores/helpers';

const route = useRoute();
const router = useRouter();
const session = useSessionStore();
const chatWorkspace = useChatWorkspaceStore();
const uiState = useUiStateStore();
const chatPanelToggle = useChatPanelToggle();
const { chatRoute, chatId, pageOpen, shownRouteName } = useChatRoute();
const boot = useAppBoot();
const { booting, bootError, retryBoot, start } = boot;

useUnloadGuard();
// Main window owns close/dock intent handling over ui.windows tombstones;
// popout minimal routes never install the handler.
useWindowIntentHandler();
useOpenInAppHandler();

onMounted(async () => {
  await start();
});

// Once the saved values are known, so a window keeps its last ones until then.
watch(
  () =>
    uiState.hydrated
      ? { appearance: uiState.prefs.appearance, customCss: uiState.prefs.customCss }
      : null,
  (next) => {
    if (next) applyAppearance(next);
  },
  { immediate: true },
);

// Guards only run on navigation, so a session change (login, logout, expiry,
// step-up) re-runs them for the current route. The redirect rules live in
// app/guards.
watch(
  () => session.state,
  () => {
    const current = router.currentRoute.value;
    // Before the first navigation lands, currentRoute is the router's start
    // placeholder; the pending navigation runs the guard itself.
    if (!session.initialized || current.matched.length === 0) return;
    void router.replace({ ...current, force: true }).catch(() => {
      // Redundant/aborted navigation is harmless here.
    });
  },
);

const publicRoute = computed(() => route.meta.public === true);
const layoutKind = computed(() => routeLayout(route.meta, session.authenticated));
const awaitingAuthRedirect = computed(() => !session.authenticated && !publicRoute.value);
const showShell = computed(
  () => session.authenticated && layoutKind.value === 'shell' && !awaitingAuthRedirect.value,
);

useAskedAction(router, () => showShell.value);

/** The clicked destination is marked before its page is there. */
const markedPath = computed(() => pendingPath.value ?? route.path);
const navItems = computed(() => buildTopBarNavItems(markedPath.value, session.isAdmin));
const mobileMenuItems = computed(() => buildDestinationMenuItems(markedPath.value, session.isAdmin));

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
  return openActivity(activityChatIdFor(shownRouteName.value, chatWorkspace.activeChatId));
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
    closeGuide();
  },
);
watch(showShell, (visible) => {
  if (visible) return;
  closeCommandPalette();
  closeGuide();
});
</script>

<template>
  <!-- Above the footer of an editor and the message box, so a message never covers their buttons. -->
  <UApp :toaster="{ position: 'bottom-right', ui: { viewport: 'bottom-32' } }">
    <UMain
      v-if="!session.supported"
      class="flex min-h-dvh items-center justify-center overflow-y-auto p-6"
    >
      <UCard class="w-full max-w-md" role="alert">
        <template #header>
          <h1 class="text-heading-sm font-semibold">Browser not supported</h1>
        </template>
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
    </UMain>

    <UMain
      v-else-if="booting"
      class="flex min-h-dvh flex-col items-center justify-center gap-3 p-6"
      aria-busy="true"
      aria-live="polite"
    >
      <UProgress class="w-48" />
      <p class="text-sm text-muted">Connecting to your local library...</p>
    </UMain>

    <UMain
      v-else-if="bootError"
      class="flex min-h-dvh items-center justify-center p-6"
    >
      <div class="flex w-full max-w-md flex-col gap-3" role="alert">
        <UAlert
          color="error"
          variant="subtle"
          title="Unable to start Chronicles Decree"
          :description="plainConnectionError(bootError)"
        />
        <p v-if="bootError.code" class="text-meta text-muted">
          Error code: {{ bootError.code }}
        </p>
        <UButton label="Retry" :loading="session.loading" class="self-start" @click="retryBoot" />
      </div>
    </UMain>

    <div v-else-if="showShell" class="flex h-dvh min-h-0 flex-col">
      <a
        href="#app-main"
        class="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:border focus:border-default focus:bg-elevated focus:px-3 focus:py-2 focus:text-sm focus:text-highlighted"
      >
        Skip to main content
      </a>

      <ConnectionBar />
      <AppTopBar
        :nav-items="chatRoute ? undefined : navItems"
        :mobile-menu-items="chatRoute ? undefined : mobileMenuItems"
        brand-to="/"
      >
        <!-- In a chat the bar is the chat's, with one way out to everything else. -->
        <template v-if="chatRoute" #brand>
          <UButton
            to="/"
            label="Close chat"
            color="error"
            variant="outline"
            size="sm"
            class="touch-target shrink-0"
            title="Back to your chats. Nothing is lost."
            data-close-chat
          />
        </template>
        <template v-if="chatRoute" #chat><ChatMainBar /></template>
        <template v-else-if="route.name !== 'chats'" #chat><ReturnToChat /></template>
        <template #sound><MuteButton /></template>
        <template #theme><ThemeToggle :reading-width="chatRoute !== null" /></template>
        <!-- A chat shows its own activity, so only trouble is news there. -->
        <template #status>
          <StatusPopover :problems-only="chatRoute !== null" />
          <!-- In the top bar for its colors: it lies over that bar. -->
          <LoadingBar />
        </template>
        <template #profile><ProfileMenu /></template>
      </AppTopBar>

      <UMain
        id="app-main"
        tabindex="-1"
        class="relative flex min-h-0 min-w-0 flex-1 overflow-hidden"
      >
        <div
          v-if="chatRoute"
          class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
          data-chat-slot
        >
          <RouterView v-slot="{ Component }" :route="chatRoute">
            <component :is="Component" :key="`chat:${chatId}`" />
          </RouterView>
        </div>
        <ChatPagePane v-if="chatRoute && pageOpen" :chat-id="chatId" :chat-path="chatRoute.fullPath">
          <RouterView v-slot="{ Component, route: viewRoute }">
            <component :is="Component" :key="String(viewRoute.name ?? viewRoute.path)" />
          </RouterView>
        </ChatPagePane>
        <div
          v-else-if="!chatRoute"
          class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        >
          <RouterView v-slot="{ Component, route: viewRoute }">
            <component :is="Component" :key="String(viewRoute.name ?? viewRoute.path)" />
          </RouterView>
        </div>
      </UMain>
    </div>

    <UMain
      v-else-if="awaitingAuthRedirect"
      class="flex min-h-dvh flex-col items-center justify-center gap-3 p-6"
      aria-busy="true"
      aria-live="polite"
    >
      <UProgress class="w-48" />
      <p class="text-sm text-muted">Redirecting to log in...</p>
    </UMain>

    <div v-else class="flex h-dvh min-h-0 flex-col">
      <ConnectionBar />
      <RouterView v-slot="{ Component, route: viewRoute }">
        <component :is="Component" :key="String(viewRoute.name ?? viewRoute.path)" />
      </RouterView>
    </div>

    <!-- Starting has a bar of its own. -->
    <LoadingBar v-if="!booting && !showShell" />
    <OverlayHost />
    <StarterDialog v-if="showShell" />
    <SelfDialogHost />
    <DraftGuardHost />
    <LogoutHost />
    <TerminalToasts />
    <SoundNotices />
  </UApp>
</template>
