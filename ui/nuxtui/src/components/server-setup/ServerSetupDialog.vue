<script setup lang="ts">
// The questions of the first setup, asked again with what the server does now.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { formatUiErrorText } from '@/shared/errors';
import { useAdminStore, useSessionStore } from '@/stores';
import ServerChoices from './ServerChoices.vue';
import { answersNow, settingsPatch } from './server-setup';
import type { ServerAnswers } from './server-setup';

const open = defineModel<boolean>('open', { required: true });
const admin = useAdminStore();
const session = useSessionStore();
const toasts = useOutcomeToasts();

const answers = ref<ServerAnswers | null>(null);
const saving = ref(false);
const failure = ref('');
const hasPassword = computed(() => session.account?.has_password !== false);
const patch = computed(() =>
  answers.value && admin.serverSetup ? settingsPatch(answers.value, admin.serverSetup) : {},
);
const changed = computed(() => Object.keys(patch.value).length > 0);
const blocked = computed(() => 'server' in patch.value && answers.value?.reach === 'network' && !hasPassword.value);

watch(
  open,
  async (now) => {
    if (!now) return;
    answers.value = null;
    failure.value = '';
    await admin.loadServerSetup(true);
    if (admin.serverSetupError) failure.value = formatUiErrorText(admin.serverSetupError);
    else if (admin.serverSetup) answers.value = answersNow(admin.serverSetup);
  },
  { immediate: true },
);

async function save(): Promise<void> {
  if (saving.value || blocked.value) return;
  saving.value = true;
  failure.value = '';
  const result = changed.value ? await admin.saveServerSettings(patch.value) : { ok: true as const };
  saving.value = false;
  if (!result.ok) {
    failure.value = formatUiErrorText(result.error);
    return;
  }
  toasts.done('Saved');
  open.value = false;
}
</script>

<template>
  <DialogContainer
    :open="open"
    title="Questions of the first setup"
    wide
    :dismissible="!saving"
    :unsaved="changed"
    @update:open="(next) => (open = next)"
  >
    <template #body>
      <div data-server-setup class="flex min-w-0 flex-col gap-4 p-3">
        <ServerChoices
          v-if="answers && admin.serverSetup"
          v-model="answers"
          :setup="admin.serverSetup"
          :has-password="hasPassword"
          :disabled="saving"
        />
        <UAlert v-if="failure" data-server-setup-error color="error" variant="subtle" :title="failure" role="alert" />
      </div>
    </template>
    <template #footer>
      <div class="flex justify-end gap-2 border-t border-default p-2">
        <UButton class="touch-target" label="Cancel" color="neutral" variant="ghost" :disabled="saving" @click="open = false" />
        <UButton
          data-server-setup-save
          class="touch-target"
          label="Save"
          :loading="saving"
          :disabled="!answers || saving || blocked"
          @click="save"
        />
      </div>
    </template>
  </DialogContainer>
</template>
