<script setup lang="ts">
import { nextTick, watch } from 'vue';
import { Dialog, useConfirm } from 'openvue';
import { useGuidedStore, useSettingsStore } from '@/stores';
import type { GuidedMergeResult } from '@/stores';
import type { SurfaceContext } from '@/surfaces';
import GuidedPanel from '../guided/GuidedPanel.vue';

// Guided generation transient dialog (never a route/popout): owns the OpenVue
// Dialog bound to guided.open. Escape/X close keeps session requests; Cancel
// confirms when requests exist and drops them; Finish closes the dialog so
// host editors (which watch guided.open and call guided.mergeAccepted) consume
// accepted results on close; session requests are discarded after that flush.
// Host editors call guided.clearAccepted on their save/discard paths.

defineProps<{ context?: SurfaceContext }>();

const emit = defineEmits<{
  (e: 'finish', result: GuidedMergeResult | null): void;
  (e: 'cancelled'): void;
}>();

const guided = useGuidedStore();
const settings = useSettingsStore();
const confirm = useConfirm();

watch(
  () => guided.open,
  (open) => {
    if (open) {
      void settings.ensureLoaded();
    } else {
      guided.clearPreview();
    }
  },
);

function onVisible(visible: boolean): void {
  if (!visible) guided.closeDialog();
}

function onFinish(): void {
  if (!guided.canMerge) return;
  const merged = guided.mergeAccepted(guided.activeHost);
  emit('finish', merged);
  guided.closeDialog();
  // Host editors consume accepted results when guided.open closes (watcher
  // flush) and clear accepted markers; discard session requests afterward.
  void nextTick(() => {
    guided.discardRequests();
    guided.clearPreview();
  });
}

function onCancel(): void {
  const count = guided.requests.length;
  if (count === 0) {
    guided.forceClose();
    emit('cancelled');
    return;
  }
  confirm.require({
    header: 'Cancel guided generation',
    message: `Discard ${count} guided request${count === 1 ? '' : 's'}? This cannot be undone.`,
    acceptLabel: 'Discard',
    rejectLabel: 'Keep',
    accept: () => {
      guided.forceClose();
      emit('cancelled');
    },
  });
}
</script>

<template>
  <Dialog
    :visible="guided.open"
    header="Guided generation"
    :modal="true"
    :dismissable-mask="false"
    :close-on-escape="true"
    :draggable="false"
    :maximizable="false"
    :style="{ width: 'min(72rem, 96vw)' }"
    @update:visible="onVisible"
  >
    <GuidedPanel v-if="guided.open" @finish="onFinish" @cancel="onCancel" />
  </Dialog>
</template>
