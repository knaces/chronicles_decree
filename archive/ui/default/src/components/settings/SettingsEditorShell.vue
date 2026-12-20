<script setup lang="ts">
// Shared settings/editor shell and sticky action region (functional spec
// section 7, design-rules "Shared action region"): one sticky footer per
// settings page/editor surface with a dirty indicator, "Unsaved changes" /
// "All changes saved", Cancel only while dirty, Save (disabled clean, saving
// state), a secondary commands slot, a separated destructive slot, inline
// error + Retry directly above the footer, and conflict Reload/Overwrite only
// on a 409 conflict. Body content stays mounted (scroll/tab state preserved).
import { onActivated, onBeforeUnmount, onDeactivated, onMounted, ref } from 'vue';
import { Button } from 'openvue';
import type { UiError } from '@/stores';
import ConflictBanner from './ConflictBanner.vue';
import ErrorAlert from './ErrorAlert.vue';

const props = withDefaults(
  defineProps<{
    dirty: boolean;
    saving?: boolean;
    error?: UiError | null;
    /** True only for a 409/conflict error; drives the Reload/Overwrite banner. */
    conflict?: boolean;
    saveLabel?: string;
    cancelLabel?: string;
    dirtyLabel?: string;
    savedLabel?: string;
    savingLabel?: string;
    /** Extra validation gate that keeps Save disabled without toggling dirty. */
    canSave?: boolean;
    hideFooter?: boolean;
    errorTitle?: string;
  }>(),
  {
    saving: false,
    error: null,
    conflict: false,
    saveLabel: 'Save',
    cancelLabel: 'Cancel',
    dirtyLabel: 'Unsaved changes',
    savedLabel: 'All changes saved',
    savingLabel: 'Saving...',
    canSave: true,
    hideFooter: false,
    errorTitle: 'Save failed',
  },
);

const emit = defineEmits<{
  (event: 'save'): void;
  (event: 'cancel'): void;
  (event: 'retry'): void;
  (event: 'reload'): void;
  (event: 'overwrite'): void;
}>();

const active = ref(true);
const showError = () => props.error !== null && props.error !== undefined && !props.conflict;

function onKeydown(event: KeyboardEvent): void {
  if (!active.value || event.defaultPrevented) return;
  const key = event.key.toLowerCase();
  if ((event.ctrlKey || event.metaKey) && !event.altKey && key === 's') {
    event.preventDefault();
    if (props.dirty && !props.saving && props.canSave) emit('save');
  }
}

onMounted(() => {
  active.value = true;
  if (typeof window !== 'undefined') window.addEventListener('keydown', onKeydown);
});
onActivated(() => {
  active.value = true;
});
onDeactivated(() => {
  active.value = false;
});
onBeforeUnmount(() => {
  if (typeof window !== 'undefined') window.removeEventListener('keydown', onKeydown);
});

function requestSave(): void {
  if (!props.dirty || props.saving || !props.canSave) return;
  emit('save');
}
</script>

<template>
  <div class="ses u-col">
    <div class="ses__body u-col u-gap-3">
      <slot />
    </div>

    <div v-if="!hideFooter" class="ses__region u-col u-gap-2">
      <ConflictBanner
        v-if="props.conflict"
        :visible="true"
        :busy="props.saving"
        @reload="emit('reload')"
        @overwrite="emit('overwrite')"
      />
      <ErrorAlert
        v-else-if="showError()"
        :error="props.error"
        :title="props.errorTitle"
        :retry-label="props.dirty ? 'Retry' : ''"
        :busy="props.saving"
        @retry="emit('retry')"
      />
      <footer class="ses__footer u-flex u-gap-2" aria-label="Editor actions">
        <div class="ses__status u-flex u-gap-1" role="status" aria-live="polite">
          <span
            v-if="props.dirty && !props.saving"
            class="dirty-dot"
            role="img"
            aria-label="Unsaved changes"
          />
          <span :class="props.dirty || props.saving ? '' : 'u-muted'">
            {{
              props.saving
                ? props.savingLabel
                : props.dirty
                  ? props.dirtyLabel
                  : props.savedLabel
            }}
          </span>
        </div>

        <div class="ses__secondary u-flex u-gap-2">
          <slot name="secondary" />
        </div>
        <div v-if="$slots.destructive" class="ses__destructive u-flex u-gap-2">
          <slot name="destructive" />
        </div>

        <span class="u-grow"></span>

        <div class="ses__actions u-flex u-gap-2">
          <Button
            v-if="props.dirty"
            :label="props.cancelLabel"
            size="small"
            severity="secondary"
            text
            :disabled="props.saving"
            @click="emit('cancel')"
          />
          <Button
            :label="props.saveLabel"
            size="small"
            :loading="props.saving"
            :disabled="!props.dirty || props.saving || !props.canSave"
            :title="
              !props.dirty
                ? 'No unsaved changes'
                : !props.canSave
                  ? 'Fix validation issues before saving'
                  : 'Save (Ctrl/Cmd+S)'
            "
            @click="requestSave"
          />
        </div>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.ses {
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.ses__body {
  min-width: 0;
  min-height: 0;
}
.ses__body > * {
  min-width: 0;
}
.ses__region {
  position: sticky;
  bottom: 0;
  z-index: 2;
  margin-top: 0.5rem;
  background: var(--p-content-background, transparent);
  border-top: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  padding-top: 0.5rem;
}
.ses__region > * {
  flex: 0 0 auto;
}
.ses__footer {
  align-items: center;
  flex-wrap: wrap;
  gap: 0.4rem 0.6rem;
  padding-bottom: 0.15rem;
}
.ses__status {
  align-items: center;
  font-size: 0.82rem;
}
.ses__secondary {
  align-items: center;
  flex-wrap: wrap;
}
.ses__destructive {
  align-items: center;
  padding-left: 0.6rem;
  border-left: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.3));
}
.ses__actions {
  align-items: center;
  margin-left: auto;
}
</style>
