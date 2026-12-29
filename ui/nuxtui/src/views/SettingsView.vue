<script setup lang="ts">
// Settings container (/settings/:tab?): page chrome + tab registry of what
// belongs to the user; the server's own settings are ServerView. Unknown tabs
// fall back to New chats (router guard also normalizes). Each tab is a self-contained prop-less component rendered inside
// a non-scrolling UPageBody so tabs own their internal
// scroll/form height.
import { computed } from 'vue';
import type { Component } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import UPage from '@nuxt/ui/components/Page.vue';
import UPageHeader from '@nuxt/ui/components/PageHeader.vue';
import UPageBody from '@nuxt/ui/components/PageBody.vue';
import ContainerTabs from '@/components/container/ContainerTabs.vue';
import { provideTabActions } from '@/components/container/tab-actions';
import { useWantedField } from '@/composables/wanted-field';
import { lazyTab } from '@/components/settings/lazy-tab';
import { DEFAULT_SETTINGS_TAB, SETTINGS_TABS, normalizeSettingsTab } from '@/app/guards';
import type { SettingsTab } from '@/app/guards';

const TAB_LABELS: Record<SettingsTab, string> = {
  'new-chats': 'New chats',
  prompts: 'Prompts',
  scroll: 'Scroll',
  compression: 'Compression',
  regex: 'Regex',
  shared: 'Shared',
  appearance: 'Appearance',
  account: 'Account',
  debug: 'Debug',
  about: 'About',
};

const TAB_COMPONENTS: Record<SettingsTab, Component> = {
  'new-chats': lazyTab(() => import('@/components/settings/SettingsNewChatsTab.vue')),
  prompts: lazyTab(() => import('@/components/settings/SettingsPromptsTab.vue')),
  scroll: lazyTab(() => import('@/components/settings/SettingsScrollTab.vue')),
  compression: lazyTab(() => import('@/components/settings/SettingsCompressionTab.vue')),
  regex: lazyTab(() => import('@/components/settings/SettingsRegexTab.vue')),
  shared: lazyTab(() => import('@/components/settings/SettingsSharedTab.vue')),
  appearance: lazyTab(() => import('@/components/settings/SettingsAppearanceTab.vue')),
  account: lazyTab(() => import('@/components/settings/SettingsAccountTab.vue')),
  debug: lazyTab(() => import('@/components/settings/SettingsDebugTab.vue')),
  about: lazyTab(() => import('@/components/settings/SettingsAboutTab.vue')),
};

const route = useRoute();
const router = useRouter();
provideTabActions();
useWantedField();
/** A link here may name the rule to open. */
const wantedRule = computed(() => (typeof route.query.rule === 'string' ? route.query.rule : undefined));

const tabs = SETTINGS_TABS.map((tab) => ({ id: tab, label: TAB_LABELS[tab] }));

const activeTab = computed<SettingsTab>(
  () =>
    normalizeSettingsTab(route.params.tab) ??
    normalizeSettingsTab(route.query.tab) ??
    DEFAULT_SETTINGS_TAB,
);

const activeComponent = computed<Component>(() => TAB_COMPONENTS[activeTab.value]);

function onTab(id: string): void {
  if (!(SETTINGS_TABS as readonly string[]).includes(id)) return;
  if (id === activeTab.value) return;
  // Canonical path form only: dropping any stale query (e.g. ?tab=) keeps
  // the printed tab and the resolved tab from disagreeing.
  void router.push({ name: 'settings', params: { tab: id } });
}
</script>

<template>
  <UPage data-view="settings" :data-settings-active-tab="activeTab">
    <UPageHeader title="Settings" class="max-md:sr-only" :as="{ title: 'h1' }" />
    <ContainerTabs :tabs="tabs" :active-id="activeTab" @update:active-id="onTab" />
    <UPageBody :data-settings-tab="activeTab" class="overflow-hidden">
      <component :is="activeComponent" v-bind="activeTab === 'regex' ? { rule: wantedRule } : {}" />
    </UPageBody>
  </UPage>
</template>
