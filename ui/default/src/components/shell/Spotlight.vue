<script setup lang="ts">
// Spotlight command palette (Ctrl/Cmd+K): destinations and settings tabs from
// the single navigation registry (admin tabs gated), recent chats, and actions
// (shortcuts, theme, rails, job dock, window surfaces, restore windows, log
// out) with keyboard navigation.
import { computed, nextTick, ref, watch } from 'vue';
import type { ComponentPublicInstance } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Dialog, InputText, Listbox, Message } from 'openvue';
import { useChatsStore, useJobsStore, useSessionStore, useUiStateStore } from '@/stores';
import {
  openPageWindow,
  openSurfaceWindow,
  restoreWindows,
  windowSurfaces,
} from '@/surfaces';
import { useAppTheme } from '@/composables/useAppTheme';
import { formatDateTime } from '@/composables/format';
import { useLogout } from '@/composables/useLogout';
import { logoutAvailable } from '@/app/auth-modes';
import { openSettingsOverlay } from '@/app/settings-overlay';
import {
  NAV_ACTIONS,
  navDestinationsFor,
  settingsNavTabs,
  settingsOverlaySlug,
} from '@/components/shell/navigation';
import {
  filterSpotlightItems,
  flattenSpotlightSections,
  groupSpotlightItems,
  moveSelection,
} from '@/composables/spotlight';
import type { SpotlightItem } from '@/composables/spotlight';

const props = defineProps<{ visible: boolean }>();
const emit = defineEmits<{
  (e: 'update:visible', value: boolean): void;
  (e: 'open-shortcuts'): void;
}>();

const route = useRoute();
const router = useRouter();
const chats = useChatsStore();
const jobs = useJobsStore();
const session = useSessionStore();
const ui = useUiStateStore();
const { toggle: toggleTheme } = useAppTheme();
const { logout } = useLogout();

const query = ref('');
const selectedIndex = ref(0);
const searchInput = ref<ComponentPublicInstance | null>(null);

const activeChatId = computed<string | null>(() => {
  const raw = route.params.id;
  return route.name === 'chat' && typeof raw === 'string' && raw.length > 0 ? raw : null;
});

function navigate(path: string | { path: string; query?: Record<string, string> }): void {
  const target = typeof path === 'string' ? path : path.path;
  const slug = settingsOverlaySlug(target);
  if (route.name === 'chat' && slug !== null) {
    openSettingsOverlay(slug.length > 0 ? slug : undefined);
    return;
  }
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

  // Pages: destinations (including user-menu pages and New chat) from the
  // single registry, admin-gated, plus visible settings tabs.
  for (const dest of navDestinationsFor(session.isAdmin)) {
    list.push({
      id: `page:dest:${dest.id}`,
      group: 'Pages',
      label: dest.label,
      detail: dest.description,
      keywords: dest.keywords,
      run: () => navigate(dest.to),
    });
  }
  for (const navTab of settingsNavTabs(session.isAdmin)) {
    list.push({
      id: `page:settings:${navTab.tab.slug}`,
      group: 'Settings',
      label: navTab.spotlightLabel,
      detail: navTab.detail,
      keywords: `settings preferences configuration ${navTab.groupLabel} ${navTab.tab.slug}`,
      run: () => navigate(navTab.path),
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

  // Actions (metadata from the shared registry; one owner per action surface).
  for (const action of NAV_ACTIONS) {
    const id = `action:${action.id}`;
    if (action.id === 'shortcuts') {
      list.push({
        id,
        group: 'Actions',
        label: action.label,
        detail: action.description,
        keywords: action.keywords,
        run: () => emit('open-shortcuts'),
      });
    } else if (action.id === 'toggle-theme') {
      list.push({
        id,
        group: 'Actions',
        label: action.label,
        detail: action.description,
        keywords: action.keywords,
        run: () => toggleTheme(),
      });
    } else if (action.id === 'logout') {
      if (!logoutAvailable(session.authStatus, session.account?.has_password)) continue;
      list.push({
        id,
        group: 'Actions',
        label: action.label,
        detail: action.description,
        keywords: action.keywords,
        run: () => {
          void logout();
        },
      });
    }
  }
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

  return list;
});

const filtered = computed(() => filterSpotlightItems(items.value, query.value));
const sections = computed(() => groupSpotlightItems(filtered.value));
const flat = computed(() => flattenSpotlightSections(sections.value));
const listOptions = computed(() =>
  sections.value.map((section) => ({ group: section.group, items: section.items })),
);
const selectedId = computed(() => flat.value[selectedIndex.value]?.id ?? null);

function onListValue(value: unknown): void {
  if (typeof value !== 'string') return;
  const item = flat.value.find((entry) => entry.id === value);
  if (item) runItem(item);
}

function hoverItem(item: SpotlightItem): void {
  const index = flat.value.findIndex((entry) => entry.id === item.id);
  if (index >= 0) selectedIndex.value = index;
}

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
  if (event.defaultPrevented) return;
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
      <Listbox
        v-if="flat.length > 0"
        class="spotlight-list"
        :model-value="selectedId"
        :options="listOptions"
        option-group-label="group"
        option-group-children="items"
        option-label="label"
        option-value="id"
        data-key="id"
        :meta-key-selection="true"
        aria-label="Spotlight results"
        scroll-height="55vh"
        @update:model-value="onListValue"
      >
        <template #optiongroup="{ option }">
          <div class="spotlight-group u-muted">{{ option }}</div>
        </template>
        <template #option="{ option }">
          <div
            class="spotlight-item"
            :class="{ 'spotlight-item--active': flat.indexOf(option) === selectedIndex }"
            @mouseenter="hoverItem(option)"
            @click.stop="runItem(option)"
          >
            <span class="u-truncate">{{ option.label }}</span>
            <span v-if="option.detail" class="u-muted u-truncate spotlight-detail">
              {{ option.detail }}
            </span>
          </div>
        </template>
      </Listbox>
      <Message v-else severity="info" :closable="false">
        No matches for "{{ query }}".
      </Message>
      <div class="u-flex u-gap-2 u-muted spotlight-footer">
        <span>Up/Down navigate, Enter select, Esc close</span>
        <span>{{ flat.length }} result{{ flat.length === 1 ? '' : 's' }}</span>
      </div>
    </div>
  </Dialog>
</template>

<style scoped>
.spotlight-list {
  min-width: 0;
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
  border-radius: 6px;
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
