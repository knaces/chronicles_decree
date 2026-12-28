<script setup lang="ts">
// The pages of the dialog over a chat; the row scrolls where they do not fit.
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import UButton from '@nuxt/ui/components/Button.vue';
import USeparator from '@nuxt/ui/components/Separator.vue';
import { pagesOverChat } from '@/app/menus';
import { useSessionStore } from '@/stores';

const session = useSessionStore();
const current = useRouter().currentRoute;
const pages = computed(() => pagesOverChat(current.value.path, session.isAdmin));
</script>

<template>
  <nav aria-label="Pages" class="flex min-w-0 shrink-0 items-center gap-1 overflow-x-auto">
    <template v-for="(page, index) in pages" :key="page.id">
    <USeparator
      v-if="index > 0 && page.group !== pages[index - 1]?.group"
      data-nav-divider
      orientation="vertical"
      class="mx-1 h-5"
      decorative
    />
    <UButton
      :to="page.path"
      :icon="page.icon"
      :label="page.label"
      :color="page.active ? 'primary' : 'neutral'"
      :variant="page.active ? 'subtle' : 'ghost'"
      :aria-current="page.active ? 'page' : undefined"
      :data-chat-page="page.id"
      active-class=""
      size="sm"
      class="touch-target shrink-0"
    />
    </template>
  </nav>
</template>
