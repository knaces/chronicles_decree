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
import type { Account, InvitationResponse } from '@/contracts/wire.generated';
import { formatDateTime } from '@/composables/format';
import { useConfirmAction } from '@/composables/useConfirmAction';
import { useSettingsDraftGuard } from '@/composables/useSettingsDraftGuard';
import { copyToClipboard } from '@/components/collections';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';
import SettingsEditorShell from '@/components/settings/SettingsEditorShell.vue';
import {
  authModeLabel,
  inviteAllowed,
  isDesignatedSingleAccount,
} from '@/app/auth-modes';

// Admin accounts page: list (client-side search/filter), create
// `{username, is_admin}`, edit `{username, is_admin, active}`, issue
// invitation link shown once, reset password, and delete with expected
// revision. Invitations are per-account one-time links; no invitation list
// route exists.

const settings = useSettingsStore();
const session = useSessionStore();
const confirmAction = useConfirmAction();

const authMode = computed(() => session.authMode);
const singleAccountId = computed(() => session.authStatus?.single_account_id ?? '');
const isSingleMode = computed(() => authMode.value !== 'multi');
const modeSummary = computed(() =>
  isSingleMode.value
    ? 'Single-user mode: only the single-mode administrator can sign in. Other accounts stay dormant until multi-user mode is enabled in Admin > System.'
    : 'Multi-user mode: active accounts with passwords can sign in; invitations let passwordless accounts set a password.',
);

function isSingleAdmin(account: Account): boolean {
  return isDesignatedSingleAccount(authMode.value, account.id, singleAccountId.value);
}

function canInvite(account: Account): boolean {
  return !account.has_password && inviteAllowed(authMode.value, account.id, singleAccountId.value);
}

function inviteBlockedReason(account: Account): string | undefined {
  if (canInvite(account)) return undefined;
  if (account.has_password) return 'Account already has a password';
  return 'Invitations are limited to the single-mode admin in single-user mode';
}

function passwordTagLabel(account: Account): string {
  if (account.has_password) return 'password set';
  return isSingleMode.value ? 'no password (set one for multi)' : 'no password (invite pending)';
}

const search = ref('');
const roleFilter = ref<'' | 'admin' | 'user'>('');
const statusFilter = ref<'' | 'active' | 'inactive'>('');
const accountsLoading = ref(false);
const actionFeedback = ref<string | null>(null);

const ROLE_FILTER_OPTIONS = [
  { label: 'All roles', value: '' },
  { label: 'Admin', value: 'admin' },
  { label: 'User', value: 'user' },
];
const STATUS_FILTER_OPTIONS = [
  { label: 'All states', value: '' },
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
const createForm = reactive({ username: '', is_admin: false, invite: true });

function openCreate(): void {
  settings.clearError('adminAccounts');
  createLocalError.value = null;
  createForm.username = '';
  createForm.is_admin = false;
  createForm.invite = !isSingleMode.value;
  createOpen.value = true;
}

const createError = computed<UiError | null>(() => {
  if (createLocalError.value) return { message: createLocalError.value, code: 'validation' };
  return accountsError.value;
});

async function submitCreate(): Promise<boolean> {
  if (createBusy.value) return false;
  createLocalError.value = null;
  const username = createForm.username.trim();
  if (username.length === 0) {
    createLocalError.value = 'Username is required';
    return false;
  }
  createBusy.value = true;
  try {
    const created = await settings.createAdminAccount({
      username,
      is_admin: createForm.is_admin,
    });
    if (!created) return false;
    createOpen.value = false;
    actionFeedback.value = isSingleMode.value
      ? `Account ${created.username} created without a password; it stays dormant in single-user mode.`
      : `Account ${created.username} created (no password set).`;
    if (createForm.invite && !isSingleMode.value) {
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

const editProtected = computed(() => {
  const target = editTarget.value;
  return target ? isSingleAdmin(target) : false;
});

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
    const updated = await settings.updateAdminAccount(target.id, {
      username,
      is_admin: editForm.is_admin,
      active: editForm.active,
    });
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
  if (resetPasswordValue.value.trim().length === 0) {
    resetLocalError.value = 'Password must not be empty';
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
    message: `Issue an invitation link for ${account.username}? Any previous unused invitation for this account stops working; the new link is shown once.`,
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
  if (isSingleAdmin(account)) return;
  confirmAction({
    header: 'Delete account',
    message: `Delete account "${account.username}" (${account.id})? The last active administrator and the single-mode admin cannot be removed while single-user mode is active. This cannot be undone.`,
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
    (createOpen.value && createForm.username.trim().length > 0) ||
    editDialogDirty() ||
    (resetOpen.value && resetPasswordValue.value.length > 0),
);

async function saveOpenDrafts(): Promise<boolean> {
  let ok = true;
  if (createOpen.value && createForm.username.trim().length > 0) {
    ok = (await submitCreate()) && ok;
  }
  if (editDialogDirty()) ok = (await submitEdit()) && ok;
  if (resetOpen.value && resetPasswordValue.value.length > 0) {
    ok = (await submitReset()) && ok;
  }
  return ok;
}

function discardOpenDrafts(): void {
  if (createOpen.value) {
    createOpen.value = false;
    createForm.username = '';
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
            {{ authModeLabel(authMode) }} - {{ modeSummary }}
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
                @update:model-value="(value: string | null | undefined) => { roleFilter = value === 'admin' || value === 'user' ? value : ''; }"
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
                @update:model-value="(value: string | null | undefined) => { statusFilter = value === 'active' || value === 'inactive' ? value : ''; }"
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
                  <Tag v-if="isSingleAdmin(account)" value="single-mode admin" severity="success" />
                  <Tag v-if="!account.active" value="inactive" severity="secondary" />
                  <Tag v-if="!account.has_password" :value="passwordTagLabel(account)" severity="info" />
                  <Tag v-if="isSingleMode && !isSingleAdmin(account)" value="dormant in single mode" severity="secondary" />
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
                  :disabled="deletingId !== null || isSingleAdmin(account)"
                  :title="isSingleAdmin(account) ? 'The single-mode admin cannot be deleted in single-user mode' : undefined"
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
            :disabled="isSingleMode"
            @update:model-value="(value: unknown) => { createForm.invite = !isSingleMode && Boolean(value); }"
          />
          Issue an invitation link after creating (multi-user mode, or the single-mode admin)
        </label>
        <small v-if="isSingleMode" class="u-muted">
          In single-user mode new accounts are passwordless and dormant until multi-user mode is enabled;
          set their password with Reset password before switching.
        </small>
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
            :disabled="editProtected"
            @update:model-value="(value: unknown) => { editForm.is_admin = Boolean(value); }"
          />
          Administrator
        </label>
        <label for="edit-account-active" class="u-flex u-gap-2" style="align-items: center">
          <Checkbox
            input-id="edit-account-active"
            :model-value="editForm.active"
            binary
            :disabled="editProtected"
            @update:model-value="(value: unknown) => { editForm.active = Boolean(value); }"
          />
          Active
        </label>
        <small v-if="editProtected" class="u-muted">
          The single-mode admin must stay an active administrator while single-user mode is active.
        </small>
        <small class="u-muted">
          The last active administrator cannot be demoted, deactivated, or deleted; the server rejects
          violating edits.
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
          <small class="u-muted">Write-only; the existing password is never displayed. Resetting revokes every session family for the account.</small>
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
