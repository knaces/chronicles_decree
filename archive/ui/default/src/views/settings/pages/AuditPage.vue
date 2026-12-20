<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { Button, Card, Column, DataTable, InputText, Message } from 'openvue';
import { useSettingsStore } from '@/stores';
import type { AdminAuditEvent } from '@/contracts/wire.generated';
import { formatDateTime } from '@/composables/format';
import { formatJsonText } from '@/components/settings/settings-helpers';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';
import SettingsEditorShell from '@/components/settings/SettingsEditorShell.vue';

// Admin audit page: read-only audit event list from GET /admin/audit
// (newest first; optional account_id and limit query filters). Refresh reloads
// through the settings store; no mutation actions exist on this page.

const settings = useSettingsStore();

const accountFilter = ref('');
const limitText = ref('');
const localError = ref<string | null>(null);
const loading = ref(false);
const loadedOnce = ref(false);

const events = computed<AdminAuditEvent[]>(() => settings.auditEvents);
const auditError = computed(() => settings.errorFor('audit'));
const isEmpty = computed(
  () => loadedOnce.value && !loading.value && events.value.length === 0 && !auditError.value,
);

const rows = computed(() =>
  events.value.map((event) => ({
    id: event.id,
    account_id: event.account_id,
    event: event.event,
    created_at: event.created_at,
    created: formatDateTime(event.created_at) || 'n/a',
    detail: formatJsonText(event.detail),
  })),
);

function parseLimit(): { ok: true; value: number | undefined } | { ok: false; error: string } {
  const trimmed = limitText.value.trim();
  if (trimmed.length === 0) return { ok: true, value: undefined };
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value <= 0) {
    return { ok: false, error: 'Limit must be a positive whole number' };
  }
  return { ok: true, value };
}

async function refresh(): Promise<void> {
  const parsed = parseLimit();
  if (!parsed.ok) {
    localError.value = parsed.error;
    return;
  }
  localError.value = null;
  loading.value = true;
  try {
    const query: { account_id?: string; limit?: number } = {};
    const account = accountFilter.value.trim();
    if (account.length > 0) query.account_id = account;
    if (parsed.value !== undefined) query.limit = parsed.value;
    await settings.refreshAudit(Object.keys(query).length > 0 ? query : undefined);
  } finally {
    loading.value = false;
    loadedOnce.value = true;
  }
}

onMounted(() => {
  void refresh();
});
</script>

<template>
  <SettingsEditorShell :dirty="false" hide-footer>
    <ErrorAlert
      :error="localError ? { message: localError, code: 'validation' } : null"
      title="Audit filter error"
    />
    <ErrorAlert :error="auditError" title="Audit error" retry-label="Refresh" @retry="refresh" />

    <Card>
      <template #title>Audit events</template>
      <template #content>
        <div class="u-col u-gap-3">
          <div class="u-flex u-gap-2" style="align-items: flex-end; flex-wrap: wrap">
            <div class="u-col u-gap-1" style="flex: 1 1 12rem; min-width: 10rem">
              <label for="audit-account-filter">Account id (optional)</label>
              <InputText
                id="audit-account-filter"
                v-model="accountFilter"
                size="small"
                placeholder="Filter by account id"
                style="width: 100%"
              />
            </div>
            <div class="u-col u-gap-1" style="flex: 0 1 8rem; min-width: 6rem">
              <label for="audit-limit">Limit (optional)</label>
              <InputText
                id="audit-limit"
                v-model="limitText"
                size="small"
                type="number"
                min="1"
                step="1"
                placeholder="e.g. 100"
                style="width: 100%"
              />
            </div>
            <Button
              label="Refresh"
              size="small"
              :loading="loading"
              :disabled="loading"
              @click="refresh"
            />
          </div>
          <span class="u-muted" style="font-size: 0.8rem">
            Events are listed newest first by the server; filters map to the audit route query
            (account_id, limit). This page is read-only.
          </span>

          <Message v-if="isEmpty" severity="info" :closable="false">
            No audit events returned for the current filters.
          </Message>

          <DataTable
            v-if="!isEmpty"
            :value="rows"
            data-key="id"
            size="small"
            :loading="loading"
            :pt="{ table: { style: 'min-width: 36rem' } }"
          >
            <Column field="created" header="Created" sortable style="width: 12rem" />
            <Column field="event" header="Event" sortable style="width: 12rem" />
            <Column field="account_id" header="Account" style="width: 10rem">
              <template #body="{ data }">
                <code>{{ data.account_id || 'system' }}</code>
              </template>
            </Column>
            <Column header="Detail">
              <template #body="{ data }">
                <pre class="audit-detail">{{ data.detail }}</pre>
              </template>
            </Column>
          </DataTable>
        </div>
      </template>
    </Card>
  </SettingsEditorShell>
</template>

<style scoped>
.audit-detail {
  margin: 0;
  font-size: 0.74rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 8rem;
  overflow-y: auto;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
</style>
