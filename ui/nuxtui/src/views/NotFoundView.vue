<script setup lang="ts">
// Minimal not-found view (catchall route): text-only guidance inside a card,
// no shell chrome.
import { useRoute, useRouter } from 'vue-router';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';

const route = useRoute();
const router = useRouter();

function goHome(): void {
  void router.push('/');
}
</script>

<template>
  <div data-view="not-found" class="flex min-h-dvh items-center justify-center overflow-y-auto p-6">
    <UCard class="w-full max-w-md" title="Page not found">
      <div class="flex flex-col gap-3">
        <p class="text-sm text-default">
          Nothing is served at <code class="font-mono">{{ route.fullPath }}</code>.
        </p>
        <UButton label="Go to Chats" class="self-start" @click="goHome" />
      </div>
    </UCard>
  </div>
</template>
