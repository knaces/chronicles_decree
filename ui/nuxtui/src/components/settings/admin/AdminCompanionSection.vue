<script setup lang="ts">
// Admin Companion section (root data-admin-section="companion"): sidecar
// status from `/admin/status` (state badge, running/ready/liveness, Node.js,
// model, restarts, endpoint, error/backoff) and Start/Stop/Restart controls.
// The switch saves `companion.enabled` at once; controls call the Admin store
// companion action, reload status, and show inline feedback/errors.
import { computed, onMounted, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import StatusBadge from '@/components/container/StatusBadge.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { formatTimestamp } from '@/components/chat/helpers';
import { formatUiErrorText } from '@/shared/errors';
import { useAdminStore } from '@/stores';
import type { CompanionControlAction } from '@/stores';
import CompanionField from '@/components/server-setup/CompanionField.vue';
import CompanionInstall from './CompanionInstall.vue';
import {
  COMPANION_ACTIONS,
  COMPANION_ACTION_LABELS,
  companionControlFeedback,
  companionControlGuard,
  companionStateColor,
  companionStateLabel,
  formatYesNo,
} from './admin-companion-core';

const admin = useAdminStore();
const busyAction = ref<CompanionControlAction | null>(null);
const feedback = ref('');
const controlError = ref('');
useOutcomeToasts({ done: () => feedback.value, failed: () => controlError.value });

const status = computed(() => admin.status?.companion ?? null);
const stateColor = computed(() => companionStateColor(status.value?.state));
const loadingStatus = computed(
  () => status.value === null && admin.statusLoading && !admin.statusError,
);

const runtimeText = computed(() => {
  const current = status.value;
  if (!current) return 'n/a';
  const base = current.runtime || 'n/a';
  return current.runtime_note ? `${base} - ${current.runtime_note}` : base;
});

const modelText = computed(() => {
  const current = status.value;
  if (!current) return 'n/a';
  const base = current.model || current.default_model || 'n/a';
  const available =
    current.models && current.models.length > 0
      ? ` (available: ${current.models.join(', ')})`
      : '';
  return `${base}${available}`;
});

const backoffText = computed(
  () => formatTimestamp(status.value?.backoff_until) || 'none',
);

const tone = (yes: boolean | null | undefined) => (yes ? 'good' : 'off');

function refreshStatus(): Promise<void> {
  return admin.loadStatus(true);
}

function guardFor(action: CompanionControlAction) {
  return companionControlGuard(status.value, action, {
    busy: busyAction.value !== null,
    loading: admin.statusLoading,
  });
}

async function control(action: CompanionControlAction): Promise<void> {
  if (guardFor(action).disabled) return;
  busyAction.value = action;
  feedback.value = '';
  controlError.value = '';
  try {
    const result = await admin.companionControl(action);
    if (!result.ok) {
      controlError.value = formatUiErrorText(result.error);
      return;
    }
    await admin.loadStatus(true);
    feedback.value = companionControlFeedback(action, result.value.status.state);
  } finally {
    busyAction.value = null;
  }
}

const off = computed(() => status.value?.state === 'off');
const switching = ref(false);
async function setUsed(used: boolean): Promise<void> {
  switching.value = true;
  feedback.value = '';
  controlError.value = '';
  const result = await admin.saveServerSettings({ companion: { enabled: used } });
  switching.value = false;
  if (result.ok) feedback.value = used ? 'The server uses the companion' : 'The companion is switched off';
  else controlError.value = formatUiErrorText(result.error);
}

onMounted(() => {
  void admin.loadStatus();
});
</script>

<template>
  <div data-admin-section="companion" class="flex min-h-0 min-w-0 flex-col">
    <div class="flex min-w-0 flex-col gap-4 p-3 sm:p-4">

      <UAlert
        v-if="admin.statusError"
        data-companion-error
        color="error"
        variant="subtle"
        title="Companion error"
        :description="formatUiErrorText(admin.statusError)"
        role="alert"
      >
        <template #actions>
          <UButton
            class="touch-target touch-square"
            data-companion-retry
            type="button"
            label="Retry"
            size="xs"
            color="neutral"
            variant="outline"
            :loading="admin.statusLoading"
            @click="refreshStatus()"
          />
        </template>
      </UAlert>

      <CompanionField v-if="status" :model-value="!off" :disabled="switching" @update:model-value="setUsed" />

      <section
        data-companion-status
        aria-labelledby="admin-companion-status-heading"
        class="flex min-w-0 flex-col gap-3 rounded-lg border border-default p-3 sm:p-4"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2
            id="admin-companion-status-heading"
            class="m-0 text-base font-semibold text-highlighted"
          >
            Companion status
          </h2>
          <UButton
            class="touch-target touch-square"
            data-companion-refresh
            type="button"
            label="Refresh"
            size="xs"
            color="neutral"
            variant="outline"
            :loading="admin.statusLoading"
            @click="refreshStatus()"
          />
        </div>

        <div
          v-if="loadingStatus"
          data-companion-loading
          aria-busy="true"
          aria-label="Loading companion status"
          class="flex flex-col gap-2"
        >
          <USkeleton class="h-4 w-1/3" />
          <USkeleton class="h-10 w-full" />
        </div>
        <dl
          v-else-if="status && !off"
          class="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm"
        >
          <dt class="text-muted">State</dt>
          <dd data-companion-field="state" class="m-0 break-words">
            <UBadge
              data-companion-state
              :label="companionStateLabel(status.state)"
              :color="stateColor"
              variant="subtle"
              size="sm"
            />
          </dd>
          <dt class="text-muted">Running</dt>
          <dd data-companion-field="running" class="m-0 break-words">
            <StatusBadge :tone="tone(status.running)" :label="formatYesNo(status.running)" />
          </dd>
          <dt class="text-muted">Ready</dt>
          <dd data-companion-field="ready" class="m-0 break-words">
            <StatusBadge :tone="tone(status.ready)" :label="formatYesNo(status.ready)" />
          </dd>
          <dt class="text-muted">Liveness</dt>
          <dd data-companion-field="liveness" class="m-0 break-words">
            <StatusBadge :tone="tone(status.liveness)" :label="formatYesNo(status.liveness)" />
          </dd>
          <dt class="text-muted">Node.js</dt>
          <dd data-companion-field="runtime" class="m-0 break-words">{{ runtimeText }}</dd>
          <dt class="text-muted">Model</dt>
          <dd data-companion-field="model" class="m-0 break-words">{{ modelText }}</dd>
          <dt class="text-muted">Restarts</dt>
          <dd data-companion-field="restarts" class="m-0 break-words">
            {{ status.restarts }}
          </dd>
          <dt class="text-muted">Endpoint</dt>
          <dd data-companion-field="endpoint" class="m-0 break-words">
            {{ status.endpoint || 'n/a' }}
          </dd>
          <dt class="text-muted">Error</dt>
          <dd data-companion-field="error" class="m-0 break-words">
            {{ status.error || 'none' }}
          </dd>
          <dt class="text-muted">Backoff until</dt>
          <dd data-companion-field="backoff" class="m-0 break-words">{{ backoffText }}</dd>
        </dl>
        <p v-else-if="off" data-companion-off class="m-0 text-sm text-muted">
          Switched off. Nothing is started or looked for.
        </p>
        <CompanionInstall v-if="status && !off" />
        <p v-else-if="!status && !admin.statusError" class="m-0 text-sm text-muted">
          Companion status has not loaded yet.
        </p>
      </section>

      <section
        v-if="!off"
        data-companion-controls
        aria-labelledby="admin-companion-controls-heading"
        class="flex min-w-0 flex-col gap-3 rounded-lg border border-default p-3 sm:p-4"
      >
        <h2
          id="admin-companion-controls-heading"
          class="m-0 text-base font-semibold text-highlighted"
        >
          Companion controls
        </h2>
        <div class="flex flex-wrap gap-2">
          <UButton
            class="touch-target touch-square"
            v-for="action in COMPANION_ACTIONS"
            :key="action"
            :data-admin-control="`companion-${action}`"
            type="button"
            :label="COMPANION_ACTION_LABELS[action]"
            size="sm"
            :color="action === 'restart' ? 'warning' : action === 'start' ? 'primary' : 'neutral'"
            :variant="action === 'start' ? 'solid' : 'outline'"
            :loading="busyAction === action"
            :disabled="guardFor(action).disabled"
            :title="guardFor(action).reason || undefined"
            @click="control(action)"
          />
        </div>
        <UAlert
          v-if="controlError"
          data-companion-control-error
          color="error"
          variant="subtle"
          title="Companion control error"
          :description="controlError"
          role="alert"
        />
        <p class="m-0 text-xs text-muted">
          Controls call the companion control enum (start, stop, restart). Buttons disable while
          an action is in flight and when the action does not apply to the current state.
        </p>
      </section>
    </div>
  </div>
</template>
