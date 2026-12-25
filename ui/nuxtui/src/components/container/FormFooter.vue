<script setup lang="ts">
// Form footer (single owner for Save/Cancel/destructive chrome):
// - Save is always visible and highlights when dirty (solid primary vs subtle neutral).
// - Cancel is visible only while dirty, except closable subdraft editors.
// - Destructive action renders separated at the far right (ContainerFooter slot).
// - Every settled save is one toast (saved, or the reason it was not).
// - Inline error comes from the `error` prop or the `#error` slot.
// - Optional draft conflict renders inline with explicit Reload / Overwrite
//   actions (never toast-only) while Save/Cancel rules stay unchanged.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import { useSaveToast } from '@/composables/use-save-toast';
import { icons } from '@/design/icons';
import ContainerFooter from './ContainerFooter.vue';
import type { FooterAction, FooterConflict } from './types';

const props = withDefaults(
  defineProps<{
    dirty?: boolean;
    saving?: boolean;
    saveDisabled?: boolean;
    saveLabel?: string;
    cancelLabel?: string;
    cancelWhenClean?: boolean;
    error?: string;
    conflict?: string | FooterConflict | null;
    destructive?: FooterAction;
  }>(),
  {
    dirty: false,
    saving: false,
    saveDisabled: false,
    saveLabel: 'Save',
    cancelLabel: 'Cancel',
    cancelWhenClean: false,
    error: '',
    conflict: undefined,
    destructive: undefined,
  },
);

const emit = defineEmits<{
  save: [];
  cancel: [];
  reload: [];
  overwrite: [];
  destructive: [id: string];
}>();

const conflictMessage = computed(() => {
  const conflict = props.conflict;
  if (!conflict) return '';
  if (typeof conflict === 'string') return conflict;
  return typeof conflict.message === 'string' ? conflict.message : '';
});

useSaveToast({
  saving: () => props.saving,
  error: () => props.error,
  conflict: () => conflictMessage.value,
});
</script>

<template>
  <ContainerFooter :dirty="dirty" :error="error" :wide-status="Boolean(conflictMessage)">
    <template v-if="$slots.error" #error><slot name="error" /></template>
    <template #status>
      <div
        v-if="conflictMessage"
        data-footer-conflict
        role="alert"
        class="flex flex-wrap items-center gap-2 text-sm text-toned"
      >
        <UIcon :name="icons.warning" class="size-4 shrink-0 text-warning" aria-hidden="true" />
        <span data-footer-conflict-message class="min-w-0 wrap-anywhere">{{ conflictMessage }}</span>
        <div class="flex shrink-0 items-center gap-1">
          <UButton
            data-footer-reload
            label="Reload"
            color="neutral"
            variant="subtle"
            size="xs"
            class="touch-target"
            :disabled="saving"
            @click="emit('reload')"
          />
          <UButton
            data-footer-overwrite
            label="Overwrite"
            color="warning"
            variant="subtle"
            size="xs"
            class="touch-target"
            :disabled="saving"
            @click="emit('overwrite')"
          />
        </div>
      </div>
      <slot name="status" />
    </template>

    <slot name="actions" />

    <UButton
      v-if="dirty || cancelWhenClean"
      data-footer-cancel
      color="neutral"
      variant="ghost"
      :label="cancelLabel"
      :disabled="saving"
      class="touch-target"
      @click="emit('cancel')"
    />
    <UButton
      data-footer-save
      :data-dirty="dirty ? 'true' : 'false'"
      :color="dirty ? 'primary' : 'neutral'"
      :variant="dirty ? 'solid' : 'subtle'"
      :label="saveLabel"
      :loading="saving"
      :disabled="saveDisabled || saving || !dirty"
      class="touch-target"
      @click="emit('save')"
    />

    <template v-if="destructive" #destructive>
      <UButton
        data-footer-destructive-action
        color="error"
        variant="ghost"
        :label="destructive.label"
        :icon="destructive.icon"
        :disabled="destructive.disabled || saving"
        class="touch-target"
        @click="emit('destructive', destructive.id)"
      />
    </template>
  </ContainerFooter>
</template>
