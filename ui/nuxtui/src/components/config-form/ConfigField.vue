<script setup lang="ts">
// Per-field frame for config leaves, built on FormField: one compact unit of
// label, control, help and error, stacked so label and control never drift
// apart. `inline` marks a simple single-value option (see
// isSimpleConfigControl) that takes one cell of the card's field grid; other
// fields take two cells while the grid is narrow. A quiet Reset link sits beside the label only
// when the value differs from its default. Stored/seed/effective state is
// exposed as data-profile-stored/-seed/-effective attributes on the root, not
// as visible text; unset controls show the default as their placeholder.
// Hooks: data-profile-field on the FormField root plus
// data-profile-reset/-error.
import { computed, onMounted, useTemplateRef, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import FormField from '@/components/container/FormField.vue';
import { useSectionField, wantedField } from '@/components/container/sections';
import type { ConfigFieldController } from './types';

const props = withDefaults(
  defineProps<{
    form: ConfigFieldController;
    path: string;
    label?: string;
    /** Shorter label inside a titled group (see FormField). */
    groupLabel?: string | undefined;
    help?: string;
    /** Short fact about the current value, under the control. */
    note?: string;
    error?: string | null;
    effectiveSummary?: string;
    disabled?: boolean;
    hideReset?: boolean;
    /** The field sets more than its own path: whether there is anything to reset. */
    resettable?: boolean | undefined;
    /** Simple single-value option: one cell of the card's field grid. */
    inline?: boolean;
  }>(),
  {
    label: '',
    groupLabel: undefined,
    help: '',
    note: '',
    error: null,
    effectiveSummary: undefined,
    disabled: false,
    hideReset: false,
    resettable: undefined,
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
const showReset = computed(() => !props.hideReset && (props.resettable ?? props.form.canResetField(props.path)));
useSectionField(() => ({
  label: resolvedLabel.value,
  // A list has no short value; its settings show it.
  value: effectiveDisplay.value.startsWith('[') ? '' : effectiveDisplay.value,
  changed: showReset.value,
  path: props.path,
}));

const fieldEl = useTemplateRef<{ $el?: unknown }>('fieldEl');
/** Its section opens first: wait until that is done, or the page is too short to scroll. */
async function opened(root: HTMLElement): Promise<void> {
  const nextFrame = (): Promise<number> => new Promise((done) => requestAnimationFrame(done));
  await nextFrame();
  for (let frame = 0; root.closest('[hidden]') && frame < 60; frame += 1) await nextFrame();
  const content = root.closest('[data-form-section]')?.querySelector('[data-slot="content"]');
  await Promise.allSettled((content?.getAnimations?.() ?? []).map((animation) => animation.finished));
}
onMounted(() =>
  watch(
    wantedField,
    async (path) => {
      if (path !== props.path) return;
      wantedField.value = '';
      const root = fieldEl.value?.$el;
      if (!(root instanceof HTMLElement)) return;
      await opened(root);
      root.scrollIntoView?.({ block: 'center' });
      root.querySelector<HTMLElement>('textarea, input')?.focus({ preventScroll: true });
    },
    { immediate: true },
  ),
);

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
  <FormField
    ref="fieldEl"
    :data-profile-field="props.path"
    :data-profile-disabled="props.disabled ? 'true' : 'false'"
    :data-profile-stored="stored ? 'true' : 'false'"
    :data-profile-seed="seedStatus ?? undefined"
    :data-profile-effective="effectiveDisplay || 'Unset'"
    :label="resolvedLabel"
    :group-label="props.groupLabel"
    :name="props.path"
    :help="resolvedError ? undefined : resolvedHelp"
    :note="props.note || undefined"
    :error="resolvedError || undefined"
    :ui="{ wrapper: 'min-w-0 wrap-anywhere', container: 'min-w-0 wrap-anywhere' }"
    class="min-w-0"
    :class="props.inline ? 'max-w-sm' : '@lg:col-span-2 @3xl:col-span-1'"
  >
    <template v-if="showReset" #hint>
      <UButton
        data-profile-reset
        type="button"
        label="Reset"
        :aria-label="`Reset ${resolvedLabel} to default`"
        size="xs"
        color="neutral"
        variant="link"
        class="-my-3 touch-target touch-square justify-center"
        :disabled="props.form.saving || props.disabled"
        @click="requestReset"
      />
    </template>
    <template v-if="resolvedError" #error>
      <p data-profile-error role="alert" class="m-0 text-xs">
        {{ resolvedError }}
      </p>
    </template>
    <slot />
  </FormField>
</template>
