<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { Button, Card, Message, Skeleton, Tag } from 'openvue';
import { useSettingsStore } from '@/stores';
import type { CompanionStatus } from '@/contracts/wire.generated';
import { formatDateTime } from '@/composables/format';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';
import SettingsEditorShell from '@/components/settings/SettingsEditorShell.vue';

// Admin companion page: sidecar status (state/running/ready/liveness/python/
// model/restarts/endpoint) and admin controls (start/stop/restart) with busy
// states and inline errors from the settings store.

type CompanionAction = 'start' | 'stop' | 'restart';

const settings = useSettingsStore();

const loading = ref(false);
const hasLoaded = ref(false);
const busyAction = ref<CompanionAction | null>(null);
const feedback = ref<string | null>(null);

const status = computed<CompanionStatus | null>(() => settings.companionStatus);
const error = computed(() => settings.errorFor('companion'));
const state = computed(() => status.value?.state ?? null);
const stateSeverity = computed<'secondary' | 'info' | 'success' | 'warn' | 'danger'>(() => {
  switch (state.value) {
    case 'ready':
      return 'success';
    case 'starting':
      return 'info';
    case 'degraded':
      return 'warn';
    case 'error':
      return 'danger';
    default:
      return 'secondary';
  }
});

const loadingStatus = computed(() => loading.value && !status.value && !hasLoaded.value && !error.value);

const ACTION_LABELS: Record<CompanionAction, string> = {
  start: 'Start',
  stop: 'Stop',
  restart: 'Restart',
};

function isBusy(action: CompanionAction): boolean {
  return busyAction.value === action;
}

function anyBusy(): boolean {
  return busyAction.value !== null;
}

function actionDisabled(action: CompanionAction): boolean {
  if (anyBusy()) return true;
  if (!hasLoaded.value && loading.value) return true;
  if (action === 'start') return status.value?.running === true;
  if (action === 'stop') return status.value?.running === false;
  if (action === 'restart') return status.value?.running === false;
  return false;
}

function actionReason(action: CompanionAction): string {
  if (busyAction.value) return 'A companion control action is already running';
  if (actionDisabled(action)) {
    if (action === 'start') return 'Companion is already running';
    if (action === 'stop') return 'Companion is already stopped';
    return 'Start the companion first';
  }
  return '';
}

async function loadStatus(): Promise<void> {
  loading.value = true;
  feedback.value = null;
  try {
    await settings.refreshCompanion();
    hasLoaded.value = true;
  } finally {
    loading.value = false;
  }
}

async function control(action: CompanionAction): Promise<void> {
  if (anyBusy()) return;
  busyAction.value = action;
  feedback.value = null;
  try {
    const res = await settings.controlCompanion(action);
    if (res) {
      hasLoaded.value = true;
      feedback.value = `${ACTION_LABELS[action]} completed: state is now ${res.state}.`;
    }
  } finally {
    busyAction.value = null;
  }
}

function yesNo(value: boolean | undefined | null): string {
  if (value === true) return 'yes';
  if (value === false) return 'no';
  return 'unknown';
}

onMounted(() => {
  void loadStatus();
});
</script>

<template>
  <SettingsEditorShell :dirty="false" hide-footer>
    <Message v-if="feedback" severity="success" :closable="false" role="status">
      {{ feedback }}
    </Message>
    <ErrorAlert :error="error" title="Companion error" retry-label="Retry" @retry="loadStatus" />

    <div v-if="loadingStatus" class="u-col u-gap-2" aria-busy="true" aria-label="Loading companion status">
      <Skeleton width="100%" height="8rem" border-radius="8px" />
      <Skeleton width="100%" height="4rem" border-radius="8px" />
    </div>
    <template v-else>
      <Card>
        <template #title>Companion status</template>
        <template #content>
          <div class="u-col u-gap-3">
            <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <Button
                label="Refresh"
                size="small"
                severity="secondary"
                outlined
                :loading="loading"
                @click="loadStatus"
              />
              <span class="u-muted" style="font-size: 0.78rem">
                Status comes from the server companion supervisor; controls call the companion
                control action (start, stop, restart).
              </span>
            </div>
            <dl v-if="status" class="companion-dl">
              <dt>State</dt>
              <dd><Tag :value="status.state" :severity="stateSeverity" /></dd>
              <dt>Running / ready / liveness</dt>
              <dd>
                running: {{ yesNo(status.running) }} - ready: {{ yesNo(status.ready) }} - liveness:
                {{ yesNo(status.liveness) }}
              </dd>
              <dt>Managed / enabled</dt>
              <dd>managed: {{ yesNo(status.managed) }} - enabled: {{ yesNo(status.enabled) }}</dd>
              <dt>Endpoint</dt>
              <dd>{{ status.endpoint || 'n/a' }}</dd>
              <dt>Python</dt>
              <dd>
                {{ status.python || 'n/a' }}
                <template v-if="status.python_note"> - {{ status.python_note }}</template>
              </dd>
              <dt>Script</dt>
              <dd>{{ status.script || 'n/a' }}</dd>
              <dt>Model</dt>
              <dd>
                {{ status.model || status.default_model || 'n/a' }}
                <template v-if="status.models && status.models.length > 0">
                  (available: {{ status.models.join(', ') }})
                </template>
              </dd>
              <dt>Restarts</dt>
              <dd>{{ status.restarts }}</dd>
              <dt>Last probe</dt>
              <dd>{{ formatDateTime(status.last_probe_at) || 'n/a' }}</dd>
              <dt>Backoff until</dt>
              <dd>{{ formatDateTime(status.backoff_until) || 'none' }}</dd>
              <dt>Error</dt>
              <dd>{{ status.error ?? 'none' }}</dd>
            </dl>
            <Message v-else-if="!error" severity="info" :closable="false">
              Companion status has not loaded yet.
            </Message>
          </div>
        </template>
      </Card>

      <Card>
        <template #title>Companion controls</template>
        <template #content>
          <div class="u-col u-gap-2">
            <div class="u-flex u-gap-2" style="flex-wrap: wrap">
              <Button
                label="Start"
                size="small"
                :loading="isBusy('start')"
                :disabled="actionDisabled('start')"
                :title="actionReason('start') || undefined"
                @click="control('start')"
              />
              <Button
                label="Stop"
                size="small"
                severity="secondary"
                outlined
                :loading="isBusy('stop')"
                :disabled="actionDisabled('stop')"
                :title="actionReason('stop') || undefined"
                @click="control('stop')"
              />
              <Button
                label="Restart"
                size="small"
                severity="warn"
                outlined
                :loading="isBusy('restart')"
                :disabled="actionDisabled('restart')"
                :title="actionReason('restart') || undefined"
                @click="control('restart')"
              />
            </div>
            <span class="u-muted" style="font-size: 0.78rem">
              Actions map to the companion control enum start, stop, and restart. Buttons disable
              while an action is in flight and when the action does not apply to the current state.
            </span>
          </div>
        </template>
      </Card>
    </template>
  </SettingsEditorShell>
</template>

<style scoped>
.companion-dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.2rem 0.75rem;
  margin: 0;
  font-size: 0.86rem;
}
.companion-dl dt {
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.companion-dl dd {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
