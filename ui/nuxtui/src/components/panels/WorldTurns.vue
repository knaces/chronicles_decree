<script setup lang="ts">
// Whether and when the world of a free-form party takes turns: one switch, and
// one folded line that says how often. The Party panel, the New chat window and
// the profile defaults show the same form; each keeps the values in its own way.
import { computed, ref, watch } from 'vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import FormSection from '@/components/container/FormSection.vue';
import { WORLD_ID } from '@/shared/party-run';
import { jsonEqual } from '@/stores/helpers';
import PartyTriggers from './PartyTriggers.vue';
import { createMemberFromCharacter, worldSummary, worldTriggerErrors } from './party-helpers';

const props = defineProps<{
  on: boolean;
  triggers: readonly string[];
  /** How many members take turns; absent where no party is known yet. */
  members?: number;
  disabled?: boolean;
}>();
const emit = defineEmits<{ 'update:on': [boolean]; 'update:triggers': [string[]] }>();
defineSlots<{ default?: () => unknown }>();

// The trigger form edits a member in place, so it gets one with a copy.
const owner = ref(createMemberFromCharacter({ id: '', display_name: 'The world' }, WORLD_ID));
watch(
  () => props.triggers,
  (triggers) => {
    if (!jsonEqual(triggers, owner.value.triggers)) owner.value.triggers = [...triggers];
  },
  { immediate: true, deep: true },
);
watch(
  () => [...owner.value.triggers],
  (triggers) => {
    if (!jsonEqual(triggers, props.triggers)) emit('update:triggers', triggers);
  },
);
const errors = computed(() => worldTriggerErrors(props.on, props.triggers));
</script>

<template>
  <div data-party-world class="flex min-w-0 flex-col gap-2">
    <USwitch
      data-party-world-on
      label="The world takes turns"
      description="Now and then the universe changes the scene: weather, a sound, an arrival. It never speaks for anyone in the party."
      :model-value="props.on"
      :disabled="props.disabled"
      @update:model-value="emit('update:on', $event === true)"
    />
    <slot />
    <FormSection
      v-if="props.on"
      title="How often"
      name="world-turns"
      row
      closed
      :summary="worldSummary(props.triggers, props.members)"
    >
      <PartyTriggers :member="owner" name="the world" :errors="errors" world :world-members="props.members" />
    </FormSection>
  </div>
</template>
