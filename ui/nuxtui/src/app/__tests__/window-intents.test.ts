// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, reactive } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';

const h_state = vi.hoisted(() => ({
  route: null as any,
  router: null as any,
  ui: null as any,
  workspace: null as any,
  connections: null as any,
}));

vi.mock('vue-router', () => ({
  useRoute: () => h_state.route,
  useRouter: () => h_state.router,
}));

vi.mock('@/stores', () => ({
  CONNECTION_ENTITY_KINDS: ['secret', 'api', 'connection'],
  connectionNewEntityId: (kind: string) => `${kind}:__new__`,
  useUiStateStore: () => h_state.ui,
  useChatWorkspaceStore: () => h_state.workspace,
  useConnectionsStore: () => h_state.connections,
}));

import {
  applyDockIntent,
  createWindowDockRuntime,
  releaseOwnWindowIntent,
  resetWindowIntentState,
  suppressOwnWindowIntent,
  useWindowIntentHandler,
} from '../window-intents';

enableAutoUnmount(afterEach);

interface FakeRecord {
  surface: string;
  instanceKey: string;
  host: string;
  open: boolean;
  context?: unknown;
  closeIntent?: 'close' | 'dock';
}

const HandlerHost = defineComponent({
  name: 'WindowIntentHandlerHost',
  setup() {
    useWindowIntentHandler();
    return () => h('div');
  },
});

function mountHandler() {
  return mount(HandlerHost, { attachTo: document.body });
}

function record(overrides: Partial<FakeRecord> & Pick<FakeRecord, 'surface' | 'instanceKey'>): FakeRecord {
  return { host: 'window', open: true, ...overrides };
}

async function hydrate(windows: FakeRecord[]): Promise<void> {
  h_state.ui.windows = windows;
  await nextTick();
  h_state.ui.hydrated = true;
  await nextTick();
}

async function closeRecord(index: number, overrides: Partial<FakeRecord> = {}): Promise<void> {
  h_state.ui.windows = h_state.ui.windows.map((row: FakeRecord, i: number) =>
    i === index ? { ...row, open: false, ...overrides } : row,
  );
  await nextTick();
}

beforeEach(() => {
  vi.clearAllMocks();
  resetWindowIntentState();
  h_state.route = reactive({
    name: 'chat',
    params: { id: 'current-chat' } as Record<string, unknown>,
  });
  h_state.router = { push: vi.fn(async () => undefined) };
  h_state.ui = reactive({ hydrated: false, windows: [] as FakeRecord[] });
  h_state.workspace = { openPanelSurface: vi.fn() };
  h_state.connections = { select: vi.fn() };
});

afterEach(() => {
  resetWindowIntentState();
});

describe('window intent handler hydration and close transcripts', () => {
  it('ignores pre-hydration rows and preexisting closed records, then handles only post-hydration transitions', async () => {
    mountHandler();
    h_state.ui.windows = [
      record({ surface: 'chat.party', instanceKey: 'chat:c-dock', context: { chat: 'c-dock' } }),
      record({
        surface: 'library.editor',
        instanceKey: 'entity:universe:u1',
        open: false,
        closeIntent: 'dock',
        context: { entity_kind: 'universe', entity_id: 'u1' },
      }),
    ];
    await nextTick();
    expect(h_state.router.push).not.toHaveBeenCalled();

    // Hydration completes: existing records become the baseline, no replay.
    h_state.ui.hydrated = true;
    await nextTick();
    expect(h_state.router.push).not.toHaveBeenCalled();
    expect(h_state.workspace.openPanelSurface).not.toHaveBeenCalled();
    expect(h_state.connections.select).not.toHaveBeenCalled();

    // A row appearing already closed never triggers a dock.
    h_state.ui.windows = [
      ...h_state.ui.windows,
      record({
        surface: 'chat.lore',
        instanceKey: 'chat:c-late',
        open: false,
        closeIntent: 'dock',
        context: { chat: 'c-late' },
      }),
    ];
    await nextTick();
    expect(h_state.workspace.openPanelSurface).not.toHaveBeenCalled();

    // A genuine open -> false tombstone transition is handled once.
    await closeRecord(0, { closeIntent: 'dock' });
    expect(h_state.workspace.openPanelSurface).toHaveBeenCalledTimes(1);
    expect(h_state.workspace.openPanelSurface).toHaveBeenCalledWith('c-dock', 'chat.party');
    expect(h_state.router.push).toHaveBeenCalledTimes(1);
    expect(h_state.router.push).toHaveBeenCalledWith('/chat/c-dock');
  });

  it('does nothing for close-intent tombstones (host restores reactively, no main nav/selection)', async () => {
    mountHandler();
    await hydrate([
      record({
        surface: 'library.editor',
        instanceKey: 'entity:universe:u1',
        context: { entity_kind: 'universe', entity_id: 'u1' },
      }),
      record({
        surface: 'connection.editor',
        instanceKey: 'entity:connection:conn1',
        context: { entity_kind: 'connection', entity_id: 'conn1' },
      }),
    ]);

    await closeRecord(0, { closeIntent: 'close' });
    expect(h_state.router.push).not.toHaveBeenCalled();
    expect(h_state.connections.select).not.toHaveBeenCalled();
    expect(h_state.workspace.openPanelSurface).not.toHaveBeenCalled();
  });

  it('takes the lorebooks of a chat back over the chat', async () => {
    mountHandler();
    await hydrate([record({ surface: 'chat.lorebooks', instanceKey: 'chat:c1', context: { chat: 'c1' } })]);
    await closeRecord(0, { closeIntent: 'dock' });
    expect(h_state.router.push).toHaveBeenCalledWith('/chat/c1/lorebooks');
    expect(h_state.workspace.openPanelSurface).not.toHaveBeenCalled();
  });

  it('handles library dock intent to the plural library route', async () => {
    mountHandler();
    await hydrate([
      record({
        surface: 'library.editor',
        instanceKey: 'entity:character:ch 1',
        context: { entity_kind: 'character', entity_id: 'ch 1' },
      }),
    ]);

    await closeRecord(0, { closeIntent: 'dock' });
    expect(h_state.router.push).toHaveBeenCalledWith('/library/characters/ch%201');
    expect(h_state.connections.select).not.toHaveBeenCalled();
  });

  it('handles connection dock intent to the connections route with canonical record selection', async () => {
    mountHandler();
    await hydrate([
      record({
        surface: 'connection.editor',
        instanceKey: 'entity:connection:conn1',
        context: { entity_kind: 'connection', entity_id: 'conn1' },
      }),
      record({
        surface: 'connection.editor',
        instanceKey: 'profile',
        context: { entity_kind: 'api', extra: { create: '1' } },
      }),
      record({
        surface: 'connection.editor',
        instanceKey: 'entity:secret:secret:__new__',
        context: { entity_kind: 'secret', entity_id: 'secret:__new__' },
      }),
    ]);

    await closeRecord(0, { closeIntent: 'dock' });
    expect(h_state.router.push).toHaveBeenCalledWith('/connections/connections');
    expect(h_state.connections.select).toHaveBeenLastCalledWith('connection', 'conn1');

    await closeRecord(1, { closeIntent: 'dock' });
    expect(h_state.connections.select).toHaveBeenLastCalledWith('api', 'api:__new__', true);

    await closeRecord(2, { closeIntent: 'dock' });
    expect(h_state.connections.select).toHaveBeenLastCalledWith('secret', 'secret:__new__', true);
    expect(h_state.connections.select).toHaveBeenCalledTimes(3);
    expect(h_state.router.push).toHaveBeenCalledTimes(3);
  });

  it('handles chat-scoped media dock intent to the chat route', async () => {
    mountHandler();
    await hydrate([
      record({
        surface: 'media.lightbox',
        instanceKey: 'chat:c1:image:i1',
        context: { chat: 'c1', extra: { image: 'i1' } },
      }),
    ]);

    await closeRecord(0, { closeIntent: 'dock' });
    expect(h_state.router.push).toHaveBeenCalledWith('/chat/c1');
    expect(h_state.workspace.openPanelSurface).not.toHaveBeenCalled();
    expect(h_state.connections.select).not.toHaveBeenCalled();
  });

  it('activates a panel-hosted surface without forcing route change when already on that chat', async () => {
    h_state.route.name = 'chat';
    h_state.route.params = { id: 'c1' };
    mountHandler();
    await hydrate([
      record({
        surface: 'chat.party',
        instanceKey: 'chat:c1',
        context: { chat: 'c1' },
      }),
    ]);

    await closeRecord(0, { closeIntent: 'dock' });
    expect(h_state.workspace.openPanelSurface).toHaveBeenCalledWith('c1', 'chat.party');
    expect(h_state.router.push).not.toHaveBeenCalled();
  });

  it('activates a panel-hosted surface and routes to its chat when elsewhere', async () => {
    h_state.route.name = 'library';
    h_state.route.params = {};
    mountHandler();
    await hydrate([
      record({
        surface: 'chat.context',
        instanceKey: 'chat:c9',
        context: { chat: 'c9' },
      }),
    ]);

    await closeRecord(0, { closeIntent: 'dock' });
    expect(h_state.workspace.openPanelSurface).toHaveBeenCalledWith('c9', 'chat.context');
    expect(h_state.router.push).toHaveBeenCalledWith('/chat/c9');
  });

  it('handles missing surfaces and contexts gracefully (close record only)', async () => {
    mountHandler();
    await hydrate([
      record({ surface: 'ghost.surface', instanceKey: 'x', context: { chat: 'c1' } }),
      record({ surface: 'library.editor', instanceKey: 'profile' }),
      record({ surface: 'connection.editor', instanceKey: 'profile', context: {} }),
      record({ surface: 'chat.party', instanceKey: 'profile' }),
    ]);

    await closeRecord(0, { closeIntent: 'dock' });
    await closeRecord(1, { closeIntent: 'dock' });
    await closeRecord(2, { closeIntent: 'dock' });
    await closeRecord(3, { closeIntent: 'dock' });
    expect(h_state.router.push).not.toHaveBeenCalled();
    expect(h_state.workspace.openPanelSurface).not.toHaveBeenCalled();
    expect(h_state.connections.select).not.toHaveBeenCalled();
  });

  it('suppresses own-write transitions and resumes handling later genuine docks', async () => {
    h_state.route.params = { id: 'c1' };
    mountHandler();
    await hydrate([
      record({ surface: 'chat.party', instanceKey: 'chat:c1', context: { chat: 'c1' } }),
    ]);

    suppressOwnWindowIntent('chat.party', 'chat:c1');
    await closeRecord(0, { closeIntent: 'dock' });
    expect(h_state.workspace.openPanelSurface).not.toHaveBeenCalled();
    expect(h_state.router.push).not.toHaveBeenCalled();

    // Reopen the record, then a genuine (non-main) tombstone is handled.
    h_state.ui.windows = [
      record({ surface: 'chat.party', instanceKey: 'chat:c1', context: { chat: 'c1' } }),
    ];
    await nextTick();
    await closeRecord(0, { closeIntent: 'dock' });
    expect(h_state.workspace.openPanelSurface).toHaveBeenCalledTimes(1);
    expect(h_state.workspace.openPanelSurface).toHaveBeenCalledWith('c1', 'chat.party');

    // A released suppression leaves the next transition handled.
    h_state.ui.windows = [
      record({ surface: 'chat.party', instanceKey: 'chat:c1', context: { chat: 'c1' } }),
    ];
    await nextTick();
    suppressOwnWindowIntent('chat.party', 'chat:c1');
    releaseOwnWindowIntent('chat.party', 'chat:c1');
    await closeRecord(0, { closeIntent: 'dock' });
    expect(h_state.workspace.openPanelSurface).toHaveBeenCalledTimes(2);
  });

  it('never installs the handler on the popout route', async () => {
    h_state.route.name = 'popout';
    h_state.route.params = { surface: 'chat.party' };
    mountHandler();
    await hydrate([
      record({ surface: 'chat.party', instanceKey: 'chat:c1', context: { chat: 'c1' } }),
    ]);
    await closeRecord(0, { closeIntent: 'dock' });
    expect(h_state.workspace.openPanelSurface).not.toHaveBeenCalled();
    expect(h_state.router.push).not.toHaveBeenCalled();
  });
});

describe('window dock runtime and intent application', () => {
  it('routes through an injected runtime and maps connection create and panel contexts', () => {
    const pushRouter = { push: vi.fn(async () => undefined) };
    const workspace = { openPanelSurface: vi.fn() };
    const connections = { select: vi.fn() };
    const runtime = createWindowDockRuntime(
      { name: 'chat', params: { id: 'c1' } },
      pushRouter,
      workspace,
      connections,
    );

    applyDockIntent('connection.editor', { entityKind: 'api', extra: { create: '1' } }, runtime);
    expect(pushRouter.push).toHaveBeenCalledWith('/connections/connections');
    expect(connections.select).toHaveBeenCalledWith('api', 'api:__new__', true);
    expect(workspace.openPanelSurface).not.toHaveBeenCalled();

    applyDockIntent('chat.party', { chatId: 'c1' }, runtime);
    expect(workspace.openPanelSurface).toHaveBeenCalledWith('c1', 'chat.party');
    expect(pushRouter.push).toHaveBeenCalledTimes(1);

    applyDockIntent('chat.party', { chatId: 'c2' }, runtime);
    expect(workspace.openPanelSurface).toHaveBeenLastCalledWith('c2', 'chat.party');
    expect(pushRouter.push).toHaveBeenLastCalledWith('/chat/c2');
  });
});
