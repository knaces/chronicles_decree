<script setup lang="ts">
// Shared shell for the Entity editors: handles loading/missing/error entity
// states with explicit Retry, then composes the single EditorShell chrome
// (title, tabs, body, FormFooter) with stale notice and footer error slot.
// Shared keyboard contract: Mod+S triggers Save when enabled; Esc on a dirty
// draft opens the shared Save/Discard/Stay guard via cancel. Nested
// EntryEditors own only the events they handle (inner handlers prevent default
// or stop propagation), so unhandled inner Esc/Ctrl+S still reaches this
// parent shell. Window-hosted editors consume the injected WindowChrome
// (single chrome).
import { computed, inject } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import WindowChromeFrame from '@/components/container/WindowChromeFrame.vue';
import EditorShell from '@/components/container/EditorShell.vue';
import { WINDOW_CHROME_KEY } from '@/components/container/window-chrome';
import type { FooterAction, FooterConflict, SurfaceTab } from '@/components/container/types';
import { useEditorHotkeys } from '@/composables/use-editor-hotkeys';
import EditorStateAlert from './EditorStateAlert.vue';

const props = withDefaults(
  defineProps<{
    kind: string;
    title: string;
    tabs?: SurfaceTab[];
    activeTab?: string;
    loadState?: 'ready' | 'loading' | 'error' | 'missing';
    loadError?: string;
    missingText?: string;
    missingDeleted?: boolean;
    dirty?: boolean;
    saving?: boolean;
    saveDisabled?: boolean;
    saveLabel?: string;
    cancelLabel?: string;
    error?: string;
    conflict?: string | FooterConflict | null;
    stale?: boolean;
    destructive?: FooterAction;
  }>(),
  {
    tabs: () => [],
    activeTab: undefined,
    loadState: 'ready',
    loadError: '',
    missingText: '',
    missingDeleted: false,
    dirty: false,
    saving: false,
    saveDisabled: false,
    saveLabel: 'Save',
    cancelLabel: 'Cancel',
    error: '',
    conflict: undefined,
    stale: false,
    destructive: undefined,
  },
);

const emit = defineEmits<{
  'update:activeTab': [id: string];
  save: [];
  cancel: [];
  reload: [];
  overwrite: [];
  destructive: [id: string];
  retryLoad: [];
}>();

const chrome = inject(WINDOW_CHROME_KEY, null);
const isNonReady = computed(() => props.loadState !== 'ready');

const { onKeydown: onEditorKeydown } = useEditorHotkeys({
  ready: () => props.loadState === 'ready',
  dirty: () => props.dirty,
  saving: () => props.saving,
  saveDisabled: () => props.saveDisabled,
  onSave: () => emit('save'),
  onCancel: () => emit('cancel'),
});
</script>

<template>
  <template v-if="isNonReady">
    <WindowChromeFrame
      v-if="chrome"
      data-editor-state-shell
      :data-editor-kind="kind"
      :title="title"
    >
      <template #actions>
        <slot name="actions" />
      </template>
      <template #body>
        <EditorStateAlert
          :kind="kind"
          :load-state="loadState"
          :load-error="loadError"
          :missing-text="missingText"
          :missing-deleted="missingDeleted"
          @retry-load="emit('retryLoad')"
        />
      </template>
    </WindowChromeFrame>
    <EditorStateAlert
      v-else
      :kind="kind"
      :load-state="loadState"
      :load-error="loadError"
      :missing-text="missingText"
      :missing-deleted="missingDeleted"
      @retry-load="emit('retryLoad')"
    >
      <template v-if="$slots.actions" #actions><slot name="actions" /></template>
    </EditorStateAlert>
  </template>
  <div v-else class="flex min-h-0 min-w-0 flex-1 flex-col" @keydown="onEditorKeydown">
    <EditorShell
      data-editor-shell
      :data-editor-kind="kind"
      :group="kind"
      :title="title"
      :tabs="tabs"
      :active-tab="activeTab"
      :dirty="dirty"
      :saving="saving"
      :save-disabled="saveDisabled"
      :save-label="saveLabel"
      :cancel-label="cancelLabel"
      :error="error"
      :conflict="conflict"
      :destructive="destructive"
      @update:active-tab="emit('update:activeTab', $event)"
      @save="emit('save')"
      @cancel="emit('cancel')"
      @reload="emit('reload')"
      @overwrite="emit('overwrite')"
      @destructive="emit('destructive', $event)"
    >
      <template v-if="$slots.actions" #actions><slot name="actions" /></template>
      <template #body>
        <div class="flex min-w-0 flex-col gap-3 p-3">
          <UAlert
            v-if="stale && !conflict"
            data-editor-stale
            color="warning"
            variant="subtle"
            title="This record changed on the server since it was loaded. Save to check for conflicts."
            role="status"
          />
          <slot />
        </div>
      </template>
      <template v-if="$slots.error" #error><slot name="error" /></template>
      <template v-if="$slots.status" #status><slot name="status" /></template>
      <template v-if="$slots['footer-actions']" #footer-actions>
        <slot name="footer-actions" />
      </template>
    </EditorShell>
  </div>
</template>
