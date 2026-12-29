<script setup lang="ts">
// Connections container (/connections/:tab?): page chrome + tab registry
// (Connections | Defaults | Global Queue | Images). The Connections tab is the
// master-detail workspace (provider list stack + connection.editor detail);
// Defaults/Global Queue/Images render single-footer profile config forms.
// Tab switches and narrow Back go through the shared drafts leave guard.
import { computed, onBeforeUnmount, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { pageDraftKeys } from '@/app/chat-route';
import UButton from '@nuxt/ui/components/Button.vue';
import UPage from '@nuxt/ui/components/Page.vue';
import UPageHeader from '@nuxt/ui/components/PageHeader.vue';
import UPageBody from '@nuxt/ui/components/PageBody.vue';
import ContainerTabs from '@/components/container/ContainerTabs.vue';
import { wantedField } from '@/components/container/sections';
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

const { target: layoutEl, narrow: detectedNarrow } = useContainerWidth(900);
const narrowActive = computed<boolean>(() => props.narrow ?? detectedNarrow.value);

const activeTab = computed<ConnectionsRouteTab>(
  () => normalizeConnectionsTab(route.params.tab) ?? DEFAULT_CONNECTIONS_TAB,
);

// A link here may name the field to show; a later reload stays where it is.
watch(
  () => route.query.field,
  (field) => {
    if (typeof field !== 'string' || !field) return;
    wantedField.value = field;
    const { field: _shown, ...query } = route.query;
    void router.replace({ params: route.params, query });
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  wantedField.value = '';
});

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
  const proceed = await drafts.requestLeave(pageDraftKeys(drafts.dirtyKeys));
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
  const proceed = await drafts.requestLeave([...(key ? [key] : []), ...connections.detourKeys()]);
  if (!proceed) return;
  connections.clearSelection();
}
</script>

<template>
  <UPage
    data-view="connections"
    class="min-h-0 min-w-0 flex-1"
    :data-connections-narrow="narrowActive ? 'true' : 'false'"
    :data-connections-active-tab="activeTab"
  >
    <UPageHeader
      :class="!(activeTab === 'connections' && narrowActive && hasSelection) && 'max-md:sr-only'"
      title="Connections"
      :as="{ title: 'h1' }"
      class="shrink-0"
    >
      <template #links>
        <UButton
          v-if="activeTab === 'connections' && narrowActive && hasSelection"
          data-connections-back
          label="Back"
          icon="i-lucide-arrow-left"
          color="neutral"
          variant="outline"
          size="sm"
          class="touch-target"
          @click="onBack"
        />
      </template>
    </UPageHeader>
    <ContainerTabs :tabs="tabs" :active-id="activeTab" @update:active-id="onTab" />
    <UPageBody
      data-connections-page-body
      :data-connections-body-layout="activeTab === 'connections' ? 'split' : 'full'"
      class="min-h-0 min-w-0 flex-1 overflow-hidden"
    >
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
    </UPageBody>
  </UPage>
</template>
