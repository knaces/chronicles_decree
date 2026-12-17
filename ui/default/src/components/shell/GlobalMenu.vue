<script setup lang="ts">
// Global menu (functional spec section 1): New chat, Chats, Universes,
// Characters, Lorebooks, Promptbook, Quick replies, Settings, Shortcuts,
// theme toggle, Log out.
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { Button, Menu } from 'openvue';
import type { MenuItem } from 'openvue/menuitem';
import { useAppTheme } from '@/composables/useAppTheme';
import { useLogout } from '@/composables/useLogout';

const emit = defineEmits<{ (e: 'open-shortcuts'): void }>();

const router = useRouter();
const { mode: themeMode, toggle: toggleTheme } = useAppTheme();
const { logout } = useLogout();
const menu = ref<InstanceType<typeof Menu> | null>(null);

function go(path: string): void {
  void router.push(path);
}

function newChat(): void {
  void router.push({ path: '/', query: { new: '1' } });
}

const items = computed<MenuItem[]>(() => [
  { label: 'New chat', command: newChat },
  { label: 'Chats', command: () => go('/') },
  { separator: true },
  { label: 'Universes', command: () => go('/library/universes') },
  { label: 'Characters', command: () => go('/library/characters') },
  { label: 'Lorebooks', command: () => go('/library/lorebook') },
  { label: 'Promptbook', command: () => go('/library/promptbook') },
  { separator: true },
  { label: 'Quick replies', command: () => go('/settings/quick-replies') },
  { label: 'Settings', command: () => go('/settings/profile') },
  { label: 'Shortcuts', command: () => emit('open-shortcuts') },
  {
    label: themeMode.value === 'dark' ? 'Light theme' : 'Dark theme',
    command: () => toggleTheme(),
  },
  { separator: true },
  { label: 'Log out', command: () => void logout() },
]);

function toggle(event: Event): void {
  menu.value?.toggle(event);
}
</script>

<template>
  <div>
    <Button
      text
      size="small"
      label="Menu"
      aria-label="Global menu"
      v-tooltip.bottom="'Global menu'"
      @click="toggle"
    />
    <Menu ref="menu" :model="items" popup />
  </div>
</template>
