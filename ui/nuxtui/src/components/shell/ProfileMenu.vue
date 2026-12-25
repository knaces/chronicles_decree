<script setup lang="ts">
// Profile icon menu: identity header (display name + derived auth status),
// an Account settings link to the settings account tab, and conditional
// sign in/out. Sign out is hidden for the sole passwordless auto-login
// account (logoutAvailable). No account forms live here; the settings
// account tab owns password/sessions.
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import type { RouteLocationRaw } from 'vue-router';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import { useToast } from '@nuxt/ui/composables/useToast';
import type { TopBarMenuItem } from '@/components/container/types';
import { icons } from '@/design/icons';
import { getMenuAction } from '@/app/menus';
import { useSessionStore } from '@/stores';
import { derivedAuthSummary, logoutAvailable } from '@/stores/auth-modes';

const router = useRouter();
const session = useSessionStore();
const toast = useToast();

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
  session.clearError();
  const ok = await session.logout();
  if (!ok) {
    toast.add({
      title: 'Log out failed',
      description: session.error?.message ?? 'Unable to log out',
      color: 'error',
    });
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
    out.push({ type: 'label', label: 'Not signed in' }, { type: 'separator' });
  }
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
  return out;
});
</script>

<template>
  <UDropdownMenu :items="items">
    <UButton
      :icon="icons.user"
      color="neutral"
      variant="soft"
      square
      class="touch-target touch-square"
      aria-label="Profile menu"
      title="Your account"
      data-profile-trigger
    />
  </UDropdownMenu>
</template>
