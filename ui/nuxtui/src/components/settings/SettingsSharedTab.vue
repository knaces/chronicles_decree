<script setup lang="ts">
// Settings > Shared: read-only drop-folder file list and same-origin download
// links per scope (public | profile). No upload, delete, or edit controls; the
// store owns loads/caching/error state and URL construction.
import { computed, onMounted, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import { formatBytes } from '@/components/settings/admin/admin-core';
import { formatTimestamp } from '@/components/chat/helpers';
import { icons } from '@/design/icons';
import SettingsSectionCard from './SettingsSectionCard.vue';
import SettingsTabPanel from './SettingsTabPanel.vue';
import { useSharedStore } from '@/stores';
import type { SharedScope } from '@/stores';

const SCOPE_OPTIONS: Array<{ label: string; value: SharedScope }> = [
  { label: 'Public', value: 'public' },
  { label: 'Profile', value: 'profile' },
];

const shared = useSharedStore();
const scope = ref<SharedScope>('public');

const files = computed(() => shared.files[scope.value] ?? []);
const loading = computed(() => shared.loading[scope.value] === true);
const error = computed(() => shared.errors[scope.value] ?? null);
const errorTitle = computed(() => {
  const message = error.value?.message?.trim() ?? '';
  return message.length > 0 ? message : 'Request failed';
});
const errorRequestId = computed(() => error.value?.requestId ?? '');
const showLoading = computed(() => loading.value && files.value.length === 0);
const showEmpty = computed(
  () => !loading.value && !error.value && files.value.length === 0,
);

function load(force = false): void {
  void shared.loadFiles(scope.value, force);
}

function onScopeChange(value: unknown): void {
  const next: SharedScope = value === 'profile' ? 'profile' : 'public';
  if (next === scope.value) return;
  scope.value = next;
  void shared.loadFiles(next);
}

function retry(): void {
  shared.clearError(scope.value);
  void shared.loadFiles(scope.value, true);
}

function downloadHref(name: string): string {
  return shared.downloadUrl(scope.value, name);
}

function sizeLabel(size: number): string {
  return formatBytes(size);
}

function modifiedLabel(modifiedAt: number): string {
  return formatTimestamp(modifiedAt) || 'n/a';
}

onMounted(() => {
  void shared.loadFiles(scope.value);
});
</script>

<template>
  <SettingsTabPanel data-settings-shared>
    <UAlert
      data-shared-readonly
      color="info"
      variant="subtle"
      title="Shared folders are read-only"
      description="The server exposes file listing and download for the public and profile scopes only; upload, delete, and edit are not available."
    />

    <SettingsSectionCard
      title="Shared files"
      heading-id="shared-files-heading"
      data-shared-files
    >
      <div class="flex min-w-0 flex-col gap-3">
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <UFormField
          label="Folder scope"
          name="shared-scope"
          orientation="horizontal"
          :ui="{ wrapper: 'min-w-0 flex-1', container: 'w-full min-w-0' }"
          class="min-w-0 flex-1 basis-48"
        >
          <USelect
            data-shared-scope
            :model-value="scope"
            :items="SCOPE_OPTIONS"
            :disabled="loading"
            aria-label="Shared folder scope"
            class="min-h-11 w-full"
            @update:model-value="onScopeChange"
          />
        </UFormField>
        <UButton
          class="min-h-11 min-w-11"
          data-shared-refresh
          type="button"
          label="Refresh"
          size="sm"
          color="neutral"
          variant="outline"
          :icon="icons.refreshCw"
          :loading="loading"
          :disabled="loading"
          @click="load(true)"
        />
        <span class="text-xs text-muted">
          Downloads are same-origin links using the session cookie.
        </span>
      </div>

      <UAlert
        v-if="error"
        data-shared-error
        color="error"
        variant="subtle"
        :title="errorTitle"
        :description="errorRequestId ? `Request ID: ${errorRequestId}` : undefined"
        role="alert"
      >
        <template #actions>
          <UButton
            class="min-h-11 min-w-11"
            data-shared-retry
            type="button"
            label="Retry"
            size="xs"
            color="neutral"
            variant="outline"
            :loading="loading"
            @click="retry"
          />
        </template>
      </UAlert>

      <div
        v-if="showLoading"
        data-shared-loading
        class="flex flex-col gap-2"
        aria-busy="true"
        aria-live="polite"
      >
        <USkeleton class="h-12 w-full rounded-md" />
        <USkeleton class="h-12 w-full rounded-md" />
      </div>

      <p v-else-if="showEmpty" data-shared-empty class="m-0 text-sm text-muted">
        No shared files in the {{ scope }} folder yet.
      </p>

      <ul
        v-if="files.length > 0"
        data-shared-list
        class="m-0 flex list-none flex-col gap-2 p-0"
      >
        <li
          v-for="file in files"
          :key="file.name"
          data-shared-row
          :data-shared-name="file.name"
          class="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-default bg-elevated p-2"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <strong class="break-words text-sm text-highlighted">{{ file.name }}</strong>
            <span data-shared-meta class="break-words text-xs text-muted">
              {{ sizeLabel(file.size) }} - modified {{ modifiedLabel(file.modified_at) }}
            </span>
          </div>
          <a
            :href="downloadHref(file.name)"
            download
            data-shared-download
            :aria-label="`Download ${file.name}`"
            class="inline-flex min-h-11 min-w-11 items-center rounded-md border border-default px-2 py-1 text-xs font-medium text-default hover:bg-default focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            Download
          </a>
        </li>
      </ul>
      </div>
    </SettingsSectionCard>
  </SettingsTabPanel>
</template>
