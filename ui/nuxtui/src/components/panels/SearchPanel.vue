<script setup lang="ts">
// `chat.search` panel body: find a message of this chat, or browse them newest
// first. A hit opens at its place in the chat, also from a window of its own;
// the search and its results stay. An empty field lists nothing by itself.
import SearchSnippet from '@/components/chat/SearchSnippet.vue';
import { searchHitParts } from '@/shared/search';
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { chatPath } from '@/app/chat-route';
import { useOpenInApp } from '@/app/open-in-app';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import { shortcutBlocked } from '@/app/hotkeys';
import { copyToClipboard } from '@/components/context/context-helpers';
import { icons } from '@/design/icons';
import { unrefTimer } from '@/shared/timers';
import type { ChatSearchHit } from '@/contracts/wire.generated';
import type { SurfaceContext } from '@/surfaces/types';
import { openCommandPalette } from '@/surfaces/openers';
import { useChatStore, useChatWorkspaceStore } from '@/stores';
import { injectViewMacros } from '@/composables/view-macros';
import { useChatPanelDrawer } from '@/components/chat/chat-panel-drawer';
import { formatTimestamp, speakerName } from '@/components/chat/helpers';
import { usePanelSurfaceActive } from '@/composables/panel-surface-active';

const props = defineProps<{ context?: SurfaceContext }>();

const SEARCH_DEBOUNCE_MS = 250;

const chat = useChatStore();
const workspace = useChatWorkspaceStore();
const names = injectViewMacros();
const active = usePanelSurfaceActive();
const openInApp = useOpenInApp();
/** Searching every chat is the command palette's job, which a window of its own has not. */
const inApp = useRouter().currentRoute.value.name !== 'popout';
const { closeDrawer } = useChatPanelDrawer();

const chatId = computed(() => props.context?.chatId ?? chat.activeChatId ?? '');

const query = ref('');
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
const resultCountLabel = computed(() => {
  const count = results.value.length;
  return `${count} ${count === 1 ? 'result' : 'results'}`;
});

const browsing = computed(() => !hasQuery.value && chat.searchBrowsing === true);

function jumpTo(hit: ChatSearchHit): void {
  void openInApp({
    path: chatPath(chatId.value),
    query: { turn: String(hit.row.turn_ordinal), row: hit.row.id },
    replace: true,
  });
  // On a phone the panel lies over the chat.
  closeDrawer({ restoreFocus: false });
}

function retrySearch(): void {
  clearDebounce();
  runSearch();
}

/** Escape empties the field; in an empty one it is left to what is around it. */
function onKeydown(event: KeyboardEvent): void {
  if (query.value === '' || shortcutBlocked(event, 'Escape')) return;
  event.preventDefault();
  event.stopPropagation();
  onInput('');
}

const copiedRequestId = ref(false);

async function copyRequestId(): Promise<void> {
  const id = searchError.value?.requestId;
  if (!id) return;
  copiedRequestId.value = await copyToClipboard(id);
  if (!copiedRequestId.value) return;
  if (copiedTimer !== null) clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => {
    copiedRequestId.value = false;
    copiedTimer = null;
  }, 1500);
  unrefTimer(copiedTimer);
}

watch(chatId, () => onInput(''));

// Asked for by the top bar, a shortcut or /search: once the panel shows.
watch(
  [() => workspace.searchAsked, active, inputRef],
  async () => {
    if (!active.value || !inputRef.value) return;
    const asked = workspace.takeSearch(chatId.value);
    if (asked === null) return;
    if (asked) {
      onInput(asked);
      retrySearch();
    }
    await nextTick();
    focusInput();
  },
  { immediate: true, flush: 'post' },
);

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
  <section data-search-panel aria-label="Search this chat" class="flex min-w-0 flex-col gap-2 p-3">
    <div class="sticky top-0 z-10 -mx-3 -mt-3 bg-default px-3 pt-3 pb-1">
      <UInput
        ref="inputRef"
        :model-value="query"
        :icon="icons.search"
        placeholder="Search this chat..."
        aria-label="Search this chat"
        :ui="{ base: 'touch-target' }"
        class="w-full"
        data-search-input
        @update:model-value="onInput"
        @keydown="onKeydown"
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
            :title="copiedRequestId ? 'Request ID copied' : 'Copy request ID'"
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
            :aria-label="`Jump to turn ${hit.row.turn_ordinal}, ${speakerName(hit.row, names)}`"
            data-search-hit
            :data-row-id="hit.row.id"
            @click="jumpTo(hit)"
          >
            <span class="flex min-w-0 flex-1 flex-col items-start gap-0.5 py-0.5">
              <span class="flex flex-wrap items-center gap-2 text-meta text-muted">
                <span class="font-semibold text-highlighted">Turn {{ hit.row.turn_ordinal }}</span>
                <span>{{ speakerName(hit.row, names) }}</span>
                <span v-if="hit.row.role && hit.row.role !== speakerName(hit.row).toLowerCase()">
                  {{ hit.row.role }}
                </span>
                <span v-if="hit.row.origin">{{ hit.row.origin }}</span>
                <span v-if="hit.row.created_at">{{ formatTimestamp(hit.row.created_at) }}</span>
              </span>
              <SearchSnippet :parts="searchHitParts(hit)" class="line-clamp-2 w-full text-sm text-default" />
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
    <div v-else class="flex min-w-0 flex-wrap items-center gap-2">
      <UButton
        label="Browse messages"
        size="sm"
        color="neutral"
        variant="outline"
        class="touch-target"
        data-search-browse
        @click="chat.browseChat()"
      />
      <UButton
        v-if="inApp"
        label="Search all chats"
        size="sm"
        color="neutral"
        variant="ghost"
        class="touch-target"
        data-search-all-chats
        @click="openCommandPalette()"
      />
    </div>
  </section>
</template>
