<script setup lang="ts">
// Editor shell: record title/tabs/body over WindowChromeFrame (panel variant
// nested in a page, window variant + Close/Dock when a window host injects
// WindowChrome -> h1; nested page detail -> h2) with a FormFooter composition.
// Dirty state and footer actions
// come in via props; actions go out via emits (including optional draft
// conflict reload/overwrite).
import { computed } from 'vue';
import FormFooter from './FormFooter.vue';
import WindowChromeFrame from './WindowChromeFrame.vue';
import { useSaveAnnouncement } from '@/composables/use-save-announcement';
import type { FooterAction, FooterConflict, SurfaceTab } from './types';

const props = withDefaults(
  defineProps<{
    title: string;
    tabs?: SurfaceTab[];
    activeTab?: string;
    dirty?: boolean;
    saving?: boolean;
    saveDisabled?: boolean;
    saveLabel?: string;
    cancelLabel?: string;
    error?: string;
    conflict?: string | FooterConflict | null;
    destructive?: FooterAction;
  }>(),
  {
    tabs: () => [],
    activeTab: undefined,
    dirty: false,
    saving: false,
    saveDisabled: false,
    saveLabel: 'Save',
    cancelLabel: 'Cancel',
    error: '',
    conflict: undefined,
    destructive: undefined,
  },
);

const conflictMessage = computed(() => {
  const conflict = props.conflict;
  if (!conflict) return '';
  if (typeof conflict === 'string') return conflict;
  return typeof conflict.message === 'string' ? conflict.message : '';
});

// Real save success is observable on this shell's existing saving/error/
// conflict props (saving settles true -> false with no failure state); dirty
// or discard/reset changes alone never announce.
const { savedMessage } = useSaveAnnouncement({
  saving: () => props.saving,
  error: () => props.error,
  conflict: () => conflictMessage.value.trim().length > 0,
});

const emit = defineEmits<{
  'update:activeTab': [id: string];
  save: [];
  cancel: [];
  reload: [];
  overwrite: [];
  destructive: [id: string];
}>();
</script>

<template>
  <WindowChromeFrame
    variant="panel"
    :title="title"
    :tabs="tabs"
    :active-tab="activeTab"
    @update:active-tab="emit('update:activeTab', $event)"
  >
    <template v-if="$slots.actions" #actions><slot name="actions" /></template>
    <template #body><slot name="body" /></template>
    <template #footer>
      <FormFooter
        :dirty="dirty"
        :saving="saving"
        :save-disabled="saveDisabled"
        :save-label="saveLabel"
        :cancel-label="cancelLabel"
        :error="error"
        :conflict="conflict"
        :destructive="destructive"
        @save="emit('save')"
        @cancel="emit('cancel')"
        @reload="emit('reload')"
        @overwrite="emit('overwrite')"
        @destructive="emit('destructive', $event)"
      >
        <template v-if="$slots.error" #error><slot name="error" /></template>
        <template #status>
          <slot name="status" />
          <span
            v-if="savedMessage"
            data-editor-saved
            role="status"
            aria-live="polite"
            aria-atomic="true"
            class="sr-only"
          >{{ savedMessage }}</span>
        </template>
        <template v-if="$slots['footer-actions']" #actions>
          <slot name="footer-actions" />
        </template>
      </FormFooter>
    </template>
  </WindowChromeFrame>
</template>
