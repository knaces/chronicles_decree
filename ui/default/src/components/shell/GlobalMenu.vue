<script setup lang="ts">
// Collapsed navigation menu (narrow viewports): primary destinations from the
// single navigation registry; actions stay with their single owners (theme
// toggle button, user menu, Spotlight) so nothing is duplicated.
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Button, Menu } from 'openvue';
import type { MenuItem } from 'openvue/menuitem';
import { openSettingsOverlay } from '@/app/settings-overlay';
import { PRIMARY_DESTINATIONS, settingsOverlaySlug } from './navigation';

const router = useRouter();
const route = useRoute();
const menu = ref<InstanceType<typeof Menu> | null>(null);

function go(dest: (typeof PRIMARY_DESTINATIONS)[number]): void {
  if (route.name === 'chat') {
    const slug = settingsOverlaySlug(dest.to.path);
    if (slug !== null) {
      openSettingsOverlay(slug.length > 0 ? slug : undefined);
      return;
    }
  }
  void router.push(dest.to);
}

const items = computed<MenuItem[]>(() => {
  const out: MenuItem[] = [];
  let lastGroup: string | null = null;
  for (const dest of PRIMARY_DESTINATIONS) {
    if (lastGroup !== null && dest.group !== lastGroup) out.push({ separator: true });
    out.push({ label: dest.label, command: () => go(dest) });
    lastGroup = dest.group;
  }
  return out;
});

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
      v-tooltip.bottom="'Navigation menu'"
      @click="toggle"
    />
    <Menu ref="menu" :model="items" popup />
  </div>
</template>
