<script setup lang="ts">
// Put chosen shipped defaults back (`POST /profile/seeds/reimport`): the card
// lists what differs from the app's defaults and restores only what is ticked.
import { computed, onMounted, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import FormSection from '@/components/container/FormSection.vue';
import { seedLabel } from './account-helpers';
import { profileFieldDef } from '@/composables/profile-form-helpers';
import { useSettingsStore } from '@/stores';
import type { UiError } from '@/stores';

const settings = useSettingsStore();
const picked = ref<string[]>([]);
const confirmOpen = ref(false);
const busy = ref(false);
const failure = ref<UiError | null>(null);
const feedback = ref<string | null>(null);
useOutcomeToasts({ done: () => feedback.value });

onMounted(() => {
  void settings.loadDefaults(true);
});

const changed = computed(() =>
  (settings.defaults?.provenance ?? [])
    .filter((entry) => entry.status !== 'seeded')
    .map((entry) => ({
      path: entry.path,
      label: seedLabel(entry.path, profileFieldDef(entry.path)),
      note: entry.status === 'missing' ? 'Removed' : 'Changed',
    }))
    .sort((a, b) => a.label.localeCompare(b.label)),
);
/** Ticks on entries that no longer differ are dropped. */
const selected = computed(() =>
  changed.value.filter((entry) => picked.value.includes(entry.path)),
);

function toggle(path: string, on: boolean | 'indeterminate'): void {
  picked.value = on === true ? [...picked.value, path] : picked.value.filter((p) => p !== path);
  feedback.value = null;
}

function toggleAll(): void {
  picked.value =
    selected.value.length === changed.value.length ? [] : changed.value.map((e) => e.path);
  feedback.value = null;
}

const message = computed(
  () =>
    `Your versions of these are replaced with the shipped ones: ${selected.value
      .map((entry) => entry.label)
      .join(', ')}.`,
);

async function restore(): Promise<void> {
  busy.value = true;
  failure.value = null;
  const count = selected.value.length;
  const result = await settings.reimportDefaults(selected.value.map((entry) => entry.path));
  busy.value = false;
  if (!result.ok) {
    failure.value = result.error;
    return;
  }
  picked.value = [];
  confirmOpen.value = false;
  feedback.value = `Restored ${count} shipped default${count === 1 ? '' : 's'}.`;
}

function onOpen(open: boolean): void {
  confirmOpen.value = open;
  if (!open) failure.value = null;
}
</script>

<template>
  <FormSection title="Shipped defaults" closed data-account-shipped-defaults data-account-tab>
    <div class="flex min-w-0 flex-col gap-3">
      <p class="m-0 text-sm text-muted">
        Prompts and settings you changed or removed from what the app ships with. Restore the ones
        you want back; everything else stays as it is.
      </p>
      <UAlert
        v-if="settings.defaultsError"
        color="error"
        variant="subtle"
        title="Shipped defaults unavailable"
        :description="settings.defaultsError.message"
        role="alert"
      />
      <p
        v-else-if="settings.defaults && changed.length === 0"
        data-shipped-none
        class="m-0 text-sm text-muted"
      >
        Nothing differs from the shipped defaults.
      </p>
      <ul v-if="changed.length > 0" class="m-0 flex list-none flex-wrap gap-x-6 gap-y-1 p-0">
        <li v-for="entry in changed" :key="entry.path" :data-shipped-entry="entry.path">
          <UCheckbox
            class="touch-target items-center"
            :model-value="picked.includes(entry.path)"
            :label="`${entry.label} (${entry.note.toLowerCase()})`"
            @update:model-value="(value) => toggle(entry.path, value)"
          />
        </li>
      </ul>
      <div v-if="changed.length > 0" class="flex flex-wrap items-center gap-2">
        <UButton
          class="touch-target"
          data-shipped-restore
          type="button"
          label="Restore selected..."
          size="sm"
          :disabled="selected.length === 0 || busy"
          :loading="busy"
          @click="confirmOpen = true"
        />
        <UButton
          class="touch-target"
          data-shipped-all
          type="button"
          size="sm"
          color="neutral"
          variant="ghost"
          :label="selected.length === changed.length ? 'Select none' : 'Select all'"
          @click="toggleAll"
        />
      </div>
    </div>
    <ConfirmDialog
      :open="confirmOpen"
      title="Restore shipped defaults"
      :message="message"
      confirm-label="Restore"
      cancel-label="Cancel"
      destructive
      :busy="busy"
      :error="failure ? failure.message : null"
      @update:open="onOpen"
      @confirm="restore"
    />
  </FormSection>
</template>
