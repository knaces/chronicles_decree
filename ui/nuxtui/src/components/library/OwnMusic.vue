<script setup lang="ts">
// The Music tab of the library: the user's own tracks, for every chat.
import { OWN_MUSIC_ID } from '@/shared/entity-kinds';
import TrackList from './TrackList.vue';
</script>

<template>
  <div data-own-music class="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
    <div class="mx-auto flex w-full max-w-4xl min-w-0 flex-col gap-3 p-3">
      <p class="m-0 text-sm text-muted">
        Your own tracks. Chats with music on play them by mood, wherever the universe has no track of its own for it.
        Categories group them, so that a chat can play from some of them only.
      </p>
      <TrackList kind="music" :owner-id="OWN_MUSIC_ID" />
    </div>
  </div>
</template>
