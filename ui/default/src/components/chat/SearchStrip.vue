<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Button, InputText } from 'openvue';
import { SearchIcon, TimesIcon, WindowMaximizeIcon } from '@/design';
import { useChatStore, type UiError } from '@/stores';
import type { ChatSearchHit } from '@/contracts/wire.generated';
import { openOverlay } from '@/surfaces';
import { speakerName, formatTimestamp } from './chatHelpers';

const props = defineProps<{
  initialQuery?: string;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'jump', hit: ChatSearchHit): void;
}>();

const chat = useChatStore();
const route = useRoute();
const router = useRouter();

const input = ref(props.initialQuery ?? '');
const inputRef = ref<{ $el?: HTMLElement } | null>(null);
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

function clearTimer(): void {
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
}

function runSearch(): void {
  const text = input.value;
  if (!text.trim()) {
    chat.clearSearch();
    return;
  }
  void chat.searchChat(text);
}

function onInput(value: string | undefined | null): void {
  const next = value ?? '';
  input.value = next;
  clearTimer();
  if (!next.trim()) {
    chat.clearSearch();
    return;
  }
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    runSearch();
  }, 250);
}

const results = computed(() => chat.searchHits);
const error = computed<UiError | null>(() => chat.searchError);

function jumpTo(hit: ChatSearchHit): void {
  const turn = String(hit.row.turn_ordinal);
  void router.replace({
    path: route.path,
    query: { ...route.query, turn, row: hit.row.id },
  });
  emit('jump', hit);
}

function hitExcerpt(hit: ChatSearchHit): string {
  const text = (hit.row.text ?? '').replace(/\s+/g, ' ').trim();
  return text.length > 160 ? `${text.slice(0, 159)}...` : text;
}

function openBrowser(): void {
  openOverlay('history-search', {
    surfaceId: 'history-search',
    chatId: chat.activeChatId ?? undefined,
  });
}

function close(): void {
  emit('close');
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    emit('close');
  }
}

onMounted(async () => {
  await nextTick();
  const el = inputRef.value?.$el as HTMLElement | undefined;
  el?.focus?.();
  if (input.value.trim()) runSearch();
});

onBeforeUnmount(() => {
  clearTimer();
  chat.clearSearch();
});

watch(
  () => props.initialQuery,
  (value) => {
    const next = value ?? '';
    if (next !== input.value) {
      input.value = next;
      clearTimer();
      if (next.trim()) runSearch();
      else chat.clearSearch();
    }
  },
);
</script>

<template>
  <section class="search-strip u-col u-gap-2" aria-label="Search this chat">
    <div class="u-flex u-gap-2 search-strip__row">
      <span class="search-strip__input u-grow">
        <SearchIcon width="14" height="14" aria-hidden="true" class="search-strip__icon" />
        <InputText
          ref="inputRef"
          :model-value="input"
          size="small"
          fluid
          placeholder="Search this chat..."
          aria-label="Search this chat"
          @update:model-value="onInput"
          @keydown="onKeydown"
        />
      </span>
      <Button
        size="small"
        text
        aria-label="Open history browser"
        v-tooltip.top="'Open history browser'"
        @click="openBrowser"
      >
        <WindowMaximizeIcon width="14" height="14" aria-hidden="true" />
        <span>History browser</span>
      </Button>
      <Button
        size="small"
        text
        aria-label="Close search"
        v-tooltip.top="'Close search'"
        @click="close"
      >
        <TimesIcon width="14" height="14" aria-hidden="true" />
      </Button>
    </div>

    <div v-if="chat.searching" class="u-muted search-strip__status" role="status">Searching...</div>
    <div v-else-if="error" class="search-strip__error" role="alert">
      {{ error.message }}
      <template v-if="error.requestId"> (request {{ error.requestId }})</template>
    </div>
    <div
      v-else-if="chat.searchQuery"
      class="u-muted search-strip__status"
      role="status"
      aria-live="polite"
    >
      {{ results.length }} result(s)
    </div>

    <ul v-if="results.length > 0" class="search-strip__results u-scroll-y" role="list">
      <li
        v-for="hit in results"
        :key="`${hit.row.id}:${hit.row.position}`"
        class="search-strip__hit"
      >
        <button type="button" class="search-strip__hit-button" @click="jumpTo(hit)">
          <span class="u-flex u-gap-2 search-strip__hit-meta">
            <span class="search-strip__hit-turn">Turn {{ hit.row.turn_ordinal }}</span>
            <span v-if="hit.row.role" class="u-muted">{{ hit.row.role }}</span>
            <span v-if="hit.row.origin" class="u-muted">{{ hit.row.origin }}</span>
            <span class="u-muted">{{ speakerName(hit.row) }}</span>
            <span v-if="hit.row.created_at" class="u-muted">
              {{ formatTimestamp(hit.row.created_at) }}
            </span>
          </span>
          <span class="search-strip__excerpt">{{ hitExcerpt(hit) }}</span>
        </button>
      </li>
    </ul>
    <div
      v-else-if="chat.searchQuery && !chat.searching && !error"
      class="u-muted search-strip__status"
    >
      No matches in this chat.
    </div>
  </section>
</template>

<style scoped>
.search-strip {
  padding: 0.5rem 0.75rem;
  border-bottom: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.04));
  max-height: 40vh;
  overflow: hidden;
}
.search-strip__row {
  align-items: center;
}
.search-strip__input {
  position: relative;
  display: flex;
  align-items: center;
}
.search-strip__icon {
  position: absolute;
  left: 0.5rem;
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
  pointer-events: none;
}
.search-strip__input :deep(input) {
  padding-left: 1.75rem;
}
.search-strip__status {
  font-size: 0.8rem;
}
.search-strip__error {
  color: var(--p-message-error-color, #b91c1c);
  font-size: 0.85rem;
}
.search-strip__results {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  max-height: 24vh;
}
.search-strip__hit {
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  border-radius: 4px;
}
.search-strip__hit-button {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  width: 100%;
  padding: 0.35rem 0.5rem;
  background: none;
  border: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.search-strip__hit-button:hover,
.search-strip__hit-button:focus-visible {
  background: var(--p-highlight-background, rgba(59, 130, 246, 0.12));
}
.search-strip__hit-meta {
  font-size: 0.75rem;
  align-items: center;
  flex-wrap: wrap;
}
.search-strip__hit-turn {
  font-weight: 600;
}
.search-strip__excerpt {
  font-size: 0.85rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
