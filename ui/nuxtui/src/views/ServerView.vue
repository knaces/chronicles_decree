<script setup lang="ts">
// Server page (/server/:tab?), for administrators only (route `adminOnly`): what
// concerns the server and everyone on it. A person's own things are in Settings.
import { computed } from 'vue';
import type { Component } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import UPage from '@nuxt/ui/components/Page.vue';
import UPageHeader from '@nuxt/ui/components/PageHeader.vue';
import UPageBody from '@nuxt/ui/components/PageBody.vue';
import ContainerTabs from '@/components/container/ContainerTabs.vue';
import { provideTabActions } from '@/components/container/tab-actions';
import SettingsTabPanel from '@/components/settings/SettingsTabPanel.vue';
import { useWantedField } from '@/composables/wanted-field';
import { lazyTab } from '@/components/settings/lazy-tab';
import { DEFAULT_SERVER_TAB, SERVER_TABS, normalizeServerTab } from '@/app/guards';
import type { ServerTab } from '@/app/guards';

interface ServerTabDef {
  label: string;
  component: Component;
  /** `form` scrolls by itself above its Save row; `inset` brings its own margins. */
  layout?: 'form' | 'inset';
}

const TABS: Record<ServerTab, ServerTabDef> = {
  system: {
    label: 'System',
    component: lazyTab(() => import('@/components/settings/admin/AdminSystemSection.vue')),
    layout: 'form',
  },
  devices: {
    label: 'Other devices',
    component: lazyTab(() => import('@/components/settings/admin/AdminDevicesSection.vue')),
  },
  companion: {
    label: 'Companion',
    component: lazyTab(() => import('@/components/settings/admin/AdminCompanionSection.vue')),
    layout: 'inset',
  },
  'compression-server': {
    label: 'Compression server',
    component: lazyTab(() => import('@/components/settings/admin/AdminCompressionServerSection.vue')),
    layout: 'form',
  },
  backup: {
    label: 'Backup',
    component: lazyTab(() => import('@/components/settings/admin/AdminBackupSection.vue')),
  },
  users: {
    label: 'Users',
    component: lazyTab(() => import('@/components/settings/admin/AdminUsersSection.vue')),
  },
  audit: {
    label: 'Audit',
    component: lazyTab(() => import('@/components/settings/admin/AdminAuditSection.vue')),
  },
};
const tabs = SERVER_TABS.map((id) => ({ id, label: TABS[id].label }));

const route = useRoute();
const router = useRouter();
provideTabActions();
useWantedField();
const activeTab = computed<ServerTab>(
  () => normalizeServerTab(route.params.tab) ?? DEFAULT_SERVER_TAB,
);
const active = computed(() => TABS[activeTab.value]);

function onTab(id: string): void {
  const tab = normalizeServerTab(id);
  if (tab === null || tab === activeTab.value) return;
  void router.push({ name: 'server', params: { tab } });
}
</script>

<template>
  <UPage data-view="server" :data-server-active-tab="activeTab">
    <UPageHeader title="Server" class="max-md:sr-only" :as="{ title: 'h1' }" />
    <ContainerTabs :tabs="tabs" :active-id="activeTab" @update:active-id="onTab" />
    <UPageBody :data-server-tab="activeTab" class="overflow-hidden">
      <component :is="active.component" v-if="active.layout === 'form'" />
      <SettingsTabPanel v-else :key="activeTab" :padded="active.layout !== 'inset'">
        <component :is="active.component" />
      </SettingsTabPanel>
    </UPageBody>
  </UPage>
</template>
