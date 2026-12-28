<script setup lang="ts">
// Editor shell: a record's name, tabs, actions and body (EditorFrame) with a
// FormFooter.
// Dirty state and footer actions
// come in via props; actions go out via emits (including optional draft
// conflict reload/overwrite).
import EditorFrame from './EditorFrame.vue';
import FormFooter from './FormFooter.vue';
import type { FooterAction, FooterConflict, SurfaceTab } from './types';

withDefaults(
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
    /** What the open sections are remembered under. */
    group?: string;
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
    group: 'page',
  },
);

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
  <EditorFrame
    :title="title"
    :tabs="tabs"
    :active-tab="activeTab"
    :dirty="dirty"
    :group="group"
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
        </template>
        <template v-if="$slots['footer-actions']" #actions>
          <slot name="footer-actions" />
        </template>
      </FormFooter>
    </template>
  </EditorFrame>
</template>
