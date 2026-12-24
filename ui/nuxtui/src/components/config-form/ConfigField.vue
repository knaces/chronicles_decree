<script setup lang="ts">
// Per-field frame for config leaves, built on UFormField in both variants:
// the `inline` variant uses UFormField's horizontal orientation (wrapping
// when label and control do not fit side by side) for simple options (see
// isSimpleConfigControl); the default variant is the stacked vertical field.
// Stored/Inherited badge, seed provenance badge from /defaults, live
// Effective summary from the draft-over-effective overlay, and per-field
// Reset render in the UFormField description slot under the label; the
// control renders in the default slot and the field error in the error slot.
// Reset visibility comes from form.canResetField (rows without a draft leaf
// show none; a stored baseline leaf is an override and shows Reset; after a
// reset clears the draft leaf the button disappears in place).
// Hooks: data-profile-field on the UFormField root plus
// data-profile-stored/-seed/-effective/-reset/-error.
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
    /** Compact responsive row (UFormField horizontal orientation) for simple
     * single-value options; default is the stacked vertical field. */
    inline?: boolean;
  }>(),
  {
    label: '',
    help: '',
    error: null,
    effectiveSummary: undefined,
    disabled: false,
    hideReset: false,
    inline: false,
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
const showReset = computed(() => !props.hideReset && props.form.canResetField(props.path));
function requestReset(): void {
  if (props.form.saving || props.disabled) return;
  emit('reset');
}

const resolvedError = computed(() => {
  const explicit = props.error;
  if (typeof explicit === 'string' && explicit.trim().length > 0) return explicit;
  return props.form.fieldError(props.path);
});

// Use vendor slots rather than viewport breakpoints: a label share and a
// capped control fit side by side only when the *field* has room. Narrow
// panes wrap to two lines without measuring or remounting the control.
const fieldUi = computed(() =>
  props.inline
    ? {
        root: 'flex-wrap place-items-center',
        wrapper: 'min-w-0 grow basis-52 wrap-anywhere',
        container: 'min-w-0 w-full max-w-64 shrink-0 wrap-anywhere',
      }
    : { wrapper: 'min-w-0 wrap-anywhere', container: 'min-w-0 wrap-anywhere' },
);
</script>

<template>
  <UFormField
    :data-profile-field="props.path"
    :data-profile-disabled="props.disabled ? 'true' : 'false'"
    :label="resolvedLabel"
    :name="props.path"
    :description="effectiveDisplay || 'Unset'"
    :help="resolvedError ? undefined : resolvedHelp"
    :error="resolvedError || undefined"
    :orientation="props.inline ? 'horizontal' : 'vertical'"
    :ui="fieldUi"
    class="min-w-0"
  >
    <template #description>
      <span class="flex flex-wrap items-center gap-2">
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
          class="min-w-0 wrap-anywhere text-xs text-muted"
        >
          Effective: {{ effectiveDisplay || 'Unset' }}
        </span>
        <UButton
          v-if="showReset"
          data-profile-reset
          type="button"
          label="Reset"
          aria-label="Reset to inherited value"
          size="xs"
          color="neutral"
          variant="outline"
          class="min-h-11 min-w-11"
          :disabled="props.form.saving || props.disabled"
          @click="requestReset"
        />
      </span>
    </template>
    <template v-if="resolvedError" #error>
      <p data-profile-error role="alert" class="m-0 text-xs">
        {{ resolvedError }}
      </p>
    </template>
    <slot />
  </UFormField>
</template>
