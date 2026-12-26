<script setup lang="ts">
// A page (library, connections, activity, settings) opened from a chat: beside it on a
// wide window, over it on a smaller one. The chat stays open underneath.
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import UButton from '@nuxt/ui/components/Button.vue';
import { buildTopBarNavItems } from '@/app/menus';
import { icons } from '@/design/icons';

defineProps<{ chatPath: string }>();

const route = useRoute();
const pages = computed(() => buildTopBarNavItems(route.path).filter((item) => item.id !== 'chats'));
</script>

<template>
  <section
    data-chat-page-pane
    aria-label="Page beside the chat"
    class="absolute inset-0 z-10 flex min-h-0 min-w-0 flex-col bg-default 2xl:static 2xl:w-[56%] 2xl:max-w-[72rem] 2xl:shrink-0 2xl:border-l 2xl:border-default"
  >
    <div class="flex shrink-0 flex-wrap items-center gap-1 border-b border-default px-2 py-1">
      <UButton
        :to="chatPath"
        :icon="icons.chevronLeft"
        label="Back to the chat"
        color="primary"
        variant="solid"
        size="sm"
        class="touch-target"
        data-back-to-chat
      />
      <nav aria-label="Pages" class="ms-auto flex items-center gap-1">
        <UButton
          v-for="page in pages"
          :key="page.id"
          :to="page.path"
          :label="page.label"
          :color="page.active ? 'primary' : 'neutral'"
          :variant="page.active ? 'subtle' : 'ghost'"
          :aria-current="page.active ? 'page' : undefined"
          size="sm"
          class="touch-target"
        />
      </nav>
    </div>
    <div class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <slot />
    </div>
  </section>
</template>
