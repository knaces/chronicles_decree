<script setup lang="ts">
// Inline, non-persisted turn error notices: busy/409, job failures, paused
// pending-action rows, and other guarded-action errors, plus the note that a
// member asked to reply now said nothing. All feedback is inline
// or aria-live (no global toasts).
import { computed, onBeforeUnmount, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import GuideButton from '@/components/container/GuideButton.vue';
import ReportButton from '@/components/overlays/ReportButton.vue';
import { copyToClipboard } from '@/components/context/context-helpers';
import { icons } from '@/design/icons';
import { useChatStore } from '@/stores';
import { isBusyActionError } from '@/stores/chat-core';

const chat = useChatStore();

const jobError = computed(() =>
  chat.jobErrorNotice?.code === 'job_lost' ? null : chat.jobErrorNotice,
);
/** The server stopped in the middle of a reply: nothing is wrong with the chat. */
const lostReply = computed(() =>
  chat.jobErrorNotice?.code === 'job_lost' ? chat.jobErrorNotice : null,
);

const busyError = computed(() => {
  const err = chat.actionError;
  return err && isBusyActionError(err) ? err : null;
});

const actionError = computed(() => {
  const err = chat.actionError;
  return err && !isBusyActionError(err) ? err : null;
});

const silent = computed(() => chat.silentReplyNotice);
const silentText = computed(() =>
  silent.value
    ? `${new Intl.ListFormat('en').format(silent.value.names)} had nothing to say.`
    : '',
);

const failedRows = computed(() => chat.failedActionRows ?? []);

// --- Async send failure presentation -----------------------------------------

function isSendRow(row: { actionType?: string }): boolean {
  return row.actionType === 'send';
}

function sendStage(row: { written?: boolean }): 'pre-seal' | 'post-seal' {
  return row.written ? 'post-seal' : 'pre-seal';
}

function failedRowTitle(row: { actionType?: string; written?: boolean }): string {
  if (isSendRow(row)) {
    return sendStage(row) === 'post-seal' ? 'Message sent; response failed' : 'Message not sent';
  }
  return `Pending ${row.actionType ?? 'request'} paused`;
}

function failedRowFallback(row: { actionType?: string; written?: boolean }): string {
  if (isSendRow(row)) {
    return sendStage(row) === 'post-seal'
      ? 'The message was delivered, but the response failed. Repair the turn with its actions.'
      : 'The message could not be sent; your draft was restored.';
  }
  return 'The request failed permanently; the queue is paused until retried or discarded.';
}

/** True while the pre-seal attempt text is restored in the composer or restore chip. */
function sendDraftRestored(row: { actionType?: string; written?: boolean; payload?: unknown }): boolean {
  if (!isSendRow(row) || row.written) return false;
  const payload = row.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  const text = (payload as { text?: unknown }).text;
  if (typeof text !== 'string' || text.length === 0) return false;
  const draft = typeof chat.draftText === 'string' ? chat.draftText : '';
  if (draft === text) return true;
  const restore = chat.attemptRestore as { text?: unknown } | null | undefined;
  return typeof restore?.text === 'string' && restore.text === text;
}

function sendRequestId(row: { error?: unknown }): string {
  const error = row.error;
  if (!error || typeof error !== 'object') return '';
  const requestId = (error as { requestId?: unknown }).requestId;
  return typeof requestId === 'string' ? requestId : '';
}

// --- Clipboard request-id feedback -------------------------------------------

const copyFeedback = ref('');
let feedbackTimer: ReturnType<typeof setTimeout> | null = null;

async function copyRequestId(requestId: string): Promise<void> {
  copyFeedback.value = (await copyToClipboard(requestId)) ? 'Request id copied' : 'Copy failed';
  if (feedbackTimer !== null) clearTimeout(feedbackTimer);
  feedbackTimer = setTimeout(() => {
    copyFeedback.value = '';
    feedbackTimer = null;
  }, 2000);
}

// --- Store actions ------------------------------------------------------------

function refresh(): void {
  void chat.resyncChat();
}

function askAgain(): void {
  if (!silent.value) return;
  if (silent.value.rowId) void chat.swipeVariant(silent.value.rowId);
  else void chat.generateParty(silent.value.memberIds);
}

function dismissJobError(): void {
  chat.dismissJobError();
}

function dismissActionError(): void {
  chat.clearActionError();
}

const failedBusySeq = ref<number | null>(null);
const failedActionError = ref('');

async function retryFailed(seq: number | undefined): Promise<void> {
  if (seq === undefined || failedBusySeq.value !== null) return;
  failedBusySeq.value = seq;
  failedActionError.value = '';
  const ok = await chat.retryFailedAction(seq);
  failedBusySeq.value = null;
  if (!ok) failedActionError.value = 'Could not retry queued request';
}

async function discardFailed(seq: number | undefined): Promise<void> {
  if (seq === undefined || failedBusySeq.value !== null) return;
  failedBusySeq.value = seq;
  failedActionError.value = '';
  const ok = await chat.discardFailedAction(seq);
  failedBusySeq.value = null;
  if (!ok) failedActionError.value = 'Could not discard failed request';
}

onBeforeUnmount(() => {
  if (feedbackTimer !== null) {
    clearTimeout(feedbackTimer);
    feedbackTimer = null;
  }
});
</script>

<template>
  <div class="turn-errors flex flex-col gap-2" aria-live="polite">
    <UAlert
      v-if="busyError"
      color="warning"
      variant="subtle"
      title="Generation in progress"
      :icon="icons.warning"
      role="alert"
    >
      <template #description>
        Another generation is active for this chat. Refresh to sync the latest state.
      </template>
      <template #actions>
        <UButton
          :icon="icons.refreshCw"
          label="Refresh"
          size="xs"
          color="neutral"
          variant="ghost"
          :loading="chat.resyncing"
          @click="refresh"
        />
        <UButton
          label="Dismiss"
          aria-label="Dismiss generation in progress notice"
          size="xs"
          color="neutral"
          variant="ghost"
          @click="dismissActionError"
        />
      </template>
    </UAlert>

    <UAlert
      v-if="jobError"
      color="error"
      variant="subtle"
      title="Generation failed"
      :icon="icons.warning"
      role="alert"
    >
      <template #description>
        <div class="flex flex-col gap-1">
          <span class="break-words">{{ jobError.message }}</span>
          <div class="flex flex-wrap items-center gap-2 text-meta text-muted">
            <span v-if="jobError.code">code: {{ jobError.code }}</span>
            <span v-if="jobError.retryAttempt > 1">attempt: {{ jobError.retryAttempt }}</span>
            <span v-if="jobError.requestId" class="flex items-center gap-1">
              <span>request: <code class="font-mono">{{ jobError.requestId }}</code></span>
              <UButton
                :icon="icons.copy"
                label="Copy request id"
                aria-label="Copy request id"
                size="xs"
                color="neutral"
                variant="ghost"
                @click="copyRequestId(jobError.requestId ?? '')"
              />
            </span>
          </div>
          <ul
            v-if="jobError.attemptErrors.length > 0"
            class="list-disc pl-4 text-meta text-muted"
          >
            <li v-for="(entry, index) in jobError.attemptErrors" :key="index">
              {{ entry.stage }}<template v-if="entry.code"> ({{ entry.code }})</template>:
              {{ entry.message || 'attempt failed' }}
            </li>
          </ul>
        </div>
      </template>
      <template #actions>
        <UButton
          :icon="icons.refreshCw"
          label="Refresh"
          size="xs"
          color="neutral"
          variant="ghost"
          :loading="chat.resyncing"
          @click="refresh"
        />
        <GuideButton guide="reply-fails" label="What can I do?" />
        <ReportButton
          v-if="jobError.jobId"
          :target="{ chat_id: chat.activeChatId ?? undefined, job_id: jobError.jobId, problem: jobError.message }"
        />
        <UButton
          label="Dismiss"
          aria-label="Dismiss generation error"
          size="xs"
          color="neutral"
          variant="ghost"
          @click="dismissJobError"
        />
      </template>
    </UAlert>

    <div
      v-if="lostReply"
      data-lost-reply
      class="chat-column chat-veil flex flex-wrap items-center gap-2 text-sm text-muted"
    >
      <span class="break-words">{{ lostReply.message }}</span>
      <UButton
        v-if="lostReply.job.retry"
        :icon="icons.refreshCw"
        label="Retry"
        size="xs"
        color="neutral"
        variant="ghost"
        :disabled="chat.isGenerating"
        @click="chat.retryLostReply()"
      />
      <UButton
        label="Dismiss"
        aria-label="Dismiss the message about the interrupted reply"
        size="xs"
        color="neutral"
        variant="ghost"
        @click="dismissJobError"
      />
    </div>

    <div
      v-if="silent"
      data-silent-reply
      class="chat-column chat-veil flex flex-wrap items-center gap-2 text-sm text-muted"
    >
      <span class="break-words">{{ silentText }}</span>
      <UButton
        :icon="icons.refreshCw"
        label="Try again"
        size="xs"
        color="neutral"
        variant="ghost"
        :disabled="!chat.canGenerateParty"
        @click="askAgain"
      />
      <UButton
        label="Dismiss"
        aria-label="Dismiss the message about a silent reply"
        size="xs"
        color="neutral"
        variant="ghost"
        @click="chat.dismissJobError(silent.jobId)"
      />
    </div>

    <UAlert
      v-for="row in failedRows"
      :key="row.seq ?? row.messageKey"
      color="error"
      variant="subtle"
      :title="failedRowTitle(row)"
      :icon="icons.warning"
      :data-send-failure="isSendRow(row) ? sendStage(row) : undefined"
      role="alert"
    >
      <template #description>
        <div class="flex flex-col gap-1">
          <span class="break-words">
            {{ row.error?.message ?? failedRowFallback(row) }}
          </span>
          <div
            v-if="row.error?.code || sendRequestId(row)"
            class="flex flex-wrap items-center gap-2 text-meta text-muted"
          >
            <span v-if="row.error?.code">code: {{ row.error.code }}</span>
            <span v-if="sendRequestId(row)" class="flex items-center gap-1">
              <span>request: <code class="font-mono">{{ sendRequestId(row) }}</code></span>
              <UButton
                :icon="icons.copy"
                label="Copy request id"
                aria-label="Copy request id"
                size="xs"
                color="neutral"
                variant="ghost"
                @click="copyRequestId(sendRequestId(row))"
              />
            </span>
          </div>
          <span v-if="sendDraftRestored(row)" data-send-draft-restored class="text-meta text-muted">
            Your message was restored to the composer.
          </span>
          <span
            v-if="isSendRow(row) && sendStage(row) === 'post-seal'"
            data-send-repair-hint
            class="text-meta text-muted"
          >
            Repair the affected turn with its actions (regenerate, edit, or delete).
          </span>
        </div>
      </template>
      <template #actions>
        <UButton
          label="Retry"
          size="xs"
          :loading="failedBusySeq === row.seq"
          :disabled="failedBusySeq !== null"
          @click="retryFailed(row.seq)"
        />
        <UButton
          label="Discard"
          size="xs"
          color="neutral"
          variant="outline"
          :disabled="failedBusySeq !== null"
          @click="discardFailed(row.seq)"
        />
        <GuideButton guide="reply-fails" label="What can I do?" />
        <ReportButton
          :target="{
            chat_id: chat.activeChatId ?? undefined,
            job_id: row.jobId,
            problem: row.error?.message ?? failedRowFallback(row),
          }"
        />
      </template>
    </UAlert>

    <UAlert
      v-if="actionError"
      color="error"
      variant="subtle"
      title="Action failed"
      :icon="icons.warning"
      role="alert"
    >
      <template #description>
        <div class="flex flex-col gap-1">
          <span class="break-words">{{ actionError.message }}</span>
          <div
            v-if="actionError.code || actionError.requestId"
            class="flex flex-wrap items-center gap-2 text-meta text-muted"
          >
            <span v-if="actionError.code">code: {{ actionError.code }}</span>
            <span v-if="actionError.requestId" class="flex items-center gap-1">
              <span>request: <code class="font-mono">{{ actionError.requestId }}</code></span>
              <UButton
                :icon="icons.copy"
                label="Copy request id"
                aria-label="Copy request id"
                size="xs"
                color="neutral"
                variant="ghost"
                @click="copyRequestId(actionError.requestId ?? '')"
              />
            </span>
          </div>
        </div>
      </template>
      <template #actions>
        <UButton
          label="Dismiss"
          aria-label="Dismiss action error"
          size="xs"
          color="neutral"
          variant="ghost"
          @click="dismissActionError"
        />
      </template>
    </UAlert>

    <UAlert
      v-if="failedActionError"
      color="error"
      variant="subtle"
      :title="failedActionError"
      role="alert"
    />
    <span v-if="copyFeedback" role="status" aria-live="polite" class="text-meta text-muted">
      {{ copyFeedback }}
    </span>
  </div>
</template>
