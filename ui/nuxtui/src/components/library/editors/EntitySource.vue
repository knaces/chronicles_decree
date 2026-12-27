<script setup lang="ts">
// Where a library record came from, at the foot of its Metadata section, with
// the way back to what came in. The library keeps the source; a card file and
// the AI never see it. The owner drops its draft on `reset`.
import { computed, ref, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import type { EntitySource } from '@/contracts/wire.generated';
import { icons } from '@/design/icons';
import { useLibraryStore } from '@/stores';
import type { SourceKind } from '@/stores/library';

const props = defineProps<{
  kind: SourceKind;
  id: string;
  /** Revision of the saved record: a change can make it differ from its source. */
  revision: number;
  /** The record in running text, such as `card`. */
  noun: string;
  disabled?: boolean;
}>();
const emit = defineEmits<{ reset: [] }>();

const library = useLibraryStore();
const source = ref<EntitySource | null>(null);

watch(
  () => [props.kind, props.id, props.revision] as const,
  async ([kind, id], previous) => {
    if (previous && previous[1] !== id) source.value = null;
    try {
      const next = await library.loadSource(kind, id);
      if (props.kind === kind && props.id === id) source.value = next;
    } catch {
      // Offline or deleted: the row stays as it was.
    }
  },
  { immediate: true },
);

const newer = computed(() => source.value?.newer === true);
const canReset = computed(
  () => source.value?.resettable === true && (source.value.edited || newer.value),
);

const text = computed(() => {
  const from = source.value;
  if (!from) return '';
  switch (from.origin) {
    case 'shipped':
      return 'Came with the app';
    case 'file':
      return `Imported from the file ${from.name}`;
    case 'universe':
      return `Added from the universe ${from.name}`;
    default:
      return 'Made here';
  }
});
const date = computed(() =>
  source.value?.brought_at ? new Date(source.value.brought_at).toLocaleDateString() : '',
);
const state = computed(() => {
  if (!source.value?.origin) return '';
  const edited = source.value.edited ? 'edited since' : '';
  return [edited, newer.value ? 'the app has a new version' : ''].filter(Boolean).join(', ');
});

const action = computed(() => (newer.value ? 'Update to the new version' : 'Reset to original'));
const message = computed(() => {
  const target = newer.value
    ? `the version of this ${props.noun} that ships with the app now`
    : `this ${props.noun} as it came in`;
  const added =
    props.kind === 'universe'
      ? ', with characters, scenarios and lore you added to it'
      : props.kind === 'lorebook'
        ? ', with entries you added to it'
        : '';
  const gallery =
    props.kind === 'universe' || props.kind === 'character' ? ' The gallery and chats stay.' : '';
  return `This brings back ${target}. Your changes are lost${added} and anything not saved yet.${gallery} This cannot be undone.`;
});

const reset = useConfirmDelete<void>({
  doneMessage: 'Original brought back',
  fallbackMessage: `Failed to reset the ${props.noun}`,
  revision: () => props.revision,
  run: async (_payload, revision) => {
    const next = await library.resetSource(props.kind, props.id, revision);
    if (!next) return { ok: false, error: library.error ?? library.conflict };
    source.value = next;
    return true;
  },
  onSuccess: () => emit('reset'),
});
</script>

<template>
  <div v-if="source" data-entity-source class="mt-3 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
    <p class="m-0 min-w-0 text-sm text-muted">
      <span class="font-medium text-default">Source: </span>
      <span data-entity-source-text class="wrap-anywhere">{{ text }}</span>
      <template v-if="date">, {{ date }}</template>
      <template v-if="state"> ({{ state }})</template>
    </p>
    <UButton
      v-if="canReset"
      data-entity-source-reset
      :icon="icons.rotateCcw"
      :label="action"
      size="xs"
      color="neutral"
      variant="soft"
      class="touch-target"
      :disabled="props.disabled || reset.busy.value"
      @click="reset.request()"
    />
    <ConfirmDialog
      :open="reset.open.value"
      :title="action"
      :message="message"
      :confirm-label="newer ? 'Update' : 'Reset'"
      :busy="reset.busy.value"
      :error="reset.error.value"
      destructive
      @update:open="reset.onOpen"
      @confirm="reset.confirm"
      @cancel="reset.cancel"
    />
  </div>
</template>
