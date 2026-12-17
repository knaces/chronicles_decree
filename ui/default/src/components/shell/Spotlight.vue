<script setup lang="ts">
// Spotlight command palette (Ctrl/Cmd+K): destinations (pages, library,
// settings tabs), recent chats, and actions (new chat, theme, rails, job
// dock, window surfaces, restore windows, log out) with keyboard navigation.
import { computed, nextTick, ref, watch } from 'vue';
import type { ComponentPublicInstance } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Dialog, InputText, Message } from 'openvue';
import { useChatsStore, useJobsStore, useUiStateStore } from '@/stores';
import {
  openPageWindow,
  openSurfaceWindow,
  restoreWindows,
  windowSurfaces,
} from '@/surfaces';
import { useAppTheme } from '@/composables/useAppTheme';
import { formatDateTime } from '@/composables/format';
import { useLogout } from '@/composables/useLogout';
import {
  filterSpotlightItems,
  flattenSpotlightSections,
  groupSpotlightItems,
  moveSelection,
} from '@/composables/spotlight';
import type { SpotlightItem } from '@/composables/spotlight';

const props = defineProps<{ visible: boolean }>();
const emit = defineEmits<{ (e: 'update:visible', value: boolean): void }>();

const route = useRoute();
const router = useRouter();
const chats = useChatsStore();
const jobs = useJobsStore();
const ui = useUiStateStore();
const { toggle: toggleTheme } = useAppTheme();
const { logout } = useLogout();

const query = ref('');
const selectedIndex = ref(0);
const searchInput = ref<ComponentPublicInstance | null>(null);

const SETTINGS_TABS: ReadonlyArray<{ tab: string; label: string }> = [
  { tab: 'profile', label: 'Profile' },
  { tab: 'defaults', label: 'Defaults' },
  { tab: 'compression', label: 'Compression' },
  { tab: 'scroll', label: 'Scroll' },
  { tab: 'connections', label: 'Connections' },
  { tab: 'roles', label: 'Connection roles' },
  { tab: 'queue', label: 'Queue' },
  { tab: 'images', label: 'Images' },
  { tab: 'quick-replies', label: 'Quick replies' },
  { tab: 'regex', label: 'Regex' },
  { tab: 'shared', label: 'Shared' },
  { tab: 'account', label: 'Account' },
  { tab: 'about', label: 'About' },
  { tab: 'debug', label: 'Debug' },
];

const LIBRARY_LINKS: ReadonlyArray<{ kind: string; label: string }> = [
  { kind: 'universes', label: 'Universes' },
  { kind: 'characters', label: 'Characters' },
  { kind: 'lorebook', label: 'Lorebooks' },
  { kind: 'promptbook', label: 'Promptbook' },
];

const activeChatId = computed<string | null>(() => {
  const raw = route.params.id;
  return route.name === 'chat' && typeof raw === 'string' && raw.length > 0 ? raw : null;
});

function navigate(path: string | { path: string; query?: Record<string, string> }): void {
  void router.push(path);
}

function queryForWindow(query: Record<string, unknown>): Record<string, string | string[] | null> {
  const out: Record<string, string | string[] | null> = {};
  for (const [key, value] of Object.entries(query)) {
    if (typeof value === 'string' || value === null) out[key] = value;
    else if (Array.isArray(value)) {
      out[key] = value.filter((entry): entry is string => typeof entry === 'string');
    }
  }
  return out;
}

const items = computed<SpotlightItem[]>(() => {
  const list: SpotlightItem[] = [];

  // Pages: landing, library kinds, settings tabs, dev kitchen sink.
  list.push({
    id: 'page:landing',
    group: 'Pages',
    label: 'Explorer',
    detail: 'Landing / chat list',
    keywords: 'home chats landing',
    run: () => navigate('/'),
  });
  for (const link of LIBRARY_LINKS) {
    list.push({
      id: `page:library:${link.kind}`,
      group: 'Pages',
      label: link.label,
      detail: `Library / ${link.label}`,
      keywords: 'library collections',
      run: () => navigate(`/library/${link.kind}`),
    });
  }
  for (const tab of SETTINGS_TABS) {
    list.push({
      id: `page:settings:${tab.tab}`,
      group: 'Pages',
      label: `Settings: ${tab.label}`,
      detail: `Settings / ${tab.label}`,
      keywords: 'preferences configuration',
      run: () => navigate(`/settings/${tab.tab}`),
    });
  }
  if (import.meta.env.DEV) {
    list.push({
      id: 'page:kitchen-sink',
      group: 'Pages',
      label: 'Kitchen sink',
      detail: 'Dev vendor component showcase',
      keywords: 'dev components openvue',
      run: () => navigate('/kitchen-sink'),
    });
  }

  // Chats: recent summaries from the shared mirror (real fields only).
  for (const chat of chats.sortedChats.slice(0, 20)) {
    list.push({
      id: `chat:${chat.id}`,
      group: 'Chats',
      label: chat.name || `Chat #${chat.id}`,
      detail: `#${chat.id} / ${formatDateTime(chat.updated_at)}`,
      keywords: 'resume open conversation',
      run: () => navigate(`/chat/${encodeURIComponent(chat.id)}`),
    });
  }

  // Actions.
  list.push({
    id: 'action:new-chat',
    group: 'Actions',
    label: 'New chat',
    detail: 'Open the explorer and focus the new-chat form',
    keywords: 'create start',
    run: () => navigate({ path: '/', query: { new: '1' } }),
  });
  list.push({
    id: 'action:toggle-theme',
    group: 'Actions',
    label: 'Toggle light/dark theme',
    keywords: 'appearance dark light',
    run: () => toggleTheme(),
  });
  list.push({
    id: 'action:toggle-left-rail',
    group: 'Actions',
    label: ui.layout.leftRailOpen ? 'Hide left rail' : 'Show left rail',
    detail: 'Chat workspace rail',
    run: () => void ui.toggleRail('left'),
  });
  list.push({
    id: 'action:toggle-right-rail',
    group: 'Actions',
    label: ui.layout.rightRailOpen ? 'Hide right rail' : 'Show right rail',
    detail: 'Chat workspace rail',
    run: () => void ui.toggleRail('right'),
  });
  list.push({
    id: 'action:toggle-jobs',
    group: 'Actions',
    label: 'Toggle job dock',
    detail: 'Active and recent jobs',
    run: () => jobs.toggleDock(),
  });
  if (route.name !== 'popout') {
    const pagePath = route.path;
    const pageQuery = queryForWindow(route.query);
    list.push({
      id: 'action:current-page-window',
      group: 'Actions',
      label: 'Open current page in a new window',
      detail: route.fullPath,
      keywords: 'popout multi-monitor window page',
      run: () => {
        openPageWindow(pagePath, pageQuery);
      },
    });
  }

  // Window surfaces for the active chat (or profile-scoped ones outside chat).
  for (const def of windowSurfaces()) {
    if (activeChatId.value) {
      if (def.contexts.some((kind) => kind === 'chat' || kind === 'profile' || kind === 'entity')) {
        const chatId = activeChatId.value;
        const ctx = { surfaceId: def.id, chatId };
        list.push({
          id: `window:${def.id}`,
          group: 'Surfaces',
          label: `Open ${def.title(ctx)} in a new window`,
          detail: 'Multi-monitor popout',
          keywords: 'popout window surface',
          run: () => {
            openSurfaceWindow(def.id, ctx);
          },
        });
      }
    } else if (def.contexts.includes('profile')) {
      list.push({
        id: `window:${def.id}`,
        group: 'Surfaces',
        label: `Open ${def.title({ surfaceId: def.id })} in a new window`,
        detail: 'Multi-monitor popout',
        keywords: 'popout window surface',
        run: () => {
          openSurfaceWindow(def.id, { surfaceId: def.id });
        },
      });
    }
  }

  list.push({
    id: 'action:restore-windows',
    group: 'Actions',
    label: 'Restore open windows',
    detail: 'Reopen persisted surface windows',
    keywords: 'popout multi-monitor restore',
    run: () => {
      restoreWindows();
    },
  });
  list.push({
    id: 'action:logout',
    group: 'Actions',
    label: 'Log out',
    run: () => {
      void logout();
    },
  });

  return list;
});

const filtered = computed(() => filterSpotlightItems(items.value, query.value));
const sections = computed(() => groupSpotlightItems(filtered.value));
const flat = computed(() => flattenSpotlightSections(sections.value));

watch(query, () => {
  selectedIndex.value = 0;
});

watch(flat, (next) => {
  if (next.length === 0) selectedIndex.value = 0;
  else if (selectedIndex.value >= next.length) selectedIndex.value = next.length - 1;
});

watch(
  () => props.visible,
  (open) => {
    if (!open) return;
    query.value = '';
    selectedIndex.value = 0;
    void nextTick(focusSearch);
  },
);

function focusSearch(): void {
  const el = searchInput.value?.$el;
  if (el instanceof HTMLInputElement) {
    el.focus();
    el.select();
    return;
  }
  if (el instanceof HTMLElement) {
    el.querySelector('input')?.focus();
  }
}

function close(): void {
  emit('update:visible', false);
}

function onVisible(value: boolean): void {
  emit('update:visible', value);
}

function runItem(item: SpotlightItem): void {
  close();
  item.run();
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    selectedIndex.value = moveSelection(selectedIndex.value, 1, flat.value.length);
    return;
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault();
    selectedIndex.value = moveSelection(selectedIndex.value, -1, flat.value.length);
    return;
  }
  if (event.key === 'Enter') {
    event.preventDefault();
    const item = flat.value[selectedIndex.value];
    if (item) runItem(item);
    return;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close();
  }
}
</script>

<template>
  <Dialog
    :visible="props.visible"
    modal
    header="Spotlight"
    :style="{ width: 'min(44rem, 94vw)' }"
    :breakpoints="{ '960px': '94vw' }"
    @update:visible="onVisible"
  >
    <div class="u-col u-gap-2" @keydown="onKeydown">
      <InputText
        ref="searchInput"
        v-model="query"
        placeholder="Search pages, chats, and actions..."
        aria-label="Spotlight search"
        autocomplete="off"
        autofocus
        style="width: 100%"
      />
      <div class="spotlight-list u-col" role="listbox" aria-label="Spotlight results">
        <Message v-if="flat.length === 0" severity="info" :closable="false">
          No matches for "{{ query }}".
        </Message>
        <template v-for="section in sections" :key="section.group">
          <div class="spotlight-group u-muted">{{ section.group }}</div>
          <button
            v-for="item in section.items"
            :key="item.id"
            type="button"
            role="option"
            class="spotlight-item"
            :class="{ 'spotlight-item--active': flat.indexOf(item) === selectedIndex }"
            :aria-selected="flat.indexOf(item) === selectedIndex"
            @mouseenter="selectedIndex = flat.indexOf(item)"
            @click="runItem(item)"
          >
            <span class="u-truncate">{{ item.label }}</span>
            <span v-if="item.detail" class="u-muted u-truncate spotlight-detail">
              {{ item.detail }}
            </span>
          </button>
        </template>
      </div>
      <div class="u-flex u-gap-2 u-muted spotlight-footer">
        <span>Up/Down navigate, Enter select, Esc close</span>
        <span>{{ flat.length }} result{{ flat.length === 1 ? '' : 's' }}</span>
      </div>
    </div>
  </Dialog>
</template>

<style scoped>
.spotlight-list {
  max-height: 55vh;
  overflow-y: auto;
  gap: 0.125rem;
}
.spotlight-list > * {
  flex: 0 0 auto;
}
.spotlight-group {
  padding: 0.5rem 0.5rem 0.25rem;
  font-size: 0.75rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.spotlight-item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.125rem;
  width: 100%;
  padding: 0.45rem 0.5rem;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  text-align: left;
  font: inherit;
  cursor: pointer;
}
.spotlight-item:hover,
.spotlight-item--active {
  background: var(--p-highlight-background, rgba(127, 127, 127, 0.18));
}
.spotlight-item:focus-visible {
  outline: 2px solid var(--p-primary-color, currentColor);
  outline-offset: -2px;
}
.spotlight-detail {
  font-size: 0.8125rem;
  max-width: 100%;
}
.spotlight-footer {
  justify-content: space-between;
  font-size: 0.8125rem;
}
</style>
