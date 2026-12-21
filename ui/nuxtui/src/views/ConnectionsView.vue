<script setup lang="ts">
// Connections container (/connections/:tab?): page chrome + tab registry
// (Connections | Defaults | Global Queue | Images). The Connections tab is the
// master-detail workspace (provider list stack + connection.editor detail);
// Defaults/Global Queue/Images render single-footer profile config forms.
// Tab switches and narrow Back go through the shared drafts leave guard.
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppContainer from '@/components/container/AppContainer.vue';
import type { SurfaceTab } from '@/components/container/types';
import { useContainerWidth } from '@/composables/use-container-width';
import {
  CONNECTIONS_TABS,
  DEFAULT_CONNECTIONS_TAB,
  normalizeConnectionsTab,
} from '@/app/guards';
import type { ConnectionsTab as ConnectionsRouteTab } from '@/app/guards';
import {
  connectionNewEntityId,
  draftKey,
  useConnectionsStore,
  useDraftsStore,
} from '@/stores';
import ConnectionsTab from '@/components/connections/ConnectionsTab.vue';
import DefaultsTab from '@/components/connections/DefaultsTab.vue';
import QueueSettingsTab from '@/components/connections/QueueSettingsTab.vue';
import ImagesTab from '@/components/connections/ImagesTab.vue';

const props = withDefaults(defineProps<{ narrow?: boolean }>(), { narrow: undefined });

const TAB_LABELS: Record<ConnectionsRouteTab, string> = {
  connections: 'Connections',
  defaults: 'Defaults',
  'global-queue': 'Global Queue',
  images: 'Images',
};

const tabs: SurfaceTab[] = CONNECTIONS_TABS.map((tab) => ({
  id: tab,
  label: TAB_LABELS[tab],
}));

const route = useRoute();
const router = useRouter();
const connections = useConnectionsStore();
const drafts = useDraftsStore();

const { target: layoutEl, narrow: detectedNarrow } = useContainerWidth();
const narrowActive = computed<boolean>(() => props.narrow ?? detectedNarrow.value);

const activeTab = computed<ConnectionsRouteTab>(
  () => normalizeConnectionsTab(route.params.tab) ?? DEFAULT_CONNECTIONS_TAB,
);

const hasSelection = computed(() => connections.selection !== null);

function currentEditorDraftKey(): string | null {
  const current = connections.selection;
  if (!current) return null;
  const id = current.creating ? connectionNewEntityId(current.kind) : current.id;
  return draftKey(current.kind, id);
}

async function onTab(id: string): Promise<void> {
  if (!(CONNECTIONS_TABS as readonly string[]).includes(id)) return;
  if (id === activeTab.value) return;
  const proceed = await drafts.requestLeave();
  if (!proceed) return;
  try {
    await router.push({ name: 'connections', params: { tab: id }, query: route.query });
  } catch {
    // Aborted/duplicate navigation is harmless; route state remains authoritative.
  }
}

async function onBack(): Promise<void> {
  if (!hasSelection.value) return;
  const key = currentEditorDraftKey();
  const proceed = await drafts.requestLeave(key ? [key] : []);
  if (!proceed) return;
  connections.clearSelection();
}
</script>

<template>
  <AppContainer
    data-view="connections"
    variant="page"
    title="Connections"
    :tabs="tabs"
    :active-tab="activeTab"
    :split="true"
    :back="activeTab === 'connections' && narrowActive && hasSelection"
    :data-connections-narrow="narrowActive ? 'true' : 'false'"
    :data-connections-active-tab="activeTab"
    @update:active-tab="onTab"
    @back="onBack"
  >
    <template #context>Connections / {{ TAB_LABELS[activeTab] }}</template>
    <template #body>
      <!-- Column-flex tab region: config tabs (Defaults/Queue/Images) mount
      ConfigFormShell as a direct child so the form, its scroll body, and the
      footer span the whole content area (same contract as SettingsView);
      ConnectionsTab fills the region with its own master-detail layout. -->
      <div
        ref="layoutEl"
        data-connections-tab-content
        :data-connections-tab="activeTab"
        class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
        <ConnectionsTab v-if="activeTab === 'connections'" :narrow="narrowActive" />
        <DefaultsTab v-else-if="activeTab === 'defaults'" />
        <QueueSettingsTab v-else-if="activeTab === 'global-queue'" />
        <ImagesTab v-else />
      </div>
    </template>
  </AppContainer>
</template>
