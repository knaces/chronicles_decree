// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';
import { flushPromises } from '@vue/test-utils';

const h = vi.hoisted(() => ({
  focusOrReopenSurfaceWindow: vi.fn(),
  closeTrackedSurfaceWindow: vi.fn(),
  dockSurfaceWindow: vi.fn(),
  openSurfaceWindow: vi.fn(),
  getSurface: vi.fn(),
  panelList: [] as unknown[],
  applyDockIntent: vi.fn(),
  suppressOwnWindowIntent: vi.fn(),
  releaseOwnWindowIntent: vi.fn(),
  createWindowDockRuntime: vi.fn(),
  dockRuntime: null as any,
  route: null as any,
  router: null as any,
  toastAdd: vi.fn(),
  workspace: null as any,
  ui: null as any,
  connections: null as any,
}));

vi.mock('@nuxt/ui/composables/useToast', () => ({
  useToast: () => ({ add: h.toastAdd }),
}));

vi.mock('vue-router', () => ({
  useRoute: () => h.route,
  useRouter: () => h.router,
}));

vi.mock('@/app/window-intents', () => ({
  applyDockIntent: (...args: unknown[]) => h.applyDockIntent(...args),
  createWindowDockRuntime: (...args: unknown[]) => h.createWindowDockRuntime(...args),
  suppressOwnWindowIntent: (...args: unknown[]) => h.suppressOwnWindowIntent(...args),
  releaseOwnWindowIntent: (...args: unknown[]) => h.releaseOwnWindowIntent(...args),
}));

vi.mock('@/surfaces', () => ({
  chatInstanceKey: (ctx?: { chatId?: string }) =>
    ctx?.chatId ? `chat:${ctx.chatId}` : 'profile',
  closeTrackedSurfaceWindow: (...args: unknown[]) => h.closeTrackedSurfaceWindow(...args),
  dockSurfaceWindow: (...args: unknown[]) => h.dockSurfaceWindow(...args),
  focusOrReopenSurfaceWindow: (...args: unknown[]) => h.focusOrReopenSurfaceWindow(...args),
  getSurface: (...args: unknown[]) => h.getSurface(...args),
  isRestorableWindowRecord: (record: { open?: boolean; host?: string } | null | undefined) =>
    record?.open === true && record?.host === 'window',
  openSurfaceWindow: (...args: unknown[]) => h.openSurfaceWindow(...args),
  panelSurfaces: () => h.panelList,
  windowOpenFailureNotice: (
    failure: { reason: string },
    label?: string,
  ) => ({
    title: failure.reason === 'blocked' ? 'Popup blocked' : 'Window unavailable',
    description: `${label ?? 'This window'} (${failure.reason})`,
    color: failure.reason === 'blocked' ? 'warning' : 'error',
  }),
}));

vi.mock('@/stores', () => ({
  useChatWorkspaceStore: () => h.workspace,
  useUiStateStore: () => h.ui,
  useConnectionsStore: () => h.connections,
}));

import { panelTabFor, panelTabsFor, useChatWorkspacePanels } from '../chatWorkspace';
import { icons } from '@/design/icons';

function makePanels() {
  return reactive({
    left: {
      tabs: ['chat.party', 'chat.lore'],
      active: 'chat.party' as string | null,
      collapsed: false,
      width: 320,
    },
    right: {
      tabs: ['chat.context'],
      active: 'chat.context' as string | null,
      collapsed: true,
      width: 320,
    },
  });
}

function snapshotPanels() {
  return JSON.parse(JSON.stringify(h.workspace.panelsFor('c1')));
}

beforeEach(() => {
  vi.clearAllMocks();
  h.getSurface.mockReset();
  h.getSurface.mockReturnValue(undefined);
  h.panelList = [];
  const panels = makePanels();
  h.workspace = reactive({
    panelsFor: vi.fn((_chatId: string) => panels),
  });
  h.route = reactive({
    name: 'chat',
    params: { id: 'c1' } as Record<string, unknown>,
  });
  h.router = { push: vi.fn(async () => undefined) };
  h.ui = reactive({
    openWindows: [] as unknown[],
    recordWindowClosed: vi.fn(async () => true),
  });
  h.connections = { select: vi.fn() };
  h.dockRuntime = {
    currentChatId: vi.fn(() => 'c1'),
    pushPath: vi.fn(),
    openPanelSurface: vi.fn(),
    selectConnection: vi.fn(),
  };
  h.createWindowDockRuntime.mockReturnValue(h.dockRuntime);
  h.focusOrReopenSurfaceWindow.mockReturnValue({
    ok: true,
    window: {} as Window,
    reopened: false,
  });
  h.closeTrackedSurfaceWindow.mockReturnValue(true);
  h.openSurfaceWindow.mockReturnValue({ ok: true, window: {} as Window });
  h.ui.recordWindowClosed.mockResolvedValue(true);
});

describe('chat workspace panel tabs', () => {
  it('reads panel tab icons from the surface definition with a list fallback', () => {
    const partyDef = {
      id: 'chat.party',
      hosts: ['panel'],
      title: () => 'Party',
      icon: icons.user,
      instanceKey: () => 'chat:c1',
    };
    const plainDef = {
      id: 'chat.notes',
      hosts: ['panel'],
      title: () => 'Notes',
      instanceKey: () => 'profile',
    };
    h.getSurface.mockImplementation((id: string) =>
      id === 'chat.party' ? partyDef : id === 'chat.notes' ? plainDef : undefined,
    );
    h.panelList = [partyDef, plainDef];

    expect(panelTabFor('chat.party', 'c1')).toEqual({
      id: 'chat.party',
      label: 'Party',
      icon: icons.user,
    });
    expect(panelTabFor('chat.notes', 'c1')).toEqual({
      id: 'chat.notes',
      label: 'Notes',
      icon: icons.list,
    });
    expect(panelTabFor('unknown.surface', 'c1')).toBeNull();
    expect(panelTabsFor('c1')).toEqual([
      { id: 'chat.party', label: 'Party', icon: icons.user },
      { id: 'chat.notes', label: 'Notes', icon: icons.list },
    ]);
  });
});

describe('chat workspace panel focus, reopen, and dock', () => {
  it('focuses the tracked popup window and leaves the panel layout untouched', () => {
    const api = useChatWorkspacePanels();
    const before = snapshotPanels();

    api.focusPanel('c1', 'left');

    expect(h.focusOrReopenSurfaceWindow).toHaveBeenCalledWith('chat.party', 'chat:c1');
    expect(h.ui.recordWindowClosed).not.toHaveBeenCalled();
    expect(h.closeTrackedSurfaceWindow).not.toHaveBeenCalled();
    expect(h.dockSurfaceWindow).not.toHaveBeenCalled();
    expect(h.toastAdd).not.toHaveBeenCalled();
    expect(snapshotPanels()).toEqual(before);
  });

  it('reopens an untracked popped window from its record context without tombstoning', () => {
    h.focusOrReopenSurfaceWindow.mockReturnValueOnce({
      ok: true,
      window: {} as Window,
      reopened: true,
    });
    const api = useChatWorkspacePanels();
    const before = snapshotPanels();

    api.focusPanel('c1', 'left');

    expect(h.focusOrReopenSurfaceWindow).toHaveBeenCalledWith('chat.party', 'chat:c1');
    expect(h.toastAdd).not.toHaveBeenCalled();
    expect(h.closeTrackedSurfaceWindow).not.toHaveBeenCalled();
    expect(h.dockSurfaceWindow).not.toHaveBeenCalled();
    expect(h.ui.recordWindowClosed).not.toHaveBeenCalled();
    expect(snapshotPanels()).toEqual(before);
  });

  it('shows a notice when focus/reopen fails instead of silently tombstoning the record', () => {
    h.focusOrReopenSurfaceWindow.mockReturnValueOnce({ ok: false, reason: 'blocked' });
    const api = useChatWorkspacePanels();

    api.focusPanel('c1', 'left');

    expect(h.toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Popup blocked',
        color: 'warning',
        description: expect.stringContaining('chat.party'),
      }),
    );
    expect(h.closeTrackedSurfaceWindow).not.toHaveBeenCalled();
    expect(h.dockSurfaceWindow).not.toHaveBeenCalled();
    expect(h.ui.recordWindowClosed).not.toHaveBeenCalled();
  });

  it('derives panel instance keys from the surface registry instead of a hardcoded chat key', () => {
    h.getSurface.mockReturnValue({
      id: 'chat.context',
      hosts: ['panel'],
      title: () => 'Context',
      instanceKey: () => 'chat:c1:turn:4',
    });
    const api = useChatWorkspacePanels();

    api.focusPanel('c1', 'right');

    expect(h.focusOrReopenSurfaceWindow).toHaveBeenCalledWith('chat.context', 'chat:c1:turn:4');
  });

  it('docks from the main placeholder: closes the tracked popup, applies the dock target directly, suppresses own handling, and writes one dock tombstone', async () => {
    h.ui.openWindows = [
      { surface: 'chat.party', instanceKey: 'chat:c1', host: 'window', open: true },
    ];
    const api = useChatWorkspacePanels();
    const before = snapshotPanels();

    expect(h.createWindowDockRuntime).toHaveBeenCalledWith(
      h.route,
      h.router,
      h.workspace,
      h.connections,
    );

    api.dockPanel('c1', 'left');

    expect(h.suppressOwnWindowIntent).toHaveBeenCalledWith('chat.party', 'chat:c1');
    expect(h.applyDockIntent).toHaveBeenCalledWith(
      'chat.party',
      { surfaceId: 'chat.party', chatId: 'c1' },
      h.dockRuntime,
    );
    expect(h.ui.recordWindowClosed).toHaveBeenCalledTimes(1);
    expect(h.ui.recordWindowClosed).toHaveBeenCalledWith('chat.party', 'chat:c1', 'dock');
    expect(h.focusOrReopenSurfaceWindow).not.toHaveBeenCalled();
    expect(h.openSurfaceWindow).not.toHaveBeenCalled();
    expect(snapshotPanels()).toEqual(before);
    await flushPromises();
    expect(h.closeTrackedSurfaceWindow).toHaveBeenCalledWith('chat.party', 'chat:c1');
    expect(h.releaseOwnWindowIntent).not.toHaveBeenCalled();
  });

  it('releases the own-write suppression when the dock tombstone write does not accept', async () => {
    h.ui.openWindows = [
      { surface: 'chat.context', instanceKey: 'chat:c1', host: 'window', open: true },
    ];
    h.ui.recordWindowClosed.mockResolvedValueOnce(false);
    const api = useChatWorkspacePanels();

    api.dockPanel('c1', 'right');
    await flushPromises();

    expect(h.suppressOwnWindowIntent).toHaveBeenCalledWith('chat.context', 'chat:c1');
    expect(h.releaseOwnWindowIntent).toHaveBeenCalledWith('chat.context', 'chat:c1');
    expect(h.closeTrackedSurfaceWindow).toHaveBeenCalledWith('chat.context', 'chat:c1');
  });

  it('ignores non-restorable window records when deciding whether to suppress the dock watcher', async () => {
    h.ui.openWindows = [
      { surface: 'chat.party', instanceKey: 'chat:c1', host: 'panel', open: true },
      { surface: 'chat.party', instanceKey: 'chat:c1', host: 'window', open: false },
    ];
    const api = useChatWorkspacePanels();

    api.dockPanel('c1', 'left');
    await flushPromises();

    expect(h.suppressOwnWindowIntent).not.toHaveBeenCalled();
    expect(h.closeTrackedSurfaceWindow).toHaveBeenCalledWith('chat.party', 'chat:c1');
    expect(h.ui.recordWindowClosed).toHaveBeenCalledWith('chat.party', 'chat:c1', 'dock');
  });

  it('docks without an open record without suppressing the watcher', async () => {
    const api = useChatWorkspacePanels();
    const before = snapshotPanels();

    api.dockPanel('c1', 'right');
    await flushPromises();

    expect(h.suppressOwnWindowIntent).not.toHaveBeenCalled();
    expect(h.closeTrackedSurfaceWindow).toHaveBeenCalledWith('chat.context', 'chat:c1');
    expect(h.applyDockIntent).toHaveBeenCalledWith(
      'chat.context',
      { surfaceId: 'chat.context', chatId: 'c1' },
      h.dockRuntime,
    );
    expect(h.ui.recordWindowClosed).toHaveBeenCalledWith('chat.context', 'chat:c1', 'dock');
    expect(h.releaseOwnWindowIntent).not.toHaveBeenCalled();
    expect(snapshotPanels()).toEqual(before);
  });

  it('pops the active panel surface to a window and surfaces blocked results as a toast', () => {
    const api = useChatWorkspacePanels();
    const success = api.popoutPanel('c1', 'left');
    expect(success).toEqual({ ok: true, window: expect.any(Object) });
    expect(h.openSurfaceWindow).toHaveBeenCalledWith('chat.party', {
      surfaceId: 'chat.party',
      chatId: 'c1',
    });
    expect(h.toastAdd).not.toHaveBeenCalled();

    h.openSurfaceWindow.mockReturnValueOnce({ ok: false, reason: 'blocked' });
    const blocked = api.popoutPanel('c1', 'left');
    expect(blocked).toEqual({ ok: false, reason: 'blocked' });
    expect(h.toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Popup blocked',
        color: 'warning',
        description: expect.stringContaining('chat.party'),
      }),
    );
  });

  it('is a no-op when the chat id or active surface is absent', () => {
    const api = useChatWorkspacePanels();
    const panels = h.workspace.panelsFor('c1');
    panels.right.active = null;

    expect(api.popoutPanel('', 'left')).toBeNull();
    expect(api.popoutPanel('c1', 'right')).toBeNull();
    api.focusPanel('', 'left');
    api.dockPanel('', 'left');
    api.focusPanel('c1', 'right');
    api.dockPanel('c1', 'right');

    expect(h.openSurfaceWindow).not.toHaveBeenCalled();
    expect(h.focusOrReopenSurfaceWindow).not.toHaveBeenCalled();
    expect(h.closeTrackedSurfaceWindow).not.toHaveBeenCalled();
    expect(h.dockSurfaceWindow).not.toHaveBeenCalled();
    expect(h.applyDockIntent).not.toHaveBeenCalled();
    expect(h.ui.recordWindowClosed).not.toHaveBeenCalled();
    expect(panels.right).toEqual({
      tabs: ['chat.context'],
      active: null,
      collapsed: true,
      width: 320,
    });
  });
});
