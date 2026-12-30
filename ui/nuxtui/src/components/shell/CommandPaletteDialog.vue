<script setup lang="ts">
// `app.command-palette` self-dialog surface body: owns its DialogContainer and
// binds to the ephemeral open flag owned by surfaces/openers (SelfDialogHost
// mounts this surface via SurfaceHost while open). UCommandPalette renders the
// single menu registry: destinations (Server for administrators), settings tabs
// (SETTINGS_TABS), local chat matches from the chats store,
// profile-wide server chat matches (`chats.searchGlobalChats`, debounced with a
// request sequence guard), and registry actions (MENU_ACTIONS with sign-out
// visibility via logoutAvailable). Stale server results clear on query change
// and close so out-of-order responses never win.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import UCommandPalette from '@nuxt/ui/components/CommandPalette.vue';
import type {
  CommandPaletteGroup,
  CommandPaletteItem,
} from '@nuxt/ui/components/CommandPalette.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import type { ChatSearchHit, ChatSearchSnippetPart } from '@/contracts/wire.generated';
import SearchSnippet from '@/components/chat/SearchSnippet.vue';
import { searchHitParts } from '@/shared/search';
import DialogContainer from '@/components/container/DialogContainer.vue';
import { icons } from '@/design/icons';
import { unrefTimer } from '@/shared/timers';
import { shortcutBlocked } from '@/app/hotkeys';
import { SETTINGS_TABS } from '@/app/guards';
import type { SettingsTab } from '@/app/guards';
import { MENU_ACTIONS, destinationsFor } from '@/app/menus';
import type { MenuActionDef } from '@/app/menus';
import { openGuide } from '@/guide/state';
import {
  closeCommandPalette,
  commandPaletteOpen,
  openNewChat,
  openRestoreWindows,
  openShortcuts,
} from '@/surfaces/openers';
import type { SurfaceContext } from '@/surfaces/types';
import { openWindowCount } from '@/surfaces/windows';
import { useChatsStore, useLogoutStore, useSessionStore, useStarterStore } from '@/stores';
import { logoutAvailable } from '@/stores/auth-modes';

defineProps<{ context?: SurfaceContext }>();

// Tab labels match the Settings container registry (SettingsView).
const SETTINGS_TAB_LABELS: Record<SettingsTab, string> = {
  'new-chats': 'New chats',
  prompts: 'Prompts',
  scroll: 'Scroll',
  compression: 'Compression',
  regex: 'Regex',
  shared: 'Shared',
  appearance: 'Appearance',
  account: 'Account',
  debug: 'Debug',
  about: 'About',
};

/** What people look for on a tab whose name does not say it. */
const SETTINGS_TAB_KEYWORDS: Partial<Record<SettingsTab, string>> = {
  'new-chats': 'defaults persona style party world promptbook lorebooks attachments reading aloud voice expressions',
  prompts: 'defaults instructions guided add cot scene universe party rewording',
};

const GLOBAL_SEARCH_DEBOUNCE_MS = 250;
const GLOBAL_SEARCH_MIN_CHARS = 2;
const GLOBAL_SEARCH_LIMIT = 10;

const router = useRouter();
const chats = useChatsStore();
const session = useSessionStore();
const logout = useLogoutStore();
const starter = useStarterStore();
const toasts = useOutcomeToasts();

const searchTerm = ref('');
const signingOut = ref(false);
const globalHits = ref<ChatSearchHit[]>([]);
let searchTimer: ReturnType<typeof setTimeout> | null = null;
let searchSeq = 0;

const FUSE_OPTIONS = {
  fuseOptions: {
    ignoreLocation: true,
    threshold: 0.35,
    keys: ['label', 'description', 'keywords'],
  },
  resultLimit: 20,
  matchAllWhenSearchEmpty: true,
};

const INPUT_PROPS = {
  'aria-label': 'Command palette search',
  autocomplete: 'off',
};

const open = computed<boolean>({
  get: () => commandPaletteOpen.value,
  set: (value: boolean) => {
    if (!value) closeCommandPalette();
  },
});

const canSignOut = computed(
  () => session.authenticated && logoutAvailable(session.authStatus, session.account?.has_password),
);

const restoreCount = computed(() => openWindowCount());

function onDialogOpen(value: boolean): void {
  if (!value) closeCommandPalette();
}

function onPaletteOpen(value: boolean): void {
  if (!value) closeCommandPalette();
}

// Explicit Esc handling on the dialog body: keyboard Escape from the palette
// input must close the topmost palette deterministically (vendor dismiss does
// not fire for input-targeted Escape in the mounted dialog stack).
function onEscapeKey(event: KeyboardEvent): void {
  if (!open.value) return;
  if (shortcutBlocked(event, 'Escape')) {
    // Reka's DismissableLayer ignores IME/modifier flags on Escape and would
    // dismiss the dialog; keep those passes from reaching the vendor layer.
    if (!event.defaultPrevented && (event.key === 'Escape' || event.key === 'Esc')) {
      event.stopPropagation();
    }
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  closeCommandPalette();
}

function run(fn: () => void): void {
  closeCommandPalette();
  fn();
}

function navigateTo(path: string): void {
  run(() => {
    void router.push(path).catch(() => {
      // Redundant/aborted navigation is harmless here.
    });
  });
}

// --- Profile-wide chat search ------------------------------------------------

function clearSearchTimer(): void {
  if (searchTimer !== null) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
}

function resetGlobalSearch(): void {
  searchSeq += 1;
  clearSearchTimer();
  globalHits.value = [];
}

async function runGlobalSearch(query: string, seq: number): Promise<void> {
  const hits = await chats.searchGlobalChats(query, GLOBAL_SEARCH_LIMIT);
  if (seq !== searchSeq || !open.value) return;
  globalHits.value = hits ?? [];
}

function scheduleGlobalSearch(): void {
  resetGlobalSearch();
  const query = searchTerm.value.trim();
  if (!open.value || query.length < GLOBAL_SEARCH_MIN_CHARS) return;
  const seq = searchSeq;
  searchTimer = setTimeout(() => {
    searchTimer = null;
    void runGlobalSearch(query, seq);
  }, GLOBAL_SEARCH_DEBOUNCE_MS);
  unrefTimer(searchTimer);
}

watch(searchTerm, scheduleGlobalSearch);
watch(
  open,
  (value) => {
    if (value) scheduleGlobalSearch();
    else resetGlobalSearch();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  searchSeq += 1;
  clearSearchTimer();
});

function hitRoute(hit: ChatSearchHit): string {
  const base = `/chat/${encodeURIComponent(hit.chat_id)}`;
  const query = new URLSearchParams();
  if (Number.isFinite(hit.row.turn_ordinal)) query.set('turn', String(hit.row.turn_ordinal));
  if (hit.row.id) query.set('row', hit.row.id);
  const suffix = query.toString();
  return suffix ? `${base}?${suffix}` : base;
}

type MatchItem = CommandPaletteItem & { turn: number; parts: ChatSearchSnippetPart[] };

function hitItem(hit: ChatSearchHit): MatchItem {
  const chatName = chats.get(hit.chat_id)?.name || `Chat #${hit.chat_id}`;
  const turn = hit.row.turn_ordinal;
  const parts = searchHitParts(hit);
  return {
    id: `match:${hit.chat_id}:${hit.row.id}`,
    slot: 'match',
    turn,
    parts,
    label: chatName,
    description: `Turn ${turn}: ${parts.map((part) => part.text).join('')}`,
    keywords: `match chat ${hit.chat_id} turn ${turn} ${hit.row.author}`,
    icon: icons.messageSquare,
    onSelect: () => navigateTo(hitRoute(hit)),
  };
}

async function signOut(): Promise<void> {
  if (signingOut.value) return;
  signingOut.value = true;
  closeCommandPalette();
  try {
    if (!(await logout.logOut()) && session.error) {
      toasts.failed('Log out failed', session.error.message);
    }
  } finally {
    signingOut.value = false;
  }
}

function actionItem(action: MenuActionDef): CommandPaletteItem | null {
  const base: CommandPaletteItem = {
    id: `action:${action.id}`,
    label: action.label,
    description: action.description,
    keywords: action.keywords,
    icon: action.icon,
  };
  switch (action.id) {
    case 'command-palette':
      // Self-reference is omitted from its own results.
      return null;
    case 'new-chat':
      return { ...base, onSelect: () => run(() => openNewChat()) };
    case 'guide':
      return { ...base, onSelect: () => run(() => openGuide()) };
    case 'help-shortcuts':
      return { ...base, onSelect: () => run(() => openShortcuts()) };
    case 'guided-start':
      return { ...base, onSelect: () => run(() => starter.start()) };
    case 'restore-windows': {
      const count = restoreCount.value;
      return {
        ...base,
        disabled: count === 0,
        description: action.description,
        onSelect: () => {
          if (count > 0) run(() => openRestoreWindows());
        },
      };
    }
    case 'sign-in':
      if (session.authenticated) return null;
      return { ...base, onSelect: () => navigateTo('/login') };
    case 'sign-out':
      if (!canSignOut.value) return null;
      return {
        ...base,
        onSelect: () => {
          void signOut();
        },
      };
    default:
      return null;
  }
}

/** Where each chat plays, to tell chats of the same name apart. */
const places = computed(
  () =>
    new Map(
      chats.listItems.map(({ chat, universe, scenario }) => [
        chat.id,
        [universe, scenario].filter(Boolean).join(' / '),
      ]),
    ),
);

const groups = computed<CommandPaletteGroup[]>(() => {
  const pages: CommandPaletteItem[] = destinationsFor(session.isAdmin).map((dest) => ({
    id: `page:${dest.id}`,
    label: dest.label,
    description: dest.description,
    keywords: dest.keywords,
    onSelect: () => navigateTo(dest.path),
  }));

  const settingsTabs: CommandPaletteItem[] = SETTINGS_TABS.map((tab) => ({
    id: `settings:${tab}`,
    label: SETTINGS_TAB_LABELS[tab],
    keywords: `settings preferences configuration ${tab} ${SETTINGS_TAB_KEYWORDS[tab] ?? ''}`,
    onSelect: () => navigateTo(`/settings/${tab}`),
  }));

  const chatItems: CommandPaletteItem[] = chats
    .filterChats(searchTerm.value)
    .slice(0, 20)
    .map((chat) => ({
      id: `chat:${chat.id}`,
      label: chat.name || 'Untitled chat',
      ...(places.value.get(chat.id) ? { description: places.value.get(chat.id) as string } : {}),
      keywords: `resume open conversation ${chat.id}`,
      icon: icons.messageSquare,
      onSelect: () => navigateTo(`/chat/${encodeURIComponent(chat.id)}`),
    }));

  const matchItems: CommandPaletteItem[] = globalHits.value.map(hitItem);

  const actions = MENU_ACTIONS.map(actionItem).filter(
    (item): item is CommandPaletteItem => item !== null,
  );

  const result: CommandPaletteGroup[] = [
    { id: 'pages', label: 'Pages', items: pages },
    { id: 'settings', label: 'Settings', items: settingsTabs },
    { id: 'chats', label: 'Chats', items: chatItems, ignoreFilter: true },
  ];
  if (matchItems.length > 0) {
    result.push({
      id: 'chat-matches',
      label: 'Chat matches',
      items: matchItems,
      ignoreFilter: true,
    });
  }
  result.push({ id: 'actions', label: 'Actions', items: actions });
  return result;
});
</script>

<template>
  <DialogContainer
    mode="modal"
    informational
    :open="open"
    title="Command palette"
    @update:open="onDialogOpen"
  >
    <template #body>
      <div data-command-palette class="flex min-h-0 min-w-0 flex-1 flex-col" @keydown="onEscapeKey">
        <UCommandPalette
          v-model:search-term="searchTerm"
          :groups="groups"
          :fuse="FUSE_OPTIONS"
          :input="INPUT_PROPS"
          preserve-group-order
          :back="false"
          placeholder="Search pages, chats, actions"
          @update:open="onPaletteOpen"
        >
          <template #match-description="{ item }">
            Turn {{ (item as MatchItem).turn }}: <SearchSnippet :parts="(item as MatchItem).parts" />
          </template>
        </UCommandPalette>
      </div>
    </template>
  </DialogContainer>
</template>
