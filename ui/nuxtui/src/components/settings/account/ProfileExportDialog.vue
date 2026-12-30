<script setup lang="ts">
// Choose the parts of the profile that go into one file and download it. API
// keys start unticked: in the file anyone can read them.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import FormField from '@/components/container/FormField.vue';
import { downloadBlob } from '@/components/library/editors/download';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { useAccountStore } from '@/stores';
import { throttleRetryMessage } from '@/stores/helpers';
import ProfilePartPicker from './ProfilePartPicker.vue';
import { PROFILE_PARTS, effectiveParts, leftOutLines } from './profile-file';
import type { ProfilePart } from './profile-file';

const open = defineModel<boolean>('open', { required: true });

const account = useAccountStore();
const toasts = useOutcomeToasts();

const chosen = ref<ProfilePart[]>([]);
const password = ref('');
const busy = ref(false);
const failure = ref<string | null>(null);
/** Saved, but without these: the dialog stays to say so. */
const leftOut = ref<string[]>([]);

watch(open, () => {
  chosen.value = PROFILE_PARTS.map((row) => row.value).filter((part) => part !== 'keys');
  password.value = '';
  failure.value = null;
  leftOut.value = [];
}, { immediate: true });
watch([chosen, password], () => (failure.value = null));

const parts = computed(() => effectiveParts(chosen.value));
const withKeys = computed(() => parts.value.includes('keys'));
const askPassword = computed(() => withKeys.value && account.account?.has_password === true);
const reason = computed(() => {
  if (parts.value.length === 0) return 'Tick at least one part.';
  if (askPassword.value && !password.value) return 'Enter your password.';
  return '';
});

async function submit(): Promise<void> {
  if (busy.value || reason.value) return;
  busy.value = true;
  failure.value = null;
  const result = await account.exportProfile(parts.value, askPassword.value ? password.value : '');
  busy.value = false;
  if (!result.ok) {
    failure.value = throttleRetryMessage(result.error) ?? result.error.message;
    return;
  }
  if (!downloadBlob(result.value.blob, result.value.name)) {
    failure.value = 'The file was prepared but the browser download could not start.';
    return;
  }
  toasts.done('Profile exported.');
  if (result.value.leftOut) {
    leftOut.value = leftOutLines(result.value.leftOut);
    return;
  }
  open.value = false;
}
</script>

<template>
  <DialogContainer v-model:open="open" title="Export profile" :dismissible="!busy">
    <template #body>
      <div v-if="leftOut.length > 0" data-profile-left-out class="p-3" role="status">
        <UAlert color="warning" variant="subtle" title="The file was saved without these chats, because they cannot be read">
          <template #description>
            <ul class="m-0 list-disc pl-5 wrap-anywhere">
              <li v-for="(line, index) in leftOut" :key="index">{{ line }}</li>
            </ul>
          </template>
        </UAlert>
      </div>
      <form v-else data-profile-export class="flex min-w-0 flex-col gap-4 p-3" novalidate @submit.prevent="submit">
        <p class="m-0 text-sm text-muted">Choose what goes into the file.</p>
        <ProfilePartPicker v-model="chosen" :disabled="busy" />
        <UAlert
          v-if="withKeys"
          data-profile-keys-warning
          color="warning"
          variant="subtle"
          title="Your API keys can be read in this file"
          description="Anyone who gets the file can use them and spend your money. Keep it to yourself. Sign-ins to other services are never included."
        />
        <FormField v-if="askPassword" label="Your password" name="profile-export-password" required>
          <UInput
            v-model="password"
            data-profile-export-password
            type="password"
            autocomplete="current-password"
            :disabled="busy"
            class="w-full"
          />
        </FormField>
        <UAlert v-if="failure" data-profile-export-error color="error" variant="subtle" :title="failure" role="alert" />
      </form>
    </template>
    <template #footer="{ close }">
      <div v-if="leftOut.length > 0" class="flex justify-end border-t border-default p-2">
        <UButton class="touch-target" type="button" label="Close" @click="close" />
      </div>
      <div v-else class="flex flex-wrap items-center justify-end gap-2 border-t border-default p-2">
        <span v-if="reason" class="text-xs text-muted">{{ reason }}</span>
        <UButton class="touch-target" type="button" label="Cancel" color="neutral" variant="ghost" :disabled="busy" @click="close" />
        <UButton
          class="touch-target"
          data-profile-export-submit
          type="button"
          label="Export"
          :loading="busy"
          :disabled="busy || reason !== ''"
          @click="submit"
        />
      </div>
    </template>
  </DialogContainer>
</template>
