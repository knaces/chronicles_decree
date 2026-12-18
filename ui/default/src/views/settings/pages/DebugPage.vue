<script setup lang="ts">
import { computed, ref } from 'vue';
import { Button, Card, Message, Tag, ToggleSwitch } from 'openvue';
import { useChatStore, useHealthStore, useJobsStore, useSessionStore, useUiStateStore } from '@/stores';
import { openDebugDiagnostics, openSurfaceWindow } from '@/surfaces';
import type { SurfaceContext } from '@/surfaces';
import SurfaceHost from '@/surfaces/SurfaceHost.vue';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';
import SettingsEditorShell from '@/components/settings/SettingsEditorShell.vue';
import type { UiError } from '@/stores';
import { derivedAuthSummary } from '@/app/auth-modes';

// Debug page: UI debug toggles (ui.prefs.debug), diagnostics open action,
// sync/health summary, and admin-only notes.

const chat = useChatStore();
const health = useHealthStore();
const jobs = useJobsStore();
const session = useSessionStore();
const uiState = useUiStateStore();

const debugError = ref<UiError | null>(null);
const openNote = ref<string | null>(null);
const debugPrefs = computed(() => uiState.prefs.debug);

async function setDebugFlag(key: 'payloadPreview' | 'showRaw', value: unknown): Promise<void> {
  debugError.value = null;
  const next = { ...debugPrefs.value, [key]: value === true };
  const ok = await uiState.setPref('debug', next);
  if (!ok) {
    debugError.value =
      uiState.errorFor('ui.prefs', 'debug', 'ui') ?? {
        message: 'Failed to save debug preference',
        code: 'ui_state',
      };
  }
}

const debugContext = computed<SurfaceContext>(() =>
  chat.activeChatId
    ? { surfaceId: 'debug', chatId: chat.activeChatId }
    : { surfaceId: 'debug' },
);

function openDebugSurface(): void {
  openNote.value = null;
  const win = openSurfaceWindow('debug', debugContext.value);
  if (!win) {
    openNote.value = 'The browser blocked the debug window. Allow popups for this site and try again.';
  }
}

function openDebugOverlay(): void {
  openNote.value = null;
  if (!openDebugDiagnostics(chat.activeChatId)) {
    openNote.value = 'The diagnostics panel could not be opened.';
  }
}

const chatHealthRows = computed(() =>
  Object.entries(health.chatHealth)
    .map(([chatId, state]) => ({ chatId, state }))
    .sort((a, b) => a.chatId.localeCompare(b.chatId)),
);
const activeChatId = computed(() => chat.activeChatId);
</script>

<template>
  <SettingsEditorShell :dirty="false" hide-footer>
    <Card>
      <template #title>UI debug preferences</template>
      <template #content>
        <div class="u-col u-gap-2">
          <div class="u-flex u-gap-2 debug-row">
            <label for="debug-payload" class="u-col u-grow" style="gap: 0.1rem">
              <span>Payload preview before send</span>
              <span class="u-muted debug-hint">Shows the read-only payload preview action in the composer.</span>
            </label>
            <ToggleSwitch
              input-id="debug-payload"
              :model-value="debugPrefs.payloadPreview"
              aria-label="Toggle payload preview preference"
              @update:model-value="(value: unknown) => setDebugFlag('payloadPreview', value)"
            />
          </div>
          <div class="u-flex u-gap-2 debug-row">
            <label for="debug-raw" class="u-col u-grow" style="gap: 0.1rem">
              <span>Show raw JSON views</span>
              <span class="u-muted debug-hint">Default raw/JSON display in structured editors and viewers.</span>
            </label>
            <ToggleSwitch
              input-id="debug-raw"
              :model-value="debugPrefs.showRaw"
              aria-label="Toggle show raw JSON preference"
              @update:model-value="(value: unknown) => setDebugFlag('showRaw', value)"
            />
          </div>
          <ErrorAlert :error="debugError" />
          <span class="u-muted debug-hint">
            Debug toggles are UI-state preferences stored per profile; they never change canonical data.
          </span>
        </div>
      </template>
    </Card>

    <Card>
      <template #title>Diagnostics surface</template>
      <template #content>
        <div class="u-col u-gap-2">
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <Button label="Open diagnostics panel" size="small" @click="openDebugOverlay" />
            <Button
              label="Open in new window"
              size="small"
              severity="secondary"
              outlined
              @click="openDebugSurface"
            />
            <span class="u-muted debug-hint">
              Diagnostics surface (read-only state dump, last error, preview launch) shared with
              chat/turn debug entry points.
            </span>
          </div>
          <Message v-if="openNote" severity="warn" :closable="false">{{ openNote }}</Message>
          <div class="debug-embed u-col" aria-label="Embedded diagnostics">
            <SurfaceHost surface-id="debug" :context="debugContext" />
          </div>
        </div>
      </template>
    </Card>

    <Card>
      <template #title>Sync and health</template>
      <template #content>
        <dl class="debug-dl">
          <dt>Sync state</dt>
          <dd>{{ session.state }} (online: {{ session.syncStatus.online ? 'yes' : 'no' }})</dd>
          <dt>Browser online</dt>
          <dd>{{ health.isOnline ? 'yes' : `no (${Math.round(health.offlineForMs / 1000)}s)` }}</dd>
          <dt>Auth</dt>
          <dd>
            {{ derivedAuthSummary(session) }} (mode: {{ session.authMode }}, users:
            {{ session.userCount }}, login required: {{ session.loginRequired ? 'yes' : 'no' }},
            auto-login: {{ session.autoLogin ? 'yes' : 'no' }}, needs setup:
            {{ session.needsSetup ? 'yes' : 'no' }})
          </dd>
          <dt>Active chat</dt>
          <dd>{{ activeChatId ?? 'none' }}</dd>
          <dt>Send block</dt>
          <dd>{{ health.sendBlockReason(activeChatId) ?? 'none' }}</dd>
          <dt>Jobs</dt>
          <dd>
            {{ jobs.activeCount }} active, {{ jobs.completedCount }} completed
            <span v-if="jobs.lastError" class="u-muted">(last error: {{ jobs.lastError.message }})</span>
          </dd>
          <dt>Per-chat health</dt>
          <dd>
            <template v-if="chatHealthRows.length === 0">all ok</template>
            <span v-for="row in chatHealthRows" :key="row.chatId" class="u-flex u-gap-1" style="align-items: center">
              <code>{{ row.chatId }}</code>
              <Tag :value="row.state" :severity="row.state === 'ok' ? 'success' : row.state === 'offline' ? 'danger' : 'warn'" />
            </span>
          </dd>
        </dl>
      </template>
    </Card>

    <Card>
      <template #title>Admin-only notes</template>
      <template #content>
        <div class="u-col u-gap-1" style="font-size: 0.85rem">
          <span v-if="session.isAdmin">
            You are signed in as an administrator. Admin pages (System, Compression server, Companion,
            Backup, Users) are available in the Admin group.
          </span>
          <span v-else>
            Admin pages are hidden for non-admin accounts; the server remains authoritative for every
            admin route.
          </span>
          <span class="u-muted">
            Debug diagnostics are read-only. Job failures appear on the turn and in Notifications with a
            copyable request id.
          </span>
        </div>
      </template>
    </Card>
  </SettingsEditorShell>
</template>

<style scoped>
.debug-row {
  align-items: center;
  justify-content: space-between;
  padding: 0.4rem 0.5rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  border-radius: 7px;
}
.debug-hint {
  font-size: 0.76rem;
}
.debug-embed {
  height: 24rem;
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  border-radius: 8px;
}
.debug-dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.25rem 0.75rem;
  margin: 0;
  font-size: 0.85rem;
}
.debug-dl dt {
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.debug-dl dd {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
