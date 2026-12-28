<script setup lang="ts">
// Server, Other devices: the address without HTTPS. A change applies on Save,
// because it can end the connection of another device.
import { computed, onMounted, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import FormSection from '@/components/container/FormSection.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { formatUiErrorText } from '@/shared/errors';
import { useAdminStore } from '@/stores';
import ReachField from './ReachField.vue';
import { answersNow, settingsPatch } from './server-setup';
import type { Reach } from './server-setup';

const props = defineProps<{ hasPassword: boolean }>();
const admin = useAdminStore();
const toasts = useOutcomeToasts();

const setup = computed(() => admin.serverSetup);
const reach = ref<Reach>('local');
const saving = ref(false);
const failure = ref('');
watch(setup, (now) => now && (reach.value = answersNow(now).reach), { immediate: true });
const patch = computed(() =>
  setup.value ? settingsPatch({ ...answersNow(setup.value), reach: reach.value }, setup.value) : {},
);
const changed = computed(() => Object.keys(patch.value).length > 0);

async function save(): Promise<void> {
  saving.value = true;
  failure.value = '';
  const result = await admin.saveServerSettings(patch.value);
  saving.value = false;
  if (result.ok) toasts.done(reach.value === 'network' ? 'Other devices can open the app now' : 'Only this computer can open the app now');
  else failure.value = formatUiErrorText(result.error);
}

onMounted(() => void admin.loadServerSetup(true));
</script>

<template>
  <FormSection v-if="setup" title="In your network" name="devices-network" data-devices-network>
    <div class="flex min-w-0 flex-col gap-3">
      <!-- The page says above it that a password is missing. -->
      <ReachField v-model="reach" :setup="setup" has-password :disabled="saving" />
      <UAlert v-if="failure" data-devices-network-error color="error" variant="subtle" :title="failure" role="alert" />
      <div v-if="changed">
        <UButton
          data-devices-network-save
          class="touch-target"
          label="Save"
          :loading="saving"
          :disabled="saving || (reach === 'network' && !props.hasPassword)"
          @click="save"
        />
      </div>
    </div>
  </FormSection>
</template>
