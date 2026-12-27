<script setup lang="ts">
// Read a profile file, choose which of its parts come in and what happens to
// entries that are here already, and show what came of it.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UFileUpload from '@nuxt/ui/components/FileUpload.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import FormField from '@/components/container/FormField.vue';
import NoticeList from '@/components/container/NoticeList.vue';
import { formatGalleryBytes } from '@/components/library/gallery-helpers';
import { IMPORT_MODE_OPTIONS, normalizeImportMode } from '@/components/library/import/import-helpers';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { icons } from '@/design/icons';
import type { ProfileFilePreview, ProfileImportResult } from '@/contracts/wire.generated';
import { useAccountStore } from '@/stores';
import type { ImportMode } from '@/stores/library';
import ProfilePartPicker from './ProfilePartPicker.vue';
import { effectiveParts, failureLines, partLabel, partOutcome } from './profile-file';
import type { ProfilePart } from './profile-file';

const open = defineModel<boolean>('open', { required: true });

const account = useAccountStore();
const toasts = useOutcomeToasts();

const file = ref<File | null>(null);
const preview = ref<ProfileFilePreview | null>(null);
const chosen = ref<ProfilePart[]>([]);
const mode = ref<ImportMode>('skip');
const busy = ref<'read' | 'import' | null>(null);
const failure = ref<string | null>(null);
const result = ref<ProfileImportResult | null>(null);

function reset(): void {
  file.value = null;
  preview.value = null;
  chosen.value = [];
  failure.value = null;
  result.value = null;
}
watch(open, () => {
  reset();
  mode.value = 'skip';
});

const offered = computed(() => (preview.value?.parts ?? []).map((row) => row.part as ProfilePart));
const counts = computed(() =>
  Object.fromEntries(
    (preview.value?.parts ?? [])
      .filter((row) => row.part !== 'settings' && row.part !== 'pictures')
      .map((row) => [row.part, row.count]),
  ),
);
const parts = computed(() => effectiveParts(chosen.value));
const made = computed(() => {
  if (!preview.value) return '';
  const at = new Date(preview.value.exported_at);
  const when = Number.isNaN(at.getTime()) ? '' : ` on ${at.toLocaleString()}`;
  return `Exported${when} with version ${preview.value.app_version || 'unknown'}.`;
});
const reason = computed(() => {
  if (!file.value) return 'Choose a file.';
  if (busy.value === 'read') return 'Reading the file...';
  if (preview.value && parts.value.length === 0) return 'Tick at least one part.';
  return '';
});

async function onFile(value: unknown): Promise<void> {
  reset();
  const next = (value ?? null) as File | null;
  if (!next) return;
  file.value = next;
  busy.value = 'read';
  const read = await account.previewProfileFile(next);
  busy.value = null;
  if (!read.ok) {
    failure.value = read.error.message;
    return;
  }
  preview.value = read.value;
  chosen.value = [...offered.value];
}

async function submit(): Promise<void> {
  if (busy.value || reason.value || !file.value || !preview.value) return;
  busy.value = 'import';
  failure.value = null;
  const done = await account.importProfile(file.value, parts.value, mode.value);
  busy.value = null;
  if (!done.ok) {
    failure.value = done.error.message;
    return;
  }
  result.value = done.value;
  if (done.value.failures.length > 0) toasts.failed('Some entries did not come in.');
  else toasts.done('Profile imported.');
}
</script>

<template>
  <DialogContainer v-model:open="open" title="Import profile" :dismissible="busy !== 'import'">
    <template #body>
      <div data-profile-import class="flex min-w-0 flex-col gap-4 p-3">
        <template v-if="!result">
          <FormField label="Profile file" name="profile-file" help="A .zip made with Export profile.">
            <UFileUpload
              data-profile-file
              :model-value="file"
              accept=".zip,application/zip"
              :multiple="false"
              :preview="false"
              variant="button"
              :disabled="busy !== null"
              @update:model-value="onFile"
            >
              <template #default="{ open: choose }">
                <UButton
                  class="touch-target"
                  type="button"
                  size="sm"
                  color="neutral"
                  variant="outline"
                  :icon="icons.upload"
                  :label="file ? 'Choose another file...' : 'Choose file...'"
                  :disabled="busy !== null"
                  @click="choose()"
                />
              </template>
            </UFileUpload>
          </FormField>
          <p v-if="file" class="m-0 text-xs text-muted wrap-anywhere">
            {{ file.name }} - {{ formatGalleryBytes(file.size) }}
            <span v-if="made" class="block">{{ made }}</span>
          </p>
          <template v-if="preview">
            <ProfilePartPicker v-model="chosen" :offered="offered" :counts="counts" :disabled="busy !== null" />
            <UAlert
              v-if="parts.includes('settings')"
              data-profile-settings-note
              color="warning"
              variant="subtle"
              title="Your settings here are replaced"
              description="Untick Settings to keep them."
            />
            <FormField
              label="If it already exists"
              name="profile-import-mode"
              help="Skip leaves yours alone, overwrite replaces it, and copy adds the new one under another name. This is for everything except settings."
            >
              <USelect
                data-profile-import-mode
                :items="IMPORT_MODE_OPTIONS"
                :model-value="mode"
                :disabled="busy !== null"
                class="w-full"
                @update:model-value="(value) => (mode = normalizeImportMode(value))"
              />
            </FormField>
          </template>
        </template>
        <template v-else>
          <dl data-profile-result class="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <template v-for="row in result.parts" :key="row.part">
              <dt class="font-medium text-highlighted">{{ partLabel(row.part) }}</dt>
              <dd class="m-0 text-muted">{{ partOutcome(row) }}</dd>
            </template>
          </dl>
          <NoticeList title="Did not come in" :items="failureLines(result)" item-hook="data-profile-failure" />
          <NoticeList title="Not found in this profile" :items="result.unresolved" item-hook="data-profile-unresolved" />
        </template>
        <UAlert v-if="failure" data-profile-import-error color="error" variant="subtle" :title="failure" role="alert" />
      </div>
    </template>
    <template #footer="{ close }">
      <div class="flex flex-wrap items-center justify-end gap-2 border-t border-default p-2">
        <template v-if="!result">
          <span v-if="reason" class="text-xs text-muted">{{ reason }}</span>
          <UButton class="touch-target" type="button" label="Cancel" color="neutral" variant="ghost" :disabled="busy === 'import'" @click="close" />
          <UButton
            class="touch-target"
            data-profile-import-submit
            type="button"
            label="Import"
            :loading="busy !== null"
            :disabled="busy !== null || !preview || reason !== ''"
            @click="submit"
          />
        </template>
        <UButton v-else class="touch-target" data-profile-import-done type="button" label="Done" @click="close" />
      </div>
    </template>
  </DialogContainer>
</template>
