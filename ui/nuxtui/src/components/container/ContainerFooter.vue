<script setup lang="ts">
// Generic container footer bar: inline error (prop or slot), dirty indicator,
// action slot, and a separated destructive slot at the far right. FormFooter
// composes this for Save/Cancel forms.
import UIcon from '@nuxt/ui/components/Icon.vue';
import { icons } from '@/design/icons';

withDefaults(
  defineProps<{
    dirty?: boolean;
    error?: string;
    dirtyLabel?: string;
    wideStatus?: boolean;
  }>(),
  {
    dirty: false,
    error: '',
    dirtyLabel: 'Unsaved changes',
    wideStatus: false,
  },
);
</script>

<template>
  <footer
    data-container-footer
    class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-t border-default bg-default px-3 py-2 sm:px-4"
  >
    <div
      class="flex min-w-0 flex-col gap-1"
      :class="error || $slots.error || wideStatus ? 'grow basis-48' : 'flex-1'"
    >
      <div
        v-if="error || $slots.error"
        data-footer-error
        role="alert"
        class="flex items-start gap-1.5 text-sm text-error"
      >
        <UIcon :name="icons.alertCircle" aria-hidden="true" class="size-4 shrink-0" />
        <span class="min-w-0 wrap-anywhere"><slot name="error">{{ error }}</slot></span>
      </div>
      <slot name="status" />
    </div>

    <div
      v-if="dirty"
      data-footer-dirty
      class="flex shrink-0 items-center gap-1.5 text-xs text-muted"
      aria-live="polite"
    >
      <slot name="dirty">
        <span class="size-2 shrink-0 rounded-full bg-warning" aria-hidden="true" />
        {{ dirtyLabel }}
      </slot>
    </div>

    <div class="flex min-w-0 flex-wrap items-center gap-2">
      <slot />
    </div>

    <div
      v-if="$slots.destructive"
      data-footer-destructive
      class="flex min-w-0 max-w-full flex-wrap items-center gap-2 border-s border-default ps-3"
    >
      <slot name="destructive" />
    </div>
  </footer>
</template>
