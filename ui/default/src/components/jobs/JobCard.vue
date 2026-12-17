<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { Button, Tag, useToast } from 'openvue';
import { useChatStore, useGuidedStore, useJobsStore } from '@/stores';
import { copyText, errorMessage } from '../surfaces/surface-utils';
import {
  attemptErrorLines,
  attemptLabel,
  canDismissJob,
  canOpenTarget,
  canRegenerateImageJob,
  canStopJob,
  formatElapsed,
  isLiveJob,
  jobElapsedMs,
  jobOpenTarget,
  jobStateLabel,
  jobStateSeverity,
  jobTitle,
  retryLabel,
} from './job-helpers';
import type { JobView } from './job-helpers';

const props = withDefaults(
  defineProps<{
    job: JobView;
    compact?: boolean;
  }>(),
  { compact: false },
);

const router = useRouter();
const toast = useToast();
const jobs = useJobsStore();
const chat = useChatStore();
const guided = useGuidedStore();

const now = ref(Date.now());
let timer: ReturnType<typeof setInterval> | null = null;
onMounted(() => {
  timer = setInterval(() => {
    now.value = Date.now();
  }, 1000);
});
onBeforeUnmount(() => {
  if (timer !== null) clearInterval(timer);
});

const stateLabel = computed(() => jobStateLabel(props.job.state));
const stateSeverity = computed(() => jobStateSeverity(props.job.state));
const title = computed(() => jobTitle(props.job));
const elapsed = computed(() => formatElapsed(jobElapsedMs(props.job, now.value)));
const elapsedLabel = computed(() => (isLiveJob(props.job) ? `${elapsed.value} elapsed` : `took ${elapsed.value}`));
const attempts = computed(() => attemptLabel(props.job));
const retry = computed(() => retryLabel(props.job, now.value));
const openTarget = computed(() => jobOpenTarget(jobs.openJob(props.job)));
const showOpen = computed(() => canOpenTarget(openTarget.value));
const showStop = computed(() => canStopJob(props.job));
const showDismiss = computed(() => canDismissJob(props.job));
const showRegenerate = computed(() => canRegenerateImageJob(props.job));
const errorText = computed(() => {
  if (props.job.state !== 'error') return null;
  const parts = [props.job.error ?? 'Job failed'];
  if (props.job.code) parts.push(`(${props.job.code})`);
  return parts.join(' ');
});
const attemptErrors = computed(() =>
  props.job.state === 'error' ? attemptErrorLines(props.job) : [],
);

const stopping = ref(false);
const regenerating = ref(false);
const actionError = ref<string | null>(null);

async function copyId(): Promise<void> {
  const ok = await copyText(props.job.id);
  toast.add({
    severity: ok ? 'success' : 'error',
    summary: ok ? 'Job id copied' : 'Copy failed',
    detail: props.job.id,
    life: 1800,
    group: 'job',
  });
}

async function copyRequestId(): Promise<void> {
  const id = props.job.request_id;
  if (!id) return;
  const ok = await copyText(id);
  toast.add({
    severity: ok ? 'success' : 'error',
    summary: ok ? 'Request id copied' : 'Copy failed',
    detail: id,
    life: 1800,
    group: 'job',
  });
}

async function onStop(): Promise<void> {
  if (stopping.value) return;
  stopping.value = true;
  actionError.value = null;
  try {
    const result = await jobs.cancelJob(props.job);
    if (!result.ok) {
      actionError.value = result.error?.message ?? result.reason ?? 'Could not cancel job';
    }
  } finally {
    stopping.value = false;
  }
}

async function onOpen(): Promise<void> {
  const target = openTarget.value;
  if (target.type === 'none') return;
  if (target.type === 'guided') {
    guided.openDialog();
    return;
  }
  try {
    await router.push({ path: target.path, query: target.query });
  } catch (err) {
    actionError.value = errorMessage(err, 'Could not open job location');
  }
}

async function onRegenerate(): Promise<void> {
  if (regenerating.value) return;
  const imageId = props.job.image_id;
  if (!imageId) return;
  regenerating.value = true;
  actionError.value = null;
  try {
    const chatId = props.job.chatId ?? props.job.chat_id ?? null;
    if (chatId && chat.activeChatId !== chatId) {
      if (!chat.activeChatId) {
        await chat.openChat(chatId);
      }
      if (chat.activeChatId !== chatId) {
        actionError.value = `Open chat ${chatId} to regenerate this image`;
        return;
      }
    }
    const result = await chat.regenerateImage(imageId, {});
    if (!result.ok) {
      actionError.value = result.error?.message ?? result.reason ?? 'Regenerate failed';
      return;
    }
    toast.add({
      severity: 'info',
      summary: 'Image regenerate queued',
      detail: props.job.id,
      life: 2500,
      group: 'job',
    });
  } catch (err) {
    actionError.value = errorMessage(err, 'Regenerate failed');
  } finally {
    regenerating.value = false;
  }
}

function onDismiss(): void {
  jobs.dismissJob(props.job.id);
}
</script>

<template>
  <article
    class="job-card u-col u-gap-2"
    :class="{ 'job-card--compact': compact }"
    :aria-label="`Job ${title}`"
  >
    <header class="u-flex u-gap-2" style="align-items: flex-start; justify-content: space-between">
      <div class="u-col" style="min-width: 0; gap: 0.15rem">
        <strong class="u-truncate" style="font-size: 0.9rem">{{ title }}</strong>
        <span class="u-muted u-truncate" style="font-size: 0.75rem">
          {{ job.kind }}
          <template v-if="job.phase"> - {{ job.phase }}</template>
        </span>
      </div>
      <Tag :value="stateLabel" :severity="stateSeverity" />
    </header>

    <div class="u-flex u-gap-2" style="flex-wrap: wrap; align-items: center; font-size: 0.78rem">
      <span v-if="job.priority > 0" class="u-muted">Priority {{ job.priority }}</span>
      <span class="u-muted" :aria-label="elapsedLabel">{{ elapsed }}</span>
      <span v-if="attempts" class="u-muted">{{ attempts }}</span>
      <span v-if="retry" class="u-muted" role="status">{{ retry }}</span>
    </div>

    <div v-if="errorText" class="job-card-error" role="alert">
      <span>{{ errorText }}</span>
      <Button
        v-if="job.request_id"
        label="Copy request id"
        size="small"
        text
        @click="copyRequestId"
      />
    </div>
    <ul v-if="attemptErrors.length > 0" class="job-card-attempts">
      <li v-for="(line, index) in attemptErrors" :key="index">{{ line }}</li>
    </ul>
    <div v-if="actionError" class="job-card-error" role="alert">{{ actionError }}</div>

    <footer class="u-flex u-gap-1" style="flex-wrap: wrap; align-items: center">
      <Button
        v-if="showStop"
        label="Stop"
        size="small"
        severity="secondary"
        :loading="stopping"
        @click="onStop"
      />
      <Button v-if="showOpen" label="Open" size="small" text @click="onOpen" />
      <Button
        v-if="showRegenerate"
        label="Regenerate"
        size="small"
        text
        :loading="regenerating"
        @click="onRegenerate"
      />
      <Button v-if="showDismiss" label="Dismiss" size="small" text @click="onDismiss" />
      <Button
        label="Copy id"
        size="small"
        text
        :aria-label="`Copy job id ${job.id}`"
        @click="copyId"
      />
    </footer>
  </article>
</template>

<style scoped>
.job-card {
  padding: 0.6rem 0.7rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  border-radius: 8px;
  background: var(--p-content-background, var(--p-surface-0, transparent));
  min-width: 0;
}
.job-card--compact {
  padding: 0.45rem 0.55rem;
}
.job-card-error {
  padding: 0.35rem 0.5rem;
  border-radius: 6px;
  font-size: 0.78rem;
  background: var(--p-message-error-background, rgba(220, 38, 38, 0.08));
  color: var(--p-message-error-color, inherit);
  overflow-wrap: anywhere;
}
.job-card-attempts {
  margin: 0;
  padding-left: 1.1rem;
  font-size: 0.75rem;
  overflow-wrap: anywhere;
}
</style>
