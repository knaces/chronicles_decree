// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, nextTick, reactive, ref } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import type { Row } from '../types';
import type { JsonObject, JsonValue } from '@/contracts/common';
import { applyMergePatch } from '@/sync/ui-state';

// Store unit test with mocked peer stores: verifies transient selection/search
// state, per-chat persisted panel layout under `ui.layout`/`panels`/`chat:<id>`
// (changed fields only, debounced width, external adoption), default/dedupe
// merging, panel tab actions, side routing, popped placeholder derivation,
// and the starting layouts (built in, and the user's own).

const mocks = vi.hoisted(() => ({
  ui: null as any,
  chat: null as any,
  stored: null as any,
  rowsRef: null as any,
  openWindowsRef: null as any,
}));

function storedKey(scope: string): string {
  return `ui.layout|panels|${scope}`;
}

vi.mock('../uiState', () => ({
  useUiStateStore: () => mocks.ui,
}));

vi.mock('../chat', () => ({
  useChatStore: () => mocks.chat,
}));

import {
  CHAT_PANELS_ROW_KEY,
  PANEL_DEFAULT_WIDTH,
  PANEL_MAX_WIDTH,
  PANEL_MIN_WIDTH,
  PANEL_WIDTH_DEBOUNCE_MS,
  mergeChatPanels,
  startingPanels,
  useChatWorkspaceStore,
} from '../chatWorkspace';
import { panelSurfaces } from '@/surfaces/registry';

function makeRow(id: string, position: number): Pick<Row, 'id' | 'position'> {
  return { id, position };
}

/** The panels open by default only at the wide breakpoint. */
function stubWideWindow(wide: boolean): void {
  vi.stubGlobal('matchMedia', () => ({ matches: wide }));
}

beforeEach(() => {
  stubWideWindow(true);
  setActivePinia(createPinia());
  vi.clearAllMocks();
  const stored: Record<string, unknown> = {};
  const rowsRef = ref<{ scope: string }[]>([]);
  const openWindowsRef = ref<
    { surface: string; instanceKey: string; host: string; open: boolean }[]
  >([]);
  mocks.stored = stored;
  mocks.rowsRef = rowsRef;
  mocks.openWindowsRef = openWindowsRef;

  const patchValue = vi.fn(
    async (namespace: string, key: string, scope: string, patch: JsonObject) => {
      if (namespace !== 'ui.layout' || key !== CHAT_PANELS_ROW_KEY) return false;
      stored[storedKey(scope)] = applyMergePatch(stored[storedKey(scope)] as JsonValue, patch);
      rowsRef.value = [...rowsRef.value, { scope }];
      return true;
    },
  );

  mocks.ui = reactive({
    rows: computed(() => rowsRef.value),
    openWindows: computed(() => openWindowsRef.value),
    getRow: vi.fn((namespace: string, key: string, scope: string) => {
      if (namespace !== 'ui.layout' || key !== CHAT_PANELS_ROW_KEY) return undefined;
      // Read like the mirror: a new emission shows what is stored now.
      void rowsRef.value;
      const value = stored[storedKey(scope)];
      if (value === undefined) return undefined;
      return { namespace, key, scope, value };
    }),
    patchValue,
    setValue: vi.fn(async (_namespace: string, _key: string, scope: string, value: unknown) => {
      stored[storedKey(scope)] = value;
      rowsRef.value = [...rowsRef.value, { scope }];
      return true;
    }),
  });

  mocks.chat = reactive({
    activeChatId: 'c1' as string | null,
    rows: [] as Pick<Row, 'id' | 'position'>[],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

function setStored(scope: string, value: unknown): void {
  mocks.stored[storedKey(scope)] = value;
}

/** A chat whose panels were changed to one tab on each side. */
function storeSmall(left = 'chat.lore'): void {
  setStored('chat:c1', {
    left: { tabs: [left], active: left, collapsed: false, width: PANEL_DEFAULT_WIDTH },
    right: {
      tabs: ['chat.activity'],
      active: 'chat.activity',
      collapsed: false,
      width: PANEL_DEFAULT_WIDTH,
    },
  });
}

function touchRows(): void {
  mocks.rowsRef.value = [...mocks.rowsRef.value, { scope: 'external' }];
}

describe('chat workspace transient state', () => {
  it('binds the chat and resets search/selection on switch without touching panel state', () => {
    const workspace = useChatWorkspaceStore();
    workspace.bindChat('c1');
    expect(workspace.activeChatId).toBe('c1');

    workspace.askSearch('c1', 'needle');

    mocks.chat.rows = [makeRow('r1', 1), makeRow('r2', 2)];
    workspace.setSelectionMode(true);
    workspace.toggleRow('r1');
    expect(workspace.selectedIds).toEqual(['r1']);

    workspace.togglePanel('c1', 'left');
    expect(workspace.panelsFor('c1').left.collapsed).toBe(true);

    workspace.bindChat('c2');
    expect(workspace.activeChatId).toBe('c2');
    expect(workspace.searchAsked).toBeNull();
    expect(workspace.selectionMode).toBe(false);
    expect(workspace.selectedIds).toEqual([]);
    // Panel local state stayed keyed by chat.
    expect(workspace.panelsFor('c1').left.collapsed).toBe(true);
    expect(workspace.panelsFor('c2').left.collapsed).toBe(false);
  });

  it('hands an asked search to its chat once', () => {
    const workspace = useChatWorkspaceStore();
    workspace.bindChat('c1');
    workspace.askSearch('c1', 'q');
    expect(workspace.takeSearch('c2')).toBeNull();
    expect(workspace.takeSearch('c1')).toBe('q');
    expect(workspace.takeSearch('c1')).toBeNull();
    workspace.askSearch('c1');
    expect(workspace.takeSearch('c1')).toBe('');
    workspace.askSearch('', 'q');
    expect(workspace.searchAsked).toBeNull();
  });

  it('toggles contiguous selection ranges: single, range, clear on selected click, mode off clears', () => {
    const workspace = useChatWorkspaceStore();
    workspace.bindChat('c1');
    mocks.chat.rows = [makeRow('r3', 3), makeRow('r1', 1), makeRow('r2', 2)];
    workspace.setSelectionMode(true);

    workspace.toggleRow('r2');
    expect(workspace.selectedIds).toEqual(['r2']);

    workspace.toggleRow('r1');
    expect(workspace.selectedIds).toEqual(['r1', 'r2']);

    // Clicking an already selected row clears the selection.
    workspace.toggleRow('r2');
    expect(workspace.selectedIds).toEqual([]);

    workspace.toggleRow('r3');
    expect(workspace.selectedIds).toEqual(['r3']);
    workspace.toggleRow('r1');
    expect(workspace.selectedIds).toEqual(['r1', 'r2', 'r3']);

    workspace.clearSelection();
    expect(workspace.selectedIds).toEqual([]);

    workspace.toggleRow('r1');
    expect(workspace.selectedIds).toEqual(['r1']);
    workspace.setSelectionMode(false);
    expect(workspace.selectionMode).toBe(false);
    expect(workspace.selectedIds).toEqual([]);

    workspace.toggleRow('r2');
    expect(workspace.selectedIds).toEqual([]);

    workspace.setSelectionMode(true);
    workspace.toggleRow('r2');
    workspace.exitSelection();
    expect(workspace.selectionMode).toBe(false);
    expect(workspace.selectedIds).toEqual([]);
  });

  it('resets transient search/selection on bindChat(null), including repeat null binds', () => {
    const workspace = useChatWorkspaceStore();
    workspace.bindChat('c1');
    mocks.chat.rows = [makeRow('r1', 1)];
    workspace.askSearch('c1', 'needle');
    workspace.setSelectionMode(true);
    workspace.toggleRow('r1');
    expect(workspace.selectedIds).toEqual(['r1']);

    workspace.bindChat(null);
    expect(workspace.activeChatId).toBeNull();
    expect(workspace.searchAsked).toBeNull();
    expect(workspace.selectionMode).toBe(false);
    expect(workspace.selectedIds).toEqual([]);
  });
});

describe('chat workspace panel defaults', () => {
  it('starts with the usual tabs on both sides, the first of each active', () => {
    const workspace = useChatWorkspaceStore();
    workspace.bindChat('c1');
    expect(workspace.panelsFor('c1')).toEqual({
      left: {
        tabs: ['chat.party', 'chat.card', 'chat.lore'],
        active: 'chat.party',
        collapsed: false,
        width: PANEL_DEFAULT_WIDTH,
      },
      right: {
        tabs: ['chat.activity', 'chat.media', 'chat.prompts', 'chat.connection', 'chat.search'],
        active: 'chat.activity',
        collapsed: false,
        width: PANEL_DEFAULT_WIDTH,
      },
      floating: [],
    });
    expect(mocks.ui.patchValue).not.toHaveBeenCalled();
  });

  it('starts chats from the layout the user keeps, and forgets it again', async () => {
    const workspace = useChatWorkspaceStore();
    workspace.bindChat('c1');
    storeSmall();
    workspace.setPanelWidth('c1', 'left', 420);
    expect(workspace.hasOwnDefault).toBe(false);

    await workspace.keepAsDefault('c1');
    touchRows();
    await nextTick();
    expect(workspace.hasOwnDefault).toBe(true);
    expect(workspace.panelsFor('c2')).toEqual(workspace.panelsFor('c1'));
    // What a chat changed itself wins; the rest still follows.
    workspace.togglePanel('c2', 'right');
    expect(workspace.panelsFor('c2').right).toMatchObject({ tabs: ['chat.activity'], collapsed: true });
    expect(workspace.panelsFor('c2').left.width).toBe(420);

    await workspace.forgetOwnDefault();
    touchRows();
    await nextTick();
    expect(workspace.hasOwnDefault).toBe(false);
    expect(workspace.panelsFor('c3')).toEqual(startingPanels());
    expect(workspace.panelsFor('c1').left.tabs).toEqual(['chat.lore']);
  });

  it('keeps the active tab of the start when only a side is folded', () => {
    const start = startingPanels({ left: { tabs: ['chat.lore', 'chat.card'], active: 'chat.card' } });
    expect(mergeChatPanels({ left: { collapsed: true } }, start).left.active).toBe('chat.card');
  });

  it('collapses both default panels below the wide breakpoint', () => {
    stubWideWindow(false);
    const workspace = useChatWorkspaceStore();
    workspace.bindChat('c1');
    expect(workspace.panelsFor('c1').left.collapsed).toBe(true);
    expect(workspace.panelsFor('c1').right.collapsed).toBe(true);
  });

  it('merges persisted layout over defaults, filters unknown ids, and clamps widths', () => {
    const workspace = useChatWorkspaceStore();
    workspace.bindChat('c1');

    setStored('chat:c1', {
      left: {
        tabs: ['chat.activity', 'chat.bogus', 'chat.activity'],
        active: 'chat.bogus',
        collapsed: true,
        width: 999,
      },
      right: {
        tabs: ['chat.context', 'chat.media'],
        active: 'chat.media',
        collapsed: false,
        width: 'bad',
      },
    });
    const merged = workspace.panelsFor('c1');
    expect(merged.left).toEqual({
      tabs: ['chat.activity'],
      active: 'chat.activity',
      collapsed: true,
      width: PANEL_MAX_WIDTH,
    });
    expect(merged.right).toEqual({
      tabs: ['chat.context', 'chat.media'],
      active: 'chat.media',
      collapsed: false,
      width: PANEL_DEFAULT_WIDTH,
    });
  });

  it('falls back on malformed persisted values and rejects unknown surface ids', () => {
    expect(mergeChatPanels(null)).toEqual(startingPanels());
    expect(mergeChatPanels('oops')).toEqual(startingPanels());
    // A card with an open display starts with the State panel; a stored layout wins.
    const shown = startingPanels(null, true);
    expect(shown.right).toMatchObject({ active: 'chat.state', collapsed: false });
    expect(mergeChatPanels({ right: { collapsed: true } }, shown).right.collapsed).toBe(true);
    expect(startingPanels().right.tabs).not.toContain('chat.state');
    expect(mergeChatPanels({ left: [] }).left.collapsed).toBe(false);
    expect(mergeChatPanels({ left: { width: 10 } }).left.width).toBe(PANEL_MIN_WIDTH);

    const malformed = mergeChatPanels(
      {
        left: { tabs: ['chat.bogus', 'chat.lore', 'chat.unknown'], active: 'chat.bogus' },
        right: { tabs: ['chat.unknown'], active: 'chat.unknown', collapsed: true },
      },
    );
    expect(malformed.left).toEqual({
      tabs: ['chat.lore'],
      active: 'chat.lore',
      collapsed: false,
      width: PANEL_DEFAULT_WIDTH,
    });
    // An explicit empty persisted tab list is valid state (collapsed empty side).
    const emptySide = mergeChatPanels(
      {
        left: { tabs: [], active: 'chat.lore', collapsed: true },
        right: { tabs: ['chat.context'], active: 'chat.context', collapsed: false },
      },
    );
    expect(emptySide.left).toEqual({
      tabs: [],
      active: null,
      collapsed: true,
      width: PANEL_DEFAULT_WIDTH,
    });
  });

  it('dedupes a surface across left/right so each is placed once per workspace', () => {
    const dupLore = mergeChatPanels(
      {
        left: { tabs: ['chat.party', 'chat.media'], active: 'chat.party' },
        right: { tabs: ['chat.media', 'chat.context'], active: 'chat.media', collapsed: false },
      },
    );
    expect(dupLore.left.tabs).toEqual(['chat.party', 'chat.media']);
    expect(dupLore.right.tabs).toEqual(['chat.context']);
    expect(dupLore.right.active).toBe('chat.context');

    const contextDup = mergeChatPanels(
      {
        left: { tabs: ['chat.context'], active: 'chat.context' },
        right: { tabs: ['chat.context'], active: 'chat.context', collapsed: true },
      },
    );
    expect(contextDup.left.tabs).toEqual(['chat.context']);
    expect(contextDup.left.active).toBe('chat.context');
    expect(contextDup.right.tabs).toEqual([]);
    expect(contextDup.right.active).toBeNull();
  });
});

describe('chat workspace panel mutations + persistence', () => {
  it('toggles sides, expands an empty side onto its default surface, and persists the layout row', async () => {
    const workspace = useChatWorkspaceStore();
    workspace.bindChat('c1');

    workspace.togglePanel('c1', 'left');
    expect(workspace.panelsFor('c1').left.collapsed).toBe(true);
    expect(mocks.ui.patchValue).toHaveBeenCalledWith(
      'ui.layout',
      'panels',
      'chat:c1',
      { left: { collapsed: true } },
    );

    workspace.togglePanel('c1', 'right');
    expect(workspace.panelsFor('c1').right.collapsed).toBe(true);
    expect(workspace.panelsFor('c1').right.active).toBe('chat.activity');
  });

  it('a side can be emptied, stay open, and open empty again', () => {
    const workspace = useChatWorkspaceStore();
    workspace.bindChat('c1');

    workspace.closePanelTabs('c1', 'left');
    expect(workspace.panelsFor('c1').left).toMatchObject({ tabs: [], active: null, collapsed: false });
    expect(workspace.panelsFor('c1').right.tabs).toHaveLength(5);

    workspace.togglePanel('c1', 'left');
    workspace.togglePanel('c1', 'left');
    expect(workspace.panelsFor('c1').left).toMatchObject({ tabs: [], active: null, collapsed: false });

    workspace.placePanelTab('c1', 'left', 'chat.lore');
    expect(workspace.panelsFor('c1').left).toMatchObject({ tabs: ['chat.lore'], active: 'chat.lore' });
  });

  it('floats a tab over the chat, keeps the front one last, and puts it back on its side', () => {
    const workspace = useChatWorkspaceStore();
    workspace.bindChat('c1');
    const box = { x: 10, y: 20, width: 300, height: 200 };
    const floating = () => workspace.panelsFor('c1').floating.map(({ id }) => id);

    workspace.floatPanel('c1', { id: 'chat.party', ...box });
    expect(workspace.panelsFor('c1').left.active).toBe('chat.card');
    workspace.floatPanel('c1', { id: 'chat.lore', ...box });
    expect(floating()).toEqual(['chat.party', 'chat.lore']);
    // Asking for it anywhere brings it to the front and leaves the side as it is.
    workspace.openPanelSurface('c1', 'chat.party');
    expect(floating()).toEqual(['chat.lore', 'chat.party']);
    expect(workspace.panelsFor('c1').left.active).toBe('chat.card');

    workspace.dockFloating('c1', 'chat.party');
    expect(floating()).toEqual(['chat.lore']);
    expect(workspace.panelsFor('c1').left).toMatchObject({
      tabs: ['chat.party', 'chat.card', 'chat.lore'],
      active: 'chat.party',
    });
    // Emptying a side leaves its windows; moving or closing one ends it.
    workspace.closePanelTabs('c1', 'left');
    expect(workspace.panelsFor('c1').left.tabs).toEqual(['chat.lore']);
    workspace.closePanelTab('c1', 'left', 'chat.lore');
    workspace.placePanelTab('c1', 'right', 'chat.lore');
    expect(floating()).toEqual([]);
  });

  it('drops malformed windows and those of no open tab', () => {
    const base = startingPanels();
    const good = { id: 'chat.lore', x: 1, y: 2, width: 300, height: 200 };
    const floating = [good, { ...good, id: 'chat.party', x: 'left' }, { ...good, id: 'nope' }, { ...good, id: 'chat.context' }, 7];
    expect(mergeChatPanels({ floating }, base).floating).toEqual([good]);
    expect(mergeChatPanels({ floating: 'x' }, base).floating).toEqual([]);
  });

  it('adds/activates/moves one surface per workspace and closes with active fallback', () => {
    const workspace = useChatWorkspaceStore();
    workspace.bindChat('c1');
    storeSmall('chat.party');

    workspace.placePanelTab('c1', 'left', 'chat.lore');
    expect(workspace.panelsFor('c1').left).toEqual({
      tabs: ['chat.party', 'chat.lore'],
      active: 'chat.lore',
      collapsed: false,
      width: PANEL_DEFAULT_WIDTH,
    });

    workspace.setPanelActive('c1', 'left', 'chat.party');
    expect(workspace.panelsFor('c1').left.active).toBe('chat.party');

    const writesBefore = mocks.ui.patchValue.mock.calls.length;
    workspace.setPanelActive('c1', 'left', 'chat.media');
    expect(workspace.panelsFor('c1').left.active).toBe('chat.party');
    expect(mocks.ui.patchValue).toHaveBeenCalledTimes(writesBefore);

    // Adding to the other side moves the tab (one placement per workspace).
    workspace.placePanelTab('c1', 'right', 'chat.media');
    expect(workspace.panelsFor('c1').right).toEqual({
      tabs: ['chat.activity', 'chat.media'],
      active: 'chat.media',
      collapsed: false,
      width: PANEL_DEFAULT_WIDTH,
    });

    workspace.placePanelTab('c1', 'left', 'chat.media');
    expect(workspace.panelsFor('c1').left).toEqual({
      tabs: ['chat.party', 'chat.lore', 'chat.media'],
      active: 'chat.media',
      collapsed: false,
      width: PANEL_DEFAULT_WIDTH,
    });
    expect(workspace.panelsFor('c1').right).toEqual({
      tabs: ['chat.activity'],
      active: 'chat.activity',
      collapsed: false,
      width: PANEL_DEFAULT_WIDTH,
    });

    // Placing in front of another tab keeps the rest in order.
    workspace.placePanelTab('c1', 'right', 'chat.context', 'chat.activity');
    expect(workspace.panelsFor('c1').right).toEqual({
      tabs: ['chat.context', 'chat.activity'],
      active: 'chat.context',
      collapsed: false,
      width: PANEL_DEFAULT_WIDTH,
    });

    // Move tab to the other side: source fixes active, target activates + expands.
    workspace.movePanelTab('c1', 'left', 'chat.media');
    expect(workspace.panelsFor('c1').left).toEqual({
      tabs: ['chat.party', 'chat.lore'],
      active: 'chat.lore',
      collapsed: false,
      width: PANEL_DEFAULT_WIDTH,
    });
    expect(workspace.panelsFor('c1').right).toEqual({
      tabs: ['chat.context', 'chat.activity', 'chat.media'],
      active: 'chat.media',
      collapsed: false,
      width: PANEL_DEFAULT_WIDTH,
    });

    // Closing the active tab picks the adjacent remaining tab.
    workspace.closePanelTab('c1', 'right', 'chat.media');
    expect(workspace.panelsFor('c1').right).toEqual({
      tabs: ['chat.context', 'chat.activity'],
      active: 'chat.activity',
      collapsed: false,
      width: PANEL_DEFAULT_WIDTH,
    });

    // Closing the last tab collapses the side and clears active.
    workspace.closePanelTab('c1', 'right', 'chat.context');
    workspace.closePanelTab('c1', 'right', 'chat.activity');
    expect(workspace.panelsFor('c1').right).toEqual({
      tabs: [],
      active: null,
      collapsed: true,
      width: PANEL_DEFAULT_WIDTH,
    });
    expect(mocks.ui.patchValue).toHaveBeenLastCalledWith(
      'ui.layout',
      'panels',
      'chat:c1',
      expect.objectContaining({
        right: { tabs: [], active: null, collapsed: true, width: PANEL_DEFAULT_WIDTH },
      }),
    );
  });

  it('shows a change until the mirror has it, then what is stored', async () => {
    const workspace = useChatWorkspaceStore();
    workspace.bindChat('c1');
    let finish!: (ok: boolean) => void;
    mocks.ui.patchValue.mockImplementationOnce(
      () => new Promise<boolean>((resolve) => (finish = resolve)),
    );
    workspace.togglePanel('c1', 'left');
    touchRows();
    await nextTick();
    expect(workspace.panelsFor('c1').left.collapsed).toBe(true);

    // The write ended; another window stored a layout of its own meanwhile.
    finish(true);
    await nextTick();
    setStored('chat:c1', {
      left: { tabs: ['chat.lore'], active: 'chat.lore', collapsed: false, width: 300 },
    });
    touchRows();
    await nextTick();
    expect(workspace.panelsFor('c1').left).toEqual({
      tabs: ['chat.lore'],
      active: 'chat.lore',
      collapsed: false,
      width: 300,
    });
  });

  it('keeps a change made while an earlier one is being written', async () => {
    const workspace = useChatWorkspaceStore();
    workspace.bindChat('c1');
    storeSmall();
    workspace.openPanelSurface('c1', 'chat.media');
    workspace.openPanelSurface('c1', 'chat.context');
    await nextTick();
    touchRows();
    await nextTick();
    expect(workspace.panelsFor('c1').right.tabs).toEqual([
      'chat.activity',
      'chat.media',
      'chat.context',
    ]);
  });

  it('applies panel widths locally immediately and debounces persistence (~250ms)', () => {
    vi.useFakeTimers();
    const workspace = useChatWorkspaceStore();
    workspace.bindChat('c1');
    mocks.ui.patchValue.mockClear();

    workspace.setPanelWidth('c1', 'left', 400);
    expect(workspace.panelsFor('c1').left.width).toBe(400);
    workspace.setPanelWidth('c1', 'left', 430);
    expect(workspace.panelsFor('c1').left.width).toBe(430);
    expect(mocks.ui.patchValue).not.toHaveBeenCalled();

    vi.advanceTimersByTime(249);
    expect(mocks.ui.patchValue).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(mocks.ui.patchValue).toHaveBeenCalledTimes(1);
    expect(mocks.ui.patchValue).toHaveBeenLastCalledWith(
      'ui.layout',
      'panels',
      'chat:c1',
      { left: { width: 430 } },
    );
  });

  it('clamps widths to 224..640 and flushes pending width writes', () => {
    vi.useFakeTimers();
    const workspace = useChatWorkspaceStore();
    workspace.bindChat('c1');
    mocks.ui.patchValue.mockClear();

    workspace.setPanelWidth('c1', 'left', 10_000);
    expect(workspace.panelsFor('c1').left.width).toBe(PANEL_MAX_WIDTH);
    workspace.setPanelWidth('c1', 'right', 1);
    expect(workspace.panelsFor('c1').right.width).toBe(PANEL_MIN_WIDTH);

    workspace.flushPendingWidths();
    expect(mocks.ui.patchValue).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(500);
    expect(mocks.ui.patchValue).toHaveBeenCalledTimes(1);
  });

  it('clears pending debounced width timers when the store scope is disposed', () => {
    vi.useFakeTimers();
    const workspace = useChatWorkspaceStore();
    workspace.bindChat('c1');
    mocks.ui.patchValue.mockClear();

    workspace.setPanelWidth('c1', 'left', 400);
    expect(mocks.ui.patchValue).not.toHaveBeenCalled();
    workspace.$dispose();
    vi.advanceTimersByTime(500);
    expect(mocks.ui.patchValue).not.toHaveBeenCalled();
  });
});

describe('chat workspace openPanelSurface side rules', () => {
  it('activates/uncollapses placed surfaces idempotently and adds unplaced ones on their mapped side', () => {
    const workspace = useChatWorkspaceStore();
    workspace.bindChat('c1');
    storeSmall();
    mocks.ui.patchValue.mockClear();

    // Activity is the default right active tab: opening it brings the side back.
    workspace.togglePanel('c1', 'right');
    mocks.ui.patchValue.mockClear();
    workspace.openPanelSurface('c1', 'chat.activity');
    expect(workspace.panelsFor('c1').right).toEqual({
      tabs: ['chat.activity'],
      active: 'chat.activity',
      collapsed: false,
      width: PANEL_DEFAULT_WIDTH,
    });
    expect(mocks.ui.patchValue).toHaveBeenCalledTimes(1);
    // Idempotent re-open does not write again.
    workspace.openPanelSurface('c1', 'chat.activity');
    expect(mocks.ui.patchValue).toHaveBeenCalledTimes(1);

    // Party/Lore map to left; context/media/activity map to right.
    workspace.openPanelSurface('c1', 'chat.party');
    expect(workspace.panelsFor('c1').left).toEqual({
      tabs: ['chat.lore', 'chat.party'],
      active: 'chat.party',
      collapsed: false,
      width: PANEL_DEFAULT_WIDTH,
    });

    workspace.openPanelSurface('c1', 'chat.context');
    expect(workspace.panelsFor('c1').right).toEqual({
      tabs: ['chat.activity', 'chat.context'],
      active: 'chat.context',
      collapsed: false,
      width: PANEL_DEFAULT_WIDTH,
    });

    // Explicit side moves an already placed surface (one placement per workspace).
    workspace.openPanelSurface('c1', 'chat.context', { side: 'left' });
    expect(workspace.panelsFor('c1').left).toEqual({
      tabs: ['chat.lore', 'chat.party', 'chat.context'],
      active: 'chat.context',
      collapsed: false,
      width: PANEL_DEFAULT_WIDTH,
    });
    expect(workspace.panelsFor('c1').right).toEqual({
      tabs: ['chat.activity'],
      active: 'chat.activity',
      collapsed: false,
      width: PANEL_DEFAULT_WIDTH,
    });

    expect(mocks.ui.patchValue).toHaveBeenLastCalledWith(
      'ui.layout',
      'panels',
      'chat:c1',
      expect.objectContaining({
        left: expect.objectContaining({ active: 'chat.context' }),
        right: { tabs: ['chat.activity'], active: 'chat.activity', collapsed: false, width: PANEL_DEFAULT_WIDTH },
      }),
    );
  });

  it('activates an existing side when a placed surface is opened without an explicit side', () => {
    const workspace = useChatWorkspaceStore();
    workspace.bindChat('c1');
    storeSmall('chat.party');

    workspace.placePanelTab('c1', 'left', 'chat.context');
    workspace.togglePanel('c1', 'left');
    expect(workspace.panelsFor('c1').left.collapsed).toBe(true);
    workspace.togglePanel('c1', 'left');
    workspace.setPanelActive('c1', 'left', 'chat.context');

    // Opening context finds it in left (not its mapped right side).
    workspace.openPanelSurface('c1', 'chat.context');
    expect(workspace.panelsFor('c1').left.active).toBe('chat.context');
    expect(workspace.panelsFor('c1').left.collapsed).toBe(false);
    expect(workspace.panelsFor('c1').right.tabs).toEqual(['chat.activity']);
  });

  it('ignores unknown surface ids in adds and opens without writing', () => {
    const workspace = useChatWorkspaceStore();
    workspace.bindChat('c1');
    storeSmall();
    mocks.ui.patchValue.mockClear();

    workspace.openPanelSurface('c1', 'chat.bogus');
    workspace.placePanelTab('c1', 'left', 'chat.bogus');
    workspace.movePanelTab('c1', 'left', 'chat.bogus');
    expect(mocks.ui.patchValue).not.toHaveBeenCalled();
    expect(workspace.panelsFor('c1').left.tabs).toEqual(['chat.lore']);
  });
});

describe('chat workspace eviction', () => {
  it('evicts per-chat panel caches, active binding, transient state, and pending timers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const workspace = useChatWorkspaceStore();
    workspace.bindChat('c1');
    workspace.askSearch('c1', 'needle');
    mocks.chat.rows = [makeRow('r1', 1), makeRow('r2', 2)];
    workspace.setSelectionMode(true);
    workspace.toggleRow('r1');
    workspace.setPanelWidth('c1', 'left', 400);
    expect(workspace.panelsFor('c1').left.width).toBe(400);

    workspace.evictChat('c1');
    expect(workspace.activeChatId).toBeNull();
    expect(workspace.searchAsked).toBeNull();
    expect(workspace.selectionMode).toBe(false);
    expect(workspace.selectedIds).toEqual([]);
    expect(workspace.panelsFor('c1').left.width).toBe(PANEL_DEFAULT_WIDTH);

    // The debounced width write never fires.
    await vi.advanceTimersByTimeAsync(PANEL_WIDTH_DEBOUNCE_MS + 20);
    await nextTick();
    expect(mocks.ui.patchValue).not.toHaveBeenCalled();

    // Other chats keep their local panel state.
    workspace.bindChat('c2');
    workspace.setPanelWidth('c2', 'left', 420);
    workspace.evictChat('c1');
    expect(workspace.activeChatId).toBe('c2');
    expect(workspace.panelsFor('c2').left.width).toBe(420);
  });
});

describe('chat workspace popped placeholder derivation', () => {
  it('derives popped state from the side active tab having an open window-hosted record for this chat', () => {
    const workspace = useChatWorkspaceStore();
    workspace.bindChat('c1');

    mocks.openWindowsRef.value = [
      { surface: 'chat.party', instanceKey: 'chat:c1', host: 'window', open: true },
    ];
    expect(workspace.leftPopped).toBe(true);
    expect(workspace.rightPopped).toBe(false);
    expect(workspace.panelPopped('c1', 'left')).toBe(true);
    expect(workspace.panelSurfacePopped('c1', 'chat.party')).toBe(true);

    // Records from another host never mark a panel popped.
    mocks.openWindowsRef.value = [
      { surface: 'chat.party', instanceKey: 'chat:c1', host: 'panel', open: true },
    ];
    expect(workspace.leftPopped).toBe(false);
    expect(workspace.panelSurfacePopped('c1', 'chat.party')).toBe(false);

    // Unknown active tab only counts when it is the active surface.
    mocks.openWindowsRef.value = [
      { surface: 'chat.activity', instanceKey: 'chat:c1', host: 'window', open: true },
    ];
    expect(workspace.leftPopped).toBe(false);
    expect(workspace.rightPopped).toBe(true);

    // A different chat's instance does not mark this chat's panel popped.
    mocks.openWindowsRef.value = [
      { surface: 'chat.activity', instanceKey: 'chat:c2', host: 'window', open: true },
    ];
    expect(workspace.rightPopped).toBe(false);

    // Closed records (open:false) do not mark the panel popped.
    mocks.openWindowsRef.value = [
      { surface: 'chat.activity', instanceKey: 'chat:c1', host: 'window', open: false },
    ];
    expect(workspace.rightPopped).toBe(false);

    // Placeholder is for the popped active tab only, not any open tab.
    workspace.placePanelTab('c1', 'left', 'chat.lore');
    expect(workspace.panelsFor('c1').left.active).toBe('chat.lore');
    mocks.openWindowsRef.value = [
      { surface: 'chat.party', instanceKey: 'chat:c1', host: 'window', open: true },
    ];
    expect(workspace.leftPopped).toBe(false);
    mocks.openWindowsRef.value = [
      { surface: 'chat.lore', instanceKey: 'chat:c1', host: 'window', open: true },
    ];
    expect(workspace.leftPopped).toBe(true);
  });

  it('matches the surface registry instance-key derivation for every panel surface', () => {
    const workspace = useChatWorkspaceStore();
    workspace.bindChat('c1');

    for (const definition of panelSurfaces()) {
      const instanceKey = definition.instanceKey({ surfaceId: definition.id, chatId: 'c1' });
      mocks.openWindowsRef.value = [
        { surface: definition.id, instanceKey, host: 'window', open: true },
      ];
      expect(workspace.panelSurfacePopped('c1', definition.id)).toBe(true);
      // Make it the active left tab and confirm the side derivation agrees.
      workspace.openPanelSurface('c1', definition.id, { side: 'left' });
      expect(workspace.panelsFor('c1').left.active).toBe(definition.id);
      expect(workspace.panelPopped('c1', 'left')).toBe(true);
    }
  });
});
