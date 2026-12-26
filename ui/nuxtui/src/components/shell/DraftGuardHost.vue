<script setup lang="ts">
// Root draft leave guard host: mounted once in App.vue, pure UI over the
// drafts store's pendingGuard state. Single dirty draft -> Save / Discard /
// Stay; multiple dirty drafts -> Save all / Discard all / Stay. Save failure
// keeps the dialog open with an inline error; Stay cancels; Discard clears.
// A leave that waits for a running save shows only when the save is slow.
import { computed } from 'vue';
import { refDebounced } from '@vueuse/core';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import { useDraftsStore } from '@/stores';

const drafts = useDraftsStore();

const guard = computed(() => drafts.pendingGuard);
const waiting = computed(() => guard.value?.waiting === true);
const slow = refDebounced(waiting, 400);
const open = computed(() => guard.value !== null && (!waiting.value || slow.value));
const title = computed(() => (waiting.value ? 'Saving changes' : 'Unsaved changes'));
const busy = computed(() => guard.value?.busy === true);
const mode = computed(() => guard.value?.mode ?? 'single');
const saveLabel = computed(() => (mode.value === 'multiple' ? 'Save all' : 'Save'));
const discardLabel = computed(() => (mode.value === 'multiple' ? 'Discard all' : 'Discard'));
const message = computed(() => {
  const state = guard.value;
  if (!state) return '';
  if (state.waiting) return 'Your changes are being saved. You leave this page when that is done.';
  if (state.mode === 'multiple') {
    return `You have unsaved changes in ${state.keys.length} drafts. Save all before leaving, discard them, or stay on this page.`;
  }
  return 'You have unsaved changes. Save before leaving, discard them, or stay on this page.';
});
const errorMessage = computed(() => guard.value?.error?.message ?? '');

function onOpen(next: boolean): void {
  if (!next) drafts.guardStay();
}

function onSave(): void {
  void drafts.guardSave();
}
</script>

<template>
  <!-- Mounted when it asks, so it lies over any dialog that is already open. -->
  <DialogContainer
    v-if="open"
    mode="modal"
    open
    :title="title"
    :closable="!busy"
    :dismissible="!busy"
    @update:open="onOpen"
  >
    <template #body>
      <div
        data-draft-guard
        :data-draft-guard-mode="waiting ? 'saving' : mode"
        class="flex flex-col gap-3 p-3"
      >
        <p data-draft-guard-message class="text-sm text-default">{{ message }}</p>
        <UAlert
          v-if="errorMessage"
          data-draft-guard-error
          color="error"
          variant="subtle"
          :title="errorMessage"
          role="alert"
        />
      </div>
    </template>
    <template #footer>
      <div class="flex flex-wrap justify-end gap-2 border-t border-default p-2">
        <UButton
          data-draft-guard-stay
          label="Stay"
          color="neutral"
          variant="ghost"
          :disabled="busy"
          class="touch-target"
          @click="drafts.guardStay()"
        />
        <UButton
          v-if="!waiting"
          data-draft-guard-discard
          :label="discardLabel"
          color="neutral"
          variant="subtle"
          :disabled="busy"
          class="touch-target"
          @click="drafts.guardDiscard()"
        />
        <UButton
          v-if="!waiting"
          data-draft-guard-save
          :label="saveLabel"
          color="primary"
          :loading="busy"
          :disabled="busy"
          :aria-busy="busy ? 'true' : undefined"
          class="touch-target"
          @click="onSave"
        />
      </div>
    </template>
  </DialogContainer>
</template>
