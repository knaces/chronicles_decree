<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { Button, Card, Message, Select, Skeleton } from 'openvue';
import { useSessionStore, useSettingsStore } from '@/stores';
import type { SharedScope, UiError } from '@/stores';
import { formatDateTime } from '@/composables/format';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';
import SettingsEditorShell from '@/components/settings/SettingsEditorShell.vue';
import { formatBytes } from '@/components/settings/settings-helpers';

// Shared folders page (Data): read-only public/profile file list with
// same-origin download links. Upload/delete/import routes are not exposed by
// the server capability set.

const settings = useSettingsStore();
const session = useSessionStore();

const scope = ref<SharedScope>('public');
const loading = ref(false);

const SCOPE_OPTIONS: Array<{ label: string; value: SharedScope }> = [
  { label: 'Public shared folder', value: 'public' },
  { label: 'Profile shared folder', value: 'profile' },
];

const files = computed(() => settings.sharedFilesFor(scope.value));
const listError = computed<UiError | null>(() => settings.errorFor(`sharedFiles:${scope.value}`));
const isEmpty = computed(() => !loading.value && files.value.length === 0 && !listError.value);

async function refresh(): Promise<void> {
  loading.value = true;
  try {
    await settings.refreshSharedFiles(scope.value);
  } finally {
    loading.value = false;
  }
}

function setScope(value: string | null | undefined): void {
  const next: SharedScope = value === 'profile' ? 'profile' : 'public';
  if (next === scope.value) return;
  scope.value = next;
  void refresh();
}

watch(
  () => session.account?.id,
  (id, previous) => {
    if (previous !== undefined && id !== previous) void refresh();
  },
);

onMounted(() => {
  void refresh();
});
</script>

<template>
  <SettingsEditorShell :dirty="false" hide-footer>
    <Message severity="info" :closable="false">
      Shared folders are read-only in this build: the server exposes file listing and download for
      the public and profile scopes.
    </Message>

    <Card>
      <template #title>Shared files</template>
      <template #content>
        <div class="u-col u-gap-3">
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <div style="min-width: 13rem">
              <label for="shared-scope" class="u-sr-only">Shared folder scope</label>
              <Select
                input-id="shared-scope"
                :model-value="scope"
                :options="SCOPE_OPTIONS"
                option-label="label"
                option-value="value"
                style="width: 100%"
                @update:model-value="setScope"
              />
            </div>
            <Button
              label="Refresh"
              size="small"
              severity="secondary"
              outlined
              :loading="loading"
              @click="refresh"
            />
            <span class="u-muted" style="font-size: 0.8rem">
              Files are listed from the server shared folder for the selected scope; downloads are
              same-origin links using the session cookie.
            </span>
          </div>

          <ErrorAlert :error="listError" retry-label="Retry" @retry="refresh" />

          <div v-if="loading && files.length === 0" class="u-col u-gap-2" aria-busy="true" aria-label="Loading shared files">
            <Skeleton width="100%" height="2.5rem" border-radius="6px" />
            <Skeleton width="100%" height="2.5rem" border-radius="6px" />
          </div>
          <Message v-else-if="isEmpty" severity="info" :closable="false">
            No shared files in the {{ scope }} folder yet.
          </Message>
          <ul v-else-if="files.length > 0" class="shared-list">
            <li
              v-for="file in files"
              :key="file.name"
              class="shared-row u-flex u-gap-2"
              style="align-items: center; flex-wrap: wrap"
            >
              <div class="u-col u-grow" style="min-width: 10rem">
                <span style="font-weight: 600; overflow-wrap: anywhere">{{ file.name }}</span>
                <span class="u-muted shared-meta">
                  <template v-if="typeof file.size === 'number'">{{ formatBytes(file.size) }}</template>
                  <template v-if="file.modified_at">
                    - modified {{ formatDateTime(file.modified_at) }}
                  </template>
                </span>
              </div>
              <a
                class="shared-download"
                :href="settings.sharedFileDownloadUrl(scope, file.name)"
                download
                :aria-label="`Download ${file.name}`"
              >
                Download
              </a>
            </li>
          </ul>
        </div>
      </template>
    </Card>
  </SettingsEditorShell>
</template>

<style scoped>
.shared-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}
.shared-row {
  padding: 0.4rem 0.5rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  border-radius: 6px;
}
.shared-meta {
  font-size: 0.78rem;
  overflow-wrap: anywhere;
}
.shared-download {
  display: inline-flex;
  align-items: center;
  min-height: 2rem;
  padding: 0.15rem 0.55rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.3));
  border-radius: 6px;
  text-decoration: none;
  color: inherit;
  font-size: 0.82rem;
}
.shared-download:hover {
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.1));
}
</style>
