<script setup lang="ts">
// UFormField with its `help` as a FieldHelp beside the label. The text stays in
// the DOM for screen readers, so the control is still described by it. `note`
// is a short fact about the current value and stays visible under the control.
import { useSlots } from 'vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import { useSectionField } from './sections';
import FieldHelp from './FieldHelp.vue';

defineOptions({ inheritAttrs: false });

const props = withDefaults(
  defineProps<{
    label?: string;
    help?: string;
    note?: string;
    error?: string | boolean;
    ui?: Record<string, string>;
  }>(),
  { label: undefined, help: undefined, note: undefined, error: undefined, ui: () => ({}) },
);

useSectionField(() => ({ error: Boolean(props.error) }));

const slots = useSlots();
// Functions, not computeds: slots are not reactive, but a slot that appears
// later (an error) renders this component again.
const forwarded = (): string[] => Object.keys(slots).filter((name) => name !== 'hint');
const theme = (): Record<string, string> => ({
  labelWrapper: 'justify-start',
  ...props.ui,
  ...(slots.help ? {} : { help: 'sr-only' }),
});
</script>

<template>
  <UFormField v-bind="$attrs" :label="props.label" :help="props.help" :error="props.error" :ui="theme()">
    <template v-if="props.help || $slots.hint" #hint>
      <span class="inline-flex items-center gap-1">
        <FieldHelp v-if="props.help" :text="props.help" :label="props.label" />
        <slot name="hint" />
      </span>
    </template>
    <template v-for="name in forwarded()" :key="name" #[name]="scope">
      <slot :name="name" v-bind="scope ?? {}" />
      <p v-if="name === 'default' && props.note" data-field-note class="m-0 mt-1 text-xs text-muted">
        {{ props.note }}
      </p>
    </template>
  </UFormField>
</template>
