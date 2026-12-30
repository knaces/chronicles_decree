<script setup lang="ts">
// Presentational shell for the slim persistent top bar: a plain brand
// label/link (no menu role), the primary destination nav in the #menu slot
// default (inline links at md+, a single hamburger dropdown below md), the
// #chat slot, and the right cluster slots (`sound`, `theme`, `status`, `profile`).
// Owners pass nav descriptors; this layer imports no stores/router/app.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USeparator from '@nuxt/ui/components/Separator.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import UHeader from '@nuxt/ui/components/Header.vue';
import { icons } from '@/design/icons';
import type { TopBarMenuItem, TopBarNavItem } from './types';

const props = defineProps<{
  navItems?: TopBarNavItem[];
  mobileMenuItems?: TopBarMenuItem[];
  brandTo?: string;
}>();

const mobileItems = computed<TopBarMenuItem[]>(() => props.mobileMenuItems ?? []);
/** The bar names the page on a phone; a page of nothing but tabs hides its own title there. */
const pageName = computed(() => props.navItems?.find((item) => item.active)?.label);
</script>

<template>
  <UHeader
    data-app-top-bar
    :toggle="false"
    :ui="{
      root: 'static z-auto h-auto min-h-12 w-full min-w-0 shrink-0 bg-default backdrop-blur-none',
      container: 'h-auto min-h-12 w-full max-w-none flex-wrap items-center gap-x-1 gap-y-1 px-2 py-1 sm:gap-x-2 sm:px-3 lg:px-3 md:flex-nowrap md:gap-2 md:h-auto lg:gap-3',
      left: 'min-w-0 shrink-0 gap-1 lg:flex-none',
      center: 'contents md:flex md:min-w-0 md:flex-1 md:items-center md:gap-2',
      right: 'ms-auto shrink-0 gap-1 justify-end md:ms-0 lg:flex-none',
    }"
  >
    <template #left>
      <div data-app-top-bar-brand class="flex min-w-0 shrink items-center">
        <slot name="brand">
          <UButton
            v-if="brandTo"
            :to="brandTo"
            data-app-top-bar-brand-link
            color="neutral"
            variant="soft"
            class="touch-target touch-square max-w-full justify-start px-2"
            aria-label="Chronicles Decree"
          >
            <span
              class="hidden min-w-0 truncate text-sm font-semibold text-highlighted lg:inline"
              aria-hidden="true"
            >Chronicles Decree</span>
            <span
              class="text-sm font-semibold text-highlighted lg:hidden"
              aria-hidden="true"
            >CD</span>
            <span class="sr-only">Chronicles Decree</span>
          </UButton>
          <span v-else class="flex touch-target touch-square items-center px-2">
            <span
              class="hidden min-w-0 truncate text-sm font-semibold text-highlighted lg:inline"
              aria-hidden="true"
            >Chronicles Decree</span>
            <span class="text-sm font-semibold text-highlighted lg:hidden" aria-hidden="true">
              CD
            </span>
            <span class="sr-only">Chronicles Decree</span>
          </span>
        </slot>
      </div>
    </template>

    <template #default>
      <slot name="menu">
        <nav
          v-if="navItems?.length"
          data-app-top-bar-nav
          class="hidden shrink-0 items-center gap-1 md:flex"
          aria-label="Primary"
        >
          <template v-for="(item, index) in navItems" :key="item.id">
          <USeparator
            v-if="index > 0 && item.group !== navItems[index - 1]?.group"
            data-nav-divider
            orientation="vertical"
      class="mx-1 h-5"
      decorative
    />
          <UButton
            :to="item.path"
            :label="item.label"
            data-app-nav-item
            :data-app-nav-id="item.id"
            :color="item.active ? 'primary' : 'neutral'"
            :variant="item.active ? 'subtle' : 'soft'"
            :active="item.active"
            :aria-current="item.active ? 'page' : undefined"
            class="touch-target px-3"
          />
          </template>
        </nav>
        <div
          v-if="mobileItems.length"
          data-app-top-bar-nav-mobile
          class="flex shrink-0 md:hidden"
        >
          <UDropdownMenu :items="mobileItems">
            <UButton
              :icon="icons.menu"
              color="neutral"
              variant="soft"
              square
              class="touch-target touch-square"
              aria-label="Menu"
              title="Menu"
              data-app-nav-toggle
            />
          </UDropdownMenu>
          <span
            v-if="pageName"
            data-app-top-bar-page
            class="self-center truncate px-1 text-sm font-semibold text-highlighted"
            aria-hidden="true"
          >{{ pageName }}</span>
        </div>
      </slot>

      <div
        v-if="$slots.chat"
        data-app-top-bar-chat
        class="flex min-h-0 min-w-0 items-center gap-2 md:order-none md:flex-1 md:basis-auto"
        :class="mobileItems.length ? 'flex-1' : 'order-last basis-full'"
      >
        <slot name="chat" />
      </div>
    </template>

    <template #right>
      <div data-app-top-bar-right class="ms-auto flex shrink-0 items-center gap-1">
        <slot name="sound" />
        <slot name="theme" />
        <slot name="status" />
        <slot name="profile" />
      </div>
    </template>
  </UHeader>
</template>
