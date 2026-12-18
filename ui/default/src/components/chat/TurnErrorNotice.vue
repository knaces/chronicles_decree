<script setup lang="ts">
import { computed } from 'vue';
import { Button, Message, useToast } from 'openvue';
import { ExclamationTriangleIcon, RefreshIcon, TimesIcon } from '@/design';
import { useChatStore } from '@/stores';

// Inline, non-persisted turn error notices: job failures (human message,
// copyable request id, refresh/dismiss) and 409 busy ("generation in progress")
// plus other guarded-action errors. Nothing here is written to chat rows.

const chat = useChatStore();
const toast = useToast();

const jobError = computed(() => chat.jobErrorNotice);

const busyError = computed(() => {
  const err = chat.actionError;
  if (!err) return null;
  if (err.code === 'busy' || err.status === 409) return err;
  return null;
});

const actionError = computed(() => {
  const err = chat.actionError;
  if (!err) return null;
  if (err.code === 'busy' || err.status === 409) return null;
  return err;
});

async function copyRequestId(requestId: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(requestId);
    toast.add({ severity: 'success', summary: 'Request id copied', life: 2000 });
  } catch {
    toast.add({ severity: 'error', summary: 'Copy failed', detail: requestId, life: 4000 });
  }
}

function refresh(): void {
  void chat.resyncChat();
}

function dismissJobError(): void {
  chat.dismissJobError();
}

function dismissActionError(): void {
  chat.clearActionError();
}

const failedRows = computed(() => chat.failedActionRows);

async function retryFailed(seq: number | undefined): Promise<void> {
  if (seq === undefined) return;
  const ok = await chat.retryFailedAction(seq);
  if (!ok) {
    toast.add({
      severity: 'error',
      summary: 'Could not retry queued request',
      life: 4000,
    });
  }
}

async function discardFailed(seq: number | undefined): Promise<void> {
  if (seq === undefined) return;
  const ok = await chat.discardFailedAction(seq);
  if (!ok) {
    toast.add({
      severity: 'error',
      summary: 'Could not discard failed request',
      life: 4000,
    });
  }
}
</script>

<template>
  <div class="turn-errors u-col u-gap-2" aria-live="polite">
    <Message v-if="busyError" severity="warn" :closable="false" role="alert">
      <div class="u-flex u-gap-2" style="align-items: flex-start">
        <ExclamationTriangleIcon width="16" height="16" aria-hidden="true" class="turn-error__icon" />
        <div class="u-col u-gap-1 u-grow">
          <strong>Generation in progress</strong>
          <span class="turn-error__detail">
            Another generation is active for this chat. Refresh to sync the latest state.
          </span>
        </div>
        <div class="u-flex u-gap-1 turn-error__actions">
          <Button size="small" text label="Refresh" :loading="chat.resyncing" @click="refresh">
            <template #icon>
              <RefreshIcon width="14" height="14" aria-hidden="true" />
            </template>
          </Button>
          <Button
            size="small"
            text
            aria-label="Dismiss generation in progress notice"
            v-tooltip.top="'Dismiss'"
            @click="dismissActionError"
          >
            <TimesIcon width="14" height="14" aria-hidden="true" />
          </Button>
        </div>
      </div>
    </Message>

    <Message v-if="jobError" severity="error" :closable="false" role="alert">
      <div class="u-flex u-gap-2" style="align-items: flex-start">
        <ExclamationTriangleIcon width="16" height="16" aria-hidden="true" class="turn-error__icon" />
        <div class="u-col u-gap-1 u-grow">
          <strong>Generation failed</strong>
          <span class="turn-error__detail">{{ jobError.message }}</span>
          <span class="u-flex u-gap-2 turn-error__meta">
            <span v-if="jobError.code" class="u-muted">code: {{ jobError.code }}</span>
            <span v-if="jobError.retryAttempt > 1" class="u-muted">
              attempt: {{ jobError.retryAttempt }}
            </span>
            <span v-if="jobError.requestId" class="u-flex u-gap-1 turn-error__request">
              <span class="u-muted">request: <code>{{ jobError.requestId }}</code></span>
              <Button
                size="small"
                text
                aria-label="Copy request id"
                v-tooltip.top="'Copy request id'"
                @click="copyRequestId(jobError.requestId)"
              >
                Copy
              </Button>
            </span>
          </span>
          <ul v-if="jobError.attemptErrors.length > 0" class="turn-error__attempts">
            <li v-for="(entry, index) in jobError.attemptErrors" :key="index">
              {{ entry.stage }}<template v-if="entry.code"> ({{ entry.code }})</template>:
              {{ entry.message || 'attempt failed' }}
            </li>
          </ul>
        </div>
        <div class="u-flex u-gap-1 turn-error__actions">
          <Button size="small" text label="Refresh" :loading="chat.resyncing" @click="refresh">
            <template #icon>
              <RefreshIcon width="14" height="14" aria-hidden="true" />
            </template>
          </Button>
          <Button
            size="small"
            text
            label="Dismiss"
            aria-label="Dismiss generation error"
            @click="dismissJobError"
          >
            <template #icon>
              <TimesIcon width="14" height="14" aria-hidden="true" />
            </template>
          </Button>
        </div>
      </div>
    </Message>

    <Message
      v-for="row in failedRows"
      :key="row.seq ?? row.messageKey"
      severity="error"
      :closable="false"
      role="alert"
    >
      <div class="u-flex u-gap-2" style="align-items: flex-start">
        <ExclamationTriangleIcon width="16" height="16" aria-hidden="true" class="turn-error__icon" />
        <div class="u-col u-gap-1 u-grow">
          <strong>Pending {{ row.actionType ?? 'request' }} paused</strong>
          <span class="turn-error__detail">
            {{ row.error?.message ?? 'The request failed permanently; the queue is paused until retried or discarded.' }}
          </span>
          <span v-if="row.error?.code" class="u-muted" style="font-size: 0.78rem">
            code: {{ row.error.code }}
          </span>
        </div>
        <div class="u-flex u-gap-1 turn-error__actions">
          <Button size="small" label="Retry" @click="retryFailed(row.seq)" />
          <Button size="small" severity="secondary" outlined label="Discard" @click="discardFailed(row.seq)" />
        </div>
      </div>
    </Message>

    <Message v-if="actionError" severity="error" :closable="false" role="alert">
      <div class="u-flex u-gap-2" style="align-items: flex-start">
        <ExclamationTriangleIcon width="16" height="16" aria-hidden="true" class="turn-error__icon" />
        <div class="u-col u-gap-1 u-grow">
          <strong>Action failed</strong>
          <span class="turn-error__detail">{{ actionError.message }}</span>
          <span v-if="actionError.code || actionError.requestId" class="u-flex u-gap-2 turn-error__meta">
            <span v-if="actionError.code" class="u-muted">code: {{ actionError.code }}</span>
            <span v-if="actionError.requestId" class="u-flex u-gap-1 turn-error__request">
              <span class="u-muted">request: <code>{{ actionError.requestId }}</code></span>
              <Button
                size="small"
                text
                aria-label="Copy request id"
                v-tooltip.top="'Copy request id'"
                @click="copyRequestId(actionError.requestId)"
              >
                Copy
              </Button>
            </span>
          </span>
        </div>
        <div class="u-flex u-gap-1 turn-error__actions">
          <Button
            size="small"
            text
            aria-label="Dismiss action error"
            v-tooltip.top="'Dismiss'"
            @click="dismissActionError"
          >
            <TimesIcon width="14" height="14" aria-hidden="true" />
          </Button>
        </div>
      </div>
    </Message>
  </div>
</template>

<style scoped>
.turn-errors {
  padding: 0.25rem 0;
}
.turn-error__icon {
  flex: none;
  margin-top: 0.15rem;
  color: var(--p-message-error-color, #b91c1c);
}
.turn-error__detail {
  word-break: break-word;
}
.turn-error__meta {
  flex-wrap: wrap;
  font-size: 0.78rem;
  align-items: center;
}
.turn-error__request {
  align-items: center;
}
.turn-error__attempts {
  margin: 0;
  padding-left: 1.1rem;
  font-size: 0.78rem;
  overflow-wrap: anywhere;
}
.turn-error__actions {
  flex: none;
  align-items: center;
  flex-wrap: wrap;
}
</style>
