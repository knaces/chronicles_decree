<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { Tab, TabList, Tabs } from 'openvue';
import { useSessionStore, useSettingsStore } from '@/stores';
import { CONNECTION_ROLE_DEFS } from '@/components/settings/connection-helpers';
import SecretsPanel from '@/components/settings/connections/SecretsPanel.vue';
import ApisPanel from '@/components/settings/connections/ApisPanel.vue';
import ConnectionsPanel from '@/components/settings/connections/ConnectionsPanel.vue';
import DefaultRolesPanel from '@/components/settings/connections/DefaultRolesPanel.vue';

// Top-level Connections page (rendered inside PageScaffold): tabbed contained
// tables for Connections, API endpoints, Secrets, and Default roles. Counts are
// live store counts (Default roles counts assigned role definitions); panels
// stay mounted across tab switches so open dialogs and scroll state survive.
// Lists refresh per signed-in session so cached lists never leak across accounts.

type Section = 'connections' | 'apis' | 'secrets' | 'roles';

const settings = useSettingsStore();
const session = useSessionStore();
const section = ref<Section>('connections');
const assignedRoleCount = computed(
  () =>
    CONNECTION_ROLE_DEFS.filter((def) => Boolean(settings.connectionRoles?.[def.value])).length,
);

const SECTIONS: readonly Section[] = ['connections', 'apis', 'secrets', 'roles'];

function setSection(value: string | number): void {
  section.value = SECTIONS.includes(value as Section) ? (value as Section) : 'connections';
}

function refreshAll(): void {
  void settings.refreshSecrets();
  void settings.refreshApis();
  void settings.refreshConnections();
  void settings.refreshRoles();
}

onMounted(() => {
  void settings.ensureLoaded();
});

watch(
  () => session.account?.id,
  (id, previous) => {
    if (previous !== undefined && id !== previous && settings.loaded) refreshAll();
  },
);
</script>

<template>
  <div class="connections-page u-col u-gap-3">
    <Tabs :value="section" @update:value="setSection">
      <TabList>
        <Tab value="connections">Connections ({{ settings.connections.length }})</Tab>
        <Tab value="apis">API endpoints ({{ settings.apis.length }})</Tab>
        <Tab value="secrets">Secrets ({{ settings.secrets.length }})</Tab>
        <Tab value="roles">Default roles ({{ assignedRoleCount }})</Tab>
      </TabList>
    </Tabs>

    <div
      v-show="section === 'connections'"
      class="u-col u-gap-2"
      role="tabpanel"
      aria-label="Connections"
    >
      <ConnectionsPanel />
    </div>
    <div
      v-show="section === 'apis'"
      class="u-col u-gap-2"
      role="tabpanel"
      aria-label="API endpoints"
    >
      <ApisPanel />
    </div>
    <div
      v-show="section === 'secrets'"
      class="u-col u-gap-2"
      role="tabpanel"
      aria-label="Secrets"
    >
      <SecretsPanel />
    </div>
    <div
      v-show="section === 'roles'"
      class="u-col u-gap-2"
      role="tabpanel"
      aria-label="Default roles"
    >
      <DefaultRolesPanel />
    </div>
  </div>
</template>

<style scoped>
.connections-page {
  min-width: 0;
}
</style>
