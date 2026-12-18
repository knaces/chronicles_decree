<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import {
  Button,
  Card,
  Column,
  DataTable,
  Dialog,
  InputText,
  Password,
  Select,
  Skeleton,
} from 'openvue';
import { useSettingsStore } from '@/stores';
import type { SecretDTO } from '@/contracts/wire.generated';
import type { UiError } from '@/stores';
import { formatDateTime } from '@/composables/format';
import { useConfirmAction } from '@/composables/useConfirmAction';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';
import {
  buildSecretPut,
  createSecretDraft,
  validateSecretDraft,
} from '@/components/settings/connection-helpers';
import type { SecretDraft } from '@/components/settings/connection-helpers';

// Secrets tab: contained metadata table with search/sort/virtual scrolling,
// row expansion for created/updated metadata, and create/edit dialogs. Secret
// values are write-only and are never prefilled from the server.

interface SecretRow {
  id: string;
  name: string;
  account: string;
  created_at: number;
  updated_at: number;
  created: string;
  updated: string;
  revision: number;
  secret: SecretDTO;
}

const SORT_OPTIONS = [
  { label: 'Name', value: 'name' },
  { label: 'Account', value: 'account' },
  { label: 'Updated', value: 'updated' },
  { label: 'Created', value: 'created' },
  { label: 'Default order', value: '' },
];

const VIRTUAL_THRESHOLD = 60;

const settings = useSettingsStore();
const confirmAction = useConfirmAction();

const search = ref('');
const sortField = ref('name');
const sortOrder = ref(1);
const expandedRows = ref<Record<string, boolean>>({});
const refreshing = ref(false);
const panelError = ref<UiError | null>(null);
const deleting = ref(false);

const dialogOpen = ref(false);
const editingName = ref<string | null>(null);
const draft = reactive<SecretDraft>(createSecretDraft());
const attempted = ref(false);
const saving = ref(false);
const localError = ref<UiError | null>(null);

const loading = computed(() => !settings.loaded && settings.loading);
const isCreate = computed(() => editingName.value === null);
const loadError = computed(() => settings.errorFor('secrets'));
const actionError = computed<UiError | null>(() => {
  if (localError.value) return localError.value;
  if (editingName.value) return settings.errorFor(`secret:${editingName.value}`);
  return null;
});

const issues = computed(() => validateSecretDraft(draft as SecretDraft, isCreate.value));
const issueMap = computed(() => {
  const map: Record<string, string> = {};
  for (const issue of issues.value) map[issue.path] = issue.message;
  return map;
});

const rows = computed<SecretRow[]>(() =>
  settings.secrets.map((secret) => ({
    id: secret.name,
    name: secret.name,
    account: secret.account,
    created_at: secret.created_at,
    updated_at: secret.updated_at,
    created: formatDateTime(secret.created_at) || 'n/a',
    updated: formatDateTime(secret.updated_at) || 'n/a',
    revision: secret.revision,
    secret,
  })),
);

const filteredRows = computed(() => {
  const term = search.value.trim().toLowerCase();
  if (term.length === 0) return rows.value;
  return rows.value.filter((row) =>
    `${row.name} ${row.account} ${row.id}`.toLowerCase().includes(term),
  );
});

const useVirtual = computed(
  () => filteredRows.value.length > VIRTUAL_THRESHOLD && Object.keys(expandedRows.value).length === 0,
);
const virtualOptions = computed(() => (useVirtual.value ? { itemSize: 46 } : undefined));

const currentSecret = computed(() =>
  editingName.value ? settings.secretByName(editingName.value) : undefined,
);

async function refresh(): Promise<void> {
  if (refreshing.value) return;
  refreshing.value = true;
  panelError.value = null;
  try {
    await settings.refreshSecrets();
  } finally {
    refreshing.value = false;
  }
}

function onExpandedRows(value: Record<string, boolean> | unknown[] | null | undefined): void {
  expandedRows.value = !value || Array.isArray(value) ? {} : value;
}

function onRowClick(event: { data?: unknown }): void {
  const row = event.data as SecretRow | undefined;
  if (row?.id) openEdit(row.id);
}

function resetDraft(): void {
  editingName.value = null;
  attempted.value = false;
  localError.value = null;
  Object.assign(draft, createSecretDraft());
}

function openCreate(): void {
  panelError.value = null;
  settings.clearError('secrets');
  resetDraft();
  dialogOpen.value = true;
}

function openEdit(name: string): void {
  const secret = settings.secretByName(name);
  if (!secret) return;
  panelError.value = null;
  settings.clearError(`secret:${secret.name}`);
  editingName.value = secret.name;
  attempted.value = false;
  localError.value = null;
  Object.assign(draft, createSecretDraft(secret));
  dialogOpen.value = true;
}

function closeDialog(): void {
  if (saving.value) return;
  dialogOpen.value = false;
  resetDraft();
}

async function save(): Promise<void> {
  attempted.value = true;
  if (issues.value.length > 0 || saving.value) return;
  saving.value = true;
  localError.value = null;
  try {
    // The server keys secrets by name; name is immutable while editing.
    const name = isCreate.value ? draft.name.trim() : (editingName.value as string);
    const saved = await settings.putSecret(name, buildSecretPut(draft as SecretDraft));
    if (saved) {
      dialogOpen.value = false;
      resetDraft();
    } else {
      localError.value =
        settings.errorFor(`secret:${name}`) ??
        settings.errorFor('secrets') ?? {
          message: 'Could not save this secret',
          code: 'error',
        };
    }
  } finally {
    saving.value = false;
  }
}

function confirmDelete(secret: SecretDTO): void {
  confirmAction({
    header: 'Delete secret',
    message: `Delete secret "${secret.name}"? APIs that reference it lose their stored credential reference; the secret value cannot be recovered.`,
    acceptLabel: 'Delete secret',
    destructive: true,
    accept: async () => {
      if (deleting.value) return;
      deleting.value = true;
      panelError.value = null;
      localError.value = null;
      try {
        const ok = await settings.deleteSecret(secret.name);
        if (ok) {
          if (editingName.value === secret.name) {
            dialogOpen.value = false;
            resetDraft();
          }
        } else {
          const error = settings.errorFor(`secret:${secret.name}`) ?? {
            message: 'Secret is referenced by one or more APIs; remove the reference first.',
            code: 'conflict',
          };
          if (dialogOpen.value && editingName.value === secret.name) localError.value = error;
          else panelError.value = error;
        }
      } finally {
        deleting.value = false;
      }
    },
  });
}
</script>

<template>
  <Card class="conn-card">
    <template #content>
      <div class="u-col u-gap-3">
        <div class="conn-toolbar u-flex u-gap-2" role="toolbar" aria-label="Secrets toolbar">
          <InputText
            v-model="search"
            size="small"
            placeholder="Search secrets by name or account"
            aria-label="Search secrets"
            style="flex: 1 1 14rem; min-width: 10rem"
          />
          <div class="toolbar-select">
            <Select
              input-id="secrets-sort"
              :model-value="sortField"
              :options="SORT_OPTIONS"
              option-label="label"
              option-value="value"
              aria-label="Sort secrets"
              style="width: 100%"
              @update:model-value="(value: string | null | undefined) => { sortField = value ?? ''; sortOrder = 1; }"
            />
          </div>
          <span class="u-grow"></span>
          <Button
            label="Refresh"
            size="small"
            severity="secondary"
            outlined
            :loading="refreshing"
            :disabled="refreshing"
            @click="refresh"
          />
          <Button label="New secret" size="small" @click="openCreate" />
        </div>

        <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
          <small class="u-muted">
            Secret values are write-only and never shown after saving; only metadata is listed.
            Click a row to edit or use the expander for timestamps.
          </small>
        </div>

        <ErrorAlert :error="panelError" />
        <ErrorAlert :error="loadError" retry-label="Retry" @retry="refresh" />

        <div
          v-if="loading"
          class="u-col u-gap-2"
          aria-busy="true"
          aria-label="Loading secrets"
        >
          <Skeleton width="100%" height="3rem" border-radius="6px" />
          <Skeleton width="100%" height="3rem" border-radius="6px" />
        </div>

        <div v-else-if="rows.length === 0" class="u-muted">
          No secrets yet. Create one to reference from an API endpoint.
        </div>
        <div v-else-if="filteredRows.length === 0" class="u-muted">
          No secrets match the current search.
        </div>
        <DataTable
          v-else
          :value="filteredRows"
          data-key="id"
          size="small"
          striped-rows
          sort-mode="single"
          removable-sort
          :sort-field="sortField"
          :sort-order="sortOrder"
          :expanded-rows="expandedRows"
          :scrollable="useVirtual"
          :scroll-height="useVirtual ? 'min(60vh, 32rem)' : undefined"
          :virtual-scroller-options="virtualOptions"
          :pt="{ table: { style: 'min-width: 34rem' } }"
          @update:sort-field="(value: string | null) => { sortField = value ?? ''; }"
          @update:sort-order="(value: number | undefined) => { sortOrder = value ?? 1; }"
          @update:expanded-rows="onExpandedRows"
          @row-click="onRowClick"
        >
          <Column expander style="width: 3rem" />
          <Column field="name" header="Name" sortable />
          <Column field="account" header="Account" sortable>
            <template #body="{ data }">
              <span>{{ data.account || 'no account' }}</span>
            </template>
          </Column>
          <Column field="updated" header="Updated" sortable />
          <Column header="Actions" style="width: 12rem">
            <template #body="{ data }">
              <div class="u-flex u-gap-1" style="flex-wrap: wrap" @click.stop>
                <Button
                  label="Edit"
                  size="small"
                  severity="secondary"
                  text
                  :aria-label="`Edit secret ${data.name}`"
                  @click.stop="openEdit(data.id)"
                />
                <Button
                  label="Delete"
                  size="small"
                  severity="danger"
                  text
                  :loading="deleting"
                  :aria-label="`Delete secret ${data.name}`"
                  @click.stop="confirmDelete(data.secret as SecretDTO)"
                />
              </div>
            </template>
          </Column>
          <template #expansion="{ data }">
            <dl class="detail-dl">
              <dt>Name</dt>
              <dd>{{ data.name }}</dd>
              <dt>Account</dt>
              <dd>{{ data.account || 'no account' }}</dd>
              <dt>Created</dt>
              <dd>{{ data.created }}</dd>
              <dt>Updated</dt>
              <dd>{{ data.updated }}</dd>
              <dt>Revision</dt>
              <dd>{{ data.revision }}</dd>
              <dt>Value</dt>
              <dd class="u-muted">
                Write-only; the server never returns the stored value. Saving in Edit replaces it.
              </dd>
            </dl>
          </template>
        </DataTable>
      </div>
    </template>
  </Card>

  <Dialog
    :visible="dialogOpen"
    modal
    :header="isCreate ? 'New secret' : `Edit secret: ${draft.name || 'Untitled'}`"
    :style="{ width: 'min(32rem, 94vw)' }"
    @update:visible="(value: boolean) => { if (!value) closeDialog(); }"
  >
    <div class="u-col u-gap-3">
      <ErrorAlert :error="actionError" />
      <div class="u-col u-gap-1">
        <label for="secret-dialog-name">Name <span aria-hidden="true">*</span></label>
        <InputText
          id="secret-dialog-name"
          v-model="draft.name"
          :readonly="!isCreate"
          :disabled="!isCreate"
          :invalid="attempted && Boolean(issueMap.name)"
          :aria-invalid="attempted && Boolean(issueMap.name)"
          style="width: 100%"
        />
        <small v-if="!isCreate" class="u-muted">
          Secret names are immutable; create a new secret to rename.
        </small>
        <small v-if="attempted && issueMap.name" class="field-error" role="alert">
          {{ issueMap.name }}
        </small>
      </div>
      <div class="u-col u-gap-1">
        <label for="secret-dialog-account">Account</label>
        <InputText id="secret-dialog-account" v-model="draft.account" style="width: 100%" />
      </div>
      <div class="u-col u-gap-1">
        <label for="secret-dialog-value">Secret value <span aria-hidden="true">*</span></label>
        <Password
          input-id="secret-dialog-value"
          :model-value="draft.value"
          :feedback="false"
          toggle-mask
          :placeholder="isCreate ? 'Paste the secret value' : 'Enter the replacement secret value'"
          :invalid="attempted && Boolean(issueMap.value)"
          style="width: 100%"
          @update:model-value="(value: string | null | undefined) => { draft.value = value ?? ''; }"
        />
        <small class="u-muted">
          {{
            isCreate
              ? 'Write-only. The value is never displayed after saving.'
              : 'Write-only. The current value is never displayed; saving replaces the stored value.'
          }}
        </small>
        <small v-if="attempted && issueMap.value" class="field-error" role="alert">
          {{ issueMap.value }}
        </small>
      </div>
    </div>
    <template #footer>
      <div class="dialog-footer u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
        <Button
          v-if="!isCreate && currentSecret"
          label="Delete"
          size="small"
          severity="danger"
          outlined
          :loading="deleting"
          :disabled="deleting || saving"
          @click="confirmDelete(currentSecret as SecretDTO)"
        />
        <span class="u-grow"></span>
        <Button
          label="Cancel"
          severity="secondary"
          text
          :disabled="saving"
          @click="closeDialog"
        />
        <Button
          :label="isCreate ? 'Create secret' : 'Save secret'"
          :loading="saving"
          :disabled="saving"
          @click="save"
        />
      </div>
    </template>
  </Dialog>
</template>

<style scoped>
.conn-card {
  min-width: 0;
}
.conn-toolbar {
  align-items: center;
  flex-wrap: wrap;
}
.toolbar-select {
  flex: 0 1 10rem;
  min-width: 8rem;
}
.detail-dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.2rem 0.75rem;
  margin: 0;
  font-size: 0.84rem;
}
.detail-dl dt {
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.detail-dl dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.field-error {
  color: var(--p-message-error-color, #dc2626);
  font-size: 0.8rem;
}
</style>
