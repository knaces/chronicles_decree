<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import {
  Button,
  Card,
  Checkbox,
  Dialog,
  InputText,
  Message,
  Password,
  Select,
  Skeleton,
  Tag,
} from 'openvue';
import { useSessionStore, useSettingsStore } from '@/stores';
import type { UiError } from '@/stores';
import type { Account, CreateAccountRequestStrict, InvitationResponse } from '@/contracts/wire.generated';
import { formatDateTime } from '@/composables/format';
import { useConfirmAction } from '@/composables/useConfirmAction';
import { useSettingsDraftGuard } from '@/composables/useSettingsDraftGuard';
import { copyToClipboard } from '@/components/collections';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';
import SettingsEditorShell from '@/components/settings/SettingsEditorShell.vue';
import {
  PASSWORD_MIN_LENGTH,
  actorPasswordRequired,
  derivedAuthSummary,
  invitationEligible,
  isSelfAccount,
  passwordLengthError,
} from '@/app/auth-modes';

// Admin accounts page: list (client-side search/filter), create active
// passworded accounts or inactive invited accounts, edit `{username, is_admin,
// active}`, issue invitation links shown once, reset password, and delete with
// expected revision. Derived auth rules are server-enforced: the actor cannot
// change their own role/active flag or delete themselves; adding any account
// while the actor has no password requires actor_password in the same request.

const settings = useSettingsStore();
const session = useSessionStore();
const confirmAction = useConfirmAction();

const currentAccountId = computed(() => session.account?.id ?? '');
const actorAccount = computed(() => session.account ?? settings.account);
const actorHasPassword = computed(() => actorAccount.value?.has_password === true);
const actorNeedsPassword = computed(() => actorPasswordRequired(actorAccount.value?.has_password));
const modeSummary = computed(() => derivedAuthSummary(session));

function isSelf(account: Account): boolean {
  return isSelfAccount(account, currentAccountId.value);
}

function isPendingInvite(account: Account): boolean {
  return invitationEligible(account);
}

function canInvite(account: Account): boolean {
  return invitationEligible(account) && actorHasPassword.value;
}

function inviteBlockedReason(account: Account): string | undefined {
  if (canInvite(account)) return undefined;
  if (account.has_password) return 'Account already has a password';
  if (account.active) return 'Account must be inactive until invitation acceptance';
  return 'Set your admin password before issuing invitations';
}

function passwordTagLabel(account: Account): string {
  if (account.has_password) return 'password set';
  return account.active ? 'no password' : 'password not set';
}

const search = ref('');
const roleFilter = ref<'all' | 'admin' | 'user'>('all');
const statusFilter = ref<'all' | 'active' | 'inactive'>('all');
const accountsLoading = ref(false);
const actionFeedback = ref<string | null>(null);

const ROLE_FILTER_OPTIONS = [
  { label: 'All roles', value: 'all' },
  { label: 'Admin', value: 'admin' },
  { label: 'User', value: 'user' },
];
const STATUS_FILTER_OPTIONS = [
  { label: 'All states', value: 'all' },
  { label: 'Active', value: 'active' },
  { label: 'Inactive', value: 'inactive' },
];

const accounts = computed(() => settings.adminAccounts);
const accountsError = computed<UiError | null>(() => settings.errorFor('adminAccounts'));

const filteredAccounts = computed(() => {
  const term = search.value.trim().toLowerCase();
  return accounts.value.filter((account) => {
    if (term.length > 0) {
      const haystack = `${account.username} ${account.id}`.toLowerCase();
      if (!haystack.includes(term)) return false;
    }
    if (roleFilter.value === 'admin' && !account.is_admin) return false;
    if (roleFilter.value === 'user' && account.is_admin) return false;
    if (statusFilter.value === 'active' && !account.active) return false;
    if (statusFilter.value === 'inactive' && account.active) return false;
    return true;
  });
});

async function loadAccounts(): Promise<void> {
  accountsLoading.value = true;
  try {
    await settings.refreshAdminAccounts();
  } finally {
    accountsLoading.value = false;
  }
}

// --- One-time invitation link reveal -----------------------------------------

const reveal = ref<{
  title: string;
  url: string;
  username: string;
  expiresAt: number | null;
} | null>(null);
const copyStatus = ref<string | null>(null);

function revealInvitation(
  title: string,
  invitation: InvitationResponse | null | undefined,
  username: string,
): void {
  if (!invitation || invitation.token.length === 0) {
    actionFeedback.value = `${title}: the server did not return an invitation token.`;
    return;
  }
  copyStatus.value = null;
  reveal.value = {
    title,
    url: `/invite/${encodeURIComponent(invitation.token)}`,
    username: username || 'invited user',
    expiresAt: invitation.expires_at ?? null,
  };
}

async function copyRevealedUrl(): Promise<void> {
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

// --- Create account dialog ---------------------------------------------------

const createOpen = ref(false);
const createBusy = ref(false);
const createLocalError = ref<string | null>(null);
const createForm = reactive({
  username: '',
  is_admin: false,
  invite: false,
  password: '',
  actor_password: '',
});

function resetCreateForm(): void {
  createForm.username = '';
  createForm.is_admin = false;
  createForm.invite = false;
  createForm.password = '';
  createForm.actor_password = '';
}

function openCreate(): void {
  settings.clearError('adminAccounts');
  createLocalError.value = null;
  resetCreateForm();
  createOpen.value = true;
}

const createError = computed<UiError | null>(() => {
  if (createLocalError.value) return { message: createLocalError.value, code: 'validation' };
  return accountsError.value;
});

function createDraftDirty(): boolean {
  return (
    createOpen.value &&
    (createForm.username.trim().length > 0 ||
      createForm.password.length > 0 ||
      createForm.actor_password.length > 0 ||
      createForm.is_admin ||
      createForm.invite)
  );
}

async function submitCreate(): Promise<boolean> {
  if (createBusy.value) return false;
  createLocalError.value = null;
  const username = createForm.username.trim();
  if (username.length === 0) {
    createLocalError.value = 'Username is required';
    return false;
  }
  if (!createForm.invite) {
    if (createForm.password.length === 0) {
      createLocalError.value = 'Password is required for an active account';
      return false;
    }
    const lengthError = passwordLengthError(createForm.password);
    if (lengthError) {
      createLocalError.value = lengthError;
      return false;
    }
  } else if (createForm.password.length > 0) {
    createLocalError.value = 'Invited accounts set their password when accepting the invitation';
    return false;
  }
  let actorPassword: string | undefined;
  if (actorNeedsPassword.value) {
    if (createForm.actor_password.length === 0) {
      createLocalError.value = 'Set your admin password to add a user';
      return false;
    }
    if (createForm.actor_password.length < PASSWORD_MIN_LENGTH) {
      createLocalError.value = `Admin password must be at least ${PASSWORD_MIN_LENGTH} characters.`;
      return false;
    }
    actorPassword = createForm.actor_password;
  }
  createBusy.value = true;
  try {
    const body: CreateAccountRequestStrict = {
      username,
      is_admin: createForm.is_admin,
    };
    if (createForm.invite) body.invite = true;
    else body.password = createForm.password;
    if (actorPassword) body.actor_password = actorPassword;
    const created = await settings.createAdminAccount(body);
    if (!created) return false;
    const wasInvite = createForm.invite;
    createOpen.value = false;
    resetCreateForm();
    actionFeedback.value = wasInvite
      ? `Account ${created.username} created as pending invitation (inactive until it sets a password).`
      : `Account ${created.username} created with a password.`;
    if (actorPassword) {
      void session.refreshStatus();
      void settings.refreshAccount();
    }
    if (wasInvite) {
      const invitation = await settings.inviteAccount(created.id);
      if (invitation) {
        actionFeedback.value = `Account ${created.username} created; invitation link issued.`;
        revealInvitation('One-time invitation link', invitation, created.username);
      }
    }
    return true;
  } finally {
    createBusy.value = false;
  }
}

// --- Edit account dialog -----------------------------------------------------

const editOpen = ref(false);
const editBusy = ref(false);
const editLocalError = ref<string | null>(null);
const editTarget = ref<Account | null>(null);
const editForm = reactive({ username: '', is_admin: false, active: true });

function openEdit(account: Account): void {
  settings.clearError('adminAccounts');
  editTarget.value = account;
  editForm.username = account.username;
  editForm.is_admin = account.is_admin;
  editForm.active = account.active;
  editLocalError.value = null;
  editOpen.value = true;
}

const editError = computed<UiError | null>(() => {
  if (editLocalError.value) return { message: editLocalError.value, code: 'validation' };
  return accountsError.value;
});

const editIsSelf = computed(() => isSelfAccount(editTarget.value, currentAccountId.value));

async function submitEdit(): Promise<boolean> {
  const target = editTarget.value;
  if (!target || editBusy.value) return false;
  editLocalError.value = null;
  const username = editForm.username.trim();
  if (username.length === 0) {
    editLocalError.value = 'Username is required';
    return false;
  }
  editBusy.value = true;
  try {
    const patch: {
      username: string;
      is_admin?: boolean;
      active?: boolean;
    } = { username };
    if (!editIsSelf.value) {
      patch.is_admin = editForm.is_admin;
      patch.active = editForm.active;
    }
    const updated = await settings.updateAdminAccount(target.id, patch);
    if (!updated) return false;
    editOpen.value = false;
    actionFeedback.value = `Account ${updated.username} updated.`;
    return true;
  } finally {
    editBusy.value = false;
  }
}

// --- Reset password dialog ---------------------------------------------------

const resetOpen = ref(false);
const resetBusy = ref(false);
const resetTarget = ref<Account | null>(null);
const resetPasswordValue = ref('');
const resetLocalError = ref<string | null>(null);

function openReset(account: Account): void {
  settings.clearError('adminAccounts');
  resetTarget.value = account;
  resetPasswordValue.value = '';
  resetLocalError.value = null;
  resetOpen.value = true;
}

const resetError = computed<UiError | null>(() => {
  if (resetLocalError.value) return { message: resetLocalError.value, code: 'validation' };
  return accountsError.value;
});

async function submitReset(): Promise<boolean> {
  const target = resetTarget.value;
  if (!target || resetBusy.value) return false;
  resetLocalError.value = null;
  if (resetPasswordValue.value.length === 0) {
    resetLocalError.value = 'Password must not be empty';
    return false;
  }
  const lengthError = passwordLengthError(resetPasswordValue.value);
  if (lengthError) {
    resetLocalError.value = lengthError;
    return false;
  }
  resetBusy.value = true;
  try {
    const updated = await settings.resetAdminPassword(target.id, resetPasswordValue.value);
    if (!updated) return false;
    resetOpen.value = false;
    resetPasswordValue.value = '';
    actionFeedback.value = `Password reset for ${updated.username}; all sessions for that account were revoked.`;
    return true;
  } finally {
    resetBusy.value = false;
  }
}

// --- Invite / delete ---------------------------------------------------------

const invitingId = ref<string | null>(null);
const deletingId = ref<string | null>(null);

function confirmInvite(account: Account): void {
  if (!canInvite(account)) return;
  confirmAction({
    header: 'Issue invitation',
    message: `Issue an invitation link for ${account.username}? Any previous unused invitation for this account stops working; the new link is shown once. Accepting activates the account with the new password.`,
    acceptLabel: 'Issue invite',
    accept: async () => {
      if (invitingId.value) return;
      invitingId.value = account.id;
      actionFeedback.value = null;
      try {
        const res = await settings.inviteAccount(account.id);
        if (res) {
          actionFeedback.value = `Invitation issued for ${account.username}.`;
          revealInvitation('One-time invitation link', res, account.username);
        }
      } finally {
        invitingId.value = null;
      }
    },
  });
}

function confirmDeleteAccount(account: Account): void {
  if (isSelf(account)) return;
  confirmAction({
    header: 'Delete account',
    message: `Delete account "${account.username}" (${account.id})? Its sessions and pending invitations are removed; this cannot be undone. You cannot delete your own account or the last active administrator.`,
    acceptLabel: 'Delete account',
    destructive: true,
    accept: async () => {
      if (deletingId.value) return;
      deletingId.value = account.id;
      actionFeedback.value = null;
      try {
        const ok = await settings.deleteAdminAccount(account.id);
        if (ok) actionFeedback.value = `Account ${account.username} deleted.`;
      } finally {
        deletingId.value = null;
      }
    },
  });
}

function editDialogDirty(): boolean {
  if (!editOpen.value) return false;
  const target = editTarget.value;
  if (!target) return false;
  return (
    editForm.username !== target.username ||
    editForm.is_admin !== target.is_admin ||
    editForm.active !== target.active
  );
}

const draftDirty = computed(
  () =>
    createDraftDirty() ||
    editDialogDirty() ||
    (resetOpen.value && resetPasswordValue.value.length > 0),
);

async function saveOpenDrafts(): Promise<boolean> {
  let ok = true;
  if (createDraftDirty()) ok = (await submitCreate()) && ok;
  if (editDialogDirty()) ok = (await submitEdit()) && ok;
  if (resetOpen.value && resetPasswordValue.value.length > 0) {
    ok = (await submitReset()) && ok;
  }
  return ok;
}

function discardOpenDrafts(): void {
  if (createOpen.value) {
    createOpen.value = false;
    resetCreateForm();
    createLocalError.value = null;
  }
  if (editOpen.value) {
    editOpen.value = false;
    editLocalError.value = null;
  }
  if (resetOpen.value) {
    resetOpen.value = false;
    resetPasswordValue.value = '';
    resetLocalError.value = null;
  }
}

useSettingsDraftGuard({
  id: 'users',
  label: 'Account form drafts',
  dirty: () => draftDirty.value,
  save: saveOpenDrafts,
  discard: discardOpenDrafts,
});

onMounted(() => {
  void loadAccounts();
});
</script>

<template>
  <SettingsEditorShell :dirty="false" hide-footer>
    <Message v-if="actionFeedback" severity="success" :closable="false" role="status">
      {{ actionFeedback }}
    </Message>

    <Card>
      <template #title>Accounts</template>
      <template #content>
        <div class="u-col u-gap-3">
          <Message severity="info" :closable="false">
            {{ modeSummary }}. Active accounts sign in with their password; invited accounts stay
            inactive until they accept the invitation and set one. If your admin account has no
            password, adding a user requires setting your admin password first.
          </Message>
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <InputText
              v-model="search"
              size="small"
              placeholder="Filter accounts by username or id"
              aria-label="Filter accounts"
              style="flex: 1 1 14rem; min-width: 10rem"
            />
            <div style="min-width: 8rem">
              <Select
                input-id="admin-accounts-role-filter"
                :model-value="roleFilter"
                :options="ROLE_FILTER_OPTIONS"
                option-label="label"
                option-value="value"
                aria-label="Filter accounts by role"
                style="width: 100%"
                @update:model-value="(value: string | null | undefined) => { roleFilter = value === 'admin' || value === 'user' ? value : 'all'; }"
              />
            </div>
            <div style="min-width: 8rem">
              <Select
                input-id="admin-accounts-status-filter"
                :model-value="statusFilter"
                :options="STATUS_FILTER_OPTIONS"
                option-label="label"
                option-value="value"
                aria-label="Filter accounts by state"
                style="width: 100%"
                @update:model-value="(value: string | null | undefined) => { statusFilter = value === 'active' || value === 'inactive' ? value : 'all'; }"
              />
            </div>
            <Button label="New account" size="small" @click="openCreate" />
            <Button
              label="Refresh"
              size="small"
              severity="secondary"
              outlined
              :loading="accountsLoading"
              @click="loadAccounts"
            />
          </div>

          <ErrorAlert :error="accountsError" title="Accounts error" retry-label="Retry" @retry="loadAccounts" />

          <div v-if="accountsLoading && accounts.length === 0" class="u-col u-gap-2" aria-busy="true" aria-label="Loading accounts">
            <Skeleton width="100%" height="3rem" border-radius="6px" />
            <Skeleton width="100%" height="3rem" border-radius="6px" />
          </div>
          <Message v-else-if="filteredAccounts.length === 0" severity="info" :closable="false">
            {{ accounts.length === 0 ? 'No accounts reported.' : 'No accounts match the current filters.' }}
          </Message>
          <ul v-else class="admin-list">
            <li
              v-for="account in filteredAccounts"
              :key="account.id"
              class="admin-row u-flex u-gap-2"
              style="align-items: center; flex-wrap: wrap"
            >
              <div class="u-col u-grow" style="min-width: 12rem">
                <span class="u-flex u-gap-1" style="align-items: center; flex-wrap: wrap">
                  <strong>{{ account.username }}</strong>
                  <Tag
                    :value="account.is_admin ? 'admin' : 'user'"
                    :severity="account.is_admin ? 'warn' : 'secondary'"
                  />
                  <Tag v-if="isPendingInvite(account)" value="invitation pending" severity="warn" />
                  <Tag v-else-if="!account.active" value="inactive" severity="secondary" />
                  <Tag v-if="!account.has_password" :value="passwordTagLabel(account)" severity="info" />
                </span>
                <span class="u-muted admin-meta">
                  {{ account.id }} - created {{ formatDateTime(account.created_at) || 'n/a' }}
                  <template v-if="typeof account.revision === 'number'"> - rev {{ account.revision }}</template>
                </span>
              </div>
              <div class="u-flex u-gap-1" style="align-items: center; flex-wrap: wrap">
                <Button label="Edit" size="small" severity="secondary" text @click="openEdit(account)" />
                <Button
                  label="Reset password"
                  size="small"
                  severity="secondary"
                  text
                  :title="account.active ? undefined : 'Set a password, then activate the account with Edit'"
                  @click="openReset(account)"
                />
                <Button
                  label="Issue invite"
                  size="small"
                  severity="secondary"
                  text
                  :loading="invitingId === account.id"
                  :disabled="invitingId !== null || !canInvite(account)"
                  :title="inviteBlockedReason(account)"
                  @click="confirmInvite(account)"
                />
                <Button
                  label="Delete"
                  size="small"
                  severity="danger"
                  text
                  :loading="deletingId === account.id"
                  :disabled="deletingId !== null || isSelf(account)"
                  :title="isSelf(account) ? 'Sign in as another admin to delete your own account' : undefined"
                  @click="confirmDeleteAccount(account)"
                />
              </div>
            </li>
          </ul>
        </div>
      </template>
    </Card>

    <!-- Create account -->
    <Dialog
      :visible="createOpen"
      modal
      header="New account"
      :style="{ width: 'min(34rem, 94vw)' }"
      @update:visible="(value: boolean) => { if (!value) createOpen = false; }"
    >
      <div class="u-col u-gap-3">
        <ErrorAlert :error="createError" />
        <div class="u-col u-gap-1">
          <label for="new-account-username">Username <span aria-hidden="true">*</span></label>
          <InputText id="new-account-username" v-model="createForm.username" style="width: 100%" />
        </div>
        <label for="new-account-admin" class="u-flex u-gap-2" style="align-items: center">
          <Checkbox
            input-id="new-account-admin"
            :model-value="createForm.is_admin"
            binary
            @update:model-value="(value: unknown) => { createForm.is_admin = Boolean(value); }"
          />
          Administrator
        </label>
        <label for="new-account-invite" class="u-flex u-gap-2" style="align-items: center">
          <Checkbox
            input-id="new-account-invite"
            :model-value="createForm.invite"
            binary
            @update:model-value="(value: unknown) => { createForm.invite = Boolean(value); if (createForm.invite) createForm.password = ''; }"
          />
          Create as pending invitation (inactive until the invitation is accepted; no password yet)
        </label>
        <template v-if="!createForm.invite">
          <div class="u-col u-gap-1">
            <label for="new-account-password">
              Password <span aria-hidden="true">*</span>
            </label>
            <Password
              input-id="new-account-password"
              :model-value="createForm.password"
              :feedback="false"
              toggle-mask
              :disabled="createBusy"
              placeholder="Write-only account password"
              style="width: 100%"
              @update:model-value="(value: string | null | undefined) => { createForm.password = value ?? ''; }"
            />
            <small class="u-muted">
              Required for an active account; at least {{ PASSWORD_MIN_LENGTH }} characters.
            </small>
          </div>
        </template>
        <Message v-else severity="info" :closable="false">
          The invited account is inactive and passwordless until it accepts the invitation and
          chooses a password.
        </Message>
        <div v-if="actorNeedsPassword" class="u-col u-gap-1">
          <label for="new-account-actor-password">
            Set your admin password <span aria-hidden="true">*</span>
          </label>
          <Password
            input-id="new-account-actor-password"
            :model-value="createForm.actor_password"
            :feedback="false"
            toggle-mask
            :disabled="createBusy"
            placeholder="Your new admin password"
            style="width: 100%"
            @update:model-value="(value: string | null | undefined) => { createForm.actor_password = value ?? ''; }"
          />
          <small class="u-muted">
            Your admin account has no password. Adding a user requires setting your admin password
            now; you stay signed in and other sessions for your account are signed out. At least
            {{ PASSWORD_MIN_LENGTH }} characters.
          </small>
        </div>
      </div>
      <template #footer>
        <div class="u-flex u-gap-2" style="justify-content: flex-end; flex-wrap: wrap">
          <Button label="Cancel" severity="secondary" text :disabled="createBusy" @click="createOpen = false" />
          <Button label="Create account" :loading="createBusy" :disabled="createBusy" @click="submitCreate" />
        </div>
      </template>
    </Dialog>

    <!-- Edit account -->
    <Dialog
      :visible="editOpen"
      modal
      header="Edit account"
      :style="{ width: 'min(30rem, 94vw)' }"
      @update:visible="(value: boolean) => { if (!value) editOpen = false; }"
    >
      <div class="u-col u-gap-3">
        <ErrorAlert :error="editError" />
        <div class="u-col u-gap-1">
          <label for="edit-account-username">Username</label>
          <InputText id="edit-account-username" v-model="editForm.username" style="width: 100%" />
        </div>
        <label for="edit-account-admin" class="u-flex u-gap-2" style="align-items: center">
          <Checkbox
            input-id="edit-account-admin"
            :model-value="editForm.is_admin"
            binary
            :disabled="editIsSelf"
            @update:model-value="(value: unknown) => { editForm.is_admin = Boolean(value); }"
          />
          Administrator
        </label>
        <label for="edit-account-active" class="u-flex u-gap-2" style="align-items: center">
          <Checkbox
            input-id="edit-account-active"
            :model-value="editForm.active"
            binary
            :disabled="editIsSelf"
            @update:model-value="(value: unknown) => { editForm.active = Boolean(value); }"
          />
          Active
        </label>
        <small v-if="editIsSelf" class="u-muted">
          Sign in as another admin to change your role or active status. You can still update your
          own username here.
        </small>
        <small
          v-if="editTarget && !editTarget.active && !editTarget.has_password"
          class="u-muted"
        >
          Pending invitation accounts need a password before they can be activated; use Reset
          password or have them accept the invitation.
        </small>
        <small class="u-muted">
          At least one active administrator must always exist; only another active admin can
          promote, demote, deactivate, or delete an account. The server rejects violating edits.
        </small>
      </div>
      <template #footer>
        <div class="u-flex u-gap-2" style="justify-content: flex-end; flex-wrap: wrap">
          <Button label="Cancel" severity="secondary" text :disabled="editBusy" @click="editOpen = false" />
          <Button label="Save account" :loading="editBusy" :disabled="editBusy" @click="submitEdit" />
        </div>
      </template>
    </Dialog>

    <!-- Reset password -->
    <Dialog
      :visible="resetOpen"
      modal
      :header="`Reset password${resetTarget ? `: ${resetTarget.username}` : ''}`"
      :style="{ width: 'min(30rem, 94vw)' }"
      @update:visible="(value: boolean) => { if (!value) resetOpen = false; }"
    >
      <div class="u-col u-gap-3">
        <ErrorAlert :error="resetError" />
        <div class="u-col u-gap-1">
          <label for="reset-account-password">New password <span aria-hidden="true">*</span></label>
          <Password
            input-id="reset-account-password"
            :model-value="resetPasswordValue"
            :feedback="false"
            toggle-mask
            placeholder="Write-only replacement password"
            style="width: 100%"
            @update:model-value="(value: string | null | undefined) => { resetPasswordValue = value ?? ''; }"
          />
          <small class="u-muted">
            Write-only; the existing password is never displayed. At least {{ PASSWORD_MIN_LENGTH }}
            characters. Resetting revokes every session family for the account and drops pending
            invitations.
          </small>
        </div>
      </div>
      <template #footer>
        <div class="u-flex u-gap-2" style="justify-content: flex-end; flex-wrap: wrap">
          <Button label="Cancel" severity="secondary" text :disabled="resetBusy" @click="resetOpen = false" />
          <Button label="Reset password" :loading="resetBusy" :disabled="resetBusy" @click="submitReset" />
        </div>
      </template>
    </Dialog>

    <!-- One-time invitation URL -->
    <Dialog
      :visible="reveal !== null"
      modal
      :header="reveal?.title ?? 'Invitation link'"
      :style="{ width: 'min(36rem, 94vw)' }"
      @update:visible="(value: boolean) => { if (!value) closeReveal(); }"
    >
      <div v-if="reveal" class="u-col u-gap-3">
        <Message severity="warn" :closable="false">
          Copy this invitation link now. It is shown only once and cannot be retrieved later; issue
          a new invite to generate a new link.
        </Message>
        <dl class="invite-dl">
          <dt>Account</dt>
          <dd>{{ reveal.username }}</dd>
          <dt>Expires</dt>
          <dd>{{ formatDateTime(reveal.expiresAt) || 'n/a' }}</dd>
        </dl>
        <div class="u-col u-gap-1">
          <label for="invite-reveal-url">Invitation URL</label>
          <InputText id="invite-reveal-url" :model-value="reveal.url" readonly style="width: 100%" />
        </div>
        <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
          <Button label="Copy link" size="small" @click="copyRevealedUrl" />
          <span class="u-muted" role="status" aria-live="polite" style="font-size: 0.8rem">
            {{ copyStatus ?? '' }}
          </span>
        </div>
      </div>
      <template #footer>
        <div class="u-flex u-gap-2" style="justify-content: flex-end">
          <Button label="Close" severity="secondary" text @click="closeReveal" />
        </div>
      </template>
    </Dialog>
  </SettingsEditorShell>
</template>

<style scoped>
.admin-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.admin-row {
  padding: 0.45rem 0.55rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  border-radius: 6px;
}
.admin-meta {
  font-size: 0.78rem;
  overflow-wrap: anywhere;
}
.invite-dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.2rem 0.75rem;
  margin: 0;
  font-size: 0.85rem;
}
.invite-dl dt {
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.invite-dl dd {
  margin: 0;
}
</style>
