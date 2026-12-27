<script setup lang="ts">
// Where a library record came from, at the foot of its Metadata section, with
// the way back to what came in, and for a link the check for a new version. The library keeps the source; a card file and
// the AI never see it. The owner drops its draft on `reset`.
import { computed, ref, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import ULink from '@nuxt/ui/components/Link.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import type { EntitySource } from '@/contracts/wire.generated';
import { icons } from '@/design/icons';
import { useLibraryStore } from '@/stores';
import { toUiError } from '@/stores/helpers';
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
const toasts = useOutcomeToasts();
const source = ref<EntitySource | null>(null);
/** The link holds a new version, as far as the last check in this editor knows. */
const found = ref(false);
const checking = ref(false);

watch(
  () => [props.kind, props.id, props.revision] as const,
  async ([kind, id], previous) => {
    if (previous && previous[1] !== id) {
      source.value = null;
      found.value = false;
    }
    try {
      const next = await library.loadSource(kind, id);
      if (props.kind === kind && props.id === id) source.value = next;
    } catch {
      // Offline or deleted: the row stays as it was.
    }
  },
  { immediate: true },
);

const isLink = computed(() => source.value?.origin === 'link');
/** Resetting a shipped record brings the version that ships now. */
const shipsNewer = computed(() => source.value?.newer === true);
const canReset = computed(
  () => source.value?.resettable === true && (source.value.edited || shipsNewer.value),
);

async function check(): Promise<void> {
  if (checking.value) return;
  const { kind, id } = props;
  checking.value = true;
  try {
    const next = await library.checkSource(kind, id);
    if (props.id !== id) return;
    found.value = next.newer;
    if (!next.newer) toasts.done('No new version');
  } catch (error) {
    toasts.failed(toUiError(error).message);
  } finally {
    checking.value = false;
  }
}

const text = computed(() => {
  const from = source.value;
  if (!from) return '';
  switch (from.origin) {
    case 'shipped':
      return 'Came with the app';
    case 'file':
      return `Imported from the file ${from.name}`;
    case 'link':
      return 'Imported from';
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
  const news = shipsNewer.value ? 'the app has a new version' : found.value ? 'the link has a new version' : '';
  return [edited, news].filter(Boolean).join(', ');
});

type Step = 'reset' | 'update';
const UPDATE = 'Update to the new version';
const resetLabel = computed(() => (shipsNewer.value ? UPDATE : 'Reset to original'));
const title = computed(() => (restore.payload.value === 'update' ? UPDATE : resetLabel.value));
const message = computed(() => {
  const target =
    restore.payload.value === 'update'
      ? `this ${props.noun} as the link has it now`
      : shipsNewer.value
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
  return `This brings ${title.value === UPDATE ? 'in' : 'back'} ${target}. Your changes are lost${added} and anything not saved yet.${gallery} This cannot be undone.`;
});

const restore = useConfirmDelete<Step>({
  fallbackMessage: `Failed to change the ${props.noun}`,
  revision: () => props.revision,
  run: async (step, revision) => {
    const updated = title.value === UPDATE;
    const next = await library.restoreSource(step, props.kind, props.id, revision);
    if (!next) return { ok: false, error: library.error ?? library.conflict };
    source.value = next;
    if (step === 'update') found.value = false;
    toasts.done(updated ? 'Updated' : 'Original brought back');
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
      <template v-if="isLink">
        {{ ' ' }}<ULink
          data-entity-source-link
          :href="source.name"
          target="_blank"
          rel="noopener noreferrer"
          class="wrap-anywhere text-primary underline"
        >{{ source.name }}</ULink>
      </template>
      <template v-if="date">, {{ date }}</template>
      <template v-if="state"> ({{ state }})</template>
    </p>
    <UButton
      v-if="canReset"
      data-entity-source-reset
      :icon="icons.rotateCcw"
      :label="resetLabel"
      size="xs"
      color="neutral"
      variant="soft"
      class="touch-target"
      :disabled="props.disabled || restore.busy.value"
      @click="restore.request('reset')"
    />
    <UButton
      v-if="isLink"
      :data-entity-source-check="found ? undefined : ''"
      :data-entity-source-update="found ? '' : undefined"
      :icon="found ? icons.download : icons.refreshCw"
      :label="found ? UPDATE : 'Check for a new version'"
      size="xs"
      color="neutral"
      variant="soft"
      class="touch-target"
      :loading="checking"
      :disabled="props.disabled || restore.busy.value"
      @click="found ? restore.request('update') : check()"
    />
    <ConfirmDialog
      :open="restore.open.value"
      :title="title"
      :message="message"
      :confirm-label="title === UPDATE ? 'Update' : 'Reset'"
      :busy="restore.busy.value"
      :error="restore.error.value"
      destructive
      @update:open="restore.onOpen"
      @confirm="restore.confirm"
      @cancel="restore.cancel"
    />
  </div>
</template>
