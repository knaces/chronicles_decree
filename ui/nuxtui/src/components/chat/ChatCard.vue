<script setup lang="ts">
// One chat on the landing page: where it plays, who is in it, when it last
// moved and how it left off. `resume` is the last chat, one flat strip above
// the list.
import { computed } from 'vue';
import { formatTimeAgo } from '@vueuse/core';
import UButton from '@nuxt/ui/components/Button.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue';
import { formatTimestamp } from '@/components/chat/helpers';
import { icons } from '@/design/icons';
import EntityAvatar from '@/components/media/EntityAvatar.vue';
import { unreadableLabel, useAvatarsStore } from '@/stores';
import type { ChatListItem } from '@/stores';

const props = defineProps<{ item: ChatListItem; menu: DropdownMenuItem[]; now: Date; resume?: boolean }>();
const emit = defineEmits<{ open: []; pin: [] }>();

const avatars = useAvatarsStore();
const picture = computed(() => {
  const id = props.item.chat.preview?.universe_id;
  return id ? avatars.urlFor('universe', id) : '';
});

const unreadable = computed(() => unreadableLabel(props.item.chat));
const about = computed(() => {
  const { universe, scenario, cast } = props.item;
  const place = [universe, scenario].filter(Boolean).join(' / ');
  const who = cast.length > 0 ? `with ${cast.join(', ')}` : '';
  return [place, who].filter(Boolean).join(' - ') || 'No universe';
});
</script>

<template>
  <article
    data-chat-card
    :data-chat-id="item.chat.id"
    :data-chat-resume="resume ? '' : undefined"
    :data-chat-pinned="item.pinned ? '' : undefined"
    class="relative flex min-w-0 rounded-lg border bg-default p-3 transition-colors hover:bg-accented/75"
    :class="resume ? 'items-center gap-3 border-primary/50 max-sm:flex-col-reverse max-sm:items-stretch' : 'flex-col gap-1 border-default'"
  >
    <UButton
      v-if="resume"
      label="Resume"
      :icon="icons.play"
      class="touch-target relative z-10 shrink-0 justify-center"
      data-chat-resume-button
      @click="emit('open')"
    />
    <div class="flex w-full min-w-0 items-start gap-2">
      <EntityAvatar
        v-if="item.universe"
        :src="picture"
        :name="item.universe"
        :title="item.universe"
        data-chat-card-picture
        class="size-8 sm:size-10"
      />
      <div class="min-w-0 flex-1">
        <h3 class="m-0 flex min-w-0 items-center gap-1.5 font-semibold text-highlighted">
          <!-- The whole card opens the chat; the menu stays above it. -->
          <button
            type="button"
            class="min-w-0 cursor-pointer line-clamp-2 wrap-anywhere text-left after:absolute after:inset-0 after:rounded-lg focus-visible:after:outline-2 focus-visible:after:outline-primary"
            :title="item.name"
            @click="emit('open')"
          >
            {{ item.name }}
          </button>
        </h3>
        <p class="m-0 line-clamp-2 wrap-anywhere text-meta text-muted" :title="about">{{ about }}</p>
        <p v-if="resume && item.lastLine" class="m-0 line-clamp-2 wrap-anywhere text-sm text-toned" data-chat-last-line>
          {{ item.lastLine }}
        </p>
      </div>
      <p class="m-0 flex shrink-0 flex-wrap justify-end gap-x-1 pt-0.5 text-meta text-muted max-sm:flex-col max-sm:items-end">
        <span v-if="item.turns > 0" data-chat-turns>{{ item.turns }} {{ item.turns === 1 ? 'turn' : 'turns' }}</span>
        <span v-if="item.turns > 0" aria-hidden="true" class="max-sm:hidden">&middot;</span>
        <time :title="formatTimestamp(item.chat.active_at)">{{ formatTimeAgo(new Date(item.chat.active_at), {}, now) }}</time>
      </p>
      <UButton
        v-if="!resume"
        :icon="icons.pin"
        :color="item.pinned ? 'primary' : 'neutral'"
        :variant="item.pinned ? 'soft' : 'ghost'"
        square
        size="xs"
        class="touch-target touch-square relative z-10 -mt-1 justify-center"
        :aria-pressed="item.pinned"
        :title="item.pinned ? 'Unpin' : 'Pin to the top'"
        :aria-label="`${item.pinned ? 'Unpin' : 'Pin'} ${item.name}`"
        data-chat-pin
        @click="emit('pin')"
      />
      <UDropdownMenu :items="menu">
        <UButton
          :icon="icons.ellipsis"
          color="neutral"
          variant="ghost"
          square
          size="xs"
          class="touch-target touch-square relative z-10 -me-1 -mt-1"
          :aria-label="`Actions for ${item.name}`"
          title="More actions"
        />
      </UDropdownMenu>
    </div>
    <p v-if="unreadable" class="m-0 flex items-start gap-1 text-meta text-warning" data-chat-unreadable>
      <UIcon :name="icons.warning" class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span class="min-w-0">{{ unreadable }}</span>
    </p>
    <p
      v-if="!resume"
      class="m-0 line-clamp-2 text-sm"
      :class="item.lastLine ? 'text-toned' : 'text-dimmed'"
      data-chat-last-line
    >
      {{ item.lastLine || 'No messages yet' }}
    </p>
  </article>
</template>
