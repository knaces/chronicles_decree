<script setup lang="ts">
// Root draft leave guard host: mounted once in App.vue, pure UI over the
// drafts store's pendingGuard state. Single dirty draft -> Save / Discard /
// Stay; multiple dirty drafts -> Save all / Discard all / Stay. Save failure
// keeps the dialog open with an inline error; Stay cancels; Discard clears.
import { computed } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import { useDraftsStore } from '@/stores';

const drafts = useDraftsStore();

const guard = computed(() => drafts.pendingGuard);
const open = computed(() => guard.value !== null);
const busy = computed(() => guard.value?.busy === true);
const mode = computed(() => guard.value?.mode ?? 'single');
const saveLabel = computed(() => (mode.value === 'multiple' ? 'Save all' : 'Save'));
const discardLabel = computed(() => (mode.value === 'multiple' ? 'Discard all' : 'Discard'));
const message = computed(() => {
  const state = guard.value;
  if (!state) return '';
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
  <DialogContainer
    mode="modal"
    :open="open"
    title="Unsaved changes"
    :closable="!busy"
    :dismissible="!busy"
    @update:open="onOpen"
  >
    <template #body>
      <div
        data-draft-guard
        :data-draft-guard-mode="mode"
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
          class="min-h-11"
          @click="drafts.guardStay()"
        />
        <UButton
          data-draft-guard-discard
          :label="discardLabel"
          color="neutral"
          variant="subtle"
          :disabled="busy"
          class="min-h-11"
          @click="drafts.guardDiscard()"
        />
        <UButton
          data-draft-guard-save
          :label="saveLabel"
          color="primary"
          :loading="busy"
          :disabled="busy"
          :aria-busy="busy ? 'true' : undefined"
          class="min-h-11"
          @click="onSave"
        />
      </div>
    </template>
  </DialogContainer>
</template>
