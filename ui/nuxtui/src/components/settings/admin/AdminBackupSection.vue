<script setup lang="ts">
// Admin Backup section: store-backed pending restore banner (survives tab
// navigation via the admin store), create/list/delete backups, details dialog
// with manifest files + readonly JSON, and staged restore confirmations.
// A staged restore is applied now or at the next start, and can be cancelled
// until then; a refused one is shown with the server's reason. The
// database summary is read on demand with an optional integrity check.
import { computed, onMounted, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import UTable from '@nuxt/ui/components/Table.vue';
import type { TableColumn } from '@nuxt/ui/components/Table.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import DialogContainer from '@/components/container/DialogContainer.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import type { Backup, BackupDetailResponse } from '@/contracts/wire.generated';
import { useAdminStore } from '@/stores';
import {
  accountName,
  backupMetaLabel,
  deleteBackupConfirmMessage,
  describeRestoreStatus,
  formatBytes,
  isPendingRestoreSource,
  manifestFileRows,
  manifestJsonText,
  restoreStageState,
  restoreStagedFeedback,
  stageRestoreConfirmMessage,
  timestampLabel,
  type ManifestFileRow,
} from './admin-core';

const admin = useAdminStore();

const backups = computed<Backup[]>(() => admin.backups ?? []);
const loadingList = computed(() => admin.backupsLoading && backups.value.length === 0);
const pendingStage = computed(() => restoreStageState(admin.pendingRestore));
const backupCountLabel = computed(() => {
  const count = backups.value.length;
  return `${count} ${count === 1 ? 'backup' : 'backups'}`;
});

const feedback = ref<string | null>(null);
const actionError = ref<string | null>(null);
/** The card whose button failed: its error shows there. */
const actionErrorAt = ref<'restore' | 'backups'>('restore');
useOutcomeToasts({ done: () => feedback.value, failed: () => actionError.value });
const creating = ref(false);

// --- Create / reload ---------------------------------------------------------

async function reloadAll(): Promise<void> {
  actionError.value = null;
  await Promise.all([admin.loadBackups(true), admin.loadPendingRestore(true)]);
}

function refreshPendingRestore(): void {
  void admin.loadPendingRestore(true);
}

function refreshBackups(): void {
  void admin.loadBackups(true);
}

const applyConfirm = ref(false);
const applying = ref(false);

async function applyRestore(): Promise<void> {
  if (applying.value) return;
  applying.value = true;
  feedback.value = null;
  actionError.value = null;
  try {
    const result = await admin.applyRestore();
    if (result.ok) {
      feedback.value = 'The server is reloading with the backup. Everyone has to sign in again.';
    } else {
      actionErrorAt.value = 'restore';
      actionError.value = result.error.message;
    }
    applyConfirm.value = false;
  } finally {
    applying.value = false;
  }
}

const cancelling = ref(false);

async function cancelRestore(): Promise<void> {
  if (cancelling.value) return;
  cancelling.value = true;
  feedback.value = null;
  actionError.value = null;
  try {
    const result = await admin.cancelRestore();
    if (result.ok) feedback.value = 'The staged restore was cancelled.';
    else {
      actionErrorAt.value = 'restore';
      actionError.value = result.error.message;
    }
  } finally {
    cancelling.value = false;
  }
}

async function createBackup(): Promise<void> {
  if (creating.value) return;
  creating.value = true;
  feedback.value = null;
  actionError.value = null;
  try {
    const result = await admin.createBackup();
    if (!result.ok) {
      actionErrorAt.value = 'backups';
      actionError.value = result.error.message;
      return;
    }
    feedback.value = `Backup ${result.value.name} created.`;
  } finally {
    creating.value = false;
  }
}

// --- Details dialog ----------------------------------------------------------

const detailsOpen = ref(false);
const detailsTarget = ref<string | null>(null);
const detailsData = ref<BackupDetailResponse | null>(null);
const detailLoading = ref(false);
const detailError = ref<string | null>(null);

const detailsTitle = computed(() =>
  detailsTarget.value ? `Backup details: ${detailsTarget.value}` : 'Backup details',
);
const manifestRows = computed<ManifestFileRow[]>(() => manifestFileRows(detailsData.value));
const manifestJson = computed(() => manifestJsonText(detailsData.value));
const manifestColumns: TableColumn<ManifestFileRow>[] = [
  { id: 'path', accessorKey: 'path', header: 'Path' },
  { id: 'size', accessorKey: 'size', header: 'Size' },
  { id: 'sha256', accessorKey: 'sha256', header: 'SHA-256' },
];

async function loadDetails(name: string): Promise<void> {
  detailLoading.value = true;
  detailError.value = null;
  detailsData.value = null;
  try {
    const result = await admin.loadBackup(name);
    if (result.ok) detailsData.value = result.value;
    else detailError.value = result.error.message;
  } finally {
    detailLoading.value = false;
  }
}

function openDetails(backup: Backup): void {
  detailsTarget.value = backup.name;
  detailsOpen.value = true;
  void loadDetails(backup.name);
}

function retryDetails(): void {
  if (!detailsTarget.value) return;
  void loadDetails(detailsTarget.value);
}

function closeDetails(): void {
  detailsOpen.value = false;
  detailsTarget.value = null;
  detailsData.value = null;
  detailError.value = null;
}

function onDetailsOpen(open: boolean): void {
  if (open) {
    detailsOpen.value = true;
    return;
  }
  if (detailLoading.value) return;
  closeDetails();
}

// --- Stage restore / delete --------------------------------------------------

const stageTarget = ref<Backup | null>(null);
const stagingBusy = ref(false);
const stageError = ref<string | null>(null);
const stageMessage = computed(() =>
  stageTarget.value ? stageRestoreConfirmMessage(stageTarget.value.name) : '',
);

function openStageConfirm(backup: Backup): void {
  if (stagingBusy.value) return;
  stageError.value = null;
  stageTarget.value = backup;
}

function cancelStage(): void {
  if (stagingBusy.value) return;
  stageTarget.value = null;
  stageError.value = null;
}

function onStageOpen(open: boolean): void {
  if (open) return;
  cancelStage();
}

async function confirmStage(): Promise<void> {
  const target = stageTarget.value;
  if (!target || stagingBusy.value) return;
  stagingBusy.value = true;
  stageError.value = null;
  feedback.value = null;
  actionError.value = null;
  try {
    const result = await admin.restoreBackup(target.name);
    if (!result.ok) {
      stageError.value = result.error.message;
      return;
    }
    feedback.value = restoreStagedFeedback(target.name, result.value.restart_required);
    stageTarget.value = null;
  } finally {
    stagingBusy.value = false;
  }
}

const deleteTarget = ref<Backup | null>(null);
const deletingBusy = ref(false);
const deleteError = ref<string | null>(null);
const deleteMessage = computed(() =>
  deleteTarget.value ? deleteBackupConfirmMessage(deleteTarget.value.name) : '',
);

function openDeleteConfirm(backup: Backup): void {
  if (deletingBusy.value) return;
  deleteError.value = null;
  deleteTarget.value = backup;
}

function cancelDelete(): void {
  if (deletingBusy.value) return;
  deleteTarget.value = null;
  deleteError.value = null;
}

function onDeleteOpen(open: boolean): void {
  if (open) return;
  cancelDelete();
}

async function confirmDelete(): Promise<void> {
  const target = deleteTarget.value;
  if (!target || deletingBusy.value) return;
  deletingBusy.value = true;
  deleteError.value = null;
  feedback.value = null;
  actionError.value = null;
  try {
    const result = await admin.deleteBackup(target.name);
    if (!result.ok) {
      deleteError.value = result.error.message;
      return;
    }
    feedback.value = `Backup ${target.name} deleted.`;
    deleteTarget.value = null;
  } finally {
    deletingBusy.value = false;
  }
}

onMounted(() => {
  void Promise.all([
    admin.loadPendingRestore(),
    admin.loadBackups(),
    admin.loadDatabases(),
    admin.loadAccounts(),
    // Why the last staged restore was refused, if it was.
    admin.loadStatus(true),
  ]);
});
</script>

<template>
  <section data-admin-section="backup" class="flex min-w-0 flex-col gap-3">
    <div
      data-backup-pending
      class="flex min-w-0 flex-col gap-2 rounded-md border border-default bg-elevated p-3"
      role="status"
      aria-live="polite"
    >
      <div class="flex flex-wrap items-center gap-2">
        <strong class="text-sm text-highlighted">Pending restore</strong>
        <UBadge
          data-backup-pending-state
          :label="pendingStage === 'staged' ? 'staged' : 'none'"
          :color="pendingStage === 'staged' ? 'warning' : 'neutral'"
          variant="subtle"
          size="sm"
        />
      </div>
      <p data-backup-pending-status class="text-sm text-default">
        {{ describeRestoreStatus(admin.pendingRestore) }}
      </p>
      <UAlert
        v-if="admin.status?.restore_error"
        data-backup-restore-error
        color="error"
        variant="subtle"
        title="The last restore was refused; the server kept its data"
        :description="admin.status.restore_error"
        role="alert"
      />
      <div class="flex flex-wrap items-center gap-2">
        <UButton
          v-if="pendingStage === 'staged'"
          class="touch-target touch-square"
          data-backup-pending-apply
          type="button"
          label="Apply now"
          size="xs"
          color="warning"
          :loading="applying"
          :disabled="applying || cancelling"
          @click="applyConfirm = true"
        />
        <UButton
          class="touch-target touch-square"
          data-backup-pending-refresh
          type="button"
          label="Refresh restore status"
          size="xs"
          color="neutral"
          variant="outline"
          :loading="admin.pendingRestoreLoading"
          :disabled="admin.pendingRestoreLoading"
          @click="refreshPendingRestore"
        />
        <UButton
          v-if="pendingStage === 'staged'"
          class="touch-target touch-square"
          data-backup-pending-cancel
          type="button"
          label="Cancel restore"
          size="xs"
          color="warning"
          variant="outline"
          :loading="cancelling"
          :disabled="cancelling"
          @click="cancelRestore"
        />
        <span v-if="pendingStage === 'staged'" class="text-xs text-muted">
          Applying reloads the server and signs everyone out.
        </span>
      </div>
      <UAlert
        v-if="actionError && actionErrorAt === 'restore'"
        data-backup-action-error
        color="error"
        variant="subtle"
        :title="actionError"
        role="alert"
      />
      <UAlert
        v-if="admin.pendingRestoreError"
        data-backup-pending-error
        color="error"
        variant="subtle"
        :title="admin.pendingRestoreError.message"
        role="alert"
      >
        <template #actions>
          <UButton
            class="touch-target touch-square"
            data-backup-pending-retry
            type="button"
            label="Retry"
            size="xs"
            color="neutral"
            variant="outline"
            :loading="admin.pendingRestoreLoading"
            @click="refreshPendingRestore"
          />
        </template>
      </UAlert>
    </div>

    <div class="flex min-w-0 flex-col gap-3 rounded-md border border-default p-3">
      <div class="flex flex-wrap items-center gap-2">
        <h3 class="text-sm font-semibold text-highlighted">Backups</h3>
        <UBadge
          data-backup-count
          :label="backupCountLabel"
          color="neutral"
          variant="subtle"
          size="sm"
        />
        <div class="ml-auto flex flex-wrap items-center gap-2">
          <UButton
            class="touch-target touch-square"
            data-backup-create
            type="button"
            label="Create backup"
            size="sm"
            :loading="creating"
            :disabled="creating"
            @click="createBackup"
          />
          <UButton
            class="touch-target touch-square"
            data-backup-refresh
            type="button"
            label="Refresh"
            size="sm"
            color="neutral"
            variant="outline"
            :loading="admin.backupsLoading"
            :disabled="admin.backupsLoading"
            @click="reloadAll"
          />
        </div>
      </div>
      <span class="text-xs text-muted">
        Makes a backup of all databases on the server.
      </span>

      <UAlert
        v-if="actionError && actionErrorAt === 'backups'"
        data-backup-action-error
        color="error"
        variant="subtle"
        :title="actionError"
        role="alert"
      />
      <UAlert
        v-if="admin.backupsError"
        data-backup-error
        color="error"
        variant="subtle"
        :title="admin.backupsError.message"
        role="alert"
      >
        <template #actions>
          <UButton
            class="touch-target touch-square"
            data-backup-retry
            type="button"
            label="Retry"
            size="xs"
            color="neutral"
            variant="outline"
            :loading="admin.backupsLoading"
            @click="reloadAll"
          />
        </template>
      </UAlert>

      <div
        v-if="loadingList"
        data-backup-loading
        class="flex flex-col gap-2"
        aria-busy="true"
        aria-live="polite"
      >
        <USkeleton class="h-12 w-full" />
        <USkeleton class="h-12 w-full" />
      </div>
      <p
        v-else-if="!admin.backupsError && backups.length === 0"
        data-backup-empty
        class="text-sm text-muted"
      >
        No backups yet. Create one before risky changes.
      </p>
      <ul
        v-if="backups.length > 0"
        data-backup-list
        class="flex min-w-0 flex-col gap-2"
      >
        <li
          v-for="item in backups"
          :key="item.name"
          data-backup-row
          :data-backup-name="item.name"
          class="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-default bg-elevated p-2"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-1">
            <div class="flex min-w-0 flex-wrap items-center gap-1">
              <strong class="break-words text-sm text-highlighted">{{ item.name }}</strong>
              <UBadge
                v-if="isPendingRestoreSource(admin.pendingRestore, item.name)"
                data-backup-staged-tag
                label="staged for restore"
                color="warning"
                variant="subtle"
                size="sm"
              />
            </div>
            <span data-backup-meta class="break-words text-xs text-muted">
              {{ backupMetaLabel(item) }}
            </span>
          </div>
          <div class="flex flex-wrap items-center gap-1">
            <UButton
              class="touch-target touch-square"
              data-backup-details
              type="button"
              label="Details"
              size="xs"
              color="neutral"
              variant="ghost"
              @click="openDetails(item)"
            />
            <UButton
              class="touch-target touch-square"
              data-backup-restore
              type="button"
              label="Stage restore"
              size="xs"
              color="warning"
              variant="outline"
              :loading="stagingBusy && stageTarget?.name === item.name"
              :disabled="stagingBusy || deletingBusy"
              @click="openStageConfirm(item)"
            />
            <UButton
              class="touch-target touch-square"
              data-backup-delete
              type="button"
              label="Delete"
              size="xs"
              color="error"
              variant="ghost"
              :loading="deletingBusy && deleteTarget?.name === item.name"
              :disabled="deletingBusy || stagingBusy"
              @click="openDeleteConfirm(item)"
            />
          </div>
        </li>
      </ul>
    </div>

    <div data-backup-databases class="flex min-w-0 flex-col gap-2 rounded-md border border-default p-3">
      <div class="flex flex-wrap items-center gap-2">
        <h3 class="text-sm font-semibold text-highlighted">Databases</h3>
        <span v-if="admin.databases" class="text-xs text-muted">
          {{ formatBytes(admin.databases.bytes) }} in total
        </span>
        <UBadge
          v-if="admin.databases?.integrity"
          data-backup-integrity
          :label="`integrity: ${admin.databases.integrity}`"
          :color="admin.databases.integrity === 'ok' ? 'success' : 'error'"
          variant="subtle"
          size="sm"
        />
        <UButton
          class="ml-auto touch-target"
          data-backup-check
          type="button"
          label="Check integrity"
          size="sm"
          color="neutral"
          variant="outline"
          :loading="admin.databasesLoading"
          :disabled="admin.databasesLoading"
          @click="admin.loadDatabases(true)"
        />
      </div>
      <UAlert
        v-if="admin.databasesError"
        color="error"
        variant="subtle"
        :title="admin.databasesError.message"
        role="alert"
      />
      <ul v-if="admin.databases" class="flex min-w-0 flex-col gap-1">
        <li
          v-for="db in admin.databases.databases"
          :key="`${db.tier}:${db.account_id ?? ''}:${db.path}`"
          data-backup-database
          class="flex min-w-0 flex-wrap items-baseline gap-x-3 text-xs"
        >
          <span class="break-all text-highlighted" :title="db.path">
            {{ db.account_id ? accountName(admin.accounts, db.account_id) : db.path }}
          </span>
          <span class="text-muted">{{ db.tier }}</span>
          <span class="text-muted">{{ formatBytes(db.bytes) }}</span>
          <span v-if="db.wal_bytes > 0" class="text-muted">
            {{ formatBytes(db.wal_bytes) }} write log
          </span>
          <span v-for="problem in db.problems ?? []" :key="problem" class="text-error">
            {{ problem }}
          </span>
        </li>
      </ul>
    </div>

    <ConfirmDialog
      :open="applyConfirm"
      title="Apply restore now"
      message="The server reloads with the staged backup and everyone signs in again. Running replies stop."
      confirm-label="Apply now"
      destructive
      :busy="applying"
      @update:open="(open: boolean) => { if (!open) applyConfirm = false; }"
      @confirm="applyRestore"
      @cancel="applyConfirm = false"
    />

    <DialogContainer
      mode="modal"
      informational
      :open="detailsOpen"
      :title="detailsTitle"
      :closable="!detailLoading"
      :dismissible="!detailLoading"
      @update:open="onDetailsOpen"
    >
      <template #body>
        <div data-backup-details-dialog class="flex flex-col gap-3 p-3">
          <div
            v-if="detailLoading"
            data-backup-details-loading
            class="flex flex-col gap-2"
            aria-busy="true"
            aria-live="polite"
          >
            <USkeleton class="h-4 w-3/5" />
            <USkeleton class="h-24 w-full" />
          </div>
          <UAlert
            v-else-if="detailError"
            data-backup-details-error
            color="error"
            variant="subtle"
            :title="detailError"
            role="alert"
          >
            <template #actions>
              <UButton
                class="touch-target touch-square"
                data-backup-details-retry
                type="button"
                label="Retry"
                size="xs"
                color="neutral"
                variant="outline"
                @click="retryDetails"
              />
            </template>
          </UAlert>
          <div
            v-else-if="detailsData"
            data-backup-details-content
            class="flex min-w-0 flex-col gap-3"
          >
            <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
              <dt class="text-muted">Name</dt>
              <dd class="break-words">{{ detailsData.backup.name }}</dd>
              <dt class="text-muted">Size</dt>
              <dd>{{ formatBytes(detailsData.backup.bytes) }}</dd>
              <dt class="text-muted">Files</dt>
              <dd>{{ detailsData.backup.files }}</dd>
              <dt class="text-muted">Created</dt>
              <dd>{{ timestampLabel(detailsData.backup.created_at) }}</dd>
              <dt class="text-muted">Manifest format</dt>
              <dd>
                {{ detailsData.manifest.format }} v{{ detailsData.manifest.version }}
              </dd>
              <dt class="text-muted">App version</dt>
              <dd>{{ detailsData.manifest.app_version ?? 'n/a' }}</dd>
            </dl>
            <div
              v-if="manifestRows.length > 0"
              data-backup-manifest-files
              class="flex min-w-0 flex-col gap-1"
            >
              <strong class="text-xs font-semibold text-muted">Manifest files</strong>
              <UTable
                :data="manifestRows"
                :columns="manifestColumns"
                caption="Manifest files"
                class="min-w-0"
              />
            </div>
            <div class="flex min-w-0 flex-col gap-1">
              <label for="backup-manifest-json" class="text-xs text-muted">
                Manifest (read-only)
              </label>
              <UTextarea
                id="backup-manifest-json"
                data-backup-manifest-json
                :model-value="manifestJson"
                :rows="6"
                readonly
                spellcheck="false"
                class="w-full font-mono text-xs"
              />
            </div>
          </div>
          <p v-else class="text-sm text-muted">
            No backup details loaded for {{ detailsTarget ?? 'this backup' }}.
          </p>
        </div>
      </template>
      <template #footer>
        <div class="flex flex-wrap justify-end gap-2 border-t border-default p-2">
          <UButton
            class="touch-target touch-square"
            data-backup-details-close
            type="button"
            label="Close"
            color="neutral"
            variant="ghost"
            :disabled="detailLoading"
            @click="closeDetails"
          />
        </div>
      </template>
    </DialogContainer>

    <ConfirmDialog
      :open="stageTarget !== null"
      title="Stage restore"
      :message="stageMessage"
      confirm-label="Stage restore"
      cancel-label="Cancel"
      destructive
      :busy="stagingBusy"
      :error="stageError"
      @update:open="onStageOpen"
      @confirm="confirmStage"
      @cancel="cancelStage"
    />

    <ConfirmDialog
      :open="deleteTarget !== null"
      title="Delete backup"
      :message="deleteMessage"
      confirm-label="Delete backup"
      cancel-label="Cancel"
      destructive
      :busy="deletingBusy"
      :error="deleteError"
      @update:open="onDeleteOpen"
      @confirm="confirmDelete"
      @cancel="cancelDelete"
    />
  </section>
</template>
