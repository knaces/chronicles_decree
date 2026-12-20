<script setup lang="ts">
// Shell header: brand/home link, desktop flat primary navigation (vendor
// Menubar fed by the single navigation registry), collapsed global menu below
// the responsive breakpoint, active chat menu, spotlight button, rail toggles
// (chat workspace only), single-owner theme toggle, and user menu (account,
// shortcuts, restore windows, log out).
import { computed, ref } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { Button, Menu, Menubar } from 'openvue';
import type { MenuItem } from 'openvue/menuitem';
import { BarsIcon, PlusIcon, SearchIcon, ThLargeIcon } from '@/design';
import { useSessionStore, useUiStateStore } from '@/stores';
import { restoreWindows } from '@/surfaces';
import { useAppTheme } from '@/composables/useAppTheme';
import { useMediaQuery } from '@/composables/useMediaQuery';
import { useLogout } from '@/composables/useLogout';
import { detectPlatform, formatKeyCombo } from '@/composables/shortcuts';
import { logoutAvailable } from '@/app/auth-modes';
import { openSettingsOverlay } from '@/app/settings-overlay';
import GlobalMenu from './GlobalMenu.vue';
import ChatHeaderMenu from './ChatHeaderMenu.vue';
import {
  NAV_ACTIONS,
  PRIMARY_DESTINATIONS,
  getNavAction,
  isDestinationActive,
  newChatTarget,
  settingsOverlaySlug,
  userMenuDestinations,
} from './navigation';
import type { NavTarget } from './navigation';

interface NavMenuItem extends MenuItem {
  to: NavTarget;
  active: boolean;
}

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

// Header navigation breakpoint: below this width the primary Menubar is
// replaced by the GlobalMenu button and New chat becomes icon-only. Owned here
// and intentionally independent of the rail/drawer `narrow` prop (<=900px).
const COMPACT_NAV_MAX_WIDTH = '1239.98px';
const compactNav = useMediaQuery(`(max-width: ${COMPACT_NAV_MAX_WIDTH})`);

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

const shortcutsLabel = computed(() => getNavAction('shortcuts')?.label ?? 'Shortcuts');
const logoutLabel = computed(() => {
  const def = NAV_ACTIONS.find((action) => action.id === 'logout');
  return def?.label ?? 'Log out';
});
const canLogout = computed(() => logoutAvailable(session.authStatus, session.account?.has_password));

const navModel = computed<NavMenuItem[]>(() =>
  PRIMARY_DESTINATIONS.map((dest) => {
    const active = isDestinationActive(dest, route.path);
    return {
      key: dest.id,
      label: dest.label,
      to: dest.to,
      active,
      class: active ? 'app-nav-item app-nav-item--active' : 'app-nav-item',
    };
  }),
);

function navItemTarget(item: MenuItem): NavTarget {
  return (item as NavMenuItem).to;
}

function navItemActive(item: MenuItem): boolean {
  return (item as NavMenuItem).active === true;
}

const chatId = computed<string | null>(() => {
  const raw = route.params.id;
  return route.name === 'chat' && typeof raw === 'string' && raw.length > 0 ? raw : null;
});

function goNewChat(): void {
  void router.push(newChatTarget());
}

function goDestination(target: NavTarget): void {
  void router.push(target);
}

function onNavItemClick(event: MouseEvent, item: MenuItem): void {
  if (!chatId.value) return;
  const target = navItemTarget(item);
  const slug = settingsOverlaySlug(target.path);
  if (slug === null) return;
  event.preventDefault();
  openSettingsOverlay(slug.length > 0 ? slug : undefined);
}

const openWindowCount = computed(
  () => ui.openWindows.filter((record) => record.host === 'window').length,
);

const userItems = computed<MenuItem[]>(() => {
  const items: MenuItem[] = [
    { label: `Signed in as ${displayName.value}`, disabled: true },
    { separator: true },
  ];
  for (const dest of userMenuDestinations(session.isAdmin)) {
    items.push({ label: dest.label, command: () => goDestination(dest.to) });
  }
  items.push({ label: shortcutsLabel.value, command: () => emit('open-shortcuts') });
  if (openWindowCount.value > 0) {
    items.push({
      label: `Restore open windows (${openWindowCount.value})`,
      command: () => {
        restoreWindows();
      },
    });
  }
  if (canLogout.value) {
    items.push({ separator: true }, { label: logoutLabel.value, command: () => void logout() });
  }
  return items;
});

function toggleUserMenu(event: Event): void {
  userMenu.value?.toggle(event);
}
</script>

<template>
  <header class="app-header">
    <div class="app-header__left u-flex">
      <RouterLink to="/" class="brand-link">Chronicles Decree</RouterLink>
      <Menubar
        v-if="!compactNav"
        class="app-nav"
        :model="navModel"
        :breakpoint="COMPACT_NAV_MAX_WIDTH"
        aria-label="Primary navigation"
        :pt="{
          root: { style: 'border: 0; background: transparent; padding: 0; min-width: 0; overflow-x: auto; scrollbar-width: none;' },
          rootList: { style: 'gap: 0; flex-wrap: nowrap;' },
          item: { style: 'flex: none;' },
        }"
      >
        <template #item="{ item }">
          <RouterLink
            :to="navItemTarget(item)"
            class="app-nav-link"
            :class="{ 'app-nav-link--active': navItemActive(item) }"
            :aria-current="navItemActive(item) ? 'page' : undefined"
            @click="onNavItemClick($event, item)"
          >
            {{ item.label }}
          </RouterLink>
        </template>
      </Menubar>
      <GlobalMenu v-else />
      <ChatHeaderMenu v-if="chatId" :chat-id="chatId" />
    </div>
    <span class="u-grow"></span>
    <div class="app-header__right u-flex u-gap-1">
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
        class="new-chat-button"
        size="small"
        :rounded="compactNav"
        :label="compactNav ? undefined : 'New chat'"
        aria-label="New chat"
        v-tooltip.bottom="'New chat'"
        @click="goNewChat"
      >
        <template #icon><PlusIcon /></template>
      </Button>
      <Button
        text
        size="small"
        class="user-menu-button"
        :label="displayName"
        aria-label="User menu"
        @click="toggleUserMenu"
      />
      <Menu ref="userMenu" :model="userItems" popup />
    </div>
  </header>
</template>

<style scoped>
.app-header__left {
  align-items: center;
  min-width: 0;
  flex: 1 1 auto;
  gap: 0.375rem;
  overflow: hidden;
}
.app-header__right {
  align-items: center;
  flex: 0 0 auto;
}
.brand-link {
  color: inherit;
  text-decoration: none;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 10rem;
  flex: 0 1 auto;
}
.app-nav {
  min-width: 0;
  max-width: 100%;
  flex: 0 1 auto;
}
.app-nav-link {
  display: inline-flex;
  align-items: center;
  min-height: 2rem;
  padding: 0.2rem 0.3rem;
  border-radius: 6px;
  border: 1px solid transparent;
  color: inherit;
  text-decoration: none;
  font-size: 0.8rem;
  white-space: nowrap;
  box-sizing: border-box;
}
.app-nav-link:hover {
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.1));
}
.app-nav-link--active {
  background: var(--p-highlight-background, rgba(127, 127, 127, 0.16));
  border-color: var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  font-weight: 600;
}
.app-nav-link:focus-visible {
  outline: 2px solid var(--p-primary-color, currentColor);
  outline-offset: -2px;
}
.user-menu-button {
  max-width: 8rem;
}
.user-menu-button :deep(.p-button-label) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.new-chat-button {
  flex: 0 0 auto;
  white-space: nowrap;
}
.new-chat-button :deep(.p-button-label) {
  white-space: nowrap;
}
</style>
