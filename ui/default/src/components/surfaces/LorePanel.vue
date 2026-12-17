<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Button, Message, Skeleton, Tag } from 'openvue';
import {
  chatBookKey,
  useChatLorebooksStore,
  useChatStore,
  useCollectionsStore,
  useLorebookStore,
  useSettingsStore,
} from '@/stores';
import type { EntryRecord, PromptContextResponse, StarredNote } from '@/contracts/wire.generated';
import type { SurfaceContext } from '@/surfaces';
import { openOverlay, openSurfaceWindow } from '@/surfaces';
import { formatTimestamp, truncateText } from './surface-utils';
import {
  loreEntryKeywords,
  loreEntryPreview,
  loreEntryTitle,
  loreSpecView,
} from './lore-helpers';
import { useSurfaceChat } from './useSurfaceChat';

// Chat lore quick view: active lore activation from the chat context preview
// (baked/transient/appends/deferred/dropped + budget/used/warnings), starred
// notes (derived titles/text), and profile library lorebooks referenced by
// those notes with entries loaded via the lorebook store. Read-only; editing
// lives in the lorebook surface.

const props = defineProps<{ context?: SurfaceContext; hideSurfaceLinks?: boolean }>();

const router = useRouter();
const chat = useChatStore();
const collections = useCollectionsStore();
const lorebook = useLorebookStore();
const chatLorebooks = useChatLorebooksStore();
const settings = useSettingsStore();
const { resolvedChatId, activeMatches, ensureChat } = useSurfaceChat(props.context);

const refreshing = ref(false);
const previewLoading = ref(false);
const previewError = ref<{ message: string } | null>(null);
const preview = ref<PromptContextResponse | null>(null);
const localNotes = ref<StarredNote[] | null>(null);

function sortNotes(list: readonly StarredNote[]): StarredNote[] {
  return [...list].sort(
    (a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

const notes = computed<StarredNote[]>(() =>
  sortNotes(activeMatches.value ? chat.starred : (localNotes.value ?? [])),
);

const loreActivation = computed(() => preview.value?.lore_activation ?? null);
const activationGroups = computed<Array<{ key: string; label: string; items: string[] }>>(() => {
  const activation = loreActivation.value;
  if (!activation) return [];
  return [
    { key: 'baked', label: 'Baked', items: activation.baked },
    { key: 'transient', label: 'Transient', items: activation.transient },
    { key: 'appends', label: 'Appends', items: activation.appends },
    { key: 'deferred', label: 'Deferred', items: activation.deferred },
    { key: 'dropped', label: 'Dropped', items: activation.dropped },
  ];
});
const activationTotal = computed(() =>
  activationGroups.value.reduce((sum, group) => sum + group.items.length, 0),
);

const profileBookIds = computed(() => {
  const ids = new Set<string>();
  for (const note of notes.value) {
    if (note.book_scope === 'profile' && note.lorebook_id) ids.add(note.lorebook_id);
  }
  return [...ids].sort();
});

const chatBookIds = computed(() => {
  const ids = new Set<string>();
  for (const note of notes.value) {
    if (note.book_scope === 'chat' && note.lorebook_id) ids.add(note.lorebook_id);
  }
  return [...ids].sort();
});

interface ReferencedBook {
  key: string;
  id: string;
  scope: 'profile' | 'chat';
  name: string;
  home: string;
  tags: string[];
  revision: number | null;
  updatedAt: number | null;
  entries: EntryRecord[];
}

const referencedBooks = computed<ReferencedBook[]>(() => {
  const chatId = resolvedChatId.value;
  const library = new Map(collections.listFor('lorebooks').map((entity) => [entity.id, entity]));
  const profileBooks: ReferencedBook[] = profileBookIds.value.map((id) => {
    const entity = library.get(id);
    return {
      key: `profile:${id}`,
      id,
      scope: 'profile',
      name: entity ? String(entity.name ?? id) : id,
      home: entity && typeof entity.home === 'string' ? entity.home : '',
      tags:
        entity && Array.isArray(entity.tags)
          ? entity.tags.filter((tag): tag is string => typeof tag === 'string')
          : [],
      revision: entity && typeof entity.revision === 'number' ? entity.revision : null,
      updatedAt:
        entity && typeof entity.updated_at === 'number' ? entity.updated_at : null,
      entries: lorebook.getEntries(id),
    };
  });
  const chatBooks: ReferencedBook[] = chatId
    ? chatBookIds.value.map((id) => {
        const book = chatLorebooks.bookById(chatId, id);
        return {
          key: `chat:${id}`,
          id,
          scope: 'chat' as const,
          name: book ? book.name || id : id,
          home: 'chat',
          tags: [],
          revision: book ? book.revision : null,
          updatedAt: book ? book.updated_at : null,
          entries: chatLorebooks.entriesFor(chatId, id),
        };
      })
    : [];
  return [...profileBooks, ...chatBooks];
});

const bookIdsKey = computed(() =>
  [
    ...profileBookIds.value.map((id) => `profile:${id}`),
    ...chatBookIds.value.map((id) => `chat:${id}`),
  ].join('|'),
);

function parseBookIds(): Array<{ scope: 'profile' | 'chat'; bookId: string }> {
  const key = bookIdsKey.value;
  if (key.length === 0) return [];
  const refs: Array<{ scope: 'profile' | 'chat'; bookId: string }> = [];
  for (const entry of key.split('|')) {
    const index = entry.indexOf(':');
    if (index <= 0) continue;
    const scope = entry.slice(0, index);
    if (scope !== 'profile' && scope !== 'chat') continue;
    refs.push({ scope, bookId: entry.slice(index + 1) });
  }
  return refs;
}

async function loadPreview(): Promise<void> {
  const id = resolvedChatId.value;
  previewError.value = null;
  if (!id) {
    preview.value = null;
    return;
  }
  previewLoading.value = true;
  try {
    const res = await settings.previewContext(id);
    if (!res) {
      preview.value = null;
      previewError.value = settings.errorFor('contextPreview') ?? {
        message: 'Context preview is not available',
      };
      return;
    }
    preview.value = res;
  } finally {
    previewLoading.value = false;
  }
}

async function loadNotes(): Promise<void> {
  const id = resolvedChatId.value;
  if (!id) return;
  const result = await chat.loadStarred(id);
  if (!activeMatches.value || chat.activeChatId !== id) {
    localNotes.value = result ?? [];
  } else {
    localNotes.value = null;
  }
}

async function loadBookEntries(force = false): Promise<void> {
  const chatId = resolvedChatId.value;
  if (chatId && chatBookIds.value.length > 0) {
    await chatLorebooks.ensureBooks(chatId);
  }
  const tasks: Promise<unknown>[] = [];
  for (const ref of parseBookIds()) {
    if (ref.scope === 'profile') {
      tasks.push(lorebook.loadEntries(ref.bookId, force));
    } else if (chatId) {
      tasks.push(chatLorebooks.loadBook(chatId, ref.bookId, force));
    }
  }
  await Promise.all(tasks);
}

watch(bookIdsKey, () => {
  void loadBookEntries(false);
});

const entriesLoading = computed(() => {
  if (profileBookIds.value.some((bookId) => lorebook.loading[bookId] === true)) return true;
  const chatId = resolvedChatId.value;
  if (!chatId) return false;
  return chatBookIds.value.some(
    (bookId) => chatLorebooks.bookLoading[chatBookKey(chatId, bookId)] === true,
  );
});
const loading = computed(
  () =>
    refreshing.value ||
    previewLoading.value ||
    (collections.workspaces.lorebooks?.loading ?? false) ||
    chat.starredLoading ||
    entriesLoading.value,
);
const error = computed<{ message: string } | null>(
  () =>
    previewError.value ??
    collections.workspaces.lorebooks?.error ??
    chat.starredError ??
    null,
);
const hasContent = computed(
  () =>
    preview.value !== null ||
    notes.value.length > 0 ||
    referencedBooks.value.length > 0,
);

async function refresh(): Promise<void> {
  const id = resolvedChatId.value;
  if (!id) return;
  refreshing.value = true;
  try {
    await ensureChat();
    await Promise.all([
      loadPreview(),
      loadNotes(),
      collections.ensureLoaded('lorebooks'),
    ]);
    if (!collections.workspaces.lorebooks?.loaded) {
      await collections.refresh('lorebooks');
    }
    if (chatBookIds.value.length > 0) {
      await chatLorebooks.ensureBooks(id);
    }
    await loadBookEntries(true);
  } finally {
    refreshing.value = false;
  }
}

onMounted(() => {
  void refresh();
});

watch(resolvedChatId, (next, prev) => {
  if (next !== prev) void refresh();
});

function loreContext(): SurfaceContext {
  const ctx: SurfaceContext = { surfaceId: 'lorebook' };
  if (resolvedChatId.value) ctx.chatId = resolvedChatId.value;
  return ctx;
}

function openLorebookOverlay(): void {
  openOverlay('lorebook', loreContext());
}

function openLorebookWindow(): void {
  openSurfaceWindow('lorebook', loreContext());
}

function homeLabel(home: string): string {
  switch (home) {
    case 'chat':
      return 'Chat';
    case 'universe':
      return 'Universe';
    case 'character':
      return 'Character';
    case 'user':
      return 'User';
    default:
      return home || 'Book';
  }
}

function bookLoading(book: ReferencedBook): boolean {
  if (book.scope === 'chat') {
    const chatId = resolvedChatId.value;
    return Boolean(chatId && chatLorebooks.bookLoading[chatBookKey(chatId, book.id)] === true);
  }
  return lorebook.loading[book.id] === true;
}

function bookError(book: ReferencedBook): { message: string } | null {
  if (book.scope === 'chat') {
    const chatId = resolvedChatId.value;
    return chatId ? chatLorebooks.bookError(chatId, book.id) : null;
  }
  return lorebook.errors[book.id] ?? null;
}

function retryBook(book: ReferencedBook): void {
  if (book.scope === 'chat') {
    const chatId = resolvedChatId.value;
    if (chatId) void chatLorebooks.loadBook(chatId, book.id, true);
    return;
  }
  void lorebook.loadEntries(book.id, true);
}

function entrySpecTags(entry: EntryRecord): { enabled: boolean; transient: boolean; ignoreBudget: boolean; priority: number | null } {
  const view = loreSpecView(entry.spec);
  return {
    enabled: view.enabled !== false,
    transient: view.transient,
    ignoreBudget: view.ignoreBudget,
    priority: view.priority,
  };
}

function resolveNoteEntry(note: StarredNote): EntryRecord | undefined {
  if (!note.lorebook_id || !note.entry_id) return undefined;
  if (note.book_scope === 'chat') {
    const chatId = resolvedChatId.value;
    if (!chatId) return undefined;
    return chatLorebooks.entryById(chatId, note.lorebook_id, note.entry_id);
  }
  if (note.book_scope === 'profile') {
    return lorebook.entryById(note.lorebook_id, note.entry_id);
  }
  return undefined;
}

function noteSpecTags(note: StarredNote): { transient: boolean; ignoreBudget: boolean } {
  const entry = resolveNoteEntry(note);
  if (!entry) return { transient: false, ignoreBudget: false };
  const view = loreSpecView(entry.spec);
  return { transient: view.transient, ignoreBudget: view.ignoreBudget };
}
</script>

<template>
  <section class="lore-panel u-col u-gap-3 u-grow u-scroll-y" style="padding: 0.55rem" aria-label="Lore panel">
    <header class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap; justify-content: space-between">
      <div class="u-flex u-gap-2" style="align-items: center; min-width: 0">
        <strong class="u-truncate">Lore</strong>
        <span v-if="resolvedChatId" class="u-muted" style="font-size: 0.78rem">
          chat {{ resolvedChatId }}
        </span>
      </div>
      <Button
        label="Refresh"
        size="small"
        text
        :loading="loading"
        :disabled="!resolvedChatId"
        @click="refresh"
      />
    </header>

    <Message v-if="!resolvedChatId" severity="info" :closable="false">
      Open a chat to see its active lore and starred notes.
    </Message>

    <template v-else>
      <Message v-if="error" severity="error" :closable="false">
        <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
          <span>{{ error.message }}</span>
          <Button label="Retry" size="small" text @click="refresh" />
        </div>
      </Message>

      <div v-if="loading && !hasContent" class="u-col u-gap-2">
        <Skeleton width="45%" height="1rem" />
        <Skeleton width="100%" height="2.5rem" />
        <Skeleton width="100%" height="2.5rem" />
      </div>

      <template v-else>
        <section class="u-col u-gap-2" aria-label="Active lore">
          <h3 class="lore-heading">Active lore</h3>
          <div v-if="!preview && !previewLoading" class="u-muted lore-sub-empty">
            No context preview returned for this chat.
          </div>
          <div v-else-if="!loreActivation" class="u-muted lore-sub-empty">
            No lore activation report returned.
          </div>
          <template v-else>
            <div class="u-flex u-gap-2" style="flex-wrap: wrap; align-items: center">
              <Tag
                :value="`${loreActivation.used} / ${loreActivation.budget} tokens`"
                severity="info"
              />
              <span class="u-muted" style="font-size: 0.74rem">
                {{ activationTotal }} lore entr{{ activationTotal === 1 ? 'y' : 'ies' }} reported
              </span>
            </div>
            <Message v-if="loreActivation.warnings.length > 0" severity="warn" :closable="false">
              <ul class="lore-list">
                <li v-for="(warning, index) in loreActivation.warnings" :key="index">
                  {{ warning }}
                </li>
              </ul>
            </Message>
            <div v-if="activationTotal === 0" class="u-muted lore-sub-empty">
              No lore entries activated for this preview.
            </div>
            <div
              v-for="group in activationGroups"
              :key="group.key"
              class="lore-group u-col u-gap-1"
            >
              <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                <span class="lore-sublabel">{{ group.label }}</span>
                <Tag :value="String(group.items.length)" severity="secondary" />
              </div>
              <div
                v-if="group.items.length > 0"
                class="u-flex u-gap-1"
                style="flex-wrap: wrap; align-items: center"
              >
                <Tag
                  v-for="(item, index) in group.items"
                  :key="`${group.key}:${index}:${item}`"
                  :value="item"
                  severity="secondary"
                />
              </div>
            </div>
          </template>
        </section>

        <section class="u-col u-gap-2" aria-label="Starred notes">
          <h3 class="lore-heading">Starred notes ({{ notes.length }})</h3>
          <div v-if="notes.length === 0" class="u-muted lore-sub-empty">
            No starred notes for this chat.
          </div>
          <article
            v-for="note in notes"
            :key="note.id"
            class="lore-entry u-col u-gap-1"
          >
            <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <strong class="u-truncate" style="font-size: 0.82rem">
                {{ note.title || 'Quick Note' }}
              </strong>
              <Tag
                :value="note.enabled ? 'Enabled' : 'Disabled'"
                :severity="note.enabled ? 'success' : 'secondary'"
              />
              <Tag :value="note.book_scope || 'entry'" severity="secondary" />
              <Tag v-if="noteSpecTags(note).transient" value="Transient" severity="info" />
              <Tag v-if="noteSpecTags(note).ignoreBudget" value="Ignore budget" severity="warn" />
            </div>
            <span v-if="note.comment" class="u-muted lore-entry-meta">{{ note.comment }}</span>
            <p v-if="note.text" class="lore-entry-text">{{ truncateText(note.text, 180) }}</p>
            <span v-if="note.entry_id" class="u-muted lore-entry-meta">
              entry {{ note.entry_id }} - updated {{ formatTimestamp(note.updated_at) }}
            </span>
          </article>
        </section>

        <section v-if="referencedBooks.length > 0" class="u-col u-gap-2" aria-label="Referenced lorebooks">
          <h3 class="lore-heading">Referenced lorebooks ({{ referencedBooks.length }})</h3>
          <article v-for="book in referencedBooks" :key="book.key" class="lore-book u-col u-gap-2">
            <div class="u-col u-gap-1">
              <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                <strong class="u-truncate" style="font-size: 0.84rem">{{ book.name }}</strong>
                <Tag v-if="book.scope === 'chat'" value="Chat lorebook" severity="info" />
                <Tag v-else-if="book.home" :value="homeLabel(book.home)" severity="secondary" />
                <Tag
                  v-if="book.entries.length > 0"
                  :value="`${book.entries.length} entries`"
                  severity="info"
                />
                <Tag v-if="book.revision !== null" :value="`rev ${book.revision}`" severity="secondary" />
              </div>
              <span v-if="book.tags.length > 0" class="u-muted lore-tags">
                {{ book.tags.join(', ') }}
              </span>
              <span v-if="book.updatedAt !== null" class="u-muted lore-tags">
                updated {{ formatTimestamp(book.updatedAt) }}
              </span>
            </div>

            <div v-if="bookLoading(book)" class="u-col u-gap-1">
              <Skeleton width="65%" height="0.8rem" />
              <Skeleton width="100%" height="1.5rem" />
            </div>
            <Message v-else-if="bookError(book)" severity="error" :closable="false">
              <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                <span>{{ bookError(book)?.message }}</span>
                <Button label="Retry" size="small" text @click="retryBook(book)" />
              </div>
            </Message>
            <div v-else-if="book.entries.length === 0" class="u-muted lore-sub-empty">
              No entries loaded for this book.
            </div>
            <div v-else class="u-col u-gap-2">
              <article
                v-for="entry in book.entries"
                :key="entry.id"
                class="lore-entry u-col u-gap-1"
              >
                <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                  <strong class="u-truncate" style="font-size: 0.8rem">
                    {{ loreEntryTitle(entry) }}
                  </strong>
                  <Tag
                    :value="entrySpecTags(entry).enabled ? 'Enabled' : 'Disabled'"
                    :severity="entrySpecTags(entry).enabled ? 'success' : 'secondary'"
                  />
                  <Tag v-if="entrySpecTags(entry).transient" value="Transient" severity="info" />
                  <Tag v-if="entrySpecTags(entry).ignoreBudget" value="Ignore budget" severity="warn" />
                  <Tag
                    v-if="entrySpecTags(entry).priority !== null"
                    :value="`Priority ${entrySpecTags(entry).priority}`"
                    severity="secondary"
                  />
                </div>
                <span class="u-muted lore-entry-meta">
                  Keywords: {{ loreEntryKeywords(entry) }} - id {{ entry.id }}
                </span>
                <p class="lore-entry-text">{{ loreEntryPreview(entry) }}</p>
              </article>
            </div>
          </article>
        </section>

        <div
          v-if="!hideSurfaceLinks"
          class="u-flex u-gap-2"
          style="flex-wrap: wrap; align-items: center"
        >
          <Button label="Open lorebook" size="small" @click="openLorebookOverlay" />
          <Button label="Pop out lorebook" size="small" text @click="openLorebookWindow" />
          <Button
            label="Lorebook library"
            size="small"
            text
            @click="router.push('/library/lorebook')"
          />
        </div>
        <p class="u-muted lore-note">
          Read-only quick view: active lore activation comes from the chat context preview,
          starred notes show server-derived titles/text, and referenced profile and chat
          lorebooks load entries through their stores. Edit lore in the lorebook surface or
          library.
        </p>
      </template>
    </template>
  </section>
</template>

<style scoped>
.lore-panel {
  min-width: 0;
  min-height: 0;
}
.lore-empty,
.lore-sub-empty {
  padding: 0.35rem 0.1rem;
  font-size: 0.82rem;
}
.lore-heading {
  margin: 0;
  font-size: 0.76rem;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.lore-sublabel {
  font-size: 0.72rem;
  font-weight: 600;
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.lore-group,
.lore-book,
.lore-entry {
  padding: 0.45rem 0.55rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  border-radius: 7px;
  min-width: 0;
}
.lore-tags,
.lore-entry-meta {
  font-size: 0.72rem;
  overflow-wrap: anywhere;
}
.lore-entry-text {
  margin: 0;
  font-size: 0.78rem;
  overflow-wrap: anywhere;
}
.lore-list {
  margin: 0;
  padding-left: 1.1rem;
  font-size: 0.78rem;
  overflow-wrap: anywhere;
}
.lore-note {
  margin: 0;
  font-size: 0.72rem;
}
</style>
