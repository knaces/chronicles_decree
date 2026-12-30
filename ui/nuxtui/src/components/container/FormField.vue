<script setup lang="ts">
// UFormField with its `help` as a FieldHelp beside the label. The text stays in
// the DOM for screen readers, so the control is still described by it. `note`
// is a short fact about the current value and stays visible under the control.
// `groupLabel` is what shows inside a titled group whose title already says the
// rest; `label` stays the full name for screen readers and the help button.
import { useSlots } from 'vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import { useSectionField } from './sections';
import FieldHelp from './FieldHelp.vue';

defineOptions({ inheritAttrs: false });

const props = withDefaults(
  defineProps<{
    label?: string;
    groupLabel?: string | undefined;
    help?: string;
    /** Topic of the guide, offered with the help. */
    guide?: string;
    note?: string;
    error?: string | boolean;
    ui?: Record<string, string>;
  }>(),
  { label: undefined, groupLabel: undefined, help: undefined, guide: undefined, note: undefined, error: undefined, ui: () => ({}) },
);

useSectionField(() => ({ error: Boolean(props.error) }));

const slots = useSlots();
// Functions, not computeds: slots are not reactive, but a slot that appears
// later (an error) renders this component again.
const forwarded = (): string[] => Object.keys(slots).filter((name) => name !== 'hint');
const theme = (): Record<string, string> => ({
  // relative: the hidden full label must not stretch the page it is scrolled in.
  labelWrapper: 'relative justify-start',
  ...props.ui,
  ...(slots.help ? {} : { help: 'sr-only' }),
});
</script>

<template>
  <!-- An error takes the place of the vendor's help text; naming a help that is gone would point the control at nothing. -->
  <UFormField v-bind="$attrs" :label="props.label" :help="props.error ? undefined : props.help" :error="props.error" :ui="theme()">
    <template v-if="props.help || $slots.hint" #hint>
      <span class="inline-flex items-center gap-1">
        <FieldHelp v-if="props.help" :text="props.help" :label="props.label" :guide="props.guide" />
        <slot name="hint" />
      </span>
    </template>
    <template v-if="props.groupLabel && props.groupLabel !== props.label" #label>
      <span aria-hidden="true">{{ props.groupLabel }}</span>
      <span class="sr-only">{{ props.label }}</span>
    </template>
    <template v-for="name in forwarded()" :key="name" #[name]="scope">
      <slot :name="name" v-bind="scope ?? {}" />
      <p v-if="name === 'default' && props.note" data-field-note class="m-0 mt-1 text-xs text-muted">
        {{ props.note }}
      </p>
    </template>
  </UFormField>
</template>
