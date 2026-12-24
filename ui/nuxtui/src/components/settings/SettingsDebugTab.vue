<script setup lang="ts">
// Settings > Debug: client-local debug toggles (ui.prefs.debug: payloadPreview),
// sync/health summary, capabilities feature list, and capability-gated
// diagnostics links to existing surfaces. No state-dump or stored-request
// capture/replay routes exist on the server, so no speculative controls render.
import { computed, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import { useRouter } from 'vue-router';
import { icons } from '@/design/icons';
import SettingsSectionCard from './SettingsSectionCard.vue';
import SettingsTabPanel from './SettingsTabPanel.vue';
import { useHealthStore, useSessionStore, useUiStateStore } from '@/stores';
import { derivedAuthSummary } from '@/stores/auth-modes';
import type { DebugPrefs, UiError } from '@/stores';

type DebugFlag = 'payloadPreview';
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
const router = useRouter();

const debugPrefs = computed<DebugPrefs>(() => uiState.prefs.debug);
const saveError = ref<UiError | null>(null);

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

const payloadPreviewHint = computed(() =>
  debugPrefs.value.payloadPreview
    ? "Open a chat and use the payload preview section in its Context panel."
    : "Open a chat's Context panel; enable the Payload preview toggle above to use it.",
);

const diagnosticsLinks = computed<DiagnosticsLink[]>(() => {
  const links: DiagnosticsLink[] = [];
  if (streamingAvailable.value) {
    links.push({
      id: 'payload-preview',
      label: 'Payload preview',
      description: payloadPreviewHint.value,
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

async function setDebugFlag(key: DebugFlag, value: unknown): Promise<void> {
  saveError.value = null;
  const next: DebugPrefs = { ...debugPrefs.value, [key]: value === true };
  const ok = await uiState.setPref('debug', next);
  if (!ok) {
    saveError.value =
      uiState.errorFor('ui.prefs', 'debug', 'ui') ?? {
        message: 'Failed to save debug preference.',
        code: 'ui_state',
      };
  }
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
  <SettingsTabPanel data-settings-debug>
    <SettingsSectionCard title="Debug preferences" data-debug-prefs>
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

        <UFormField
          data-debug-toggle-row="payloadPreview"
          label="Payload preview before send"
          name="debug-payload-preview"
          orientation="horizontal"
          :ui="{ wrapper: 'min-w-0 flex-1' }"
          class="min-w-0"
        >
          <template #hint>
            <UTooltip text="Shows the read-only payload preview section in a chat's Context panel.">
              <UButton
                type="button"
                size="xs"
                color="neutral"
                variant="ghost"
                :icon="icons.circleHelp"
                aria-label="About payload preview before send"
                class="min-h-11 min-w-11"
              />
            </UTooltip>
          </template>
          <USwitch
            data-debug-toggle="payloadPreview"
            :model-value="debugPrefs.payloadPreview"
            aria-label="Toggle payload preview preference"
            @update:model-value="(value) => setDebugFlag('payloadPreview', value)"
          />
        </UFormField>

        <p class="m-0 text-xs text-muted">
          Debug toggles are UI-state preferences stored per profile; they never change canonical
          data.
        </p>
      </div>
    </SettingsSectionCard>

    <SettingsSectionCard title="Sync and health" data-debug-health>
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
    </SettingsSectionCard>

    <SettingsSectionCard title="Diagnostics" data-debug-diagnostics>
      <div class="flex flex-col gap-4">
        <p v-if="!capabilities" data-debug-capabilities-empty class="m-0 text-sm text-muted">
          Capabilities have not been reported by the server yet; diagnostics links appear when
          available.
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
              No diagnostics links are enabled by the current server capabilities.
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
                class="min-h-11 min-w-11"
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
    </SettingsSectionCard>
  </SettingsTabPanel>
</template>
