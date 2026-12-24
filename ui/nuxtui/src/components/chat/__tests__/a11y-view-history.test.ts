// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, reactive } from 'vue';
import type { Component } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';

const h_state = vi.hoisted(() => ({
  route: null as any,
  push: null as any,
  replace: null as any,
  chat: null as any,
  chats: null as any,
  workspace: null as any,
  ui: null as any,
  connections: null as any,
  health: null as any,
  collections: null as any,
  session: null as any,
  panels: null as any,
  timeline: null as any,
  timelineCapability: { hasTurns: true, canPrevVariant: true, canNextVariant: true },
  openChatSettings: null as any,
  openOverlay: null as any,
  openSurfaceWindow: null as any,
  focusOrReopenSurfaceWindow: null as any,
  viewComponent: null as any,
}));

// --- Module mocks ----------------------------------------------------------

vi.mock('vue-router', async () => {
  const { defineComponent, h, reactive } = await import('vue');
  const route = reactive({
    name: 'chat',
    path: '/chat/c1',
    params: { id: 'c1' } as Record<string, unknown>,
    query: {} as Record<string, unknown>,
    meta: {} as Record<string, unknown>,
  });
  const push = vi.fn(async (_to?: unknown) => undefined);
  const replace = vi.fn(async (_to?: unknown) => undefined);
  h_state.route = route;
  h_state.push = push;
  h_state.replace = replace;
  const RouterView = defineComponent({
    name: 'RouterView',
    setup(_, { slots }) {
      return () => slots.default?.({ Component: h_state.viewComponent, route });
    },
  });
  // Nuxt UI's vue-router Link override renders <RouterLink custom> and
  // destructures { href, navigate, route, isActive, isExactActive } from its
  // slot, so the stub must supply those props (bare slot rendering would
  // leave ULinkBase without an href/navigate). Non-custom usage renders a
  // plain anchor like the real RouterLink.
  const RouterLink = defineComponent({
    name: 'RouterLink',
    props: {
      to: { type: [String, Object], default: '' },
      custom: { type: Boolean, default: false },
      replace: { type: Boolean, default: false },
    },
    setup(props, { slots }) {
      return () => {
        const to = props.to as string | Record<string, unknown>;
        const href =
          typeof to === 'string'
            ? to
            : typeof to?.path === 'string'
              ? to.path
              : '';
        const isActive = href.length > 0 && route.path === href;
        const navigate = async (event?: MouseEvent) => {
          if (event) {
            if (event.defaultPrevented) return;
            if (event.button !== 0 || event.metaKey || event.altKey || event.ctrlKey || event.shiftKey)
              return;
            event.preventDefault();
          }
          if (props.replace) await replace(to);
          else await push(to);
        };
        const slotProps = {
          href,
          navigate,
          route,
          isActive,
          isExactActive: isActive,
        };
        if (props.custom) return slots.default?.(slotProps);
        return h(
          'a',
          { href: href || undefined, onClick: navigate },
          slots.default?.(slotProps),
        );
      };
    },
  });
  return {
    RouterView,
    RouterLink,
    useRoute: () => route,
    useRouter: () => ({ push, replace }),
  };
});

// Deterministic dropdown renderer: exposes items via onSelect without portal
// pointer-event timing. Production code uses the real Nuxt UI DropdownMenu.
vi.mock('@nuxt/ui/components/DropdownMenu.vue', async () => {
  const { h } = await import('vue');
  const renderItem = (item: any, index: number): any => {
    if (item.type === 'separator') {
      return h('hr', { key: `sep-${index}`, 'data-menu-separator': '' });
    }
    if (item.type === 'label') {
      return h('span', { key: `label-${index}`, 'data-menu-label': '' }, item.label ?? '');
    }
    const button = h(
      'button',
      {
        key: `${item.label ?? 'item'}-${index}`,
        type: 'button',
        disabled: Boolean(item.disabled),
        'aria-disabled': item.disabled ? 'true' : undefined,
        'data-menu-item': item.label ?? '',
        'data-menu-description': item.description ?? undefined,
        onClick: (event: Event) => {
          if (!item.disabled) item.onSelect?.(event);
        },
      },
      [
        item.label ?? '',
        item.description
          ? h('span', { 'data-menu-description-text': '' }, ` (${item.description})`)
          : null,
      ],
    );
    if (!item.children) return button;
    return h(
      'div',
      { key: `group-${item.label ?? 'item'}-${index}`, 'data-menu-group': item.label ?? '' },
      [
        button,
        h(
          'div',
          { 'data-menu-children': item.label ?? '' },
          item.children.map(renderItem),
        ),
      ],
    );
  };
  return {
    default: {
      name: 'DropdownMenu',
      props: { items: { type: Array, default: () => [] } },
      setup(props: { items?: any[] }, { slots }: any) {
        return () =>
          h('div', { 'data-dropdown-stub': '' }, [
            slots.default ? slots.default({ open: true }) : null,
            ...(props.items ?? []).map(renderItem),
          ]);
      },
    },
  };
});

// App shell modules pulled in by the real App hotkey harness: boot/drafts and
// shell-surface hosts are covered by their own suites.
vi.mock('@/app/boot', async () => {
  const { computed } = await import('vue');
  const boot = {
    booting: computed(() => false),
    bootError: computed(() => null),
    initAuthedStores: vi.fn(),
    retryBoot: vi.fn(async () => undefined),
    start: vi.fn(async () => undefined),
  };
  return { useAppBoot: () => boot };
});

vi.mock('@/composables/drafts', () => ({
  useUnloadGuard: vi.fn(),
}));

vi.mock('@/components/shell/DraftGuardHost.vue', () => ({
  default: { name: 'DraftGuardHost', setup: () => () => null },
}));
vi.mock('@/components/shell/OverlayHost.vue', () => ({
  default: { name: 'OverlayHost', setup: () => () => null },
}));
vi.mock('@/components/shell/SelfDialogHost.vue', () => ({
  default: { name: 'SelfDialogHost', setup: () => () => null },
}));
vi.mock('@/components/shell/TerminalToasts.vue', () => ({
  default: { name: 'TerminalToasts', setup: () => () => null },
}));
vi.mock('@/components/shell/ProfileMenu.vue', () => ({
  default: { name: 'ProfileMenu', setup: () => () => null },
}));
vi.mock('@/components/shell/StatusPopover.vue', () => ({
  default: { name: 'StatusPopover', setup: () => () => null },
}));
vi.mock('@/components/shell/ThemeToggle.vue', () => ({
  default: { name: 'ThemeToggle', setup: () => () => null },
}));

// Partial surface mock: registry/window helpers stay real; overlay opener
// spies isolate ChatMainBar's settings action.
vi.mock('@/surfaces', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/surfaces')>();
  const openChatSettings = vi.fn(() => true);
  const openOverlay = vi.fn(() => true);
  const openSurfaceWindow = vi.fn(() => ({ ok: true, window: {} as Window }));
  const focusOrReopenSurfaceWindow = vi.fn(() => ({
    ok: true,
    window: {} as Window,
    reopened: true,
  }));
  h_state.openChatSettings = openChatSettings;
  h_state.openOverlay = openOverlay;
  h_state.openSurfaceWindow = openSurfaceWindow;
  h_state.focusOrReopenSurfaceWindow = focusOrReopenSurfaceWindow;
  return {
    ...actual,
    openChatSettings,
    openOverlay,
    openSurfaceWindow,
    focusOrReopenSurfaceWindow,
  };
});

// Panel tab bodies are covered by their own suites; this integration suite
// stubs SurfaceHost so panel regions are exercised without loading every body.
vi.mock('@/surfaces/SurfaceHost.vue', async () => {
  const { defineComponent, h: createElement } = await import('vue');
  const { useOverlayDialogFooter } = await import('@/composables/overlay-dialog-footer');
  return {
    default: defineComponent({
      name: 'SurfaceHostStub',
      props: {
        surfaceId: { type: String, default: '' },
        context: { type: Object, default: undefined },
        flow: { type: Boolean, default: false },
      },
      setup(props) {
        const { target } = useOverlayDialogFooter();
        return () =>
          createElement('div', {
            'data-surface-stub': props.surfaceId,
            'data-surface-id': props.surfaceId,
            'data-surface-flow': props.flow ? 'content' : 'fill',
            'data-footer-side': target.value?.closest('[data-panel-region]')?.getAttribute('data-side'),
          });
      },
    }),
  };
});

vi.mock('../ChatTimeline.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      name: 'ChatTimeline',
      props: {
        selectionMode: { type: Boolean, default: false },
        selectedIds: { type: Array, default: () => [] },
      },
      emits: ['toggle-select'],
      setup(props, { expose }) {
        const api = {
          jumpToLatest: vi.fn(),
          stepTurn: vi.fn(),
          stepVariant: vi.fn(),
          loadOlder: vi.fn(),
          newCount: 0,
          get hasTurns() {
            return h_state.timelineCapability.hasTurns;
          },
          canStepVariant: (delta: -1 | 1) =>
            delta === -1
              ? h_state.timelineCapability.canPrevVariant
              : h_state.timelineCapability.canNextVariant,
        };
        h_state.timeline = api;
        expose(api);
        return () =>
          h('div', {
            'data-chat-timeline': '',
            'data-selection-mode': props.selectionMode ? 'true' : 'false',
            'data-selected-ids': JSON.stringify(props.selectedIds),
          });
      },
    }),
  };
});

vi.mock('../ChatComposer.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      name: 'ChatComposer',
      props: { selectionMode: { type: Boolean, default: false } },
      emits: ['update:selectionMode', 'open-search'],
      setup(props) {
        return () =>
          h('div', {
            'data-chat-composer': '',
            'data-selection-mode': props.selectionMode ? 'true' : 'false',
          });
      },
    }),
  };
});

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const { resolveWorkerBootError } = await import('@/stores/helpers');

  const rangeRows = (
    rows: { id: string; position: number }[],
    anchor: string,
    target: string,
  ): string[] => {
    const sorted = [...rows].sort((a, b) => {
      if (a.position !== b.position) return a.position - b.position;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    const targetIndex = sorted.findIndex((row) => row.id === target);
    if (targetIndex < 0) return [];
    const anchorIndex = sorted.findIndex((row) => row.id === anchor);
    if (anchorIndex < 0) return [sorted[targetIndex]!.id];
    const start = Math.min(anchorIndex, targetIndex);
    const end = Math.max(anchorIndex, targetIndex);
    return sorted.slice(start, end + 1).map((row) => row.id);
  };

  const chat = reactive({
    activeChatId: 'c1' as string | null,
    chat: null as any,
    settings: null as any,
    loading: false,
    error: null as any,
    actionError: null as any,
    commandError: null as any,
    jobErrorNotice: null as any,
    isGenerating: false,
    activeTextJob: null as any,
    textJobs: [] as any[],
    composerPhase: 'idle' as string,
    turns: [] as any[],
    rows: [] as any[],
    images: [] as any[],
    hasMoreRows: false,
    olderRowsLoading: false,
    resyncing: false,
    resyncNeeded: false,
    outOfSync: false,
    chatHealth: 'ok' as string,
    searchQuery: '',
    searchHits: [] as any[],
    searching: false,
    searchError: null as any,
    contextPreview: null as any,
    contextLoading: false,
    contextError: null as any,
    party: { members: [] } as { members: unknown[] } | null,
    sendSeq: 0,
  });

  const chats = reactive({
    chats: [] as any[],
    initialized: true,
    loading: false,
    error: null as any,
  });

  const panels = reactive({
    left: {
      tabs: ['chat.party'] as string[],
      active: 'chat.party' as string | null,
      collapsed: false,
      width: 320,
    },
    right: {
      tabs: ['chat.context'] as string[],
      active: 'chat.context' as string | null,
      collapsed: true,
      width: 320,
    },
  });
  h_state.panels = panels;

  const workspace: any = reactive({
    activeChatId: 'c1' as string | null,
    searchOpen: false,
    searchInitialQuery: '',
    selectionMode: false,
    selectedIds: [] as string[],
    leftPopped: false,
    rightPopped: false,
  });

  workspace.bindChat = vi.fn((id: string | null) => {
    workspace.activeChatId = id;
  });
  workspace.openSearch = vi.fn((chatId: string, query = '') => {
    workspace.activeChatId = chatId;
    workspace.searchInitialQuery = query ?? '';
    workspace.searchOpen = true;
  });
  workspace.closeSearch = vi.fn(() => {
    workspace.searchOpen = false;
    workspace.searchInitialQuery = '';
  });
  workspace.setSelectionMode = vi.fn((value: boolean) => {
    workspace.selectionMode = value;
    if (!value) workspace.selectedIds = [];
  });
  workspace.toggleRow = vi.fn((rowId: string) => {
    if (!workspace.selectionMode) return;
    if (workspace.selectedIds.length === 0) {
      workspace.selectedIds = [rowId];
      return;
    }
    if (workspace.selectedIds.includes(rowId)) {
      workspace.selectedIds = [];
      return;
    }
    const anchor = workspace.selectedIds[0];
    if (!anchor) {
      workspace.selectedIds = [rowId];
      return;
    }
    workspace.selectedIds = rangeRows(chat.rows, anchor, rowId);
  });
  workspace.clearSelection = vi.fn(() => {
    workspace.selectedIds = [];
  });
  workspace.exitSelection = vi.fn(() => {
    workspace.selectedIds = [];
    workspace.selectionMode = false;
  });
  workspace.resetTransient = vi.fn(() => {
    workspace.searchOpen = false;
    workspace.searchInitialQuery = '';
    workspace.selectionMode = false;
    workspace.selectedIds = [];
  });
  workspace.panelsFor = vi.fn(() => panels);
  workspace.togglePanel = vi.fn((_chatId: string, side: 'left' | 'right') => {
    panels[side].collapsed = !panels[side].collapsed;
  });
  workspace.setPanelActive = vi.fn(
    (_chatId: string, side: 'left' | 'right', surfaceId: string) => {
      if (panels[side].tabs.includes(surfaceId)) panels[side].active = surfaceId;
    },
  );
  workspace.addPanelTab = vi.fn(
    (
      _chatId: string,
      side: 'left' | 'right',
      surfaceId: string,
      opts?: { activate?: boolean },
    ) => {
      const other: 'left' | 'right' = side === 'left' ? 'right' : 'left';
      if (panels[other].tabs.includes(surfaceId)) {
        panels[other].tabs = panels[other].tabs.filter((id: string) => id !== surfaceId);
        if (panels[other].active === surfaceId) panels[other].active = panels[other].tabs[0] ?? null;
      }
      if (!panels[side].tabs.includes(surfaceId)) {
        panels[side].tabs = [...panels[side].tabs, surfaceId];
      }
      if (opts?.activate !== false) panels[side].active = surfaceId;
      panels[side].collapsed = false;
    },
  );
  workspace.closePanelTab = vi.fn(
    (_chatId: string, side: 'left' | 'right', surfaceId: string) => {
      panels[side].tabs = panels[side].tabs.filter((id: string) => id !== surfaceId);
      if (panels[side].active === surfaceId) {
        panels[side].active = panels[side].tabs[0] ?? null;
      }
      if (panels[side].tabs.length === 0) panels[side].collapsed = true;
    },
  );
  workspace.movePanelTab = vi.fn(
    (_chatId: string, side: 'left' | 'right', surfaceId: string) => {
      const other: 'left' | 'right' = side === 'left' ? 'right' : 'left';
      panels[side].tabs = panels[side].tabs.filter((id: string) => id !== surfaceId);
      if (panels[side].active === surfaceId) {
        panels[side].active = panels[side].tabs[0] ?? null;
      }
      if (panels[side].tabs.length === 0) panels[side].collapsed = true;
      if (!panels[other].tabs.includes(surfaceId)) {
        panels[other].tabs = [...panels[other].tabs, surfaceId];
      }
      panels[other].active = surfaceId;
      panels[other].collapsed = false;
    },
  );
  workspace.setPanelWidth = vi.fn((_chatId: string, side: 'left' | 'right', width: number) => {
    panels[side].width = width;
  });
  workspace.openPanelSurface = vi.fn(
    (_chatId: string, surfaceId: string, opts?: { side?: 'left' | 'right' }) => {
      const side: 'left' | 'right' =
        opts?.side ??
        (surfaceId === 'chat.party' || surfaceId === 'chat.lore' ? 'left' : 'right');
      const other: 'left' | 'right' = side === 'left' ? 'right' : 'left';
      if (panels[other].tabs.includes(surfaceId)) {
        panels[other].tabs = panels[other].tabs.filter((id: string) => id !== surfaceId);
        if (panels[other].active === surfaceId) {
          panels[other].active = panels[other].tabs[0] ?? null;
        }
      }
      if (!panels[side].tabs.includes(surfaceId)) {
        panels[side].tabs = [...panels[side].tabs, surfaceId];
      }
      panels[side].active = surfaceId;
      panels[side].collapsed = false;
    },
  );
  workspace.panelPopped = vi.fn((chatId: string, side: 'left' | 'right') => {
    if (!chatId) return false;
    const surfaceId = side === 'left' ? panels.left.active : panels.right.active;
    if (!surfaceId) return false;
    const instanceKey = `chat:${chatId}`;
    return (h_state.ui?.openWindows ?? []).some(
      (record: any) =>
        record.open === true &&
        record.host === 'window' &&
        record.surface === surfaceId &&
        record.instanceKey === instanceKey,
    );
  });
  workspace.panelSurfacePopped = vi.fn((chatId: string, surfaceId: string) => {
    if (!chatId || !surfaceId) return false;
    return (h_state.ui?.openWindows ?? []).some(
      (record: any) =>
        record.open === true &&
        record.host === 'window' &&
        record.surface === surfaceId &&
        record.instanceKey === `chat:${chatId}`,
    );
  });
  workspace.flushPendingWidths = vi.fn();

  const ui = reactive({
    hydrated: true,
    windows: [] as any[],
    openWindows: [] as any[],
    markWindowOpen: vi.fn(async () => true),
    recordWindowOpen: vi.fn(async () => true),
    recordWindowClosed: vi.fn(async () => true),
  });
  h_state.ui = ui;

  const connections = reactive({
    select: vi.fn(),
    selection: null as unknown,
  });
  h_state.connections = connections;

  const session = reactive({
    supported: true,
    initialized: true,
    state: 'authenticated',
    authenticated: true,
    isAdmin: true,
    loading: false,
    error: null as unknown,
    statusError: null as unknown,
    bootFailure: null as unknown,
    workerError: null as unknown,
    needsSetup: false,
    stepUpRequired: false,
  });
  h_state.session = session;

  const health = reactive({
    isOnline: true,
    getChatHealth: vi.fn(() => 'ok'),
  });
  h_state.health = health;

  const collections = reactive({
    universes: [
      {
        id: 'u1',
        name: 'Emberfall',
        display_name: 'Emberfall',
        data: { scenarios: [{ name: 'The Long Night' }] },
      },
    ],
    loaded: { universes: true, promptbook: true, lorebooks: true, quickReplies: true },
    loading: { universes: false, promptbook: false, lorebooks: false, quickReplies: false },
    errors: { universes: null, promptbook: null, lorebooks: null, quickReplies: null },
  });
  h_state.collections = collections;
  h_state.chat = chat;
  h_state.chats = chats;
  h_state.workspace = workspace;

  return {
    PANEL_MIN_WIDTH: 224,
    PANEL_MAX_WIDTH: 640,
    useChatStore: () => chat,
    useChatsStore: () => chats,
    useChatWorkspaceStore: () => workspace,
    useUiStateStore: () => ui,
    useConnectionsStore: () => connections,
    useHealthStore: () => health,
    useCollectionsStore: () => collections,
    useSessionStore: () => session,
    resolveWorkerBootError,
  };
});

import AppTopBar from '@/components/container/AppTopBar.vue';
import { closeOverlay, overlayState } from '@/surfaces/overlay';
import ChatMainBar from '../ChatMainBar.vue';
import ChatWorkspace from '../ChatWorkspace.vue';
import SearchStrip from '../SearchStrip.vue';
import ChatView from '@/views/ChatView.vue';
import App from '@/App.vue';
import { closeCommandPalette, commandPaletteOpen } from '@/surfaces/openers';
import {
  getChatPanelDrawerSide,
  getChatPanelDrawerTrigger,
  nextDrawerSide,
  resetChatPanelDrawer,
  useChatPanelDrawer,
} from '../chat-panel-drawer';
import type { ChatSearchHit } from '@/contracts/wire.generated';
import type { ImageRow, Row, TurnVM } from '@/stores';

enableAutoUnmount(afterEach);

const INITIAL_VIEWPORT_WIDTH = window.innerWidth;

function setViewportWidth(width: number): void {
  window.innerWidth = width;
  window.dispatchEvent(new Event('resize'));
}

const TIMESTAMP = Date.parse('2026-01-01T00:00:00.000Z');

function makeRow(overrides: Partial<Row> & { id: string; position: number }): Row {
  return {
    parent: '',
    role: 'assistant',
    author: 'Aria',
    member_id: '',
    text: `Message ${overrides.id}`,
    origin: '',
    meta: { phase: 'reply' },
    turn_ordinal: 1,
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
    revision: 1,
    ...overrides,
  } as Row;
}

function makeImage(overrides: Partial<ImageRow> & { id: string; position: number }): ImageRow {
  return {
    status: 'ready',
    origin: 'scene',
    prompt: 'scene',
    anchor_turn_id: null,
    cfg: 0,
    error: '',
    focus: '',
    height: 512,
    mime: 'image/png',
    model: '',
    negative: '',
    provider: '',
    revision: 1,
    seed: 0,
    steps: 0,
    updated_at: TIMESTAMP,
    variant_of: '',
    width: 512,
    created_at: TIMESTAMP,
    ...overrides,
  } as ImageRow;
}

function makeTurn(key: string, rows: Row[], overrides: Partial<TurnVM> = {}): TurnVM {
  return {
    key,
    turnOrdinal: 1,
    boundary: null,
    rows,
    tailRows: rows,
    isTail: true,
    orphan: false,
    liveStages: [],
    variantGroups: [],
    hasLive: false,
    ...overrides,
  };
}

function makeHit(row: Row, chatId = 'c1'): ChatSearchHit {
  return { chat_id: chatId, row };
}

function errorNotice(jobId: string, message: string) {
  return {
    jobId,
    message,
    code: 'upstream',
    requestId: 'req-1',
    retryAttempt: 1,
    attemptErrors: [],
    job: {},
  };
}

// --- Resettable fakes -------------------------------------------------------

function resetFakes(): void {
  vi.clearAllMocks();
  vi.useRealTimers();
  resetChatPanelDrawer();

  const chat = h_state.chat;
  Object.assign(chat, {
    activeChatId: 'c1',
    chat: {
      id: 'c1',
      name: 'The Tavern',
      revision: 5,
      created_at: 1,
      updated_at: 2,
      settings: {
        revision: 1,
        updated_at: 1,
        values: { universe_id: 'u1', scenario: 'The Long Night' },
      },
      has_more_rows: false,
      has_more_images: false,
      synced_at: 3,
    },
    settings: {
      revision: 1,
      updated_at: 1,
      values: { universe_id: 'u1', scenario: 'The Long Night' },
    },
    loading: false,
    error: null,
    actionError: null,
    commandError: null,
    jobErrorNotice: null,
    isGenerating: false,
    activeTextJob: null,
    textJobs: [],
    composerPhase: 'idle',
    turns: [],
    rows: [],
    images: [],
    hasMoreRows: false,
    olderRowsLoading: false,
    resyncing: false,
    resyncNeeded: false,
    outOfSync: false,
    chatHealth: 'ok',
    searchQuery: '',
    searchHits: [],
    searching: false,
    searchError: null,
    contextPreview: null,
    contextLoading: false,
    contextError: null,
    party: { members: [] },
    sendSeq: 0,
  });
  chat.openChat = vi.fn(async () => ({}));
  chat.closeChat = vi.fn();
  chat.resyncChat = vi.fn(async () => null);
  chat.loadOlderRows = vi.fn(async () => []);
  chat.loadContextPreview = vi.fn(async () => null);
  chat.deleteRowsRange = vi.fn(async () => true);
  chat.branchFrom = vi.fn(async () => null);
  chat.clearError = vi.fn(() => {
    chat.error = null;
  });
  chat.stop = vi.fn(async () => ({ ok: true }));
  chat.clearActionError = vi.fn();
  chat.dismissJobError = vi.fn();
  chat.searchChat = vi.fn(async (query: string) => {
    chat.searchQuery = query.trim();
    return chat.searchHits;
  });
  chat.clearSearch = vi.fn(() => {
    chat.searchQuery = '';
    chat.searchHits = [];
    chat.searchError = null;
    chat.searching = false;
  });
  chat.variantsForTurnRow = vi.fn(() => null);
  chat.nextVariantIndex = vi.fn(() => null);
  chat.selectStageCandidate = vi.fn(async () => true);

  const chats = h_state.chats;
  chats.chats = [
    { id: 'c1', name: 'The Tavern', created_at: 1, updated_at: 10, revision: 5 },
    { id: 'c2', name: 'Second chat', created_at: 1, updated_at: 5, revision: 2 },
  ];
  chats.initialized = true;
  chats.loading = false;
  chats.error = null;
  chats.get = vi.fn((id: string) => chats.chats.find((entry: any) => entry.id === id));
  chats.init = vi.fn();
  chats.remove = vi.fn(async () => true);
  chats.clearError = vi.fn(() => {
    chats.error = null;
  });

  const workspace = h_state.workspace;
  workspace.activeChatId = 'c1';
  workspace.searchOpen = false;
  workspace.searchInitialQuery = '';
  workspace.selectionMode = false;
  workspace.selectedIds = [];
  workspace.leftPopped = false;
  workspace.rightPopped = false;
  workspace.bindChat.mockClear();
  workspace.openSearch.mockClear();
  workspace.closeSearch.mockClear();
  workspace.setSelectionMode.mockClear();
  workspace.toggleRow.mockClear();
  workspace.clearSelection.mockClear();
  workspace.exitSelection.mockClear();
  workspace.resetTransient.mockClear();
  workspace.panelsFor.mockClear();
  workspace.togglePanel.mockClear();
  workspace.setPanelActive.mockClear();
  workspace.addPanelTab.mockClear();
  workspace.closePanelTab.mockClear();
  workspace.movePanelTab.mockClear();
  workspace.setPanelWidth.mockClear();
  workspace.openPanelSurface.mockClear();
  workspace.panelPopped.mockClear();
  workspace.panelSurfacePopped.mockClear();
  workspace.flushPendingWidths.mockClear();
  h_state.openSurfaceWindow.mockClear();
  h_state.focusOrReopenSurfaceWindow.mockClear();

  const panels = h_state.panels;
  panels.left.tabs = ['chat.party'];
  panels.left.active = 'chat.party';
  panels.left.collapsed = false;
  panels.left.width = 320;
  panels.right.tabs = ['chat.context'];
  panels.right.active = 'chat.context';
  panels.right.collapsed = true;
  panels.right.width = 320;

  h_state.ui.openWindows = [];
  h_state.ui.windows = [];
  h_state.ui.hydrated = true;
  h_state.ui.markWindowOpen.mockClear();
  h_state.ui.recordWindowClosed.mockClear();
  h_state.ui.recordWindowOpen.mockClear();
  h_state.connections.select.mockClear();
  h_state.health.isOnline = true;
  h_state.session.state = 'authenticated';
  h_state.session.statusError = null;
  h_state.session.error = null;
  h_state.session.bootFailure = null;
  h_state.session.workerError = null;

  const collections = h_state.collections;
  collections.universes = [
    {
      id: 'u1',
      name: 'Emberfall',
      display_name: 'Emberfall',
      data: { scenarios: [{ name: 'The Long Night' }] },
    },
  ];
  collections.ensureLoaded = vi.fn(async () => undefined);

  h_state.route.name = 'chat';
  h_state.route.path = '/chat/c1';
  h_state.route.params = { id: 'c1' };
  h_state.route.query = {};
  h_state.push.mockClear();
  h_state.replace.mockClear();
  h_state.timeline = null;
  h_state.timelineCapability = { hasTurns: true, canPrevVariant: true, canNextVariant: true };
  h_state.viewComponent = null;
  h_state.openChatSettings.mockClear();
  h_state.openOverlay.mockClear();
}

beforeEach(() => {
  resetFakes();
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute('data-panel-region')) return new DOMRect(0, 0, 320, 500);
    return originalRect.call(this);
  });
});
afterEach(() => vi.restoreAllMocks());

// --- Mount helpers ----------------------------------------------------------

function mountInApp(component: Component, props: Record<string, unknown> = {}) {
  return mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(component, props as never) },
    attachTo: document.body,
  });
}

function mountWorkspace() {
  return mountInApp(ChatWorkspace, { chatId: 'c1' });
}

function mountMainBar() {
  return mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () => h(AppTopBar, {}, { chat: () => h(ChatMainBar) }),
    },
    attachTo: document.body,
  });
}

function mountChatView() {
  return mountInApp(ChatView);
}

function mountMainBarWithWorkspace(workspaceProps: { chatId: string }) {
  return mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () =>
        h('div', [h(ChatMainBar), h(ChatWorkspace, workspaceProps as never)]),
    },
    attachTo: document.body,
  });
}

function mountSearchStrip(props: Record<string, unknown> = {}) {
  const reactiveProps: any = reactive({ chatId: 'c1', ...props });
  const app = mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(SearchStrip, reactiveProps as never) },
    attachTo: document.body,
  });
  const strip = app.findComponent(SearchStrip);
  return { app, strip, props: reactiveProps };
}

function altKey(key: string, extra: KeyboardEventInit = {}): KeyboardEventInit {
  return { key, altKey: true, bubbles: true, cancelable: true, ...extra };
}

function dispatchKey(init: KeyboardEventInit, target: EventTarget = window): KeyboardEvent {
  const event = new KeyboardEvent('keydown', init);
  target.dispatchEvent(event);
  return event;
}

// Expose the shared row/field factories to tests below via hoisted objects.

describe('ChatView loading, error, and lifecycle', () => {
  it('binds the workspace and opens the chat immediately, then closes on unmount', async () => {
    const wrapper = mountChatView();
    await flushPromises();
    expect(h_state.workspace.bindChat).toHaveBeenCalledWith('c1');
    expect(h_state.chat.openChat).toHaveBeenCalledWith('c1');
    wrapper.unmount();
    expect(h_state.chat.closeChat).toHaveBeenCalledTimes(1);
    expect(h_state.workspace.bindChat).toHaveBeenLastCalledWith(null);
  });

  it('captures the owned chat id at setup and ignores later route param changes without remount', async () => {
    const wrapper = mountChatView();
    await flushPromises();
    expect(h_state.chat.openChat).toHaveBeenCalledWith('c1');

    h_state.workspace.bindChat.mockClear();
    h_state.chat.openChat.mockClear();
    h_state.route.path = '/chat/c2';
    h_state.route.params = { id: 'c2' };
    await nextTick();
    await flushPromises();
    expect(h_state.workspace.bindChat).not.toHaveBeenCalled();
    expect(h_state.chat.openChat).not.toHaveBeenCalled();

    // Retry/close still target the owned chat, not the mutated route.
    h_state.chat.loading = false;
    h_state.chat.chat = null;
    h_state.chat.error = { message: 'Chat not found', code: 'not_found' };
    await nextTick();
    await wrapper.find('[data-chat-retry]').trigger('click');
    await flushPromises();
    expect(h_state.chat.openChat).toHaveBeenCalledWith('c1');
    wrapper.unmount();
  });

  it('old instance unmounting after a new chat opened does not close or unbind the new chat', async () => {
    const oldInstance = mountChatView();
    await flushPromises();
    expect(h_state.chat.openChat).toHaveBeenCalledWith('c1');

    // Keyed route swap: a new ChatView mounts for c2 and becomes active.
    h_state.route.path = '/chat/c2';
    h_state.route.params = { id: 'c2' };
    h_state.chat.activeChatId = 'c2';
    const newInstance = mountChatView();
    await flushPromises();
    expect(h_state.workspace.bindChat).toHaveBeenCalledWith('c2');
    expect(h_state.chat.openChat).toHaveBeenCalledWith('c2');

    h_state.workspace.bindChat.mockClear();
    h_state.chat.closeChat.mockClear();
    oldInstance.unmount();
    expect(h_state.chat.closeChat).not.toHaveBeenCalled();
    expect(h_state.workspace.bindChat).not.toHaveBeenCalled();

    newInstance.unmount();
    expect(h_state.chat.closeChat).toHaveBeenCalledTimes(1);
    expect(h_state.workspace.bindChat).toHaveBeenCalledWith(null);
  });

  it('shows a busy loading region and hides the workspace while opening', async () => {
    h_state.chat.loading = true;
    h_state.chat.chat = null;
    h_state.chat.openChat = vi.fn(async () => null);
    const wrapper = mountChatView();
    await nextTick();
    const loading = wrapper.find('[role="status"][aria-busy="true"][aria-label="Loading chat"]');
    expect(loading.exists()).toBe(true);
    expect(loading.text()).toContain('Loading chat...');
    expect(loading.find('[data-chat-loading-timeline]').exists()).toBe(true);
    const composerSkeleton = loading.find('[data-chat-loading-composer]');
    expect(composerSkeleton.exists()).toBe(true);
    expect(composerSkeleton.find('[data-chat-loading-composer-prompt]').exists()).toBe(true);
    expect(composerSkeleton.find('[data-chat-loading-composer-footer]').exists()).toBe(true);
    expect(composerSkeleton.find('.h-20').exists()).toBe(false);
    expect(loading.find('[data-chat-loading-context]').exists()).toBe(true);
    expect(loading.find('[data-chat-loading-header]').exists()).toBe(true);
    // Single scroll owner: the loading skeleton never nests its own scroll.
    expect(loading.find('[class*="overflow-y-auto"]').exists()).toBe(false);
    expect(wrapper.find('[data-chat-workspace]').exists()).toBe(false);
  });

  it('shows an inline open error with request id, Retry, and Close chat', async () => {
    h_state.chat.loading = false;
    h_state.chat.chat = null;
    h_state.chat.error = {
      message: 'Chat not found',
      code: 'not_found',
      requestId: 'req-9',
    };
    h_state.chat.openChat = vi.fn(async () => null);
    const wrapper = mountChatView();
    await flushPromises();
    const alert = wrapper.find('[data-chat-open-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.attributes('role')).toBe('alert');
    expect(alert.text()).toContain('Could not open this chat');
    expect(alert.text()).toContain('Chat not found');
    expect(alert.text()).toContain('Request ID: req-9');
    expect(wrapper.find('[data-chat-workspace]').exists()).toBe(false);

    await alert.find('[data-chat-retry]').trigger('click');
    await flushPromises();
    expect(h_state.chat.openChat).toHaveBeenCalledTimes(2);
    await alert.find('[data-chat-error-close]').trigger('click');
    expect(h_state.push).toHaveBeenCalledWith('/');
  });

  it('resolves the initial loading skeleton to error + Retry on a worker/boot liveness error', async () => {
    h_state.chat.loading = true;
    h_state.chat.chat = null;
    h_state.chat.error = null;
    h_state.chat.openChat = vi.fn(async () => null);
    h_state.session.state = 'error';
    h_state.session.statusError = {
      message: 'Sync worker is not responding. Retry to reconnect.',
      code: 'worker_unavailable',
    };
    const wrapper = mountChatView();
    await nextTick();
    await flushPromises();

    expect(wrapper.find('[data-chat-loading]').exists()).toBe(false);
    const alert = wrapper.find('[data-chat-open-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('Chat unavailable');
    expect(alert.text()).toContain('Sync worker is not responding');
    expect(alert.text()).toContain('worker_unavailable');
    expect(wrapper.find('[data-chat-workspace]').exists()).toBe(false);

    await alert.find('[data-chat-retry]').trigger('click');
    await flushPromises();
    expect(h_state.chat.openChat).toHaveBeenCalledTimes(2);
  });
});

describe('ChatWorkspace live region announcements', () => {
  it('announces generation start and finish through a polite atomic status region', async () => {
    mountWorkspace();
    await flushPromises();
    const region = document.body.querySelector<HTMLElement>(
      '[data-chat-announcements][role="status"][aria-atomic="true"]',
    );
    expect(region).not.toBeNull();
    expect(region?.getAttribute('aria-live')).toBe('polite');
    expect(region?.textContent?.trim()).toBe('');

    h_state.chat.isGenerating = true;
    await flushPromises();
    expect(region?.textContent?.trim()).toBe('Generation started');

    h_state.chat.isGenerating = false;
    await flushPromises();
    expect(region?.textContent?.trim()).toBe('Generation finished');
  });

  it('clear-ticks identical consecutive messages so they are observed again', async () => {
    mountWorkspace();
    await flushPromises();
    const region = () =>
      document.body.querySelector<HTMLElement>('[data-chat-announcements]');

    h_state.chat.activeTextJob = { id: 'job-1', state: 'running', kind: 'reply' };
    h_state.chat.isGenerating = true;
    await flushPromises();
    expect(region()?.textContent?.trim()).toBe('Generation started');

    // Second live job announces the same text: the region clears on the
    // watcher tick before re-setting the identical message next tick.
    h_state.chat.textJobs = [
      { id: 'job-1', state: 'running', kind: 'reply' },
      { id: 'job-2', state: 'running', kind: 'reply' },
    ];
    await nextTick();
    expect(region()?.textContent?.trim()).toBe('');
    await flushPromises();
    expect(region()?.textContent?.trim()).toBe('Generation started');
  });

  it('settles same-flush commit/stop/error/finish signals with per-job precedence', async () => {
    mountWorkspace();
    await flushPromises();
    const region = () =>
      document.body.querySelector<HTMLElement>('[data-chat-announcements]');

    const startJob = async (jobId: string) => {
      h_state.chat.composerPhase = 'idle';
      h_state.chat.jobErrorNotice = null;
      h_state.chat.activeTextJob = { id: jobId, state: 'running', kind: 'reply' };
      h_state.chat.isGenerating = true;
      h_state.chat.textJobs = [
        ...h_state.chat.textJobs.map((job: any) => ({ ...job })),
        { id: jobId, state: 'running', kind: 'reply' },
      ];
      await flushPromises();
      expect(region()?.textContent?.trim()).toBe('Generation started');
    };
    const rowFor = (id: string, position: number, jobId: string, text: string) =>
      makeRow({ id, position, text, meta: { phase: 'reply', job_id: jobId } });

    // Commit + finish in one flush: committed outranks finished.
    await startJob('job-c1');
    h_state.chat.activeTextJob = null;
    h_state.chat.isGenerating = false;
    h_state.chat.textJobs = [{ id: 'job-c1', state: 'done', kind: 'reply' }];
    h_state.chat.rows = [rowFor('row-c1', 1, 'job-c1', 'Done text')];
    await flushPromises();
    expect(region()?.textContent?.trim()).toBe('Response committed');

    // Stop + cancelled + committed text in one flush: written text kept.
    await startJob('job-s1');
    h_state.chat.activeTextJob = null;
    h_state.chat.isGenerating = false;
    h_state.chat.composerPhase = 'stopping';
    h_state.chat.textJobs = [
      { id: 'job-s1', state: 'cancelled', kind: 'reply' },
      { id: 'job-c1', state: 'done', kind: 'reply' },
    ];
    h_state.chat.rows = [
      ...h_state.chat.rows,
      rowFor('row-s1', 2, 'job-s1', 'Partial reply'),
    ];
    await flushPromises();
    expect(region()?.textContent?.trim()).toBe('Generation stopped; written text kept');

    // Stop/cancelled without committed text: plain stopped.
    await startJob('job-s2');
    h_state.chat.activeTextJob = null;
    h_state.chat.isGenerating = false;
    h_state.chat.composerPhase = 'stopping';
    h_state.chat.textJobs = [
      { id: 'job-s2', state: 'cancelled', kind: 'reply' },
      { id: 'job-c1', state: 'done', kind: 'reply' },
    ];
    await flushPromises();
    expect(region()?.textContent?.trim()).toBe('Generation stopped');

    // Error + committed text + finish in one flush: error outranks all.
    await startJob('job-e1');
    h_state.chat.activeTextJob = null;
    h_state.chat.isGenerating = false;
    h_state.chat.composerPhase = 'idle';
    h_state.chat.jobErrorNotice = errorNotice('job-e1', 'Upstream timeout');
    h_state.chat.textJobs = [
      { id: 'job-e1', state: 'error', kind: 'reply', error: 'Upstream timeout' },
      { id: 'job-s2', state: 'cancelled', kind: 'reply' },
    ];
    h_state.chat.rows = [
      ...h_state.chat.rows,
      rowFor('row-e1', 3, 'job-e1', 'Failed text'),
    ];
    await flushPromises();
    expect(region()?.textContent?.trim()).toBe('Generation failed: Upstream timeout');

    // Finish only: lowest precedence.
    await startJob('job-f1');
    h_state.chat.activeTextJob = null;
    h_state.chat.isGenerating = false;
    h_state.chat.textJobs = [{ id: 'job-f1', state: 'done', kind: 'reply' }];
    await flushPromises();
    expect(region()?.textContent?.trim()).toBe('Generation finished');
  });

  it('keeps errors sticky over later committed rows and dedupes each job outcome once', async () => {
    mountWorkspace();
    await flushPromises();
    const region = () =>
      document.body.querySelector<HTMLElement>('[data-chat-announcements]');

    h_state.chat.activeTextJob = { id: 'job-e2', state: 'running', kind: 'reply' };
    h_state.chat.isGenerating = true;
    h_state.chat.textJobs = [{ id: 'job-e2', state: 'running', kind: 'reply' }];
    await flushPromises();
    expect(region()?.textContent?.trim()).toBe('Generation started');

    h_state.chat.activeTextJob = null;
    h_state.chat.isGenerating = false;
    h_state.chat.jobErrorNotice = errorNotice('job-e2', 'Upstream timeout');
    h_state.chat.textJobs = [{ id: 'job-e2', state: 'error', kind: 'reply', error: 'Upstream timeout' }];
    await flushPromises();
    expect(region()?.textContent?.trim()).toBe('Generation failed: Upstream timeout');

    // A later committed row for the same job must not overwrite the failure.
    h_state.chat.rows = [
      makeRow({
        id: 'row-e2',
        position: 1,
        text: 'Late partial',
        meta: { phase: 'reply', job_id: 'job-e2' },
      }),
    ];
    await flushPromises();
    expect(region()?.textContent?.trim()).toBe('Generation failed: Upstream timeout');

    // Same job id notice changes never re-announce.
    h_state.chat.jobErrorNotice = errorNotice('job-e2', 'Duplicate notice');
    await flushPromises();
    expect(region()?.textContent?.trim()).toBe('Generation failed: Upstream timeout');
  });

  it('allows transient start/stopping pre-outcome without consuming the outcome', async () => {
    mountWorkspace();
    await flushPromises();
    const region = () =>
      document.body.querySelector<HTMLElement>('[data-chat-announcements]');

    h_state.chat.activeTextJob = { id: 'job-t1', state: 'running', kind: 'reply' };
    h_state.chat.isGenerating = true;
    h_state.chat.textJobs = [{ id: 'job-t1', state: 'running', kind: 'reply' }];
    await flushPromises();
    expect(region()?.textContent?.trim()).toBe('Generation started');

    h_state.chat.composerPhase = 'stopping';
    await flushPromises();
    expect(region()?.textContent?.trim()).toBe('Stopping generation');

    // Outcome still announces after transient messages were shown.
    h_state.chat.composerPhase = 'idle';
    h_state.chat.activeTextJob = null;
    h_state.chat.isGenerating = false;
    h_state.chat.textJobs = [{ id: 'job-t1', state: 'cancelled', kind: 'reply' }];
    h_state.chat.rows = [
      makeRow({
        id: 'row-t1',
        position: 1,
        text: 'Partial reply',
        meta: { phase: 'reply', job_id: 'job-t1' },
      }),
    ];
    await flushPromises();
    expect(region()?.textContent?.trim()).toBe('Generation stopped; written text kept');
  });

  it('settles jobs independently while another generation remains active', async () => {
    mountWorkspace();
    await flushPromises();
    const region = () =>
      document.body.querySelector<HTMLElement>('[data-chat-announcements]');

    h_state.chat.activeTextJob = { id: 'job-a', state: 'running', kind: 'reply' };
    h_state.chat.isGenerating = true;
    h_state.chat.textJobs = [{ id: 'job-a', state: 'running', kind: 'reply' }];
    await flushPromises();
    expect(region()?.textContent?.trim()).toBe('Generation started');

    // Second job starts and commits while job-a is still generating.
    h_state.chat.textJobs = [
      { id: 'job-a', state: 'running', kind: 'reply' },
      { id: 'job-b', state: 'running', kind: 'reply' },
    ];
    await flushPromises();
    expect(region()?.textContent?.trim()).toBe('Generation started');

    h_state.chat.rows = [
      makeRow({
        id: 'row-b1',
        position: 1,
        text: 'B committed',
        meta: { phase: 'reply', job_id: 'job-b' },
      }),
    ];
    await flushPromises();
    expect(region()?.textContent?.trim()).toBe('Response committed');

    // Another job's error is announced while job-a is still active.
    h_state.chat.jobErrorNotice = errorNotice('job-err', 'Rate limited');
    await flushPromises();
    expect(region()?.textContent?.trim()).toBe('Generation failed: Rate limited');

    // job-a settles later with a stop request and kept text.
    h_state.chat.composerPhase = 'stopping';
    await flushPromises();
    expect(region()?.textContent?.trim()).toBe('Stopping generation');
    h_state.chat.activeTextJob = null;
    h_state.chat.isGenerating = false;
    h_state.chat.composerPhase = 'idle';
    h_state.chat.textJobs = [
      { id: 'job-a', state: 'cancelled', kind: 'reply' },
      { id: 'job-b', state: 'done', kind: 'reply' },
    ];
    h_state.chat.rows = [
      ...h_state.chat.rows,
      makeRow({
        id: 'row-a1',
        position: 2,
        text: 'A partial',
        meta: { phase: 'reply', job_id: 'job-a' },
      }),
    ];
    await flushPromises();
    expect(region()?.textContent?.trim()).toBe('Generation stopped; written text kept');

    // Duplicate updates for already-settled jobs never re-announce.
    h_state.chat.rows = [
      ...h_state.chat.rows,
      makeRow({
        id: 'row-b2',
        position: 3,
        text: 'B second row',
        meta: { phase: 'party', job_id: 'job-b' },
      }),
    ];
    await flushPromises();
    expect(region()?.textContent?.trim()).toBe('Generation stopped; written text kept');
  });

  it('announces start once per active text job id and resets on chat switch', async () => {
    mountWorkspace();
    await flushPromises();
    const region = () =>
      document.body.querySelector<HTMLElement>('[data-chat-announcements]');

    h_state.chat.activeTextJob = { id: 'job-9', state: 'running', kind: 'reply' };
    h_state.chat.isGenerating = true;
    h_state.chat.textJobs = [{ id: 'job-9', state: 'running', kind: 'reply' }];
    await flushPromises();
    expect(region()?.textContent?.trim()).toBe('Generation started');

    // Same job id echoing a new object does not re-announce (no clear tick).
    h_state.chat.activeTextJob = { id: 'job-9', state: 'running', kind: 'reply' };
    await nextTick();
    expect(region()?.textContent?.trim()).toBe('Generation started');

    h_state.chat.activeChatId = 'c2';
    await flushPromises();
    expect(region()?.textContent?.trim()).toBe('');
  });
});

describe('ChatWorkspace context bar and status pill', () => {
  it('loads the context preview, shows truthful usage, and opens chat.context on click', async () => {
    mountWorkspace();
    await flushPromises();
    expect(h_state.chat.loadContextPreview).toHaveBeenCalledWith('c1');
    const bar = document.body.querySelector('[data-chat-context-bar]');
    expect(bar?.getAttribute('role')).toBe('group');
    expect(bar?.getAttribute('aria-label')).toBe('Chat context');
    expect(document.body.querySelector('[data-branch-label]')).toBeNull();

    h_state.chat.contextPreview = {
      chat_id: 'c1',
      token_estimate: 120,
      budget: { mcw: 8192, available: 8072 },
    };
    await nextTick();
    const usage = document.body.querySelector<HTMLButtonElement>('[data-context-usage]');
    expect(usage?.textContent).toContain('Context: ~120 / 8192 tokens');
    usage?.click();
    await nextTick();
    expect(h_state.workspace.openPanelSurface).toHaveBeenCalledWith('c1', 'chat.context');
  });

  it('shows a loading skeleton, an unavailable error with retry, and never fabricates numbers', async () => {
    h_state.chat.contextLoading = true;
    mountWorkspace();
    await nextTick();
    expect(document.body.querySelector('[data-context-skeleton]')).not.toBeNull();
    expect(document.body.querySelector('[data-context-usage]')).toBeNull();

    h_state.chat.contextLoading = false;
    h_state.chat.contextError = {
      message: 'Context unavailable',
      code: 'internal',
      requestId: 'req-c',
    };
    await nextTick();
    const usage = document.body.querySelector<HTMLButtonElement>('[data-context-usage]');
    expect(usage?.textContent).toContain('Context unavailable');
    expect(usage?.textContent).not.toContain('~');
    const retry = document.body.querySelector<HTMLButtonElement>('[data-context-retry]');
    expect(retry).not.toBeNull();
    const before = (h_state.chat.loadContextPreview as ReturnType<typeof vi.fn>).mock.calls.length;
    retry?.click();
    await nextTick();
    expect(
      (h_state.chat.loadContextPreview as ReturnType<typeof vi.fn>).mock.calls.length,
    ).toBe(before + 1);
  });

  it('renders exactly one read-only status pill across generating/stopping/queued/sync states', async () => {
    mountWorkspace();
    await flushPromises();
    const pill = () => document.body.querySelector<HTMLElement>('[data-chat-status]');
    expect(document.body.querySelectorAll('[data-chat-status]').length).toBe(1);
    expect(pill()?.getAttribute('data-status')).toBe('synced');
    expect(pill()?.textContent).toContain('Synced');
    expect(pill()?.getAttribute('aria-label')).toBe('Chat status: Synced');

    h_state.chat.isGenerating = true;
    await nextTick();
    expect(pill()?.getAttribute('data-status')).toBe('generating');
    expect(pill()?.textContent).toContain('Generating');

    h_state.chat.composerPhase = 'stopping';
    await nextTick();
    expect(pill()?.getAttribute('data-status')).toBe('stopping');
    expect(pill()?.textContent).toContain('Stopping');

    h_state.chat.composerPhase = 'stop_and_send_pending';
    await nextTick();
    expect(pill()?.getAttribute('data-status')).toBe('queued');
    expect(pill()?.textContent).toContain('Queued');

    h_state.chat.composerPhase = 'idle';
    h_state.chat.isGenerating = false;
    h_state.chat.resyncing = true;
    await nextTick();
    expect(pill()?.getAttribute('data-status')).toBe('refreshing');

    h_state.chat.resyncing = false;
    h_state.chat.outOfSync = true;
    await nextTick();
    expect(pill()?.getAttribute('data-status')).toBe('out_of_sync');

    h_state.chat.outOfSync = false;
    h_state.chat.chatHealth = 'stale';
    await nextTick();
    expect(pill()?.getAttribute('data-status')).toBe('stale');

    h_state.chat.chatHealth = 'offline';
    await nextTick();
    expect(pill()?.getAttribute('data-status')).toBe('offline');

    h_state.chat.chatHealth = 'ok';
    h_state.health.isOnline = false;
    await nextTick();
    expect(pill()?.getAttribute('data-status')).toBe('offline');
    expect(document.body.querySelectorAll('[data-chat-status]').length).toBe(1);
  });
});

describe('ChatWorkspace history header, search replacement, and stale banner', () => {
  it('shows truthful turns count, wires Browse/Search replacement, Jump, and Older', async () => {
    const row1 = makeRow({ id: 'row-1', position: 1 });
    const row2 = makeRow({ id: 'row-2', position: 2 });
    h_state.chat.rows = [row1, row2];
    h_state.chat.turns = [makeTurn('turn-1', [row1], { isTail: false }), makeTurn('turn-2', [row2])];
    h_state.chat.hasMoreRows = true;
    const wrapper = mountWorkspace();
    await flushPromises();

    const header = wrapper.find('[data-chat-history-header]');
    expect(header.exists()).toBe(true);
    expect(header.text()).toContain('Chat History');
    expect(header.find('[data-turns-count]').text()).toBe('2 turns+');
    expect(wrapper.find('[data-header-actions]').exists()).toBe(true);
    expect(wrapper.find('[data-selection-bar]').exists()).toBe(false);

    await header.find('[data-header-jump]').trigger('click');
    expect(h_state.timeline.jumpToLatest).toHaveBeenCalledTimes(1);
    await header.find('[data-header-older]').trigger('click');
    expect(h_state.timeline.loadOlder).toHaveBeenCalledTimes(1);

    await header.find('[data-header-browse]').trigger('click');
    expect(h_state.workspace.openSearch).toHaveBeenCalledWith('c1');
    await nextTick();
    expect(wrapper.find('[data-search-strip]').exists()).toBe(true);
    expect(wrapper.find('[data-chat-context-bar]').exists()).toBe(false);

    await wrapper.find('[data-search-close]').trigger('click');
    expect(h_state.workspace.closeSearch).toHaveBeenCalled();
    await nextTick();
    expect(wrapper.find('[data-search-strip]').exists()).toBe(false);
    expect(wrapper.find('[data-chat-context-bar]').exists()).toBe(true);
  });

  it('singularizes the turns count and disables Older/Jump when unavailable', async () => {
    const row = makeRow({ id: 'row-1', position: 1 });
    h_state.chat.rows = [row];
    h_state.chat.turns = [makeTurn('turn-1', [row])];
    h_state.chat.hasMoreRows = false;
    const wrapper = mountWorkspace();
    await flushPromises();
    expect(wrapper.find('[data-turns-count]').text()).toBe('1 turn');
    const older = wrapper.find<HTMLButtonElement>('[data-header-older]');
    expect(older.element.disabled).toBe(true);
    expect(wrapper.find<HTMLButtonElement>('[data-header-jump]').element.disabled).toBe(false);

    h_state.chat.turns = [];
    await nextTick();
    expect(wrapper.find('[data-turns-count]').text()).toBe('0 turns');
    expect(wrapper.find<HTMLButtonElement>('[data-header-jump]').element.disabled).toBe(true);

    // A synthetic live-only turn is not a loaded canonical turn.
    h_state.chat.turns = [makeTurn('live', [], { isTail: true, hasLive: true })];
    await nextTick();
    expect(wrapper.find('[data-turns-count]').text()).toBe('0 turns');
    expect(wrapper.find<HTMLButtonElement>('[data-header-jump]').element.disabled).toBe(true);
  });

  it('shows a stale banner with precedence messages and Refresh -> resyncChat', async () => {
    const wrapper = mountWorkspace();
    await flushPromises();
    expect(wrapper.find('[data-stale-banner]').exists()).toBe(false);

    h_state.chat.outOfSync = true;
    h_state.chat.error = {
      message: 'Refresh failed',
      code: 'internal',
      requestId: 'req-r',
    };
    await nextTick();
    const banner = wrapper.find('[data-stale-banner]');
    expect(banner.exists()).toBe(true);
    expect(banner.attributes('role')).toBe('status');
    expect(banner.attributes('aria-live')).toBe('polite');
    expect(banner.attributes('aria-label')).toBe('Chat sync status');
    expect(banner.text()).toContain('This chat may be out of sync with the server.');
    expect(banner.text()).toContain('Refresh failed');
    expect(banner.text()).toContain('Request ID: req-r');
    await banner.find('[data-stale-refresh]').trigger('click');
    expect(h_state.chat.resyncChat).toHaveBeenCalledTimes(1);

    h_state.chat.resyncing = true;
    await nextTick();
    expect(banner.text()).toContain('Refreshing this chat from the server...');
    expect(wrapper.find<HTMLButtonElement>('[data-stale-refresh]').element.disabled).toBe(true);

    Object.assign(h_state.chat, {
      resyncing: false,
      outOfSync: false,
      resyncNeeded: false,
      chatHealth: 'offline',
      error: null,
    });
    await nextTick();
    expect(banner.text()).toContain('Connection lost. This chat may be out of date.');

    h_state.chat.chatHealth = 'stale';
    await nextTick();
    expect(banner.text()).toContain('This chat may be out of sync.');
  });
});

describe('ChatWorkspace selection toolbar and delete confirm', () => {
  it('replaces header actions with selection controls and enables delete with a selection', async () => {
    h_state.chat.rows = [
      makeRow({ id: 'row-1', position: 1 }),
      makeRow({ id: 'row-2', position: 2 }),
    ];
    h_state.workspace.selectionMode = true;
    const wrapper = mountWorkspace();
    await flushPromises();

    expect(wrapper.find('[data-header-actions]').exists()).toBe(false);
    const bar = wrapper.find('[data-selection-bar]');
    expect(bar.exists()).toBe(true);
    expect(bar.attributes('role')).toBe('toolbar');
    expect(bar.attributes('aria-label')).toBe('Selection actions');
    const count = wrapper.find('[data-selection-count]');
    expect(count.attributes('role')).toBe('status');
    expect(count.attributes('aria-live')).toBe('polite');
    expect(count.text()).toBe('0 selected');
    expect(wrapper.find<HTMLButtonElement>('[data-selection-delete]').element.disabled).toBe(true);
    expect(wrapper.find<HTMLButtonElement>('[data-selection-clear]').element.disabled).toBe(true);

    h_state.workspace.selectedIds = ['row-1'];
    await nextTick();
    expect(count.text()).toBe('1 selected');
    expect(wrapper.find<HTMLButtonElement>('[data-selection-delete]').element.disabled).toBe(false);
    expect(wrapper.find<HTMLButtonElement>('[data-selection-clear]').element.disabled).toBe(false);

    h_state.chat.isGenerating = true;
    await nextTick();
    expect(wrapper.find<HTMLButtonElement>('[data-selection-delete]').element.disabled).toBe(true);

    h_state.chat.isGenerating = false;
    await wrapper.find('[data-selection-clear]').trigger('click');
    expect(h_state.workspace.clearSelection).toHaveBeenCalled();
    await wrapper.find('[data-selection-exit]').trigger('click');
    expect(h_state.workspace.exitSelection).toHaveBeenCalled();
  });

  it('confirms a selection delete with live counts and calls deleteRowsRange with ordered ids', async () => {
    const row1 = makeRow({ id: 'row-1', position: 1 });
    const row2 = makeRow({ id: 'row-2', position: 2 });
    h_state.chat.rows = [row2, row1];
    h_state.chat.images = [makeImage({ id: 'img-1', position: 1, anchor_turn_id: 'row-1' })];
    h_state.workspace.selectionMode = true;
    h_state.workspace.selectedIds = ['row-2', 'row-1'];
    const wrapper = mountWorkspace();
    await flushPromises();

    await wrapper.find('[data-selection-delete]').trigger('click');
    await nextTick();
    await nextTick();
    const dialog = document.body.querySelector('[role="dialog"][data-state="open"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain(
      'Delete 2 selected message(s) (contiguous range of 2 row(s)) and 1 image(s)? This cannot be undone.',
    );
    const confirm = document.body.querySelector<HTMLButtonElement>('[data-confirm-dialog-confirm]');
    confirm?.click();
    await flushPromises();
    expect(h_state.chat.deleteRowsRange).toHaveBeenCalledWith(['row-1', 'row-2']);
    expect(h_state.workspace.clearSelection).toHaveBeenCalled();
    expect(document.body.querySelector('[role="dialog"][data-state="open"]')).toBeNull();
  });

  it('keeps the confirm dialog open with an inline error when the delete fails', async () => {
    const row1 = makeRow({ id: 'row-1', position: 1 });
    h_state.chat.rows = [row1];
    h_state.chat.deleteRowsRange = vi.fn(async () => {
      h_state.chat.error = {
        message: 'Range delete failed',
        code: 'internal',
        requestId: 'req-d',
      };
      return false;
    });
    h_state.workspace.selectionMode = true;
    h_state.workspace.selectedIds = ['row-1'];
    const wrapper = mountWorkspace();
    await flushPromises();

    await wrapper.find('[data-selection-delete]').trigger('click');
    await nextTick();
    await nextTick();
    const confirm = document.body.querySelector<HTMLButtonElement>('[data-confirm-dialog-confirm]');
    confirm?.click();
    await flushPromises();

    const alert = document.body.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Range delete failed');
    expect(alert?.textContent).toContain('Request ID: req-d');
    expect(h_state.chat.clearError).toHaveBeenCalled();
    expect(h_state.workspace.clearSelection).not.toHaveBeenCalled();
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it('wires timeline selection events through workspace.toggleRow and composer events', async () => {
    const row1 = makeRow({ id: 'row-1', position: 1 });
    const row2 = makeRow({ id: 'row-2', position: 2 });
    h_state.chat.rows = [row1, row2];
    h_state.workspace.selectionMode = true;
    const wrapper = mountWorkspace();
    await flushPromises();
    const timeline = wrapper.findComponent({ name: 'ChatTimeline' });
    expect(timeline.props('selectionMode')).toBe(true);
    timeline.vm.$emit('toggle-select', 'row-2');
    await nextTick();
    expect(h_state.workspace.toggleRow).toHaveBeenCalledWith('row-2');
    expect(h_state.workspace.selectedIds).toEqual(['row-2']);
    expect(
      (wrapper.findComponent({ name: 'ChatTimeline' }).props('selectedIds') as string[]),
    ).toEqual(['row-2']);

    const composer = wrapper.findComponent({ name: 'ChatComposer' });
    expect(composer.props('selectionMode')).toBe(true);
    composer.vm.$emit('update:selectionMode', false);
    await nextTick();
    expect(h_state.workspace.setSelectionMode).toHaveBeenCalledWith(false);
    expect(wrapper.findComponent({ name: 'ChatComposer' }).props('selectionMode')).toBe(false);

    composer.vm.$emit('open-search', 'needle');
    await nextTick();
    expect(h_state.workspace.openSearch).toHaveBeenCalledWith('c1', 'needle');
    expect(wrapper.findComponent(SearchStrip).props('initialQuery')).toBe('needle');
  });
});

describe('ChatWorkspace panels', () => {
  it('wires symmetric panel regions: scroll-owning flow bodies, add picker, active tab, collapse, width', async () => {
    const panels = h_state.panels;
    const wrapper = mountWorkspace();
    await flushPromises();
    const leftRegion = () => wrapper.find('[data-panel-region][data-side="left"]');
    const rightRegion = wrapper.find('[data-panel-region][data-side="right"]');
    expect(leftRegion().exists()).toBe(true);
    expect(leftRegion().attributes('data-collapsed')).toBe('false');
    expect(rightRegion.attributes('data-collapsed')).toBe('true');
    expect(leftRegion().find('[data-container-header] h2').text()).toBe('Party');

    // Panel body owns the single scroll; surface hosts use content flow (no
    // clipped fixed-height wrapper) so tall surfaces and sticky footers remain
    // reachable.
    const leftBody = leftRegion().find('[data-panel-body="left"]');
    expect(leftBody.exists()).toBe(true);
    expect(leftBody.classes()).toContain('overflow-y-auto');
    expect(leftBody.classes()).toContain('flex-1');
    expect(leftBody.classes()).toContain('min-h-0');
    expect(leftBody.classes()).toContain('flex-col');
    expect(leftRegion().find('[data-panel-body-region]').classes()).toContain('overflow-hidden');
    await vi.waitFor(() => {
      expect(leftBody.find('[data-surface-stub]').attributes('data-surface-flow')).toBe('content');
    });
    expect(leftBody.find('[class*="overflow-y-auto"]').exists()).toBe(false);

    // Per-side tabs: left holds only Party; right holds only Context (collapsed).
    expect(leftRegion().findAll('[data-panel-tab-id]')).toHaveLength(1);
    expect(wrapper.find('[data-panel-region][data-side="right"] [data-container-header]').exists()).toBe(false);

    // Compact panel header: Add lives in the More tabs menu and lists panel
    // surfaces not placed on either side -> addPanelTab.
    expect(leftRegion().find('[data-panel-add-tab]').exists()).toBe(false);
    const loreOption = leftRegion().find('[data-menu-item="Add Lore"]');
    expect(loreOption.exists()).toBe(true);
    await loreOption.trigger('click');
    expect(h_state.workspace.addPanelTab).toHaveBeenCalledWith('c1', 'left', 'chat.lore');
    await nextTick();
    expect(leftRegion().find('[data-container-header] h2').text()).toBe('Lore');
    expect(leftRegion().findAll('[data-panel-tab-id]')).toHaveLength(2);

    // Clicking the Party tab button activates it.
    await leftRegion().find('[data-panel-tab-id="chat.party"] [aria-pressed]').trigger('click');
    expect(h_state.workspace.setPanelActive).toHaveBeenCalledWith('c1', 'left', 'chat.party');
    await nextTick();
    expect(leftRegion().find('[data-container-header] h2').text()).toBe('Party');

    // Collapse and width events.
    await leftRegion().find('button[aria-label="Collapse panel"]').trigger('click');
    expect(h_state.workspace.togglePanel).toHaveBeenCalledWith('c1', 'left');
    await nextTick();
    expect(leftRegion().attributes('data-collapsed')).toBe('true');

    panels.left.collapsed = false;
    await nextTick();
    wrapper.findComponent({ name: 'SplitPaneLayout' }).vm.$emit('resize', { index: 0, widths: [360, 0, 320] });
    expect(h_state.workspace.setPanelWidth).toHaveBeenCalledWith('c1', 'left', 360);

    // Re-expand for the remaining assertions.
    panels.left.collapsed = false;
    panels.left.active = 'chat.party';
    await nextTick();
    expect(leftRegion().find('[data-container-header] h2').text()).toBe('Party');
  });

  it('routes tab context menu close/move emits to store actions', async () => {
    const panels = h_state.panels;
    panels.left.tabs = ['chat.party', 'chat.lore'];
    panels.left.active = 'chat.party';
    const wrapper = mountWorkspace();
    await flushPromises();
    const leftRegion = () => wrapper.find('[data-panel-region][data-side="left"]');

    await leftRegion()
      .find('[data-menu-group="Lore"] [data-menu-item="Close"]')
      .trigger('click');
    expect(h_state.workspace.closePanelTab).toHaveBeenCalledWith('c1', 'left', 'chat.lore');
    await nextTick();
    expect(leftRegion().find('[data-panel-tab-id="chat.lore"]').exists()).toBe(false);

    const moved = leftRegion().find('[data-surface-id="chat.party"]').element;
    await leftRegion()
      .find('[data-menu-group="Party"] [data-menu-item="Move to other side"]')
      .trigger('click');
    expect(h_state.workspace.movePanelTab).toHaveBeenCalledWith('c1', 'left', 'chat.party');
    await nextTick();
    expect(wrapper.find('[data-panel-region][data-side="right"] [data-panel-tab-id="chat.party"]').exists()).toBe(true);
    expect(wrapper.find('[data-panel-body="right"] [data-surface-id="chat.party"]').element).toBe(moved);
    expect(moved.getAttribute('data-footer-side')).toBe('right');
  });

  it('proxies popout to the window opener, derives popped from ui.windows records, and keeps header/tabs usable while Focus reopens and Dock tombstones with dock intent', async () => {
    const panels = h_state.panels;
    panels.left.tabs = ['chat.party', 'chat.lore'];
    panels.left.active = 'chat.party';
    const wrapper = mountWorkspace();
    await flushPromises();
    const leftRegion = () => wrapper.find('[data-panel-region][data-side="left"]');

    await leftRegion().find('[data-menu-item="Pop out"]').trigger('click');
    expect(h_state.openSurfaceWindow).toHaveBeenCalledWith('chat.party', {
      surfaceId: 'chat.party',
      chatId: 'c1',
    });

    // Popped state is derived from the open ui.windows record, not direct flags.
    h_state.ui.openWindows = [
      { surface: 'chat.party', instanceKey: 'chat:c1', host: 'window', open: true },
    ];
    await nextTick();
    const popped = wrapper.find('[data-panel-region][data-side="left"][data-popped="true"]');
    expect(popped.exists()).toBe(true);
    // Header, tabs, and actions remain visible while popped.
    expect(popped.find('[data-container-header]').exists()).toBe(true);
    expect(popped.find('[data-container-header] h2').text()).toBe('Party');
    expect(popped.find('[data-panel-tab-id="chat.party"] [aria-pressed]').exists()).toBe(true);
    expect(popped.find('[data-panel-tab-id="chat.lore"]').exists()).toBe(true);
    expect(popped.find('[data-panel-popped]').text()).toContain('Popped out');
    const body = popped.find('[data-panel-body-region]');
    expect(body.attributes('hidden')).toBeDefined();
    expect(body.attributes('aria-hidden')).toBe('true');
    expect(body.attributes('inert')).toBeDefined();
    // Tab bodies stay mounted (hidden) while the placeholder is shown.
    await vi.waitFor(() => {
      expect(wrapper.find('[data-panel-body="left"] [data-surface-stub]').exists()).toBe(true);
    });

    // Focus focuses/reopens the tracked popup from its record; never tombstones.
    await popped.find('[data-panel-focus]').trigger('click');
    await flushPromises();
    expect(h_state.focusOrReopenSurfaceWindow).toHaveBeenCalledWith('chat.party', 'chat:c1');
    expect(h_state.ui.recordWindowClosed).not.toHaveBeenCalled();

    // Dock writes one dock-intent tombstone and activates the panel tab in main.
    await popped.find('[data-panel-dock]').trigger('click');
    await flushPromises();
    expect(h_state.ui.recordWindowClosed).toHaveBeenCalledTimes(1);
    expect(h_state.ui.recordWindowClosed).toHaveBeenCalledWith('chat.party', 'chat:c1', 'dock');
    expect(h_state.workspace.openPanelSurface).toHaveBeenCalledWith('c1', 'chat.party');

    // Switching to the other (not popped) tab restores its normal body.
    await popped.find('[data-panel-tab-id="chat.lore"] [aria-pressed]').trigger('click');
    expect(h_state.workspace.setPanelActive).toHaveBeenCalledWith('c1', 'left', 'chat.lore');
    await nextTick();
    expect(leftRegion().attributes('data-popped')).toBe('false');
    expect(leftRegion().find('[data-panel-popped]').exists()).toBe(false);
    expect(leftRegion().find('[data-panel-body-region]').attributes('hidden')).toBeUndefined();
  });

  it('preserves lazily mounted tab bodies across tab switch, collapse, popout and dock, pruning closed tabs', async () => {
    const panels = h_state.panels;
    panels.left.tabs = ['chat.party', 'chat.lore'];
    panels.left.active = 'chat.party';
    panels.left.collapsed = false;
    const wrapper = mountWorkspace();
    await flushPromises();
    const leftBody = () => wrapper.find('[data-panel-body="left"]');

    // Only the activated tab is visited/mounted lazily.
    await vi.waitFor(() => {
      expect(leftBody().findAll('[data-surface-stub]')).toHaveLength(1);
    });
    expect(leftBody().find('[data-surface-id="chat.party"]').exists()).toBe(true);
    expect(leftBody().find('[data-surface-id="chat.lore"]').exists()).toBe(false);

    const partyEl = leftBody().find('[data-surface-id="chat.party"]').element as HTMLElement;

    // Tab switch mounts the newly visited tab, keeps the old one hidden.
    panels.left.active = 'chat.lore';
    await nextTick();
    await vi.waitFor(() => {
      expect(leftBody().find('[data-surface-id="chat.lore"]').exists()).toBe(true);
    });
    await nextTick();
    expect(leftBody().findAll('[data-surface-stub]')).toHaveLength(2);
    expect(leftBody().find('[data-surface-id="chat.party"]').element).toBe(partyEl);
    expect((partyEl as HTMLElement).style.display).toBe('none');
    const loreEl = leftBody().find('[data-surface-id="chat.lore"]').element as HTMLElement;
    expect((loreEl as HTMLElement).style.display).not.toBe('none');

    // Collapse keeps every visited body mounted in a hidden/inert wrapper.
    panels.left.collapsed = true;
    await nextTick();
    expect(leftBody().findAll('[data-surface-stub]')).toHaveLength(2);
    const bodyRegion = wrapper.find('[data-panel-body-region]');
    expect(bodyRegion.attributes('hidden')).toBeDefined();
    expect(bodyRegion.attributes('aria-hidden')).toBe('true');
    expect(leftBody().find('[data-surface-id="chat.party"]').element).toBe(partyEl);

    // Popout placeholder keeps bodies mounted hidden; removing the open window
    // record (dock/close tombstone) restores the prior host state.
    panels.left.collapsed = false;
    h_state.ui.openWindows = [
      { surface: 'chat.lore', instanceKey: 'chat:c1', host: 'window', open: true },
    ];
    await nextTick();
    expect(wrapper.find('[data-panel-region][data-side="left"][data-popped="true"]').exists()).toBe(true);
    expect(leftBody().findAll('[data-surface-stub]')).toHaveLength(2);
    h_state.ui.openWindows = [];
    await nextTick();
    expect(leftBody().find('[data-surface-id="chat.party"]').element).toBe(partyEl);
    expect(leftBody().find('[data-surface-id="chat.lore"]').element).toBe(loreEl);
    expect((loreEl as HTMLElement).style.display).not.toBe('none');
    expect((partyEl as HTMLElement).style.display).toBe('none');

    // Closing a tab prunes its visited body.
    await wrapper
      .find('[data-panel-region][data-side="left"] [data-menu-group="Party"] [data-menu-item="Close"]')
      .trigger('click');
    expect(h_state.workspace.closePanelTab).toHaveBeenCalledWith('c1', 'left', 'chat.party');
    await nextTick();
    expect(leftBody().findAll('[data-surface-stub]')).toHaveLength(1);
    expect(leftBody().find('[data-surface-id="chat.party"]').exists()).toBe(false);
    expect(leftBody().find('[data-surface-id="chat.lore"]').exists()).toBe(true);
  });
});

describe('ChatWorkspace responsive drawers below md', () => {
  afterEach(() => {
    setViewportWidth(INITIAL_VIEWPORT_WIDTH);
  });

  it('toggles single-active drawer state purely in memory', () => {
    expect(nextDrawerSide(null, 'left')).toBe('left');
    expect(nextDrawerSide('left', 'left')).toBeNull();
    expect(nextDrawerSide('left', 'right')).toBe('right');
    expect(nextDrawerSide('right', 'right')).toBeNull();
  });

  it('shows a single visible Close control in a narrow drawer when the active tab is popped', async () => {
    setViewportWidth(375);
    h_state.ui.openWindows = [
      { surface: 'chat.party', instanceKey: 'chat:c1', host: 'window', open: true },
    ];
    mountMainBarWithWorkspace({ chatId: 'c1' });
    await flushPromises();
    document.body.querySelector<HTMLButtonElement>('[data-toggle-left-panel]')?.click();
    await nextTick();
    await flushPromises();

    const openDialog = () =>
      document.body.querySelector<HTMLElement>('[role="dialog"][data-state="open"]');
    const leftDrawer = openDialog();
    expect(leftDrawer).not.toBeNull();
    const drawerRegion = leftDrawer!.querySelector<HTMLElement>(
      '[data-panel-region][data-side="left"]',
    );
    expect(drawerRegion).not.toBeNull();
    // Header, tabs, and actions remain visible even when the active tab is popped.
    const header = drawerRegion!.querySelector<HTMLElement>('[data-container-header]');
    expect(header).not.toBeNull();
    expect(header!.querySelector('[data-container-title]')?.textContent).toBe('Party');
    expect(header!.querySelector('[data-panel-tab-id="chat.party"]')).not.toBeNull();
    const poppedTile = drawerRegion!.querySelector<HTMLElement>('[data-panel-popped]');
    expect(poppedTile).not.toBeNull();
    expect(poppedTile!.textContent).toContain('Popped out');
    expect(poppedTile!.querySelector('[data-panel-focus]')).not.toBeNull();
    expect(poppedTile!.querySelector('[data-panel-dock]')).not.toBeNull();
    expect(poppedTile!.querySelector('[data-panel-close]')).toBeNull();
    const closeControls = drawerRegion!.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Close panel"]',
    );
    expect(closeControls).toHaveLength(1);
    expect(header!.contains(closeControls[0]!)).toBe(true);
    const bodyRegion = drawerRegion!.querySelector<HTMLElement>('[data-panel-body-region]');
    expect(bodyRegion!.hasAttribute('hidden')).toBe(true);
    expect(bodyRegion!.getAttribute('aria-hidden')).toBe('true');

    closeControls[0]!.click();
    await nextTick();
    expect(openDialog()).toBeNull();
    expect(getChatPanelDrawerSide()).toBeNull();
    expect(h_state.workspace.togglePanel).not.toHaveBeenCalled();
  });

  it('opens vendor slideover drawers from Main Bar toggles without mutating persisted panel layout', async () => {
    setViewportWidth(375);
    mountMainBarWithWorkspace({ chatId: 'c1' });
    await flushPromises();

    // Narrow mode removes inline PanelRegions; drawers live in vendor slideovers.
    expect(document.body.querySelectorAll('[data-chat-workspace] [data-split-pane-layout] [data-panel-region]')).toHaveLength(0);

    const leftToggle = () =>
      document.body.querySelector<HTMLButtonElement>('[data-toggle-left-panel]');
    const rightToggle = () =>
      document.body.querySelector<HTMLButtonElement>('[data-toggle-right-panel]');
    // Persisted left panel is expanded, but the narrow drawer starts closed.
    expect(leftToggle()?.getAttribute('aria-label')).toBe('Show left panel');
    expect(leftToggle()?.getAttribute('aria-pressed')).toBe('false');
    expect(rightToggle()?.getAttribute('aria-label')).toBe('Show right panel');

    leftToggle()?.click();
    await nextTick();
    await flushPromises();

    expect(h_state.workspace.togglePanel).not.toHaveBeenCalled();
    expect(h_state.panels.left.collapsed).toBe(false);
    expect(getChatPanelDrawerSide()).toBe('left');
    expect(leftToggle()?.getAttribute('aria-label')).toBe('Hide left panel');
    expect(leftToggle()?.getAttribute('aria-pressed')).toBe('true');

    const openDialog = () =>
      document.body.querySelector<HTMLElement>('[role="dialog"][data-state="open"]');
    expect(openDialog()).not.toBeNull();
    const leftDrawer = openDialog()!;
    expect(leftDrawer.getAttribute('data-side')).toBe('left');
    // The vendor slideover owns the accessible dialog name via its hidden
    // DialogTitle; PanelRegion renders one non-heading visual title.
    const labelledBy = leftDrawer.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    expect(document.getElementById(labelledBy!)?.textContent?.trim()).toBe('Party');
    const drawerRegion = leftDrawer.querySelector('[data-panel-region][data-side="left"]');
    expect(drawerRegion).not.toBeNull();
    expect(drawerRegion?.querySelector('[data-container-header] h2')).toBeNull();
    expect(
      drawerRegion?.querySelector('[data-container-header] [data-container-title]')?.textContent,
    ).toBe('Party');
    expect(drawerRegion?.querySelector('[role="separator"]')).toBeNull();
    expect(drawerRegion?.querySelector('button[aria-label="Collapse panel"]')).toBeNull();

    await vi.waitFor(() => {
      const body = leftDrawer.querySelector<HTMLElement>(
        '[data-panel-body="left"] [data-surface-id="chat.party"]',
      );
      expect(body).not.toBeNull();
      expect(body!.style.display).not.toBe('none');
      expect(body!.getAttribute('data-surface-flow')).toBe('content');
    });
    expect(
      leftDrawer.querySelector<HTMLElement>('[data-panel-body="left"]')?.classList,
    ).toContain('overflow-y-auto');

    // Close button clears only local drawer state (persisted layout untouched).
    leftDrawer.querySelector<HTMLButtonElement>('button[aria-label="Close panel"]')?.click();
    await nextTick();
    expect(openDialog()).toBeNull();
    expect(getChatPanelDrawerSide()).toBeNull();
    expect(leftToggle()?.getAttribute('aria-label')).toBe('Show left panel');
    expect(leftToggle()?.getAttribute('aria-pressed')).toBe('false');
    expect(h_state.workspace.togglePanel).not.toHaveBeenCalled();
    expect(h_state.panels.left.collapsed).toBe(false);
    // Bodies stay mounted in the closed slideover (popout/dock state survives).
    expect(
      document.body.querySelector(
        '[data-panel-drawer="left"] [data-panel-body="left"] [data-surface-id="chat.party"]',
      ),
    ).not.toBeNull();

    // Persisted-collapsed side still renders tabs/body inside the open drawer
    // without mutating the persisted collapsed flag.
    rightToggle()?.click();
    await nextTick();
    await flushPromises();
    expect(h_state.workspace.togglePanel).not.toHaveBeenCalled();
    expect(h_state.panels.right.collapsed).toBe(true);
    expect(getChatPanelDrawerSide()).toBe('right');
    expect(rightToggle()?.getAttribute('aria-label')).toBe('Hide right panel');
    const rightDrawer = openDialog();
    expect(rightDrawer?.getAttribute('data-side')).toBe('right');
    const rightRegion = rightDrawer?.querySelector('[data-panel-region][data-side="right"]');
    expect(rightRegion?.getAttribute('data-collapsed')).toBe('false');
    expect(
      rightRegion?.querySelector('[data-container-header] [data-container-title]')?.textContent,
    ).toBe('Context');
    await vi.waitFor(() => {
      const body = rightDrawer?.querySelector<HTMLElement>(
        '[data-panel-body="right"] [data-surface-id="chat.context"]',
      );
      expect(body).not.toBeNull();
      expect(body!.style.display).not.toBe('none');
    });

    // Toggling the same side from Main Bar closes the drawer.
    rightToggle()?.click();
    await nextTick();
    expect(openDialog()).toBeNull();
    expect(getChatPanelDrawerSide()).toBeNull();
    expect(h_state.panels.right.collapsed).toBe(true);
  });

  it('dismisses an open drawer through the vendor Escape handler without touching persisted layout', async () => {
    setViewportWidth(375);
    mountMainBarWithWorkspace({ chatId: 'c1' });
    await flushPromises();
    document.body.querySelector<HTMLButtonElement>('[data-toggle-left-panel]')?.click();
    await nextTick();
    await flushPromises();
    expect(document.body.querySelector('[role="dialog"][data-state="open"]')).not.toBeNull();

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    await nextTick();
    await flushPromises();

    expect(document.body.querySelector('[role="dialog"][data-state="open"]')).toBeNull();
    expect(h_state.workspace.togglePanel).not.toHaveBeenCalled();
    expect(h_state.panels.left.collapsed).toBe(false);
  });

  it('captures the Main Bar toggle trigger on open and restores focus once on close/Escape with real vendor closed state', async () => {
    setViewportWidth(375);
    mountMainBarWithWorkspace({ chatId: 'c1' });
    await flushPromises();
    const leftToggle = () =>
      document.body.querySelector<HTMLButtonElement>('[data-toggle-left-panel]')!;
    const left = leftToggle();
    left.click();
    await nextTick();
    await flushPromises();

    expect(getChatPanelDrawerSide()).toBe('left');
    expect(getChatPanelDrawerTrigger()).toBe(left);
    const openDialog = document.body.querySelector<HTMLElement>(
      '[role="dialog"][data-state="open"][data-panel-drawer="left"]',
    );
    expect(openDialog).not.toBeNull();

    // Drawer close button restores the saved Main Bar trigger exactly once.
    const focusSpy = vi.spyOn(left, 'focus');
    openDialog!.querySelector<HTMLButtonElement>('button[aria-label="Close panel"]')!.click();
    await nextTick();
    await flushPromises();
    expect(getChatPanelDrawerSide()).toBeNull();
    expect(getChatPanelDrawerTrigger()).toBeNull();
    expect(document.activeElement).toBe(left);
    expect(focusSpy).toHaveBeenCalledTimes(1);
    expect(h_state.workspace.togglePanel).not.toHaveBeenCalled();

    // Kept-mounted closed vendor slideover stays in the DOM as display:none +
    // data-state=closed (never hidden/inert); the vendor triggerElement is
    // undefined because there is no DialogTrigger wrapper.
    const closedDrawer = document.body.querySelector<HTMLElement>(
      '[data-panel-drawer="left"][role="dialog"]',
    );
    expect(closedDrawer).not.toBeNull();
    expect(closedDrawer!.getAttribute('data-state')).toBe('closed');
    expect(closedDrawer!.style.display).toBe('none');
    expect(getComputedStyle(closedDrawer!).display).toBe('none');
    expect(closedDrawer!.hasAttribute('hidden')).toBe(false);
    expect(closedDrawer!.hasAttribute('inert')).toBe(false);

    // Reopen and dismiss through vendor Escape: focus returns to the trigger once.
    left.click();
    await nextTick();
    await flushPromises();
    expect(document.body.querySelector('[role="dialog"][data-state="open"]')).not.toBeNull();
    focusSpy.mockClear();
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    await nextTick();
    await flushPromises();
    expect(document.body.querySelector('[role="dialog"][data-state="open"]')).toBeNull();
    expect(getChatPanelDrawerSide()).toBeNull();
    expect(document.activeElement).toBe(left);
    expect(focusSpy).toHaveBeenCalledTimes(1);
  });

  it('skips focus restoration on side switch and chat switch, restores on resize-wide', async () => {
    setViewportWidth(375);
    const props = reactive({ chatId: 'c1' });
    mount(UApp, {
      props: { toaster: null },
      slots: {
        default: () =>
          h('div', [h(ChatMainBar), h(ChatWorkspace, props as never)]),
      },
      attachTo: document.body,
    });
    await flushPromises();
    const leftToggle = () =>
      document.body.querySelector<HTMLButtonElement>('[data-toggle-left-panel]')!;
    const rightToggle = () =>
      document.body.querySelector<HTMLButtonElement>('[data-toggle-right-panel]')!;
    const left = leftToggle();
    const right = rightToggle();

    // Left open captures the left toggle; switching to right replaces the frame
    // without restoring the closed left side.
    left.click();
    await nextTick();
    await flushPromises();
    expect(getChatPanelDrawerTrigger()).toBe(left);
    const leftFocus = vi.spyOn(left, 'focus');
    const rightFocus = vi.spyOn(right, 'focus');

    right.click();
    await nextTick();
    await flushPromises();
    expect(getChatPanelDrawerSide()).toBe('right');
    expect(getChatPanelDrawerTrigger()).toBe(right);
    expect(leftFocus).not.toHaveBeenCalled();
    expect(rightFocus).not.toHaveBeenCalled();
    expect(
      document.body
        .querySelector<HTMLElement>('[data-panel-drawer="left"][role="dialog"]')
        ?.getAttribute('data-state'),
    ).toBe('closed');
    expect(
      document.body
        .querySelector<HTMLElement>('[data-panel-drawer="right"][role="dialog"]')
        ?.getAttribute('data-state'),
    ).toBe('open');

    // In-place resize to wide closes the drawer and restores the saved trigger.
    setViewportWidth(375);
    await nextTick();
    setViewportWidth(1024);
    await nextTick();
    await flushPromises();
    expect(document.body.querySelector('[role="dialog"][data-state="open"]')).toBeNull();
    expect(getChatPanelDrawerSide()).toBeNull();
    expect(document.activeElement).toBe(right);
    expect(rightFocus).toHaveBeenCalledTimes(1);

    // Chat switch closes without restoring the previous chat's trigger.
    setViewportWidth(375);
    await nextTick();
    await flushPromises();
    const leftAfterResize = leftToggle();
    leftAfterResize.click();
    await nextTick();
    await flushPromises();
    expect(getChatPanelDrawerSide()).toBe('left');
    const chatSwitchFocus = vi.spyOn(leftAfterResize, 'focus');
    props.chatId = 'c2';
    await nextTick();
    await flushPromises();
    expect(document.body.querySelector('[role="dialog"][data-state="open"]')).toBeNull();
    expect(getChatPanelDrawerSide()).toBeNull();
    expect(chatSwitchFocus).not.toHaveBeenCalled();
  });

  it('falls back to the matching side toggle selector when the saved trigger disconnected', async () => {
    setViewportWidth(375);
    mountMainBarWithWorkspace({ chatId: 'c1' });
    await flushPromises();
    const fallback = document.body.querySelector<HTMLButtonElement>(
      '[data-toggle-left-panel]',
    )!;
    const detached = document.createElement('button');
    detached.setAttribute('data-detached-trigger', '');
    document.body.appendChild(detached);

    const drawer = useChatPanelDrawer();
    drawer.openDrawer('left', detached);
    await nextTick();
    await flushPromises();
    expect(getChatPanelDrawerSide()).toBe('left');
    expect(getChatPanelDrawerTrigger()).toBe(detached);
    expect(document.body.querySelector('[role="dialog"][data-state="open"]')).not.toBeNull();

    detached.remove();
    const focus = vi.spyOn(fallback, 'focus');
    document.body
      .querySelector<HTMLButtonElement>(
        '[role="dialog"][data-state="open"] button[aria-label="Close panel"]',
      )
      ?.click();
    await nextTick();
    await flushPromises();
    expect(getChatPanelDrawerSide()).toBeNull();
    expect(document.activeElement).toBe(fallback);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('clears drawer state on resize to wide, restoring persisted inline panels', async () => {
    setViewportWidth(375);
    mountMainBarWithWorkspace({ chatId: 'c1' });
    await flushPromises();
    const leftToggle = () =>
      document.body.querySelector<HTMLButtonElement>('[data-toggle-left-panel]');
    leftToggle()?.click();
    await nextTick();
    await flushPromises();
    expect(document.body.querySelector('[role="dialog"][data-state="open"]')).not.toBeNull();

    const party = document.body.querySelector('[data-panel-drawer="left"] [data-surface-id="chat.party"]');
    const center = document.body.querySelector('[data-chat-center]');
    expect(party).not.toBeNull();
    expect(center).not.toBeNull();
    // Sync happy-dom MediaQueryList matches state, then resize wide.
    setViewportWidth(375);
    await nextTick();
    setViewportWidth(1024);
    await nextTick();
    await flushPromises();

    expect(document.body.querySelector('[role="dialog"][data-state="open"]')).toBeNull();
    const inlineLeft = document.body.querySelector(
      '[data-chat-workspace] [data-pane-id="left"] [data-panel-region]',
    );
    expect(inlineLeft).not.toBeNull();
    expect(inlineLeft?.getAttribute('data-collapsed')).toBe('false');
    expect(inlineLeft?.querySelector('[data-surface-id="chat.party"]')).toBe(party);
    expect(document.body.querySelector('[data-chat-center]')).toBe(center);
    expect(document.body.querySelectorAll('[data-surface-id="chat.party"]')).toHaveLength(1);

    expect(leftToggle()?.getAttribute('aria-label')).toBe('Hide left panel');
    expect(leftToggle()?.getAttribute('aria-pressed')).toBe('true');
    expect(h_state.workspace.togglePanel).not.toHaveBeenCalled();
    expect(h_state.panels.left.collapsed).toBe(false);
    expect(h_state.panels.right.collapsed).toBe(true);
  });

  it('closes an open drawer on chat switch and keeps the next chat closed', async () => {
    setViewportWidth(375);
    const props = reactive({ chatId: 'c1' });
    mount(UApp, {
      props: { toaster: null },
      slots: {
        default: () =>
          h('div', [h(ChatMainBar), h(ChatWorkspace, props as never)]),
      },
      attachTo: document.body,
    });
    await flushPromises();
    document.body.querySelector<HTMLButtonElement>('[data-toggle-left-panel]')?.click();
    await nextTick();
    expect(document.body.querySelector('[role="dialog"][data-state="open"]')).not.toBeNull();

    props.chatId = 'c2';
    await nextTick();
    await flushPromises();
    expect(document.body.querySelector('[role="dialog"][data-state="open"]')).toBeNull();
    expect(h_state.workspace.togglePanel).not.toHaveBeenCalled();
  });

  it('compacts the Main Bar at narrow widths with compact icon toggles and reachable actions', async () => {
    setViewportWidth(375);
    mountMainBar();
    await flushPromises();

    const bar = document.body.querySelector<HTMLElement>('[data-chat-main-bar]');
    expect(bar).not.toBeNull();
    expect(bar!.classList.contains('max-md:flex-wrap')).toBe(true);

    const menu = document.body.querySelector<HTMLButtonElement>('[data-chat-menu-trigger]');
    expect(menu?.getAttribute('aria-label')).toBe('Chat menu');
    expect(menu?.textContent?.trim()).toBe('');
    expect(menu?.classList.contains('min-h-11')).toBe(true);
    expect(menu?.classList.contains('min-w-11')).toBe(true);
    // Chat actions stay reachable through the existing overflow dropdown.
    document.body.querySelector<HTMLButtonElement>('[data-menu-item="Search"]')?.click();
    expect(h_state.workspace.openSearch).toHaveBeenCalledWith('c1');

    const close = document.body.querySelector<HTMLButtonElement>('[data-close-chat]');
    expect(close?.getAttribute('aria-label')).toBe('Close chat');
    expect(close?.textContent?.trim()).toBe('');
    expect(close?.classList.contains('min-h-11')).toBe(true);
    expect(close?.classList.contains('min-w-11')).toBe(true);
    close?.click();
    expect(h_state.push).toHaveBeenCalledWith('/');

    const toggles = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>(
        '[data-toggle-left-panel], [data-toggle-right-panel]',
      ),
    );
    expect(toggles).toHaveLength(2);
    for (const toggle of toggles) {
      expect(toggle.getAttribute('aria-label')).toBeTruthy();
      expect(toggle.classList.contains('min-h-11')).toBe(true);
      expect(toggle.classList.contains('min-w-11')).toBe(true);
    }

    // Narrow toggles drive the ephemeral drawer, not persisted panel state.
    const left = toggles[0]!;
    expect(left.getAttribute('aria-pressed')).toBe('false');
    left.click();
    await nextTick();
    expect(h_state.workspace.togglePanel).not.toHaveBeenCalled();
    expect(left.getAttribute('aria-pressed')).toBe('true');
    expect(left.getAttribute('aria-label')).toBe('Hide left panel');
    left.click();
    await nextTick();
    expect(left.getAttribute('aria-pressed')).toBe('false');
    expect(left.getAttribute('aria-label')).toBe('Show left panel');

    const label = document.body.querySelector('[data-chat-label]');
    expect(label?.classList.contains('min-w-0')).toBe(true);
    expect(document.body.querySelector('[data-chat-name]')?.classList.contains('truncate')).toBe(true);
    expect(document.body.querySelector('[data-chat-context-label]')?.classList.contains('max-md:hidden')).toBe(true);
  });
});

describe('ChatWorkspace local hotkeys', () => {
  it('maps Alt+Up/Down/End/Left/Right to timeline expose methods and prevents default', async () => {
    mountWorkspace();
    await flushPromises();
    const api = h_state.timeline;
    expect(api).not.toBeNull();

    const up = dispatchKey(altKey('ArrowUp'));
    expect(api.stepTurn).toHaveBeenLastCalledWith(-1);
    expect(up.defaultPrevented).toBe(true);
    dispatchKey(altKey('ArrowDown'));
    expect(api.stepTurn).toHaveBeenLastCalledWith(1);
    dispatchKey(altKey('End'));
    expect(api.jumpToLatest).toHaveBeenCalledTimes(1);
    dispatchKey(altKey('ArrowLeft'));
    expect(api.stepVariant).toHaveBeenLastCalledWith(-1);
    dispatchKey(altKey('ArrowRight'));
    expect(api.stepVariant).toHaveBeenLastCalledWith(1);
  });

  it('skips editable targets, modal dialogs, and unmodified keys', async () => {
    mountWorkspace();
    await flushPromises();
    const api = h_state.timeline;

    const input = document.createElement('input');
    document.body.appendChild(input);
    dispatchKey(altKey('ArrowUp'), input);
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    document.body.appendChild(editable);
    dispatchKey(altKey('ArrowDown'), editable);
    expect(api.stepTurn).not.toHaveBeenCalled();
    input.remove();
    editable.remove();

    // Real vendor dialogs render role=dialog/data-state=open (no aria-modal).
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('data-state', 'open');
    document.body.appendChild(dialog);
    dispatchKey(altKey('ArrowUp'));
    expect(api.stepTurn).not.toHaveBeenCalled();

    // Kept-mounted closed slideovers stay in the DOM as display:none +
    // data-state=closed and do not guard chat hotkeys.
    dialog.setAttribute('data-state', 'closed');
    dialog.style.display = 'none';
    dispatchKey(altKey('ArrowUp'));
    expect(api.stepTurn).toHaveBeenCalledWith(-1);
    api.stepTurn.mockClear();

    // Computed visibility:hidden also excludes a dialog from guarding.
    dialog.removeAttribute('data-state');
    dialog.style.display = '';
    dialog.style.visibility = 'hidden';
    dispatchKey(altKey('ArrowUp'));
    expect(api.stepTurn).toHaveBeenCalledWith(-1);
    api.stepTurn.mockClear();
    dialog.remove();

    dispatchKey({ key: 'ArrowUp', bubbles: true, cancelable: true });
    dispatchKey(altKey('ArrowUp', { isComposing: true }));
    expect(api.stepTurn).not.toHaveBeenCalled();

    dispatchKey(altKey('ArrowUp'));
    expect(api.stepTurn).toHaveBeenCalledWith(-1);
  });

  it('requires exact modifiers, normalizes key aliases, and trusts keyCode 229 IME events', async () => {
    mountWorkspace();
    await flushPromises();
    const api = h_state.timeline;

    const shiftAlt = dispatchKey(altKey('ArrowUp', { shiftKey: true }));
    expect(api.stepTurn).not.toHaveBeenCalled();
    expect(shiftAlt.defaultPrevented).toBe(false);

    const ctrlAlt = dispatchKey(altKey('ArrowDown', { ctrlKey: true }));
    expect(api.stepTurn).not.toHaveBeenCalled();
    expect(ctrlAlt.defaultPrevented).toBe(false);

    const alias = dispatchKey({ key: 'Up', altKey: true, bubbles: true, cancelable: true });
    expect(api.stepTurn).toHaveBeenLastCalledWith(-1);
    expect(alias.defaultPrevented).toBe(true);

    const imeEvent = new KeyboardEvent('keydown', altKey('ArrowUp'));
    Object.defineProperty(imeEvent, 'keyCode', { value: 229 });
    window.dispatchEvent(imeEvent);
    expect(api.stepTurn).toHaveBeenCalledTimes(1);
  });

  it('leaves browser defaults intact for all navigation keys when no turns or variants exist', async () => {
    h_state.timelineCapability.hasTurns = false;
    h_state.timelineCapability.canPrevVariant = false;
    h_state.timelineCapability.canNextVariant = false;
    mountWorkspace();
    await flushPromises();
    const api = h_state.timeline;

    const up = dispatchKey(altKey('ArrowUp'));
    const down = dispatchKey(altKey('ArrowDown'));
    const end = dispatchKey(altKey('End'));
    const left = dispatchKey(altKey('ArrowLeft'));
    const right = dispatchKey(altKey('ArrowRight'));
    expect(api.stepTurn).not.toHaveBeenCalled();
    expect(api.jumpToLatest).not.toHaveBeenCalled();
    expect(api.stepVariant).not.toHaveBeenCalled();
    for (const event of [up, down, end, left, right]) {
      expect(event.defaultPrevented).toBe(false);
    }
  });

  it('gates each variant shortcut by the timeline capability for its direction', async () => {
    h_state.timelineCapability.hasTurns = true;
    h_state.timelineCapability.canPrevVariant = false;
    h_state.timelineCapability.canNextVariant = true;
    mountWorkspace();
    await flushPromises();
    const api = h_state.timeline;

    const left = dispatchKey(altKey('ArrowLeft'));
    expect(left.defaultPrevented).toBe(false);
    expect(api.stepVariant).not.toHaveBeenCalled();

    const right = dispatchKey(altKey('ArrowRight'));
    expect(right.defaultPrevented).toBe(true);
    expect(api.stepVariant).toHaveBeenLastCalledWith(1);

    const up = dispatchKey(altKey('ArrowUp'));
    const down = dispatchKey(altKey('ArrowDown'));
    const end = dispatchKey(altKey('End'));
    expect(api.stepTurn).toHaveBeenNthCalledWith(1, -1);
    expect(api.stepTurn).toHaveBeenNthCalledWith(2, 1);
    expect(api.jumpToLatest).toHaveBeenCalledTimes(1);
    for (const event of [up, down, end]) {
      expect(event.defaultPrevented).toBe(true);
    }
  });

  it('removes the registry listener on unmount', async () => {
    const wrapper = mountWorkspace();
    await flushPromises();
    const api = h_state.timeline;
    wrapper.unmount();
    dispatchKey(altKey('ArrowUp'));
    expect(api.stepTurn).not.toHaveBeenCalled();
  });
});

describe('Narrow panel drawer rail hotkeys (App shell + real ChatWorkspace)', () => {
  afterEach(() => {
    setViewportWidth(INITIAL_VIEWPORT_WIDTH);
  });

  it('closes the real vendor drawer with Mod+B while other shortcuts stay blocked', async () => {
    setViewportWidth(375);
    const WorkspaceRoute = defineComponent({
      name: 'WorkspaceRoute',
      setup: () => () => h(ChatWorkspace, { chatId: 'c1' }),
    });
    h_state.viewComponent = WorkspaceRoute;
    const app = mount(App, { attachTo: document.body });
    await flushPromises();

    const openDialog = () =>
      document.body.querySelector<HTMLElement>('[role="dialog"][data-state="open"]');
    expect(openDialog()).toBeNull();

    // Mod+B opens the ephemeral left drawer through the real vendor slideover.
    const open = dispatchKey({ key: 'b', ctrlKey: true, bubbles: true, cancelable: true });
    expect(open.defaultPrevented).toBe(true);
    await nextTick();
    await flushPromises();

    const drawer = openDialog();
    expect(drawer).not.toBeNull();
    expect(drawer?.getAttribute('data-panel-drawer')).toBe('left');
    expect(drawer?.getAttribute('data-side')).toBe('left');
    expect(drawer?.querySelector('[data-panel-body="left"]')).not.toBeNull();
    expect(getChatPanelDrawerSide()).toBe('left');
    expect(h_state.workspace.togglePanel).not.toHaveBeenCalled();

    // While the drawer is open, non-rail global shortcuts and chat timeline
    // hotkeys stay blocked by the shared modal guard.
    const modK = dispatchKey({ key: 'k', ctrlKey: true, bubbles: true, cancelable: true });
    const help = dispatchKey({ key: '?', shiftKey: true, bubbles: true, cancelable: true });
    const chatAlt = dispatchKey(altKey('ArrowUp'));
    expect(modK.defaultPrevented).toBe(false);
    expect(help.defaultPrevented).toBe(false);
    expect(chatAlt.defaultPrevented).toBe(false);
    expect(commandPaletteOpen.value).toBe(false);
    expect(h_state.timeline.stepTurn).not.toHaveBeenCalled();

    // Mod+B closes the same drawer it opened (rail toggle exempt).
    const close = dispatchKey({ key: 'b', ctrlKey: true, bubbles: true, cancelable: true });
    expect(close.defaultPrevented).toBe(true);
    await nextTick();
    expect(getChatPanelDrawerSide()).toBeNull();
    expect(openDialog()).toBeNull();
    expect(h_state.workspace.togglePanel).not.toHaveBeenCalled();

    // Kept-mounted closed slideover stays in the DOM with its drawer marker
    // and does not guard shortcuts.
    const closedDrawer = document.body.querySelector<HTMLElement>(
      '[data-panel-drawer="left"][role="dialog"]',
    );
    expect(closedDrawer).not.toBeNull();
    expect(closedDrawer?.getAttribute('data-state')).toBe('closed');
    const afterClose = dispatchKey({ key: 'k', ctrlKey: true, bubbles: true, cancelable: true });
    expect(afterClose.defaultPrevented).toBe(true);
    expect(commandPaletteOpen.value).toBe(true);
    closeCommandPalette();

    // Right rail toggle opens and closes its own drawer; a real modal dialog
    // still blocks both rail toggles.
    const openRight = dispatchKey({
      key: 'B',
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    expect(openRight.defaultPrevented).toBe(true);
    await nextTick();
    await flushPromises();
    expect(openDialog()?.getAttribute('data-panel-drawer')).toBe('right');
    const closeRight = dispatchKey({
      key: 'B',
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    expect(closeRight.defaultPrevented).toBe(true);
    await nextTick();
    expect(getChatPanelDrawerSide()).toBeNull();

    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('data-state', 'open');
    document.body.appendChild(modal);
    const blockedRail = dispatchKey({ key: 'b', ctrlKey: true, bubbles: true, cancelable: true });
    expect(blockedRail.defaultPrevented).toBe(false);
    expect(getChatPanelDrawerSide()).toBeNull();
    modal.remove();
    app.unmount();
  });
});

describe('ChatMainBar in AppTopBar #chat slot', () => {
  it('renders once inside the single top bar with chat identity and universe/scenario label', async () => {
    const wrapper = mountMainBar();
    await flushPromises();
    expect(wrapper.findAll('[data-app-top-bar]')).toHaveLength(1);
    const slot = wrapper.find('[data-app-top-bar] [data-app-top-bar-chat]');
    expect(slot.exists()).toBe(true);
    expect(slot.find('[data-chat-main-bar]').exists()).toBe(true);
    expect(slot.find('[data-chat-name]').text()).toBe('The Tavern');
    expect(slot.find('[data-chat-context-label]').text()).toBe('Emberfall / The Long Night');
    expect(h_state.chats.init).toHaveBeenCalled();
    expect(h_state.collections.ensureLoaded).toHaveBeenCalledWith('universes');
  });

  it('wires chat menu actions: Search, Chat settings, Context/Inspect, no Export', async () => {
    mountMainBar();
    await flushPromises();
    const menu = document.body.querySelector('[data-chat-main-bar]');
    const item = (label: string) =>
      menu?.querySelector<HTMLButtonElement>(`[data-menu-item="${label}"]`) ?? null;

    expect(menu?.querySelector('[data-menu-item="Export"]')).toBeNull();
    item('Search')?.click();
    expect(h_state.workspace.openSearch).toHaveBeenCalledWith('c1');
    item('Chat settings')?.click();
    expect(h_state.openChatSettings).toHaveBeenCalledWith('c1');
    item('Context/Inspect')?.click();
    expect(h_state.workspace.openPanelSurface).toHaveBeenCalledWith('c1', 'chat.context');
  });

  it('offers New chat and Rename from the chat menu', async () => {
    mountMainBar();
    await flushPromises();
    const item = (label: string) =>
      document.body.querySelector<HTMLButtonElement>(
        `[data-chat-main-bar] [data-menu-item="${label}"]`,
      )!;
    item('New chat').click();
    expect(overlayState.value?.surfaceId).toBe('chats.new');
    closeOverlay();
    item('Rename').click();
    await flushPromises();
    expect(
      document.body.querySelector<HTMLInputElement>('[data-chat-rename-input]')?.value,
    ).toBe('The Tavern');
  });

  it('branches from the last-positioned row and navigates to the new chat', async () => {
    h_state.chat.rows = [
      makeRow({ id: 'row-a', position: 1 }),
      makeRow({ id: 'row-b', position: 2 }),
    ];
    h_state.chat.branchFrom = vi.fn(async () => ({ id: 'branch 1', name: 'branch' }));
    mountMainBar();
    await flushPromises();
    const branch = document.body.querySelector<HTMLButtonElement>(
      '[data-chat-main-bar] [data-menu-item="Branch"]',
    );
    expect(branch?.disabled).toBe(false);
    branch?.click();
    await flushPromises();
    expect(h_state.chat.branchFrom).toHaveBeenCalledWith('row-b');
    expect(h_state.push).toHaveBeenCalledWith('/chat/branch%201');
  });

  it('disables Branch with a visible reason when empty or generating', async () => {
    const wrapper = mountMainBar();
    await flushPromises();
    const branchButton = () =>
      document.body.querySelector<HTMLButtonElement>(
        '[data-chat-main-bar] [data-menu-item="Branch"]',
      );
    expect(branchButton()?.disabled).toBe(true);
    expect(branchButton()?.textContent).toContain('No messages to branch from');
    branchButton()?.click();
    expect(h_state.chat.branchFrom).not.toHaveBeenCalled();

    h_state.chat.rows = [makeRow({ id: 'row-a', position: 1 })];
    h_state.chat.isGenerating = true;
    await nextTick();
    expect(branchButton()?.disabled).toBe(true);
    expect(branchButton()?.textContent).toContain('Cannot branch while generation is in progress');
    branchButton()?.click();
    expect(h_state.chat.branchFrom).not.toHaveBeenCalled();
    expect(wrapper.find('[data-chat-main-bar]').exists()).toBe(true);
  });

  it('confirms Delete chat naming the chat id and removes with the known revision', async () => {
    mountMainBar();
    await flushPromises();
    document.body
      .querySelector<HTMLButtonElement>('[data-chat-main-bar] [data-menu-item="Delete chat"]')
      ?.click();
    await nextTick();
    await nextTick();
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain(
      'Delete chat #c1 "The Tavern"? This removes its rows, images, and notes and cannot be undone.',
    );
    document.body.querySelector<HTMLButtonElement>('[data-confirm-dialog-confirm]')?.click();
    await flushPromises();
    expect(h_state.chats.remove).toHaveBeenCalledWith('c1', 5);
    expect(h_state.push).toHaveBeenCalledWith('/');
  });

  it('falls back to the active chat doc and shows an inline delete error', async () => {
    h_state.chats.chats = [];
    h_state.chats.remove = vi.fn(async () => {
      h_state.chats.error = {
        message: 'Delete failed',
        code: 'internal',
        requestId: 'req-del',
      };
      return false;
    });
    mountMainBar();
    await flushPromises();
    expect(document.body.querySelector('[data-chat-name]')?.textContent?.trim()).toBe(
      'The Tavern',
    );
    document.body
      .querySelector<HTMLButtonElement>('[data-chat-main-bar] [data-menu-item="Delete chat"]')
      ?.click();
    await nextTick();
    await nextTick();
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Delete chat #c1 "The Tavern"?');
    document.body.querySelector<HTMLButtonElement>('[data-confirm-dialog-confirm]')?.click();
    await flushPromises();
    expect(h_state.chats.remove).toHaveBeenCalledWith('c1', 5);
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
      'Delete failed (Request ID: req-del)',
    );
    expect(h_state.chats.clearError).toHaveBeenCalled();
    expect(h_state.push).not.toHaveBeenCalled();
  });

  it('toggles panels from persisted panel state and closes chat directly', async () => {
    mountMainBar();
    await flushPromises();
    const left = () =>
      document.body.querySelector<HTMLButtonElement>('[data-toggle-left-panel]');
    const right = () =>
      document.body.querySelector<HTMLButtonElement>('[data-toggle-right-panel]');
    expect(left()?.getAttribute('aria-label')).toBe('Hide left panel');
    expect(left()?.getAttribute('aria-pressed')).toBe('true');
    expect(right()?.getAttribute('aria-label')).toBe('Show right panel');
    expect(right()?.getAttribute('aria-pressed')).toBe('false');

    left()?.click();
    expect(h_state.workspace.togglePanel).toHaveBeenCalledWith('c1', 'left');
    await nextTick();
    expect(getChatPanelDrawerSide()).toBeNull();
    expect(left()?.getAttribute('aria-label')).toBe('Show left panel');
    expect(left()?.getAttribute('aria-pressed')).toBe('false');

    right()?.click();
    expect(h_state.workspace.togglePanel).toHaveBeenCalledWith('c1', 'right');
    await nextTick();
    expect(right()?.getAttribute('aria-label')).toBe('Hide right panel');
    expect(right()?.getAttribute('aria-pressed')).toBe('true');

    document.body.querySelector<HTMLButtonElement>('[data-close-chat]')?.click();
    expect(h_state.push).toHaveBeenCalledWith('/');
  });

  it('falls back to Chat #id when the chat doc and list entry are absent', async () => {
    h_state.chat.activeChatId = null;
    h_state.chat.chat = null;
    h_state.chats.chats = [];
    mountMainBar();
    await flushPromises();
    expect(document.body.querySelector('[data-chat-name]')?.textContent?.trim()).toBe(
      'Chat #c1',
    );
    expect(document.body.querySelector('[data-chat-context-label]')).toBeNull();
  });

  it('warns that a live generation stops and cancels before deleting once settled', async () => {
    h_state.chat.isGenerating = true;
    const stop = vi.fn(async () => ({ ok: true }));
    h_state.chat.stop = stop;
    mountMainBar();
    await flushPromises();
    document.body
      .querySelector<HTMLButtonElement>('[data-chat-main-bar] [data-menu-item="Delete chat"]')
      ?.click();
    await nextTick();
    await nextTick();
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain(
      'Generation is in progress. Deleting will stop the generation first.',
    );
    document.body.querySelector<HTMLButtonElement>('[data-confirm-dialog-confirm]')?.click();
    await flushPromises();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(h_state.chats.remove).not.toHaveBeenCalled();

    h_state.chat.isGenerating = false;
    await nextTick();
    await flushPromises();
    expect(h_state.chats.remove).toHaveBeenCalledWith('c1', 5);
    expect(h_state.push).toHaveBeenCalledWith('/');
  });

  it('keeps the dialog retryable after a revision conflict and retries with the refreshed revision', async () => {
    const remove = vi.fn(async () => {
      h_state.chats.error = {
        message: 'chat revision conflict',
        code: 'conflict',
        status: 409,
        current: { id: 'c1', name: 'The Tavern', revision: 8 },
      };
      return false;
    });
    h_state.chats.remove = remove;
    mountMainBar();
    await flushPromises();
    document.body
      .querySelector<HTMLButtonElement>('[data-chat-main-bar] [data-menu-item="Delete chat"]')
      ?.click();
    await nextTick();
    await nextTick();
    document.body.querySelector<HTMLButtonElement>('[data-confirm-dialog-confirm]')?.click();
    await flushPromises();
    expect(remove).toHaveBeenCalledWith('c1', 5);
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
      'retry Delete chat',
    );
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();

    // Worker conflict adoption + list refresh updated the mirror revision.
    h_state.chats.chats[0].revision = 8;
    remove.mockImplementationOnce(async () => true);
    await nextTick();
    document.body.querySelector<HTMLButtonElement>('[data-confirm-dialog-confirm]')?.click();
    await flushPromises();
    expect(remove).toHaveBeenLastCalledWith('c1', 8);
    expect(h_state.push).toHaveBeenCalledWith('/');
  });

  it('surfaces a live-action 409 from a raced delete and keeps the dialog open for retry', async () => {
    h_state.chats.remove = vi.fn(async () => {
      h_state.chats.error = {
        message: 'chat has a live action "a1" (job "j1")',
        code: 'conflict',
        status: 409,
        details: { action_id: 'a1', job_id: 'j1' },
      };
      return false;
    });
    mountMainBar();
    await flushPromises();
    document.body
      .querySelector<HTMLButtonElement>('[data-chat-main-bar] [data-menu-item="Delete chat"]')
      ?.click();
    await nextTick();
    await nextTick();
    document.body.querySelector<HTMLButtonElement>('[data-confirm-dialog-confirm]')?.click();
    await flushPromises();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
      'Stop the generation and retry.',
    );
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    expect(h_state.push).not.toHaveBeenCalled();
  });
});

describe('AppTopBar chat slot', () => {
  it('renders the #chat wrapper only when the slot is provided', async () => {
    const withSlot = mount(UApp, {
      props: { toaster: null },
      slots: {
        default: () => h(AppTopBar, {}, { chat: () => h('span', { 'data-slot-content': '' }, 'chat') }),
      },
      attachTo: document.body,
    });
    await nextTick();
    expect(withSlot.findAll('[data-app-top-bar]')).toHaveLength(1);
    expect(withSlot.find('[data-app-top-bar-chat]').exists()).toBe(true);
    expect(withSlot.find('[data-app-top-bar-chat] [data-slot-content]').text()).toBe('chat');

    const withoutSlot = mount(UApp, {
      props: { toaster: null },
      slots: { default: () => h(AppTopBar) },
      attachTo: document.body,
    });
    await nextTick();
    expect(withoutSlot.find('[data-app-top-bar-chat]').exists()).toBe(false);
  });
});

describe('SearchStrip surface', () => {
  it('lists up to 8 recent chats for an empty query and navigates on click', async () => {
    h_state.chats.chats = Array.from({ length: 10 }, (_, index) => ({
      id: `chat-${index + 1}`,
      name: `Chat ${index + 1}`,
      created_at: 1,
      updated_at: 10 + index,
      revision: 1,
    }));
    const { app } = mountSearchStrip();
    await flushPromises();
    const recent = app.findAll('[data-recent-chat]');
    expect(recent).toHaveLength(8);
    expect(app.text()).toContain('Recent chats');
    await recent[1]!.trigger('click');
    expect(h_state.push).toHaveBeenCalledWith('/chat/chat-2');
  });

  it('runs an initial query search, reports the real hit count, and jumps via route query', async () => {
    const row = makeRow({
      id: 'row-1',
      position: 4,
      turn_ordinal: 2,
      author: 'Aria',
      role: 'assistant',
      origin: 'universe',
      text: 'x'.repeat(200),
    });
    const hit = makeHit(row);
    h_state.chat.searchChat = vi.fn(async (query: string) => {
      h_state.chat.searchQuery = query.trim();
      h_state.chat.searchHits = [hit];
      return [hit];
    });
    h_state.route.query = { tab: 'info' };
    const { app, strip } = mountSearchStrip({ initialQuery: 'ember' });
    await flushPromises();
    expect(h_state.chat.searchChat).toHaveBeenCalledWith('ember');

    const count = app.find('[data-search-count]');
    expect(count.attributes('role')).toBe('status');
    expect(count.text()).toBe('1 result');
    expect(app.findAll('[data-search-hit]')).toHaveLength(1);
    const hitButton = app.find('[data-search-hit]');
    expect(hitButton.text()).toContain('Turn 2');
    expect(hitButton.text()).toContain('Aria');
    expect(hitButton.text()).toContain('universe');
    const excerptText = hitButton.text().slice(hitButton.text().indexOf('xxxx'));
    expect(excerptText.length).toBeLessThanOrEqual(160);
    expect(hitButton.text()).toContain('...');

    await hitButton.trigger('click');
    expect(h_state.replace).toHaveBeenCalledWith({
      path: '/chat/c1',
      query: { tab: 'info', turn: '2', row: 'row-1' },
    });
    expect(strip.emitted('jump')).toEqual([[hit]]);
  });

  it('debounces typed queries by ~250ms and clears search on an empty query', async () => {
    vi.useFakeTimers();
    const { app } = mountSearchStrip();
    await nextTick();
    await nextTick();

    const input = app.find('input');
    await input.setValue('needle');
    expect(app.find('[data-search-recent]').exists()).toBe(false);
    expect(app.find('[data-search-results-wrap]').exists()).toBe(true);
    expect(h_state.chat.searchChat).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(249);
    expect(h_state.chat.searchChat).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(h_state.chat.searchChat).toHaveBeenCalledWith('needle');

    h_state.chat.searchQuery = 'needle';
    h_state.chat.searchHits = [];
    await nextTick();
    await input.setValue('');
    expect(h_state.chat.clearSearch).toHaveBeenCalled();
    expect(app.find('[data-search-recent]').exists()).toBe(true);
    vi.useRealTimers();
  });

  it('shows the search error with request id and a Retry button, and emits close on Escape/Close', async () => {
    h_state.chat.searchError = {
      message: 'Search failed',
      code: 'internal',
      requestId: 'req-s',
    };
    h_state.chat.searchQuery = 'ember';
    h_state.chat.searchChat = vi.fn(async () => null);
    const { app, strip } = mountSearchStrip({ initialQuery: 'ember' });
    await flushPromises();
    const alert = app.find('[data-search-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.attributes('role')).toBe('alert');
    expect(alert.text()).toContain('Search failed');
    expect(alert.text()).toContain('Request ID: req-s');
    expect(alert.find('button[aria-label="Copy request ID"]').exists()).toBe(true);
    await alert.find('[data-search-retry]').trigger('click');
    await flushPromises();
    expect(h_state.chat.searchChat).toHaveBeenCalledTimes(2);
    expect(h_state.chat.searchChat).toHaveBeenLastCalledWith('ember');

    const input = app.find('input');
    await input.trigger('keydown', { key: 'Escape' });
    expect(strip.emitted('close')).toHaveLength(1);
    await app.find('[data-search-close]').trigger('click');
    expect(strip.emitted('close')).toHaveLength(2);
  });

  it('ignores IME composition Escape events in the search input', async () => {
    const { app, strip } = mountSearchStrip();
    await flushPromises();
    const input = app.find('input');

    const composing = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    input.element.dispatchEvent(composing);
    await nextTick();
    expect(strip.emitted('close')).toBeUndefined();

    const legacy = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(legacy, 'keyCode', { value: 229 });
    input.element.dispatchEvent(legacy);
    await nextTick();
    expect(strip.emitted('close')).toBeUndefined();

    await input.trigger('keydown', { key: 'Escape' });
    expect(strip.emitted('close')).toHaveLength(1);
  });

  it('watches initialQuery and chatId resets and clears search on unmount', async () => {
    h_state.chat.searchChat = vi.fn(async (query: string) => {
      h_state.chat.searchQuery = query.trim();
      return [];
    });
    const { app, props } = mountSearchStrip();
    await flushPromises();
    expect(h_state.chat.searchChat).not.toHaveBeenCalled();

    props.initialQuery = 'second';
    await nextTick();
    await flushPromises();
    expect(h_state.chat.searchChat).toHaveBeenCalledWith('second');
    expect(app.findComponent(SearchStrip).props('initialQuery')).toBe('second');

    props.initialQuery = '';
    await nextTick();
    expect(h_state.chat.clearSearch).toHaveBeenCalled();

    const beforeUnmount = (h_state.chat.clearSearch as ReturnType<typeof vi.fn>).mock.calls.length;
    app.unmount();
    expect((h_state.chat.clearSearch as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      beforeUnmount + 1,
    );
  });
});
