<script setup lang="ts">
// The rarely used generation settings of a chat connection, under Advanced.
import { computed } from 'vue';
import FieldGroup from '@/components/container/FieldGroup.vue';
import FormField from '@/components/container/FormField.vue';
import TagListInput from '@/components/library/editors/TagListInput.vue';
import GenerationNumber from './GenerationNumber.vue';
import { SEED, STOP_HELP, settingNote, showsSetting, type SettingContext } from './generation-settings';

const props = defineProps<SettingContext>();
const emit = defineEmits<{
  /** An option to change; null takes it out. */
  set: [key: string, value: unknown];
}>();

const shows = (key: string): boolean => showsSetting(props.known, props.options, key);
const stop = computed(() => (Array.isArray(props.options.stop) ? props.options.stop.map(String) : []));
</script>

<template>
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
      :note="settingNote(props, 'seed')"
      @update:model-value="(next) => emit('set', 'seed', next)"
    />
    <FormField v-if="shows('stop')" label="Stop sequences" name="stop" :help="STOP_HELP" :note="settingNote(props, 'stop')">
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
</template>
