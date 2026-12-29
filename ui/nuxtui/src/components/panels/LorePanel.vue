<script setup lang="ts">
// `chat.lore` panel body: the starred entries of the chat and of each character,
// for quick notes. Everything else about lore is in the Lorebooks dialog, which
// the button on top opens.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { chatLorebooksPath } from '@/app/chat-route';
import { useOpenInApp } from '@/app/open-in-app';
import { loreSummary, useLoreRows } from '@/composables/lore-rows';
import { icons } from '@/design/icons';
import { useChatStore } from '@/stores';
import type { SurfaceContext } from '@/surfaces/types';
import LoreLoad from './LoreLoad.vue';
import StarredSection from './StarredSection.vue';

const props = defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();
const openInApp = useOpenInApp();
const { rows } = useLoreRows();
const chatId = computed(() => props.context?.chatId ?? chat.activeChatId ?? '');
</script>

<template>
  <div data-lore-panel class="flex min-w-0 flex-col">
    <LoreLoad :chat-id="chatId">
      <div class="flex min-w-0 max-w-2xl flex-col gap-4 p-3">
        <UButton
          data-lore-open-lorebooks
          :icon="icons.book"
          :trailing-icon="icons.chevronRight"
          color="neutral"
          variant="outline"
          class="touch-target w-full text-left"
          title="Every entry the chat uses: read, change, switch, add and attach"
          :ui="{ trailingIcon: 'ms-auto' }"
          @click="openInApp(chatLorebooksPath(chatId))"
        >
          <span class="flex min-w-0 flex-col">
            <span>Lorebooks</span>
            <span data-lore-summary class="text-xs font-normal text-muted">{{ loreSummary(rows) }}</span>
          </span>
        </UButton>
        <StarredSection />
      </div>
    </LoreLoad>
  </div>
</template>
