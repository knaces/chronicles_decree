<script setup lang="ts">
// `app.shortcuts` surface body (OverlaySurfaceDialog owns the dialog chrome and
// title): keyboard shortcuts help generated from the single hotkey registry,
// grouped by scope in SHORTCUT_SCOPES order with platform-formatted combos.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UKbd from '@nuxt/ui/components/Kbd.vue';
import { detectPlatform, shortcutHelpGroups } from '@/app/hotkeys';
import { closeOverlay } from '@/surfaces/overlay';
import type { SurfaceContext } from '@/surfaces/types';

defineProps<{ context?: SurfaceContext }>();

const platform = detectPlatform();
const groups = computed(() => shortcutHelpGroups(platform));

function close(): void {
  closeOverlay();
}
</script>

<template>
  <div data-shortcuts-dialog class="flex min-w-0 flex-col gap-3 text-sm">
    <section
      v-for="group in groups"
      :key="group.scope"
      :data-shortcuts-group="group.scope"
      class="flex flex-col gap-1"
    >
      <h3 class="m-0 text-meta font-semibold uppercase tracking-wide text-muted">
        {{ group.label }}
      </h3>
      <dl class="m-0 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1">
        <template v-for="entry in group.entries" :key="entry.id">
          <dt class="min-w-0 text-default" :data-shortcut-id="entry.id">{{ entry.label }}</dt>
          <dd class="m-0 text-right">
            <UKbd :value="entry.keys" size="sm" />
          </dd>
        </template>
      </dl>
    </section>

    <div class="flex justify-end gap-2 border-t border-default pt-3">
      <UButton
        type="button"
        data-shortcuts-close
        label="Close"
        color="neutral"
        variant="ghost"
        class="touch-target"
        @click="close"
      />
    </div>
  </div>
</template>
