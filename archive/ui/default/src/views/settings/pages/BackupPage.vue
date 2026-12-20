<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import {
  Button,
  Card,
  Column,
  DataTable,
  Dialog,
  Message,
  Skeleton,
  Tag,
  Textarea,
} from 'openvue';
import { useSettingsStore } from '@/stores';
import type { Backup } from '@/contracts/wire.generated';
import { formatDateTime } from '@/composables/format';
import { useConfirmAction } from '@/composables/useConfirmAction';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';
import SettingsEditorShell from '@/components/settings/SettingsEditorShell.vue';
import {
  describeRestoreStatus,
  formatBytes,
  formatJsonText,
  restoreStageState,
} from '@/components/settings/settings-helpers';

// Admin backups page: list, create, details dialog (manifest files), delete
// confirm, staged restore with warning, and pending restore banner. No download
// or cancel-restore route is exposed by the server.

const settings = useSettingsStore();
const confirmAction = useConfirmAction();

const creating = ref(false);
const deletingName = ref<string | null>(null);
const stagingName = ref<string | null>(null);
const restoringBusy = ref(false);
const refreshing = ref(false);
const feedback = ref<string | null>(null);
const detailsVisible = ref(false);
const detailsLoading = ref(false);
const detailsTarget = ref<string | null>(null);

const backups = computed<Backup[]>(() => settings.backups);
const restore = computed(() => settings.restoreStatus);
const restorePending = computed(() => restore.value?.pending === true);
const restoreState = computed(() => restoreStageState(restore.value));
const backupsError = computed(() => settings.errorFor('backups'));
const restoreError = computed(() => settings.errorFor('restore'));
const details = computed(() => settings.backupDetails);
const loadingList = computed(() => refreshing.value && backups.value.length === 0);

const manifestFileRows = computed(() =>
  (details.value?.manifest.files ?? []).map((file) => ({
    path: file.path,
    size: formatBytes(file.size),
    sha256: file.sha256,
  })),
);

const detailsManifest = computed(() => formatJsonText(details.value?.manifest ?? {}));

async function loadAll(): Promise<void> {
  refreshing.value = true;
  feedback.value = null;
  try {
    await Promise.all([settings.refreshBackups(), settings.refreshRestoreStatus()]);
  } finally {
    refreshing.value = false;
  }
}

async function createBackup(): Promise<void> {
  if (creating.value) return;
  creating.value = true;
  feedback.value = null;
  try {
    const created = await settings.createBackup();
    if (created) {
      feedback.value = `Backup ${created.name} created.`;
    }
  } finally {
    creating.value = false;
  }
}

function confirmDelete(backup: Backup): void {
  confirmAction({
    header: 'Delete backup',
    message: `Delete backup "${backup.name}"? This cannot be undone.`,
    acceptLabel: 'Delete backup',
    destructive: true,
    accept: async () => {
      if (deletingName.value) return;
      deletingName.value = backup.name;
      feedback.value = null;
      try {
        const ok = await settings.deleteBackup(backup.name);
        if (ok) feedback.value = `Backup ${backup.name} deleted.`;
      } finally {
        deletingName.value = null;
      }
    },
  });
}

async function openDetails(backup: Backup): Promise<void> {
  detailsTarget.value = backup.name;
  detailsVisible.value = true;
  detailsLoading.value = true;
  try {
    await settings.getBackupDetails(backup.name);
  } finally {
    detailsLoading.value = false;
  }
}

function confirmStageRestore(backup: Backup): void {
  confirmAction({
    header: 'Stage restore',
    message: `Stage restoring backup "${backup.name}"? This replaces the database with this backup when the server restarts; once staged, the restore applies on restart (there is no cancel endpoint).`,
    acceptLabel: 'Stage restore',
    destructive: true,
    accept: async () => {
      if (stagingName.value) return;
      stagingName.value = backup.name;
      feedback.value = null;
      try {
        const res = await settings.stageRestore(backup.name);
        if (res) {
          feedback.value = res.restart_required
            ? `Restore of backup ${backup.name} staged. Restart the server to apply.`
            : `Restore of backup ${backup.name} staged.`;
        }
      } finally {
        stagingName.value = null;
      }
    },
  });
}

async function refreshRestoreStatus(): Promise<void> {
  if (restoringBusy.value) return;
  restoringBusy.value = true;
  try {
    await settings.refreshRestoreStatus();
  } finally {
    restoringBusy.value = false;
  }
}

onMounted(() => {
  void loadAll();
});
</script>

<template>
  <SettingsEditorShell :dirty="false" hide-footer>
    <Message v-if="feedback" severity="success" :closable="false" role="status">
      {{ feedback }}
    </Message>

    <Message
      v-if="restorePending && restore"
      severity="warn"
      :closable="false"
      role="status"
      aria-live="polite"
    >
      <div class="u-col u-gap-2">
        <strong>Pending restore</strong>
        <span>{{ describeRestoreStatus(restore) }}</span>
        <div class="u-flex u-gap-2" style="flex-wrap: wrap; align-items: center">
          <Tag
            :value="restoreState === 'staged' ? 'staged' : 'pending'"
            :severity="restoreState === 'staged' ? 'warn' : 'info'"
          />
          <Button
            label="Refresh restore status"
            size="small"
            severity="secondary"
            outlined
            :loading="restoringBusy"
            @click="refreshRestoreStatus"
          />
          <span class="u-muted" style="font-size: 0.78rem">
            Apply happens on server restart; there is no cancel-restore endpoint.
          </span>
        </div>
      </div>
    </Message>
    <ErrorAlert :error="restoreError" title="Restore error" retry-label="Refresh status" @retry="refreshRestoreStatus" />

    <Card>
      <template #title>Create backup</template>
      <template #content>
        <div class="u-col u-gap-2">
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <Button
              label="Create backup"
              size="small"
              :loading="creating"
              :disabled="creating"
              @click="createBackup"
            />
            <span class="u-muted" style="font-size: 0.8rem">
              Creates a server-side database backup archive; no note or body is sent.
            </span>
          </div>
          <ErrorAlert :error="backupsError" title="Backup error" retry-label="Refresh backups" @retry="loadAll" />
        </div>
      </template>
    </Card>

    <Card>
      <template #title>Backups</template>
      <template #content>
        <div class="u-col u-gap-2">
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <Button
              label="Refresh"
              size="small"
              severity="secondary"
              outlined
              :loading="refreshing"
              @click="loadAll"
            />
            <span class="u-muted" style="font-size: 0.8rem" role="status">
              {{ backups.length }} backup{{ backups.length === 1 ? '' : 's' }}
            </span>
          </div>
          <div v-if="loadingList" class="u-col u-gap-2" aria-busy="true" aria-label="Loading backups">
            <Skeleton width="100%" height="3rem" border-radius="6px" />
            <Skeleton width="100%" height="3rem" border-radius="6px" />
          </div>
          <Message v-else-if="!backupsError && backups.length === 0" severity="info" :closable="false">
            No backups yet. Create one before risky changes.
          </Message>
          <ul v-if="backups.length > 0" class="backup-list">
            <li
              v-for="item in backups"
              :key="item.name"
              class="backup-row u-flex u-gap-2"
              style="align-items: center; flex-wrap: wrap"
            >
              <div class="u-col u-grow" style="min-width: 12rem">
                <span class="u-flex u-gap-1" style="align-items: center; flex-wrap: wrap">
                  <strong>{{ item.name }}</strong>
                  <Tag
                    v-if="restore?.pending && restore.restore?.source === item.name"
                    value="staged for restore"
                    severity="warn"
                  />
                </span>
                <span class="u-muted backup-meta">
                  {{ formatBytes(item.bytes) }} - {{ item.files }} file{{ item.files === 1 ? '' : 's' }} -
                  {{ formatDateTime(item.created_at) || 'n/a' }}
                </span>
              </div>
              <div class="u-flex u-gap-1" style="align-items: center; flex-wrap: wrap">
                <Button
                  label="Details"
                  size="small"
                  severity="secondary"
                  text
                  @click="openDetails(item)"
                />
                <Button
                  label="Stage restore"
                  size="small"
                  severity="warn"
                  outlined
                  :loading="stagingName === item.name"
                  :disabled="stagingName !== null || restoringBusy"
                  @click="confirmStageRestore(item)"
                />
                <Button
                  label="Delete"
                  size="small"
                  severity="danger"
                  text
                  :loading="deletingName === item.name"
                  :disabled="deletingName !== null"
                  @click="confirmDelete(item)"
                />
              </div>
            </li>
          </ul>
        </div>
      </template>
    </Card>

    <Dialog
      :visible="detailsVisible"
      modal
      :header="details ? `Backup details: ${details.backup.name}` : 'Backup details'"
      :style="{ width: 'min(42rem, 94vw)' }"
      @update:visible="(value: boolean) => { detailsVisible = value; }"
    >
      <div class="u-col u-gap-3">
        <ErrorAlert :error="backupsError" title="Backup details error" />
        <div v-if="detailsLoading" class="u-col u-gap-2" aria-busy="true" aria-label="Loading backup details">
          <Skeleton width="60%" height="1rem" />
          <Skeleton width="100%" height="6rem" border-radius="6px" />
        </div>
        <template v-else-if="details">
          <dl class="backup-dl">
            <dt>Name</dt>
            <dd>{{ details.backup.name }}</dd>
            <dt>Size</dt>
            <dd>{{ formatBytes(details.backup.bytes) }}</dd>
            <dt>Files</dt>
            <dd>{{ details.backup.files }}</dd>
            <dt>Created</dt>
            <dd>{{ formatDateTime(details.backup.created_at) || 'n/a' }}</dd>
            <dt>Manifest format</dt>
            <dd>{{ details.manifest.format }} v{{ details.manifest.version }}</dd>
            <dt>App version</dt>
            <dd>{{ details.manifest.app_version ?? 'n/a' }}</dd>
          </dl>
          <div v-if="manifestFileRows.length > 0" class="u-col u-gap-1">
            <strong style="font-size: 0.86rem">Manifest files</strong>
            <DataTable
              :value="manifestFileRows"
              data-key="path"
              size="small"
              striped-rows
              :pt="{ table: { style: 'min-width: 18rem' } }"
            >
              <Column field="path" header="Path" sortable />
              <Column field="size" header="Size" />
              <Column field="sha256" header="SHA-256" />
            </DataTable>
          </div>
          <div class="u-col u-gap-1">
            <label for="backup-manifest-json">Manifest (read-only)</label>
            <Textarea
              id="backup-manifest-json"
              :model-value="detailsManifest"
              readonly
              :rows="6"
              spellcheck="false"
              style="width: 100%; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
            />
          </div>
        </template>
        <Message v-else-if="!backupsError" severity="info" :closable="false">
          No backup details loaded for {{ detailsTarget ?? 'this backup' }}.
        </Message>
      </div>
      <template #footer>
        <div class="u-flex u-gap-2" style="justify-content: flex-end">
          <Button label="Close" severity="secondary" text @click="detailsVisible = false" />
        </div>
      </template>
    </Dialog>
  </SettingsEditorShell>
</template>

<style scoped>
.backup-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.backup-row {
  padding: 0.45rem 0.55rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  border-radius: 6px;
}
.backup-meta {
  font-size: 0.78rem;
  overflow-wrap: anywhere;
}
.backup-dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.2rem 0.75rem;
  margin: 0;
  font-size: 0.85rem;
}
.backup-dl dt {
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.backup-dl dd {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
