<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Button, InputText, Message, Select, Skeleton, Tag } from 'openvue';
import { useChatStore, useChatsStore } from '@/stores';
import type { SearchQuery, SearchState } from '@/stores';
import type { ChatSearchHit } from '@/contracts/wire.generated';
import type { SurfaceContext } from '@/surfaces';
import { formatTimestamp, truncateText } from './surface-utils';
import { useSurfaceChat } from './useSurfaceChat';

// History browser surface: search-first for the current chat (searchInChat) or
// across all chats (searchGlobal) over the real search contract (q, limit),
// hit excerpts jumping to the turn/row, inline errors from the search state,
// and recent-chat links when the query is empty. Search state is
// sequence-guarded by the chat store.

const props = defineProps<{ context?: SurfaceContext }>();

const router = useRouter();
const chat = useChatStore();
const chatsStore = useChatsStore();
const { resolvedChatId, activeMatches, ensureChat } = useSurfaceChat(props.context);

const EMPTY_SEARCH_STATE: SearchState = {
  query: '',
  hits: [],
  searching: false,
  error: null,
};

const scope = ref<'chat' | 'profile'>('chat');
const query = ref('');
const pending = ref(false);
const localError = ref<{ message: string; code?: string } | null>(null);
const searched = ref(false);
let searchTimer: ReturnType<typeof setTimeout> | null = null;
let searchSeq = 0;

const scopeOptions = [
  { value: 'chat', label: 'This chat' },
  { value: 'profile', label: 'All chats (profile)' },
];

const hasQuery = computed(() => query.value.trim().length > 0);

const chatSearchState = computed<SearchState>(() => {
  const id = resolvedChatId.value;
  if (!id) return EMPTY_SEARCH_STATE;
  return chat.chatSearchStates[id] ?? EMPTY_SEARCH_STATE;
});
const profileSearchState = computed<SearchState>(() => chat.globalSearch);
const activeState = computed<SearchState>(() =>
  scope.value === 'chat' ? chatSearchState.value : profileSearchState.value,
);
const hits = computed<ChatSearchHit[]>(() => activeState.value.hits);
const searchingNow = computed(() => pending.value || activeState.value.searching);
const searchError = computed<{ message: string; code?: string } | null>(
  () => localError.value ?? activeState.value.error ?? null,
);
const canSearch = computed(
  () =>
    hasQuery.value &&
    (scope.value === 'profile' || resolvedChatId.value !== null) &&
    !searchingNow.value,
);
const recentChats = computed(() => chatsStore.chats.slice(0, 8));

function setQuery(value: string | null | undefined): void {
  query.value = value ?? '';
}

function onScopeChange(value: unknown): void {
  if (value === 'chat' || value === 'profile') {
    scope.value = value;
    localError.value = null;
  }
}

function clearTimer(): void {
  if (searchTimer !== null) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
}

function buildQuery(q: string): SearchQuery {
  return { q, limit: 50 };
}

function clearResultsForScope(): void {
  if (scope.value === 'chat') {
    const id = resolvedChatId.value;
    if (id) chat.clearChatSearch(id);
  } else {
    chat.clearGlobalSearch();
  }
}

async function runSearch(seqArg?: number): Promise<void> {
  clearTimer();
  const seq = typeof seqArg === 'number' ? seqArg : ++searchSeq;
  localError.value = null;
  const q = query.value.trim();
  const activeScope = scope.value;
  if (q.length === 0) {
    if (seq === searchSeq) pending.value = false;
    searched.value = false;
    clearResultsForScope();
    return;
  }
  const chatId = resolvedChatId.value;
  if (activeScope === 'chat' && !chatId) {
    if (seq === searchSeq) pending.value = false;
    localError.value = { message: 'Open a chat to search its history', code: 'no_chat' };
    return;
  }
  if (seq === searchSeq) pending.value = true;
  searched.value = true;
  try {
    const params = buildQuery(q);
    if (activeScope === 'chat') {
      if (!chatId) return;
      await chat.searchInChat(chatId, params);
    } else {
      await chat.searchGlobal(params);
    }
  } finally {
    if (seq === searchSeq) pending.value = false;
  }
}

function scheduleSearch(): void {
  clearTimer();
  if (!hasQuery.value) return;
  if (scope.value === 'chat' && !resolvedChatId.value) return;
  pending.value = true;
  localError.value = null;
  const seq = ++searchSeq;
  searchTimer = setTimeout(() => {
    searchTimer = null;
    void runSearch(seq);
  }, 350);
}

watch(
  () => `${query.value}\u0000${scope.value}`,
  () => {
    localError.value = null;
    if (hasQuery.value) {
      if (scope.value === 'profile' || resolvedChatId.value !== null) {
        scheduleSearch();
      } else {
        clearTimer();
        searchSeq += 1;
        pending.value = false;
        localError.value = { message: 'Open a chat to search its history', code: 'no_chat' };
      }
    } else {
      clearTimer();
      searchSeq += 1;
      pending.value = false;
      searched.value = false;
      clearResultsForScope();
    }
  },
);

watch(resolvedChatId, (id) => {
  if (id) chat.getChatSearchState(id);
  if (scope.value === 'chat' && hasQuery.value) scheduleSearch();
});

function clearQuery(): void {
  query.value = '';
  clearTimer();
  searchSeq += 1;
  pending.value = false;
  localError.value = null;
  searched.value = false;
  clearResultsForScope();
}

function jumpTo(target: { chatId: string; turn?: number | null; rowId?: string | null }): void {
  if (!target.chatId) return;
  const queryParams: Record<string, string> = {};
  if (target.turn !== undefined && target.turn !== null) queryParams.turn = String(target.turn);
  if (target.rowId) queryParams.row = target.rowId;
  void router.push({
    path: `/chat/${encodeURIComponent(target.chatId)}`,
    query: queryParams,
  });
}

function openHit(hit: ChatSearchHit): void {
  const chatId =
    hit.chat_id || (scope.value === 'chat' ? resolvedChatId.value ?? '' : '');
  if (!chatId) return;
  jumpTo({
    chatId,
    turn: hit.row.turn_ordinal,
    rowId: hit.row.id,
  });
}

function openRecent(chatId: string): void {
  jumpTo({ chatId });
}

function excerpt(text: string): string {
  return truncateText(text, 200);
}

function originLabel(value: string): string {
  return value.length > 0 ? value : 'normal';
}

function hitChatLabel(hit: ChatSearchHit): string {
  const name = chatsStore.get(hit.chat_id)?.name;
  if (name && hit.chat_id) return `${name} (${hit.chat_id})`;
  return hit.chat_id ?? '';
}

onMounted(() => {
  const id = resolvedChatId.value;
  if (id) chat.getChatSearchState(id);
  if (chatsStore.chats.length === 0) void chatsStore.refresh();
  void ensureChat();
});

onBeforeUnmount(() => {
  clearTimer();
});
</script>

<template>
  <section
    class="search-browser u-col u-gap-3 u-grow u-scroll-y"
    style="padding: 0.55rem"
    aria-label="History browser"
  >
    <header class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap; justify-content: space-between">
      <div class="u-flex u-gap-2" style="align-items: center; min-width: 0">
        <strong class="u-truncate">History browser</strong>
        <span v-if="scope === 'chat' && resolvedChatId" class="u-muted" style="font-size: 0.78rem">
          chat {{ resolvedChatId }}
        </span>
        <span v-else-if="scope === 'profile'" class="u-muted" style="font-size: 0.78rem">
          all chats
        </span>
      </div>
      <Button
        v-if="scope === 'chat'"
        label="Reload chat"
        size="small"
        text
        :disabled="!resolvedChatId || !activeMatches"
        @click="chat.resyncChat()"
      />
    </header>

    <div class="u-col u-gap-2">
      <div class="u-flex u-gap-2" style="flex-wrap: wrap; align-items: center">
        <Select
          :model-value="scope"
          :options="scopeOptions"
          option-label="label"
          option-value="value"
          aria-label="Search scope"
          style="min-width: 11rem"
          @update:model-value="onScopeChange"
        />
        <InputText
          :model-value="query"
          :placeholder="scope === 'chat' ? 'Search this chat...' : 'Search all chats...'"
          aria-label="Search history"
          style="flex: 1; min-width: 10rem"
          @update:model-value="setQuery"
          @keyup.enter="runSearch()"
        />
        <Button
          label="Search"
          size="small"
          :loading="searchingNow"
          :disabled="!canSearch"
          @click="runSearch()"
        />
        <Button v-if="hasQuery" label="Clear" size="small" text @click="clearQuery" />
      </div>
    </div>

    <Message v-if="scope === 'chat' && !resolvedChatId" severity="info" :closable="false">
      Open a chat to search its history. Switch to All chats (profile) to search across chats
      without an open chat.
    </Message>

    <template v-else>
      <Message v-if="scope === 'chat' && !activeMatches" severity="info" :closable="false">
        This view is pinned to chat {{ resolvedChatId }}; search runs against that chat.
      </Message>

      <Message v-if="searchError" severity="error" :closable="false">
        <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
          <span>{{ searchError.message }}</span>
          <Button label="Retry" size="small" text @click="runSearch()" />
        </div>
      </Message>

      <template v-if="hasQuery">
        <div v-if="searchingNow && hits.length === 0" class="u-col u-gap-2">
          <Skeleton v-for="n in 3" :key="n" width="100%" height="3rem" />
        </div>
        <div
          v-else-if="!searchError && !searchingNow && searched && hits.length === 0"
          class="u-muted search-empty"
        >
          No search hits {{ scope === 'profile' ? 'across chats' : 'in this chat' }} for
          "{{ query.trim() }}".
        </div>
        <div v-else-if="hits.length > 0" class="u-col u-gap-2">
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <span class="u-muted" style="font-size: 0.76rem">
              {{ hits.length }} hit{{ hits.length === 1 ? '' : 's' }}
            </span>
            <Tag v-if="searchingNow" value="Searching..." severity="info" />
          </div>
          <button
            v-for="hit in hits"
            :key="`${hit.chat_id}:${hit.row.id}`"
            type="button"
            class="search-row u-col u-gap-1"
            :aria-label="`Open turn ${hit.row.turn_ordinal} for hit ${hit.row.id}`"
            @click="openHit(hit)"
          >
            <span class="u-flex u-gap-1" style="align-items: center; flex-wrap: wrap">
              <Tag :value="hit.row.role || 'row'" severity="secondary" />
              <Tag :value="originLabel(hit.row.origin ?? '')" severity="info" />
              <Tag
                v-if="hitChatLabel(hit)"
                :value="hitChatLabel(hit)"
                severity="secondary"
              />
              <strong class="u-truncate" style="font-size: 0.8rem">
                {{ hit.row.author || hit.row.id }}
              </strong>
              <span v-if="hit.row.member_id" class="u-muted" style="font-size: 0.72rem">
                member {{ hit.row.member_id }}
              </span>
              <span class="u-muted" style="font-size: 0.72rem">
                turn {{ hit.row.turn_ordinal }}
              </span>
              <span class="u-muted" style="font-size: 0.72rem">pos {{ hit.row.position }}</span>
            </span>
            <span class="search-excerpt">{{ excerpt(hit.row.text) }}</span>
            <span v-if="hit.row.created_at" class="u-muted" style="font-size: 0.72rem">
              {{ formatTimestamp(hit.row.created_at) }}
            </span>
          </button>
        </div>
        <div v-else-if="searchingNow || !searched" class="u-muted search-empty">
          Search will run for "{{ query.trim() }}".
        </div>
      </template>

      <div v-else class="u-col u-gap-2">
        <div class="u-muted search-empty">
          {{
            scope === 'chat'
              ? 'Type a query to search this chat\'s history.'
              : 'Type a query to search message text across all chats.'
          }}
        </div>
        <template v-if="recentChats.length > 0">
          <h3 class="search-heading">Recent chats</h3>
          <button
            v-for="recent in recentChats"
            :key="recent.id"
            type="button"
            class="search-row u-col u-gap-1"
            :aria-label="`Open chat ${recent.name || recent.id}`"
            @click="openRecent(recent.id)"
          >
            <span class="u-flex u-gap-1" style="align-items: center; flex-wrap: wrap">
              <strong class="u-truncate" style="font-size: 0.8rem">
                {{ recent.name || recent.id }}
              </strong>
              <span class="u-muted" style="font-size: 0.72rem">chat {{ recent.id }}</span>
            </span>
            <span class="u-muted" style="font-size: 0.72rem">
              updated {{ formatTimestamp(recent.updated_at) }}
            </span>
          </button>
        </template>
      </div>
    </template>
  </section>
</template>

<style scoped>
.search-browser {
  min-width: 0;
  min-height: 0;
}
.search-heading {
  margin: 0;
  font-size: 0.76rem;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.search-empty {
  padding: 0.6rem 0.2rem;
  font-size: 0.82rem;
}
.search-row {
  width: 100%;
  text-align: left;
  padding: 0.45rem 0.55rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.22));
  border-radius: 7px;
  background: var(--p-content-background, var(--p-surface-0, transparent));
  color: inherit;
  cursor: pointer;
  font: inherit;
  min-width: 0;
}
.search-row:hover {
  border-color: var(--p-primary-color, rgba(127, 127, 127, 0.5));
}
.search-row:focus-visible {
  outline: 2px solid var(--p-primary-color, currentColor);
  outline-offset: 2px;
}
.search-excerpt {
  font-size: 0.8rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
