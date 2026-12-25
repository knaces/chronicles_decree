<script setup lang="ts">
// Line above the message box while the model drafts the user's message, and then
// the way between the draft and the user's own text. Sending stays with the user.
import { computed } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { icons } from '@/design/icons';
import { useMessageDraftStore } from '@/stores';

const draft = useMessageDraftStore();

const view = computed(() => {
  const other = draft.other;
  if (!other) return null;
  if (other.of === 'model') {
    return { title: 'A draft of your message is ready.', preview: other.text, action: 'Use the draft' };
  }
  if (!other.text.trim()) {
    return { title: 'This is a draft. Edit it, then send it yourself.', preview: '', action: 'Undo' };
  }
  return {
    title: 'This is a draft. Your own text is kept.',
    preview: other.text,
    action: 'Back to my text',
  };
});
</script>

<template>
  <p v-if="draft.writing" class="text-meta text-muted" role="status" data-draft-writing>
    Writing a draft of your message...
  </p>
  <UAlert
    v-else-if="draft.error"
    color="error"
    variant="subtle"
    :icon="icons.alertCircle"
    :title="draft.error"
    role="alert"
    close
    data-draft-error
    @update:open="draft.clearError()"
  />
  <UAlert
    v-else-if="view"
    color="info"
    variant="subtle"
    orientation="horizontal"
    role="status"
    data-draft-notice
  >
    <template #title>{{ view.title }}</template>
    <template v-if="view.preview" #description>
      <span class="block truncate">{{ view.preview }}</span>
    </template>
    <template #actions>
      <div class="flex flex-wrap items-center gap-1">
        <UButton
          type="button"
          :label="view.action"
          size="xs"
          color="neutral"
          variant="ghost"
          class="touch-target touch-square"
          data-draft-swap
          @click="draft.swap()"
        />
        <UButton
          type="button"
          :icon="icons.close"
          size="xs"
          color="neutral"
          variant="ghost"
          square
          class="touch-target touch-square"
          aria-label="Dismiss"
          title="Dismiss"
          data-draft-dismiss
          @click="draft.dropOther()"
        />
      </div>
    </template>
  </UAlert>
</template>
