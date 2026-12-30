<script setup lang="ts">
// Generation settings of a chat connection. An empty field stores nothing and
// is not sent. Only what the model takes shows, everything when that is not
// known; a setting the model does not take stays while it is set, with a note
// that it is not sent (the server leaves it out). Request reasoning always shows.
// Seed and stop sequences are under Advanced (SeedStopFields).
import { computed } from 'vue';
import USelect from '@nuxt/ui/components/Select.vue';
import FieldGroup from '@/components/container/FieldGroup.vue';
import FormField from '@/components/container/FormField.vue';
import FormSection from '@/components/container/FormSection.vue';
import GenerationNumber from './GenerationNumber.vue';
import {
  EFFORTS,
  EFFORT_HELP,
  PENALTIES,
  REQUEST_REASONING_HELP,
  SAMPLING,
  effortLabel,
  generationSummary,
  settingNote,
  showsSetting,
  takes,
} from './generation-settings';

const props = defineProps<{
  options: Record<string, unknown>;
  /** The settings the model takes; null when not known. */
  known: readonly string[] | null;
  /** The reasoning levels the provider lists for the model; empty when it lists none. */
  efforts: readonly string[];
  model: string;
  protocol?: string | undefined;
}>();
const emit = defineEmits<{
  /** An option to change; null takes it out. */
  set: [key: string, value: unknown];
}>();

const shows = (key: string): boolean => showsSetting(props.known, props.options, key);
const sampling = computed(() =>
  SAMPLING.map((row) => row.filter(({ key }) => shows(key))).filter((row) => row.length > 0),
);
const penalties = computed(() => PENALTIES.filter(({ key }) => shows(key)));
const summary = computed(() => generationSummary(props.options));

const note = (key: string): string => settingNote(props, key);
const requestNote = computed(
  () => note('include_reasoning') || (takes(props.known, 'include_reasoning') ? '' : "The provider's list does not mention it for this model, so it may be ignored or refused."),
);
const help = computed(
  () => `An empty field is not sent, so the provider's own default applies.\n\n${props.known ? 'Only what this model takes is shown.' : 'What this model takes is not known, so everything is shown.'}`,
);

// --- Reasoning -----------------------------------------------------------------

const effort = computed(() => String(props.options.reasoning_effort ?? 'default'));
const effortItems = computed(() => {
  const levels = props.efforts.length > 0 ? props.efforts : EFFORTS;
  const set = effort.value;
  return [
    { label: 'Model default', value: 'default' },
    ...levels.map((level) => ({ label: effortLabel(level), value: level })),
    // A level set before stays visible, so it can be changed.
    ...(set === 'default' || levels.includes(set)
      ? []
      : [{ label: `${effortLabel(set)} (not one of this model's)`, value: set }]),
  ];
});
const REQUEST_ITEMS = [
  { label: 'Provider default', value: 'default' },
  { label: 'Yes', value: 'on' },
  { label: 'No', value: 'off' },
];
const requested = computed(() => {
  const asked = props.options.include_reasoning;
  return typeof asked === 'boolean' ? (asked ? 'on' : 'off') : 'default';
});
</script>

<template>
  <FormSection
    title="Generation settings"
    data-connection-generation
    :help="help"
    :summary="summary"
    body-class="flex min-w-0 flex-wrap items-stretch gap-3"
  >
    <!-- A row of its own, so it always stands above Sampling. -->
    <div class="min-w-0 basis-full">
      <FieldGroup
        title="Reasoning"
        :fields="shows('reasoning_effort') ? 2 : 1"
      >
        <FormField
          v-if="shows('reasoning_effort')"
          label="Reasoning effort"
          group-label="Effort"
          name="reasoning_effort"
          :help="EFFORT_HELP"
          :note="note('reasoning_effort')"
        >
          <USelect
            data-connection-reasoning-effort
            :items="effortItems"
            :model-value="effort"
            aria-label="Reasoning effort"
            class="w-full"
            @update:model-value="(next) => emit('set', 'reasoning_effort', next === 'default' ? null : String(next))"
          />
        </FormField>
        <FormField
          label="Request reasoning"
          name="include_reasoning"
          :help="REQUEST_REASONING_HELP"
          :note="requestNote"
        >
          <USelect
            data-connection-include-reasoning
            :items="REQUEST_ITEMS"
            :model-value="requested"
            aria-label="Request reasoning"
            class="w-full"
            @update:model-value="(next) => emit('set', 'include_reasoning', next === 'default' ? null : next === 'on')"
          />
        </FormField>
      </FieldGroup>
    </div>
    <FieldGroup v-if="sampling.length" title="Sampling" :fields="sampling.flat().length">
      <div class="col-span-full flex min-w-0 flex-wrap items-start gap-x-4 gap-y-3">
        <div
          v-for="row in sampling"
          :key="row[0]!.key"
          data-generation-row
          class="flex min-w-0 items-start gap-4"
          :style="{ flex: `${row.length} 1 ${row.length * 10}rem`, maxWidth: `${row.length * 16}rem` }"
        >
          <GenerationNumber
            v-for="setting in row"
            :key="setting.key"
            :setting="setting"
            :model-value="options[setting.key]"
            :note="note(setting.key)"
            class="min-w-0 flex-1"
            @update:model-value="(next) => emit('set', setting.key, next)"
          />
        </div>
      </div>
    </FieldGroup>
    <FieldGroup v-if="penalties.length" title="Penalties" :fields="penalties.length">
      <GenerationNumber
        v-for="setting in penalties"
        :key="setting.key"
        :setting="setting"
        :model-value="options[setting.key]"
        :note="note(setting.key)"
        @update:model-value="(next) => emit('set', setting.key, next)"
      />
    </FieldGroup>
  </FormSection>
</template>
