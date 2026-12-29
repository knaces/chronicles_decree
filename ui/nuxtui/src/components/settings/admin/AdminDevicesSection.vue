<script setup lang="ts">
// Admin "Other devices" section: HTTPS under the user's own name (DuckDNS,
// Cloudflare, deSEC) and the Tailscale button. The server does the work; this
// shows its state, reads it again while something is under way, and asks
// before a name that is in use is pointed at this computer.
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useIntervalFn } from '@vueuse/core';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UInputNumber from '@nuxt/ui/components/InputNumber.vue';
import ULink from '@nuxt/ui/components/Link.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import FormField from '@/components/container/FormField.vue';
import FormSection from '@/components/container/FormSection.vue';
import { copyToClipboard } from '@/components/context/context-helpers';
import ReachSection from '@/components/server-setup/ReachSection.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import type { HomeaccessStatus } from '@/contracts/wire.generated';
import { icons } from '@/design/icons';
import { formatUiErrorText } from '@/shared/errors';
import { useAdminStore, useSessionStore } from '@/stores';
import type { StoreResult } from '@/stores/types';
import {
  ADDRESS_NOTES,
  HOME_ACCESS_PROVIDERS,
  TAILSCALE_TEXT,
  addressItems,
  formChanged,
  formFromStatus,
  fullName,
  homeAccessMoving,
  homeAccessView,
  providerText,
  tokenNeeded,
} from './home-access-core';

const POLL_MS = 3000;

const admin = useAdminStore();
const session = useSessionStore();
const toasts = useOutcomeToasts();

const status = computed(() => admin.homeAccess);
const enabled = computed(() => status.value?.settings.enabled === true);
const hasPassword = computed(() => session.account?.has_password !== false);
const form = reactive(formFromStatus(status.value));
const provider = computed(() => providerText(form.provider));
const view = computed(() => (status.value ? homeAccessView(status.value, Date.now()) : null));
const needsToken = computed(() => tokenNeeded(form, status.value));
const changed = computed(() => formChanged(form, status.value));
const ready = computed(
  () =>
    form.name.trim() !== '' &&
    (!needsToken.value || form.token.trim() !== '') &&
    (form.address_mode !== 'fixed' || form.fixed_address.trim() !== ''),
);

const busy = ref<'save' | 'off' | 'check' | 'forget' | 'tailscale' | null>(null);
const saveError = ref('');
const tailscaleError = ref('');
const replaceMessage = ref('');
const forgetOpen = ref(false);

// The saved settings fill the form when they change on the server, never while
// the user is only typing.
watch(
  () => JSON.stringify(status.value?.settings ?? null),
  () => Object.assign(form, formFromStatus(status.value)),
);

async function run(
  what: NonNullable<typeof busy.value>,
  call: () => Promise<StoreResult<HomeaccessStatus>>,
): Promise<StoreResult<HomeaccessStatus> | null> {
  if (busy.value) return null;
  busy.value = what;
  try {
    return await call();
  } finally {
    busy.value = null;
  }
}

async function turnOn(replace = false): Promise<void> {
  saveError.value = '';
  const result = await run('save', () =>
    admin.saveHomeAccess({
      enabled: true,
      provider: form.provider,
      name: form.name.trim(),
      address_mode: form.address_mode,
      fixed_address: form.address_mode === 'fixed' ? form.fixed_address.trim() : '',
      port: form.port,
      ...(form.token.trim() ? { token: form.token.trim() } : {}),
      ...(replace ? { replace: true } : {}),
    }),
  );
  if (!result) return;
  if (result.ok) {
    replaceMessage.value = '';
    form.token = '';
    toasts.done('Saved. Getting the certificate.');
    return;
  }
  const inUse = result.error.current as { address?: string } | null | undefined;
  if (!replace && result.error.code === 'conflict' && inUse?.address) {
    replaceMessage.value = `${fullName(form)} points to ${inUse.address} now. If a website or another service uses this name, it stops working there. Point it at this computer?`;
    return;
  }
  replaceMessage.value = '';
  saveError.value = formatUiErrorText(result.error);
}

async function turnOff(): Promise<void> {
  const settings = status.value?.settings;
  if (!settings) return;
  saveError.value = '';
  const result = await run('off', () => admin.saveHomeAccess({ ...settings, enabled: false }));
  if (result && !result.ok) saveError.value = formatUiErrorText(result.error);
}

async function forget(): Promise<void> {
  const result = await run('forget', () => admin.forgetHomeAccess());
  forgetOpen.value = false;
  if (result && !result.ok) saveError.value = formatUiErrorText(result.error);
}

async function check(): Promise<void> {
  const result = await run('check', () => admin.checkHomeAccess());
  if (result && !result.ok) toasts.failed(formatUiErrorText(result.error));
}

async function setTailscale(on: boolean): Promise<void> {
  tailscaleError.value = '';
  const result = await run('tailscale', () => admin.setTailscale(on));
  if (result && !result.ok) tailscaleError.value = formatUiErrorText(result.error);
}

async function copy(url: string): Promise<void> {
  if (await copyToClipboard(url)) toasts.done('Address copied');
  else toasts.failed('Copy failed');
}

useIntervalFn(() => {
  if (!busy.value && homeAccessMoving(status.value)) void admin.loadHomeAccess(true);
}, POLL_MS);
onMounted(() => void admin.loadHomeAccess(true));
</script>

<template>
  <div data-admin-section="devices" class="flex min-w-0 flex-col gap-4">
    <p class="m-0 text-sm text-muted">
      Open the app on your phone, tablet, or another computer: in your network, or over a secure address
      with Tailscale or your own name. No port is opened to the internet, and the address you use on this
      computer keeps working.
    </p>

    <UAlert
      v-if="admin.homeAccessError"
      data-devices-error
      color="error"
      variant="subtle"
      :title="formatUiErrorText(admin.homeAccessError)"
      role="alert"
    />
    <UAlert
      v-if="!hasPassword"
      data-devices-password
      color="warning"
      variant="subtle"
      title="No password is set"
      description="Every device that can reach the app gets in without signing in, also through the addresses below. You can set a password under Settings, Account."
    />

    <ReachSection :has-password="hasPassword" />

    <USkeleton v-if="!status && admin.homeAccessLoading" class="h-40 w-full" />
    <div v-else-if="status" class="flex min-w-0 flex-wrap items-stretch gap-4">
      <FormSection title="With Tailscale" name="devices-tailscale" data-devices-tailscale>
        <div class="flex min-w-0 flex-col gap-3">
          <p class="m-0 text-sm text-default">{{ TAILSCALE_TEXT[status.tailscale.state] }}</p>
          <div v-if="status.tailscale.state === 'on'" class="flex min-w-0 flex-wrap items-center gap-2">
            <ULink :to="status.tailscale.url" target="_blank" external class="min-w-0 break-all font-medium text-primary" data-devices-tailscale-url>{{ status.tailscale.url }}</ULink>
            <UButton class="touch-target touch-square" :icon="icons.copy" aria-label="Copy the Tailscale address" title="Copy the address" size="xs" color="neutral" variant="ghost" @click="copy(status.tailscale.url)" />
          </div>
          <UAlert
            v-if="tailscaleError || status.tailscale.error"
            color="error"
            variant="subtle"
            :title="tailscaleError || status.tailscale.error"
            role="alert"
            data-devices-tailscale-error
          />
          <div class="flex flex-wrap gap-2">
            <UButton
              v-if="status.tailscale.state === 'missing'"
              class="touch-target"
              label="Get Tailscale"
              to="https://tailscale.com/download"
              target="_blank"
              external
              color="neutral"
              variant="outline"
            />
            <UButton
              v-else-if="status.tailscale.state === 'approval'"
              class="touch-target"
              label="Open Tailscale's page"
              :to="status.tailscale.approve_url"
              target="_blank"
              external
              data-devices-tailscale-approve
            />
            <UButton
              v-if="status.tailscale.state === 'off'"
              class="touch-target"
              label="Turn on"
              :loading="busy === 'tailscale'"
              :disabled="busy !== null"
              data-devices-tailscale-on
              @click="setTailscale(true)"
            />
            <UButton
              v-else-if="status.tailscale.state === 'on' || status.tailscale.state === 'approval'"
              class="touch-target"
              :label="status.tailscale.state === 'on' ? 'Turn off' : 'Cancel'"
              color="neutral"
              variant="outline"
              :loading="busy === 'tailscale'"
              :disabled="busy !== null"
              data-devices-tailscale-off
              @click="setTailscale(false)"
            />
          </div>
          <p class="m-0 text-xs text-muted">
            Tailscale lists the computer's name, for example desk.tail1234.ts.net, in a public register
            of certificates. Nobody can open the app from it.
          </p>
        </div>
      </FormSection>

      <FormSection title="With your own name" name="devices-name" form data-devices-name>
        <div v-if="enabled && view" class="flex min-w-0 flex-col gap-2" data-devices-state>
          <div class="flex min-w-0 flex-wrap items-center gap-2">
            <UBadge :label="view.label" :color="view.color" variant="subtle" />
            <ULink :to="status.url" target="_blank" external class="min-w-0 break-all font-medium text-primary" data-devices-url>{{ status.url }}</ULink>
            <UButton class="touch-target touch-square" :icon="icons.copy" aria-label="Copy the address" title="Copy the address" size="xs" color="neutral" variant="ghost" @click="copy(status.url)" />
          </div>
          <p class="m-0 break-words text-sm text-default" role="status">{{ view.text }}</p>
          <p v-if="status.state === 'on'" class="m-0 text-sm text-muted">
            Sign in once on each device. If a device cannot open it, allow the app in this computer's firewall for private networks.
          </p>
        </div>
        <p v-else class="m-0 text-sm text-default">
          {{ provider.description }}
          <ULink :to="provider.link" target="_blank" external class="text-primary">{{ provider.linkLabel }}</ULink>
        </p>

        <FormField label="Where the name is managed" name="provider" data-form-cell>
          <USelect v-model="form.provider" :items="[...HOME_ACCESS_PROVIDERS]" :disabled="busy !== null" class="w-full" data-devices-provider />
        </FormField>
        <FormField label="Name" name="name" help="The address you will type on your other devices." data-form-cell>
          <UInput v-model="form.name" :placeholder="provider.namePlaceholder" :disabled="busy !== null" autocapitalize="none" autocomplete="off" spellcheck="false" class="w-full" data-devices-name-input />
        </FormField>
        <FormField label="Token" name="token" :help="provider.tokenHelp" :note="needsToken ? 'Stored encrypted, never shown again.' : 'Saved. Leave empty to keep it.'" data-form-cell>
          <UInput v-model="form.token" type="password" :disabled="busy !== null" autocomplete="off" class="w-full" data-devices-token />
        </FormField>
        <FormField label="Points to" name="address" help="Which address of this computer the name leads to. If it changes, the app updates the name." :note="ADDRESS_NOTES[form.address_mode]" data-form-cell>
          <USelect v-model="form.address_mode" :items="addressItems(status)" :disabled="busy !== null" class="w-full" data-devices-address />
        </FormField>
        <FormField v-if="form.address_mode === 'fixed'" label="Address" name="fixed_address" data-form-cell>
          <UInput v-model="form.fixed_address" placeholder="192.168.1.20" :disabled="busy !== null" class="w-full" data-devices-fixed />
        </FormField>
        <FormField label="Port" name="port" help="443 is the usual one and needs no number in the address. Use another, such as 8443, if a program already has it." data-form-cell>
          <UInputNumber v-model="form.port" :min="1" :max="65535" :format-options="{ useGrouping: false }" :disabled="busy !== null" class="w-full" data-devices-port />
        </FormField>

        <UAlert v-if="saveError" color="error" variant="subtle" :title="saveError" role="alert" data-devices-save-error />
        <div class="flex flex-wrap gap-2">
          <UButton
            v-if="!enabled || changed"
            class="touch-target"
            :label="enabled ? 'Save changes' : 'Turn on'"
            :loading="busy === 'save'"
            :disabled="!ready || busy !== null"
            data-devices-on
            @click="turnOn()"
          />
          <UButton v-if="enabled" class="touch-target" label="Check again" color="neutral" variant="outline" :loading="busy === 'check'" :disabled="busy !== null" title="Look the name up again now" data-devices-check @click="check" />
          <UButton v-if="enabled" class="touch-target" label="Turn off" color="neutral" variant="outline" :loading="busy === 'off'" :disabled="busy !== null" data-devices-off @click="turnOff" />
          <UButton v-if="status.token_saved" class="touch-target" label="Forget name and token" color="neutral" variant="ghost" :disabled="busy !== null" data-devices-forget @click="forgetOpen = true" />
        </div>
        <p class="m-0 text-xs text-muted">
          The certificate comes from Let's Encrypt, and turning this on accepts its
          <ULink to="https://letsencrypt.org/repository/" target="_blank" external class="text-primary">terms</ULink>.
          Certificate names are listed publicly, so anyone can learn that this name exists. They cannot open the app from it.
        </p>
      </FormSection>
    </div>

    <ConfirmDialog
      :open="replaceMessage !== ''"
      title="This name is in use"
      :message="replaceMessage"
      confirm-label="Point it here"
      :busy="busy === 'save'"
      @confirm="turnOn(true)"
      @cancel="replaceMessage = ''"
    />
    <ConfirmDialog
      :open="forgetOpen"
      title="Forget name and token"
      message="This turns the address off and deletes the saved name and token from this app. The name itself stays with its provider."
      confirm-label="Forget"
      destructive
      :busy="busy === 'forget'"
      @confirm="forget"
      @cancel="forgetOpen = false"
    />
  </div>
</template>
