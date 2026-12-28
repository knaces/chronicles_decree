<script setup lang="ts">
// Top-bar status/health popover: connection state from the health store,
// failed outbox writes with Retry/Discard (step_up rows gate through the
// session prompt), and running and failed work with the way to Activity.
import { computed, reactive } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import UPopover from '@nuxt/ui/components/Popover.vue';
import { icons } from '@/design/icons';
import {
  useHealthStore,
  useJobsStore,
  useSessionStore,
  useUiStateStore,
} from '@/stores';

interface FailedRowLike {
  seq?: number;
  messageKey?: string;
  path?: string;
  /** Readable name of a failed save. */
  save?: string;
  error?: { status?: number; code?: string; message?: string; details?: unknown } | null;
}

const health = useHealthStore();
const jobs = useJobsStore();
const session = useSessionStore();
const ui = useUiStateStore();
const busy = reactive<Record<number, boolean>>({});

const failedRows = computed<FailedRowLike[]>(() => ui.failedOutboxRows as FailedRowLike[]);
// Same signal as the connection bar, so the two never disagree.
const online = computed(() => health.isOnline && health.connection !== 'stale');
const onlineLabel = computed(() => (online.value ? 'Online' : 'Offline'));

// At-a-glance trigger state from the same health store + failed rows the
// popover already reads: offline and a sync `error` state are errors (red),
// failed writes or any other non-authenticated sync state degrade it,
// otherwise healthy.
type TriggerState = 'healthy' | 'degraded' | 'error' | 'offline';
const props = withDefaults(
  defineProps<{
    /** Only while something is wrong, where the healthy state is no news. */
    problemsOnly?: boolean;
  }>(),
  { problemsOnly: false },
);

const triggerState = computed<TriggerState>(() => {
  if (!online.value) return 'offline';
  if (health.syncState === 'error') return 'error';
  if (failedRows.value.length > 0 || health.syncState !== 'authenticated') return 'degraded';
  return 'healthy';
});
const triggerDotClass = computed(() =>
  triggerState.value === 'healthy'
    ? 'bg-success'
    : triggerState.value === 'degraded'
      ? 'bg-warning'
      : 'bg-error',
);
// A chat shows its own work, so its status button leaves the counts out.
const running = computed(() => (props.problemsOnly ? 0 : jobs.activeCount));
const failed = computed(() => (props.problemsOnly ? 0 : jobs.unseenFailures.length));
const workLabel = computed(() =>
  [
    ...(jobs.activeCount > 0 ? [`${jobs.activeCount} running`] : []),
    ...(jobs.unseenFailures.length > 0 ? [`${jobs.unseenFailures.length} failed`] : []),
  ].join(', '),
);
const triggerLabel = computed(() => {
  const parts = [`Status and health: ${online.value ? 'online' : 'offline'}`];
  if (!props.problemsOnly && workLabel.value) parts.push(workLabel.value);
  if (online.value && failedRows.value.length > 0) {
    const count = failedRows.value.length;
    parts.push(`${count} failed write${count === 1 ? '' : 's'}`);
  }
  if (online.value && health.syncState !== 'authenticated') {
    parts.push(`sync ${health.syncState}`);
  }
  return parts.join(', ');
});

function rowLabel(row: FailedRowLike): string {
  return row.save ?? row.path ?? row.messageKey ?? 'write';
}

/** Refused only because a reply was being written: the server names its action. */
function isBlockedByReply(row: FailedRowLike): boolean {
  const details = row.error?.details as { action_id?: unknown } | null | undefined;
  return row.save !== undefined && row.error?.status === 409 && details?.action_id !== undefined;
}

/** Any other 409 is refused every time: the record is not what this save was made from. */
function isOutdatedSave(row: FailedRowLike): boolean {
  return row.save !== undefined && row.error?.status === 409 && !isBlockedByReply(row);
}

function isRowBusy(row: FailedRowLike): boolean {
  return row.seq !== undefined && busy[row.seq] === true;
}

async function retryRow(row: FailedRowLike): Promise<void> {
  if (row.seq === undefined) return;
  const seq = row.seq;
  if (busy[seq]) return;
  busy[seq] = true;
  try {
    if (row.error?.code === 'step_up_required') {
      const verified = await session.requireStepUp();
      if (!verified) return;
    }
    await ui.retryFailedWrite(seq);
  } finally {
    busy[seq] = false;
  }
}

async function discardRow(row: FailedRowLike): Promise<void> {
  if (row.seq === undefined) return;
  const seq = row.seq;
  if (busy[seq]) return;
  busy[seq] = true;
  try {
    await ui.discardFailedWrite(seq);
  } finally {
    busy[seq] = false;
  }
}

</script>

<template>
  <UPopover v-if="!problemsOnly || triggerState !== 'healthy'" :content="{ align: 'end', side: 'bottom' }">
    <UButton
      color="neutral"
      variant="soft"
      :square="running + failed === 0"
      class="touch-target touch-square"
      :aria-label="triggerLabel"
      :title="triggerLabel"
      data-status-trigger
    >
      <span class="relative inline-flex">
        <UIcon :name="icons.activity" class="size-5" aria-hidden="true" />
        <span
          data-status-indicator
          :data-status-state="triggerState"
          :class="triggerDotClass"
          class="pointer-events-none absolute -right-0.5 -top-0.5 size-2 rounded-full"
          aria-hidden="true"
        />
      </span>
      <span v-if="running > 0" data-status-running class="tabular-nums">
        {{ running }}<span class="max-sm:hidden"> running</span>
      </span>
      <span v-if="failed > 0" data-status-failed class="tabular-nums text-error">
        {{ failed }}<span class="max-sm:hidden"> failed</span>
      </span>
    </UButton>
    <template #content="{ close }">
      <div
        data-status-popover-shell
        class="flex max-h-[min(28rem,calc(100dvh-5rem))] w-72 max-w-[calc(100vw-1rem)] flex-col text-sm"
      >
        <div
          data-status-popover
          class="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3"
        >
          <div class="flex items-center justify-between gap-2">
            <span class="font-medium text-highlighted">Connection</span>
            <UBadge
              :label="onlineLabel"
              :color="online ? 'success' : 'error'"
              variant="subtle"
              size="sm"
            />
          </div>
          <p class="break-words text-muted">Sync state: {{ health.syncState }}</p>

          <div v-if="failedRows.length > 0" class="flex min-w-0 flex-col gap-1" data-failed-writes>
            <p class="font-medium text-highlighted">
              Not saved ({{ failedRows.length }})
            </p>
            <div
              v-for="row in failedRows"
              :key="row.seq ?? row.messageKey ?? rowLabel(row)"
              class="flex min-w-0 flex-col gap-1 rounded border border-default p-2"
            >
              <span class="break-words text-meta text-muted">{{ rowLabel(row) }}</span>
              <span v-if="isOutdatedSave(row)" class="break-words text-meta text-muted">
                Refused: {{ row.error?.message }}. Discard your change to see the current version.
              </span>
              <span v-else-if="isBlockedByReply(row)" class="break-words text-meta text-muted">
                A reply was being written. Retry when it is done.
              </span>
              <span v-else-if="row.error?.message" class="break-words text-meta text-muted">
                {{ row.error.message }}
              </span>
              <div class="flex flex-wrap gap-1">
                <UButton
                  v-if="!isOutdatedSave(row)"
                  label="Retry"
                  size="xs"
                  color="error"
                  variant="soft"
                  class="touch-target touch-square"
                  :loading="isRowBusy(row)"
                  :disabled="row.seq === undefined || isRowBusy(row)"
                  :aria-label="`Retry failed write ${rowLabel(row)}`"
                  @click="retryRow(row)"
                />
                <UButton
                  label="Discard"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  class="touch-target touch-square"
                  :disabled="row.seq === undefined || isRowBusy(row)"
                  :aria-label="`Discard failed write ${rowLabel(row)}`"
                  @click="discardRow(row)"
                />
              </div>
            </div>
          </div>

          <UButton
            :label="workLabel ? `Activity: ${workLabel}` : 'Activity'"
            size="sm"
            color="neutral"
            variant="soft"
            block
            class="touch-target"
            data-status-activity
            to="/activity"
            @click="close?.()"
          />
        </div>
      </div>
    </template>
  </UPopover>
</template>
