<script setup lang="ts">
// Connections tab (master-detail): wide = SplitPaneLayout with the list stack
// and a flex detail pane; narrow = a stacked single-pane flow where the list
// stack stays mounted (inert + aria-hidden while detail is open) and the
// detail pane covers it opaquely. Detail hosts the `connection.editor` surface body with
// the selection context; no selection shows a text-only DetailEmpty. Selection
// changes, create drafts, and deselect go through the shared drafts leave guard.
import { computed, ref } from 'vue';
import DetailEmpty from '@/components/container/DetailEmpty.vue';
import SplitPaneLayout from '@/components/container/SplitPaneLayout.vue';
import type { PaneDescriptor } from '@/components/container/types';
import { useContainerWidth } from '@/composables/use-container-width';
import {
  findElementByAttributes,
  useNarrowDetailFocus,
} from '@/composables/use-narrow-detail-focus';
import SurfaceHost from '@/surfaces/SurfaceHost.vue';
import type { SurfaceContext } from '@/surfaces/types';
import {
  connectionNewEntityId,
  draftKey,
  useConnectionsStore,
  useDraftsStore,
  useSettingsStore,
} from '@/stores';
import type { ConnectionEntityKind } from '@/stores';
import ProviderListStack from './ProviderListStack.vue';

const props = withDefaults(defineProps<{ narrow?: boolean }>(), { narrow: undefined });

const settings = useSettingsStore();
const connections = useConnectionsStore();
const drafts = useDraftsStore();

const { target: layoutEl, narrow: detectedNarrow } = useContainerWidth();
const narrowActive = computed<boolean>(() => props.narrow ?? detectedNarrow.value);

const panes: PaneDescriptor[] = [
  { id: 'list', title: 'Connections', minWidth: 280, maxWidth: 360 },
  { id: 'detail', title: 'Detail', minWidth: 300, flex: true },
];
const paneWidths = ref<number[]>([320, 800]);

function onResize(payload: { index: number; widths: number[] }): void {
  paneWidths.value = payload.widths;
}

// Start the shared settings + provider-list loads during setup so the panes
// render their first-load skeleton (never a settled-empty flash) before the
// loaders settle.
void settings.ensureLoaded();
void settings.ensureProviderListsLoaded();

const selection = computed(() => connections.selection);
const detailContext = computed<SurfaceContext | null>(() => {
  const current = selection.value;
  if (!current) return null;
  const context: SurfaceContext = {
    surfaceId: 'connection.editor',
    entityKind: current.kind,
    entityId: current.creating ? '' : current.id,
  };
  if (current.creating) context.extra = { create: '1' };
  return context;
});

function currentEditorDraftKey(): string | null {
  const current = connections.selection;
  if (!current) return null;
  const id = current.creating ? connectionNewEntityId(current.kind) : current.id;
  return draftKey(current.kind, id);
}

const detailEl = ref<HTMLElement | null>(null);
let lastActivated: { kind: ConnectionEntityKind; id: string } | null = null;

function fallbackRowOrCreate(): HTMLElement | null {
  const root = layoutEl.value;
  if (!root || !lastActivated) return null;
  const row = findElementByAttributes(root, '[data-connections-row]', {
    'data-connections-row-kind': lastActivated.kind,
    'data-connections-row-id': lastActivated.id,
  });
  if (row) return row;
  return findElementByAttributes(root, '[data-connections-create]', {
    'data-connections-create': lastActivated.kind,
  });
}

const narrowDetailFocus = useNarrowDetailFocus({
  narrow: () => narrowActive.value,
  open: () => detailContext.value !== null,
  detail: detailEl,
  scope: () => layoutEl.value,
  fallback: () => fallbackRowOrCreate(),
});

async function guardSelection(next: () => void): Promise<boolean> {
  const key = currentEditorDraftKey();
  const proceed = await drafts.requestLeave(key ? [key] : []);
  if (!proceed) return false;
  next();
  return true;
}

async function onSelect(kind: ConnectionEntityKind, id: string): Promise<void> {
  const current = connections.selection;
  if (current && current.kind === kind && current.id === id && !current.creating) {
    await guardSelection(() => {
      connections.clearSelection();
    });
    return;
  }
  narrowDetailFocus.activate();
  const changed = await guardSelection(() => {
    lastActivated = { kind, id };
    connections.select(kind, id);
  });
  if (!changed) narrowDetailFocus.cancelPending();
}

async function onCreate(kind: ConnectionEntityKind): Promise<void> {
  narrowDetailFocus.activate();
  const changed = await guardSelection(() => {
    lastActivated = { kind, id: connectionNewEntityId(kind) };
    connections.selectCreated(kind);
  });
  if (!changed) narrowDetailFocus.cancelPending();
}
</script>

<template>
  <div
    ref="layoutEl"
    data-connections-workspace
    :data-connections-layout="narrowActive ? 'narrow' : 'split'"
    class="flex min-h-0 min-w-0 flex-1 overflow-hidden"
  >
    <template v-if="narrowActive">
      <div class="grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-1">
        <div
          data-connections-narrow-list
          class="col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col"
          :inert="detailContext ? true : undefined"
          :aria-hidden="detailContext ? 'true' : undefined"
        >
          <ProviderListStack full-width @select="onSelect" @create="onCreate" />
        </div>
        <div
          v-if="detailContext"
          ref="detailEl"
          data-connections-narrow-detail
          tabindex="-1"
          class="relative z-10 col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col bg-default"
        >
          <SurfaceHost surface-id="connection.editor" :context="detailContext" />
        </div>
      </div>
    </template>
    <SplitPaneLayout v-else :panes="panes" :widths="paneWidths" @resize="onResize">
      <template #pane-0>
        <ProviderListStack full-width @select="onSelect" @create="onCreate" />
      </template>
      <template #pane-1>
        <SurfaceHost
          v-if="detailContext"
          surface-id="connection.editor"
          :context="detailContext"
        />
        <DetailEmpty
          v-else
          text="Select a secret, API, or connection to open its editor."
        />
      </template>
    </SplitPaneLayout>
  </div>
</template>
