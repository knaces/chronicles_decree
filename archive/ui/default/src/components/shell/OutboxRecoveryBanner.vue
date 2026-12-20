<script setup lang="ts">
// Fixed bottom-center recovery notice for failed UI-state outbox writes.
// Each failed row shows its label/detail/code; Retry gates step_up_required
// rows through the session step-up prompt before unblocking the outbox group.
import { computed, reactive } from 'vue';
import { Button, Message, useToast } from 'openvue';
import { useSessionStore, useUiStateStore } from '@/stores';
import { describeFailedUiWrite } from '@/stores/outbox-core';

interface RecoveryRow {
  seq?: number;
  messageKey: string;
  path?: string;
  error?: { code?: string; message?: string };
}

interface RecoveryItem {
  key: string;
  seq: number | null;
  label: string;
  detail: string;
  code: string;
  row: RecoveryRow;
}

const session = useSessionStore();
const ui = useUiStateStore();
const toast = useToast();
const busy = reactive<Record<number, boolean>>({});

const visible = computed(() => session.authenticated && ui.failedOutboxRows.length > 0);

const items = computed<RecoveryItem[]>(() =>
  (ui.failedOutboxRows as RecoveryRow[]).map((row, index) => {
    const described = describeFailedUiWrite(row);
    const seq = typeof row.seq === 'number' ? row.seq : null;
    return {
      key: seq !== null ? `seq:${seq}` : `${row.messageKey}:${index}`,
      seq,
      label: described.label,
      detail: described.detail,
      code: described.code,
      row,
    };
  }),
);

function isRowBusy(item: RecoveryItem): boolean {
  return item.seq !== null && busy[item.seq] === true;
}

function showError(summary: string, item: RecoveryItem): void {
  toast.add({
    severity: 'error',
    summary,
    detail: `Could not recover the failed write for ${item.label}. Try again.`,
    life: 4000,
  });
}

async function retryRow(item: RecoveryItem): Promise<void> {
  if (item.seq === null) return;
  const seq = item.seq;
  if (busy[seq]) return;
  busy[seq] = true;
  try {
    if (item.row.error?.code === 'step_up_required') {
      const verified = await session.requireStepUp();
      if (!verified) return;
    }
    let ok = false;
    try {
      ok = await ui.retryFailedWrite(seq);
    } catch {
      ok = false;
    }
    if (!ok) showError('Retry failed', item);
  } finally {
    busy[seq] = false;
  }
}

async function discardRow(item: RecoveryItem): Promise<void> {
  if (item.seq === null) return;
  const seq = item.seq;
  if (busy[seq]) return;
  busy[seq] = true;
  try {
    let ok = false;
    try {
      ok = await ui.discardFailedWrite(seq);
    } catch {
      ok = false;
    }
    if (!ok) showError('Discard failed', item);
  } finally {
    busy[seq] = false;
  }
}
</script>

<template>
  <div v-if="visible" class="outbox-recovery">
    <Message
      severity="error"
      :closable="false"
      role="alert"
      class="outbox-recovery__message"
    >
      <div class="u-col u-gap-2">
        <strong>Some saved preferences failed to sync</strong>
        <span class="outbox-recovery__intro">
          Writes to each affected area are paused until its failed write is retried or discarded.
        </span>
        <ul class="outbox-recovery__list">
          <li v-for="item in items" :key="item.key" class="outbox-recovery__row">
            <div class="u-col u-gap-1">
              <strong>{{ item.label }}</strong>
              <span class="outbox-recovery__detail">{{ item.detail }}</span>
              <code class="outbox-recovery__code">{{ item.code }}</code>
            </div>
            <div class="u-flex u-gap-2 outbox-recovery__actions">
              <Button
                size="small"
                severity="danger"
                outlined
                label="Retry"
                :aria-label="`Retry ${item.label}`"
                :loading="isRowBusy(item)"
                :disabled="item.seq === null || isRowBusy(item)"
                @click="retryRow(item)"
              />
              <Button
                size="small"
                severity="secondary"
                text
                label="Discard"
                :aria-label="`Discard ${item.label}`"
                :disabled="item.seq === null || isRowBusy(item)"
                @click="discardRow(item)"
              />
            </div>
          </li>
        </ul>
      </div>
    </Message>
  </div>
</template>

<style scoped>
.outbox-recovery {
  position: fixed;
  left: 50%;
  bottom: 1rem;
  transform: translateX(-50%);
  z-index: 2100;
  width: min(42rem, calc(100vw - 2rem));
  max-height: min(60vh, 32rem);
  overflow-y: auto;
}
.outbox-recovery__message {
  width: 100%;
}
.outbox-recovery__intro {
  font-size: 0.875rem;
}
.outbox-recovery__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
.outbox-recovery__row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
  padding: 0.5rem;
  border-radius: 6px;
  border: 1px solid var(--p-content-border-color);
  background: var(--p-content-background);
}
.outbox-recovery__detail {
  font-size: 0.875rem;
  color: var(--p-text-muted-color);
}
.outbox-recovery__code {
  font-size: 0.75rem;
  color: var(--p-text-muted-color);
}
.outbox-recovery__actions {
  flex: none;
}
</style>
