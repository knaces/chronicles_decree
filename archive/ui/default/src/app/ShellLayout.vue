<script setup lang="ts">
// Main shell layout: header, docked left/right rails (chat workspace only),
// narrow one-at-a-time overlay drawers (<900px), center main slot with skip
// links, job dock, overlay host, spotlight, and shortcut help.
import { computed, defineAsyncComponent, ref, watch, watchEffect } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Dialog, Drawer } from 'openvue';
import { useChatStore, useChatsStore, useJobsStore, useTourStore, useUiStateStore } from '@/stores';
import { closeOverlay, overlayState } from '@/surfaces';
import { useHotkeys } from '@/composables/useHotkeys';
import { useMediaQuery } from '@/composables/useMediaQuery';
import { settingsDestinationTarget } from '@/components/shell/navigation';
import { tourScopeOfRoute } from '@/components/shell/tour-steps';
import { closeDrawerSide, drawerSide, toggleDrawerSide } from '@/app/shell-state';
import type { RailSide } from '@/app/shell-state';
import {
  closeSettingsOverlay,
  openSettingsOverlay,
  settingsOverlayState,
} from '@/app/settings-overlay';
import AppHeader from '@/components/shell/AppHeader.vue';
import RailPanel from '@/components/shell/RailPanel.vue';
import OverlayHost from '@/components/shell/OverlayHost.vue';
import Spotlight from '@/components/shell/Spotlight.vue';
import ShortcutHelp from '@/components/shell/ShortcutHelp.vue';
import TourOverlay from '@/components/shell/TourOverlay.vue';
import JobDock from '@/components/jobs/JobDock.vue';

const SettingsView = defineAsyncComponent(() => import('@/views/settings/SettingsView.vue'));

const route = useRoute();
const router = useRouter();
const ui = useUiStateStore();
const jobs = useJobsStore();
const chatStore = useChatStore();
const chats = useChatsStore();
const tour = useTourStore();

const narrow = useMediaQuery('(max-width: 900px)');
const spotlightOpen = ref(false);
const helpOpen = ref(false);
const settingsViewRef = ref<{ requestClose?: () => void } | null>(null);

const isChatRoute = computed(() => route.name === 'chat');
const settingsOverlayOpen = computed(() => settingsOverlayState.value !== null);
const settingsOverlayTab = computed(() => settingsOverlayState.value?.tab ?? 'defaults');

function requestSettingsClose(): void {
  if (settingsViewRef.value && typeof settingsViewRef.value.requestClose === 'function') {
    settingsViewRef.value.requestClose();
    return;
  }
  closeSettingsOverlay();
}

function openGlobalSettings(): void {
  if (isChatRoute.value) {
    openSettingsOverlay();
    return;
  }
  void router.push(settingsDestinationTarget());
}

const railsAttr = computed<'none' | 'left' | 'right' | 'both'>(() => {
  if (!isChatRoute.value || narrow.value) return 'none';
  const left = ui.layout.leftRailOpen;
  const right = ui.layout.rightRailOpen;
  if (left && right) return 'both';
  if (left) return 'left';
  if (right) return 'right';
  return 'none';
});

const leftDocked = computed(() => isChatRoute.value && !narrow.value && ui.layout.leftRailOpen);
const rightDocked = computed(() => isChatRoute.value && !narrow.value && ui.layout.rightRailOpen);

const leftHeaderOpen = computed(() =>
  narrow.value ? drawerSide.value === 'left' : ui.layout.leftRailOpen,
);
const rightHeaderOpen = computed(() =>
  narrow.value ? drawerSide.value === 'right' : ui.layout.rightRailOpen,
);

const leftDrawerVisible = computed({
  get: () => narrow.value && drawerSide.value === 'left',
  set: (value: boolean) => {
    if (!value && drawerSide.value === 'left') drawerSide.value = null;
  },
});
const rightDrawerVisible = computed({
  get: () => narrow.value && drawerSide.value === 'right',
  set: (value: boolean) => {
    if (!value && drawerSide.value === 'right') drawerSide.value = null;
  },
});

function toggleRail(side: RailSide): void {
  if (!isChatRoute.value) return;
  if (narrow.value) {
    toggleDrawerSide(side);
    return;
  }
  void ui.toggleRail(side);
}

function openSpotlight(): void {
  helpOpen.value = false;
  spotlightOpen.value = true;
}

function openHelp(): void {
  spotlightOpen.value = false;
  helpOpen.value = true;
}

function startTourReplay(): void {
  helpOpen.value = false;
  spotlightOpen.value = false;
  if (settingsOverlayOpen.value) closeSettingsOverlay();
  const routeName = typeof route.name === 'string' ? route.name : null;
  if (tourScopeOfRoute(routeName) === null) {
    void router.push('/');
  }
  tour.start();
}

useHotkeys({
  'global.spotlight': openSpotlight,
  'global.settings': openGlobalSettings,
  'global.toggleLeftRail': () => toggleRail('left'),
  'global.toggleRightRail': () => toggleRail('right'),
  'global.toggleJobs': () => jobs.toggleDock(),
  'global.help': openHelp,
  'global.escape': () => {
    if (spotlightOpen.value) spotlightOpen.value = false;
    else if (helpOpen.value) helpOpen.value = false;
    else if (settingsOverlayOpen.value) requestSettingsClose();
    else if (drawerSide.value) closeDrawerSide();
    else if (overlayState.value) closeOverlay();
    else if (tour.active) void tour.dismiss();
  },
});

// Narrow resizes close drawers; route changes dismiss transient shell layers.
watch(narrow, (isNarrow) => {
  if (!isNarrow) closeDrawerSide();
});
watch(
  () => route.path,
  () => {
    spotlightOpen.value = false;
    helpOpen.value = false;
    closeDrawerSide();
  },
);

// Document title follows the active chat name once loaded.
const activeChatId = computed<string | null>(() => {
  const raw = route.params.id;
  return route.name === 'chat' && typeof raw === 'string' && raw.length > 0 ? raw : null;
});
watchEffect(() => {
  if (typeof document === 'undefined') return;
  const id = activeChatId.value;
  if (!id) return;
  const active = chatStore.activeChatId === id ? chatStore.chat : null;
  const name = active?.name || chats.get(id)?.name;
  if (name) document.title = `${name} - Chronicles Decree`;
});
</script>

<template>
  <div class="app-shell" :data-rails="railsAttr">
    <a class="skip-link" href="#app-main">Skip to main content</a>
    <a v-if="leftDocked" class="skip-link skip-link--second" href="#app-rail-left">
      Skip to left rail
    </a>
    <a v-if="rightDocked" class="skip-link skip-link--third" href="#app-rail-right">
      Skip to right rail
    </a>

    <AppHeader
      :show-rail-toggles="isChatRoute"
      :narrow="narrow"
      :left-open="leftHeaderOpen"
      :right-open="rightHeaderOpen"
      @open-spotlight="openSpotlight"
      @open-shortcuts="openHelp"
      @toggle-rail="toggleRail"
    />

    <div class="app-body">
      <aside v-if="leftDocked" id="app-rail-left" class="app-rail-left" aria-label="Left rail">
        <RailPanel side="left" />
      </aside>

      <main id="app-main" class="app-main" tabindex="-1">
        <slot />
      </main>

      <aside v-if="rightDocked" id="app-rail-right" class="app-rail-right" aria-label="Right rail">
        <RailPanel side="right" />
      </aside>
    </div>

    <Drawer
      v-model:visible="leftDrawerVisible"
      position="left"
      :showCloseIcon="true"
      :blockScroll="true"
      :pt="{ root: { style: 'width: min(20rem, 85vw)' } }"
    >
      <RailPanel v-if="drawerSide === 'left'" side="left" drawer @collapse="closeDrawerSide" />
    </Drawer>
    <Drawer
      v-model:visible="rightDrawerVisible"
      position="right"
      :showCloseIcon="true"
      :blockScroll="true"
      :pt="{ root: { style: 'width: min(20rem, 85vw)' } }"
    >
      <RailPanel v-if="drawerSide === 'right'" side="right" drawer @collapse="closeDrawerSide" />
    </Drawer>

    <JobDock />
    <OverlayHost />

    <Dialog
      :visible="settingsOverlayOpen"
      modal
      :show-header="false"
      :closable="false"
      :close-on-escape="false"
      :dismissable-mask="false"
      :draggable="false"
      :block-scroll="true"
      :style="{
        width: '100vw',
        height: '100dvh',
        maxHeight: '100dvh',
        margin: 0,
        borderRadius: 0,
      }"
      :pt="{
        root: { style: 'width: 100vw; height: 100dvh; max-height: 100dvh; margin: 0; border-radius: 0;' },
        content: { style: 'height: 100%; max-height: 100dvh; display: flex; flex-direction: column; overflow: hidden;' },
      }"
      @update:visible="(value: boolean) => { if (!value) requestSettingsClose(); }"
    >
      <div v-if="settingsOverlayOpen" class="settings-overlay-shell u-col">
        <SettingsView
          ref="settingsViewRef"
          overlay
          :initial-tab="settingsOverlayTab"
          @close="closeSettingsOverlay"
        />
      </div>
    </Dialog>

    <Spotlight v-model:visible="spotlightOpen" @open-shortcuts="openHelp" />
    <ShortcutHelp v-model:visible="helpOpen" @replay-tour="startTourReplay" />
    <TourOverlay />
  </div>
</template>

<style scoped>
.skip-link--second:focus {
  left: 11rem;
}
.skip-link--third:focus {
  left: 19rem;
}
.settings-overlay-shell {
  height: 100%;
  min-height: 0;
  overflow: hidden;
}
</style>
