<script setup lang="ts">
// Loading skeleton mirroring ChatComposer canonical geometry/order: prompt row
// (single-line textarea placeholder, token count placeholder near submit,
// fixed-width primary action cluster with reserved Stop slot) + footer row
// (overflow menu, commands trigger, Connection Select, quick actions hidden at
// narrow widths where the real composer overflows them into the menu).
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
</script>

<template>
  <div
    data-chat-loading-composer
    class="flex min-w-0 flex-col gap-2 border-t border-default bg-default p-3"
    aria-hidden="true"
  >
    <div
      data-chat-loading-composer-shell
      class="flex w-full min-w-0 flex-col gap-2 rounded-lg bg-default/75 px-2.5 py-2 ring ring-default"
    >
      <div
        data-chat-loading-composer-prompt
        class="flex w-full min-w-0 flex-nowrap items-end gap-1.5"
      >
        <USkeleton
          data-chat-loading-composer-textarea
          class="h-8 min-w-0 flex-1 rounded-md"
        />
        <USkeleton
          data-chat-loading-composer-tokens
          class="h-4 min-w-8 shrink-0 rounded-md"
        />
        <div
          data-chat-loading-composer-actions
          class="flex shrink-0 items-center gap-1.5"
        >
          <USkeleton
            data-chat-loading-composer-stop
            class="h-11 min-w-16 shrink-0 rounded-md"
          />
          <USkeleton
            data-chat-loading-composer-primary
            class="h-11 min-w-28 shrink-0 rounded-md"
          />
        </div>
      </div>

      <div
        data-chat-loading-composer-footer
        class="flex w-full min-w-0 flex-wrap items-center gap-1.5"
      >
        <USkeleton
          data-chat-loading-composer-overflow
          class="h-11 w-11 shrink-0 rounded-md"
        />
        <USkeleton
          data-chat-loading-composer-commands
          class="h-11 w-11 shrink-0 rounded-md"
        />
        <USkeleton
          data-chat-loading-composer-connection
          class="h-11 w-32 min-w-0 shrink rounded-md"
        />
        <span class="hidden min-w-0 flex-1 md:block" />
        <div
          data-chat-loading-composer-quick-replies
          class="hidden min-w-0 flex-wrap items-center gap-1.5 md:flex"
        >
          <USkeleton class="h-11 w-16 shrink-0 rounded-full" />
          <USkeleton class="h-11 w-16 shrink-0 rounded-full" />
        </div>
      </div>
    </div>

    <div class="flex min-w-0 flex-col gap-1.5">
      <USkeleton
        data-chat-loading-composer-hint
        class="h-4 w-2/3 max-w-full rounded-md"
      />
    </div>
  </div>
</template>
