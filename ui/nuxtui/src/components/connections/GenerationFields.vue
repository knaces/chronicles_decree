<script setup lang="ts">
// Generation settings of a chat connection. An empty field stores nothing and
// is not sent. Only what the model takes shows, everything when that is not
// known; a setting the model does not take stays while it is set, with a note
// that it is not sent (the server leaves it out).
import { computed } from 'vue';
import USelect from '@nuxt/ui/components/Select.vue';
import FieldGroup from '@/components/container/FieldGroup.vue';
import FormField from '@/components/container/FormField.vue';
import FormSection from '@/components/container/FormSection.vue';
import TagListInput from '@/components/library/editors/TagListInput.vue';
import GenerationNumber from './GenerationNumber.vue';
import {
  EFFORTS,
  EFFORT_HELP,
  PENALTIES,
  SAMPLING,
  SEED,
  SHOW_THINKING_HELP,
  STOP_HELP,
  effortLabel,
  generationSummary,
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

function note(key: string): string {
  const { options } = props;
  if (options[key] === undefined) return '';
  if (!takes(props.known, key)) return `Kept, but not sent: ${props.model || 'this model'} does not take it.`;
  const extra = options.extra_params as Record<string, unknown> | undefined;
  if (extra && key in extra) return 'Not used: extra_params under Extra options sets it too.';
  if (props.protocol === 'anthropic') {
    if (key === 'temperature' && Number(options[key]) > 1) return 'Claude takes at most 1, so 1 is sent.';
    if (key === 'top_p' && options.temperature !== undefined) {
      return 'Not sent while Temperature is set: Claude takes one of the two.';
    }
  }
  return '';
}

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
const THINKING_ITEMS = [
  { label: 'Provider default', value: 'default' },
  { label: 'Request it', value: 'on' },
  { label: 'Leave it out', value: 'off' },
];
const thinking = computed(() => {
  const asked = props.options.include_reasoning;
  return typeof asked === 'boolean' ? (asked ? 'on' : 'off') : 'default';
});
const stop = computed(() => (Array.isArray(props.options.stop) ? props.options.stop.map(String) : []));
</script>

<template>
  <FormSection
    title="Generation settings"
    data-connection-generation
    :summary="summary"
    body-class="flex min-w-0 flex-wrap items-stretch gap-3"
  >
    <p class="m-0 basis-full text-xs text-muted">
      An empty field is not sent, so the provider's own default applies.
      <template v-if="known">Only what this model takes is shown.</template>
      <template v-else>What this model takes is not known, so everything is shown.</template>
    </p>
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
    <FieldGroup
      v-if="shows('reasoning_effort') || shows('include_reasoning')"
      title="Reasoning"
      :fields="Number(shows('reasoning_effort')) + Number(shows('include_reasoning'))"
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
        v-if="shows('include_reasoning')"
        label="Thinking text"
        name="include_reasoning"
        :help="SHOW_THINKING_HELP"
        :note="note('include_reasoning')"
      >
        <USelect
          data-connection-include-reasoning
          :items="THINKING_ITEMS"
          :model-value="thinking"
          aria-label="Thinking text"
          class="w-full"
          @update:model-value="(next) => emit('set', 'include_reasoning', next === 'default' ? null : next === 'on')"
        />
      </FormField>
    </FieldGroup>
    <FieldGroup
      v-if="shows('seed') || shows('stop')"
      title="Seed and stopping"
      :fields="Number(shows('seed')) + Number(shows('stop'))"
      cell="line"
    >
      <GenerationNumber
        v-if="shows('seed')"
        :setting="SEED"
        :model-value="options.seed"
        :note="note('seed')"
        @update:model-value="(next) => emit('set', 'seed', next)"
      />
      <FormField v-if="shows('stop')" label="Stop sequences" name="stop" :help="STOP_HELP" :note="note('stop')">
        <TagListInput
          exact
          data-connection-stop
          :model-value="stop"
          placeholder="None"
          aria-label="Stop sequences"
          @update:model-value="(next) => emit('set', 'stop', next.length > 0 ? next : null)"
        />
      </FormField>
    </FieldGroup>
  </FormSection>
</template>
