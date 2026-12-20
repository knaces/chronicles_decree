// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount } from '@vue/test-utils';

vi.mock('@/sync', async () => (await import('./admin-test-utils')).createAdminSyncModule());

import AdminUsersSection from '../admin/AdminUsersSection.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { buildInviteUrl } from '../admin/admin-core';
import {
  adminHarness,
  bodyQuery,
  makeAccount,
  mountAdminSection,
  resetAdminHarness,
  setActor,
  setBodyInput,
  settle,
} from './admin-test-utils';

enableAutoUnmount(afterEach);

const ACTOR = makeAccount('acc-admin', 'admin', { is_admin: true });
const ACTOR_PASSWORDLESS = makeAccount('acc-admin', 'admin', {
  has_password: false,
  is_admin: true,
});
const BOB_PENDING = makeAccount('acc-bob', 'bob', { active: false, has_password: false });
const CAROL_ACTIVE = makeAccount('acc-carol', 'carol', { active: true, has_password: true });

beforeEach(() => {
  document.body.innerHTML = '';
  resetAdminHarness();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function row(wrapper: { find: (selector: string) => any }, id: string) {
  return wrapper.find(`[data-user-row][data-user-id="${id}"]`);
}

// Template order: create(0), edit(1), reset(2), reveal(3); confirms: invite(0), delete(1), clear(2).
function dialog(wrapper: { findAllComponents: (component: unknown) => any[] }, index: number) {
  return wrapper.findAllComponents(DialogContainer)[index]!;
}

function confirm(wrapper: { findAllComponents: (component: unknown) => any[] }, index: number) {
  return wrapper.findAllComponents(ConfirmDialog)[index]!;
}

async function clickCreate(wrapper: { find: (selector: string) => any }): Promise<void> {
  await wrapper.find('[data-user-create]').trigger('click');
  await settle();
  expect(document.body.querySelector('[data-user-create-dialog]')).not.toBeNull();
}

describe('AdminUsersSection listing, tags, and disabled reasons', () => {
  it('lists accounts with role/state tags, self delete guard, and invite eligibility reasons', async () => {
    adminHarness.accounts.list.mockResolvedValue([ACTOR, BOB_PENDING, CAROL_ACTIVE]);
    setActor(ACTOR);

    const { wrapper } = await mountAdminSection(AdminUsersSection);
    expect(wrapper.find('[data-admin-section="users"]').exists()).toBe(true);
    expect(wrapper.findAll('[data-user-row]')).toHaveLength(3);

    const self = row(wrapper, 'acc-admin');
    expect(self.find('[data-user-role]').text()).toBe('admin');
    expect(self.find('[data-user-state="active"]').text()).toBe('active');
    expect((self.find('[data-user-delete]').element as HTMLButtonElement).disabled).toBe(true);
    expect(self.find('[data-user-delete-reason]').text()).toBe(
      'cannot delete your own account; another admin must delete it',
    );
    expect(self.find('[data-user-invite-reason]').text()).toBe('Account already has a password');

    const pending = row(wrapper, 'acc-bob');
    expect(pending.find('[data-user-role]').text()).toBe('user');
    expect(pending.find('[data-user-state="pending-invite"]').text()).toBe('invitation pending');
    expect((pending.find('[data-user-invite]').element as HTMLButtonElement).disabled).toBe(false);
    expect(pending.find('[data-user-invite-reason]').exists()).toBe(false);
    expect((pending.find('[data-user-delete]').element as HTMLButtonElement).disabled).toBe(false);
    expect(pending.find('[data-user-delete-reason]').exists()).toBe(false);

    const active = row(wrapper, 'acc-carol');
    expect(active.find('[data-user-state="active"]').text()).toBe('active');
    expect((active.find('[data-user-invite]').element as HTMLButtonElement).disabled).toBe(true);
    expect(active.find('[data-user-invite-reason]').text()).toBe('Account already has a password');
    expect((active.find('[data-user-delete]').element as HTMLButtonElement).disabled).toBe(false);
    // Multi-account rows cannot clear a password (server sole-account guard).
    expect((self.find('[data-user-clear-action]').element as HTMLButtonElement).disabled).toBe(true);
    expect(self.find('[data-user-clear-reason]').text()).toBe(
      'Remove all other users before clearing the password',
    );
    expect((active.find('[data-user-clear-action]').element as HTMLButtonElement).disabled).toBe(true);
    expect(active.find('[data-user-clear-reason]').text()).toBe(
      'Remove all other users before clearing the password',
    );
  });

  it('blocks invites and shows the actor-password hint for an unknown actor state', async () => {
    adminHarness.accounts.list.mockResolvedValue([BOB_PENDING]);
    setActor(null);

    const { wrapper } = await mountAdminSection(AdminUsersSection);
    const pending = row(wrapper, 'acc-bob');
    expect((pending.find('[data-user-invite]').element as HTMLButtonElement).disabled).toBe(true);
    expect(pending.find('[data-user-invite-reason]').text()).toBe(
      'Set your admin password before issuing invitations',
    );
  });

  it('disables clear password for a sole passwordless account', async () => {
    adminHarness.accounts.list.mockResolvedValue([ACTOR_PASSWORDLESS]);
    setActor(ACTOR_PASSWORDLESS);

    const { wrapper } = await mountAdminSection(AdminUsersSection);
    const sole = row(wrapper, 'acc-admin');
    expect((sole.find('[data-user-clear-action]').element as HTMLButtonElement).disabled).toBe(true);
    expect(sole.find('[data-user-clear-reason]').text()).toBe('Account has no password');
  });

  it('shows actor-password invite blocking reason when the acting admin is passwordless', async () => {
    adminHarness.accounts.list.mockResolvedValue([ACTOR_PASSWORDLESS, BOB_PENDING]);
    setActor(ACTOR_PASSWORDLESS);

    const { wrapper } = await mountAdminSection(AdminUsersSection);
    const pending = row(wrapper, 'acc-bob');
    expect((pending.find('[data-user-invite]').element as HTMLButtonElement).disabled).toBe(true);
    expect(pending.find('[data-user-invite-reason]').text()).toBe(
      'Set your admin password before issuing invitations',
    );
    const self = row(wrapper, 'acc-admin');
    expect(self.find('[data-user-invite-reason]').text()).toBe(
      'Account must be inactive until invitation acceptance',
    );
  });

  it('shows loading then list error with Retry', async () => {
    adminHarness.accounts.list.mockRejectedValueOnce({
      status: 503,
      code: 'unavailable',
      message: 'accounts offline',
    });
    const { wrapper } = await mountAdminSection(AdminUsersSection);
    expect(wrapper.find('[data-user-error]').text()).toContain('accounts offline');
    expect(wrapper.find('[data-user-retry]').exists()).toBe(true);

    adminHarness.accounts.list.mockResolvedValueOnce([ACTOR]);
    await wrapper.find('[data-user-retry]').trigger('click');
    await settle();
    expect(wrapper.find('[data-user-error]').exists()).toBe(false);
    expect(wrapper.findAll('[data-user-row]')).toHaveLength(1);
  });
});

describe('AdminUsersSection create account', () => {
  it('validates active create input and sends the active password payload without actor_password', async () => {
    adminHarness.accounts.list.mockResolvedValue([ACTOR]);
    setActor(ACTOR);
    const created = makeAccount('acc-new', 'bob');
    adminHarness.accounts.create.mockResolvedValueOnce(created);

    const { wrapper } = await mountAdminSection(AdminUsersSection);
    await clickCreate(wrapper);
    expect(document.body.querySelector('[data-user-create-actor-password]')).toBeNull();
    adminHarness.accounts.list.mockResolvedValueOnce([ACTOR, created]);

    bodyQuery<HTMLButtonElement>('[data-user-create-submit]').click();
    await settle();
    expect(bodyQuery('[data-user-create-error]').textContent).toContain('Username is required');

    setBodyInput('[data-user-create-username]', 'bob');
    await settle();
    expect(document.body.querySelector('[data-user-create-error]')).toBeNull();
    bodyQuery<HTMLButtonElement>('[data-user-create-submit]').click();
    await settle();
    expect(bodyQuery('[data-user-create-error]').textContent).toContain(
      'Password is required for an active account',
    );

    setBodyInput('[data-user-create-password]', 'short');
    await settle();
    bodyQuery<HTMLButtonElement>('[data-user-create-submit]').click();
    await settle();
    expect(bodyQuery('[data-user-create-error]').textContent).toContain(
      'Password must be at least 8 characters.',
    );
    expect(adminHarness.accounts.create).not.toHaveBeenCalled();

    setBodyInput('[data-user-create-password]', 'bobpass123');
    await settle();
    bodyQuery<HTMLButtonElement>('[data-user-create-submit]').click();
    await settle();
    expect(adminHarness.accounts.create).toHaveBeenCalledWith({
      username: 'bob',
      is_admin: false,
      password: 'bobpass123',
    });
    expect(wrapper.find('[data-user-feedback]').text()).toBe('Account bob created with a password.');
    expect(dialog(wrapper, 0).props('open')).toBe(false);
    // Actor already has a password: no refresh path triggered.
    expect(adminHarness.authStatus).not.toHaveBeenCalled();
  });

  it('shows actor_password when the acting admin is passwordless, requires it, and refreshes session/account', async () => {
    adminHarness.accounts.list.mockResolvedValue([ACTOR_PASSWORDLESS]);
    setActor(ACTOR_PASSWORDLESS);
    const created = makeAccount('acc-new', 'bob');
    adminHarness.accounts.create.mockResolvedValueOnce(created);

    const { wrapper } = await mountAdminSection(AdminUsersSection);
    await clickCreate(wrapper);
    adminHarness.accounts.list.mockResolvedValueOnce([ACTOR_PASSWORDLESS, created]);
    expect(document.body.querySelector('[data-user-create-actor-password]')).not.toBeNull();
    expect(bodyQuery('[data-user-create-actor-note]').textContent).toContain(
      'Set your admin password to add a user',
    );

    setBodyInput('[data-user-create-username]', 'bob');
    setBodyInput('[data-user-create-password]', 'bobpass123');
    await settle();
    bodyQuery<HTMLButtonElement>('[data-user-create-submit]').click();
    await settle();
    expect(bodyQuery('[data-user-create-error]').textContent).toContain(
      'Set your admin password to add a user',
    );
    expect(adminHarness.accounts.create).not.toHaveBeenCalled();

    setBodyInput('[data-user-create-actor-password]', 'short');
    await settle();
    bodyQuery<HTMLButtonElement>('[data-user-create-submit]').click();
    await settle();
    expect(bodyQuery('[data-user-create-error]').textContent).toContain(
      'Admin password must be at least 8 characters.',
    );
    expect(adminHarness.accounts.create).not.toHaveBeenCalled();

    setBodyInput('[data-user-create-actor-password]', 'localpass1');
    await settle();
    bodyQuery<HTMLButtonElement>('[data-user-create-submit]').click();
    await settle();
    expect(adminHarness.accounts.create).toHaveBeenCalledWith({
      username: 'bob',
      is_admin: false,
      password: 'bobpass123',
      actor_password: 'localpass1',
    });
    expect(adminHarness.authStatus).toHaveBeenCalledTimes(1);
    expect(adminHarness.accountGet).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-user-feedback]').text()).toBe('Account bob created with a password.');
    expect(dialog(wrapper, 0).props('open')).toBe(false);
  });

  it('shows actor_password for an unknown actor state, allows empty submission without sending it or refreshing', async () => {
    adminHarness.accounts.list.mockResolvedValue([]);
    setActor(null);
    const created = makeAccount('acc-new', 'bob');
    adminHarness.accounts.create.mockResolvedValueOnce(created);

    const { wrapper } = await mountAdminSection(AdminUsersSection);
    await clickCreate(wrapper);
    adminHarness.accounts.list.mockResolvedValueOnce([created]);
    expect(document.body.querySelector('[data-user-create-actor-password]')).not.toBeNull();
    expect(bodyQuery('[data-user-create-actor-note]').textContent).toContain(
      'Required if your account has no password',
    );

    setBodyInput('[data-user-create-username]', 'bob');
    setBodyInput('[data-user-create-password]', 'bobpass123');
    await settle();
    bodyQuery<HTMLButtonElement>('[data-user-create-submit]').click();
    await settle();
    expect(adminHarness.accounts.create).toHaveBeenCalledWith({
      username: 'bob',
      is_admin: false,
      password: 'bobpass123',
    });
    // Empty actor_password is omitted and triggers no actor refresh.
    expect(adminHarness.authStatus).not.toHaveBeenCalled();
    expect(adminHarness.accountGet).not.toHaveBeenCalled();
    expect(wrapper.find('[data-user-feedback]').text()).toBe('Account bob created with a password.');
  });

  it('sends a non-empty actor_password for an unknown actor and refreshes session/account', async () => {
    adminHarness.accounts.list.mockResolvedValue([]);
    setActor(null);
    const created = makeAccount('acc-new', 'bob');
    adminHarness.accounts.create.mockResolvedValueOnce(created);

    const { wrapper } = await mountAdminSection(AdminUsersSection);
    await clickCreate(wrapper);
    adminHarness.accounts.list.mockResolvedValueOnce([created]);
    setBodyInput('[data-user-create-username]', 'bob');
    setBodyInput('[data-user-create-password]', 'bobpass123');
    setBodyInput('[data-user-create-actor-password]', 'localpass1');
    await settle();
    bodyQuery<HTMLButtonElement>('[data-user-create-submit]').click();
    await settle();
    expect(adminHarness.accounts.create).toHaveBeenCalledWith({
      username: 'bob',
      is_admin: false,
      password: 'bobpass123',
      actor_password: 'localpass1',
    });
    expect(adminHarness.authStatus).toHaveBeenCalledTimes(1);
    expect(adminHarness.accountGet).toHaveBeenCalledTimes(1);
  });

  it('creates an invited account inactive, clears/disables password, issues invitation, and reveals the one-time link', async () => {
    adminHarness.accounts.list.mockResolvedValue([ACTOR]);
    setActor(ACTOR);
    const created = makeAccount('acc-new', 'carol', { active: false, has_password: false });
    adminHarness.accounts.create.mockResolvedValueOnce(created);
    adminHarness.accounts.invite.mockResolvedValueOnce({
      expires_at: 1760001000000,
      token: 'tok 1',
    });

    const { wrapper } = await mountAdminSection(AdminUsersSection);
    await clickCreate(wrapper);
    adminHarness.accounts.list.mockResolvedValueOnce([ACTOR, created]);
    setBodyInput('[data-user-create-username]', 'carol');
    setBodyInput('[data-user-create-password]', 'will-clear');
    await settle();
    (bodyQuery('[data-user-create-invite]') as HTMLElement).click();
    await settle();

    const passwordInput = bodyQuery<HTMLInputElement>('[data-user-create-password]');
    expect(passwordInput.disabled).toBe(true);
    expect(passwordInput.value).toBe('');
    expect(bodyQuery('[data-user-create-invite-note]').textContent).toBe(
      'Invited accounts set their password when accepting the invitation',
    );

    bodyQuery<HTMLButtonElement>('[data-user-create-submit]').click();
    await settle();
    expect(adminHarness.accounts.create).toHaveBeenCalledWith({
      username: 'carol',
      is_admin: false,
      invite: true,
    });
    expect(adminHarness.accounts.invite).toHaveBeenCalledWith('acc-new');
    expect(wrapper.find('[data-user-feedback]').text()).toBe(
      'Account carol created; invitation link issued.',
    );

    const reveal = bodyQuery('[data-invite-token]');
    expect(dialog(wrapper, 3).props('open')).toBe(true);
    expect(dialog(wrapper, 3).props('title')).toBe('One-time invitation link');
    expect(reveal.textContent).toContain('Copy this invitation link now');
    expect(reveal.textContent).toContain('carol');
    expect(reveal.textContent).toContain('Expires');
    const urlInput = bodyQuery<HTMLInputElement>('[data-invite-url]');
    expect(urlInput.value).toBe(buildInviteUrl('tok 1'));
    expect(urlInput.readOnly).toBe(true);

    // Copy failure reports the inline manual-copy fallback without throwing.
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    try {
      bodyQuery<HTMLButtonElement>('[data-invite-copy]').click();
      await settle();
      expect(bodyQuery('[data-invite-copy-status]').textContent).toBe(
        'Clipboard unavailable; select and copy the link manually.',
      );
    } finally {
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
      else delete (navigator as unknown as { clipboard?: unknown }).clipboard;
    }

    bodyQuery<HTMLButtonElement>('[data-invite-close]').click();
    await settle();
    expect(dialog(wrapper, 3).props('open')).toBe(false);
  });

  it('reports a missing invitation token inline instead of opening the reveal dialog', async () => {
    adminHarness.accounts.list.mockResolvedValue([ACTOR]);
    setActor(ACTOR);
    const created = makeAccount('acc-new', 'carol', { active: false, has_password: false });
    adminHarness.accounts.create.mockResolvedValueOnce(created);
    adminHarness.accounts.invite.mockResolvedValueOnce({ expires_at: 1, token: '' });

    const { wrapper } = await mountAdminSection(AdminUsersSection);
    await clickCreate(wrapper);
    adminHarness.accounts.list.mockResolvedValueOnce([ACTOR, created]);
    setBodyInput('[data-user-create-username]', 'carol');
    await settle();
    (bodyQuery('[data-user-create-invite]') as HTMLElement).click();
    await settle();
    bodyQuery<HTMLButtonElement>('[data-user-create-submit]').click();
    await settle();
    expect(dialog(wrapper, 3).props('open')).toBe(false);
    expect(wrapper.find('[data-user-feedback-error]').text()).toContain(
      'One-time invitation link: the server did not return an invitation token.',
    );
  });
});

describe('AdminUsersSection edit, reset, invite, and delete', () => {
  it('disables self role/active controls with a hint and omits them from the self edit payload', async () => {
    adminHarness.accounts.list.mockResolvedValue([ACTOR, BOB_PENDING]);
    setActor(ACTOR);
    const updatedSelf = makeAccount('acc-admin', 'root', { is_admin: true, revision: 2 });
    adminHarness.accounts.update.mockResolvedValueOnce(updatedSelf);

    const { wrapper } = await mountAdminSection(AdminUsersSection);
    await row(wrapper, 'acc-admin').find('[data-user-edit-action]').trigger('click');
    await settle();
    adminHarness.accounts.list.mockResolvedValueOnce([updatedSelf, BOB_PENDING]);
    expect(bodyQuery('[data-user-edit]').textContent).toContain(
      'Sign in as another admin to change your role',
    );
    expect((bodyQuery('[data-user-edit-is-admin]') as HTMLButtonElement).disabled).toBe(true);
    expect((bodyQuery('[data-user-edit-active]') as HTMLButtonElement).disabled).toBe(true);

    setBodyInput('[data-user-edit-username]', 'root');
    await settle();
    bodyQuery<HTMLButtonElement>('[data-user-edit-submit]').click();
    await settle();
    expect(adminHarness.accounts.update).toHaveBeenCalledWith('acc-admin', {
      expected_revision: 1,
      username: 'root',
    });
    expect(wrapper.find('[data-user-feedback]').text()).toBe('Account root updated.');
    expect(dialog(wrapper, 1).props('open')).toBe(false);
  });

  it('sends non-self changed fields only and surfaces server guard errors inline in the edit dialog', async () => {
    const bob = makeAccount('acc-bob', 'bob', { active: true, has_password: true });
    adminHarness.accounts.list.mockResolvedValue([ACTOR, bob]);
    setActor(ACTOR);

    adminHarness.accounts.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'cannot remove the last active admin',
    });
    const { wrapper } = await mountAdminSection(AdminUsersSection);
    await row(wrapper, 'acc-bob').find('[data-user-edit-action]').trigger('click');
    await settle();
    expect((bodyQuery('[data-user-edit-is-admin]') as HTMLButtonElement).disabled).toBe(false);
    setBodyInput('[data-user-edit-username]', 'bobby');
    await settle();
    (bodyQuery('[data-user-edit-is-admin]') as HTMLElement).click();
    (bodyQuery('[data-user-edit-active]') as HTMLElement).click();
    await settle();
    bodyQuery<HTMLButtonElement>('[data-user-edit-submit]').click();
    await settle();
    expect(adminHarness.accounts.update).toHaveBeenCalledWith('acc-bob', {
      expected_revision: bob.revision,
      username: 'bobby',
      is_admin: true,
      active: false,
    });
    expect(bodyQuery('[data-user-edit-error]').textContent).toContain(
      'cannot remove the last active admin',
    );
    expect(dialog(wrapper, 1).props('open')).toBe(true);

    // Editing clears the inline server error; a successful retry closes the dialog.
    adminHarness.accounts.update.mockResolvedValueOnce({
      ...bob,
      active: false,
      is_admin: true,
      revision: 2,
      username: 'bobby',
    });
    adminHarness.accounts.list.mockResolvedValueOnce([ACTOR, { ...bob, active: false, is_admin: true, revision: 2, username: 'bobby' }]);
    setBodyInput('[data-user-edit-username]', 'bobby2');
    await settle();
    expect(document.body.querySelector('[data-user-edit-error]')).toBeNull();
    bodyQuery<HTMLButtonElement>('[data-user-edit-submit]').click();
    await settle();
    expect(adminHarness.accounts.update).toHaveBeenLastCalledWith('acc-bob', {
      expected_revision: bob.revision,
      username: 'bobby2',
      is_admin: true,
      active: false,
    });
    expect(wrapper.find('[data-user-feedback]').text()).toBe('Account bobby updated.');
    expect(dialog(wrapper, 1).props('open')).toBe(false);
  });

  it('validates and resets passwords with the CAS payload and revoked-sessions feedback', async () => {
    const carol = { ...CAROL_ACTIVE, revision: 4 };
    adminHarness.accounts.list.mockResolvedValue([ACTOR, carol]);
    setActor(ACTOR);
    const updated = { ...carol, revision: 5 };
    adminHarness.accounts.update.mockResolvedValueOnce(updated);

    const { wrapper } = await mountAdminSection(AdminUsersSection);
    await row(wrapper, 'acc-carol').find('[data-user-reset-action]').trigger('click');
    await settle();
    adminHarness.accounts.list.mockResolvedValueOnce([ACTOR, updated]);
    expect(dialog(wrapper, 2).props('title')).toBe('Reset password: carol');
    expect(dialog(wrapper, 2).props('open')).toBe(true);

    bodyQuery<HTMLButtonElement>('[data-user-reset-submit]').click();
    await settle();
    expect(bodyQuery('[data-user-reset-error]').textContent).toContain('Password must not be empty');

    setBodyInput('[data-user-reset-password]', 'short');
    await settle();
    expect(document.body.querySelector('[data-user-reset-error]')).toBeNull();
    bodyQuery<HTMLButtonElement>('[data-user-reset-submit]').click();
    await settle();
    expect(bodyQuery('[data-user-reset-error]').textContent).toContain(
      'Password must be at least 8 characters.',
    );
    expect(adminHarness.accounts.update).not.toHaveBeenCalled();

    setBodyInput('[data-user-reset-password]', 'newpass123');
    await settle();
    bodyQuery<HTMLButtonElement>('[data-user-reset-submit]').click();
    await settle();
    expect(adminHarness.accounts.update).toHaveBeenCalledWith('acc-carol', {
      expected_revision: 4,
      password: 'newpass123',
    });
    expect(wrapper.find('[data-user-feedback]').text()).toBe(
      'Password reset for carol; all sessions for that account were revoked.',
    );
    expect(dialog(wrapper, 2).props('open')).toBe(false);
  });

  it('clears the sole account password through the confirm dialog, refreshes derived auth/audit, and updates the row', async () => {
    adminHarness.accounts.list.mockResolvedValue([ACTOR]);
    setActor(ACTOR);
    const cleared = makeAccount('acc-admin', 'admin', {
      has_password: false,
      is_admin: true,
      revision: 2,
    });
    adminHarness.accounts.update.mockResolvedValueOnce(cleared);
    adminHarness.auditList.mockResolvedValueOnce([]);

    const { wrapper } = await mountAdminSection(AdminUsersSection);
    const sole = row(wrapper, 'acc-admin');
    expect((sole.find('[data-user-clear-action]').element as HTMLButtonElement).disabled).toBe(false);
    await sole.find('[data-user-clear-action]').trigger('click');
    await settle();
    adminHarness.accounts.list.mockResolvedValueOnce([cleared]);
    expect(confirm(wrapper, 2).props('open')).toBe(true);
    expect(confirm(wrapper, 2).props('title')).toBe('Clear password');
    expect(bodyQuery('[data-dialog-surface]').textContent).toContain(
      'Clear the password for "admin" (acc-admin)?',
    );
    bodyQuery<HTMLButtonElement>('[data-confirm-dialog-confirm]').click();
    await settle();
    expect(adminHarness.accounts.update).toHaveBeenCalledWith('acc-admin', {
      expected_revision: 1,
      clear_password: true,
    });
    expect(adminHarness.accounts.list).toHaveBeenCalledTimes(2);
    expect(wrapper.find('[data-user-feedback]').text()).toBe(
      'Password cleared for admin; this machine signs in automatically while it is the sole account and sign out is hidden.',
    );
    expect(confirm(wrapper, 2).props('open')).toBe(false);
    expect(adminHarness.authStatus).toHaveBeenCalledTimes(1);
    expect(adminHarness.accountGet).toHaveBeenCalledTimes(1);
    expect(adminHarness.auditList).toHaveBeenCalledTimes(1);
    const updated = row(wrapper, 'acc-admin');
    expect((updated.find('[data-user-clear-action]').element as HTMLButtonElement).disabled).toBe(true);
    expect(updated.find('[data-user-clear-reason]').text()).toBe('Account has no password');
  });

  it('surfaces server clear-password guard conflicts inline and keeps the confirm open', async () => {
    adminHarness.accounts.list.mockResolvedValue([ACTOR]);
    setActor(ACTOR);
    adminHarness.accounts.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'remove all other users before clearing the password',
    });

    const { wrapper } = await mountAdminSection(AdminUsersSection);
    await row(wrapper, 'acc-admin').find('[data-user-clear-action]').trigger('click');
    await settle();
    bodyQuery<HTMLButtonElement>('[data-confirm-dialog-confirm]').click();
    await settle();
    expect(confirm(wrapper, 2).props('open')).toBe(true);
    expect(confirm(wrapper, 2).props('error')).toContain(
      'remove all other users before clearing the password',
    );
    expect(adminHarness.accounts.list).toHaveBeenCalledTimes(1);
  });

  it('issues invitations through the confirm dialog, reveals the link, and keeps guard errors inline', async () => {
    adminHarness.accounts.list.mockResolvedValue([ACTOR, BOB_PENDING]);
    setActor(ACTOR);
    adminHarness.accounts.invite.mockResolvedValueOnce({ expires_at: 1760001000000, token: 'tok-2' });

    const { wrapper } = await mountAdminSection(AdminUsersSection);
    await row(wrapper, 'acc-bob').find('[data-user-invite]').trigger('click');
    await settle();
    expect(bodyQuery('[data-dialog-surface]').textContent).toContain('Issue invitation');
    expect(bodyQuery('[data-dialog-surface]').textContent).toContain(
      'Issue an invitation link for bob? Any previous unused invitation for this account stops working; the new link is shown once. Accepting activates the account with the new password.',
    );
    bodyQuery<HTMLButtonElement>('[data-confirm-dialog-confirm]').click();
    await settle();
    expect(adminHarness.accounts.invite).toHaveBeenCalledWith('acc-bob');
    expect(wrapper.find('[data-user-feedback]').text()).toBe('Invitation issued for bob.');
    expect(confirm(wrapper, 0).props('open')).toBe(false);
    expect(dialog(wrapper, 3).props('open')).toBe(true);
    const reveal = bodyQuery('[data-invite-token]');
    expect(reveal.textContent).toContain('bob');
    expect(bodyQuery<HTMLInputElement>('[data-invite-url]').value).toBe(buildInviteUrl('tok-2'));
    bodyQuery<HTMLButtonElement>('[data-invite-close]').click();
    await settle();
    expect(dialog(wrapper, 3).props('open')).toBe(false);

    // Server guard conflict stays visible in the confirm dialog.
    adminHarness.accounts.invite.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'acting admin must have a password before creating invitations',
    });
    await row(wrapper, 'acc-bob').find('[data-user-invite]').trigger('click');
    await settle();
    bodyQuery<HTMLButtonElement>('[data-confirm-dialog-confirm]').click();
    await settle();
    expect(confirm(wrapper, 0).props('open')).toBe(true);
    expect(confirm(wrapper, 0).props('error')).toContain(
      'acting admin must have a password before creating invitations',
    );
  });

  it('deletes accounts with the revision CAS payload, keeps self delete disabled, and shows guard errors inline', async () => {
    adminHarness.accounts.list.mockResolvedValue([ACTOR, CAROL_ACTIVE]);
    setActor(ACTOR);
    adminHarness.accounts.delete.mockResolvedValueOnce({});

    const { wrapper } = await mountAdminSection(AdminUsersSection);
    expect((row(wrapper, 'acc-admin').find('[data-user-delete]').element as HTMLButtonElement).disabled).toBe(true);
    await row(wrapper, 'acc-carol').find('[data-user-delete]').trigger('click');
    await settle();
    adminHarness.accounts.list.mockResolvedValueOnce([ACTOR]);
    expect(bodyQuery('[data-dialog-surface]').textContent).toContain('Delete account');
    expect(bodyQuery('[data-dialog-surface]').textContent).toContain(
      'Delete account "carol" (acc-carol)? Its sessions and pending invitations are removed; this cannot be undone. You cannot delete your own account or the last active administrator.',
    );
    bodyQuery<HTMLButtonElement>('[data-confirm-dialog-confirm]').click();
    await settle();
    expect(adminHarness.accounts.delete).toHaveBeenCalledWith('acc-carol', {
      expected_revision: CAROL_ACTIVE.revision,
    });
    expect(wrapper.find('[data-user-feedback]').text()).toBe('Account carol deleted.');
    expect(confirm(wrapper, 1).props('open')).toBe(false);
    expect(wrapper.findAll('[data-user-row]')).toHaveLength(1);

    // Server guard rejection keeps the confirm dialog open with the error.
    const extra = makeAccount('acc-extra', 'dave');
    adminHarness.accounts.list.mockResolvedValueOnce([ACTOR, extra]);
    await wrapper.find('[data-user-refresh]').trigger('click');
    await settle();
    adminHarness.accounts.delete.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'cannot delete the last active admin',
    });
    await row(wrapper, 'acc-extra').find('[data-user-delete]').trigger('click');
    await settle();
    bodyQuery<HTMLButtonElement>('[data-confirm-dialog-confirm]').click();
    await settle();
    expect(confirm(wrapper, 1).props('open')).toBe(true);
    expect(confirm(wrapper, 1).props('error')).toContain('cannot delete the last active admin');
  });
});
