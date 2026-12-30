<script setup lang="ts">
// The settings of a music connection: how long a track is, how many the story
// may have made in a day, and whether that happens while a chat goes on.
import { computed } from 'vue';
import UInputNumber from '@nuxt/ui/components/InputNumber.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import FormField from '@/components/container/FormField.vue';
import FormSection from '@/components/container/FormSection.vue';

const props = defineProps<{
  options: Record<string, unknown>;
  /** Tracks made today; null while unknown. */
  madeToday: number | null;
}>();
const emit = defineEmits<{ set: [key: string, value: unknown] }>();

const number = (key: string): number | null => (typeof props.options[key] === 'number' ? (props.options[key] as number) : null);
const DURING_ITEMS = [
  { label: 'Automatic', value: 'auto' },
  { label: 'Yes', value: 'yes' },
  { label: 'No', value: 'no' },
];
const during = computed(() => {
  const { during_chat: on } = props.options;
  return typeof on === 'boolean' ? (on ? 'yes' : 'no') : 'auto';
});
</script>

<template>
  <FormSection
    title="Music"
    data-connection-music
    body-class="flex min-w-0 flex-wrap items-start gap-x-6 gap-y-3"
  >
    <FormField
      label="Length in seconds"
      name="seconds"
      help="How long a track gets, up to 600. Longer ones take longer to make and cost more. Empty leaves it to the model; some always choose the length themselves."
    >
      <UInputNumber
        data-connection-seconds
        :model-value="number('seconds')"
        :min="1"
        :max="600"
        :step="10"
        :step-snapping="false"
        placeholder="Model decides"
        aria-label="Length in seconds"
        class="w-full max-w-44"
        @update:model-value="(next) => emit('set', 'seconds', next ?? null)"
      />
    </FormField>
    <FormField
      label="Tracks for the story: most in a day"
      name="daily_max"
      help="Once this many tracks were made today, the story gets no new ones. Tracks you ask for yourself always work, and count too. Empty sets no limit."
    >
      <UInputNumber
        data-connection-daily-max
        :model-value="number('daily_max')"
        :min="1"
        placeholder="No limit"
        aria-label="Tracks for the story: most in a day"
        class="w-full max-w-40"
        @update:model-value="(next) => emit('set', 'daily_max', next ?? null)"
      />
      <p v-if="props.madeToday !== null" data-connection-made-today class="m-0 mt-1 text-xs text-muted">
        Made today: {{ props.madeToday }}
      </p>
    </FormField>
    <FormField
      label="Make tracks during a chat"
      name="during_chat"
      help="Automatic makes them, except when the same program also writes the chat: replies would wait while a track is made. On a laptop RTX 4060 with 8 GB that was about 50 seconds for one minute of music. With No, the player offers the track and you decide when it is made."
    >
      <USelect
        data-connection-during-chat
        :items="DURING_ITEMS"
        :model-value="during"
        aria-label="Make tracks during a chat"
        class="w-36"
        @update:model-value="(next) => emit('set', 'during_chat', next === 'auto' ? null : next === 'yes')"
      />
    </FormField>
  </FormSection>
</template>
