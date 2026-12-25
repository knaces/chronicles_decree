<script setup lang="ts">
// Loading skeleton mirroring ChatComposer canonical geometry/order: full-width
// textarea row, then one footer row (overflow, commands, Connection Select,
// primary action at the end).
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
</script>

<template>
  <div class="shrink-0 px-3 md:px-6" data-chat-loading-composer aria-hidden="true">
    <div class="mx-auto w-full max-w-3xl pb-3 pt-1">
      <div
        data-chat-loading-composer-shell
        class="flex w-full min-w-0 flex-col gap-2 rounded-lg px-2.5 py-2 ring ring-default"
      >
        <USkeleton data-chat-loading-composer-textarea class="h-8 w-full rounded-md" />
        <div data-chat-loading-composer-footer class="flex w-full min-w-0 items-center gap-1">
          <USkeleton class="touch-target h-7 w-7 shrink-0 rounded-md" />
          <USkeleton class="touch-target h-7 w-7 shrink-0 rounded-md" />
          <USkeleton class="touch-target h-7 w-40 min-w-0 shrink rounded-md" />
          <span class="min-w-0 flex-1" />
          <USkeleton class="touch-target h-7 w-20 shrink-0 rounded-md" />
        </div>
      </div>
    </div>
  </div>
</template>
