// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import UApp from '@nuxt/ui/components/App.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import type { Block, BudgetReport, PromptContextResponse, PromptLoreActivation, PromptPayloadResponse } from '@/contracts/wire.generated';
import type { SurfaceContext } from '@/surfaces/types';

const mocks = vi.hoisted(() => ({
  chat: null as any,
  ui: null as any,
}));

vi.mock('@/stores', async () => {
  const { reactive: vueReactive } = await import('vue');
  mocks.chat = vueReactive({
    activeChatId: 'c1' as string | null,
    contextPreview: null as any,
    contextLoading: false,
    contextError: null as any,
    loadContextPreview: vi.fn(async () => null),
    payloadPreview: null as any,
    payloadLoading: false,
    payloadError: null as any,
    loadPayloadPreview: vi.fn(async () => null),
    extensionRecords: [] as any[],
    extensionDefinitions: [] as unknown[],
    extensionsLoading: false,
    extensionsError: null as any,
    extensionsLoaded: false,
    loadExtensions: vi.fn(async () => undefined),
  });
  mocks.ui = vueReactive({ prefs: { debug: { payloadPreview: false } } });
  return {
    useChatStore: () => mocks.chat,
    useUiStateStore: () => mocks.ui,
  };
});

vi.mock('@/stores/usage', () => ({
  useUsageStore: () => ({
    overviews: {},
    details: {},
    summary: null,
    loading: false,
    error: null,
    loadChat: vi.fn(async () => undefined),
    loadCall: vi.fn(async () => undefined),
    loadSummary: vi.fn(async () => undefined),
  }),
}));

import ContextPanel from '../ContextPanel.vue';

enableAutoUnmount(afterEach);

const TIMESTAMP = 1_700_000_000_000;

function makeBlock(overrides: Partial<Block> = {}): Block {
  return {
    section: 'instructions',
    source: 'universe',
    name: 'Setting',
    role: 'system',
    scope: ['user'],
    member: 'm1',
    turn_id: 't-1',
    tokens: 24,
    compressed: true,
    text: 'You narrate a cozy fantasy tavern story.',
    ...overrides,
  };
}

function makeBudget(overrides: Partial<BudgetReport> = {}): BudgetReport {
  return {
    mcw: 8192,
    available: 7600,
    mode: 'balanced',
    preset: 'default',
    scale: 1.25,
    lore_ceiling: 512,
    hard: { current_turn: 100, instructions: 200, lore: 300, recent_rounds: 400 },
    used: { compression: 10, lore: 50, summary: 20, verbatim: 1000 },
    targets: { compression: 100, reserved: 200, summary: 300, verbatim: 400 },
    compression: 'auto',
    hard_error: 'over mcw',
    lore_dropped: ['LoreDropA'],
    summary_on: true,
    warnings: ['budget-warn-1'],
    ...overrides,
  };
}

function makeActivation(overrides: Partial<PromptLoreActivation> = {}): PromptLoreActivation {
  return {
    baked: ['The Silver Key'],
    transient: ['Mood'],
    appends: ['Lore App'],
    deferred: ['Deferred One'],
    dropped: ['Dropped One'],
    budget: 500,
    used: 120,
    warnings: ['lore-warn-1'],
    ...overrides,
  };
}

function makeContextPreview(): PromptContextResponse {
  return {
    chat_id: 'c1',
    token_estimate: 321,
    prefix_hash: 'prefix-hash-value',
    prompt_cache_key: 'cache-key-value',
    previous_response_id: 'resp-prev-1',
    warnings: ['Context warning'],
    blocks: [makeBlock()],
    main: [makeBlock({ name: 'Main Block', compressed: false, text: 'Main block body.' })],
    party_prompts: {
      'member:pm1': {
        blocks: [makeBlock()],
        main: [],
        max_window: 8192,
        rebuild_turns: 4,
        turns_since_rebuild: 1,
        token_estimate: 30,
        total_tokens: 25,
        prefix_hash: 'party-prefix-1234567890',
        warnings: ['party warning'],
      },
    },
    budget: makeBudget(),
    lore_activation: makeActivation(),
  };
}

function makePayloadPreview(): PromptPayloadResponse {
  return {
    chat_id: 'c1',
    profile: 'profile-x',
    surface: 'party',
    grouping: 'individual',
    scope_id: 'scope-1',
    prefix_hash: 'prefix-hash-payload',
    prompt_cache_key: 'cache-key-payload',
    previous_response_id: 'prev-resp-payload',
    main_key: 'main-key-payload',
    token_estimate: 450,
    total_tokens: 444,
    max_window: 8192,
    rebuild_turns: 4,
    turns_since_rebuild: 2,
    cached: true,
    rebuilt: true,
    blocks: [makeBlock({ name: 'Payload Block', text: 'Payload block body.' })],
    main: [makeBlock({ name: 'Payload Main Block', compressed: false, text: 'Payload main body.' })],
    budget: makeBudget({ mcw: 4096, available: 3700, hard_error: undefined }),
    lore_activation: makeActivation({ used: 299, warnings: ['payload lore warning'] }),
    warnings: ['Payload warning'],
  };
}

const ROUTES = [
  { path: '/', component: { template: '<div />' } },
  { path: '/chat/:id', component: { template: '<div />' } },
  { path: '/settings/debug', component: { template: '<div />' } },
];

function resetMocks() {
  mocks.chat.activeChatId = 'c1';
  mocks.chat.contextPreview = null;
  mocks.chat.contextLoading = false;
  mocks.chat.contextError = null;
  mocks.chat.loadContextPreview = vi.fn(async () => null);
  mocks.chat.payloadPreview = null;
  mocks.chat.payloadLoading = false;
  mocks.chat.payloadError = null;
  mocks.chat.loadPayloadPreview = vi.fn(async () => null);
  mocks.chat.extensionRecords = [];
  mocks.chat.extensionDefinitions = [];
  mocks.chat.extensionsLoading = false;
  mocks.chat.extensionsError = null;
  mocks.chat.extensionsLoaded = false;
  mocks.chat.loadExtensions = vi.fn(async () => undefined);
  mocks.ui.prefs = { debug: { payloadPreview: false } };
}

async function flush(): Promise<void> {
  await nextTick();
  await flushPromises();
}

function mountPanel(options: { context?: SurfaceContext; activeChatId?: string | null } = {}) {
  if (options.activeChatId !== undefined) mocks.chat.activeChatId = options.activeChatId;
  const router = createRouter({ history: createMemoryHistory(), routes: ROUTES });
  const app = mount(UApp, {
    props: { toaster: null },
    global: { plugins: [router] },
    slots: { default: () => h(ContextPanel, { context: options.context }) },
    attachTo: document.body,
  });
  return { app, router };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetMocks();
});

describe('ContextPanel loading and chat binding', () => {
  it('loads context preview and extensions once per chat on mount and chat change', async () => {
    const { app } = mountPanel();
    await flush();
    expect(app.find('[data-context-panel]').exists()).toBe(true);
    expect(mocks.chat.loadContextPreview).toHaveBeenCalledTimes(1);
    expect(mocks.chat.loadContextPreview).toHaveBeenCalledWith('c1');
    expect(mocks.chat.loadExtensions).toHaveBeenCalledTimes(1);
    expect(mocks.chat.loadExtensions).toHaveBeenCalledWith('c1');

    mocks.chat.activeChatId = 'c2';
    await flush();
    expect(mocks.chat.loadContextPreview).toHaveBeenCalledTimes(2);
    expect(mocks.chat.loadContextPreview).toHaveBeenLastCalledWith('c2');
    expect(mocks.chat.loadExtensions).toHaveBeenCalledTimes(2);
    expect(mocks.chat.loadExtensions).toHaveBeenLastCalledWith('c2');
  });

  it('prefers context.chatId over the active chat id', async () => {
    const { app } = mountPanel({
      context: { surfaceId: 'chat.context', chatId: 'ctx-chat' },
      activeChatId: 'c1',
    });
    await flush();
    expect(mocks.chat.loadContextPreview).toHaveBeenCalledWith('ctx-chat');
    expect(mocks.chat.loadExtensions).toHaveBeenCalledWith('ctx-chat');
    expect(mocks.chat.loadContextPreview).not.toHaveBeenCalledWith('c1');
    expect(app.find('[data-context-summary]').exists()).toBe(false);
  });

  it('shows the open-chat hint and still renders diagnostics when no chat resolves', async () => {
    const { app } = mountPanel({ activeChatId: null });
    await flush();
    expect(app.find('[data-context-no-chat]').text()).toContain(
      'Open a chat to inspect its context, payload, and extension data.',
    );
    expect(app.find('[data-context-inspector]').exists()).toBe(false);
    expect(app.find('[data-payload-preview]').exists()).toBe(false);
    expect(app.find('[data-extension-viewer]').exists()).toBe(false);
    expect(app.find('[data-context-diagnostics]').exists()).toBe(true);
    expect(mocks.chat.loadContextPreview).not.toHaveBeenCalled();
    expect(mocks.chat.loadExtensions).not.toHaveBeenCalled();
  });
});

describe('ContextPanel context inspector', () => {
  it('preserves actual lore usage over budget without an invalid progress value', async () => {
    mocks.chat.contextPreview = { ...makeContextPreview(), lore_activation: makeActivation({ used: 550, budget: 500 }) };
    const { app } = mountPanel();
    await flush();
    const lore = app.find('[data-context-lore-activation]');
    expect(lore.text()).toContain('550 / 500 tokens');
    const progress = lore.find('[role="progressbar"]');
    expect(progress.attributes('aria-valuenow')).toBe('500');
    expect(progress.attributes('aria-valuetext')).toBe('550 / 500 tokens');
    mocks.chat.contextPreview = { ...makeContextPreview(), lore_activation: makeActivation({ used: 0, budget: 0 }) };
    await flush();
    expect(lore.text()).toContain('0 / 0 tokens');
    expect(lore.find('[role="progressbar"]').exists()).toBe(false);
  });
  it('renders summary keys/warnings, budget values, lore activation, blocks, and party prompts', async () => {
    mocks.chat.contextPreview = makeContextPreview();
    const { app } = mountPanel();
    await flush();

    const summary = app.find('[data-context-summary]');
    expect(summary.exists()).toBe(true);
    expect(summary.find('table').exists()).toBe(true);
    expect(summary.find('thead').text()).toContain('Field');
    expect(summary.find('thead').text()).toContain('Value');
    expect(summary.text()).toContain('Chat');
    expect(summary.text()).toContain('c1');
    expect(summary.text()).toContain('~321 tokens');
    expect(summary.text()).toContain('prefix-hash-value');
    expect(summary.text()).toContain('cache-key-value');
    expect(summary.text()).toContain('resp-prev-1');
    expect(summary.find('[data-meta-copy="prefix_hash"]').exists()).toBe(true);
    expect(summary.find('[data-meta-copy="prompt_cache_key"]').exists()).toBe(true);
    expect(summary.find('[data-meta-copy="previous_response_id"]').exists()).toBe(true);
    expect(app.find('[data-context-warnings]').text()).toContain('Context warning');

    const budget = app.find('[data-context-budget]');
    expect(budget.exists()).toBe(true);
    for (const text of [
      'MCW',
      '8192',
      'balanced',
      'default',
      'Scale',
      '1.25',
      'Lore ceiling',
      '512',
      'Hard limits',
      'Current turn',
      '100',
      'Instructions',
      '200',
      'Recent rounds',
      '400',
      'Used',
      'Verbatim',
      '1000',
      'Targets',
      'Reserved',
      'over mcw',
      'Budget warnings',
      'budget-warn-1',
      'Lore entries dropped',
      'LoreDropA',
    ]) {
      expect(budget.text(), text).toContain(text);
    }

    const lore = app.find('[data-context-lore-activation]');
    expect(lore.exists()).toBe(true);
    const progress = lore.find('[role="progressbar"]');
    expect(progress.attributes('aria-valuenow')).toBe('120');
    expect(progress.attributes('aria-valuemax')).toBe('500');
    expect(progress.attributes('aria-valuetext')).toBe('120 / 500 tokens');
    for (const text of [
      '120 / 500 tokens',
      'Baked',
      'The Silver Key',
      'Transient',
      'Mood',
      'Appends',
      'Lore App',
      'Deferred',
      'Deferred One',
      'Dropped',
      'Dropped One',
      'lore-warn-1',
    ]) {
      expect(lore.text(), text).toContain(text);
    }

    const blocks = app.find('[data-context-blocks]');
    const effective = app.find('[data-context-effective-blocks]');
    const main = app.find('[data-context-main-blocks]');
    expect(effective.text()).toContain('Effective blocks (1)');
    expect(effective.text()).toContain('1. Setting');
    for (const badge of [
      'instructions',
      'universe',
      'system',
      'user',
      'member m1',
      'turn t-1',
      '24 tokens',
      'Compressed',
    ]) {
      expect(effective.text(), badge).toContain(badge);
    }
    expect(main.text()).toContain('Main blocks (1)');
    expect(main.text()).toContain('1. Main Block');
    expect(main.text()).not.toContain('Compressed');
    // Block text is collapsed by default and appears on toggle.
    expect(effective.find('[data-block-text]').exists()).toBe(false);
    await effective.find('[data-block-toggle]').trigger('click');
    await flush();
    expect(effective.find('[data-block-text]').text()).toBe(
      'You narrate a cozy fantasy tavern story.',
    );
    expect(app.find('[data-context-readonly-note]').text()).toContain('Read-only preview');

    const party = app.find('[data-context-party-prompts]');
    expect(party.exists()).toBe(true);
    const prompt = party.find('[data-party-prompt="member:pm1"]');
    expect(prompt.find('[data-slot="root"]').exists()).toBe(true);
    expect(prompt.text()).toContain('member:pm1');
    expect(prompt.text()).toContain('1 blocks - 0 main blocks - ~30 tokens - 25 total tokens');
    expect(prompt.text()).toContain('party warning');
    expect(prompt.text()).toContain('prefix party-prefix-123');
    expect(prompt.find('[data-party-prompt-json]').exists()).toBe(false);
    await prompt.find('[data-party-prompt-toggle]').trigger('click');
    await flush();
    expect(prompt.find('[data-party-prompt-json]').text()).toContain(
      '"prefix_hash": "party-prefix-1234567890"',
    );
    expect(blocks.text()).toContain('Party prompts (1)');
  });

  it('handles null budget/lore and empty blocks/party prompts gracefully', async () => {
    mocks.chat.contextPreview = {
      ...makeContextPreview(),
      budget: null,
      lore_activation: null,
      blocks: [],
      main: [],
      party_prompts: {},
      warnings: [],
    };
    const { app } = mountPanel();
    await flush();
    expect(app.find('[data-context-budget]').text()).toContain('No budget data.');
    expect(app.find('[data-context-lore-activation]').text()).toContain(
      'No lore activation data.',
    );
    expect(app.find('[data-context-effective-blocks]').text()).toContain(
      'No prompt blocks returned.',
    );
    expect(app.find('[data-context-main-blocks]').text()).toContain('No main blocks returned.');
    expect(app.find('[data-context-party-prompts]').exists()).toBe(false);
    expect(app.find('[data-context-warnings]').exists()).toBe(false);
  });

  it('calls loadContextPreview on explicit Refresh with a single header control', async () => {
    mocks.chat.contextPreview = makeContextPreview();
    const { app } = mountPanel();
    await flush();
    expect(mocks.chat.loadContextPreview).toHaveBeenCalledTimes(1);
    expect(app.findAll('[data-context-refresh]')).toHaveLength(1);

    await app.find('[data-context-refresh]').trigger('click');
    await flush();
    expect(mocks.chat.loadContextPreview).toHaveBeenCalledTimes(2);
    expect(mocks.chat.loadContextPreview).toHaveBeenLastCalledWith('c1');
  });

  it('shows an error alert with code/request id, no duplicate Retry, and retries via header Refresh', async () => {
    mocks.chat.contextError = {
      message: 'Context failed',
      code: 'internal',
      requestId: 'req-c',
    };
    const { app } = mountPanel();
    await flush();
    const alert = app.find('[data-context-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.attributes('role')).toBe('alert');
    expect(alert.text()).toContain('Context failed');
    expect(alert.text()).toContain('Code: internal');
    expect(alert.text()).toContain('Request ID: req-c');
    expect(alert.text()).toContain('Code: internal - Request ID: req-c');
    expect(alert.text()).toContain('Use Refresh to retry.');
    expect(alert.findAll('button')).toHaveLength(0);
    expect(app.find('[data-context-retry]').exists()).toBe(false);
    expect(app.find('[data-context-summary]').exists()).toBe(false);

    await app.find('[data-context-refresh]').trigger('click');
    await flush();
    expect(mocks.chat.loadContextPreview).toHaveBeenCalledTimes(2);
    expect(mocks.chat.loadContextPreview).toHaveBeenLastCalledWith('c1');
  });

  it('omits absent code/request id error meta while keeping the recovery hint', async () => {
    mocks.chat.contextError = { message: 'Context message only' };
    const { app } = mountPanel();
    await flush();
    const alert = app.find('[data-context-error]');
    expect(alert.text()).toContain('Context message only');
    expect(alert.text()).toContain('Use Refresh to retry.');
    expect(alert.text()).not.toContain('Code:');
    expect(alert.text()).not.toContain('Request ID:');
  });

  it('shows a loading skeleton, then an empty state without a duplicate Refresh control', async () => {
    mocks.chat.contextLoading = true;
    const { app } = mountPanel();
    await flush();
    expect(app.find('[data-context-loading]').exists()).toBe(true);
    expect(app.find('[data-context-empty]').exists()).toBe(false);

    mocks.chat.contextLoading = false;
    await flush();
    const empty = app.find('[data-context-empty]');
    expect(empty.exists()).toBe(true);
    expect(empty.text()).toContain('No context preview data yet.');
    expect(empty.findAll('button')).toHaveLength(0);
    expect(app.find('[data-context-empty-refresh]').exists()).toBe(false);
    await app.find('[data-context-refresh]').trigger('click');
    await flush();
    expect(mocks.chat.loadContextPreview).toHaveBeenCalledTimes(2);
  });

  it('stays read-only with no Lore/Party editing controls and no raw form elements', async () => {
    mocks.chat.contextPreview = makeContextPreview();
    const { app } = mountPanel();
    await flush();
    const panel = app.find('[data-context-panel]');
    expect(panel.find('[data-entry-editor]').exists()).toBe(false);
    expect(panel.find('[data-footer-save]').exists()).toBe(false);
    expect(panel.find('[data-footer-cancel]').exists()).toBe(false);
    expect(panel.find('[data-party-member]').exists()).toBe(false);
    expect(panel.find('[data-party-roster]').exists()).toBe(false);
    const buttonLabels = panel.findAll('button').map((button) => button.text().trim());
    expect(
      buttonLabels.some((label) => /edit|save|delete|promote|mute|add member|remove/i.test(label)),
    ).toBe(false);
    expect(panel.find('input').exists()).toBe(false);
    expect(panel.find('textarea').exists()).toBe(false);
    expect(panel.find('select').exists()).toBe(false);
    // Allowed controls: one header Refresh, block text toggle, party JSON toggle, extension Refresh.
    expect(panel.findAll('[data-context-refresh]')).toHaveLength(1);
    expect(panel.find('[data-context-refresh]').exists()).toBe(true);
    expect(panel.find('[data-context-retry]').exists()).toBe(false);
    expect(panel.find('[data-context-empty-refresh]').exists()).toBe(false);
    expect(panel.find('[data-block-toggle]').exists()).toBe(true);
    expect(panel.find('[data-party-prompt-toggle]').exists()).toBe(true);
    expect(panel.find('[data-extension-refresh]').exists()).toBe(true);
  });
});

describe('ContextPanel payload preview (debug-gated)', () => {
  it('hides request controls and shows the hint when debug.payloadPreview is false', async () => {
    mocks.chat.contextPreview = makeContextPreview();
    const { app } = mountPanel();
    await flush();

    const gate = app.find('[data-payload-gate]');
    expect(gate.exists()).toBe(true);
    expect(gate.find('[data-payload-debug-hint]').text()).toBe(
      'Payload preview is a debug view. Enable it in Settings > Debug.',
    );
    expect(app.find('[data-payload-load]').exists()).toBe(false);
    expect(app.find('[data-payload-result]').exists()).toBe(false);
    expect(app.findAllComponents(USelect)).toHaveLength(0);
    expect(mocks.chat.loadPayloadPreview).not.toHaveBeenCalled();
  });

  it('reveals surface + Load when enabled, does not auto-load, and loads the chosen surface', async () => {
    mocks.chat.contextPreview = makeContextPreview();
    mocks.ui.prefs.debug.payloadPreview = true;
    const { app } = mountPanel();
    await flush();

    expect(app.find('[data-payload-debug-hint]').exists()).toBe(false);
    expect(app.find('[data-payload-load]').exists()).toBe(true);
    const select = app.findComponent(USelect);
    expect(select.exists()).toBe(true);
    // Explicit load only: nothing requested on mount.
    expect(mocks.chat.loadPayloadPreview).not.toHaveBeenCalled();

    await app.find('[data-payload-load]').trigger('click');
    await flush();
    expect(mocks.chat.loadPayloadPreview).toHaveBeenCalledTimes(1);
    expect(mocks.chat.loadPayloadPreview).toHaveBeenLastCalledWith({ surface: 'user' });

    select.vm.$emit('update:modelValue', 'party');
    await flush();
    expect((select.vm as unknown as { $props: Record<string, unknown> }).$props.modelValue).toBe(
      'party',
    );
    await app.find('[data-payload-load]').trigger('click');
    await flush();
    expect(mocks.chat.loadPayloadPreview).toHaveBeenCalledTimes(2);
    expect(mocks.chat.loadPayloadPreview).toHaveBeenLastCalledWith({ surface: 'party' });

    app.findComponent(USelect).vm.$emit('update:modelValue', 'universe');
    await flush();
    await app.find('[data-payload-load]').trigger('click');
    await flush();
    expect(mocks.chat.loadPayloadPreview).toHaveBeenLastCalledWith({ surface: 'universe' });
  });

  it('reacts to the debug pref flipping after mount', async () => {
    const { app } = mountPanel();
    await flush();
    expect(app.find('[data-payload-debug-hint]').exists()).toBe(true);
    expect(app.find('[data-payload-load]').exists()).toBe(false);

    mocks.ui.prefs.debug.payloadPreview = true;
    await flush();
    expect(app.find('[data-payload-debug-hint]').exists()).toBe(false);
    expect(app.find('[data-payload-load]').exists()).toBe(true);

    mocks.ui.prefs.debug.payloadPreview = false;
    await flush();
    expect(app.find('[data-payload-load]').exists()).toBe(false);
    expect(app.find('[data-payload-debug-hint]').exists()).toBe(true);
  });

  it('renders payload result meta, badges, warnings, budget, lore activation, and blocks', async () => {
    mocks.ui.prefs.debug.payloadPreview = true;
    mocks.chat.payloadPreview = makePayloadPreview();
    const { app } = mountPanel();
    await flush();

    const result = app.find('[data-payload-result]');
    expect(result.exists()).toBe(true);
    for (const text of [
      'profile-x',
      'party',
      'individual',
      'scope scope-1',
      '1 blocks',
      '1 main blocks',
      'Cached',
      'Rebuilt',
      'prefix-hash-payload',
      'cache-key-payload',
      'prev-resp-payload',
      'main-key-payload',
      '~450 tokens',
      'Total tokens',
      '444',
      'Max window',
      '8192',
      'Rebuild turns',
      '4',
      'Turns since rebuild',
      '2',
      'Payload warning',
    ]) {
      expect(result.text(), text).toContain(text);
    }
    expect(result.find('[data-meta-copy="prefix_hash"]').exists()).toBe(true);
    expect(result.find('[data-meta-copy="prompt_cache_key"]').exists()).toBe(true);
    expect(result.find('[data-meta-copy="previous_response_id"]').exists()).toBe(true);
    expect(result.find('[data-meta-copy="main_key"]').exists()).toBe(true);
    expect(result.find('[data-payload-warnings]').text()).toContain('Payload warning');

    const budget = result.find('[data-payload-budget]');
    expect(budget.text()).toContain('4096');
    expect(budget.text()).toContain('Hard limits');
    const lore = result.find('[data-payload-lore-activation]');
    expect(lore.text()).toContain('299 / 500 tokens');
    expect(lore.text()).toContain('payload lore warning');
    expect(lore.text()).toContain('Deferred One');
    const blocks = result.find('[data-payload-blocks]');
    expect(blocks.find('[data-payload-effective-blocks]').text()).toContain('Payload Block');
    expect(blocks.find('[data-payload-main-blocks]').text()).toContain('Payload Main Block');
  });

  it('renders payload loading, empty, and error + Retry states', async () => {
    mocks.ui.prefs.debug.payloadPreview = true;
    mocks.chat.payloadLoading = true;
    const loading = mountPanel();
    await flush();
    expect(loading.app.find('[data-payload-loading]').exists()).toBe(true);
    expect(loading.app.find('[data-payload-error]').exists()).toBe(false);
    loading.app.unmount();

    mocks.chat.payloadLoading = false;
    const empty = mountPanel();
    await flush();
    expect(empty.app.find('[data-payload-empty]').text()).toBe(
      'No payload preview loaded yet. Choose a surface and load the preview.',
    );
    empty.app.unmount();

    mocks.chat.payloadError = { message: 'Payload failed', code: 'upstream', requestId: 'req-p' };
    const failed = mountPanel();
    await flush();
    const alert = failed.app.find('[data-payload-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.attributes('role')).toBe('alert');
    expect(alert.text()).toContain('Payload failed');
    expect(alert.text()).toContain('Code: upstream');
    expect(alert.text()).toContain('Request ID: req-p');
    await alert.find('[data-payload-retry]').trigger('click');
    await flush();
    expect(mocks.chat.loadPayloadPreview).toHaveBeenCalledWith({ surface: 'user' });
  });
});

describe('ContextPanel diagnostics and extension viewer integration', () => {
  it('links to /settings/debug labeled Diagnostics & debug settings', async () => {
    const { app } = mountPanel();
    await flush();
    const diagnostics = app.find('[data-context-diagnostics]');
    expect(diagnostics.exists()).toBe(true);
    const link = diagnostics.find('a[href="/settings/debug"]');
    expect(link.exists()).toBe(true);
    expect(link.text().trim()).toBe('Diagnostics & debug settings');
  });

  it('renders the extension viewer section inside the panel', async () => {
    mocks.chat.extensionRecords = [
      {
        ext_uid: 'demo.stats',
        namespace: 'stats',
        entry: 'hero',
        value: 'raw-value',
        revision: 1,
        created_at: TIMESTAMP,
        updated_at: TIMESTAMP,
      },
    ];
    const { app } = mountPanel();
    await flush();
    const viewer = app.find('[data-extension-viewer]');
    expect(viewer.exists()).toBe(true);
    expect(viewer.find('[data-extension-raw]').exists()).toBe(true);
    expect(viewer.find('[data-extension-readonly]').text()).toContain(
      'Extension records are read-only here',
    );
  });
});
