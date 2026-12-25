<script setup lang="ts">
// Admin Audit section: read-only newest-first event list from GET /admin/audit
// with optional account_id and non-negative whole-number limit filters (0 uses
// the server default). Refresh re-runs the normalized query through the admin
// store; no mutation actions exist.
import { computed, onMounted, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import UTable from '@nuxt/ui/components/Table.vue';
import type { TableColumn } from '@nuxt/ui/components/Table.vue';
import { useAdminStore } from '@/stores';
import {
  accountName,
  formatAuditDetail,
  normalizeAuditQuery,
  timestampLabel,
} from './admin-core';

interface AuditRow {
  id: string;
  created: string;
  event: string;
  account_id: string;
  detail: string;
}

const admin = useAdminStore();

const accountFilter = ref('');
const limitText = ref('');
const localError = ref<string | null>(null);
const requested = ref(false);

const rows = computed<AuditRow[]>(() =>
  admin.auditEvents.map((event) => ({
    id: event.id,
    created: timestampLabel(event.created_at),
    event: event.event,
    account_id: event.account_id ? accountName(admin.accounts, event.account_id) : 'system',
    detail: formatAuditDetail(event.detail),
  })),
);

const columns: TableColumn<AuditRow>[] = [
  { id: 'created', accessorKey: 'created', header: 'Created' },
  { id: 'event', accessorKey: 'event', header: 'Event' },
  { id: 'account', accessorKey: 'account_id', header: 'Account' },
  { id: 'detail', accessorKey: 'detail', header: 'Detail' },
];

const isEmpty = computed(
  () =>
    requested.value &&
    !admin.auditLoading &&
    admin.auditEvents.length === 0 &&
    !admin.auditError,
);
const loadingEmpty = computed(() => admin.auditLoading && admin.auditEvents.length === 0);

function onAccountInput(value: unknown): void {
  accountFilter.value = value === null || value === undefined ? '' : String(value);
  if (localError.value) localError.value = null;
}

function onLimitInput(value: unknown): void {
  limitText.value = value === null || value === undefined ? '' : String(value);
  if (localError.value) localError.value = null;
}

async function refresh(): Promise<void> {
  const outcome = normalizeAuditQuery({
    // A username stands for its account id.
    account_id:
      admin.accounts?.find((account) => account.username === accountFilter.value.trim())?.id ??
      accountFilter.value,
    limit: limitText.value,
  });
  if (!outcome.ok) {
    localError.value = outcome.error;
    return;
  }
  localError.value = null;
  try {
    await admin.loadAudit(outcome.params);
  } finally {
    requested.value = true;
  }
}

onMounted(() => {
  void admin.loadAccounts();
  void refresh();
});
</script>

<template>
  <section data-admin-section="audit" class="flex min-w-0 flex-col gap-3">
    <UAlert
      v-if="localError"
      data-audit-filter-error
      color="error"
      variant="subtle"
      title="Audit filter error"
      :description="localError"
      role="alert"
    />
    <UAlert
      v-if="admin.auditError"
      data-audit-error
      color="error"
      variant="subtle"
      :title="admin.auditError.message"
      role="alert"
    >
      <template #actions>
        <UButton
          class="min-h-11 min-w-11"
          data-audit-retry
          type="button"
          label="Retry"
          size="xs"
          color="neutral"
          variant="outline"
          :loading="admin.auditLoading"
          @click="refresh"
        />
      </template>
    </UAlert>

    <div class="flex min-w-0 flex-col gap-3 rounded-md border border-default p-3">
      <div class="flex flex-wrap items-center gap-2">
        <h3 class="text-sm font-semibold text-highlighted">Audit events</h3>
      </div>
      <div class="flex flex-wrap items-end gap-2">
        <UFormField
          label="Account id (optional)"
          name="audit-account-id"
          class="min-w-0 flex-1 basis-48"
        >
          <UInput
            data-audit-account
            :model-value="accountFilter"
            placeholder="Filter by account id"
            class="w-full"
            @update:model-value="onAccountInput"
          />
        </UFormField>
        <UFormField label="Limit (optional)" name="audit-limit" class="min-w-0 flex-1 basis-32">
          <UInput
            data-audit-limit
            :model-value="limitText"
            placeholder="e.g. 100"
            class="w-full"
            @update:model-value="onLimitInput"
          />
        </UFormField>
        <UButton
          class="min-h-11 min-w-11"
          data-audit-refresh
          type="button"
          label="Refresh"
          size="sm"
          :loading="admin.auditLoading"
          :disabled="admin.auditLoading"
          @click="refresh"
        />
      </div>
      <span class="text-xs text-muted">
        Events are listed newest first by the server; filters map to the audit route query
        (account_id, limit). Limit is a non-negative whole number; 0 uses the server default.
        This page is read-only.
      </span>

      <div
        v-if="loadingEmpty"
        data-audit-loading
        class="flex flex-col gap-2"
        aria-busy="true"
        aria-live="polite"
      >
        <USkeleton class="h-10 w-full" />
        <USkeleton class="h-10 w-full" />
      </div>
      <p v-else-if="isEmpty" data-audit-empty class="text-sm text-muted">
        No audit events returned for the current filters.
      </p>
      <div v-else-if="admin.auditEvents.length > 0" data-audit-table class="min-w-0">
        <UTable
          :data="rows"
          :columns="columns"
          caption="Audit events"
          class="min-w-0"
        >
          <template v-slot:account-cell="{ row }">
            <code data-audit-account-cell>{{ row.original.account_id }}</code>
          </template>
          <template v-slot:detail-cell="{ row }">
            <pre
              data-audit-detail
              class="m-0 min-w-0 whitespace-pre-wrap break-words font-mono text-xs text-toned"
            >{{ row.original.detail }}</pre>
          </template>
        </UTable>
      </div>
    </div>
  </section>
</template>
