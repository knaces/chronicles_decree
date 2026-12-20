<script setup lang="ts">
// Settings container (/settings/:tab?): page chrome + tab registry. Admin is
// admin-gated; unknown/hidden tabs fall back to Appearance (router guard also
// normalizes). Each tab is a self-contained prop-less component rendered inside
// a non-scrolling body wrapper (AppContainer split) so tabs own their internal
// scroll/form height.
import { computed, defineAsyncComponent, defineComponent, h } from 'vue';
import type { Component } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import AppContainer from '@/components/container/AppContainer.vue';
import type { SurfaceTab } from '@/components/container/types';
import { DEFAULT_SETTINGS_TAB, SETTINGS_TABS, normalizeSettingsTab } from '@/app/guards';
import type { SettingsTab } from '@/app/guards';
import { useSessionStore } from '@/stores';

const TAB_LABELS: Record<SettingsTab, string> = {
  appearance: 'Appearance',
  scroll: 'Scroll',
  compression: 'Compression',
  regex: 'Regex',
  shared: 'Shared',
  account: 'Account',
  admin: 'Admin',
  debug: 'Debug',
  about: 'About',
};

const SettingsTabLoading = defineComponent({
  name: 'SettingsTabLoading',
  setup() {
    return () =>
      h(
        'div',
        {
          role: 'status',
          'aria-busy': 'true',
          'aria-label': 'Loading settings',
          'data-settings-tab-loading': '',
          class: 'flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-3 sm:p-4',
        },
        [
          h('span', { class: 'sr-only' }, 'Loading settings...'),
          h(USkeleton, { class: 'h-5 w-40 max-w-full' }),
          h(USkeleton, { class: 'h-10 w-full' }),
          h(USkeleton, { class: 'h-4 w-1/2 max-w-full' }),
          h(USkeleton, { class: 'h-10 w-full' }),
        ],
      );
  },
});

function lazyTab(loader: () => Promise<{ default: Component }>): Component {
  return defineAsyncComponent({
    loader,
    loadingComponent: SettingsTabLoading,
    delay: 0,
  });
}

const TAB_COMPONENTS: Record<SettingsTab, Component> = {
  appearance: lazyTab(() => import('@/components/settings/SettingsAppearanceTab.vue')),
  scroll: lazyTab(() => import('@/components/settings/SettingsScrollTab.vue')),
  compression: lazyTab(() => import('@/components/settings/SettingsCompressionTab.vue')),
  regex: lazyTab(() => import('@/components/settings/SettingsRegexTab.vue')),
  shared: lazyTab(() => import('@/components/settings/SettingsSharedTab.vue')),
  account: lazyTab(() => import('@/components/settings/SettingsAccountTab.vue')),
  admin: lazyTab(() => import('@/components/settings/SettingsAdminTab.vue')),
  debug: lazyTab(() => import('@/components/settings/SettingsDebugTab.vue')),
  about: lazyTab(() => import('@/components/settings/SettingsAboutTab.vue')),
};

const route = useRoute();
const router = useRouter();
const session = useSessionStore();

const tabs = computed<SurfaceTab[]>(() =>
  SETTINGS_TABS.filter((tab) => tab !== 'admin' || session.isAdmin).map((tab) => ({
    id: tab,
    label: TAB_LABELS[tab],
  })),
);

const activeTab = computed<SettingsTab>(
  () => normalizeSettingsTab(route.params.tab, session.isAdmin) ?? DEFAULT_SETTINGS_TAB,
);

const activeComponent = computed<Component>(() => TAB_COMPONENTS[activeTab.value]);

function onTab(id: string): void {
  if (!(SETTINGS_TABS as readonly string[]).includes(id)) return;
  if (id === activeTab.value) return;
  void router.push({ name: 'settings', params: { tab: id }, query: route.query });
}
</script>

<template>
  <AppContainer
    data-view="settings"
    variant="page"
    title="Settings"
    :tabs="tabs"
    :active-tab="activeTab"
    :split="true"
    :data-settings-active-tab="activeTab"
    @update:active-tab="onTab"
  >
    <template #context>Settings / {{ TAB_LABELS[activeTab] }}</template>
    <template #body>
      <div
        :data-settings-tab="activeTab"
        class="flex min-h-0 min-w-0 flex-1 flex-col"
      >
        <component :is="activeComponent" />
      </div>
    </template>
  </AppContainer>
</template>
