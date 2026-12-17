<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { Tab, TabList, Tabs } from 'openvue';
import { useSessionStore, useSettingsStore } from '@/stores';
import { useMediaQuery } from '@/composables/useMediaQuery';
import SecretsPanel from '@/components/settings/connections/SecretsPanel.vue';
import ApisPanel from '@/components/settings/connections/ApisPanel.vue';
import ConnectionsPanel from '@/components/settings/connections/ConnectionsPanel.vue';
import SettingsEditorShell from '@/components/settings/SettingsEditorShell.vue';

// Connections composite navigator (functional spec section 7): Secrets, APIs,
// and Connections side by side on desktop, compact tabs on narrow screens.
// Lists are refreshed per signed-in session so cached lists never leak across
// accounts.

type Section = 'secrets' | 'apis' | 'connections';

const settings = useSettingsStore();
const session = useSessionStore();
const compact = useMediaQuery('(max-width: 1100px)');
const section = ref<Section>('connections');

function setSection(value: string | number): void {
  section.value =
    value === 'secrets' || value === 'apis' || value === 'connections' ? value : 'connections';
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
  <SettingsEditorShell :dirty="false" hide-footer>
    <p class="u-muted" style="margin: 0; font-size: 0.82rem">
      Composite navigator: secrets hold write-only credentials (keyed by name), APIs define endpoint/auth
      wiring, and connections bind an API, model, explicit context size, and options. Lists cache per
      signed-in account.
    </p>
    <div v-if="!compact" class="connections-workspace">
      <section aria-label="Secrets workspace">
        <SecretsPanel compact />
      </section>
      <section aria-label="APIs workspace">
        <ApisPanel compact />
      </section>
      <section aria-label="Connections workspace">
        <ConnectionsPanel compact />
      </section>
    </div>
    <template v-else>
      <Tabs :value="section" @update:value="setSection">
        <TabList>
          <Tab value="connections">Connections</Tab>
          <Tab value="apis">APIs</Tab>
          <Tab value="secrets">Secrets</Tab>
        </TabList>
      </Tabs>
      <div v-show="section === 'connections'" class="u-col u-gap-2">
        <ConnectionsPanel />
      </div>
      <div v-show="section === 'apis'" class="u-col u-gap-2">
        <ApisPanel />
      </div>
      <div v-show="section === 'secrets'" class="u-col u-gap-2">
        <SecretsPanel />
      </div>
    </template>
  </SettingsEditorShell>
</template>

<style scoped>
.connections-workspace {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.9rem;
  align-items: start;
}
.connections-workspace > section {
  min-width: 0;
}
</style>
