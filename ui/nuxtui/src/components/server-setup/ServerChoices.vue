<script setup lang="ts">
// The questions about the server at its first start, filled in, so going on
// without reading is fine. Who uses it is not stored: it fills in the rest.
import URadioGroup from '@nuxt/ui/components/RadioGroup.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import type { ServerSetup } from '@/contracts/wire.generated';
import ReachField from './ReachField.vue';
import { suggested } from './server-setup';
import type { ServerAnswers, ServerUse } from './server-setup';

const props = defineProps<{ setup: ServerSetup; hasPassword: boolean; disabled?: boolean }>();
const answers = defineModel<ServerAnswers>({ required: true });

const USES = [
  { value: 'alone', label: 'Just me', description: 'The extras below are on.' },
  { value: 'several', label: 'Several people', description: 'The extras below keep the server busy, so they start off.' },
];
/** Unset when asked again: what it was is not stored. */
const use = defineModel<ServerUse>('use');

function choose(value: ServerUse): void {
  use.value = value;
  answers.value = suggested(value, props.setup);
}
function set(part: Partial<ServerAnswers>): void {
  answers.value = { ...answers.value, ...part };
}
</script>

<template>
  <div data-server-choices class="flex min-w-0 flex-col gap-5">
    <URadioGroup
      :model-value="use"
      data-server-use
      :items="USES"
      legend="Who uses this server?"
      orientation="horizontal"
      variant="card"
      :disabled="props.disabled"
      :ui="{ fieldset: 'gap-3 max-sm:flex-col', item: 'min-w-0 flex-1', label: 'font-semibold' }"
      @update:model-value="(value) => choose(value as ServerUse)"
    />
    <p v-if="use === 'several'" data-server-several class="-mt-2 m-0 text-sm text-muted">
      Nobody can sign up by themselves. You invite people later under Server, Users.
    </p>
    <ReachField
      :model-value="answers.reach"
      :setup="props.setup"
      :has-password="props.hasPassword"
      :disabled="props.disabled"
      @update:model-value="(reach) => set({ reach })"
    />
    <div class="flex min-w-0 flex-col gap-3">
      <USwitch
        data-server-compression
        :model-value="answers.compression"
        label="Shorten old chat messages on this server"
        description="Long chats then fit more into the AI's memory and cost less. Your messages stay as you wrote them."
        :disabled="props.disabled"
        @update:model-value="(compression) => set({ compression })"
      />
      <USwitch
        data-server-meaning
        :model-value="answers.meaning"
        label="Find lore by meaning"
        description="Lore entries also join when the chat is about them without naming them."
        :disabled="props.disabled"
        @update:model-value="(meaning) => set({ meaning })"
      />
    </div>
    <p v-if="props.setup.data_dir" data-server-data class="m-0 break-words text-xs text-muted">
      Chats, pictures and backups are kept in {{ props.setup.data_dir }}. For another folder, start the server with the
      option -data; what is already here does not move along.
    </p>
  </div>
</template>
