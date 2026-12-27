<script setup lang="ts">
// The picture behind the messages: what the story named last, as far as the
// user allows it (Settings > Appearance). A new one shows once it is loaded, so
// the one before stays until then.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useChatStore, useUiStateStore } from '@/stores';
import { shownBackground, type ShownBackground } from '@/shared/chat-background';

const emit = defineEmits<{ veil: [percent: number] }>();

const chat = useChatStore();
const uiState = useUiStateStore();

const wanted = computed<ShownBackground | null>(() => {
  const background = chat.background;
  if (!background) return null;
  const look = shownBackground(background, uiState.prefs.appearance);
  if (!look) return null;
  const src = chat.expressionUrl(background.entity_kind, background.entity_id, background.media_id);
  // A picture made again keeps its address.
  const revision = (chat.images ?? []).find((image) => image.id === background.media_id)?.revision;
  return { ...look, src: revision ? `${src}?r=${revision}` : src };
});

const shown = ref<ShownBackground | null>(null);
let loading: HTMLImageElement | null = null;

function stop(): void {
  if (loading) loading.onload = null;
  loading = null;
}

watch(
  wanted,
  (next) => {
    stop();
    if (!next || next.src === shown.value?.src) {
      shown.value = next;
      return;
    }
    const image = new Image();
    loading = image;
    image.onload = () => {
      shown.value = next;
    };
    image.src = next.src;
  },
  { immediate: true },
);
onBeforeUnmount(stop);

watch(shown, (next) => emit('veil', next?.veil ?? 0), { immediate: true });

const FITS = { fill: 'object-cover', fit: 'object-contain', stretch: 'object-fill' } as const;
</script>

<template>
  <div class="pointer-events-none absolute inset-0 -z-10 overflow-hidden" aria-hidden="true">
    <Transition
      enter-active-class="transition-opacity duration-700"
      leave-active-class="transition-opacity duration-700"
      enter-from-class="opacity-0"
      leave-to-class="opacity-0"
    >
      <div v-if="shown" :key="shown.src" class="absolute inset-0" data-chat-background>
        <img
          :src="shown.src"
          alt=""
          class="size-full"
          :class="FITS[shown.fit]"
          :style="{ opacity: shown.opacity / 100 }"
        />
      </div>
    </Transition>
  </div>
</template>
