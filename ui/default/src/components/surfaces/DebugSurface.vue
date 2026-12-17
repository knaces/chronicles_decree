<script setup lang="ts">
import { computed, ref } from 'vue';
import { Button, Message, Tag, ToggleSwitch, useToast } from 'openvue';
import {
  useChatStore,
  useHealthStore,
  useJobsStore,
  useSessionStore,
  useUiStateStore,
} from '@/stores';
import type { SurfaceContext } from '@/surfaces';
import { copyText, prettyJson } from './surface-utils';

// Debug/troubleshooting surface: UI prefs debug toggles, sync/health and
// capability info, last error with copyable request id, and a JSON dump of the
// active chat/rows/live stages/jobs for inspection. Not for production actions.

defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();
const jobs = useJobsStore();
const session = useSessionStore();
const health = useHealthStore();
const uiState = useUiStateStore();
const toast = useToast();

const debugError = ref<string | null>(null);

const debugPrefs = computed(() => uiState.prefs.debug);
const capabilities = computed(() => session.capabilities);
const syncStatus = computed(() => session.syncStatus);

const featureEntries = computed(() => {
  const features = capabilities.value?.features ?? {};
  return Object.entries(features)
    .map(([key, enabled]) => `${key}: ${enabled ? 'on' : 'off'}`)
    .sort();
});

const chatHealthEntries = computed(() =>
  Object.entries(health.chatHealth)
    .map(([chatId, state]) => `${chatId}: ${state}`)
    .sort(),
);

const lastError = computed(() => health.lastError ?? session.statusError ?? session.error ?? null);
const lastRequestId = computed(() => health.requestId ?? lastError.value?.requestId ?? null);

async function setDebugFlag(key: 'payloadPreview' | 'showRaw', value: boolean | string): Promise<void> {
  debugError.value = null;
  const next = { ...debugPrefs.value, [key]: value === true };
  const ok = await uiState.setPref('debug', next);
  if (!ok) {
    const err = uiState.errorFor('ui.prefs', 'debug', 'ui');
    debugError.value = err?.message ?? 'Failed to save debug preference';
  }
}

async function copyValue(text: string, label: string): Promise<void> {
  if (!text) return;
  const ok = await copyText(text);
  toast.add({
    severity: ok ? 'success' : 'error',
    summary: ok ? `${label} copied` : 'Copy failed',
    detail: text.length > 80 ? `${text.slice(0, 77)}...` : text,
    life: 1800,
    group: 'debug',
  });
}

const stateDump = computed(() => {
  const active = chat.chat;
  const account = session.account;
  const status = syncStatus.value;
  return {
    chat: active
      ? {
          id: active.id,
          name: active.name,
          revision: active.revision,
          created_at: active.created_at,
          updated_at: active.updated_at,
          settings_revision: active.settings.revision,
          has_more_rows: active.has_more_rows,
          has_more_images: active.has_more_images,
        }
      : null,
    activeChatId: chat.activeChatId,
    rows: { loaded: chat.rows.length, hasMore: chat.hasMoreRows, olderLoading: chat.olderRowsLoading },
    images: {
      loaded: chat.images.length,
      hasMore: chat.hasMoreImages,
      olderLoading: chat.olderImagesLoading,
    },
    turns: chat.turns.length,
    live: chat.liveDocs.map((doc) => ({
      jobId: doc.jobId,
      chatId: doc.chatId,
      operation: doc.operation,
      kind: doc.kind ?? null,
      status: doc.status,
      error: doc.error ?? null,
      stages: doc.stages.map((stage) => ({
        id: stage.id,
        kind: stage.kind ?? null,
        state: stage.state,
        role: stage.role ?? null,
        member_id: stage.member_id ?? null,
        position: stage.position ?? null,
        textLength: (stage.text ?? '').length,
        error: stage.error ?? null,
      })),
    })),
    jobs: jobs.jobs.map((job) => ({
      id: job.id,
      kind: job.kind,
      state: job.state,
      chat_id: job.chat_id ?? null,
      chatId: job.chatId,
      owner: job.owner,
      priority: job.priority,
      phase: job.phase ?? null,
      retry_attempt: job.retry_attempt ?? null,
      attempt_errors: job.attempt_errors ?? [],
      throttled: job.throttled === true,
      error: job.error ?? null,
      code: job.code ?? null,
      request_id: job.request_id ?? null,
      created_at: job.created_at,
      started_at: job.started_at ?? null,
      finished_at: job.finished_at ?? null,
      updated_at: job.updated_at,
    })),
    openWindows: uiState.openWindows.map((record) => ({
      surface: record.surface,
      instanceKey: record.instanceKey,
      host: record.host,
      open: record.open,
    })),
    sync: {
      state: status.state,
      online: status.online,
      authMode: status.authMode,
      hasAccounts: status.hasAccounts,
      setupAllowed: status.setupAllowed,
      needsSetup: status.needsSetup,
      authStatus: status.authStatus
        ? {
            authenticated: status.authStatus.authenticated,
            mode: status.authStatus.mode,
            has_accounts: status.authStatus.has_accounts,
            setup_allowed: status.authStatus.setup_allowed,
          }
        : null,
      account: account
        ? {
            id: account.id,
            username: account.username,
            is_admin: account.is_admin,
            active: account.active,
            has_password: account.has_password,
            revision: account.revision,
          }
        : null,
      api_version: capabilities.value?.api_version ?? null,
      build_version: capabilities.value?.build_version ?? null,
    },
    health: {
      online: health.online,
      offlineForMs: health.offlineForMs,
      syncState: health.syncState,
      syncOnline: health.syncOnline,
      sendBlockReason: health.sendBlockReason(chat.activeChatId),
      chatHealth: health.chatHealth,
    },
  };
});

const dumpText = computed(() => prettyJson(stateDump.value));
</script>

<template>
  <section class="debug-surface u-col u-gap-3 u-grow u-scroll-y" style="padding: 0.55rem" aria-label="Debug surface">
    <header class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap; justify-content: space-between">
      <div class="u-flex u-gap-2" style="align-items: center; min-width: 0">
        <strong class="u-truncate">Debug and diagnostics</strong>
        <Tag
          :value="health.online ? 'Online' : 'Offline'"
          :severity="health.online ? 'success' : 'danger'"
        />
      </div>
      <Button label="Copy state JSON" size="small" text @click="copyValue(dumpText, 'State JSON')" />
    </header>

    <p class="u-muted debug-note">
      Troubleshooting information only. Debug preferences are UI-state rows; nothing here changes
      canonical data.
    </p>

    <section class="u-col u-gap-2" aria-label="Debug preferences">
      <h3 class="debug-heading">UI preferences</h3>
      <div class="debug-toggle-row u-flex u-gap-2" style="align-items: center; justify-content: space-between">
        <label for="debug-pref-payload" class="u-col" style="gap: 0.1rem">
          <span style="font-size: 0.82rem">Payload preview before send</span>
          <span class="u-muted" style="font-size: 0.72rem">
            Shows the read-only payload preview panel when enabled by the composer.
          </span>
        </label>
        <ToggleSwitch
          input-id="debug-pref-payload"
          :model-value="debugPrefs.payloadPreview"
          aria-label="Toggle payload preview preference"
          @update:model-value="setDebugFlag('payloadPreview', $event)"
        />
      </div>
      <div class="debug-toggle-row u-flex u-gap-2" style="align-items: center; justify-content: space-between">
        <label for="debug-pref-raw" class="u-col" style="gap: 0.1rem">
          <span style="font-size: 0.82rem">Show raw JSON views</span>
          <span class="u-muted" style="font-size: 0.72rem">
            Default raw/JSON display in structured editors and viewers.
          </span>
        </label>
        <ToggleSwitch
          input-id="debug-pref-raw"
          :model-value="debugPrefs.showRaw"
          aria-label="Toggle show raw JSON preference"
          @update:model-value="setDebugFlag('showRaw', $event)"
        />
      </div>
      <Message v-if="debugError" severity="error" :closable="false">{{ debugError }}</Message>
    </section>

    <section class="u-col u-gap-2" aria-label="Sync and health">
      <h3 class="debug-heading">Sync and health</h3>
      <dl class="debug-dl">
        <dt>Sync state</dt>
        <dd>{{ syncStatus.state }} (online: {{ syncStatus.online ? 'yes' : 'no' }})</dd>
        <dt>Browser online</dt>
        <dd>{{ health.online ? 'yes' : `no (offline ${Math.round(health.offlineForMs / 1000)}s)` }}</dd>
        <dt>Auth mode</dt>
        <dd>
          {{ syncStatus.authMode ?? 'unknown' }} (needs setup: {{ syncStatus.needsSetup ? 'yes' : 'no' }};
          accounts: {{ syncStatus.hasAccounts ? 'yes' : 'no' }}; setup allowed:
          {{ syncStatus.setupAllowed ? 'yes' : 'no' }})
        </dd>
        <dt>Auth status</dt>
        <dd>
          {{ syncStatus.authStatus?.authenticated ? 'authenticated' : 'not authenticated' }}
          <template v-if="syncStatus.authStatus"> - mode {{ syncStatus.authStatus.mode }}</template>
        </dd>
        <dt>User</dt>
        <dd>
          {{ session.displayName || 'n/a' }}
          ({{ session.account ? (session.account.is_admin ? 'admin' : 'user') : 'none' }})
        </dd>
        <dt>SharedWorker</dt>
        <dd>{{ session.supported ? 'supported' : 'unsupported' }}</dd>
        <dt>API version</dt>
        <dd>{{ capabilities?.api_version ?? 'n/a' }}</dd>
        <dt>Build version</dt>
        <dd>{{ capabilities?.build_version ?? 'n/a' }}</dd>
        <dt>Send block (active chat)</dt>
        <dd>{{ health.sendBlockReason(chat.activeChatId) ?? 'none' }}</dd>
        <dt>Per-chat health</dt>
        <dd>{{ chatHealthEntries.length > 0 ? chatHealthEntries.join('; ') : 'all ok' }}</dd>
        <dt>Features</dt>
        <dd>{{ featureEntries.length > 0 ? featureEntries.join(', ') : 'none reported' }}</dd>
      </dl>
    </section>

    <section class="u-col u-gap-2" aria-label="Last error">
      <h3 class="debug-heading">Last error</h3>
      <Message v-if="!lastError" severity="info" :closable="false">
        No recorded error in this window.
      </Message>
      <div v-else class="debug-error u-col u-gap-1">
        <span style="font-size: 0.82rem; overflow-wrap: anywhere">{{ lastError.message }}</span>
        <span class="u-muted" style="font-size: 0.75rem">
          Code: {{ lastError.code }}
          <template v-if="lastError.status"> - status {{ lastError.status }}</template>
        </span>
        <div v-if="lastRequestId" class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
          <span class="u-muted" style="font-size: 0.75rem">Request id: {{ lastRequestId }}</span>
          <Button
            label="Copy request id"
            size="small"
            text
            @click="copyValue(lastRequestId, 'Request id')"
          />
        </div>
      </div>
    </section>

    <section class="u-col u-gap-2" aria-label="Active state dump">
      <div class="u-flex u-gap-2" style="align-items: center; justify-content: space-between">
        <h3 class="debug-heading">Active chat, live stages, and jobs</h3>
        <Button label="Copy JSON" size="small" text @click="copyValue(dumpText, 'State JSON')" />
      </div>
      <pre class="debug-json">{{ dumpText }}</pre>
    </section>
  </section>
</template>

<style scoped>
.debug-surface {
  min-width: 0;
  min-height: 0;
}
.debug-note {
  margin: 0;
  font-size: 0.76rem;
}
.debug-heading {
  margin: 0;
  font-size: 0.76rem;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.debug-toggle-row {
  padding: 0.4rem 0.5rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  border-radius: 7px;
  min-width: 0;
}
.debug-dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.15rem 0.75rem;
  margin: 0;
  font-size: 0.78rem;
}
.debug-dl dt {
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.debug-dl dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.debug-error {
  padding: 0.45rem 0.55rem;
  border-radius: 7px;
  border: 1px solid var(--p-message-error-color, rgba(220, 38, 38, 0.5));
  background: var(--p-message-error-background, rgba(220, 38, 38, 0.06));
  min-width: 0;
}
.debug-json {
  margin: 0;
  padding: 0.55rem;
  border-radius: 7px;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.05));
  font-size: 0.72rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 50vh;
  overflow-y: auto;
}
</style>
