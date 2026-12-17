// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import RailPanel from '@/components/shell/RailPanel.vue';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

const h = vi.hoisted(() => ({
  ui: null as any,
  chat: null as any,
  jobs: null as any,
  route: null as any,
  surfaces: null as any,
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
  return { useRoute: () => route };
});

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const ui = reactive({
    layout: {
      leftRailOpen: true,
      rightRailOpen: true,
      leftRailSurface: undefined as string | undefined,
      rightRailSurface: undefined as string | undefined,
      workspacePrefs: {} as Record<string, unknown>,
    },
    openWindows: [] as Array<Record<string, unknown>>,
    setRailSurface: vi.fn(async () => true),
    setRailOpen: vi.fn(async () => true),
    setWorkspacePref: vi.fn(async () => true),
    toggleRail: vi.fn(async () => true),
  });
  const chat = reactive({
    party: { members: [] as unknown[] },
    starred: [] as unknown[],
    images: [] as Array<{ status: string }>,
    isGenerating: false,
  });
  const jobs = reactive({
    queuedJobs: [] as unknown[],
    activeCount: 0,
  });
  h.ui = ui;
  h.chat = chat;
  h.jobs = jobs;
  return {
    useUiStateStore: () => ui,
    useChatStore: () => chat,
    useJobsStore: () => jobs,
  };
});

vi.mock('@/surfaces/SurfaceHost.vue', () => ({
  default: {
    name: 'SurfaceHost',
    props: { surfaceId: String, context: Object },
    template: '<div class="surface-host-stub" :data-surface-id="surfaceId" />',
  },
}));

vi.mock('@/surfaces', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mock = {
    focusSurfaceWindow: vi.fn(() => false),
    openSurfaceWindow: vi.fn(() => ({}) as Window),
    dockSurfaceWindow: vi.fn(async () => true),
    moveSurfaceToRail: vi.fn(() => false),
  };
  h.surfaces = mock;
  return { ...actual, ...mock };
});

enableAutoUnmount(afterEach);

beforeEach(() => {
  vi.clearAllMocks();
  h.ui.layout.leftRailOpen = true;
  h.ui.layout.rightRailOpen = true;
  h.ui.layout.leftRailSurface = undefined;
  h.ui.layout.rightRailSurface = undefined;
  h.ui.layout.workspacePrefs = {};
  h.ui.openWindows = [];
  h.chat.party = { members: [] };
  h.chat.starred = [];
  h.chat.images = [];
  h.chat.isGenerating = false;
  h.jobs.queuedJobs = [];
  h.jobs.activeCount = 0;
  h.route.name = 'chat';
  h.route.params = { id: 'c1' };
});

function mountRail(side: 'left' | 'right' = 'left', props: Record<string, unknown> = {}) {
  return mount(RailPanel, {
    props: { side, ...props },
    global: { plugins: [openVueTestPlugin] },
  });
}

describe('RailPanel tab sets', () => {
  it('renders declared rail tabs with badges, live markers, and single mounted instance per tab', async () => {
    h.chat.party = { members: [{}, {}] };
    h.chat.starred = [{}];
    h.jobs.queuedJobs = [{}];
    h.jobs.activeCount = 1;
    h.chat.isGenerating = true;
    const wrapper = mountRail('left');
    await flushPromises();

    const tabs = wrapper.findAll('[role="tab"]');
    expect(tabs.map((tab) => tab.text())).toEqual([
      expect.stringContaining('Party'),
      expect.stringContaining('Lore'),
      expect.stringContaining('Queue'),
    ]);
    expect(tabs[0]?.text()).toContain('2');
    expect(tabs[1]?.text()).toContain('1');
    // Lazy first visit: only the active tab mounts initially.
    expect(wrapper.findAll('.surface-host-stub')).toHaveLength(1);
    // Visiting Lore keeps Party mounted while showing Lore (v-show switching
    // preserves local state; single instance per tab).
    h.ui.layout.leftRailSurface = 'lore';
    await nextTick();
    await flushPromises();
    expect(wrapper.findAll('.surface-host-stub')).toHaveLength(2);
    let panels = wrapper.findAll('.rail-tab-panel');
    expect(panels).toHaveLength(2);
    expect(panels[0]?.attributes('style') ?? '').toContain('display: none');
    expect(panels[1]?.attributes('style') ?? '').not.toContain('display: none');
    // Returning to Party reuses the mounted instance (no third mount).
    h.ui.layout.leftRailSurface = 'party';
    await nextTick();
    expect(wrapper.findAll('.surface-host-stub')).toHaveLength(2);
    h.ui.layout.leftRailSurface = 'queue';
    await nextTick();
    await flushPromises();
    expect(wrapper.findAll('.surface-host-stub')).toHaveLength(3);
    panels = wrapper.findAll('.rail-tab-panel');
    expect(panels).toHaveLength(3);
    expect(panels[2]?.attributes('style') ?? '').not.toContain('display: none');
    // Active Queue declares window host; move button is only offered when declared.
    expect(wrapper.find('button[aria-label^="Open Queue in a new window"]').exists()).toBe(true);
    expect(wrapper.find('button[aria-label^="Move Queue to the right rail"]').exists()).toBe(false);
    // No cross-rail move is offered for the current declared rail tab sets.
    expect(wrapper.findAll('button[aria-label^="Move "]')).toHaveLength(0);
  });

  it('renders the right rail tab set as Notifications and Media', async () => {
    h.chat.images = [{ status: 'ready' }, { status: 'queued' }];
    h.jobs.activeCount = 2;
    const wrapper = mountRail('right');
    await flushPromises();
    const tabs = wrapper.findAll('[role="tab"]');
    expect(tabs.map((tab) => tab.text())).toEqual([
      expect.stringContaining('Notifications'),
      expect.stringContaining('Media'),
    ]);
    expect(h.ui.setRailSurface).not.toHaveBeenCalled();
    expect(wrapper.findAll('.surface-host-stub')).toHaveLength(1);
  });

  it('switches tabs via the vendor tab strip', async () => {
    const wrapper = mountRail('left');
    await flushPromises();
    await wrapper.findAll('[role="tab"]')[1]?.trigger('click');
    expect(h.ui.setRailSurface).toHaveBeenCalledWith('left', 'lore');
  });

  it('shows the popped-out placeholder (title, Popped out, Focus, Dock) and docks back', async () => {
    h.ui.openWindows = [
      { surface: 'party', instanceKey: 'chat:c1', host: 'window', open: true },
    ];
    const wrapper = mountRail('left');
    await flushPromises();
    const placeholder = wrapper.find('.rail-popped');
    expect(placeholder.exists()).toBe(true);
    expect(placeholder.text()).toContain('Party');
    expect(placeholder.text()).toContain('Popped out');
    const buttons = placeholder.findAll('button');
    expect(buttons.map((b) => b.text())).toEqual(['Focus', 'Dock']);
    await buttons[1]?.trigger('click');
    expect(h.surfaces.dockSurfaceWindow).toHaveBeenCalledWith('party', 'chat:c1');
    await buttons[0]?.trigger('click');
    // Untracked window reopens with the pinned chat context.
    expect(h.surfaces.openSurfaceWindow).toHaveBeenCalledWith('party', {
      surfaceId: 'party',
      chatId: 'c1',
    });
  });

  it('supports a collapsed narrow icon rail with tooltips/counts and quick expand', async () => {
    h.chat.party = { members: [{}] };
    const wrapper = mountRail('left');
    await flushPromises();
    await wrapper.find('button[aria-label="Collapse left rail to icons"]').trigger('click');
    expect(h.ui.setWorkspacePref).toHaveBeenCalledWith('railCompactLeft', true);

    h.ui.layout.workspacePrefs = { railCompactLeft: true };
    await nextTick();
    expect(wrapper.find('.rail-panel--compact').exists()).toBe(true);
    const compactTabs = wrapper.findAll('.rail-compact [role="tab"]');
    expect(compactTabs).toHaveLength(3);
    expect(compactTabs[0]?.attributes('aria-label')).toContain('Party (1)');
    await compactTabs[1]?.trigger('click');
    expect(h.ui.setRailSurface).toHaveBeenCalledWith('left', 'lore');
    expect(h.ui.setWorkspacePref).toHaveBeenCalledWith('railCompactLeft', false);
  });

  it('closes the docked rail from the collapse control', async () => {
    const wrapper = mountRail('left');
    await flushPromises();
    await wrapper.find('button[aria-label="Close left rail"]').trigger('click');
    expect(h.ui.setRailOpen).toHaveBeenCalledWith('left', false);
  });
});
