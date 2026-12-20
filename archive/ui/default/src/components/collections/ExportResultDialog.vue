<script setup lang="ts">
import { ref, watch } from 'vue';
import { Button, Dialog, Message, Textarea } from 'openvue';
import { copyToClipboard } from './collection-helpers';

// Read-only JSON export result dialog with copy/download. Used by entity
// Export commands and the bundle import/export dialog.

const props = withDefaults(
  defineProps<{
    visible: boolean;
    title?: string;
    json: string;
    filename?: string;
    note?: string;
  }>(),
  {
    title: 'Export JSON',
    filename: 'export.json',
    note: '',
  },
);

const emit = defineEmits<{
  (event: 'update:visible', value: boolean): void;
}>();

const copied = ref(false);
const downloaded = ref(false);
const failed = ref(false);

watch(
  () => props.visible,
  (open) => {
    if (open) {
      copied.value = false;
      downloaded.value = false;
      failed.value = false;
    }
  },
);

async function onCopy(): Promise<void> {
  const ok = await copyToClipboard(props.json);
  copied.value = ok;
  failed.value = !ok;
}

function onDownload(): void {
  try {
    const blob = new Blob([props.json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = props.filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    downloaded.value = true;
    failed.value = false;
  } catch {
    failed.value = true;
  }
}

function onVisible(value: boolean): void {
  emit('update:visible', value);
}
</script>

<template>
  <Dialog
    :visible="visible"
    modal
    :header="title"
    :style="{ width: 'min(44rem, 94vw)' }"
    @update:visible="onVisible"
  >
    <div class="u-col u-gap-2">
      <Message v-if="note" severity="info" :closable="false">{{ note }}</Message>
      <label :for="`export-json-${filename}`" class="u-sr-only">Exported JSON</label>
      <Textarea
        :id="`export-json-${filename}`"
        :model-value="json"
        readonly
        :rows="14"
        spellcheck="false"
        style="width: 100%; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
      />
      <span role="status" aria-live="polite" class="u-muted" style="min-height: 1.25rem">
        <template v-if="copied">Copied to clipboard.</template>
        <template v-else-if="downloaded">Download started.</template>
        <template v-else-if="failed">Clipboard or download unavailable; select and copy the text.</template>
      </span>
    </div>
    <template #footer>
      <div class="u-flex u-gap-2" style="justify-content: flex-end; flex-wrap: wrap">
        <Button label="Close" severity="secondary" text @click="onVisible(false)" />
        <Button label="Copy JSON" severity="secondary" outlined @click="onCopy" />
        <Button label="Download" @click="onDownload" />
      </div>
    </template>
  </Dialog>
</template>
