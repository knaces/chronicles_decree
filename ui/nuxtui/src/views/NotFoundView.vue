<script setup lang="ts">
// Minimal not-found view (catchall route): contextual vendor empty state,
// no shell chrome.
import { useRoute, useRouter } from 'vue-router';
import UButton from '@nuxt/ui/components/Button.vue';
import UEmpty from '@nuxt/ui/components/Empty.vue';
import UMain from '@nuxt/ui/components/Main.vue';

const route = useRoute();
const router = useRouter();

function goHome(): void {
  void router.push('/');
}
</script>

<template>
  <UMain data-view="not-found" class="flex min-h-dvh items-center justify-center overflow-y-auto p-6">
    <UEmpty
      class="w-full max-w-md"
      :as="{ title: 'h1' }"
      title="Page not found"
      :ui="{ title: 'text-heading-sm font-semibold' }"
      :description="`Nothing is served at ${route.fullPath}.`"
    >
      <template #actions>
        <UButton label="Go to Chats" @click="goHome" />
      </template>
    </UEmpty>
  </UMain>
</template>
