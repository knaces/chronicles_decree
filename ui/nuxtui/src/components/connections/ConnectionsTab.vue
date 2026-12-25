<script setup lang="ts">
// Connections tab (master-detail): wide with no selection shows the three
// lists side by side across the whole width; selecting one stacks them in a
// fixed left column beside the editor (the list stack stays mounted, so filter
// and scroll state and row focus survive). Narrow = a stacked single-pane flow
// where the list stack stays mounted (inert + aria-hidden while detail is
// open) and the detail pane covers it opaquely. Both layouts style the same two
// elements, so resizing never remounts them. Detail hosts the
// `connection.editor` surface body with the selection context. Selection
// changes, create drafts, and deselect go through the shared drafts leave
// guard.
import { computed, provide, ref } from 'vue';
import { EDITOR_CLOSE_KEY } from '@/components/container/editor-host';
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

const listCovered = computed(() => narrowActive.value && detailContext.value !== null);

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

// `to` is the draft being opened: going back to one a detour holds is no leave.
async function guardSelection(next: () => void, to?: string): Promise<boolean> {
  const current = currentEditorDraftKey();
  const keys = [...(current ? [current] : []), ...connections.detourKeys()];
  const proceed = await drafts.requestLeave(keys.filter((key) => key !== to));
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
  }, draftKey(kind, id));
  if (!changed) narrowDetailFocus.cancelPending();
}

async function onCreate(kind: ConnectionEntityKind): Promise<void> {
  narrowDetailFocus.activate();
  const changed = await guardSelection(() => {
    lastActivated = { kind, id: connectionNewEntityId(kind) };
    connections.selectCreated(kind);
  }, draftKey(kind, connectionNewEntityId(kind)));
  if (!changed) narrowDetailFocus.cancelPending();
}

// The editor takes the place of the overview, so it carries the way back to it.
provide(
  EDITOR_CLOSE_KEY,
  computed(() => () => void guardSelection(() => connections.clearSelection())),
);
</script>

<template>
  <div
    ref="layoutEl"
    data-connections-workspace
    :data-connections-layout="narrowActive ? 'narrow' : 'split'"
    class="min-h-0 min-w-0 flex-1 overflow-hidden"
    :class="narrowActive ? 'grid grid-cols-1 grid-rows-1' : 'flex'"
  >
    <div
      :data-connections-narrow-list="narrowActive ? '' : undefined"
      class="flex min-h-0 min-w-0 flex-col"
      :class="
        narrowActive
          ? 'col-start-1 row-start-1'
          : detailContext
            ? 'w-80 shrink-0 border-r border-default'
            : 'flex-1'
      "
      :inert="listCovered ? true : undefined"
      :aria-hidden="listCovered ? 'true' : undefined"
    >
      <ProviderListStack
        full-width
        :columns="!narrowActive && !detailContext"
        @select="onSelect"
        @create="onCreate"
      />
    </div>
    <div
      v-if="detailContext"
      ref="detailEl"
      :data-connections-narrow-detail="narrowActive ? '' : undefined"
      :data-connections-detail="narrowActive ? undefined : ''"
      :tabindex="narrowActive ? -1 : undefined"
      class="flex min-h-0 min-w-0 flex-1 flex-col bg-default"
      :class="narrowActive ? 'relative z-10 col-start-1 row-start-1' : ''"
    >
      <SurfaceHost surface-id="connection.editor" :context="detailContext" />
    </div>
  </div>
</template>
