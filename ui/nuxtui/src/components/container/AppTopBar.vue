<script setup lang="ts">
// Presentational shell for the slim persistent top bar: the app-name brand is
// the single trigger for the Global Dropdown Menu (rendered from `menuItems`
// or the #menu slot) with the right cluster slots (`status`, `profile`).
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import type { TopBarMenuItem } from './types';

defineProps<{
  menuItems?: TopBarMenuItem[];
}>();
</script>

<template>
  <header
    data-app-top-bar
    class="flex min-h-12 w-full max-w-full min-w-0 shrink-0 items-center gap-1 border-b border-default bg-default px-2 sm:gap-2 sm:px-3"
  >
    <div data-app-top-bar-brand class="flex min-w-0 shrink items-center">
      <slot name="brand">
        <UDropdownMenu v-if="menuItems?.length" :items="menuItems">
          <UButton
            data-app-top-bar-brand-button
            color="neutral"
            variant="ghost"
            class="min-h-11 min-w-11 max-w-full justify-start px-2"
            aria-label="Chronicles Decree - Global menu"
          >
            <span
              class="hidden min-w-0 truncate text-sm font-semibold text-highlighted sm:inline"
              aria-hidden="true"
            >Chronicles Decree</span>
            <span
              class="text-sm font-semibold text-highlighted sm:hidden"
              aria-hidden="true"
            >CD</span>
            <span class="sr-only">Chronicles Decree</span>
          </UButton>
        </UDropdownMenu>
        <span
          v-else
          class="flex min-h-11 min-w-11 items-center px-2"
        >
          <span
            class="hidden min-w-0 truncate text-sm font-semibold text-highlighted sm:inline"
            aria-hidden="true"
          >Chronicles Decree</span>
          <span class="text-sm font-semibold text-highlighted sm:hidden" aria-hidden="true">
            CD
          </span>
          <span class="sr-only">Chronicles Decree</span>
        </span>
      </slot>
    </div>

    <slot name="menu" />

    <div
      v-if="$slots.chat"
      data-app-top-bar-chat
      class="flex min-h-0 min-w-0 flex-1 items-center gap-2"
    >
      <slot name="chat" />
    </div>

    <div data-app-top-bar-right class="ms-auto flex shrink-0 items-center gap-1">
      <slot name="status" />
      <slot name="profile" />
    </div>
  </header>
</template>
