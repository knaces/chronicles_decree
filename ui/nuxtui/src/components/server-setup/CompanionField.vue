<script setup lang="ts">
// Whether the server uses the companion, with what it gives and how to install
// it. The first setup and Server, Companion share it.
import USwitch from '@nuxt/ui/components/Switch.vue';
import CompanionCommand from './CompanionCommand.vue';

const props = defineProps<{ command?: string | undefined; installed?: boolean; disabled?: boolean }>();
const used = defineModel<boolean>({ required: true });
</script>

<template>
  <div data-companion-choice class="flex min-w-0 flex-col gap-2">
    <USwitch
      v-model="used"
      data-companion-used
      label="Use the companion"
      description="An optional helper program on this server. It compresses older turns and finds lore by meaning. Off, the server neither starts it nor looks for it, and the app works without it."
      :disabled="props.disabled"
    />
    <CompanionCommand v-if="used && props.command" :command="props.command" class="rounded-md border border-default p-3" />
    <p v-else-if="used && props.installed" data-companion-found class="m-0 text-sm text-muted">It is installed.</p>
  </div>
</template>
