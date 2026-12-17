<script setup lang="ts">
// Shell header: brand/home link, global menu, active chat menu, spotlight
// button, rail toggles (chat workspace only), theme toggle, user menu.
import { computed, ref } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { Button, Menu } from 'openvue';
import type { MenuItem } from 'openvue/menuitem';
import { BarsIcon, SearchIcon, ThLargeIcon } from '@/design';
import { useSessionStore, useUiStateStore } from '@/stores';
import { restoreWindows } from '@/surfaces';
import { useAppTheme } from '@/composables/useAppTheme';
import { useLogout } from '@/composables/useLogout';
import { detectPlatform, formatKeyCombo } from '@/composables/shortcuts';
import GlobalMenu from './GlobalMenu.vue';
import ChatHeaderMenu from './ChatHeaderMenu.vue';

const props = defineProps<{
  showRailToggles: boolean;
  narrow: boolean;
  leftOpen: boolean;
  rightOpen: boolean;
}>();

const emit = defineEmits<{
  (e: 'open-spotlight'): void;
  (e: 'open-shortcuts'): void;
  (e: 'toggle-rail', side: 'left' | 'right'): void;
}>();

const route = useRoute();
const router = useRouter();
const session = useSessionStore();
const ui = useUiStateStore();
const { mode: themeMode, toggle: toggleTheme } = useAppTheme();
const { logout } = useLogout();
const userMenu = ref<InstanceType<typeof Menu> | null>(null);

const platform = detectPlatform();
const spotlightHint = computed(
  () => `Spotlight (${formatKeyCombo('Mod+K', platform)})`,
);
const leftLabel = computed(() =>
  props.narrow
    ? props.leftOpen
      ? 'Close left panel'
      : 'Open left panel'
    : 'Toggle left rail',
);
const rightLabel = computed(() =>
  props.narrow
    ? props.rightOpen
      ? 'Close right panel'
      : 'Open right panel'
    : 'Toggle right rail',
);
const themeLabel = computed(() => (themeMode.value === 'dark' ? 'Light' : 'Dark'));
const displayName = computed(() => session.displayName || 'Account');

const chatId = computed<string | null>(() => {
  const raw = route.params.id;
  return route.name === 'chat' && typeof raw === 'string' && raw.length > 0 ? raw : null;
});

const openWindowCount = computed(
  () => ui.openWindows.filter((record) => record.host === 'window').length,
);

const userItems = computed<MenuItem[]>(() => {
  const items: MenuItem[] = [
    { label: `Signed in as ${displayName.value}`, disabled: true },
    { separator: true },
    { label: 'Account profile', command: () => void router.push('/settings/account') },
    { label: 'Settings', command: () => void router.push('/settings/profile') },
    { label: 'Shortcuts', command: () => emit('open-shortcuts') },
  ];
  if (openWindowCount.value > 0) {
    items.push({
      label: `Restore open windows (${openWindowCount.value})`,
      command: () => {
        restoreWindows();
      },
    });
  }
  items.push({ separator: true }, { label: 'Log out', command: () => void logout() });
  return items;
});

function toggleUserMenu(event: Event): void {
  userMenu.value?.toggle(event);
}
</script>

<template>
  <header class="app-header">
    <div class="u-flex u-gap-2" style="align-items: center; min-width: 0">
      <RouterLink to="/" class="brand-link">Chronicles Decree</RouterLink>
      <GlobalMenu @open-shortcuts="emit('open-shortcuts')" />
      <ChatHeaderMenu v-if="chatId" :chat-id="chatId" />
    </div>
    <div class="u-grow"></div>
    <div class="u-flex u-gap-1" style="align-items: center">
      <Button
        text
        rounded
        size="small"
        :aria-label="spotlightHint"
        v-tooltip.bottom="spotlightHint"
        @click="emit('open-spotlight')"
      >
        <template #icon><SearchIcon /></template>
      </Button>
      <Button
        v-if="showRailToggles"
        text
        rounded
        size="small"
        :aria-label="leftLabel"
        :aria-pressed="leftOpen"
        v-tooltip.bottom="leftLabel"
        @click="emit('toggle-rail', 'left')"
      >
        <template #icon><BarsIcon /></template>
      </Button>
      <Button
        v-if="showRailToggles"
        text
        rounded
        size="small"
        :aria-label="rightLabel"
        :aria-pressed="rightOpen"
        v-tooltip.bottom="rightLabel"
        @click="emit('toggle-rail', 'right')"
      >
        <template #icon><ThLargeIcon /></template>
      </Button>
      <Button
        text
        size="small"
        :label="themeLabel"
        aria-label="Toggle light or dark theme"
        v-tooltip.bottom="'Toggle light/dark theme'"
        @click="toggleTheme"
      />
      <Button
        text
        size="small"
        :label="displayName"
        aria-label="User menu"
        @click="toggleUserMenu"
      />
      <Menu ref="userMenu" :model="userItems" popup />
    </div>
  </header>
</template>

<style scoped>
.brand-link {
  color: inherit;
  text-decoration: none;
  font-weight: 600;
  white-space: nowrap;
}
</style>
