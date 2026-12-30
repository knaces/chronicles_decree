<script setup lang="ts">
// The profile button, in the same corner on every page and in a chat: who is
// signed in, a link to the account settings, and Log in or Log out. The sole
// account without a password would be signed in again at once, so it gets
// "Clear this browser's data" instead (logoutAvailable). No account forms live
// here; the settings account tab owns password/sessions.
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import type { RouteLocationRaw } from 'vue-router';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import type { TopBarMenuItem } from '@/components/container/types';
import { icons } from '@/design/icons';
import { getMenuAction } from '@/app/menus';
import { openGuide } from '@/guide/state';
import { initials } from '@/shared/initials';
import { useLogoutStore, useSessionStore } from '@/stores';
import { derivedAuthSummary, logoutAvailable } from '@/stores/auth-modes';

const router = useRouter();
const session = useSessionStore();
const logout = useLogoutStore();
const toasts = useOutcomeToasts();

function pushRoute(target: RouteLocationRaw): void {
  void router.push(target).catch(() => {
    // Redundant/aborted navigation is harmless here (same handling as App.vue).
  });
}

const displayName = computed(() => session.displayName || 'Account');
const canSignOut = computed(
  () => session.authenticated && logoutAvailable(session.authStatus, session.account?.has_password),
);

async function signOut(): Promise<void> {
  if (!(await logout.logOut()) && session.error) {
    toasts.failed('Log out failed', session.error.message);
  }
}

const items = computed<TopBarMenuItem[]>(() => {
  const out: TopBarMenuItem[] = [];
  if (session.authenticated) {
    out.push({ type: 'label', label: displayName.value });
    out.push({
      type: 'label',
      label: derivedAuthSummary({
        userCount: session.userCount,
        loginRequired: session.loginRequired,
        autoLogin: session.autoLogin,
      }),
    });
    out.push({ type: 'separator' });
    out.push({
      label: 'Account settings',
      icon: icons.settings,
      onSelect: () => {
        pushRoute({ name: 'settings', params: { tab: 'account' } });
      },
    });
  } else {
    out.push({ type: 'label', label: 'Not logged in' }, { type: 'separator' });
  }
  const guide = getMenuAction('guide');
  if (guide) out.push({ label: guide.label, icon: guide.icon, onSelect: () => openGuide() });
  const signIn = getMenuAction('sign-in');
  const signOutAction = getMenuAction('sign-out');
  if (!session.authenticated && signIn) {
    out.push({
      label: signIn.label,
      icon: signIn.icon,
      onSelect: () => {
        pushRoute('/login');
      },
    });
  }
  if (canSignOut.value && signOutAction) {
    out.push({
      label: signOutAction.label,
      icon: signOutAction.icon,
      onSelect: () => {
        void signOut();
      },
    });
  }
  if (session.authenticated && !canSignOut.value) {
    out.push({
      label: 'Clear this browser\'s data',
      icon: icons.trash,
      onSelect: () => {
        void signOut();
      },
    });
  }
  return out;
});

const buttonTitle = computed(() => (session.authenticated ? displayName.value : 'Not logged in'));
</script>

<template>
  <UDropdownMenu :items="items">
    <UButton
      :icon="session.authenticated ? undefined : icons.user"
      :label="session.authenticated ? initials(displayName) : undefined"
      color="neutral"
      variant="soft"
      square
      class="touch-target touch-square justify-center"
      :aria-label="`Profile menu: ${buttonTitle}`"
      :title="buttonTitle"
      data-profile-trigger
    />
  </UDropdownMenu>
</template>
