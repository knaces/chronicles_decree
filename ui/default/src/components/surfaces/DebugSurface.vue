<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { Button, Message, Tag, useToast } from 'openvue';
import { useChatStore, useHealthStore, useJobsStore, useSessionStore, useUiStateStore } from '@/stores';
import type { SurfaceContext } from '@/surfaces';
import { openContextInspector, openOverlay } from '@/surfaces';
import { copyText, prettyJson } from './surface-utils';

// Debug diagnostics surface (single debug owner = settings Debug page; this
// surface is the diagnostics/state-dump surface reachable from the Debug page
// and chat/turn flows). Contains no toggle UX (Debug page owns UI debug
// toggles): read-only state dump with explicit Refresh, last error with
// copyable request id, and read-only context/payload preview launch actions.

defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();
const jobs = useJobsStore();
const session = useSessionStore();
const health = useHealthStore();
const uiState = useUiStateStore();
const toast = useToast();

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
            user_count: status.authStatus.user_count,
            login_required: status.authStatus.login_required,
            auto_login: status.authStatus.auto_login,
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

// Explicit refresh: the rendered dump only changes when Refresh is pressed;
// context/payload previews stay read-only and refresh from their own actions.
const dumpText = ref('');
const refreshedAt = ref<number>(0);

function refreshDump(): void {
  dumpText.value = prettyJson(stateDump.value);
  refreshedAt.value = Date.now();
}

onMounted(() => {
  refreshDump();
});

const refreshedLabel = computed(() =>
  refreshedAt.value > 0 ? new Date(refreshedAt.value).toISOString() : 'not refreshed',
);
const activeChatId = computed<string | null>(() => chat.activeChatId ?? null);

function openContextPreview(): void {
  if (!activeChatId.value) return;
  openContextInspector(activeChatId.value);
}

function openPayloadPreview(): void {
  if (!activeChatId.value) return;
  openOverlay('payload-preview', { surfaceId: 'payload-preview', chatId: activeChatId.value });
}
</script>

<template>
  <section class="debug-surface u-col u-gap-3 u-grow u-scroll-y" style="padding: 0.55rem" aria-label="Debug diagnostics">
    <header class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap; justify-content: space-between">
      <div class="u-flex u-gap-2" style="align-items: center; min-width: 0">
        <strong class="u-truncate">Diagnostics</strong>
        <Tag
          :value="health.online ? 'Online' : 'Offline'"
          :severity="health.online ? 'success' : 'danger'"
        />
      </div>
      <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
        <Button label="Refresh state" size="small" @click="refreshDump" />
        <Button label="Copy state JSON" size="small" text @click="copyValue(dumpText, 'State JSON')" />
      </div>
    </header>

    <p class="u-muted debug-note">
      Read-only diagnostics. Debug toggles live on the Settings Debug page; previews and the state
      dump refresh only on explicit action. Nothing here changes canonical data.
    </p>

    <section class="u-col u-gap-2" aria-label="Read-only previews">
      <h3 class="debug-heading">Read-only previews</h3>
      <div class="u-flex u-gap-2" style="flex-wrap: wrap">
        <Button
          label="Context inspector"
          size="small"
          severity="secondary"
          outlined
          :disabled="!activeChatId"
          v-tooltip.bottom="'Open read-only context inspector (explicit Refresh there)'"
          @click="openContextPreview"
        />
        <Button
          label="Payload preview"
          size="small"
          severity="secondary"
          outlined
          :disabled="!activeChatId"
          v-tooltip.bottom="'Open read-only payload preview (explicit Refresh there)'"
          @click="openPayloadPreview"
        />
      </div>
      <span v-if="!activeChatId" class="u-muted" style="font-size: 0.75rem">
        Open a chat to preview its context and payload.
      </span>
    </section>

    <section class="u-col u-gap-2" aria-label="Last error">
      <h3 class="debug-heading">Last error</h3>
      <Message v-if="!lastError" severity="info" :closable="false">
        No recorded error in this window.
      </Message>
      <Message v-else severity="error" :closable="false" role="alert">
        <div class="u-col u-gap-1" style="min-width: 0">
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
      </Message>
    </section>

    <section class="u-col u-gap-2" aria-label="Active state dump">
      <div class="u-flex u-gap-2" style="align-items: center; justify-content: space-between; flex-wrap: wrap">
        <h3 class="debug-heading">Active chat, live stages, and jobs</h3>
        <span class="u-muted" style="font-size: 0.72rem">Refreshed: {{ refreshedLabel }}</span>
      </div>
      <dl class="debug-dl">
        <dt>Sync state</dt>
        <dd>{{ syncStatus.state }} (online: {{ syncStatus.online ? 'yes' : 'no' }})</dd>
        <dt>Browser online</dt>
        <dd>{{ health.online ? 'yes' : `no (offline ${Math.round(health.offlineForMs / 1000)}s)` }}</dd>
        <dt>Auth mode</dt>
        <dd>
          {{ syncStatus.authMode ?? 'unknown' }} (needs setup: {{ syncStatus.needsSetup ? 'yes' : 'no' }})
        </dd>
        <dt>Debug toggles</dt>
        <dd>
          payload preview {{ debugPrefs.payloadPreview ? 'on' : 'off' }}, raw JSON
          {{ debugPrefs.showRaw ? 'on' : 'off' }}
        </dd>
        <dt>Per-chat health</dt>
        <dd>{{ chatHealthEntries.length > 0 ? chatHealthEntries.join('; ') : 'all ok' }}</dd>
        <dt>Features</dt>
        <dd>{{ featureEntries.length > 0 ? featureEntries.join(', ') : 'none reported' }}</dd>
      </dl>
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
