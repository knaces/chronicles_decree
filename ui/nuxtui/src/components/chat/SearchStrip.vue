<script setup lang="ts">
// In-chat search strip (`chat.search` inline host; replaces the Context Bar
// row while active). Searches with `q` (+ optional limit) only through the
// chat store; hits jump to the turn/row route query; an empty query lists
// recent chats locally. No fabricated totals, filters, or duplicate search
// field.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import { shortcutBlocked } from '@/app/hotkeys';
import { icons } from '@/design/icons';
import { unrefTimer } from '@/shared/timers';
import type { ChatSearchHit } from '@/contracts/wire.generated';
import type { SurfaceContext } from '@/surfaces/types';
import { useChatStore, useChatsStore } from '@/stores';
import { formatTimestamp, speakerName } from './helpers';

const props = withDefaults(
  defineProps<{
    initialQuery?: string;
    chatId?: string;
    context?: SurfaceContext;
  }>(),
  {
    initialQuery: '',
    chatId: undefined,
    context: undefined,
  },
);

const emit = defineEmits<{
  close: [];
  jump: [hit: ChatSearchHit];
}>();

const SEARCH_DEBOUNCE_MS = 250;

const route = useRoute();
const router = useRouter();
const chat = useChatStore();
const chats = useChatsStore();

const routeChatId = computed(() => {
  const raw = route.params?.id;
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' ? value : '';
});
const effectiveChatId = computed(
  () => props.chatId || props.context?.chatId || routeChatId.value || '',
);

const query = ref(props.initialQuery ?? '');
const inputRef = ref<{ inputRef?: unknown; $el?: unknown } | null>(null);
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let copiedTimer: ReturnType<typeof setTimeout> | null = null;

function clearDebounce(): void {
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
}

function focusInput(): void {
  try {
    const exposed = inputRef.value;
    if (!exposed) return;
    const direct = exposed.inputRef as unknown;
    if (direct && typeof (direct as { focus?: unknown }).focus === 'function') {
      (direct as HTMLInputElement).focus();
      return;
    }
    if (
      direct &&
      typeof direct === 'object' &&
      direct !== null &&
      typeof ((direct as { value?: unknown }).value as { focus?: unknown } | undefined)?.focus ===
        'function'
    ) {
      ((direct as { value: HTMLInputElement }).value).focus();
      return;
    }
    const root = exposed.$el as unknown;
    if (root && typeof (root as Element).querySelector === 'function') {
      (root as Element).querySelector<HTMLInputElement>('input')?.focus();
      return;
    }
    if (root && typeof (root as { focus?: unknown }).focus === 'function') {
      (root as HTMLElement).focus();
    }
  } catch {
    // Focus can fail in detached/headless environments; ignore.
  }
}

// --- Search actions --------------------------------------------------------

function runSearch(): void {
  const text = query.value.trim();
  if (!text) {
    chat.clearSearch();
    return;
  }
  void chat.searchChat(text);
}

function onInput(value: string | number | null | undefined): void {
  const next = value === null || value === undefined ? '' : String(value);
  query.value = next;
  clearDebounce();
  if (!next.trim()) {
    chat.clearSearch();
    return;
  }
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    runSearch();
  }, SEARCH_DEBOUNCE_MS);
  unrefTimer(debounceTimer);
}

const results = computed<ChatSearchHit[]>(() => chat.searchHits ?? []);
const searching = computed(() => Boolean(chat.searching));
const searchError = computed(() => chat.searchError ?? null);
const searchQuery = computed(() => (chat.searchQuery ?? '').trim());
const hasQuery = computed(() => query.value.trim().length > 0);
const recentChats = computed(() => (chats.chats ?? []).slice(0, 8));
const resultCountLabel = computed(() => {
  const count = results.value.length;
  return `${count} ${count === 1 ? 'result' : 'results'}`;
});

function hitExcerpt(hit: ChatSearchHit): string {
  const text = (hit.row.text ?? '').replace(/\s+/g, ' ').trim();
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
}

/** The server's matched runs; without them (browsing) the start of the row. */
function hitParts(hit: ChatSearchHit): { text: string; match: boolean }[] {
  return hit.snippet?.length ? hit.snippet : [{ text: hitExcerpt(hit), match: false }];
}

const browsing = computed(() => !hasQuery.value && chat.searchBrowsing === true);

function jumpTo(hit: ChatSearchHit): void {
  const turn = String(hit.row.turn_ordinal);
  void router.replace({
    path: route.path,
    query: { ...route.query, turn, row: hit.row.id },
  });
  emit('jump', hit);
}

function openRecent(chatId: string): void {
  if (!chatId) return;
  void router.push(`/chat/${encodeURIComponent(chatId)}`);
}

function retrySearch(): void {
  clearDebounce();
  runSearch();
}

function close(): void {
  emit('close');
}

function onKeydown(event: KeyboardEvent): void {
  if (shortcutBlocked(event, 'Escape')) return;
  event.preventDefault();
  event.stopPropagation();
  emit('close');
}

const copiedRequestId = ref(false);

async function copyRequestId(): Promise<void> {
  const id = searchError.value?.requestId;
  if (!id) return;
  try {
    if (
      typeof navigator === 'undefined' ||
      !navigator.clipboard ||
      typeof navigator.clipboard.writeText !== 'function'
    ) {
      throw new Error('Clipboard unavailable');
    }
    await navigator.clipboard.writeText(id);
    copiedRequestId.value = true;
    if (copiedTimer !== null) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copiedRequestId.value = false;
      copiedTimer = null;
    }, 1500);
    unrefTimer(copiedTimer);
  } catch {
    copiedRequestId.value = false;
  }
}

// --- Reset on initialQuery / chat switch -----------------------------------

function resetFor(nextQuery: string): void {
  clearDebounce();
  query.value = nextQuery;
  chat.clearSearch();
  if (nextQuery.trim().length > 0) runSearch();
}

watch(
  () => props.initialQuery,
  (value) => {
    const next = value ?? '';
    if (next === query.value) {
      if (next.trim() && !searchQuery.value) runSearch();
      return;
    }
    resetFor(next);
  },
);

watch(effectiveChatId, () => {
  resetFor(props.initialQuery ?? '');
});

onMounted(async () => {
  chats.init();
  await nextTick();
  focusInput();
  if (query.value.trim()) runSearch();
});

onBeforeUnmount(() => {
  clearDebounce();
  if (copiedTimer !== null) {
    clearTimeout(copiedTimer);
    copiedTimer = null;
  }
  chat.clearSearch();
});
</script>

<template>
  <section
    data-search-strip
    aria-label="Search this chat"
    class="min-h-0 overflow-y-auto border-b border-default bg-default px-3 pb-2 md:px-6"
  >
    <div class="mx-auto flex w-full max-w-3xl flex-col gap-2">
      <div class="sticky top-0 z-10 flex items-center gap-2 bg-default pt-2">
        <UInput
          ref="inputRef"
          :model-value="query"
          :icon="icons.search"
          placeholder="Search this chat..."
          aria-label="Search chat history"
          :ui="{ base: 'touch-target' }"
          class="min-w-0 flex-1 basis-48"
          data-search-input
          @update:model-value="onInput"
          @keydown="onKeydown"
        />
        <UButton
          :icon="icons.close"
          color="neutral"
          variant="ghost"
          square
          class="touch-target touch-square"
          aria-label="Close search"
          title="Close search"
          data-search-close
          @click="close"
        />
      </div>

      <p
        v-if="searching && results.length === 0"
        role="status"
        class="text-meta text-muted"
        data-search-loading
      >
        Searching...
      </p>
      <UAlert
        v-else-if="searchError"
        color="error"
        variant="subtle"
        role="alert"
        :title="searchError.message"
        data-search-error
      >
        <template v-if="searchError.requestId" #description>
          <span class="flex flex-wrap items-center gap-2">
            <span>Request ID: {{ searchError.requestId }}</span>
            <UButton
              :icon="copiedRequestId ? icons.check : icons.copy"
              size="xs"
              color="neutral"
              variant="ghost"
              square
              class="hit-target"
              :aria-label="copiedRequestId ? 'Request ID copied' : 'Copy request ID'"
              data-search-copy-request-id
              @click="copyRequestId"
            />
          </span>
        </template>
        <template #actions>
          <UButton
            label="Retry"
            size="xs"
            color="neutral"
            variant="outline"
            class="touch-target"
            :loading="searching"
            data-search-retry
            @click="retrySearch"
          />
        </template>
      </UAlert>
      <div v-else-if="hasQuery || browsing" class="flex min-w-0 flex-col gap-1" data-search-results-wrap>
        <span
          v-if="!searching"
          role="status"
          aria-live="polite"
          class="text-meta text-muted"
          data-search-count
        >
          {{ browsing ? 'Messages, newest first' : resultCountLabel }}
        </span>
        <p v-if="results.length === 0 && !searching" class="text-meta text-muted" data-search-empty>
          {{ browsing ? 'No messages in this chat.' : 'No matches in this chat.' }}
        </p>
        <ul v-else-if="results.length > 0" class="flex flex-col gap-1" role="list" data-search-results>
          <li v-for="hit in results" :key="`${hit.row.id}:${hit.row.position}`">
            <UButton
              type="button"
              color="neutral"
              variant="outline"
              block
              class="touch-target w-full justify-start whitespace-normal text-left"
              :aria-label="`Jump to turn ${hit.row.turn_ordinal}, ${speakerName(hit.row)}`"
              data-search-hit
              :data-row-id="hit.row.id"
              @click="jumpTo(hit)"
            >
              <span class="flex min-w-0 flex-1 flex-col items-start gap-0.5 py-0.5">
                <span class="flex flex-wrap items-center gap-2 text-meta text-muted">
                  <span class="font-semibold text-highlighted">Turn {{ hit.row.turn_ordinal }}</span>
                  <span>{{ speakerName(hit.row) }}</span>
                  <span v-if="hit.row.role">{{ hit.row.role }}</span>
                  <span v-if="hit.row.origin">{{ hit.row.origin }}</span>
                  <span v-if="hit.row.created_at">{{ formatTimestamp(hit.row.created_at) }}</span>
                </span>
                <span class="line-clamp-2 w-full text-sm text-default" data-search-snippet><template
                    v-for="(part, index) in hitParts(hit)"
                    :key="index"
                  ><mark
                      v-if="part.match"
                      class="bg-primary/20 text-highlighted"
                    >{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></span>
              </span>
            </UButton>
          </li>
        </ul>
        <UButton
          v-if="browsing && chat.searchHasMore"
          label="Older messages"
          size="sm"
          color="neutral"
          variant="outline"
          class="touch-target self-start"
          data-search-more
          :loading="searching"
          @click="chat.browseChat()"
        />
      </div>
      <div v-else class="flex min-w-0 flex-col gap-1" data-search-recent>
        <p class="text-meta text-muted">
          Type a query to search this chat, or open a recent chat.
        </p>
        <UButton
          label="Browse messages"
          size="sm"
          color="neutral"
          variant="outline"
          class="touch-target self-start"
          data-search-browse
          @click="chat.browseChat()"
        />
        <template v-if="recentChats.length > 0">
          <h3 class="text-meta font-semibold uppercase tracking-wide text-muted">Recent chats</h3>
          <ul class="flex flex-col gap-1" role="list">
            <li v-for="recent in recentChats" :key="recent.id">
              <UButton
                type="button"
                color="neutral"
                variant="outline"
                block
                class="touch-target w-full justify-start whitespace-normal text-left"
                :aria-label="`Open chat ${recent.name || recent.id}`"
                data-recent-chat
                :data-chat-id="recent.id"
                @click="openRecent(recent.id)"
              >
                <span class="flex min-w-0 flex-1 items-center justify-between gap-2">
                  <span class="min-w-0 truncate text-sm font-medium text-highlighted">
                    {{ recent.name || `Chat #${recent.id}` }}
                  </span>
                  <span class="shrink-0 text-meta text-muted">
                    {{ formatTimestamp(recent.updated_at) }}
                  </span>
                </span>
              </UButton>
            </li>
          </ul>
        </template>
      </div>
    </div>
  </section>
</template>
