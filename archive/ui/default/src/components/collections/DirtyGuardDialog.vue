<script setup lang="ts">
import { computed } from 'vue';
import { Button, Dialog, Message } from 'openvue';
import type { DirtyDraftSummary } from '@/stores';

// One Save/Discard/Stay guard used by every close/switch path. When several
// drafts across collections are dirty it becomes the multi-dirty sheet.

const props = defineProps<{
  visible: boolean;
  summaries: DirtyDraftSummary[];
  actionLabel?: string;
  busy?: boolean;
  error?: string | null;
}>();

const emit = defineEmits<{
  (event: 'save'): void;
  (event: 'discard'): void;
  (event: 'stay'): void;
}>();

const multi = computed(() => props.summaries.length > 1);
const heading = computed(() => {
  const action = props.actionLabel || 'Leaving editor';
  return multi.value ? `${action} - unsaved changes in ${props.summaries.length} editors` : `${action} - unsaved changes`;
});
const description = computed(() =>
  multi.value
    ? 'Save all drafts before continuing, discard all of them, or stay in the current editor.'
    : 'Save this draft before continuing, discard your edits, or stay in the current editor.',
);

function onVisible(value: boolean): void {
  if (!value) emit('stay');
}
</script>

<template>
  <Dialog
    :visible="visible"
    modal
    :header="heading"
    :style="{ width: 'min(34rem, 92vw)' }"
    @update:visible="onVisible"
  >
    <div class="u-col u-gap-3">
      <p class="u-muted" style="margin: 0">{{ description }}</p>
      <ul v-if="summaries.length > 0" style="margin: 0; padding-left: 1.25rem">
        <li v-for="summary in summaries" :key="`${summary.kind}:${summary.entityId ?? 'new'}`">
          {{ summary.label }}
          <span class="u-muted">
            ({{ summary.kind }}{{ summary.isNew ? ', new' : '' }}{{ summary.saving ? ', saving' : '' }})
          </span>
        </li>
      </ul>
      <Message v-if="error" severity="error" :closable="false" role="alert">{{ error }}</Message>
    </div>
    <template #footer>
      <div class="u-flex u-gap-2" style="justify-content: flex-end; flex-wrap: wrap">
        <Button label="Stay" severity="secondary" text :disabled="busy" @click="emit('stay')" />
        <Button
          :label="multi ? 'Discard all' : 'Discard'"
          severity="danger"
          outlined
          :disabled="busy"
          @click="emit('discard')"
        />
        <Button
          :label="multi ? 'Save all' : 'Save'"
          :loading="busy"
          :disabled="busy"
          @click="emit('save')"
        />
      </div>
    </template>
  </Dialog>
</template>
