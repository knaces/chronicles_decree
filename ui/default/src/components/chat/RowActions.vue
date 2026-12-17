<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { Button, Dialog, Select, useConfirm, useToast } from 'openvue';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  PencilIcon,
  TrashIcon,
  AngleDoubleRightIcon,
  AngleRightIcon,
  BlankIcon,
} from '@/design';
import { useChatStore, type Row } from '@/stores';
import { speakerName } from './chatHelpers';

const props = defineProps<{
  row: Row;
  variantInfo?: { index: number; total: number } | null;
}>();

const emit = defineEmits<{
  (e: 'edit'): void;
  (e: 'step-variant', delta: -1 | 1): void;
  (e: 'remove-variant'): void;
}>();

const chat = useChatStore();
const router = useRouter();
const toast = useToast();
const confirm = useConfirm();

const saving = computed(() => chat.saving[`row:${props.row.id}`] === true);
const busy = computed(() => chat.isGenerating);

// --- Copy / edit / delete / branch -----------------------------------------

async function copyRow(): Promise<void> {
  try {
    await navigator.clipboard.writeText(props.row.text);
    toast.add({ severity: 'success', summary: 'Message copied', life: 2000 });
  } catch {
    toast.add({ severity: 'error', summary: 'Copy failed', life: 4000 });
  }
}

function requestEdit(): void {
  emit('edit');
}

function deleteRow(): void {
  confirm.require({
    header: 'Delete message',
    message: 'Delete this message? This removes 1 row and cannot be undone.',
    acceptProps: { label: 'Delete', severity: 'danger' },
    rejectProps: { label: 'Cancel', severity: 'secondary', text: true },
    accept: async () => {
      const ok = await chat.deleteRow(props.row.id);
      if (ok) {
        toast.add({ severity: 'success', summary: 'Message deleted', life: 2000 });
      } else {
        toast.add({
          severity: 'error',
          summary: 'Could not delete message',
          detail: chat.rowErrors[props.row.id] ?? 'Unknown error',
          life: 5000,
        });
      }
    },
  });
}

async function branchFromRow(): Promise<void> {
  const info = await chat.branchFrom(props.row.id);
  if (info) {
    toast.add({ severity: 'success', summary: 'Branch created', life: 2000 });
    await router.push(`/chat/${encodeURIComponent(info.id)}`);
  } else {
    toast.add({
      severity: 'error',
      summary: 'Could not branch chat',
      detail: chat.error?.message ?? 'Unknown error',
      life: 5000,
    });
  }
}

// --- Move dialog ------------------------------------------------------------

const moveVisible = ref(false);
const moveDestination = ref<string | null>(null);
const moveError = ref('');
const moving = ref(false);

interface DestinationOption {
  label: string;
  value: string;
}

const orderedOtherRows = computed(() =>
  [...chat.rows]
    .filter((candidate) => candidate.id !== props.row.id)
    .sort((a, b) => {
      if (a.position !== b.position) return a.position - b.position;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    }),
);

const destinations = computed<DestinationOption[]>(() => {
  const ordered = orderedOtherRows.value;
  const options: DestinationOption[] = ordered.map((candidate) => {
    const preview = (candidate.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 36);
    return {
      label: `Before ${speakerName(candidate)}: ${preview}${(candidate.text ?? '').length > 36 ? '...' : ''}`,
      value: `before:${candidate.id}`,
    };
  });
  options.push({ label: 'At the end (latest)', value: 'end' });
  return options;
});

function moveNeighbors(destination: string | null): { before: string | null; after: string | null } | null {
  if (!destination) return null;
  const ordered = orderedOtherRows.value;
  if (destination === 'end') {
    const last = ordered[ordered.length - 1];
    if (!last) return null;
    return { before: last.id, after: null };
  }
  if (destination.startsWith('before:')) {
    const targetId = destination.slice('before:'.length);
    const index = ordered.findIndex((candidate) => candidate.id === targetId);
    if (index < 0) return null;
    const before = index > 0 ? ordered[index - 1] ?? null : null;
    return { before: before?.id ?? null, after: targetId };
  }
  return null;
}

function openMove(): void {
  moveError.value = '';
  moveDestination.value = null;
  moveVisible.value = true;
}

function closeMove(): void {
  if (moving.value) return;
  moveVisible.value = false;
}

function onMoveDialogVisible(value: boolean): void {
  if (!value && !moving.value) moveVisible.value = false;
}

async function confirmMove(): Promise<void> {
  if (moving.value) return;
  const neighbors = moveNeighbors(moveDestination.value);
  if (!neighbors) {
    moveError.value = 'Choose a destination';
    return;
  }
  moving.value = true;
  moveError.value = '';
  const updated = await chat.moveRow(props.row.id, neighbors.before, neighbors.after);
  moving.value = false;
  if (updated) {
    moveVisible.value = false;
    toast.add({ severity: 'success', summary: 'Message moved', life: 2000 });
  } else {
    moveError.value = chat.rowErrors[props.row.id] ?? 'Move failed';
  }
}

function stepVariant(delta: -1 | 1): void {
  emit('step-variant', delta);
}

function removeVariant(): void {
  emit('remove-variant');
}

function onMoveInput(value: string | null | undefined): void {
  moveDestination.value = typeof value === 'string' && value.length > 0 ? value : null;
}
</script>

<template>
  <div class="row-actions u-flex u-gap-1">
    <Button
      size="small"
      text
      aria-label="Copy message text"
      v-tooltip.top="'Copy'"
      @click="copyRow"
    >
      <BlankIcon width="14" height="14" aria-hidden="true" />
      <span>Copy</span>
    </Button>

    <Button
      size="small"
      text
      :disabled="saving || busy"
      aria-label="Edit message"
      v-tooltip.top="busy ? 'Unavailable during generation' : 'Edit'"
      @click="requestEdit"
    >
      <PencilIcon width="14" height="14" aria-hidden="true" />
      <span>Edit</span>
    </Button>

    <div v-if="props.variantInfo && props.variantInfo.total > 1" class="row-actions__variants u-flex u-gap-1">
      <Button
        size="small"
        text
        rounded
        :disabled="props.variantInfo.index <= 0"
        aria-label="Previous variant"
        v-tooltip.top="'Previous variant'"
        @click="stepVariant(-1)"
      >
        <ChevronLeftIcon width="14" height="14" aria-hidden="true" />
      </Button>
      <span class="u-muted row-actions__variant-label">
        {{ props.variantInfo.index + 1 }} / {{ props.variantInfo.total }}
      </span>
      <Button
        size="small"
        text
        rounded
        :disabled="props.variantInfo.index >= props.variantInfo.total - 1"
        aria-label="Next variant"
        v-tooltip.top="'Next variant'"
        @click="stepVariant(1)"
      >
        <ChevronRightIcon width="14" height="14" aria-hidden="true" />
      </Button>
      <Button
        size="small"
        text
        rounded
        aria-label="Remove variant"
        v-tooltip.top="'Remove variant'"
        @click="removeVariant"
      >
        <TrashIcon width="12" height="12" aria-hidden="true" />
      </Button>
    </div>

    <Button
      v-if="chat.rows.length > 1"
      size="small"
      text
      :disabled="saving || busy"
      aria-label="Move message"
      v-tooltip.top="busy ? 'Unavailable during generation' : 'Move'"
      @click="openMove"
    >
      <AngleDoubleRightIcon width="14" height="14" aria-hidden="true" />
      <span>Move</span>
    </Button>

    <Button
      size="small"
      text
      :disabled="busy"
      aria-label="Branch chat from this message"
      v-tooltip.top="busy ? 'Unavailable during generation' : 'Branch from here'"
      @click="branchFromRow"
    >
      <AngleRightIcon width="14" height="14" aria-hidden="true" />
      <span>Branch</span>
    </Button>

    <Button
      size="small"
      text
      severity="danger"
      :disabled="saving || busy"
      aria-label="Delete message"
      v-tooltip.top="busy ? 'Unavailable during generation' : 'Delete'"
      @click="deleteRow"
    >
      <TrashIcon width="14" height="14" aria-hidden="true" />
      <span>Delete</span>
    </Button>

    <Dialog
      :visible="moveVisible"
      header="Move message"
      :modal="true"
      :draggable="false"
      :style="{ width: 'min(32rem, 92vw)' }"
      @update:visible="onMoveDialogVisible"
    >
      <div class="u-col u-gap-2">
        <label class="u-muted row-actions__label" for="row-move-destination">
          Destination
        </label>
        <Select
          input-id="row-move-destination"
          :model-value="moveDestination"
          :options="destinations"
          option-label="label"
          option-value="value"
          placeholder="Choose a position"
          fluid
          :disabled="moving"
          @update:model-value="onMoveInput"
        />
        <p v-if="moveError" class="row-actions__error" role="alert">{{ moveError }}</p>
      </div>
      <template #footer>
        <div class="u-flex u-gap-2 row-actions__dialog-footer">
          <Button
            label="Cancel"
            text
            severity="secondary"
            :disabled="moving"
            @click="closeMove"
          />
          <Button
            label="Move"
            :loading="moving"
            :disabled="moving || !moveNeighbors(moveDestination)"
            @click="confirmMove"
          />
        </div>
      </template>
    </Dialog>
  </div>
</template>

<style scoped>
.row-actions {
  align-items: center;
  flex-wrap: wrap;
}
.row-actions__variants {
  align-items: center;
}
.row-actions__variant-label {
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
}
.row-actions__label {
  font-size: 0.8rem;
}
.row-actions__error {
  margin: 0;
  color: var(--p-message-error-color, #b91c1c);
  font-size: 0.85rem;
}
.row-actions__dialog-footer {
  justify-content: flex-end;
}
</style>
