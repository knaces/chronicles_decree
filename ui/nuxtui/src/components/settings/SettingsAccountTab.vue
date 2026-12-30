<script setup lang="ts">
// Account settings tab (`/settings/account`): read-only account details with
// derived auth summary, password set/change and sole-account remove-password
// auto-login, session family list with revoke/revoke-others/sign-out, and
// profile reset with keep-connections/keep-secrets options. Self-contained and
// prop-less; state comes from the account/session stores.
import { computed, onMounted, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import FormField from '@/components/container/FormField.vue';
import ULink from '@nuxt/ui/components/Link.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UToggleGroup from '@nuxt/ui/components/ToggleGroup.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import StatusBadge from '@/components/container/StatusBadge.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { formatTimestamp } from '@/components/chat/helpers';
import DialogContainer from '@/components/container/DialogContainer.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import MediaUsageCard from './account/MediaUsageCard.vue';
import ProfileFileCard from './account/ProfileFileCard.vue';
import ShippedDefaultsCard from './account/ShippedDefaultsCard.vue';
import { icons } from '@/design/icons';
import { throttleRetryMessage } from '@/stores/helpers';
import {
  canClearPassword,
  derivedAuthSummary,
  logoutAvailable,
  PASSWORD_MIN_LENGTH,
} from '@/stores/auth-modes';
import FormSection from '@/components/container/FormSection.vue';
import SettingsTabPanel from './SettingsTabPanel.vue';
import { useAccountStore, useLogoutStore, useSessionStore } from '@/stores';
import type { SessionInfo } from '@/contracts/wire.generated';
import type { UiError } from '@/stores';
import {
  buildPasswordChangeBody,
  buildResetProfileMessage,
  buildRevokeOthersMessage,
  buildRevokeSessionMessage,
  CLEAR_PASSWORD_WARNING,
  CURRENT_SESSION_REVOKE_REASON,
  IDLE_LOGOUT_HELP,
  idleLogoutChoices,
  isCurrentSession,
  otherSessionsCount,
  PASSWORD_HELP_PASSWORDED,
  PASSWORD_HELP_PASSWORDLESS,
  PASSWORD_REMOVED_FEEDBACK,
  passwordSuccessFeedback,
  REMOVE_PASSWORD_AVAILABLE_HINT,
  REMOVE_PASSWORD_HINT,
  RESET_PROFILE_DESCRIPTION,
  RESET_PROFILE_FEEDBACK,
  revokeOthersFeedback,
  SESSION_REVOKED_FEEDBACK,
  sessionLabel,
  SIGN_OUT_HIDDEN_NOTE,
  validateClearPassword,
  validatePasswordForm,
  validationError,
} from './account/account-helpers';

const account = useAccountStore();
const session = useSessionStore();
const logout = useLogoutStore();

const row = computed(() => account.account);
const hasPassword = computed(() => row.value?.has_password === true);
const passwordless = computed(() => row.value?.has_password === false);
const derivedStatus = computed(() => derivedAuthSummary(session));

// --- Account details ---------------------------------------------------------

const detailsRefreshing = ref(false);

async function refreshDetails(): Promise<void> {
  if (detailsRefreshing.value) return;
  detailsRefreshing.value = true;
  try {
    await Promise.all([account.loadAccount(true), session.refreshStatus()]);
  } finally {
    detailsRefreshing.value = false;
  }
}

// --- Password set/change/remove ---------------------------------------------

const currentPassword = ref('');
const newPassword = ref('');
const confirmPassword = ref('');
const passwordBusy = ref(false);
const passwordError = ref<UiError | null>(null);
const passwordFeedback = ref<string | null>(null);
const passwordErrorTitle = computed(
  () => throttleRetryMessage(passwordError.value) ?? passwordError.value?.message ?? '',
);

watch([currentPassword, newPassword, confirmPassword], () => {
  if (passwordError.value) passwordError.value = null;
});

async function submitPassword(): Promise<void> {
  if (passwordBusy.value || !row.value) return;
  const wasPasswordless = passwordless.value;
  passwordFeedback.value = null;
  const validation = validatePasswordForm({
    passwordless: wasPasswordless,
    current: currentPassword.value,
    next: newPassword.value,
    confirm: confirmPassword.value,
  });
  if (validation) {
    passwordError.value = validationError(validation);
    return;
  }
  passwordBusy.value = true;
  passwordError.value = null;
  try {
    const result = await account.changePassword(
      buildPasswordChangeBody(wasPasswordless, currentPassword.value, newPassword.value),
    );
    if (!result.ok) {
      passwordError.value = result.error;
      return;
    }
    currentPassword.value = '';
    newPassword.value = '';
    confirmPassword.value = '';
    passwordFeedback.value = passwordSuccessFeedback(wasPasswordless);
  } finally {
    passwordBusy.value = false;
  }
}

const canRemovePassword = computed(() => canClearPassword(session.userCount));

const clearOpen = ref(false);
const clearBusy = ref(false);
const clearCurrentPassword = ref('');
const clearError = ref<UiError | null>(null);
const clearErrorTitle = computed(
  () => throttleRetryMessage(clearError.value) ?? clearError.value?.message ?? '',
);

watch(clearCurrentPassword, () => {
  if (clearError.value) clearError.value = null;
});

function openClearPassword(): void {
  if (!hasPassword.value || !canRemovePassword.value || passwordBusy.value) return;
  clearCurrentPassword.value = '';
  clearError.value = null;
  clearOpen.value = true;
}

function closeClearPassword(): void {
  if (clearBusy.value) return;
  clearOpen.value = false;
  clearCurrentPassword.value = '';
  clearError.value = null;
}

function onClearOpen(open: boolean): void {
  if (!open) {
    closeClearPassword();
    return;
  }
  clearOpen.value = true;
}

async function submitClearPassword(): Promise<void> {
  if (clearBusy.value) return;
  const validation = validateClearPassword(clearCurrentPassword.value);
  if (validation) {
    clearError.value = validationError(validation);
    return;
  }
  clearBusy.value = true;
  clearError.value = null;
  try {
    const result = await account.clearPassword({
      current_password: clearCurrentPassword.value,
    });
    if (!result.ok) {
      clearError.value = result.error;
      return;
    }
    clearOpen.value = false;
    clearCurrentPassword.value = '';
    clearError.value = null;
    passwordFeedback.value = PASSWORD_REMOVED_FEEDBACK;
  } finally {
    clearBusy.value = false;
  }
}

// --- Sessions ----------------------------------------------------------------

const sessions = computed<SessionInfo[]>(() => account.sessions);
const sessionsRefreshing = ref(false);
const sessionsFeedback = ref<string | null>(null);
const revokingId = ref<string | null>(null);
const revokeError = ref<UiError | null>(null);
const pendingRevoke = ref<SessionInfo | null>(null);
const revokeOthersOpen = ref(false);
const revokeOthersBusy = ref(false);
const revokeOthersError = ref<UiError | null>(null);

const othersCount = computed(() =>
  otherSessionsCount(account.sessions, account.currentFamilyId),
);
const sessionsBusy = computed(
  () =>
    sessionsRefreshing.value ||
    account.sessionsLoading ||
    revokingId.value !== null ||
    revokeOthersBusy.value,
);
const revokeMessage = computed(() =>
  pendingRevoke.value ? buildRevokeSessionMessage(pendingRevoke.value) : '',
);
const revokeOthersMessage = computed(() => buildRevokeOthersMessage(othersCount.value));

async function refreshSessions(): Promise<void> {
  if (sessionsRefreshing.value) return;
  sessionsRefreshing.value = true;
  sessionsFeedback.value = null;
  try {
    await account.loadSessions(true);
  } finally {
    sessionsRefreshing.value = false;
  }
}

function openRevokeSession(entry: SessionInfo): void {
  if (isCurrentSession(entry, account.currentFamilyId) || sessionsBusy.value) return;
  revokeError.value = null;
  pendingRevoke.value = entry;
}

function onRevokeOpen(open: boolean): void {
  if (open) return;
  if (revokingId.value !== null) return;
  pendingRevoke.value = null;
  revokeError.value = null;
}

async function confirmRevokeSession(): Promise<void> {
  const target = pendingRevoke.value;
  if (!target || revokingId.value !== null) return;
  revokingId.value = target.id;
  revokeError.value = null;
  sessionsFeedback.value = null;
  try {
    const result = await account.revokeSession(target.id);
    if (!result.ok) {
      revokeError.value = result.error;
      return;
    }
    pendingRevoke.value = null;
    sessionsFeedback.value = SESSION_REVOKED_FEEDBACK;
  } finally {
    revokingId.value = null;
  }
}

function openRevokeOthers(): void {
  if (sessionsBusy.value || othersCount.value === 0) return;
  revokeOthersError.value = null;
  revokeOthersOpen.value = true;
}

function onRevokeOthersOpen(open: boolean): void {
  if (open) return;
  if (revokeOthersBusy.value) return;
  revokeOthersOpen.value = false;
  revokeOthersError.value = null;
}

async function confirmRevokeOthers(): Promise<void> {
  if (revokeOthersBusy.value) return;
  revokeOthersBusy.value = true;
  revokeOthersError.value = null;
  sessionsFeedback.value = null;
  try {
    const result = await account.revokeOtherSessions();
    if (!result.ok) {
      revokeOthersError.value = result.error;
      return;
    }
    revokeOthersOpen.value = false;
    sessionsFeedback.value = revokeOthersFeedback(result.value.revoked);
  } finally {
    revokeOthersBusy.value = false;
  }
}

// --- Log out after inactivity --------------------------------------------------

const idleBusy = ref(false);
const idleError = ref<UiError | null>(null);
const idleItems = computed(() =>
  idleLogoutChoices(row.value?.idle_logout_minutes ?? 0).map(({ label, value }) => ({
    label,
    value: String(value),
  })),
);

async function setIdleLogout(value: unknown): Promise<void> {
  // Pressing the current choice again would leave none.
  if (idleBusy.value || typeof value !== 'string' || value === '') return;
  idleBusy.value = true;
  idleError.value = null;
  try {
    const result = await account.setIdleLogout(Number(value));
    if (!result.ok) idleError.value = result.error;
  } finally {
    idleBusy.value = false;
  }
}

const canSignOut = computed(() =>
  logoutAvailable(session.authStatus, session.account?.has_password),
);
const signOutBusy = ref(false);
const signOutError = ref<UiError | null>(null);

async function signOut(): Promise<void> {
  if (signOutBusy.value) return;
  signOutBusy.value = true;
  signOutError.value = null;
  try {
    if (!(await logout.logOut())) signOutError.value = session.error;
  } finally {
    signOutBusy.value = false;
  }
}

// --- Profile reset -----------------------------------------------------------

const keepConnections = ref(true);
const keepSecrets = ref(true);
const resetOpen = ref(false);
const resetBusy = ref(false);
const resetError = ref<UiError | null>(null);
const resetFeedback = ref<string | null>(null);
useOutcomeToasts({ done: () => passwordFeedback.value, failed: () => passwordError.value?.message });
useOutcomeToasts({ done: () => sessionsFeedback.value, failed: () => signOutError.value?.message });
useOutcomeToasts({ done: () => resetFeedback.value });
const resetMessage = computed(() =>
  buildResetProfileMessage(keepConnections.value, keepSecrets.value),
);

function openResetProfile(): void {
  if (resetBusy.value) return;
  resetError.value = null;
  resetOpen.value = true;
}

function onResetOpen(open: boolean): void {
  if (open) return;
  if (resetBusy.value) return;
  resetOpen.value = false;
  resetError.value = null;
}

async function confirmResetProfile(): Promise<void> {
  if (resetBusy.value) return;
  resetBusy.value = true;
  resetError.value = null;
  resetFeedback.value = null;
  try {
    const result = await account.resetProfile(keepConnections.value, keepSecrets.value);
    if (!result.ok) {
      resetError.value = result.error;
      return;
    }
    resetOpen.value = false;
    resetFeedback.value = RESET_PROFILE_FEEDBACK;
  } finally {
    resetBusy.value = false;
  }
}

onMounted(() => {
  void account.loadAccount();
  void account.loadSessions(true);
});
</script>

<template>
  <SettingsTabPanel sections="account" data-settings-account>
    <!-- Account details -->
    <FormSection title="Account details" :fields="1" data-account-details data-account-tab>
      <template #actions>
          <div class="flex flex-wrap items-center gap-2">
            <span v-if="row" class="text-xs text-muted">
              Updated {{ formatTimestamp(row.updated_at) || 'n/a' }}
            </span>
            <UButton
              class="touch-target touch-square"
              data-account-refresh
              type="button"
              label="Refresh account"
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.refreshCw"
              :loading="detailsRefreshing || account.accountLoading"
              :disabled="detailsRefreshing"
              @click="refreshDetails"
            />
          </div>
      </template>

      <div class="flex flex-col gap-3">
        <UAlert
          v-if="account.accountError"
          data-account-details-error
          color="error"
          variant="subtle"
          :title="account.accountError.message"
          :description="
            account.accountError.requestId
              ? `Request ID: ${account.accountError.requestId}`
              : undefined
          "
          role="alert"
        >
          <template #actions>
            <UButton
              class="touch-target touch-square"
              data-account-details-retry
              type="button"
              label="Retry"
              size="xs"
              color="neutral"
              variant="outline"
              :loading="detailsRefreshing"
              @click="refreshDetails"
            />
          </template>
        </UAlert>

        <div v-if="row" class="flex flex-col gap-3">
          <dl class="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
            <dt class="text-muted">Username</dt>
            <dd class="m-0 min-w-0 break-words text-default">{{ row.username }}</dd>
            <dt class="text-muted">Role</dt>
            <dd class="m-0">
              <UBadge
                :label="row.is_admin ? 'Admin' : 'User'"
                :color="row.is_admin ? 'warning' : 'neutral'"
                variant="subtle"
                size="sm"
              />
            </dd>
            <dt class="text-muted">Auth</dt>
            <dd data-account-derived-auth class="m-0 min-w-0 text-default">{{ derivedStatus }}</dd>
            <dt class="text-muted">Users</dt>
            <dd class="m-0 text-default">{{ session.userCount }}</dd>
            <dt class="text-muted">Status</dt>
            <dd class="m-0"><StatusBadge :tone="row.active ? 'good' : 'off'" :label="row.active ? 'active' : 'inactive'" /></dd>
            <dt class="text-muted">Password</dt>
            <dd class="m-0 text-default">
              {{ row.has_password ? 'set' : 'not set (auto-login local account)' }}
            </dd>
            <dt class="text-muted">Created</dt>
            <dd class="m-0 text-default">{{ formatTimestamp(row.created_at) || 'n/a' }}</dd>
            <dt class="text-muted">Revision</dt>
            <dd class="m-0 text-default">{{ row.revision }}</dd>
          </dl>
          <p class="m-0 text-xs text-muted">
            <template v-if="session.isAdmin">
              Usernames, roles, activation, and admin password resets are managed in
              <ULink to="/server/users" class="text-primary underline">Server &gt; Users</ULink>.
            </template>
            <template v-else>
              Usernames, roles, activation, and admin password resets are managed by an
              administrator.
            </template>
          </p>
        </div>
        <div
          v-else-if="account.accountLoading"
          data-account-details-loading
          class="flex flex-col gap-2"
          aria-busy="true"
          aria-label="Loading account details"
        >
          <USkeleton v-for="n in 5" :key="n" class="h-4 w-2/3" />
        </div>
        <p
          v-else-if="!account.accountError"
          data-account-details-empty
          class="m-0 text-sm text-muted"
        >
          Account details have not loaded yet.
        </p>
      </div>
    </FormSection>

    <!-- Password -->
    <FormSection
      form
      :title="row ? (passwordless ? 'Set password' : 'Change password') : 'Password'"
      :fields="2"
      data-account-password-form
      data-account-tab
    >

      <div v-if="row" class="flex flex-col gap-3">
        <p class="m-0 text-sm text-muted">
          {{ passwordless ? PASSWORD_HELP_PASSWORDLESS : PASSWORD_HELP_PASSWORDED }}
        </p>
        <form class="flex flex-col gap-3" novalidate @submit.prevent="submitPassword">
          <div class="grid max-w-3xl grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField
              v-if="!passwordless"
              label="Current password"
              name="account-current-password"
              required
              class="sm:col-span-2"
            >
              <UInput
                v-model="currentPassword"
                data-account-current-password
                type="password"
                name="current_password"
                autocomplete="current-password"
                placeholder="Current password"
                :disabled="passwordBusy"
                class="w-full"
              />
            </FormField>
            <FormField
              label="New password"
              name="account-new-password"
              required
            >
              <UInput
                v-model="newPassword"
                data-account-new-password
                type="password"
                name="new_password"
                autocomplete="new-password"
                :placeholder="`At least ${PASSWORD_MIN_LENGTH} characters`"
                :disabled="passwordBusy"
                class="w-full"
              />
            </FormField>
            <FormField label="Confirm new password" name="account-confirm-password" required>
              <UInput
                v-model="confirmPassword"
                data-account-confirm-password
                type="password"
                name="confirm_password"
                autocomplete="new-password"
                placeholder="Repeat new password"
                :disabled="passwordBusy"
                class="w-full"
              />
            </FormField>
          </div>

          <UAlert
            v-if="passwordError"
            data-account-password-error
            color="error"
            variant="subtle"
            :title="passwordErrorTitle"
            :description="
              passwordError.requestId ? `Request ID: ${passwordError.requestId}` : undefined
            "
            role="alert"
          />

          <div class="flex flex-wrap items-center gap-2">
            <UButton
              class="touch-target touch-square"
              data-account-password-submit
              type="submit"
              :label="passwordless ? 'Set password' : 'Change password'"
              :loading="passwordBusy"
              :disabled="passwordBusy"
            />
            <template v-if="hasPassword">
              <UButton
                class="touch-target touch-square"
                data-account-password-remove
                type="button"
                label="Remove password (auto-login)"
                size="sm"
                color="error"
                variant="outline"
                :disabled="!canRemovePassword || passwordBusy"
                :title="!canRemovePassword ? REMOVE_PASSWORD_HINT : undefined"
                @click="openClearPassword"
              />
              <span
                v-if="!canRemovePassword"
                data-account-password-remove-hint
                class="text-xs text-muted"
              >
                {{ REMOVE_PASSWORD_HINT }}
              </span>
              <span v-else class="text-xs text-muted">
                {{ REMOVE_PASSWORD_AVAILABLE_HINT }}
              </span>
            </template>
          </div>
        </form>
      </div>
      <p
        v-else-if="account.accountLoading"
        data-account-password-loading
        class="m-0 text-sm text-muted"
      >
        Loading account details...
      </p>
      <p v-else data-account-password-empty class="m-0 text-sm text-muted">
        Account details have not loaded yet.
      </p>
    </FormSection>

    <!-- Sessions -->
    <FormSection title="Sessions" data-account-sessions data-account-tab>
      <template #actions>
          <div class="flex flex-wrap items-center gap-2">
            <UButton
              class="touch-target touch-square"
              data-account-sessions-refresh
              type="button"
              label="Refresh sessions"
              size="xs"
              color="neutral"
              variant="outline"
              :icon="icons.refreshCw"
              :loading="sessionsRefreshing || account.sessionsLoading"
              :disabled="sessionsRefreshing"
              @click="refreshSessions"
            />
            <UButton
              class="touch-target touch-square"
              data-account-revoke-others
              type="button"
              label="Revoke other sessions"
              size="xs"
              color="error"
              variant="outline"
              :disabled="sessionsBusy || othersCount === 0"
              :title="othersCount === 0 ? 'No other sessions to revoke' : undefined"
              @click="openRevokeOthers"
            />
            <UButton
              class="touch-target touch-square"
              v-if="canSignOut"
              data-account-signout
              type="button"
              label="Log out"
              size="xs"
              color="error"
              variant="ghost"
              :loading="signOutBusy"
              :disabled="signOutBusy"
              @click="signOut"
            />
            <span v-else data-account-signout-hidden class="text-xs text-muted">
              {{ SIGN_OUT_HIDDEN_NOTE }}
            </span>
          </div>
      </template>

      <div class="flex flex-col gap-3">
        <FormField
          v-if="row?.has_password"
          label="Log out after inactivity"
          name="account-idle-logout"
          :help="IDLE_LOGOUT_HELP"
          :error="idleError?.message"
          data-account-idle-logout
        >
          <UToggleGroup
            :items="idleItems"
            :model-value="String(row.idle_logout_minutes)"
            aria-label="Log out after inactivity"
            variant="outline"
            size="sm"
            class="flex-wrap"
            :disabled="idleBusy"
            :ui="{ item: 'touch-target' }"
            @update:model-value="setIdleLogout"
          />
        </FormField>
        <UAlert
          v-if="signOutError"
          data-account-signout-error
          color="error"
          variant="subtle"
          :title="signOutError.message"
          :description="
            signOutError.requestId ? `Request ID: ${signOutError.requestId}` : undefined
          "
          role="alert"
        />
        <UAlert
          v-if="account.sessionsError"
          data-account-sessions-error
          color="error"
          variant="subtle"
          :title="account.sessionsError.message"
          :description="
            account.sessionsError.requestId
              ? `Request ID: ${account.sessionsError.requestId}`
              : undefined
          "
          role="alert"
        >
          <template #actions>
            <UButton
              class="touch-target touch-square"
              data-account-sessions-retry
              type="button"
              label="Retry"
              size="xs"
              color="neutral"
              variant="outline"
              :loading="sessionsRefreshing"
              @click="refreshSessions"
            />
          </template>
        </UAlert>

        <div
          v-if="account.sessionsLoading && sessions.length === 0"
          data-account-sessions-loading
          class="flex flex-col gap-2"
          aria-busy="true"
          aria-label="Loading sessions"
        >
          <USkeleton class="h-12 w-full rounded-md" />
          <USkeleton class="h-12 w-full rounded-md" />
        </div>
        <p
          v-else-if="sessions.length === 0"
          data-account-sessions-empty
          class="m-0 text-sm text-muted"
        >
          No sessions reported.
        </p>
        <ul v-else class="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,26rem),1fr))] gap-2 p-0">
          <li
            v-for="entry in sessions"
            :key="entry.id"
            data-account-session-row
            :data-session-id="entry.id"
            :data-current="
              isCurrentSession(entry, account.currentFamilyId) ? 'true' : 'false'
            "
            class="flex flex-wrap items-center gap-2 rounded-md border border-default p-3"
          >
            <div class="flex min-w-0 flex-1 flex-col gap-1">
              <div class="flex flex-wrap items-center gap-2">
                <strong class="min-w-0 break-words text-sm font-medium text-highlighted">
                  {{ sessionLabel(entry) }}
                </strong>
                <UBadge
                  v-if="isCurrentSession(entry, account.currentFamilyId)"
                  data-account-session-current
                  label="Current"
                  color="success"
                  variant="subtle"
                  size="sm"
                />
              </div>
              <span
                v-if="entry.bound_ip_prefix || entry.bound_user_agent_hash"
                class="break-words text-xs text-muted"
              >
                <template v-if="entry.bound_ip_prefix">From {{ entry.bound_ip_prefix }}</template>
                <template v-if="entry.bound_ip_prefix && entry.bound_user_agent_hash"> - </template>
                <template v-if="entry.bound_user_agent_hash">
                  <span :title="entry.bound_user_agent_hash">
                    browser {{ entry.bound_user_agent_hash.slice(0, 12) }}
                  </span>
                </template>
              </span>
              <span class="break-words text-xs text-muted">
                <template v-if="entry.issued_at">
                  Last used {{ formatTimestamp(entry.issued_at) || 'n/a' }}
                </template>
                <template v-if="entry.expires_at">
                  - expires {{ formatTimestamp(entry.expires_at) || 'n/a' }}
                </template>
              </span>
            </div>
            <UTooltip
              :text="
                isCurrentSession(entry, account.currentFamilyId)
                  ? CURRENT_SESSION_REVOKE_REASON
                  : 'Revoke session'
              "
            >
              <UButton
                class="touch-target touch-square"
                data-account-session-revoke
                type="button"
                label="Revoke"
                size="xs"
                color="error"
                variant="outline"
                :disabled="isCurrentSession(entry, account.currentFamilyId) || sessionsBusy"
                :loading="revokingId === entry.id"
                :title="
                  isCurrentSession(entry, account.currentFamilyId)
                    ? CURRENT_SESSION_REVOKE_REASON
                    : undefined
                "
                :aria-label="`Revoke session ${sessionLabel(entry)}`"
                @click="openRevokeSession(entry)"
              />
            </UTooltip>
          </li>
        </ul>
      </div>
    </FormSection>

    <MediaUsageCard />

    <ProfileFileCard />

    <ShippedDefaultsCard />

    <!-- Reset profile -->
    <FormSection form title="Reset profile" closed data-account-reset-profile data-account-tab>

      <div class="flex flex-col gap-3">
        <p data-account-reset-description class="m-0 text-sm text-muted">
          {{ RESET_PROFILE_DESCRIPTION }}
        </p>
        <div class="flex flex-col gap-2">
          <UCheckbox
            data-account-reset-keep-connections
            :model-value="keepConnections"
            label="Keep connections"
            description="Keep API connections and connection role assignments"
            @update:model-value="(value) => { keepConnections = value === true; }"
          />
          <UCheckbox
            data-account-reset-keep-secrets
            :model-value="keepSecrets"
            label="Keep secrets"
            description="Keep API secrets and their API references"
            @update:model-value="(value) => { keepSecrets = value === true; }"
          />
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <UButton
            class="touch-target touch-square"
            data-account-reset-open
            type="button"
            label="Reset profile..."
            size="sm"
            color="error"
            :loading="resetBusy"
            :disabled="resetBusy"
            @click="openResetProfile"
          />
          <span class="text-xs text-muted">
            A confirm dialog names the deleted and kept content before anything is removed.
          </span>
        </div>
      </div>
    </FormSection>

    <!-- Remove password confirmation -->
    <DialogContainer
      mode="modal"
      :open="clearOpen"
      title="Remove password (auto-login)"
      :closable="!clearBusy"
      :dismissible="!clearBusy"
      @update:open="onClearOpen"
    >
      <template #body>
        <div data-account-clear-dialog class="flex flex-col gap-3 p-3">
          <UAlert
            color="warning"
            variant="subtle"
            title="Only allowed with a single account"
            :description="CLEAR_PASSWORD_WARNING"
          />
          <form class="flex flex-col gap-3" novalidate @submit.prevent="submitClearPassword">
            <FormField label="Current password" name="account-clear-current-password" required>
              <UInput
                v-model="clearCurrentPassword"
                data-account-clear-current-password
                type="password"
                name="current_password"
                autocomplete="current-password"
                placeholder="Current password"
                :disabled="clearBusy"
                class="w-full"
              />
            </FormField>
            <UAlert
              v-if="clearError"
              data-account-clear-error
              color="error"
              variant="subtle"
              :title="clearErrorTitle"
              :description="
                clearError.requestId ? `Request ID: ${clearError.requestId}` : undefined
              "
              role="alert"
            />
          </form>
        </div>
      </template>
      <template #footer>
        <div class="flex flex-wrap justify-end gap-2 border-t border-default p-2">
          <UButton
            class="touch-target touch-square"
            data-account-clear-cancel
            type="button"
            label="Cancel"
            color="neutral"
            variant="ghost"
            :disabled="clearBusy"
            @click="closeClearPassword"
          />
          <UButton
            class="touch-target touch-square"
            data-account-clear-submit
            type="button"
            label="Remove password"
            color="error"
            :loading="clearBusy"
            :disabled="clearBusy"
            @click="submitClearPassword"
          />
        </div>
      </template>
    </DialogContainer>

    <!-- Revoke session confirmation -->
    <ConfirmDialog
      :open="pendingRevoke !== null"
      title="Revoke session"
      :message="revokeMessage"
      confirm-label="Revoke session"
      cancel-label="Cancel"
      destructive
      :busy="revokingId !== null"
      :error="revokeError ? revokeError.message : null"
      @update:open="onRevokeOpen"
      @confirm="confirmRevokeSession"
    />

    <!-- Revoke other sessions confirmation -->
    <ConfirmDialog
      :open="revokeOthersOpen"
      title="Revoke other sessions"
      :message="revokeOthersMessage"
      confirm-label="Revoke others"
      cancel-label="Cancel"
      destructive
      :busy="revokeOthersBusy"
      :error="revokeOthersError ? revokeOthersError.message : null"
      @update:open="onRevokeOthersOpen"
      @confirm="confirmRevokeOthers"
    />

    <!-- Reset profile confirmation -->
    <ConfirmDialog
      :open="resetOpen"
      title="Reset profile" closed
      :message="resetMessage"
      confirm-label="Reset profile"
      cancel-label="Cancel"
      destructive
      :busy="resetBusy"
      :error="resetError ? resetError.message : null"
      @update:open="onResetOpen"
      @confirm="confirmResetProfile"
    />
  </SettingsTabPanel>
</template>
