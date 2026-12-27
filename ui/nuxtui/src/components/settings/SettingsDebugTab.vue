<script setup lang="ts">
// Settings > Debug: the rebuild hint (ui.prefs.rebuildHint), how long details of
// model calls are kept (profile `usage.details_days`) and where reports are made,
// sync/health summary, capabilities feature list, and capability-gated
// diagnostics links to existing surfaces. No state-dump or stored-request
// capture/replay routes exist on the server, so no speculative controls render.
import { computed, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import FormField from '@/components/container/FormField.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import { useRouter } from 'vue-router';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import FormSection from '@/components/container/FormSection.vue';
import SettingsTabPanel from './SettingsTabPanel.vue';
import { useHealthStore, useSessionStore, useSettingsStore, useUiStateStore } from '@/stores';
import { derivedAuthSummary } from '@/stores/auth-modes';
import { getByPath } from '@/stores/helpers';
import type { UiError } from '@/stores';

type DiagnosticsAction = 'connections' | 'admin';

interface DiagnosticsLink {
  id: string;
  label: string;
  description: string;
  action?: DiagnosticsAction;
}

const uiState = useUiStateStore();
const health = useHealthStore();
const session = useSessionStore();
const settings = useSettingsStore();
const router = useRouter();

void settings.ensureLoaded();

const saveError = ref<UiError | null>(null);
useOutcomeToasts({ failed: () => saveError.value?.message });

const capabilities = computed(() => session.capabilities);
const features = computed<Record<string, boolean>>(
  () => capabilities.value?.features ?? {},
);
const featureRows = computed(() =>
  Object.entries(features.value)
    .map(([key, enabled]) => ({ key, enabled: enabled === true }))
    .sort((a, b) => a.key.localeCompare(b.key)),
);

const streamingAvailable = computed(() => features.value.streaming === true);
const apiAvailable = computed(
  () =>
    capabilities.value !== null &&
    typeof capabilities.value.api_version === 'string' &&
    capabilities.value.api_version.length > 0,
);
const backupsAvailable = computed(() => features.value.backups === true);
const companionAvailable = computed(() => features.value.companion === true);

const derivedStatus = computed(() => derivedAuthSummary(session));

const diagnosticsLinks = computed<DiagnosticsLink[]>(() => {
  const links: DiagnosticsLink[] = [];
  if (streamingAvailable.value) {
    links.push({
      id: 'payload-preview',
      label: 'Full prompt of the next reply',
      description: "The exact text the next call would send: in the Context panel of a chat, which the context bar above it opens.",
    });
    links.push({
      id: 'context-inspector',
      label: 'Context inspector',
      description:
        "Read-only budget and lore activation view available from a chat's Context panel.",
    });
  }
  if (apiAvailable.value) {
    links.push({
      id: 'connection-test',
      label: 'Connection test',
      description: 'Test a connection from Settings > Connections.',
      action: 'connections',
    });
  }
  if (backupsAvailable.value) {
    links.push({
      id: 'backups',
      label: 'Backups',
      description: 'Create, inspect, stage restore, or delete backups in Settings > Admin > Backup.',
      action: 'admin',
    });
  }
  if (companionAvailable.value) {
    links.push({
      id: 'companion',
      label: 'Companion',
      description: 'Manage the compression companion in Settings > Admin > Companion.',
      action: 'admin',
    });
  }
  return links;
});

async function setRebuildHint(value: boolean): Promise<void> {
  saveError.value = null;
  if (await uiState.setPref('rebuildHint', value)) return;
  saveError.value = uiState.errorFor('ui.prefs', 'rebuildHint', 'ui') ?? {
    message: 'Failed to save the preference.',
    code: 'ui_state',
  };
}

const detailsDays = computed(() => {
  const days = getByPath(settings.effectiveValues, 'usage.details_days');
  return typeof days === 'number' ? days : undefined;
});
const daysOptions = computed(() =>
  [...new Set([3, 7, 14, 30, 90, ...(detailsDays.value ? [detailsDays.value] : [])])]
    .sort((a, b) => a - b)
    .map((days) => ({ value: days, label: days === 1 ? '1 day' : `${days} days` })),
);
const savingDays = ref(false);

async function setDetailsDays(days: number): Promise<void> {
  if (days === detailsDays.value) return;
  saveError.value = null;
  savingDays.value = true;
  const result = await settings.setDetailsDays(days);
  savingDays.value = false;
  if (!result.ok) saveError.value = result.error;
}

function openDiagnosticsAction(action: DiagnosticsAction): void {
  if (action === 'connections') {
    void router.push('/connections');
    return;
  }
  void router.push('/settings/admin');
}

function actionLabel(action: DiagnosticsAction): string {
  return action === 'connections' ? 'Open Connections' : 'Open Admin';
}
</script>

<template>
  <SettingsTabPanel sections="debug" data-settings-debug>
    <FormSection title="Debug preferences" data-debug-prefs>
      <div class="flex flex-col gap-3">
        <UAlert
          v-if="saveError"
          data-debug-error
          color="error"
          variant="subtle"
          :title="saveError.message"
          :description="saveError.requestId ? `Request ID: ${saveError.requestId}` : undefined"
          role="alert"
        />

        <FormField
          data-debug-toggle-row="rebuildHint"
          label="Say when the prompt is rebuilt often"
          name="debug-rebuild-hint"
          help="Marks the context bar of a chat while nearly every turn runs out of room. The Context panel says why."
        >
          <USwitch
            data-debug-toggle="rebuildHint"
            :model-value="uiState.prefs.rebuildHint"
            aria-label="Say when the prompt is rebuilt often"
            @update:model-value="setRebuildHint"
          />
        </FormField>

        <FormField
          label="Keep details of model calls for"
          name="debug-details-days"
          help="The request that was sent and the error text of each call. Older ones are deleted by themselves, and only the newest 100 requests of a chat are kept. Chats, pictures, and the counts and costs of calls always stay."
        >
          <USelect
            data-debug-details-days
            :model-value="detailsDays"
            :items="daysOptions"
            :loading="savingDays"
            :disabled="savingDays || detailsDays === undefined"
            class="w-full max-w-48"
            aria-label="Keep details of model calls for"
            @update:model-value="setDetailsDays"
          />
        </FormField>

        <p data-debug-report-where class="m-0 text-xs text-muted">
          To share a problem, use Report: on a failed reply, on a failed connection test or guided
          request, or on any call in the Context panel under Usage. It leaves out keys, addresses,
          names and chat texts, and nothing is sent.
        </p>

        <p class="m-0 text-xs text-muted">
          Kept for this account. These settings never change a chat.
        </p>
      </div>
    </FormSection>

    <FormSection title="Sync and health" data-debug-health>
      <dl class="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        <dt class="text-muted">Session state</dt>
        <dd data-debug-health-field="session-state" class="m-0 break-words text-default">
          {{ session.state }}
        </dd>
        <dt class="text-muted">Auth</dt>
        <dd data-debug-health-field="auth" class="m-0 break-words text-default">
          {{ derivedStatus }}
        </dd>
        <dt class="text-muted">SharedWorker</dt>
        <dd data-debug-health-field="shared-worker" class="m-0 break-words text-default">
          {{ session.supported ? 'Supported' : 'Not supported' }}
        </dd>
        <dt class="text-muted">Browser online</dt>
        <dd data-debug-health-field="online" class="m-0 break-words text-default">
          {{ health.isOnline ? 'yes' : 'no' }}
        </dd>
        <dt class="text-muted">Sync state</dt>
        <dd data-debug-health-field="sync-state" class="m-0 break-words text-default">
          {{ health.syncState }}
        </dd>
        <dt class="text-muted">Build version</dt>
        <dd data-debug-health-field="build-version" class="m-0 break-words text-default">
          {{ capabilities?.build_version ?? 'n/a' }}
        </dd>
        <dt class="text-muted">API version</dt>
        <dd data-debug-health-field="api-version" class="m-0 break-words text-default">
          {{ capabilities?.api_version ?? 'n/a' }}
        </dd>
      </dl>
    </FormSection>

    <FormSection title="Diagnostics" closed data-debug-diagnostics>
      <div class="flex flex-col gap-4">
        <p v-if="!capabilities" data-debug-capabilities-empty class="m-0 text-sm text-muted">
          Waiting for the server.
        </p>

        <template v-else>
          <div data-debug-features-section class="flex flex-col gap-2">
            <h3 class="m-0 text-sm font-semibold text-highlighted">Server capabilities</h3>
            <ul data-debug-features class="m-0 flex list-none flex-col gap-1 p-0 text-sm">
              <li
                v-for="row in featureRows"
                :key="row.key"
                :data-debug-feature="row.key"
                class="flex items-center justify-between gap-2"
              >
                <span class="break-words text-default">{{ row.key }}</span>
                <UBadge
                  :label="row.enabled ? 'on' : 'off'"
                  :color="row.enabled ? 'success' : 'neutral'"
                  variant="subtle"
                  size="sm"
                />
              </li>
            </ul>
          </div>

          <div data-debug-diagnostics-links class="flex flex-col gap-2">
            <p
              v-if="diagnosticsLinks.length === 0"
              data-debug-diagnostics-empty
              class="m-0 text-sm text-muted"
            >
              This server offers no diagnostics.
            </p>
            <div
              v-for="link in diagnosticsLinks"
              :key="link.id"
              class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-default p-3"
            >
              <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                <strong class="text-sm text-highlighted">{{ link.label }}</strong>
                <span class="text-xs text-muted">{{ link.description }}</span>
              </div>
              <UButton
                class="touch-target touch-square"
                v-if="link.action"
                :data-debug-diag-link="link.id"
                type="button"
                :label="actionLabel(link.action)"
                size="xs"
                color="neutral"
                variant="outline"
                @click="openDiagnosticsAction(link.action)"
              />
              <UBadge
                v-else
                :data-debug-diag-link="link.id"
                label="In chat"
                color="neutral"
                variant="subtle"
                size="sm"
              />
            </div>
          </div>
        </template>
      </div>
    </FormSection>
  </SettingsTabPanel>
</template>
