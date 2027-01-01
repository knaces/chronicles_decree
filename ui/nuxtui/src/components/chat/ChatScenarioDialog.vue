<script setup lang="ts">
// Change scenario dialog for the open chat (chat menu "Change scenario"): pick
// another scenario of the chat's universe card and its greeting, see what the
// switch does to the messages, then apply it as one settings patch. The server
// owns the row change; the preview mirrors its rules over the live rows.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import FormField from '@/components/container/FormField.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import ContainerFooter from '@/components/container/ContainerFooter.vue';
import CreatorsNotes from '@/components/container/CreatorsNotes.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import GreetingPicker from './GreetingPicker.vue';
import ScenarioCover from '@/components/media/ScenarioCover.vue';
import type { Card } from '@/contracts/wire.generated';
import { useChatStore } from '@/stores';
import { PICKER_FIELDS } from '@/shared/entities';
import {
  NO_SCENARIO_VALUE,
  buildScenarioOptions,
  scenarioGreetings,
  scenarioSwitchEffect,
  type ScenarioSwitchEffect,
} from './new-chat-helpers';

const props = defineProps<{ universe: Card | null; scenario: string }>();
const open = defineModel<boolean>('open', { default: false });

const EFFECT_TEXT: Record<ScenarioSwitchEffect, string> = {
  none: 'This scenario has no greeting, so no message is added or changed.',
  open: 'The greeting below becomes the opening message.',
  replace: 'The greeting at the end of the chat is replaced by the one below.',
  append: 'The greeting below is added at the end of the chat as a new turn. Earlier messages stay.',
};

const chat = useChatStore();
const picked = ref(NO_SCENARIO_VALUE);
const greetingIndex = ref(0);
const busy = ref(false);
const error = ref<string | null>(null);

const pickedName = computed(() => (picked.value === NO_SCENARIO_VALUE ? '' : picked.value));
const scenarios = computed(() => props.universe?.data?.scenarios ?? []);
const scenarioOptions = computed(() => buildScenarioOptions(scenarios.value));
const selected = computed(() => scenarios.value.find((entry) => entry.name === pickedName.value));
const gone = computed(
  () => !!props.universe?.data && props.scenario !== '' && !scenarios.value.some((entry) => entry.name === props.scenario),
);
const note = computed(() => selected.value?.note?.trim() ?? '');
const greetings = computed(() => scenarioGreetings(selected.value));
const changed = computed(() => pickedName.value !== props.scenario);
const effect = computed(() => scenarioSwitchEffect(chat.rows ?? [], greetings.value.length > 0));
const canApply = computed(() => changed.value && !chat.isGenerating && !busy.value);

watch(open, (next) => {
  if (!next) return;
  picked.value = props.scenario || NO_SCENARIO_VALUE;
  error.value = null;
});
watch(picked, () => {
  greetingIndex.value = 0;
  error.value = null;
});

function onOpen(next: boolean): void {
  if (!next && busy.value) return;
  open.value = next;
}

async function apply(): Promise<void> {
  if (!canApply.value) return;
  busy.value = true;
  error.value = null;
  try {
    const patch: Record<string, string | number> = { scenario: pickedName.value };
    if (greetings.value.length > 0) patch.greeting_index = greetingIndex.value;
    if (await chat.updateSettings(patch)) {
      open.value = false;
      return;
    }
    error.value = chat.error?.message ?? 'Unable to change the scenario.';
    // Shown here; keep it out of the chat's own error state.
    chat.clearError();
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <DialogContainer
    mode="modal"
    :open="open"
    title="Change scenario"
    :closable="!busy"
    :dismissible="!busy"
    :unsaved="changed"
    @update:open="onOpen"
  >
    <template #body>
      <form
        id="chat-scenario-form"
        data-chat-scenario
        class="flex min-w-0 flex-col gap-4 p-3"
        @submit.prevent="apply"
      >
        <FormField label="Scenario" help="A scenario sets the situation and rules on top of the card." name="scenario">
          <USelectMenu
            :filter-fields="PICKER_FIELDS"
            v-model="picked"
            value-key="value"
            :items="scenarioOptions"
            :disabled="busy"
            data-chat-scenario-select
            class="w-full"
          >
            <template #item-description="{ item }"><CreatorsNotes :text="item.description" /></template>
          </USelectMenu>
          <p v-if="note" class="mt-2 whitespace-pre-wrap break-words text-sm text-muted">{{ note }}</p>
          <ScenarioCover v-if="props.universe" class="mt-2" :universe-id="props.universe.id" :scenario="pickedName" :label="pickedName" />
        </FormField>

        <template v-if="changed">
          <div data-chat-scenario-effect role="status" class="flex flex-col gap-1 text-sm text-default">
            <p>{{ EFFECT_TEXT[effect] }}</p>
            <p class="text-muted">
              Replies from now on follow {{ pickedName ? 'the new scenario' : 'the universe card alone' }}.
            </p>
          </div>
          <GreetingPicker
            v-if="greetings.length > 0"
            v-model:index="greetingIndex"
            :greetings="greetings"
            :universe="props.universe"
            :disabled="busy"
          />
        </template>
        <p v-else-if="gone" data-chat-scenario-gone class="text-sm text-warning" role="status">
          The card has no scenario named "{{ props.scenario }}" any more, so its instructions are not sent. Pick another one.
        </p>
        <p v-else class="text-sm text-muted" role="status">This scenario is already active.</p>

        <p v-if="chat.isGenerating" class="text-sm text-muted" role="status">
          Wait for the current reply to finish, or stop it, before changing the scenario.
        </p>
        <UAlert v-if="error" color="error" variant="subtle" :title="error" role="alert" />
      </form>
    </template>
    <template #footer="{ close }">
      <ContainerFooter>
        <UButton
          label="Cancel"
          color="neutral"
          variant="ghost"
          class="touch-target touch-square"
          :disabled="busy"
          @click="close"
        />
        <UButton
          data-chat-scenario-apply
          form="chat-scenario-form"
          type="submit"
          label="Change scenario"
          class="touch-target touch-square"
          :loading="busy"
          :disabled="!canApply"
        />
      </ContainerFooter>
    </template>
  </DialogContainer>
</template>
