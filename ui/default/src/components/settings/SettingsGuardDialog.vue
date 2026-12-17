<script setup lang="ts">
import { computed } from 'vue';
import { Button, Dialog, Message } from 'openvue';
import type { SettingsGuardSummary } from '@/composables/useSettingsDraftGuard';

// Shared Save/Discard/Stay guard for settings pages (mirrors the collection
// DirtyGuardDialog pattern for multi-dirty drafts). Shown when leaving settings
// via close/back or route navigation while one or more settings drafts are dirty.

const props = withDefaults(
  defineProps<{
    visible: boolean;
    summaries: SettingsGuardSummary[];
    actionLabel?: string;
    busy?: boolean;
    error?: string | null;
  }>(),
  {
    actionLabel: 'Leaving settings',
    busy: false,
    error: null,
  },
);

const emit = defineEmits<{
  (event: 'save'): void;
  (event: 'discard'): void;
  (event: 'stay'): void;
}>();

const multi = computed(() => props.summaries.length > 1);
const heading = computed(() =>
  multi.value
    ? `${props.actionLabel} - unsaved changes in ${props.summaries.length} settings pages`
    : `${props.actionLabel} - unsaved changes`,
);
const description = computed(() =>
  multi.value
    ? 'Save all drafts before continuing, discard all of them, or stay in the current page.'
    : 'Save this draft before continuing, discard your edits, or stay in the current page.',
);

function onVisible(value: boolean): void {
  if (!value) emit('stay');
}
</script>

<template>
  <Dialog
    :visible="props.visible"
    modal
    :header="heading"
    :style="{ width: 'min(34rem, 92vw)' }"
    @update:visible="onVisible"
  >
    <div class="u-col u-gap-3">
      <p class="u-muted" style="margin: 0">{{ description }}</p>
      <ul v-if="props.summaries.length > 0" style="margin: 0; padding-left: 1.25rem">
        <li v-for="summary in props.summaries" :key="summary.id">
          {{ summary.label }}
        </li>
      </ul>
      <Message v-if="props.error" severity="error" :closable="false" role="alert">
        {{ props.error }}
      </Message>
    </div>
    <template #footer>
      <div class="u-flex u-gap-2" style="justify-content: flex-end; flex-wrap: wrap">
        <Button label="Stay" severity="secondary" text :disabled="props.busy" @click="emit('stay')" />
        <Button
          :label="multi ? 'Discard all' : 'Discard'"
          severity="danger"
          outlined
          :disabled="props.busy"
          @click="emit('discard')"
        />
        <Button
          :label="multi ? 'Save all' : 'Save'"
          :loading="props.busy"
          :disabled="props.busy"
          @click="emit('save')"
        />
      </div>
    </template>
  </Dialog>
</template>
