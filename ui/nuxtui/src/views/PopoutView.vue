<script setup lang="ts">
// Minimal popout host for /popout/:surface. Resolves the surface definition
// once (context pinned from the initial route query; navigating never
// retargets the surface), self-registers its ui.windows record and tombstones
// it on close/dock/pagehide/unmount, and owns the full-viewport UMain/UPage
// shell. Editor and media surfaces receive the same page chrome through the
// injected window frame so there is one header, Close/Dock pair and scroll
// owner.
// Close/Dock wait for the popup's dirty drafts guard, then write a single
// closeIntent tombstone and close the OS window; the main window's ui.windows
// watcher owns all dock routing/selection/panel activation (popups never
// self-navigate).
import { computed, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UMain from '@nuxt/ui/components/Main.vue';
import UPage from '@nuxt/ui/components/Page.vue';
import UPageBody from '@nuxt/ui/components/PageBody.vue';
import UPageHeader from '@nuxt/ui/components/PageHeader.vue';
import WindowDockButton from '@/components/container/WindowDockButton.vue';
import { provideOverlayDialogFooter } from '@/composables/overlay-dialog-footer';
import { WINDOW_CHROME_KEY } from '@/components/container/window-chrome';
import { useTitle } from '@vueuse/core';
import SurfaceHost from '@/surfaces/SurfaceHost.vue';
import { useChatPresence } from '@/composables/use-chat-presence';
import {
  buildWindowRecord,
  canHostSurface,
  getSurface,
  rememberWindowSpot,
  surfaceContextFromQuery,
  windowSpotKey,
} from '@/surfaces';
import type { SurfaceContext } from '@/surfaces';
import type { WindowRecord } from '@/stores';
import { useChatStore, useChatsStore, useDraftsStore, useUiStateStore } from '@/stores';

const route = useRoute();
const ui = useUiStateStore();
const chat = useChatStore();
const chats = useChatsStore();
const drafts = useDraftsStore();
const popoutFooter = provideOverlayDialogFooter();
const popoutFooterTarget = popoutFooter.target;
const popoutFooterBusy = popoutFooter.busy;

// Pinned surface + context from the initial route (never retargeted).
const rawSurface = route.params.surface;
const surfaceId = Array.isArray(rawSurface) ? rawSurface[0] ?? '' : String(rawSurface ?? '');
const resolvedDefinition = getSurface(surfaceId);
const definition =
  resolvedDefinition && canHostSurface(surfaceId, 'window') ? resolvedDefinition : undefined;
const ctx: SurfaceContext = surfaceContextFromQuery(surfaceId, route.query);

function surfaceTitle(): string {
  if (!definition) return 'Unknown surface';
  try {
    return definition.title(ctx);
  } catch {
    return definition.id;
  }
}

const title = surfaceTitle();
/** Two windows of one panel tell their chats apart by name. */
const windowTitle = computed(() => {
  const name = chats.chats.find((item) => item.id === ctx.chatId)?.name;
  return name ? `${title} - ${name}` : title;
});
if (ctx.chatId) useTitle(windowTitle);
const instanceKey = definition ? definition.instanceKey(ctx) : '';
const unknownDescription = `Unknown surface "${surfaceId}". It is not present in the surface registry or cannot open in its own window.`;

// Chat context binding: chat-scoped surfaces opened in their own window bind
// the pinned chat (same open/close-owned pattern as ChatView) so chat-bound
// store reads work here; never retargets, and unmount closes only this chat.
const ownedChatId = ctx.chatId && ctx.chatId.length > 0 ? ctx.chatId : '';

// Presence detector for chat-bound popouts: document scope (this whole
// window is the pinned chat surface), independent per-window id/reporting.
useChatPresence(() => (definition && ownedChatId ? ownedChatId : null));
let disposed = false;
let ownedChatGeneration = 0;
const chatDeleted = ref(false);

async function bindOwnedChat(): Promise<void> {
  if (!definition || !ownedChatId) return;
  const generation = ++ownedChatGeneration;
  let opened = false;
  try {
    opened = await chat.openChat(ownedChatId);
  } catch {
    // openChat records its own error state; the popout stays usable.
    return;
  }
  if (chatDeleted.value) return;
  if (!opened && isChatNotFound(chat.error)) {
    markChatDeleted();
    return;
  }
  // A late resolve after unmount must not leave a chat bound in a closed popup.
  if (disposed || generation !== ownedChatGeneration) {
    if (chat.activeChatId === ownedChatId) chat.closeChat();
  }
}

function isChatNotFound(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const shape = error as { status?: unknown; code?: unknown };
  return shape.status === 404 || shape.code === 'not_found';
}

function unbindOwnedChat(): void {
  if (!definition || !ownedChatId) return;
  if (chat.activeChatId !== ownedChatId) return;
  chat.closeChat();
}

function markChatDeleted(): void {
  if (chatDeleted.value || !ownedChatId) return;
  chatDeleted.value = true;
  unbindOwnedChat();
  closeWindow();
}

// Worker chat-deleted broadcast: a popout pinned to the deleted chat resets to
// a notice panel and tombstones its window record instead of rendering a dead
// chat-scoped surface. Other chats' deletions are ignored.
watch(
  () => (chats as { lastDeletion?: { chatId?: string } | null }).lastDeletion,
  (deletion) => {
    if (!deletion || !ownedChatId || deletion.chatId !== ownedChatId) return;
    markChatDeleted();
  },
  { immediate: true },
);

// Window lifecycle record: only a valid window-hosted surface self-registers.
const record = definition ? buildWindowRecord(definition.id, ctx, instanceKey) : null;
let closed = false;
let closing = false;
let observedOpen = false;
/** Why a Close or Dock left this window open, in words for the person. */
const stayedOpen = ref('');
/** The browser closes a window a moment after it is asked; one still here then stays. */
const CLOSE_WAIT_MS = 1000;
let closeCheck: ReturnType<typeof setTimeout> | undefined;

function ownObservedRecord(rows: unknown): WindowRecord | null {
  if (!record || !Array.isArray(rows)) return null;
  return (
    (rows as WindowRecord[]).find(
      (row) => row.surface === record.surface && row.instanceKey === record.instanceKey,
    ) ?? null
  );
}

function observedRecordClosed(): boolean {
  const rows = (ui as { windows?: unknown }).windows;
  const row = ownObservedRecord(rows);
  return row !== null && row.open === false;
}

// A tombstone written by another actor (the main window's panel Dock or another
// peer) closes this popup without a second tombstone write.
watch(
  () => (ui as { windows?: unknown }).windows,
  (rows) => {
    const row = ownObservedRecord(rows);
    if (!row) return;
    if (row.open) {
      observedOpen = true;
      return;
    }
    if (observedOpen && !closed) {
      closed = true;
      closeOsWindow();
    }
  },
  { immediate: true },
);

function registerWindow(): void {
  if (!record) return;
  closed = false;
  void ui.recordWindowOpen(record);
}

// Single close-intent tombstone shared by OS close/pagehide (non-persisted),
// unmount, and Close/Dock after their guard passes. An already-observed
// tombstone (e.g. main's panel Dock) closes the window without a second write.
function closeWindow(): void {
  if (!record || closed) return;
  closed = true;
  if (observedRecordClosed()) return;
  void ui.recordWindowClosed(record.surface, record.instanceKey, 'close');
}

function closeOsWindow(): void {
  if (typeof window === 'undefined') return;
  try {
    window.close();
  } catch {
    // The check below says what the person can do.
  }
  clearTimeout(closeCheck);
  closeCheck = setTimeout(() => {
    if (disposed) return;
    stayedOpen.value = 'The browser does not let the app close this window. Close it with the button of the window itself.';
  }, CLOSE_WAIT_MS);
}

/** Dirty drafts owned by this popup window (Pinia store is per window). */
function requestPopupLeave(): Promise<boolean> {
  const ownedKeys = Array.isArray(drafts.dirtyKeys) ? [...drafts.dirtyKeys] : [];
  return drafts.requestLeave(ownedKeys);
}

async function runIntent(intent: 'close' | 'dock'): Promise<void> {
  if (closing || closed || popoutFooter.busy.value) return;
  closing = true;
  try {
    const proceed = await requestPopupLeave();
    // Cancel/Stay keeps the popup open with no tombstone; a pagehide/unmount
    // that already tombstoned takes over (closed) and aborts this intent.
    if (!proceed || closed) return;
    closed = true;
    stayedOpen.value = '';
    if (record && !observedRecordClosed()) {
      const saved = await ui
        .recordWindowClosed(record.surface, record.instanceKey, intent)
        .catch(() => false);
      if (!saved) {
        // The app would not know: a docked panel would be in neither window.
        closed = false;
        stayedOpen.value = `${intent === 'dock' ? 'Dock' : 'Close'} did not work. Try again.`;
        return;
      }
    }
    closeOsWindow();
  } finally {
    closing = false;
  }
}

function onPageHide(event: PageTransitionEvent): void {
  if (event.persisted) return;
  closeWindow();
}

function onPageShow(event: PageTransitionEvent): void {
  if (!event.persisted) return;
  registerWindow();
}

let forgetSpot: (() => void) | null = null;

onMounted(() => {
  disposed = false;
  if (definition) forgetSpot = rememberWindowSpot(windowSpotKey(definition.id, ctx));
  if (chatDeleted.value) return;
  void bindOwnedChat();
  if (typeof window === 'undefined') return;
  window.addEventListener('pagehide', onPageHide);
  window.addEventListener('pageshow', onPageShow);
  registerWindow();
});

onBeforeUnmount(() => {
  disposed = true;
  clearTimeout(closeCheck);
  forgetSpot?.();
  if (typeof window !== 'undefined') {
    window.removeEventListener('pagehide', onPageHide);
    window.removeEventListener('pageshow', onPageShow);
  }
  closeWindow();
  unbindOwnedChat();
});

// Dock is a declared transfer: only surfaces whose registry hosts include a
// panel/overlay/page host can return to the main app from window chrome.
const canDock = definition
  ? definition.hosts.some((host) => host === 'panel' || host === 'overlay' || host === 'page')
  : false;

function closePopout(): void {
  void runIntent('close');
}

function dockToApp(): void {
  if (!definition || !canDock) return;
  void runIntent('dock');
}

function leaveToApp(): void {
  closeWindow();
  closeOsWindow();
}

// Single Dock descriptor shared by the injected surface chrome and the
// AppContainer window variant actions row (rendered via WindowDockButton).
const dockAction = canDock
  ? { label: 'Dock', ariaLabel: `Dock ${title} back into the app`, onClick: dockToApp }
  : null;

// Editor and media bodies own the shared page frame in window hosts. Ordinary
// surfaces use the page composition below.
const hostsOwnChrome =
  definition?.id === 'library.editor' ||
  definition?.id === 'connection.editor' ||
  definition?.selfDialog === true;
if (hostsOwnChrome) {
  provide(WINDOW_CHROME_KEY, {
    closable: true,
    close: closePopout,
    dock: dockAction,
  });
}
</script>

<template>
  <UMain
    data-view="popout"
    class="flex h-dvh min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-default text-default"
  >
    <UAlert
      v-if="stayedOpen"
      color="warning"
      variant="subtle"
      class="shrink-0 rounded-none"
      :title="stayedOpen"
      role="alert"
      data-popout-stayed-open
    />
    <div
      v-if="chatDeleted"
      data-popout-chat-deleted
      class="flex h-dvh min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden bg-default p-4 text-default"
    >
      <div class="flex w-full max-w-md flex-col gap-3">
        <UAlert
          color="neutral"
          variant="subtle"
          title="Chat deleted"
          :description="`Chat #${ownedChatId} was deleted. Close this window and open another chat from the app.`"
          role="alert"
          data-popout-chat-deleted-notice
        />
        <UButton
          label="Close window"
          color="neutral"
          variant="soft"
          class="self-start touch-target"
          @click="leaveToApp"
        />
      </div>
    </div>
    <div
      v-else-if="definition && hostsOwnChrome"
      data-popout-chrome="surface"
      class="flex h-dvh min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-default text-default"
    >
      <SurfaceHost :surface-id="surfaceId" :context="ctx" />
    </div>
    <UPage v-else data-popout-chrome="page" class="h-full min-h-0 min-w-0">
      <UPageHeader
        :title="definition ? windowTitle : 'Unknown surface'"
        :as="{ root: 'header', title: 'h1' }"
      >
        <template #links>
          <WindowDockButton
            v-if="dockAction"
            :dock="dockAction"
            :disabled="popoutFooterBusy"
          />
          <UButton
            data-window-chrome-close
            label="Close"
            aria-label="Close"
            color="neutral"
            variant="soft"
            class="touch-target"
            :disabled="popoutFooterBusy"
            @click="closePopout"
          />
        </template>
      </UPageHeader>
      <UPageBody class="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <SurfaceHost v-if="definition" :surface-id="surfaceId" :context="ctx" />
        <div v-else class="flex flex-col gap-3 p-3">
          <UAlert
            color="error"
            variant="subtle"
            title="Unknown surface"
            :description="unknownDescription"
          />
          <UButton
            label="Back to app"
            color="neutral"
            variant="soft"
            class="self-start touch-target"
            @click="leaveToApp"
          />
        </div>
      </UPageBody>
      <div ref="popoutFooterTarget" data-window-footer-target class="shrink-0" />
    </UPage>
  </UMain>
</template>
