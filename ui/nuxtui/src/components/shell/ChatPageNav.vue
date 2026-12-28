<script setup lang="ts">
// The pages of the dialog over a chat; the row scrolls where they do not fit.
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import UButton from '@nuxt/ui/components/Button.vue';
import { pagesOverChat } from '@/app/menus';
import { useSessionStore } from '@/stores';

const props = defineProps<{ chatId: string }>();

const session = useSessionStore();
const current = useRouter().currentRoute;
const pages = computed(() => pagesOverChat(props.chatId, current.value.path, session.isAdmin));
</script>

<template>
  <nav aria-label="Pages" class="flex min-w-0 shrink-0 items-center gap-1 overflow-x-auto">
    <UButton
      v-for="page in pages"
      :key="page.id"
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
  </nav>
</template>
