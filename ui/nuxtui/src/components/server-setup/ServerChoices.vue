<script setup lang="ts">
// The questions about the server at its first start, filled in, so going on
// without reading is fine. Who uses it is not stored: it fills in the rest.
import URadioGroup from '@nuxt/ui/components/RadioGroup.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import type { ServerSetup } from '@/contracts/wire.generated';
import CompanionField from './CompanionField.vue';
import ReachField from './ReachField.vue';
import { COMPRESSION_LABEL, COMPRESSION_TEXT, MEANING_LABEL, MEANING_TEXT, suggested } from './server-setup';
import type { ServerAnswers, ServerUse } from './server-setup';

const props = defineProps<{ setup: ServerSetup; hasPassword: boolean; disabled?: boolean }>();
const answers = defineModel<ServerAnswers>({ required: true });

const USES = [
  { value: 'alone', label: 'Just me', description: 'Everything below is on.' },
  { value: 'several', label: 'Several people', description: 'Finding lore by meaning starts off, to spare the processor.' },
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

/** Shortening on the server needs the companion; lore by meaning can use a connection instead. */
function setCompanion(companion: boolean): void {
  set({ companion, compression: companion });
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
    <CompanionField
      :model-value="answers.companion"
      :command="props.setup.companion_command"
      :installed="props.setup.companion_installed"
      :disabled="props.disabled"
      @update:model-value="setCompanion"
    />
    <p
      v-if="answers.companion && !props.setup.companion_command && !props.setup.companion_installed"
      data-companion-later
      class="-mt-3 m-0 text-sm text-muted"
    >
      It needs a one-time installation. Server, Companion shows the command.
    </p>
    <div class="flex min-w-0 flex-col gap-3">
      <USwitch
        v-if="answers.companion"
        data-server-compression
        :model-value="answers.compression"
        :label="COMPRESSION_LABEL"
        :description="COMPRESSION_TEXT"
        :disabled="props.disabled"
        @update:model-value="(compression) => set({ compression })"
      />
      <USwitch
        data-server-meaning
        :model-value="answers.meaning"
        :label="MEANING_LABEL"
        :description="
          answers.companion
            ? MEANING_TEXT
            : `${MEANING_TEXT} Without the companion, each profile needs a connection for it.`
        "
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
