<script setup lang="ts">
// Who can open the app: this computer or the home network, with what the other
// devices need. The first setup and Server, Other devices share it.
import { computed } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import URadioGroup from '@nuxt/ui/components/RadioGroup.vue';
import { copyToClipboard } from '@/components/context/context-helpers';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import type { ServerSetup } from '@/contracts/wire.generated';
import { icons } from '@/design/icons';
import { networkUrl, reachOf } from './server-setup';
import type { Reach } from './server-setup';

const props = defineProps<{ setup: ServerSetup; hasPassword: boolean; disabled?: boolean }>();
const reach = defineModel<Reach>({ required: true });

const toasts = useOutcomeToasts();
const fixed = computed(() => props.setup.listen_fixed === 'address');
/** From another device this answer would end the connection it was given on. */
const lockedOut = computed(() => props.setup.remote && reachOf(props.setup.listen) === 'network');
const url = computed(() => networkUrl(props.setup));
const items = computed(() => [
  {
    value: 'local',
    label: 'Only this computer',
    description: lockedOut.value
      ? 'Choose this on the server itself; from here it would lock you out.'
      : 'No other device can reach the app.',
    disabled: lockedOut.value,
  },
  {
    value: 'network',
    label: 'Other devices at home too',
    description: 'Phones, tablets and computers in your network open it in their browser.',
  },
]);

async function copy(): Promise<void> {
  if (await copyToClipboard(url.value)) toasts.done('Address copied');
  else toasts.failed('Copy failed');
}
</script>

<template>
  <div data-reach class="flex min-w-0 flex-col gap-3">
    <URadioGroup
      v-model="reach"
      data-reach-choice
      :items="items"
      legend="Who can open the app?"
      orientation="horizontal"
      variant="card"
      :disabled="props.disabled || fixed"
      :ui="{ fieldset: 'gap-3 max-sm:flex-col', item: 'min-w-0 flex-1', label: 'font-semibold' }"
    />
    <p v-if="fixed" data-reach-fixed class="m-0 text-sm text-muted">
      Set where the server is started, to {{ props.setup.listen }}: the option -listen or, as in Docker, the variable
      CHRONICLES_LISTEN. Change it there.
    </p>
    <template v-if="reach === 'network'">
      <UAlert
        v-if="!props.hasPassword"
        data-reach-password
        color="warning"
        variant="subtle"
        title="Your account needs a password"
        description="Other devices sign in with it. Without one, only this computer gets in."
      />
      <div data-reach-notes class="flex min-w-0 flex-col gap-1 text-sm text-default">
        <p v-if="url" class="m-0 flex min-w-0 flex-wrap items-center gap-x-1">
          On the other device, open
          <strong data-reach-url class="min-w-0 break-all">{{ url }}</strong>
          <UButton
            class="touch-target touch-square"
            :icon="icons.copy"
            aria-label="Copy the address"
            title="Copy the address"
            size="xs"
            color="neutral"
            variant="ghost"
            @click="copy"
          />
        </p>
        <p v-if="props.setup.os === 'windows'" data-reach-firewall class="m-0 text-muted">
          Windows may ask whether the app can use your network: allow it for private networks. If the address does not
          open later, allow Chronicles Decree in the Windows firewall settings.
        </p>
        <p v-else class="m-0 text-muted">If the address does not open, allow its port in the server's firewall.</p>
        <p class="m-0 text-muted">
          This connection is not encrypted, so use it only in a network you trust. An encrypted address, which also works
          away from home, is set up later under Server, Other devices.
        </p>
      </div>
    </template>
  </div>
</template>
