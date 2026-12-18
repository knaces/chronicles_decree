<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { RouterLink } from 'vue-router';
import {
  Button,
  Card,
  Checkbox,
  Dialog,
  Message,
  Password,
  Skeleton,
  Tag,
} from 'openvue';
import { useSessionStore, useSettingsStore } from '@/stores';
import type { SessionInfo } from '@/contracts/wire.generated';
import type { UiError } from '@/stores';
import { formatDateTime } from '@/composables/format';
import { useConfirmAction } from '@/composables/useConfirmAction';
import { useLogout } from '@/composables/useLogout';
import { useSettingsDraftGuard } from '@/composables/useSettingsDraftGuard';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';
import SettingsEditorShell from '@/components/settings/SettingsEditorShell.vue';
import {
  canClearPassword,
  derivedAuthSummary,
  logoutAvailable,
  passwordLengthError,
} from '@/app/auth-modes';

// Account page: account identity summary (read-only), password change
// (current + new required; success revokes all session families), remove
// password (sole-account auto-login), sessions list/revoke/revoke others,
// sign out, and profile reset with explicit keep-connections/keep-secrets
// flags and confirm naming deleted content.

const session = useSessionStore();
const settings = useSettingsStore();
const confirmAction = useConfirmAction();
const { logout, loggingOut } = useLogout();

const account = computed(() => session.account ?? settings.account);
const accountError = computed<UiError | null>(() => settings.errorFor('account'));
const accountLoading = ref(false);
const passwordless = computed(() => account.value?.has_password === false);
const hasPassword = computed(() => account.value?.has_password === true);
const derivedStatus = computed(() => derivedAuthSummary(session));
const canRemovePassword = computed(() => canClearPassword(session.userCount));
const canSignOut = computed(() => logoutAvailable(session.authStatus, account.value?.has_password));

async function refreshAccount(): Promise<void> {
  accountLoading.value = true;
  try {
    await settings.refreshAccount();
  } finally {
    accountLoading.value = false;
  }
}

// --- Password ----------------------------------------------------------------

const currentPassword = ref('');
const newPassword = ref('');
const confirmPassword = ref('');
const passwordBusy = ref(false);
const passwordLocalError = ref<string | null>(null);
const passwordFeedback = ref<string | null>(null);

const passwordError = computed<UiError | null>(() => {
  if (passwordLocalError.value) {
    return { message: passwordLocalError.value, code: 'validation' };
  }
  return settings.errorFor('accountPassword');
});

function validatePasswordForm(): string | null {
  if (!passwordless.value && currentPassword.value.length === 0) return 'Enter your current password';
  if (newPassword.value.length === 0) return 'Enter a new password';
  const lengthError = passwordLengthError(newPassword.value);
  if (lengthError) return lengthError;
  if (newPassword.value !== confirmPassword.value) return 'New password and confirmation do not match';
  if (
    !passwordless.value &&
    newPassword.value === currentPassword.value
  ) {
    return 'New password must differ from the current password';
  }
  return null;
}

async function updatePassword(): Promise<boolean> {
  if (passwordBusy.value) return false;
  passwordLocalError.value = validatePasswordForm();
  passwordFeedback.value = null;
  if (passwordLocalError.value) return false;
  passwordBusy.value = true;
  try {
    const wasPasswordless = passwordless.value;
    const ok = await settings.updatePassword({
      current_password: wasPasswordless ? '' : currentPassword.value,
      new_password: newPassword.value,
    });
    if (ok) {
      currentPassword.value = '';
      newPassword.value = '';
      confirmPassword.value = '';
      passwordFeedback.value = wasPasswordless
        ? 'Initial password set. All session families were revoked; sign in with the new password.'
        : 'Password updated. All session families were revoked; sign in again with the new password.';
      void session.refreshStatus();
      void settings.refreshAccount();
    }
    return ok;
  } finally {
    passwordBusy.value = false;
  }
}

function discardPasswordForm(): void {
  currentPassword.value = '';
  newPassword.value = '';
  confirmPassword.value = '';
  passwordLocalError.value = null;
}

// --- Remove password (sole-account auto-login) -------------------------------

const clearOpen = ref(false);
const clearBusy = ref(false);
const clearPasswordValue = ref('');
const clearLocalError = ref<string | null>(null);

const clearError = computed<UiError | null>(() => {
  if (clearLocalError.value) {
    return { message: clearLocalError.value, code: 'validation' };
  }
  return settings.errorFor('accountPassword');
});

function openClearPassword(): void {
  if (!canRemovePassword.value || !hasPassword.value) return;
  settings.clearError('accountPassword');
  clearPasswordValue.value = '';
  clearLocalError.value = null;
  clearOpen.value = true;
}

async function submitClearPassword(): Promise<boolean> {
  if (clearBusy.value) return false;
  clearLocalError.value = null;
  if (clearPasswordValue.value.length === 0) {
    clearLocalError.value = 'Enter your current password';
    return false;
  }
  clearBusy.value = true;
  try {
    const ok = await settings.clearPassword({ current_password: clearPasswordValue.value });
    if (!ok) return false;
    clearOpen.value = false;
    clearPasswordValue.value = '';
    passwordFeedback.value =
      'Password removed. This machine signs in automatically while this is the only account; sign out is hidden.';
    void session.refreshStatus();
    void settings.refreshAccount();
    return true;
  } finally {
    clearBusy.value = false;
  }
}

const passwordDirty = computed(
  () =>
    currentPassword.value.length > 0 ||
    newPassword.value.length > 0 ||
    confirmPassword.value.length > 0,
);
const passwordCanSave = computed(
  () =>
    (passwordless.value || currentPassword.value.length > 0) &&
    newPassword.value.length > 0 &&
    confirmPassword.value.length > 0,
);

useSettingsDraftGuard({
  id: 'account',
  label: 'Password form',
  dirty: () => passwordDirty.value,
  save: updatePassword,
  discard: discardPasswordForm,
});

// --- Sessions ----------------------------------------------------------------

const sessionsBusy = ref(false);
const revokingId = ref<string | null>(null);
const sessionsFeedback = ref<string | null>(null);
const sessionsError = computed<UiError | null>(() => settings.errorFor('sessions'));
const sessions = computed<SessionInfo[]>(() => settings.sessions);
const sessionsLoading = computed(() => sessionsBusy.value && sessions.value.length === 0);

async function loadSessions(): Promise<void> {
  sessionsBusy.value = true;
  sessionsFeedback.value = null;
  try {
    await settings.refreshSessions();
  } finally {
    sessionsBusy.value = false;
  }
}

function sessionLabel(entry: SessionInfo): string {
  if (entry.device_id) return `Device ${entry.device_id}`;
  return entry.id;
}

function confirmRevokeSession(entry: SessionInfo): void {
  confirmAction({
    header: 'Revoke session',
    message: `Revoke session "${sessionLabel(entry)}"? That device is signed out immediately and must authenticate again.`,
    acceptLabel: 'Revoke session',
    destructive: true,
    accept: async () => {
      if (revokingId.value) return;
      revokingId.value = entry.id;
      sessionsFeedback.value = null;
      try {
        const ok = await settings.revokeSession(entry.id);
        if (ok) sessionsFeedback.value = 'Session revoked.';
      } finally {
        revokingId.value = null;
      }
    },
  });
}

function confirmRevokeOthers(): void {
  const others = sessions.value.filter((entry) => entry.current !== true).length;
  confirmAction({
    header: 'Revoke other sessions',
    message: `Revoke ${others} other session${others === 1 ? '' : 's'}? Every other device is signed out immediately; this session stays active.`,
    acceptLabel: 'Revoke others',
    destructive: true,
    accept: async () => {
      if (sessionsBusy.value) return;
      sessionsBusy.value = true;
      sessionsFeedback.value = null;
      try {
        const res = await settings.revokeOtherSessions();
        if (res) {
          sessionsFeedback.value = `Revoked ${res.revoked} other session${res.revoked === 1 ? '' : 's'}.`;
        }
      } finally {
        sessionsBusy.value = false;
      }
    },
  });
}

// --- Profile reset -----------------------------------------------------------

const keepConnections = ref(true);
const keepSecrets = ref(true);
const resetting = ref(false);
const resetDone = ref(false);
const localResetError = ref<UiError | null>(null);

const resetError = computed<UiError | null>(() => localResetError.value ?? settings.errorFor('profileReset'));

const deletedContent = computed(() => {
  const items = [
    'profile config overrides, guided overrides, and seeded defaults (missing seeds are reapplied)',
    'libraries: universes, characters, lorebooks, promptbook entries, and quick replies (shipped templates are reapplied)',
    'browser compression, image, scroll, queue, and UI-state rows for this profile',
  ];
  if (!keepConnections.value) {
    items.push('all API connections and connection role assignments');
  }
  if (!keepSecrets.value) {
    items.push('all API secrets and their API references');
  }
  return items;
});

function confirmReset(): void {
  if (resetting.value) return;
  const list = deletedContent.value.map((item) => `- ${item}`).join('\n');
  const kept = [
    keepConnections.value ? 'API connections and connection roles are kept' : null,
    keepSecrets.value ? 'API secrets are kept' : null,
  ]
    .filter((entry): entry is string => entry !== null)
    .join('; ');
  confirmAction({
    header: 'Reset profile',
    message: `Reset this profile? The following are deleted and cannot be recovered:\n${list}\n\n${kept || 'Connections and secrets are cleared.'}`,
    acceptLabel: 'Reset profile',
    destructive: true,
    accept: async () => {
      resetting.value = true;
      resetDone.value = false;
      localResetError.value = null;
      try {
        const ok = await settings.resetProfile(keepConnections.value, keepSecrets.value);
        if (ok) {
          resetDone.value = true;
          await Promise.all([settings.refreshAccount(), settings.refreshSessions()]);
        } else {
          localResetError.value = settings.errorFor('profileReset') ?? {
            message: 'Profile reset failed',
            code: 'error',
          };
        }
      } finally {
        resetting.value = false;
      }
    },
  });
}

async function signOut(): Promise<void> {
  await logout();
}

onMounted(() => {
  void refreshAccount();
  void settings.refreshSessions();
});
</script>

<template>
  <SettingsEditorShell
    :dirty="passwordDirty"
    :saving="passwordBusy"
    :error="passwordError"
    :can-save="passwordCanSave"
    :save-label="passwordless ? 'Set password' : 'Change password'"
    error-title="Password update failed"
    @save="updatePassword"
    @cancel="discardPasswordForm"
    @retry="updatePassword"
  >
    <Card>
      <template #title>Account details</template>
      <template #content>
        <div class="u-col u-gap-3">
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <Button
              label="Refresh account"
              size="small"
              severity="secondary"
              outlined
              :loading="accountLoading"
              @click="refreshAccount"
            />
            <span v-if="account" class="u-muted" style="font-size: 0.8rem">
              Updated {{ formatDateTime(account.updated_at) || 'n/a' }}
            </span>
          </div>
          <ErrorAlert :error="accountError" title="Account error" retry-label="Retry" @retry="refreshAccount" />

          <dl v-if="account" class="account-dl">
            <dt>Username</dt>
            <dd>{{ account.username }}</dd>
            <dt>Role</dt>
            <dd>
              <Tag
                :value="account.is_admin ? 'admin' : 'user'"
                :severity="account.is_admin ? 'warn' : 'secondary'"
              />
            </dd>
            <dt>Auth</dt>
            <dd>{{ derivedStatus }}</dd>
            <dt>Users</dt>
            <dd>{{ session.userCount }}</dd>
            <dt>Status</dt>
            <dd>{{ account.active ? 'active' : 'inactive' }}</dd>
            <dt>Password</dt>
            <dd>{{ account.has_password ? 'set' : 'not set (auto-login local account)' }}</dd>
            <dt>Created</dt>
            <dd>{{ formatDateTime(account.created_at) || 'n/a' }}</dd>
            <dt>Revision</dt>
            <dd>{{ account.revision }}</dd>
          </dl>
          <Skeleton v-else-if="accountLoading" width="100%" height="4rem" border-radius="6px" />
          <Message v-else severity="info" :closable="false">
            Account details have not loaded yet.
          </Message>
          <span class="u-muted" style="font-size: 0.8rem">
            <template v-if="session.isAdmin">
              Usernames, roles, activation, and admin password resets are managed on the
              <RouterLink to="/users">Users page</RouterLink>.
            </template>
            <template v-else>
              Usernames, roles, activation, and admin password resets are managed by an
              administrator.
            </template>
          </span>
        </div>
      </template>
    </Card>

    <Card>
      <template #title>{{ passwordless ? 'Set password' : 'Change password' }}</template>
      <template #content>
        <div class="u-col u-gap-3">
          <p class="u-muted" style="margin: 0; font-size: 0.82rem">
            <template v-if="passwordless">
              This account has no password yet. Setting an initial password requires no current
              password; it revokes every session family and makes password sign-in required.
            </template>
            <template v-else>
              Passwords are write-only and never shown after saving. Both the current password and the
              new password are required. A successful change revokes every session family, including
              this one, so sign in again afterward.
            </template>
          </p>
          <Message v-if="passwordFeedback" severity="success" :closable="false" role="status">
            {{ passwordFeedback }}
          </Message>
          <div class="u-grid-fields">
            <div v-if="!passwordless" class="u-col u-gap-1">
              <label for="account-current-password">Current password <span aria-hidden="true">*</span></label>
              <Password
                input-id="account-current-password"
                :model-value="currentPassword"
                :feedback="false"
                toggle-mask
                placeholder="Current password"
                style="width: 100%"
                @update:model-value="(value: string | null | undefined) => { currentPassword = value ?? ''; }"
              />
            </div>
            <div class="u-col u-gap-1">
              <label for="account-new-password">New password <span aria-hidden="true">*</span></label>
              <Password
                input-id="account-new-password"
                :model-value="newPassword"
                :feedback="false"
                toggle-mask
                placeholder="Write-only new password"
                style="width: 100%"
                @update:model-value="(value: string | null | undefined) => { newPassword = value ?? ''; }"
              />
            </div>
            <div class="u-col u-gap-1">
              <label for="account-confirm-password">Confirm new password <span aria-hidden="true">*</span></label>
              <Password
                input-id="account-confirm-password"
                :model-value="confirmPassword"
                :feedback="false"
                toggle-mask
                placeholder="Repeat new password"
                style="width: 100%"
                @update:model-value="(value: string | null | undefined) => { confirmPassword = value ?? ''; }"
              />
            </div>
          </div>
          <div v-if="hasPassword" class="u-col u-gap-1">
            <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <Button
                label="Remove password (auto-login)"
                size="small"
                severity="danger"
                outlined
                :disabled="!canRemovePassword"
                :title="canRemovePassword ? undefined : 'Remove all other users first'"
                @click="openClearPassword"
              />
              <span v-if="!canRemovePassword" class="u-muted" style="font-size: 0.8rem">
                Remove all other users first
              </span>
              <span v-else class="u-muted" style="font-size: 0.8rem">
                Only available while this is the sole account; auto-login resumes on this machine.
              </span>
            </div>
          </div>
        </div>
      </template>
    </Card>

    <Card>
      <template #title>Sessions</template>
      <template #content>
        <div class="u-col u-gap-3">
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <Button
              label="Refresh sessions"
              size="small"
              severity="secondary"
              outlined
              :loading="sessionsBusy"
              @click="loadSessions"
            />
            <Button
              label="Revoke other sessions"
              size="small"
              severity="danger"
              outlined
              :disabled="sessionsBusy || sessions.filter((entry) => entry.current !== true).length === 0"
              @click="confirmRevokeOthers"
            />
            <Button
              v-if="canSignOut"
              label="Sign out"
              size="small"
              severity="danger"
              text
              :loading="loggingOut"
              @click="signOut"
            />
            <span v-else class="u-muted" style="font-size: 0.8rem">
              Auto-login is active while this is the only account and it has no password; sign out
              is hidden.
            </span>
            <span v-if="sessionsFeedback" class="u-muted" role="status" style="font-size: 0.8rem">
              {{ sessionsFeedback }}
            </span>
          </div>
          <ErrorAlert :error="sessionsError" title="Sessions error" retry-label="Retry" @retry="loadSessions" />
          <div v-if="sessionsLoading" class="u-col u-gap-2" aria-busy="true" aria-label="Loading sessions">
            <Skeleton width="100%" height="3rem" border-radius="6px" />
            <Skeleton width="100%" height="3rem" border-radius="6px" />
          </div>
          <Message v-else-if="sessions.length === 0" severity="info" :closable="false">
            No sessions reported.
          </Message>
          <ul v-else class="session-list">
            <li
              v-for="entry in sessions"
              :key="entry.id"
              class="session-row u-flex u-gap-2"
              style="align-items: center; flex-wrap: wrap"
            >
              <div class="u-col u-grow" style="min-width: 12rem">
                <span class="u-flex u-gap-1" style="align-items: center; flex-wrap: wrap">
                  <strong>{{ sessionLabel(entry) }}</strong>
                  <Tag v-if="entry.current === true" value="Current" severity="success" />
                  <Tag :value="`generation ${entry.generation}`" severity="secondary" />
                </span>
                <span class="u-muted session-meta">
                  <template v-if="entry.bound_ip_prefix">IP prefix {{ entry.bound_ip_prefix }}</template>
                  <template v-if="entry.bound_user_agent_hash">
                    - UA hash {{ entry.bound_user_agent_hash.slice(0, 12) }}
                  </template>
                </span>
                <span class="u-muted session-meta">
                  Created {{ formatDateTime(entry.created_at) || 'n/a' }}
                  <template v-if="entry.issued_at"> - issued {{ formatDateTime(entry.issued_at) }}</template>
                  <template v-if="entry.expires_at"> - expires {{ formatDateTime(entry.expires_at) }}</template>
                </span>
              </div>
              <Button
                label="Revoke"
                size="small"
                severity="danger"
                outlined
                :disabled="entry.current === true || revokingId !== null || sessionsBusy"
                :loading="revokingId === entry.id"
                :title="entry.current === true ? 'Use Sign out to end the current session' : undefined"
                :aria-label="`Revoke session ${sessionLabel(entry)}`"
                @click="confirmRevokeSession(entry)"
              />
            </li>
          </ul>
        </div>
      </template>
    </Card>

    <Card>
      <template #title>Reset profile</template>
      <template #content>
        <div class="u-col u-gap-3">
          <p class="u-muted" style="margin: 0; font-size: 0.84rem">
            Reset clears this profile's configuration, seeded defaults, guided overrides, libraries
            (universes, characters, lorebooks, promptbook entries, and quick replies), compression
            and media defaults, and UI-state rows. Missing seeds and shipped templates are
            reapplied. Credentials (connections and secrets) are kept by default unless unchecked
            below; account credentials are never affected.
          </p>
          <div class="u-col u-gap-2">
            <label for="account-reset-keep-connections" class="u-flex u-gap-2" style="align-items: center">
              <Checkbox
                input-id="account-reset-keep-connections"
                :model-value="keepConnections"
                binary
                @update:model-value="(value: unknown) => { keepConnections = Boolean(value); }"
              />
              Keep API connections and connection role assignments
            </label>
            <label for="account-reset-keep-secrets" class="u-flex u-gap-2" style="align-items: center">
              <Checkbox
                input-id="account-reset-keep-secrets"
                :model-value="keepSecrets"
                binary
                @update:model-value="(value: unknown) => { keepSecrets = Boolean(value); }"
              />
              Keep API secrets and their API references
            </label>
          </div>
          <ErrorAlert :error="resetError" title="Profile reset failed" />
          <Message v-if="resetDone" severity="success" :closable="false" role="status">
            Profile reset complete. Defaults were reapplied; this window refreshed its data.
          </Message>
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <Button
              label="Reset profile..."
              size="small"
              severity="danger"
              :loading="resetting"
              :disabled="resetting"
              @click="confirmReset"
            />
            <span class="u-muted" style="font-size: 0.78rem">
              A confirm dialog names the deleted and kept content before anything is removed.
            </span>
          </div>
        </div>
      </template>
    </Card>

    <!-- Remove password confirmation -->
    <Dialog
      :visible="clearOpen"
      modal
      header="Remove password (auto-login)"
      :style="{ width: 'min(30rem, 94vw)' }"
      @update:visible="(value: boolean) => { if (!value) clearOpen = false; }"
    >
      <div class="u-col u-gap-3">
        <ErrorAlert :error="clearError" title="Password removal failed" />
        <Message severity="warn" :closable="false">
          Remove this account's password? This is only allowed while no other users exist. Your
          current session stays signed in; this machine then signs in automatically and sign out is
          hidden.
        </Message>
        <div class="u-col u-gap-1">
          <label for="account-clear-current-password">
            Current password <span aria-hidden="true">*</span>
          </label>
          <Password
            input-id="account-clear-current-password"
            :model-value="clearPasswordValue"
            :feedback="false"
            toggle-mask
            :disabled="clearBusy"
            placeholder="Current password"
            style="width: 100%"
            @update:model-value="(value: string | null | undefined) => { clearPasswordValue = value ?? ''; }"
          />
        </div>
      </div>
      <template #footer>
        <div class="u-flex u-gap-2" style="justify-content: flex-end; flex-wrap: wrap">
          <Button label="Cancel" severity="secondary" text :disabled="clearBusy" @click="clearOpen = false" />
          <Button
            label="Remove password"
            severity="danger"
            :loading="clearBusy"
            :disabled="clearBusy"
            @click="submitClearPassword"
          />
        </div>
      </template>
    </Dialog>
  </SettingsEditorShell>
</template>

<style scoped>
.u-grid-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
  gap: 0.75rem;
}
.account-dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.2rem 0.75rem;
  margin: 0;
  font-size: 0.86rem;
}
.account-dl dt {
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.account-dl dd {
  margin: 0;
}
.session-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.session-row {
  padding: 0.45rem 0.55rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  border-radius: 6px;
}
.session-meta {
  font-size: 0.78rem;
  overflow-wrap: anywhere;
}
</style>
