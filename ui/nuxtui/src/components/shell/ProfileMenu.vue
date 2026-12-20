<script setup lang="ts">
// Profile icon menu: account status and sign in/out only. Sign out is hidden
// for the sole passwordless auto-login account (logoutAvailable).
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import { useToast } from '@nuxt/ui/composables/useToast';
import type { TopBarMenuItem } from '@/components/container/types';
import { icons } from '@/design/icons';
import { getMenuAction } from '@/app/menus';
import { useSessionStore } from '@/stores';
import { logoutAvailable } from '@/stores/auth-modes';

const router = useRouter();
const session = useSessionStore();
const toast = useToast();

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
  const out: TopBarMenuItem[] = [
    {
      type: 'label',
      label: session.authenticated ? `Signed in as ${displayName.value}` : 'Not signed in',
    },
    { type: 'separator' },
  ];
  const signIn = getMenuAction('sign-in');
  const signOutAction = getMenuAction('sign-out');
  if (!session.authenticated && signIn) {
    out.push({
      label: signIn.label,
      icon: signIn.icon,
      onSelect: () => {
        void router.push('/login');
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
      variant="ghost"
      square
      class="min-h-11 min-w-11"
      aria-label="Profile menu"
      data-profile-trigger
    />
  </UDropdownMenu>
</template>
