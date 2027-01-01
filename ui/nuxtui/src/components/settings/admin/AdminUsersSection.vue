<script setup lang="ts">
// Admin Users section: account list with role/state tags, active-passworded or
// inactive pending-invite creation (actor_password shown unless the actor is
// known to have a password, locally required only when known passwordless,
// sent only when non-empty), edit with self role/active/delete guards,
// one-time invitation reveal, password reset, sole-account clear password
// confirmation (derived auth + audit refresh), signing one account out, and
// delete confirmations. A row shows what the account holds and uses in counts
// and sizes only, and offers the actions that can apply to it.
// Server guard conflicts surface inline in the owning dialog/confirm.
import { computed, onMounted, reactive, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import WithHelp from '@/components/container/WithHelp.vue';
import FormField from '@/components/container/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import ULink from '@nuxt/ui/components/Link.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import ConfigUnitField from '@/components/config-form/ConfigUnitField.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import { copyToClipboard } from '@/components/context/context-helpers';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import type { Account, InvitationResponse } from '@/contracts/wire.generated';
import {
  PASSWORD_MIN_LENGTH,
  actorPasswordFieldVisible,
  actorPasswordRequired,
  isSelfAccount,
} from '@/stores/auth-modes';
import { useAccountStore, useAdminStore, useSessionStore } from '@/stores';
import {
  CREATE_INVITE_NOTE,
  EDIT_GUARD_HINT,
  EDIT_PENDING_INVITE_HINT,
  EDIT_SELF_HINT,
  INVITATION_COPY_ONCE_WARNING,
  accountDeletedFeedback,
  accountStateTags,
  accountUpdatedFeedback,
  actorPasswordHelp,
  buildClearPasswordBody,
  buildCreateAccountBody,
  buildResetPasswordBody,
  buildUpdateAccountBody,
  canClearAccountPassword,
  canIssueInvitation,
  clearPasswordBlockedReason,
  clearPasswordConfirmMessage,
  clearPasswordFeedback,
  createAccountFeedback,
  deleteAccountBlockedReason,
  invitationIssuedFeedback,
  inviteConfirmMessage,
  inviteDisabledReason,
  resetPasswordFeedback,
  revealFromInvitation,
  timestampLabel,
  validateCreateAccount,
  validateEditAccount,
  validateResetPassword,
  type CreateAccountForm,
  type EditAccountForm,
  type InvitationReveal,
  isLocalAddress,
} from './admin-core';
import { formatBytes } from '@/shared/units';
import {
  deleteAccountConfirmMessage,
  lastActiveLabel,
  mediaLabel,
  signOutConfirmMessage,
  signOutFeedback,
  usageLabel,
  workLabel,
} from './admin-users-core';
import AdminServerLoad from './AdminServerLoad.vue';

const admin = useAdminStore();
const session = useSessionStore();
const accountStore = useAccountStore();

const accounts = computed<Account[]>(() => admin.accounts ?? []);
const actorAccount = computed<Account | null>(() => session.account ?? accountStore.account ?? null);
const currentAccountId = computed(() => session.account?.id ?? '');
const actorHasPassword = computed<boolean | null>(() =>
  actorAccount.value ? actorAccount.value.has_password : null,
);
const actorPasswordVisible = computed(() => actorPasswordFieldVisible(actorHasPassword.value));
const actorNeedsPassword = computed(() => actorPasswordRequired(actorHasPassword.value));
const loadingAccounts = computed(() => admin.accountsLoading && accounts.value.length === 0);

const actionFeedback = ref<string | null>(null);
const actionError = ref<string | null>(null);
useOutcomeToasts({ done: () => actionFeedback.value, failed: () => actionError.value });

function clearFeedback(): void {
  actionFeedback.value = null;
  actionError.value = null;
}

function inviteAvailable(account: Account): boolean {
  return canIssueInvitation(account, actorHasPassword.value);
}

function inviteReason(account: Account): string | null {
  return inviteDisabledReason(account, actorHasPassword.value);
}

function deleteReason(account: Account): string | null {
  return deleteAccountBlockedReason(account, currentAccountId.value, accounts.value);
}

function clearReason(account: Account): string | null {
  return clearPasswordBlockedReason(account, accounts.value);
}

function isSelf(account: Account): boolean {
  return isSelfAccount(account, currentAccountId.value);
}

async function loadFigures(): Promise<void> {
  await admin.loadAccountStats();
  await admin.loadAccountUsage();
}

function refreshAccounts(): void {
  actionError.value = null;
  void admin.loadAccounts(true);
  void loadFigures();
}

onMounted(() => {
  void admin.loadAccounts();
  void loadFigures();
});
// Somebody signed in or left, or finished some work: devices, times and sizes moved.
watch(
  () => (admin.load?.accounts ?? []).map((entry) => [entry.account_id, entry.online, entry.running].join()).join(';'),
  (_, before) => {
    if (before) void admin.loadAccountStats();
  },
);

// --- What each account holds and uses ----------------------------------------

const loadOf = computed(() => new Map((admin.load?.accounts ?? []).map((entry) => [entry.account_id, entry])));

function figuresOf(account: Account): { key: string; label: string; value: string; tone?: string }[] {
  const stats = admin.accountStats[account.id];
  if (!stats) return [];
  const load = loadOf.value.get(account.id);
  const usage = admin.accountUsage[account.id];
  const work = workLabel(load);
  return [
    {
      key: 'active',
      label: 'Last active',
      value: lastActiveLabel(stats.last_active_at, load?.online === true, admin.load?.at ?? Date.now()),
    },
    { key: 'chats', label: 'Chats', value: stats.chats.toLocaleString('en-US') },
    {
      key: 'media',
      label: 'Media',
      value: mediaLabel(stats.media_bytes, account.media_limit_bytes),
      ...(account.media_limit_bytes > 0 && stats.media_bytes >= account.media_limit_bytes ? { tone: 'text-warning' } : {}),
    },
    { key: 'usage', label: 'Model use', value: usage ? usageLabel(usage) : '...' },
    ...(work ? [{ key: 'work', label: 'Now', value: work, tone: 'text-info' }] : []),
  ];
}

// --- Signing one account out --------------------------------------------------

const signOutTarget = ref<Account | null>(null);
const signingOut = ref(false);
const signOutError = ref<string | null>(null);

/** The acting admin's own session stays, so one device of theirs is no target. */
function canSignOut(account: Account): boolean {
  return (admin.accountStats[account.id]?.devices ?? 0) > (isSelf(account) ? 1 : 0);
}

function openSignOut(account: Account): void {
  clearFeedback();
  signOutError.value = null;
  signOutTarget.value = account;
}

async function confirmSignOut(): Promise<void> {
  const target = signOutTarget.value;
  if (!target || signingOut.value) return;
  signingOut.value = true;
  signOutError.value = null;
  try {
    const result = await admin.signOutAccount(target.id);
    if (!result.ok) {
      signOutError.value = result.error.message;
      return;
    }
    signOutTarget.value = null;
    actionFeedback.value = signOutFeedback(target.username, result.value.revoked);
  } finally {
    signingOut.value = false;
  }
}

// --- One-time invitation reveal ---------------------------------------------

const reveal = ref<InvitationReveal | null>(null);
const copyStatus = ref<string | null>(null);

function revealInvitation(
  title: string,
  invitation: InvitationResponse | null | undefined,
  username: string,
): boolean {
  const outcome = revealFromInvitation(title, invitation, username);
  if (!outcome.ok) {
    actionFeedback.value = null;
    actionError.value = outcome.error;
    return false;
  }
  copyStatus.value = null;
  reveal.value = outcome.reveal;
  return true;
}

async function copyRevealUrl(): Promise<void> {
  const current = reveal.value;
  if (!current) return;
  const ok = await copyToClipboard(current.url);
  copyStatus.value = ok
    ? 'Copied to clipboard.'
    : 'Clipboard unavailable; select and copy the link manually.';
}

function closeReveal(): void {
  reveal.value = null;
  copyStatus.value = null;
}

function onRevealOpen(open: boolean): void {
  if (!open) closeReveal();
}

// --- Create account dialog ---------------------------------------------------

const createOpen = ref(false);
const createBusy = ref(false);
const createLocalError = ref<string | null>(null);
const createServerError = ref<string | null>(null);
const createForm = reactive<CreateAccountForm>({
  username: '',
  is_admin: false,
  invite: false,
  password: '',
  actor_password: '',
});
const createError = computed(() => createLocalError.value ?? createServerError.value);

function clearCreateErrors(): void {
  createLocalError.value = null;
  createServerError.value = null;
}

function resetCreateForm(): void {
  createForm.username = '';
  createForm.is_admin = false;
  createForm.invite = false;
  createForm.password = '';
  createForm.actor_password = '';
}

function closeCreate(): void {
  if (createBusy.value) return;
  createOpen.value = false;
  resetCreateForm();
  clearCreateErrors();
}

function openCreate(): void {
  clearFeedback();
  resetCreateForm();
  clearCreateErrors();
  createOpen.value = true;
}

function onCreateOpen(open: boolean): void {
  if (open) {
    createOpen.value = true;
    return;
  }
  closeCreate();
}

function onUsernameInput(value: unknown): void {
  createForm.username = value === null || value === undefined ? '' : String(value);
  clearCreateErrors();
}

function onPasswordInput(value: unknown): void {
  createForm.password = value === null || value === undefined ? '' : String(value);
  clearCreateErrors();
}

function onActorPasswordInput(value: unknown): void {
  createForm.actor_password = value === null || value === undefined ? '' : String(value);
  clearCreateErrors();
}

function onCreateIsAdmin(value: unknown): void {
  createForm.is_admin = value === true;
  clearCreateErrors();
}

function onCreateInvite(value: unknown): void {
  createForm.invite = value === true;
  if (createForm.invite) createForm.password = '';
  clearCreateErrors();
}

async function submitCreate(): Promise<void> {
  if (createBusy.value) return;
  clearCreateErrors();
  const validationError = validateCreateAccount(createForm, actorNeedsPassword.value);
  if (validationError) {
    createLocalError.value = validationError;
    return;
  }
  const wasInvite = createForm.invite;
  const body = buildCreateAccountBody(createForm);
  const actorPasswordSupplied = body.actor_password !== undefined;
  createBusy.value = true;
  try {
    const created = await admin.createAccount(body);
    if (!created.ok) {
      createServerError.value = created.error.message;
      return;
    }
    createOpen.value = false;
    resetCreateForm();
    clearCreateErrors();
    actionError.value = null;
    if (!wasInvite) actionFeedback.value = createAccountFeedback(created.value.username, false);
    void loadFigures();
    if (actorPasswordSupplied) {
      await Promise.all([session.refreshStatus(), accountStore.loadAccount(true)]);
    }
    if (wasInvite) {
      const invitation = await admin.createInvitation(created.value.id);
      if (!invitation.ok) {
        actionError.value = `Account ${created.value.username} created, but issuing the invitation failed: ${invitation.error.message}`;
        return;
      }
      actionFeedback.value = `Account ${created.value.username} created; invitation link issued.`;
      revealInvitation('One-time invitation link', invitation.value, created.value.username);
    }
  } finally {
    createBusy.value = false;
  }
}

// --- Edit account dialog -----------------------------------------------------

const editTarget = ref<Account | null>(null);
const editBusy = ref(false);
const editLocalError = ref<string | null>(null);
const editServerError = ref<string | null>(null);
const editForm = reactive<EditAccountForm>({
  username: '',
  is_admin: false,
  active: true,
  media_limit_bytes: 0,
});
const editLimitInvalid = ref<string | null>(null);
const editError = computed(() => editLocalError.value ?? editServerError.value);
const createEntered = computed(() =>
  [createForm.username, createForm.password].some(
    (text) => (text ?? '').trim() !== '',
  ),
);
const editChanged = computed(() => {
  const account = editTarget.value;
  return (
    account !== null &&
    (editForm.username !== account.username ||
      editForm.is_admin !== account.is_admin ||
      editForm.active !== account.active ||
      editForm.media_limit_bytes !== account.media_limit_bytes)
  );
});
const editIsSelf = computed(() => isSelfAccount(editTarget.value, currentAccountId.value));

function clearEditErrors(): void {
  editLocalError.value = null;
  editServerError.value = null;
}

function openEdit(account: Account): void {
  clearFeedback();
  editTarget.value = account;
  editForm.username = account.username;
  editForm.is_admin = account.is_admin;
  editForm.active = account.active;
  editForm.media_limit_bytes = account.media_limit_bytes;
  editLimitInvalid.value = null;
  clearEditErrors();
}

function closeEdit(): void {
  if (editBusy.value) return;
  editTarget.value = null;
  clearEditErrors();
}

function onEditOpen(open: boolean): void {
  if (open) return;
  closeEdit();
}

function onEditUsername(value: unknown): void {
  editForm.username = value === null || value === undefined ? '' : String(value);
  clearEditErrors();
}

function onEditFlag(key: 'is_admin' | 'active', value: unknown): void {
  editForm[key] = value === true;
  clearEditErrors();
}

/** What the edited account uses now; '' until the figures are read. */
const editMediaUsed = computed(() => {
  const stats = admin.accountStats[editTarget.value?.id ?? ''];
  return stats ? formatBytes(stats.media_bytes) : '';
});

/** An emptied field keeps the limit in force. */
function onEditMediaLimit(value: number | null): void {
  if (value !== null) editForm.media_limit_bytes = value;
  clearEditErrors();
}

async function submitEdit(): Promise<void> {
  const target = editTarget.value;
  if (!target || editBusy.value) return;
  clearEditErrors();
  const validationError = validateEditAccount(editForm) ?? editLimitInvalid.value;
  if (validationError) {
    editLocalError.value = validationError;
    return;
  }
  const body = buildUpdateAccountBody(target, editForm, editIsSelf.value);
  editBusy.value = true;
  try {
    const updated = await admin.updateAccount(target.id, body);
    if (!updated.ok) {
      editServerError.value = updated.error.message;
      return;
    }
    editTarget.value = null;
    actionError.value = null;
    actionFeedback.value = accountUpdatedFeedback(updated.value.username);
    void admin.loadAccountStats();
  } finally {
    editBusy.value = false;
  }
}

// --- Reset password dialog ---------------------------------------------------

const resetTarget = ref<Account | null>(null);
const resetBusy = ref(false);
const resetPassword = ref('');
const resetLocalError = ref<string | null>(null);
const resetServerError = ref<string | null>(null);
const resetError = computed(() => resetLocalError.value ?? resetServerError.value);
const resetTitle = computed(() =>
  resetTarget.value ? `Reset password: ${resetTarget.value.username}` : 'Reset password',
);

function clearResetErrors(): void {
  resetLocalError.value = null;
  resetServerError.value = null;
}

function openReset(account: Account): void {
  clearFeedback();
  resetTarget.value = account;
  resetPassword.value = '';
  clearResetErrors();
}

function closeReset(): void {
  if (resetBusy.value) return;
  resetTarget.value = null;
  resetPassword.value = '';
  clearResetErrors();
}

function onResetOpen(open: boolean): void {
  if (open) return;
  closeReset();
}

function onResetPasswordInput(value: unknown): void {
  resetPassword.value = value === null || value === undefined ? '' : String(value);
  clearResetErrors();
}

async function submitReset(): Promise<void> {
  const target = resetTarget.value;
  if (!target || resetBusy.value) return;
  clearResetErrors();
  const validationError = validateResetPassword(resetPassword.value);
  if (validationError) {
    resetLocalError.value = validationError;
    return;
  }
  const body = buildResetPasswordBody(target, resetPassword.value);
  resetBusy.value = true;
  try {
    const updated = await admin.updateAccount(target.id, body);
    if (!updated.ok) {
      resetServerError.value = updated.error.message;
      return;
    }
    resetTarget.value = null;
    resetPassword.value = '';
    actionError.value = null;
    actionFeedback.value = resetPasswordFeedback(updated.value.username);
    void admin.loadAccountStats();
  } finally {
    resetBusy.value = false;
  }
}

// --- Clear password confirmation --------------------------------------------

const clearTarget = ref<Account | null>(null);
const clearingId = ref<string | null>(null);
const clearError = ref<string | null>(null);
const clearMessage = computed(() =>
  clearTarget.value ? clearPasswordConfirmMessage(clearTarget.value) : '',
);

function openClearConfirm(account: Account): void {
  if (!canClearAccountPassword(account, accounts.value)) return;
  clearFeedback();
  clearError.value = null;
  clearTarget.value = account;
}

function cancelClear(): void {
  if (clearingId.value !== null) return;
  clearTarget.value = null;
  clearError.value = null;
}

function onClearOpen(open: boolean): void {
  if (open) return;
  cancelClear();
}

async function confirmClear(): Promise<void> {
  const target = clearTarget.value;
  if (!target || clearingId.value !== null) return;
  const id = target.id;
  const username = target.username;
  clearingId.value = id;
  clearError.value = null;
  try {
    const result = await admin.clearAccountPassword(id, buildClearPasswordBody(target));
    if (!result.ok) {
      clearError.value = result.error.message;
      return;
    }
    clearTarget.value = null;
    actionError.value = null;
    actionFeedback.value = clearPasswordFeedback(username);
    await Promise.all([
      session.refreshStatus(),
      accountStore.loadAccount(true),
      admin.loadAudit(),
    ]);
  } finally {
    clearingId.value = null;
  }
}

// --- Invite / delete confirmations -------------------------------------------

const inviteTarget = ref<Account | null>(null);
const invitingId = ref<string | null>(null);
const inviteError = ref<string | null>(null);
const inviteMessage = computed(() =>
  inviteTarget.value ? inviteConfirmMessage(inviteTarget.value.username) : '',
);

function openInviteConfirm(account: Account): void {
  if (!inviteAvailable(account)) return;
  clearFeedback();
  inviteError.value = null;
  inviteTarget.value = account;
}

function cancelInvite(): void {
  if (invitingId.value !== null) return;
  inviteTarget.value = null;
  inviteError.value = null;
}

function onInviteOpen(open: boolean): void {
  if (open) return;
  cancelInvite();
}

async function confirmInvite(): Promise<void> {
  const target = inviteTarget.value;
  if (!target || invitingId.value !== null) return;
  const id = target.id;
  const username = target.username;
  invitingId.value = id;
  inviteError.value = null;
  try {
    const result = await admin.createInvitation(id);
    if (!result.ok) {
      inviteError.value = result.error.message;
      return;
    }
    inviteTarget.value = null;
    actionError.value = null;
    actionFeedback.value = invitationIssuedFeedback(username);
    revealInvitation('One-time invitation link', result.value, username);
  } finally {
    invitingId.value = null;
  }
}

const deleteTarget = ref<Account | null>(null);
const deletingId = ref<string | null>(null);
const deleteError = ref<string | null>(null);
const deleteMessage = computed(() =>
  deleteTarget.value ? deleteAccountConfirmMessage(deleteTarget.value, admin.accountStats[deleteTarget.value.id]) : '',
);

function openDeleteConfirm(account: Account): void {
  if (deleteReason(account) !== null) return;
  clearFeedback();
  deleteError.value = null;
  deleteTarget.value = account;
}

function cancelDelete(): void {
  if (deletingId.value !== null) return;
  deleteTarget.value = null;
  deleteError.value = null;
}

function onDeleteOpen(open: boolean): void {
  if (open) return;
  cancelDelete();
}

async function confirmDelete(): Promise<void> {
  const target = deleteTarget.value;
  if (!target || deletingId.value !== null) return;
  const id = target.id;
  const username = target.username;
  const expectedRevision = target.revision;
  deletingId.value = id;
  deleteError.value = null;
  try {
    const result = await admin.deleteAccount(id, { expected_revision: expectedRevision });
    if (!result.ok) {
      deleteError.value = result.error.message;
      return;
    }
    deleteTarget.value = null;
    actionError.value = null;
    actionFeedback.value = accountDeletedFeedback(username);
  } finally {
    deletingId.value = null;
  }
}
</script>

<template>
  <section data-admin-section="users" class="flex min-w-0 flex-col gap-3">
    <AdminServerLoad />
    <UAlert
      v-if="actionError"
      data-user-feedback-error
      color="error"
      variant="subtle"
      :title="actionError"
      role="alert"
    />

    <div class="flex min-w-0 flex-col gap-3 rounded-md border border-default p-3">
      <div class="flex flex-wrap items-center gap-2">
        <h3 class="text-sm font-semibold text-highlighted">Accounts</h3>
        <UBadge
          :label="`${accounts.length}`"
          color="neutral"
          variant="subtle"
          size="sm"
        />
        <div class="ml-auto flex flex-wrap items-center gap-2">
          <UButton
            class="touch-target touch-square"
            data-user-create
            type="button"
            label="New account"
            size="sm"
            @click="openCreate"
          />
          <UButton
            class="touch-target touch-square"
            data-user-refresh
            type="button"
            label="Refresh"
            size="sm"
            color="neutral"
            variant="outline"
            :loading="admin.accountsLoading"
            :disabled="admin.accountsLoading"
            @click="refreshAccounts"
          />
        </div>
      </div>
      <p class="m-0 text-sm text-muted">
        Everyone has a library, chats and keys of their own. You see how much an account holds and uses, never what
        is in it. Model use counts the calls of chats that still exist. Your own account can only be deleted or
        deactivated by another administrator. A media limit for one account is under Edit; the one new accounts start
        with is under
        <ULink :to="{ name: 'server', params: { tab: 'system' } }" class="underline">System</ULink>.
      </p>
      <UAlert
        v-if="admin.accountStatsError"
        data-user-stats-error
        color="warning"
        variant="subtle"
        :title="`Not all figures could be read: ${admin.accountStatsError.message}`"
      />

      <UAlert
        v-if="admin.accountsError"
        data-user-error
        color="error"
        variant="subtle"
        :title="admin.accountsError.message"
        role="alert"
      >
        <template #actions>
          <UButton
            class="touch-target touch-square"
            data-user-retry
            type="button"
            label="Retry"
            size="xs"
            color="neutral"
            variant="outline"
            :loading="admin.accountsLoading"
            @click="refreshAccounts"
          />
        </template>
      </UAlert>

      <div
        v-if="loadingAccounts"
        data-user-loading
        class="flex flex-col gap-2"
        aria-busy="true"
        aria-live="polite"
      >
        <USkeleton class="h-12 w-full" />
        <USkeleton class="h-12 w-full" />
      </div>
      <p
        v-else-if="!admin.accountsError && accounts.length === 0"
        data-user-empty
        class="text-sm text-muted"
      >
        No accounts reported.
      </p>
      <ul
        v-if="accounts.length > 0"
        data-user-list
        class="flex min-w-0 flex-col gap-2"
      >
        <li
          v-for="account in accounts"
          :key="account.id"
          data-user-row
          :data-user-id="account.id"
          :data-username="account.username"
          class="flex min-w-0 flex-col gap-2 rounded-md border border-default bg-elevated p-2"
        >
          <div class="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <div class="flex min-w-0 grow basis-56 flex-col gap-1">
              <div class="flex min-w-0 flex-wrap items-center gap-1">
                <strong class="break-words text-sm text-highlighted">
                  {{ account.username }}
                </strong>
                <UBadge
                  data-user-role
                  :label="account.is_admin ? 'admin' : 'user'"
                  :color="account.is_admin ? 'warning' : 'neutral'"
                  variant="subtle"
                  size="sm"
                />
                <UBadge
                  v-for="tag in accountStateTags(account)"
                  :key="tag.key"
                  :data-user-state="tag.key"
                  :label="tag.label"
                  :color="tag.color"
                  variant="subtle"
                  size="sm"
                />
              </div>
              <span data-user-meta class="break-words text-xs text-muted">
                created {{ timestampLabel(account.created_at) }}
              </span>
            </div>
            <div class="flex flex-wrap items-center gap-1">
              <UButton
                class="touch-target touch-square"
                data-user-edit-action
                type="button"
                label="Edit"
                size="xs"
                color="neutral"
                variant="outline"
                :disabled="editBusy"
                @click="openEdit(account)"
              />
              <UButton
                v-if="canSignOut(account)"
                class="touch-target touch-square"
                data-user-sign-out
                type="button"
                :label="isSelf(account) ? 'Sign out other devices' : 'Sign out'"
                size="xs"
                color="neutral"
                variant="outline"
                @click="openSignOut(account)"
              />
              <UButton
                class="touch-target touch-square"
                data-user-reset-action
                type="button"
                :label="account.has_password ? 'Reset password' : 'Set password'"
                size="xs"
                color="neutral"
                variant="outline"
                :disabled="resetBusy"
                :title="
                  account.active ? undefined : 'Set a password, then activate the account with Edit'
                "
                @click="openReset(account)"
              />
              <UButton
                v-if="clearReason(account) === null"
                class="touch-target touch-square"
                data-user-clear-action
                type="button"
                label="Clear password"
                size="xs"
                color="neutral"
                variant="outline"
                :loading="clearingId === account.id"
                :disabled="clearingId !== null"
                @click="openClearConfirm(account)"
              />
              <UButton
                v-if="!account.active && !account.has_password"
                class="touch-target touch-square"
                data-user-invite
                type="button"
                label="New invitation link"
                size="xs"
                color="neutral"
                variant="outline"
                :loading="invitingId === account.id"
                :disabled="invitingId !== null || !inviteAvailable(account)"
                :title="inviteReason(account) ?? undefined"
                @click="openInviteConfirm(account)"
              />
              <UButton
                v-if="!isSelf(account)"
                class="touch-target touch-square"
                data-user-delete
                type="button"
                label="Delete"
                size="xs"
                color="error"
                variant="outline"
                :loading="deletingId === account.id"
                :disabled="deletingId !== null || deleteReason(account) !== null"
                :title="deleteReason(account) ?? undefined"
                @click="openDeleteConfirm(account)"
              />
            </div>
          </div>
          <dl v-if="figuresOf(account).length > 0" data-user-figures class="m-0 flex flex-wrap gap-x-5 gap-y-1">
            <div
              v-for="figure in figuresOf(account)"
              :key="figure.key"
              :data-user-figure="figure.key"
              class="flex items-baseline gap-1.5 text-sm"
            >
              <dt class="text-muted">{{ figure.label }}</dt>
              <dd class="m-0 tabular-nums" :class="figure.tone ?? 'text-default'">
                {{ figure.value }}
              </dd>
            </div>
          </dl>
          <span
            v-if="!account.active && !account.has_password && inviteReason(account)"
            data-user-invite-reason
            class="text-xs text-muted"
          >
            {{ inviteReason(account) }}
          </span>
        </li>
      </ul>
    </div>

    <!-- Create account -->
    <DialogContainer
      mode="modal"
      :open="createOpen"
      title="New account"
      :closable="!createBusy"
      :dismissible="!createBusy"
      :unsaved="createEntered"
      @update:open="onCreateOpen"
    >
      <template #body>
        <div data-user-create-dialog class="flex flex-col gap-3 p-3">
          <UAlert
            v-if="createError"
            data-user-create-error
            color="error"
            variant="subtle"
            :title="createError"
            role="alert"
          />
          <FormField label="Username" name="username">
            <UInput
              data-user-create-username
              :model-value="createForm.username"
              placeholder="Username"
              :disabled="createBusy"
              class="w-full"
              @update:model-value="onUsernameInput"
            />
          </FormField>
          <WithHelp label="Administrator" text="May manage accounts and change the settings of the whole server.">
            <UCheckbox
              data-user-create-is-admin
              label="Administrator"
              :model-value="createForm.is_admin"
              :disabled="createBusy"
              @update:model-value="onCreateIsAdmin"
            />
          </WithHelp>
          <UCheckbox
            data-user-create-invite
            label="Invite with a link: the person chooses their own password"
            :model-value="createForm.invite"
            :disabled="createBusy"
            @update:model-value="onCreateInvite"
          />
          <FormField label="Password" name="password">
            <UInput
              data-user-create-password
              type="password"
              :model-value="createForm.password"
              :placeholder="
                createForm.invite ? 'Set when accepting the invitation' : 'Write-only account password'
              "
              :disabled="createForm.invite || createBusy"
              class="w-full"
              @update:model-value="onPasswordInput"
            />
          </FormField>
          <p
            v-if="createForm.invite"
            data-user-create-invite-note
            class="text-xs text-muted"
          >
            {{ CREATE_INVITE_NOTE }}
          </p>
          <p v-else class="text-xs text-muted">
            Required for an active account; at least {{ PASSWORD_MIN_LENGTH }} characters.
          </p>
          <div v-if="actorPasswordVisible" class="flex flex-col gap-1">
            <FormField label="Your admin password" name="actor_password">
              <UInput
                data-user-create-actor-password
                type="password"
                :model-value="createForm.actor_password"
                placeholder="Your new admin password"
                :disabled="createBusy"
                class="w-full"
                @update:model-value="onActorPasswordInput"
              />
            </FormField>
            <p data-user-create-actor-note class="text-xs text-muted">
              {{ actorPasswordHelp(actorNeedsPassword) }}
            </p>
          </div>
        </div>
      </template>
      <template #footer="{ close }">
        <div class="flex flex-wrap justify-end gap-2 border-t border-default p-2">
          <UButton
            class="touch-target touch-square"
            data-user-create-cancel
            type="button"
            label="Cancel"
            color="neutral"
            variant="ghost"
            :disabled="createBusy"
            @click="close"
          />
          <UButton
            class="touch-target touch-square"
            data-user-create-submit
            type="button"
            label="Create account"
            :loading="createBusy"
            :disabled="createBusy"
            @click="submitCreate"
          />
        </div>
      </template>
    </DialogContainer>

    <!-- Edit account -->
    <DialogContainer
      mode="modal"
      :open="editTarget !== null"
      title="Edit account"
      :closable="!editBusy"
      :dismissible="!editBusy"
      :unsaved="editChanged"
      @update:open="onEditOpen"
    >
      <template #body>
        <div data-user-edit class="flex flex-col gap-3 p-3">
          <UAlert
            v-if="editError"
            data-user-edit-error
            color="error"
            variant="subtle"
            :title="editError"
            role="alert"
          />
          <FormField label="Username" name="edit-username">
            <UInput
              data-user-edit-username
              :model-value="editForm.username"
              :disabled="editBusy"
              class="w-full"
              @update:model-value="onEditUsername"
            />
          </FormField>
          <FormField
            label="Media limit"
            name="edit-media-limit"
            help="How much space pictures and spoken audio may take; 0 means no limit. At the limit no new ones are saved. Nothing is deleted by itself, and chats go on."
          >
            <ConfigUnitField
              data-user-edit-media-limit
              :model-value="editForm.media_limit_bytes"
              kind="size"
              label="Media limit"
              :min="0"
              :disabled="editBusy"
              @update:model-value="onEditMediaLimit"
              @update:invalid="(message) => (editLimitInvalid = message)"
            />
          </FormField>
          <p data-user-edit-media-used class="text-xs text-muted">
            {{ editMediaUsed ? `${editMediaUsed} used now. ` : '' }}{{ editForm.media_limit_bytes === 0 ? 'No limit is set.' : '' }}
          </p>
          <WithHelp label="Administrator" text="May manage accounts and change the settings of the whole server.">
            <USwitch
              data-user-edit-is-admin
              label="Administrator"
              :model-value="editForm.is_admin"
              :disabled="editIsSelf || editBusy"
              @update:model-value="(value) => onEditFlag('is_admin', value)"
            />
          </WithHelp>
          <WithHelp label="Active" text="Off keeps the account and its chats, but nobody can sign in with it.">
            <USwitch
              data-user-edit-active
              label="Active"
              :model-value="editForm.active"
              :disabled="editIsSelf || editBusy"
              @update:model-value="(value) => onEditFlag('active', value)"
            />
          </WithHelp>
          <p
            v-if="editIsSelf"
            data-user-edit-self-hint
            class="text-xs text-muted"
          >
            {{ EDIT_SELF_HINT }}
          </p>
          <p
            v-if="editTarget && !editTarget.active && !editTarget.has_password"
            data-user-edit-pending-hint
            class="text-xs text-muted"
          >
            {{ EDIT_PENDING_INVITE_HINT }}
          </p>
          <p class="text-xs text-muted">{{ EDIT_GUARD_HINT }}</p>
        </div>
      </template>
      <template #footer="{ close }">
        <div class="flex flex-wrap justify-end gap-2 border-t border-default p-2">
          <UButton
            class="touch-target touch-square"
            data-user-edit-cancel
            type="button"
            label="Cancel"
            color="neutral"
            variant="ghost"
            :disabled="editBusy"
            @click="close"
          />
          <UButton
            class="touch-target touch-square"
            data-user-edit-submit
            type="button"
            label="Save account"
            :loading="editBusy"
            :disabled="editBusy"
            @click="submitEdit"
          />
        </div>
      </template>
    </DialogContainer>

    <!-- Reset password -->
    <DialogContainer
      mode="modal"
      :open="resetTarget !== null"
      :title="resetTitle"
      :closable="!resetBusy"
      :dismissible="!resetBusy"
      :unsaved="resetPassword !== ''"
      @update:open="onResetOpen"
    >
      <template #body>
        <div data-user-reset-dialog class="flex flex-col gap-3 p-3">
          <UAlert
            v-if="resetError"
            data-user-reset-error
            color="error"
            variant="subtle"
            :title="resetError"
            role="alert"
          />
          <FormField label="New password" name="reset-password">
            <UInput
              data-user-reset-password
              type="password"
              :model-value="resetPassword"
              placeholder="Write-only replacement password"
              :disabled="resetBusy"
              class="w-full"
              @update:model-value="onResetPasswordInput"
            />
          </FormField>
          <p class="text-xs text-muted">
            Write-only; the existing password is never displayed. At least
            {{ PASSWORD_MIN_LENGTH }} characters. Resetting signs out every device of the
            account and drops pending invitations.
          </p>
        </div>
      </template>
      <template #footer="{ close }">
        <div class="flex flex-wrap justify-end gap-2 border-t border-default p-2">
          <UButton
            class="touch-target touch-square"
            data-user-reset-cancel
            type="button"
            label="Cancel"
            color="neutral"
            variant="ghost"
            :disabled="resetBusy"
            @click="close"
          />
          <UButton
            class="touch-target touch-square"
            data-user-reset-submit
            type="button"
            label="Reset password"
            :loading="resetBusy"
            :disabled="resetBusy"
            @click="submitReset"
          />
        </div>
      </template>
    </DialogContainer>

    <!-- One-time invitation link reveal -->
    <DialogContainer
      mode="modal"
      :open="reveal !== null"
      :title="reveal?.title ?? 'Invitation link'"
      @update:open="onRevealOpen"
    >
      <template #body>
        <div v-if="reveal" data-invite-token class="flex flex-col gap-3 p-3">
          <UAlert
            data-invite-warning
            color="warning"
            variant="subtle"
            :title="INVITATION_COPY_ONCE_WARNING"
            role="status"
          />
          <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
            <dt class="text-muted">Account</dt>
            <dd class="break-words">{{ reveal.username }}</dd>
            <dt class="text-muted">Expires</dt>
            <dd>{{ timestampLabel(reveal.expiresAt) }}</dd>
          </dl>
          <div class="flex min-w-0 flex-col gap-1">
            <label for="invite-reveal-url" class="text-xs text-muted">Invitation URL</label>
            <UInput
              id="invite-reveal-url"
              data-invite-url
              :model-value="reveal.url"
              readonly
              class="w-full"
            />
            <p v-if="isLocalAddress(reveal.url)" data-invite-local class="m-0 text-xs text-warning">
              This address only works on this computer. Replace its beginning with the address the other person uses to
              reach the server.
            </p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <UButton
              class="touch-target touch-square"
              data-invite-copy
              type="button"
              label="Copy link"
              size="sm"
              @click="copyRevealUrl"
            />
            <span
              data-invite-copy-status
              class="text-xs text-muted"
              role="status"
              aria-live="polite"
            >
              {{ copyStatus ?? '' }}
            </span>
          </div>
        </div>
      </template>
      <template #footer>
        <div class="flex flex-wrap justify-end gap-2 border-t border-default p-2">
          <UButton
            class="touch-target touch-square"
            data-invite-close
            type="button"
            label="Close"
            color="neutral"
            variant="ghost"
            @click="closeReveal"
          />
        </div>
      </template>
    </DialogContainer>

    <ConfirmDialog
      :open="inviteTarget !== null"
      title="Issue invitation"
      :message="inviteMessage"
      confirm-label="Issue invite"
      cancel-label="Cancel"
      :busy="invitingId !== null"
      :error="inviteError"
      @update:open="onInviteOpen"
      @confirm="confirmInvite"
      @cancel="cancelInvite"
    />

    <ConfirmDialog
      :open="deleteTarget !== null"
      title="Delete account"
      :message="deleteMessage"
      confirm-label="Delete account"
      cancel-label="Cancel"
      destructive
      :busy="deletingId !== null"
      :error="deleteError"
      @update:open="onDeleteOpen"
      @confirm="confirmDelete"
      @cancel="cancelDelete"
    />

    <ConfirmDialog
      :open="clearTarget !== null"
      title="Clear password"
      :message="clearMessage"
      confirm-label="Clear password"
      cancel-label="Cancel"
      :busy="clearingId !== null"
      :error="clearError"
      @update:open="onClearOpen"
      @confirm="confirmClear"
      @cancel="cancelClear"
    />

    <ConfirmDialog
      :open="signOutTarget !== null"
      :title="signOutTarget && !isSelf(signOutTarget) ? `Sign out ${signOutTarget.username}` : 'Sign out other devices'"
      :message="signOutTarget ? signOutConfirmMessage(signOutTarget.username, isSelf(signOutTarget)) : ''"
      confirm-label="Sign out"
      :busy="signingOut"
      :error="signOutError"
      @update:open="(open) => open || (signOutTarget = null)"
      @confirm="confirmSignOut"
    />
  </section>
</template>
