<script setup lang="ts">
// `app.shortcuts` surface body (OverlaySurfaceDialog owns the dialog chrome and
// title): keyboard shortcuts help generated from the single hotkey registry,
// grouped by scope in SHORTCUT_SCOPES order with platform-formatted combos.
import { computed } from 'vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UKbd from '@nuxt/ui/components/Kbd.vue';
import { detectPlatform, shortcutHelpGroups } from '@/app/hotkeys';
import type { SurfaceContext } from '@/surfaces/types';

defineProps<{ context?: SurfaceContext }>();

const platform = detectPlatform();
const groups = computed(() => shortcutHelpGroups(platform));
</script>

<template>
  <div data-shortcuts-dialog class="flex min-w-0 flex-col gap-3 text-sm">
    <UCard
      as="section"
      v-for="group in groups"
      :key="group.scope"
      :data-shortcuts-group="group.scope"
      class="min-w-0"
      :ui="{ header: 'px-3 py-2', body: 'p-3' }"
    >
      <template #header>
        <h3 class="m-0 text-meta font-semibold uppercase tracking-wide text-muted">
          {{ group.label }}
        </h3>
      </template>
      <dl class="m-0 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1">
        <template v-for="entry in group.entries" :key="entry.id">
          <dt class="min-w-0 text-default" :data-shortcut-id="entry.id">{{ entry.label }}</dt>
          <dd class="m-0 text-right">
            <UKbd :value="entry.keys" size="sm" />
          </dd>
        </template>
      </dl>
    </UCard>
  </div>
</template>
