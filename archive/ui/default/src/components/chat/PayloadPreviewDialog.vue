<script setup lang="ts">
import { computed } from 'vue';
import { Button, Dialog } from 'openvue';
import type { JsonObject } from '@/contracts/common';

const props = defineProps<{
  visible: boolean;
  payload: JsonObject | null;
  sending?: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:visible', value: boolean): void;
  (e: 'confirm'): void;
}>();

const pretty = computed(() => {
  if (!props.payload) return '{}';
  try {
    return JSON.stringify(props.payload, null, 2);
  } catch {
    return '{}';
  }
});

function close(): void {
  emit('update:visible', false);
}

function confirm(): void {
  emit('confirm');
}
</script>

<template>
  <Dialog
    :visible="props.visible"
    header="Payload preview"
    :modal="true"
    :draggable="false"
    :style="{ width: 'min(36rem, 92vw)' }"
    :breakpoints="{ '640px': '95vw' }"
    @update:visible="(value: boolean) => emit('update:visible', value)"
  >
    <p class="u-muted payload-preview__hint">
      Read-only preview of the action payload that will be queued. Nothing has been sent yet.
    </p>
    <pre class="payload-preview__json" aria-label="Action payload JSON">{{ pretty }}</pre>
    <template #footer>
      <div class="u-flex u-gap-2 payload-preview__footer">
        <Button
          label="Cancel"
          severity="secondary"
          text
          :disabled="props.sending"
          @click="close"
        />
        <Button
          label="Send"
          :loading="props.sending"
          :disabled="props.sending || !props.payload"
          @click="confirm"
        />
      </div>
    </template>
  </Dialog>
</template>

<style scoped>
.payload-preview__hint {
  margin: 0 0 0.5rem;
  font-size: 0.85rem;
}
.payload-preview__json {
  margin: 0;
  padding: 0.75rem;
  max-height: 22rem;
  overflow: auto;
  border-radius: 6px;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.06));
  font-size: 0.8rem;
  white-space: pre-wrap;
  word-break: break-word;
}
.payload-preview__footer {
  justify-content: flex-end;
}
</style>
