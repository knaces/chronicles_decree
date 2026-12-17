<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import {
  Button,
  Card,
  Fieldset,
  InputText,
  Message,
  Select,
  Skeleton,
  Tag,
} from 'openvue';
import { useSessionStore, useSettingsStore } from '@/stores';
import type { UiError } from '@/stores';
import type { JsonObject } from '@/contracts/common';
import { formatDateTime } from '@/composables/format';
import { useConfirmAction } from '@/composables/useConfirmAction';
import { useSettingsDraftGuard } from '@/composables/useSettingsDraftGuard';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';
import ConflictBanner from '@/components/settings/ConflictBanner.vue';
import {
  isConflictUiError,
  parseOptionalNumber,
} from '@/components/settings/settings-helpers';
import {
  authModeLabel,
  singleToMultiRemediation,
  systemModeTransition,
} from '@/app/auth-modes';

// Admin system page: system config (`auth.*`, `server.listen`, `http.*`) with
// CAS patch and restart-required banner, admin status summary, and admin
// controls (kick sessions, re-listen, restart, rotate signing key, companion
// start/stop/restart). Auth mode switches pick/confirm the single-mode admin
// and surface remediation for accounts that block multi-user mode.

const AUTH_MODE_OPTIONS = [
  { label: 'Single-user (local passwordless admin)', value: 'single' },
  { label: 'Multi-user (accounts, invitations, sessions)', value: 'multi' },
];

interface SystemDraft {
  auth_mode: string;
  server_listen: string;
  http_max_body_bytes: string;
  auth_password_min_length: string;
  auth_access_ttl_seconds: string;
  auth_refresh_ttl_seconds: string;
  auth_refresh_grace_seconds: string;
  auth_invite_ttl_seconds: string;
  auth_throttle_max_attempts: string;
  auth_throttle_window_seconds: string;
  auth_throttle_lockout_seconds: string;
}

type NumericDraftKey = Exclude<keyof SystemDraft, 'auth_mode' | 'server_listen'>;

const NUMERIC_FIELDS: ReadonlyArray<{
  key: NumericDraftKey;
  path: string;
  label: string;
  min: number;
}> = [
  { key: 'http_max_body_bytes', path: 'http.max_body_bytes', label: 'Max body bytes', min: 1 },
  { key: 'auth_password_min_length', path: 'auth.password_min_length', label: 'Password min length', min: 1 },
  { key: 'auth_access_ttl_seconds', path: 'auth.access_ttl_seconds', label: 'Access TTL (seconds)', min: 1 },
  { key: 'auth_refresh_ttl_seconds', path: 'auth.refresh_ttl_seconds', label: 'Refresh TTL (seconds)', min: 1 },
  { key: 'auth_refresh_grace_seconds', path: 'auth.refresh_grace_seconds', label: 'Refresh grace (seconds)', min: 0 },
  { key: 'auth_invite_ttl_seconds', path: 'auth.invite_ttl_seconds', label: 'Invite TTL (seconds)', min: 1 },
  { key: 'auth_throttle_max_attempts', path: 'auth.throttle.max_attempts', label: 'Throttle max attempts', min: 1 },
  { key: 'auth_throttle_window_seconds', path: 'auth.throttle.window_seconds', label: 'Throttle window (seconds)', min: 1 },
  { key: 'auth_throttle_lockout_seconds', path: 'auth.throttle.lockout_seconds', label: 'Throttle lockout (seconds)', min: 1 },
];

const settings = useSettingsStore();
const session = useSessionStore();
const confirmAction = useConfirmAction();

function readPath(values: Record<string, unknown> | null | undefined, path: string): unknown {
  let cursor: unknown = values ?? {};
  for (const part of path.split('.')) {
    if (cursor && typeof cursor === 'object' && !Array.isArray(cursor) && part in cursor) {
      cursor = (cursor as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return cursor;
}

function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split('.');
  let cursor = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const part = parts[i] as string;
    const next = cursor[part];
    if (!next || typeof next !== 'object' || Array.isArray(next)) {
      cursor[part] = {};
    }
    cursor = cursor[part] as Record<string, unknown>;
  }
  cursor[parts[parts.length - 1] as string] = value;
}

const EMPTY_DRAFT: SystemDraft = {
  auth_mode: 'single',
  server_listen: '',
  http_max_body_bytes: '',
  auth_password_min_length: '',
  auth_access_ttl_seconds: '',
  auth_refresh_ttl_seconds: '',
  auth_refresh_grace_seconds: '',
  auth_invite_ttl_seconds: '',
  auth_throttle_max_attempts: '',
  auth_throttle_window_seconds: '',
  auth_throttle_lockout_seconds: '',
};

function fromConfig(values: Record<string, unknown> | null | undefined): SystemDraft {
  const num = (value: unknown): string =>
    typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
  const mode = readPath(values, 'auth.mode');
  const listen = readPath(values, 'server.listen');
  const draft: SystemDraft = {
    ...EMPTY_DRAFT,
    auth_mode: mode === 'multi' ? 'multi' : 'single',
    server_listen: typeof listen === 'string' ? listen : '',
  };
  for (const field of NUMERIC_FIELDS) {
    draft[field.key] = num(readPath(values, field.path));
  }
  return draft;
}

const baseline = ref<SystemDraft>(fromConfig(settings.systemConfig?.values));
const draft = reactive<SystemDraft>(fromConfig(settings.systemConfig?.values));
const singleAccountId = ref('');
const attempted = ref(false);
const saving = ref(false);
const conflict = ref(false);
const feedback = ref<string | null>(null);
const controlBusy = ref<string | null>(null);
const controlFeedback = ref<string | null>(null);
const switchRemediation = ref(false);
const loadedOnce = ref(false);

const response = computed(() => settings.systemConfig);
const systemError = computed<UiError | null>(() => settings.errorFor('systemConfig'));
const controlError = computed<UiError | null>(() => settings.errorFor('adminControl'));
const status = computed(() => settings.adminStatus);
const statusError = computed<UiError | null>(() => settings.errorFor('adminStatus'));
const restartRequired = computed(() => settings.restartRequired);
const loadingSystem = computed(
  () => !response.value && !loadedOnce.value && systemError.value === null,
);
const activeAdmins = computed(() =>
  settings.adminAccounts.filter((account) => account.active && account.is_admin),
);
const singleAdminOptions = computed(() =>
  activeAdmins.value.map((account) => ({
    label: `${account.username} (${account.id})`,
    value: account.id,
  })),
);
const passwordlessAccounts = computed(() => singleToMultiRemediation(settings.adminAccounts).passwordless);
const switchingToSingle = computed(
  () => systemModeTransition(baseline.value.auth_mode, draft.auth_mode) === 'to-single',
);
const switchingToMulti = computed(
  () => systemModeTransition(baseline.value.auth_mode, draft.auth_mode) === 'to-multi',
);
const designatedSingleId = computed(() => session.authStatus?.single_account_id ?? '');
const activeSingleAccountName = computed(() => {
  const id = draft.auth_mode === 'single' ? designatedSingleId.value : '';
  const match = settings.adminAccounts.find((account) => account.id === id);
  return match ? match.username : id || 'not selected';
});

function defaultSingleTarget(): string {
  const ids = activeAdmins.value.map((account) => account.id);
  if (designatedSingleId.value && ids.includes(designatedSingleId.value)) return designatedSingleId.value;
  if (session.account?.id && ids.includes(session.account.id)) return session.account.id;
  return ids[0] ?? '';
}

function adopt(): void {
  const next = fromConfig(response.value?.values);
  baseline.value = next;
  Object.assign(draft, next);
  singleAccountId.value = defaultSingleTarget();
  switchRemediation.value = false;
}

function setDraftAuthMode(value: string | null | undefined): void {
  const next = value === 'multi' ? 'multi' : 'single';
  draft.auth_mode = next;
  attempted.value = false;
  if (systemModeTransition(baseline.value.auth_mode, next) === 'to-single') {
    if (!activeAdmins.value.some((account) => account.id === singleAccountId.value)) {
      singleAccountId.value = defaultSingleTarget();
    }
  }
}

watch(
  activeAdmins,
  () => {
    if (switchingToSingle.value && !activeAdmins.value.some((account) => account.id === singleAccountId.value)) {
      singleAccountId.value = defaultSingleTarget();
    }
  },
  { deep: true },
);

watch(
  () => response.value,
  () => {
    if (!response.value) return;
    if (!dirty.value && !saving.value) adopt();
  },
  { immediate: true, deep: true },
);

const dirty = computed(() => JSON.stringify(draft) !== JSON.stringify(baseline.value));

const fieldErrors = computed<Record<string, string>>(() => {
  const errors: Record<string, string> = {};
  if (draft.server_listen.trim().length === 0) errors.server_listen = 'Listen address is required';
  if (draft.auth_mode !== 'single' && draft.auth_mode !== 'multi') {
    errors.auth_mode = 'Auth mode must be single or multi';
  }
  if (
    switchingToSingle.value &&
    !activeAdmins.value.some((account) => account.id === singleAccountId.value)
  ) {
    errors.single_account =
      activeAdmins.value.length === 0
        ? 'No active administrator account is available'
        : 'Select the single-user administrator';
  }
  for (const field of NUMERIC_FIELDS) {
    const parsed = parseOptionalNumber(draft[field.key], {
      integer: true,
      min: field.min,
      label: field.label,
    });
    if (!parsed.ok) errors[field.key] = parsed.error;
    else if (parsed.value === null) errors[field.key] = `${field.label} is required`;
  }
  return errors;
});
const validationErrors = computed(() => Object.values(fieldErrors.value));

const patchPreview = computed<JsonObject>(() => {
  const patch: Record<string, unknown> = {};
  if (draft.auth_mode !== baseline.value.auth_mode) setPath(patch, 'auth.mode', draft.auth_mode);
  if (draft.server_listen !== baseline.value.server_listen) {
    setPath(patch, 'server.listen', draft.server_listen.trim());
  }
  for (const field of NUMERIC_FIELDS) {
    if (draft[field.key] === baseline.value[field.key]) continue;
    const parsed = parseOptionalNumber(draft[field.key], { integer: true, min: field.min });
    if (parsed.ok && parsed.value !== null) setPath(patch, field.path, parsed.value);
  }
  return patch as JsonObject;
});

async function loadSystem(): Promise<void> {
  conflict.value = false;
  feedback.value = null;
  switchRemediation.value = false;
  await Promise.all([settings.refreshSystemConfig(), settings.refreshAdminStatus()]);
  void settings.refreshAdminAccounts();
  await nextTick();
  loadedOnce.value = true;
  adopt();
}

function confirmSingleSwitch(): Promise<boolean> {
  if (!switchingToSingle.value) return Promise.resolve(true);
  const target = activeAdmins.value.find((account) => account.id === singleAccountId.value);
  const label = target ? `${target.username} (${target.id})` : singleAccountId.value;
  return new Promise<boolean>((resolve) => {
    confirmAction({
      header: 'Switch to single-user mode',
      message: `Switch to single-user mode with ${label}? Other accounts' sessions are revoked and their data stays dormant; only that administrator can sign in until multi-user mode is re-enabled.`,
      acceptLabel: 'Switch mode',
      destructive: true,
      accept: () => resolve(true),
      reject: () => resolve(false),
    });
  });
}

function singleAccountField(): string | undefined {
  return switchingToSingle.value ? singleAccountId.value : undefined;
}

async function saveConfig(): Promise<boolean> {
  attempted.value = true;
  if (!dirty.value || validationErrors.value.length > 0 || saving.value) return false;
  if (!(await confirmSingleSwitch())) return false;
  const transition = systemModeTransition(baseline.value.auth_mode, draft.auth_mode);
  const toMulti = switchingToMulti.value;
  saving.value = true;
  conflict.value = false;
  feedback.value = null;
  try {
    const res = await settings.updateSystemConfig({
      patch: patchPreview.value,
      single_account_id: singleAccountField(),
      expected_revision: response.value?.revision ?? 0,
    });
    if (res) {
      switchRemediation.value = false;
      if (transition !== 'none') await settings.refreshAdminAccounts();
      await nextTick();
      adopt();
      feedback.value = res.restart_required
        ? 'System configuration saved. Restart the server to apply.'
        : 'System configuration saved.';
      void settings.refreshAdminStatus();
      if (transition !== 'none') void session.refreshStatus();
      return true;
    }
    if (isConflictUiError(settings.errorFor('systemConfig'))) {
      conflict.value = true;
      if (toMulti) {
        switchRemediation.value = true;
        void settings.refreshAdminAccounts();
      }
    }
    return false;
  } finally {
    saving.value = false;
  }
}

async function reloadFromServer(): Promise<void> {
  await loadSystem();
}

async function overwrite(): Promise<void> {
  if (saving.value) return;
  const patch = patchPreview.value;
  if (Object.keys(patch).length === 0 || validationErrors.value.length > 0) return;
  if (!(await confirmSingleSwitch())) return;
  const transition = systemModeTransition(baseline.value.auth_mode, draft.auth_mode);
  conflict.value = false;
  saving.value = true;
  feedback.value = null;
  try {
    await settings.refreshSystemConfig();
    await nextTick();
    const res = await settings.updateSystemConfig({
      patch,
      single_account_id: singleAccountField(),
      expected_revision: response.value?.revision ?? 0,
    });
    if (res) {
      switchRemediation.value = false;
      if (transition !== 'none') await settings.refreshAdminAccounts();
      await nextTick();
      adopt();
      feedback.value = res.restart_required
        ? 'System configuration saved. Restart the server to apply.'
        : 'System configuration saved.';
      void settings.refreshAdminStatus();
      if (transition !== 'none') void session.refreshStatus();
    } else if (isConflictUiError(settings.errorFor('systemConfig'))) {
      conflict.value = true;
      if (switchingToMulti.value) switchRemediation.value = true;
    }
  } finally {
    saving.value = false;
  }
}

function runControl(
  key: string,
  opts: {
    header: string;
    message: string;
    acceptLabel: string;
    destructive?: boolean;
    run: () => Promise<string>;
  },
): void {
  confirmAction({
    header: opts.header,
    message: opts.message,
    acceptLabel: opts.acceptLabel,
    destructive: opts.destructive === true,
    accept: async () => {
      if (controlBusy.value) return;
      controlBusy.value = key;
      controlFeedback.value = null;
      try {
        controlFeedback.value = await opts.run();
      } finally {
        controlBusy.value = null;
      }
    },
  });
}

function confirmKickAll(): void {
  runControl('kick_all', {
    header: 'Kick all sessions',
    message: 'Sign out every session? Other devices must authenticate again. This window is also signed out.',
    acceptLabel: 'Kick all sessions',
    destructive: true,
    run: async () => {
      const res = await settings.kickAllSessions();
      return res ? `Revoked ${res.revoked} session${res.revoked === 1 ? '' : 's'}.` : 'Kick all failed.';
    },
  });
}

function confirmRelisten(): void {
  runControl('relisten', {
    header: 'Re-listen',
    message: 'Ask the server to re-bind its listen socket using the saved system configuration?',
    acceptLabel: 'Re-listen',
    run: async () => {
      const res = await settings.relistenServer();
      if (res) void settings.refreshAdminStatus();
      return res ? 'Re-listen accepted.' : 'Re-listen failed.';
    },
  });
}

function confirmRestart(): void {
  runControl('restart', {
    header: 'Restart server',
    message: 'Restart the server process? Active streams and requests are interrupted.',
    acceptLabel: 'Restart server',
    destructive: true,
    run: async () => {
      const res = await settings.restartServer();
      if (res) void settings.refreshAdminStatus();
      return res ? 'Restart accepted.' : 'Restart failed.';
    },
  });
}

function confirmRotateKey(): void {
  runControl('rotate_key', {
    header: 'Rotate signing key',
    message: 'Rotate the session signing key? Existing tokens are validated under retired keys only until they retire.',
    acceptLabel: 'Rotate signing key',
    run: async () => {
      const res = await settings.rotateSigningKey();
      return res ? `Signing key ${res.key.id} created.` : 'Signing key rotation failed.';
    },
  });
}

function controlCompanion(action: 'start' | 'stop' | 'restart'): void {
  runControl(`companion_${action}`, {
    header: `${action === 'restart' ? 'Restart' : action === 'stop' ? 'Stop' : 'Start'} companion`,
    message: `Send "${action}" to the companion supervisor?`,
    acceptLabel: `${action === 'restart' ? 'Restart' : action === 'stop' ? 'Stop' : 'Start'} companion`,
    destructive: action === 'stop',
    run: async () => {
      const st = await settings.controlCompanion(action);
      return st ? `Companion ${action}: state is now ${st.state}.` : `Companion ${action} failed.`;
    },
  });
}

useSettingsDraftGuard({
  id: 'system',
  label: 'System configuration',
  dirty: () => dirty.value,
  save: saveConfig,
  discard: adopt,
});

onMounted(() => {
  void loadSystem();
});
</script>

<template>
  <div class="u-col u-gap-3">
    <Message
      v-if="restartRequired"
      severity="warn"
      :closable="false"
      role="status"
      aria-live="polite"
    >
      Restart required: saved system changes are not active until the server restarts.
    </Message>

    <ConflictBanner :visible="conflict" :busy="saving" @reload="reloadFromServer" @overwrite="overwrite" />

    <Card>
      <template #title>Admin status</template>
      <template #content>
        <div class="u-col u-gap-2">
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <Button
              label="Refresh admin status"
              size="small"
              severity="secondary"
              outlined
              @click="settings.refreshAdminStatus()"
            />
          </div>
          <ErrorAlert :error="statusError" title="Admin status error" retry-label="Retry" @retry="settings.refreshAdminStatus()" />
          <dl v-if="status" class="system-dl">
            <dt>Version</dt>
            <dd>{{ status.version || 'n/a' }}</dd>
            <dt>Started</dt>
            <dd>{{ formatDateTime(status.started_at) || 'n/a' }}</dd>
            <dt>Listening on</dt>
            <dd>{{ status.listen || 'n/a' }}</dd>
            <dt>Restart required</dt>
            <dd>
              {{ status.restart_required ? 'yes' : 'no' }}
              <template v-if="status.restart_reasons.length > 0">
                ({{ status.restart_reasons.join(', ') }})
              </template>
            </dd>
            <dt>Companion</dt>
            <dd>
              <Tag :value="status.companion.state" :severity="status.companion.ready ? 'success' : 'warn'" />
              running: {{ status.companion.running ? 'yes' : 'no' }}
            </dd>
            <dt>Server compression</dt>
            <dd>
              {{ status.compression.enabled ? 'enabled' : 'disabled' }} - provider
              {{ status.compression.provider }} - {{ status.compression.ready ? 'ready' : 'not ready' }}
            </dd>
          </dl>
          <Message v-else-if="!statusError" severity="info" :closable="false">
            Admin status has not loaded yet.
          </Message>
        </div>
      </template>
    </Card>

    <Card>
      <template #title>System configuration</template>
      <template #content>
        <div class="u-col u-gap-3">
          <div v-if="loadingSystem" class="u-col u-gap-2" aria-busy="true" aria-label="Loading system configuration">
            <Skeleton width="40%" height="1rem" />
            <Skeleton width="100%" height="8rem" border-radius="8px" />
          </div>
          <template v-else>
            <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <Button
                label="Refresh system config"
                size="small"
                severity="secondary"
                outlined
                :loading="saving"
                @click="loadSystem"
              />
              <span v-if="response" class="u-muted" style="font-size: 0.78rem">
                Revision {{ response.revision }}
              </span>
            </div>
            <ErrorAlert :error="systemError" title="System configuration error" retry-label="Retry" @retry="loadSystem" />
            <Message v-if="switchRemediation" severity="warn" :closable="false" role="alert">
              <div class="u-col u-gap-1">
                <strong>Multi-user mode needs account passwords</strong>
                <span>
                  Every active account needs a password and no pending invitations for active accounts
                  may remain. Set passwords with Reset password or issue invitations they accept in
                  <RouterLink to="/settings/users">Users</RouterLink>, then save again.
                </span>
                <span v-if="passwordlessAccounts.length > 0">
                  Passwordless active accounts:
                  {{ passwordlessAccounts.map((account) => account.username).join(', ') }}.
                </span>
                <span v-else>
                  No passwordless accounts are listed; check pending invitations or refresh Users.
                </span>
              </div>
            </Message>
            <Message v-if="feedback" severity="success" :closable="false" role="status">
              {{ feedback }}
            </Message>

            <template v-if="response">
              <Fieldset legend="Authentication">
                <div class="u-col u-gap-2" style="max-width: 30rem">
                  <label for="system-auth-mode">Auth mode</label>
                  <Select
                    input-id="system-auth-mode"
                    :model-value="draft.auth_mode"
                    :options="AUTH_MODE_OPTIONS"
                    option-label="label"
                    option-value="value"
                    style="width: 100%"
                    @update:model-value="setDraftAuthMode"
                  />
                  <small class="u-muted">
                    {{ authModeLabel(baseline.auth_mode) }} is active.
                    Single-user mode designates one active admin; loopback clients auto-enter while
                    that admin is passwordless. Multi-user mode enables accounts, invitations, and
                    password sessions; switching requires passwords for active accounts.
                  </small>
                  <div v-if="switchingToSingle" class="u-col u-gap-1">
                    <label for="system-single-account">Single-user administrator</label>
                    <Select
                      input-id="system-single-account"
                      :model-value="singleAccountId"
                      :options="singleAdminOptions"
                      option-label="label"
                      option-value="value"
                      :invalid="attempted && Boolean(fieldErrors.single_account)"
                      :aria-invalid="attempted && Boolean(fieldErrors.single_account)"
                      style="width: 100%"
                      @update:model-value="(value: string | null | undefined) => { singleAccountId = typeof value === 'string' ? value : ''; }"
                    />
                    <small v-if="attempted && fieldErrors.single_account" class="field-error" role="alert">
                      {{ fieldErrors.single_account }}
                    </small>
                    <small class="u-muted">
                      Only the selected active admin can sign in. Other accounts' sessions are revoked;
                      their data and pending invitations stay dormant until multi-user mode is enabled again.
                    </small>
                  </div>
                  <p v-else-if="draft.auth_mode === 'single'" class="u-muted" style="margin: 0; font-size: 0.8rem">
                    Single-user administrator: {{ activeSingleAccountName }}
                  </p>
                  <small v-if="switchingToMulti" class="u-muted">
                    Saving switches to multi-user mode; the single-mode admin needs a password first.
                  </small>
                </div>
              </Fieldset>

              <Fieldset legend="Server and limits">
                <div class="u-grid-fields">
                  <div class="u-col u-gap-1" style="grid-column: 1 / -1">
                    <label for="system-listen-address">Listen address</label>
                    <InputText
                      id="system-listen-address"
                      v-model="draft.server_listen"
                      placeholder="127.0.0.1:8080"
                      :invalid="attempted && Boolean(fieldErrors.server_listen)"
                      :aria-invalid="attempted && Boolean(fieldErrors.server_listen)"
                      style="width: 100%"
                    />
                    <small v-if="attempted && fieldErrors.server_listen" class="field-error" role="alert">
                      {{ fieldErrors.server_listen }}
                    </small>
                  </div>
                  <div v-for="field in NUMERIC_FIELDS" :key="field.key" class="u-col u-gap-1">
                    <label :for="`system-${field.key}`">{{ field.label }}</label>
                    <InputText
                      :id="`system-${field.key}`"
                      v-model="draft[field.key]"
                      type="number"
                      :min="field.min"
                      step="1"
                      :invalid="attempted && Boolean(fieldErrors[field.key])"
                      style="width: 100%"
                    />
                    <small v-if="attempted && fieldErrors[field.key]" class="field-error" role="alert">
                      {{ fieldErrors[field.key] }}
                    </small>
                  </div>
                </div>
                <small class="u-muted" style="display: block; margin-top: 0.4rem">
                  Listen and auth policy changes require a restart; auth mode switches apply live.
                </small>
              </Fieldset>

              <Message
                v-if="attempted && validationErrors.length > 0"
                severity="error"
                :closable="false"
                role="alert"
              >
                Fix {{ validationErrors.length }} issue{{ validationErrors.length === 1 ? '' : 's' }} before saving.
              </Message>

              <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                <Button
                  label="Save system config"
                  size="small"
                  :loading="saving"
                  :disabled="!dirty || saving || validationErrors.length > 0"
                  @click="saveConfig"
                />
                <Button
                  label="Discard changes"
                  size="small"
                  severity="secondary"
                  text
                  :disabled="!dirty || saving"
                  @click="adopt"
                />
                <span class="u-muted" style="font-size: 0.8rem">
                  {{ dirty ? 'Unsaved changes' : 'Saved' }}
                </span>
              </div>
            </template>
            <Message v-else-if="!systemError" severity="info" :closable="false">
              System configuration has not loaded yet.
            </Message>
          </template>
        </div>
      </template>
    </Card>

    <Card>
      <template #title>Admin controls</template>
      <template #content>
        <div class="u-col u-gap-2">
          <div class="u-flex u-gap-2" style="flex-wrap: wrap">
            <Button
              label="Kick all sessions"
              size="small"
              severity="warn"
              outlined
              :loading="controlBusy === 'kick_all'"
              :disabled="controlBusy !== null"
              @click="confirmKickAll"
            />
            <Button
              label="Re-listen"
              size="small"
              severity="secondary"
              outlined
              :loading="controlBusy === 'relisten'"
              :disabled="controlBusy !== null"
              @click="confirmRelisten"
            />
            <Button
              label="Restart server"
              size="small"
              severity="danger"
              outlined
              :loading="controlBusy === 'restart'"
              :disabled="controlBusy !== null"
              @click="confirmRestart"
            />
            <Button
              label="Rotate signing key"
              size="small"
              severity="warn"
              outlined
              :loading="controlBusy === 'rotate_key'"
              :disabled="controlBusy !== null"
              @click="confirmRotateKey"
            />
          </div>
          <strong style="font-size: 0.86rem">Companion</strong>
          <div class="u-flex u-gap-2" style="flex-wrap: wrap">
            <Button
              label="Start companion"
              size="small"
              severity="secondary"
              outlined
              :loading="controlBusy === 'companion_start'"
              :disabled="controlBusy !== null"
              @click="controlCompanion('start')"
            />
            <Button
              label="Stop companion"
              size="small"
              severity="secondary"
              outlined
              :loading="controlBusy === 'companion_stop'"
              :disabled="controlBusy !== null"
              @click="controlCompanion('stop')"
            />
            <Button
              label="Restart companion"
              size="small"
              severity="warn"
              outlined
              :loading="controlBusy === 'companion_restart'"
              :disabled="controlBusy !== null"
              @click="controlCompanion('restart')"
            />
          </div>
          <ErrorAlert :error="controlError" title="Admin control error" />
          <Message v-if="controlFeedback" severity="success" :closable="false" role="status">
            {{ controlFeedback }}
          </Message>
          <span class="u-muted" style="font-size: 0.78rem">
            Control results come from the server; restart/re-listen may mark the configuration
            restart-required.
          </span>
        </div>
      </template>
    </Card>
  </div>
</template>

<style scoped>
.u-grid-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
  gap: 0.75rem;
}
.system-dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.2rem 0.75rem;
  margin: 0;
  font-size: 0.85rem;
}
.system-dl dt {
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.system-dl dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.field-error {
  color: var(--p-message-error-color, #dc2626);
  font-size: 0.8rem;
}
</style>
