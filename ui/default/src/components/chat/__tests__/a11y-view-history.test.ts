// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import ChatView from '@/views/ChatView.vue';
import ChatHistory from '../ChatHistory.vue';
import {
  makeRow,
  makeTurn,
  openVueTestPlugin,
} from './a11y-fixtures';

const h = vi.hoisted(() => ({
  chat: null as any,
  route: null as any,
  openOverlay: null as any,
  openChatSettings: null as any,
  openContextInspector: null as any,
  openExtensionViewer: null as any,
  ui: null as any,
  jobs: null as any,
  push: null as any,
}));

vi.mock('vue-router', async () => {
  const { reactive } = await import('vue');
  const route = reactive({
    name: 'chat',
    path: '/chat/c1',
    params: { id: 'c1' } as Record<string, string>,
    query: {} as Record<string, unknown>,
    meta: {} as Record<string, unknown>,
  });
  h.route = route;
  h.push = vi.fn(async () => undefined);
  return {
    useRoute: () => route,
    useRouter: () => ({ push: h.push, replace: vi.fn(async () => undefined) }),
    RouterLink: {
      name: 'RouterLink',
      props: { to: { type: [String, Object], default: '' } },
      template: '<a><slot /></a>',
    },
  };
});

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const chat = reactive({
    activeChatId: 'c1' as string | null,
    chat: { name: 'The Tavern' } as Record<
      string,
      unknown
    > | null,
    loading: false,
    error: null as Record<string, unknown> | null,
    isGenerating: false,
    jobErrorNotice: null as Record<string, unknown> | null,
    turns: [] as unknown[],
    rows: [] as unknown[],
    images: [] as unknown[],
    olderRowsLoading: false,
    hasMoreRows: false,
    resyncing: false,
    actionError: null as unknown,
    textJobs: [] as unknown[],
    connectionOverrideId: null as string | null,
    normalChatDefaultConnectionId: null as string | null,
    setConnection: vi.fn(async () => true),
    openChat: vi.fn(async (_id: string) => null),
    closeChat: vi.fn(),
    loadOlderRows: vi.fn(async () => []),
    deleteRowsRange: vi.fn(async () => true),
    resyncChat: vi.fn(async () => null),
    branchFrom: vi.fn(async () => null),
    party: { members: [] } as { members: unknown[] },
    starred: [] as unknown[],
  });
  h.chat = chat;
  const settings = {
    loaded: false,
    connections: [] as unknown[],
    apis: [] as unknown[],
    secrets: [] as unknown[],
    defaultConnectionForRole: () => null,
    connectionById: () => undefined,
  };
  const jobs = reactive({
    queuedJobs: [] as unknown[],
    activeCount: 0,
  });
  const ui = reactive({
    layout: { leftRailOpen: true, rightRailOpen: true },
    toggleRail: vi.fn(async () => undefined),
  });
  h.jobs = jobs;
  h.ui = ui;
  return {
    useChatStore: () => chat,
    useSettingsStore: () => settings,
    useJobsStore: () => jobs,
    useUiStateStore: () => ui,
  };
});

vi.mock('@/surfaces', () => {
  const openOverlay = vi.fn();
  const openChatSettings = vi.fn();
  const openContextInspector = vi.fn();
  const openExtensionViewer = vi.fn();
  h.openOverlay = openOverlay;
  h.openChatSettings = openChatSettings;
  h.openContextInspector = openContextInspector;
  h.openExtensionViewer = openExtensionViewer;
  return { openOverlay, openChatSettings, openContextInspector, openExtensionViewer };
});

vi.mock('@/components/chat/Composer.vue', () => ({
  default: {
    name: 'Composer',
    props: ['selectionMode'],
    emits: ['update:selectionMode', 'open-search'],
    template: '<div />',
  },
}));
vi.mock('@/components/chat/SearchStrip.vue', () => ({
  default: {
    name: 'SearchStrip',
    props: ['initialQuery'],
    emits: ['close'],
    template: '<div />',
  },
}));
vi.mock('@/components/chat/StaleBanner.vue', () => ({
  default: { name: 'StaleBanner', template: '<div />' },
}));
vi.mock('@/components/chat/TurnBlock.vue', () => ({
  default: {
    name: 'TurnBlock',
    props: ['turn', 'images', 'selectionMode', 'selectedIds'],
    emits: ['toggle-select'],
    template: '<div />',
  },
}));
vi.mock('@/components/chat/TurnErrorNotice.vue', () => ({
  default: { name: 'TurnErrorNotice', template: '<div />' },
}));

enableAutoUnmount(afterEach);

class NoopIntersectionObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  takeRecords(): [] {
    return [];
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(h.chat, {
    activeChatId: 'c1',
    chat: { name: 'The Tavern' },
    loading: false,
    error: null,
    isGenerating: false,
    jobErrorNotice: null,
    turns: [],
    rows: [],
    images: [],
    olderRowsLoading: false,
    hasMoreRows: false,
    resyncing: false,
    actionError: null,
    chatHealth: 'ok',
    party: { members: [] },
    starred: [],
  });
  h.jobs.queuedJobs = [];
  h.jobs.activeCount = 0;
  h.ui.layout.leftRailOpen = true;
  h.ui.layout.rightRailOpen = true;
  h.chat.branchFrom = vi.fn(async () => null);
  h.route.name = 'chat';
  h.route.path = '/chat/c1';
  h.route.params = { id: 'c1' };
  h.route.query = {};
  vi.stubGlobal('IntersectionObserver', NoopIntersectionObserver);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const chatHistoryStub = {
  name: 'ChatHistory',
  props: ['selectionMode'],
  emits: ['update:selectionMode'],
  template: '<div />',
};

function mountChatView() {
  return mount(ChatView, {
    global: {
      plugins: [openVueTestPlugin],
      stubs: { ChatHistory: chatHistoryStub },
    },
  });
}

function mountHistory(selectionMode = false) {
  return mount(ChatHistory, {
    props: { selectionMode },
    global: { plugins: [openVueTestPlugin] },
  });
}

function makeErrorNotice(jobId: string, message: string) {
  return { jobId, message, code: 'upstream', requestId: 'req-1', job: {} };
}

describe('ChatView live-region announcements', () => {
  it('announces generation start and finish through a polite status region', async () => {
    const wrapper = mountChatView();
    const region = () => wrapper.find('[role="status"][aria-atomic="true"]');
    expect(region().exists()).toBe(true);
    expect(region().attributes('aria-live')).toBe('polite');
    expect(region().text().trim()).toBe('');
    expect(h.chat.openChat).toHaveBeenCalledWith('c1');

    h.chat.isGenerating = true;
    await nextTick();
    expect(region().text().trim()).toBe('Generation started');

    h.chat.isGenerating = false;
    await nextTick();
    expect(region().text().trim()).toBe('Generation finished');
  });

  it('announces failures with the error message, deduplicates job ids, and reflects transition errors', async () => {
    const wrapper = mountChatView();
    const region = () => wrapper.find('[role="status"][aria-atomic="true"]');

    h.chat.jobErrorNotice = makeErrorNotice('job-1', 'Upstream timeout');
    await nextTick();
    expect(region().text().trim()).toBe('Generation failed: Upstream timeout');

    h.chat.jobErrorNotice = makeErrorNotice('job-1', 'Duplicate notice');
    await nextTick();
    expect(region().text().trim()).toBe('Generation failed: Upstream timeout');

    h.chat.jobErrorNotice = makeErrorNotice('job-2', 'Rate limited');
    await nextTick();
    expect(region().text().trim()).toBe('Generation failed: Rate limited');

    h.chat.isGenerating = true;
    await nextTick();
    expect(region().text().trim()).toBe('Generation started');

    h.chat.isGenerating = false;
    await nextTick();
    expect(region().text().trim()).toBe('Generation failed: Rate limited');
  });

  it('exposes a busy loading status region instead of the chat log while opening', () => {
    h.chat.loading = true;
    h.chat.chat = null;
    const wrapper = mountChatView();
    const loading = wrapper.find('[role="status"][aria-busy="true"][aria-label="Loading chat"]');
    expect(loading.exists()).toBe(true);
    expect(loading.text()).toContain('Loading chat...');
    expect(wrapper.find('[role="log"]').exists()).toBe(false);
  });

  it('wires the context bar openers to surface reachability helpers', async () => {
    const row = makeRow({ id: 'row-1', position: 1 });
    h.chat.rows = [row];
    h.chat.turns = [
      { ...makeTurn('turn-1', [row]), turnOrdinal: 3 },
    ];
    const wrapper = mountChatView();
    const bar = wrapper.find('[role="group"][aria-label="Chat context"]');
    expect(bar.exists()).toBe(true);
    expect(bar.text()).toContain('Turn 3');
    expect(bar.text()).toContain('Synced');

    await wrapper.find('button[aria-label="Open context inspector"]').trigger('click');
    expect(h.openContextInspector).toHaveBeenCalledWith('c1');
    await wrapper.find('button[aria-label="Open extension data"]').trigger('click');
    expect(h.openExtensionViewer).toHaveBeenCalledWith('c1');
    await wrapper.find('button[aria-label="Open chat settings"]').trigger('click');
    expect(h.openChatSettings).toHaveBeenCalledWith('c1');
    const jump = wrapper.find('button[aria-label="Jump to latest messages"]');
    expect(jump.exists()).toBe(true);
  });

  it('shows rail toggles with badges, a turn-history trigger, and branch action priority', async () => {
    const row = makeRow({ id: 'row-2', position: 2 });
    h.chat.rows = [row];
    h.chat.turns = [{ ...makeTurn('turn-1', [row]), turnOrdinal: 2 }];
    h.chat.party = { members: [{}, {}] };
    h.chat.starred = [{}];
    h.jobs.queuedJobs = [{}];
    h.jobs.activeCount = 2;
    const wrapper = mountChatView();
    const bar = wrapper.find('[role="group"][aria-label="Chat context"]');
    const left = bar.find('button[aria-label="Toggle left rail"]');
    const right = bar.find('button[aria-label="Toggle right rail"]');
    expect(left.exists()).toBe(true);
    expect(right.exists()).toBe(true);
    expect(left.attributes('aria-pressed')).toBe('true');
    // Left rail badge total: party 2 + lore 1 + queue 1 = 4.
    expect(left.text()).toContain('4');
    expect(right.text()).toContain('2');

    await left.trigger('click');
    expect(h.ui.toggleRail).toHaveBeenCalledWith('left');

    const history = bar.find('button[aria-label="Open turn history"]');
    expect(history.exists()).toBe(true);
    expect(history.text()).toContain('1 turn');
    await history.trigger('click');
    expect(h.openOverlay).toHaveBeenCalledWith('history-search', { surfaceId: 'history-search', chatId: 'c1' });

    const branchButton = wrapper.find('button[aria-label="Branch chat from latest message"]');
    expect(branchButton.exists()).toBe(true);
    await branchButton.trigger('click');
    expect(h.chat.branchFrom).toHaveBeenCalledWith('row-2');
  });
});

describe('ChatHistory landmarks, selection, and notices', () => {
  it('exposes a labelled log whose aria-busy tracks generation', async () => {
    const wrapper = mountHistory();
    const log = wrapper.find('[role="log"]');
    expect(log.exists()).toBe(true);
    expect(log.attributes('aria-label')).toBe('Chat history');
    expect(log.attributes('aria-busy')).toBe('false');

    h.chat.isGenerating = true;
    await nextTick();
    expect(log.attributes('aria-busy')).toBe('true');

    h.chat.isGenerating = false;
    await nextTick();
    expect(log.attributes('aria-busy')).toBe('false');
  });

  it('renders a labelled selection toolbar with a polite count and exit control', async () => {
    const row = makeRow({ id: 'row-1', position: 1 });
    h.chat.rows = [row];
    h.chat.turns = [makeTurn('turn-1', [row])];
    const wrapper = mountHistory(true);

    const toolbar = wrapper.find('[role="toolbar"]');
    expect(toolbar.exists()).toBe(true);
    expect(toolbar.attributes('aria-label')).toBe('Selection actions');
    const count = toolbar.find('[role="status"][aria-live="polite"]');
    expect(count.exists()).toBe(true);
    expect(count.text().trim()).toBe('0 selected');

    const deleteButton = wrapper
      .findAll('button')
      .find((button) => button.text().trim() === 'Delete selected');
    expect(deleteButton).toBeDefined();
    expect((deleteButton?.element as HTMLButtonElement).disabled).toBe(true);
    const exitButton = wrapper
      .findAll('button')
      .find((button) => button.text().trim() === 'Exit selection');
    expect(exitButton).toBeDefined();

    const turnBlock = wrapper.findComponent({ name: 'TurnBlock' });
    expect(turnBlock.exists()).toBe(true);
    turnBlock.vm.$emit('toggle-select', 'row-1');
    await nextTick();
    expect(count.text().trim()).toBe('1 selected');
    expect((deleteButton?.element as HTMLButtonElement).disabled).toBe(false);

    await exitButton?.trigger('click');
    expect(wrapper.emitted('update:selectionMode')).toEqual([[false]]);
  });

  it('shows a jump-to-latest pill with a new-content count while unpinned and resets on jump', async () => {
    const row1 = makeRow({ id: 'row-1', position: 1 });
    h.chat.rows = [row1];
    h.chat.turns = [makeTurn('turn-1', [row1])];
    const wrapper = mountHistory();
    await nextTick();
    const scroller = wrapper.find('.chat-history');
    Object.defineProperty(scroller.element, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(scroller.element, 'clientHeight', { value: 300, configurable: true });
    Object.defineProperty(scroller.element, 'scrollTop', { value: 100, writable: true, configurable: true });
    await scroller.trigger('scroll');
    expect(wrapper.find('.chat-history__jump').exists()).toBe(false);

    const row2 = makeRow({ id: 'row-2', position: 2 });
    h.chat.rows = [row1, row2];
    h.chat.turns = [makeTurn('turn-1', [row1]), makeTurn('turn-2', [row2])];
    await nextTick();
    await nextTick();
    const pill = wrapper.find('.chat-history__jump button');
    expect(pill.exists()).toBe(true);
    expect(pill.attributes('aria-label')).toContain('new');
    expect(wrapper.find('.chat-history__jump-count').text()).toBe('1');

    await pill.trigger('click');
    await nextTick();
    expect(wrapper.find('.chat-history__jump').exists()).toBe(false);
  });

  it('announces a missing jump target in a status region', async () => {
    h.route.query = { turn: 'nonexistent-turn' };
    const wrapper = mountHistory();
    await nextTick();
    await nextTick();
    await nextTick();
    await nextTick();
    await nextTick();
    const notice = wrapper
      .findAll('[role="status"]')
      .find((node) => node.text().includes('nonexistent-turn'));
    expect(notice).toBeDefined();
    expect(notice?.text()).toContain('is not in the loaded history');
  });
});
