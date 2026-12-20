<script setup lang="ts">
// Per-field frame for config leaves: label/help, Stored/Inherited badge, seed
// provenance badge from /defaults, live Effective summary from the
// draft-over-effective overlay, per-field Reset when a stored leaf exists,
// inline field error, and the control slot. Hooks: data-profile-field on the
// root plus data-profile-stored/-seed/-effective/-reset/-error.
import { computed } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import type { ConfigFieldController } from './types';

const props = withDefaults(
  defineProps<{
    form: ConfigFieldController;
    path: string;
    label?: string;
    help?: string;
    error?: string | null;
    effectiveSummary?: string;
    disabled?: boolean;
    hideReset?: boolean;
  }>(),
  {
    label: '',
    help: '',
    error: null,
    effectiveSummary: undefined,
    disabled: false,
    hideReset: false,
  },
);

const emit = defineEmits<{ reset: [] }>();

const resolvedLabel = computed(() => props.label || props.path);
const resolvedHelp = computed(() => props.help || undefined);
const stored = computed(() => props.form.hasStoredLeaf(props.path));
const seedEntry = computed(() => props.form.seedFor(props.path));
const seedStatus = computed(() => {
  const status = seedEntry.value?.status;
  return typeof status === 'string' && status.length > 0 ? status : null;
});
const effectiveDisplay = computed(() => {
  if (props.effectiveSummary !== undefined) return props.effectiveSummary;
  return props.form.effectiveSummary(props.path);
});
const showReset = computed(() => !props.hideReset && stored.value);
function requestReset(): void {
  if (props.form.saving || props.disabled) return;
  emit('reset');
}

const resolvedError = computed(() => {
  const explicit = props.error;
  if (typeof explicit === 'string' && explicit.trim().length > 0) return explicit;
  return props.form.fieldError(props.path);
});
</script>

<template>
  <div
    :data-profile-field="props.path"
    :data-profile-disabled="props.disabled ? 'true' : 'false'"
    class="flex min-w-0 flex-col gap-1.5"
  >
    <UFormField
      :label="resolvedLabel"
      :name="props.path"
      :help="resolvedHelp"
      class="min-w-0"
    >
      <div class="flex min-w-0 flex-col gap-2">
        <div class="flex flex-wrap items-center gap-2">
          <UBadge
            :data-profile-stored="stored ? 'true' : 'false'"
            :label="stored ? 'Stored' : 'Inherited'"
            :color="stored ? 'primary' : 'neutral'"
            variant="subtle"
            size="sm"
          />
          <UBadge
            v-if="seedStatus"
            :data-profile-seed="seedStatus"
            :label="`Seed: ${seedStatus}`"
            color="neutral"
            variant="subtle"
            size="sm"
          />
          <span
            :data-profile-effective="effectiveDisplay || 'Unset'"
            class="min-w-0 text-xs text-muted"
          >
            Effective: {{ effectiveDisplay || 'Unset' }}
          </span>
          <UButton
            v-if="showReset"
            data-profile-reset
            type="button"
            label="Reset"
            size="xs"
            color="neutral"
            variant="outline"
            class="min-h-11 min-w-11"
            :disabled="props.form.saving || props.disabled"
            @click="requestReset"
          />
        </div>
        <slot />
        <p
          v-if="resolvedError"
          data-profile-error
          role="alert"
          class="m-0 text-xs text-error"
        >
          {{ resolvedError }}
        </p>
      </div>
    </UFormField>
  </div>
</template>
