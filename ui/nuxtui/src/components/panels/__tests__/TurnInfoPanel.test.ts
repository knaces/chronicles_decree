// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import type { Block, BudgetReport, PromptContextResponse } from '@/contracts/wire.generated';
import type { Row, TurnVM, VariantGroup } from '@/stores';
import type { SurfaceContext } from '@/surfaces/types';
import { formatTimestamp } from '@/components/chat/helpers';

const mocks = vi.hoisted(() => ({
  chat: null as any,
}));

vi.mock('@/stores', async () => {
  const { reactive: makeReactive } = await import('vue');
  mocks.chat = makeReactive({
    activeChatId: 'c1' as string | null,
    turns: [] as TurnVM[],
    contextPreview: null as PromptContextResponse | null,
    contextLoading: false,
    contextError: null as Record<string, unknown> | null,
    loadContextPreview: vi.fn(async () => null),
  });
  return { useChatStore: () => mocks.chat };
});

import TurnInfoPanel from '../TurnInfoPanel.vue';

enableAutoUnmount(afterEach);

const TIMESTAMP = Date.parse('2026-01-01T12:00:00.000Z');

function makeRow(overrides: Partial<Row> & { id: string; position: number }): Row {
  return {
    parent: '',
    role: 'assistant',
    author: 'Aria',
    member_id: '',
    text: `Message ${overrides.id}`,
    origin: '',
    meta: { phase: 'reply' },
    turn_ordinal: 2,
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP + 60_000,
    revision: 4,
    ...overrides,
  } as Row;
}

function makeVariantGroup(overrides: Partial<VariantGroup> = {}): VariantGroup {
  return {
    key: 'main',
    stage: 'main',
    phase: 'reply',
    origin: '',
    memberId: null,
    rowIds: ['a2'],
    candidates: ['first', 'second', 'third'],
    selectedIndex: 1,
    ...overrides,
  };
}

function makeTurn(overrides: Partial<TurnVM> = {}): TurnVM {
  const boundary = makeRow({ id: 'b1', position: 1, role: 'user', author: 'Reader', revision: 2 });
  const party = makeRow({
    id: 'p1',
    position: 2,
    author: 'Mira',
    member_id: 'm1',
    origin: 'party',
    meta: { phase: 'party', job_id: 'job-8' },
    revision: 3,
  });
  const reply = makeRow({
    id: 'a2',
    position: 3,
    author: 'Aria',
    meta: { phase: 'reply', job_id: 'job-7' },
    revision: 4,
  });
  return {
    key: 'boundary:b1',
    turnOrdinal: 2,
    boundary,
    rows: [boundary, party, reply],
    tailRows: [party, reply],
    isTail: false,
    orphan: false,
    liveStages: [],
    variantGroups: [makeVariantGroup()],
    hasLive: false,
    ...overrides,
  };
}

function makeBlock(overrides: Partial<Block> = {}): Block {
  return {
    section: 'scroll',
    source: 'chat-turn',
    name: 'Block',
    role: 'assistant',
    scope: ['user'],
    member: 'm1',
    turn_id: 'a2',
    tokens: 42,
    compressed: true,
    text: 'Block body',
    ...overrides,
  };
}

function makeBudget(overrides: Partial<BudgetReport> = {}): BudgetReport {
  return {
    mcw: 8192,
    available: 7600,
    mode: 'balanced',
    preset: 'default',
    hard: { current_turn: 100, instructions: 200, lore: 300, recent_rounds: 400 },
    used: { compression: 10, lore: 50, summary: 20, verbatim: 1000 },
    targets: { compression: 100, reserved: 200, summary: 300, verbatim: 400 },
    compression: 'auto',
    summary_on: true,
    ...overrides,
  };
}

function makeContextPreview(
  overrides: Partial<PromptContextResponse> = {},
): PromptContextResponse {
  return {
    chat_id: 'c1',
    token_estimate: 500,
    prefix_hash: 'prefix-abc',
    prompt_cache_key: 'cache-key',
    previous_response_id: 'resp-1',
    warnings: ['Context warning'],
    blocks: [
      makeBlock({
        name: 'Turn user',
        turn_id: 'b1',
        tokens: 10,
        compressed: false,
        role: 'user',
        member: undefined,
      }),
      makeBlock({ name: 'Turn reply', turn_id: 'a2', tokens: 42, compressed: true }),
      makeBlock({
        name: 'Other turn',
        turn_id: 'z9',
        tokens: 99,
        compressed: false,
        role: 'user',
      }),
    ],
    main: [
      makeBlock({ name: 'Main reply', turn_id: 'a2', tokens: 42, compressed: true }),
      makeBlock({ name: 'Other main', turn_id: 'z9', tokens: 99, compressed: false }),
    ],
    party_prompts: {},
    budget: makeBudget(),
    ...overrides,
  };
}

const originalScrollIntoView = Element.prototype.scrollIntoView;
let scrollSpy: ReturnType<typeof vi.fn>;

function resetMocks() {
  mocks.chat.activeChatId = 'c1';
  mocks.chat.turns = [makeTurn()];
  mocks.chat.contextPreview = null;
  mocks.chat.contextLoading = false;
  mocks.chat.contextError = null;
  mocks.chat.loadContextPreview = vi.fn(async () => null);
}

async function flush(): Promise<void> {
  await nextTick();
  await flushPromises();
}

function mountPanel(context?: SurfaceContext) {
  return mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(TurnInfoPanel, { context }) },
    attachTo: document.body,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetMocks();
  scrollSpy = vi.fn();
  Element.prototype.scrollIntoView = scrollSpy as unknown as typeof Element.prototype.scrollIntoView;
});

afterEach(() => {
  Element.prototype.scrollIntoView = originalScrollIntoView;
});

const TURN_CONTEXT: SurfaceContext = {
  surfaceId: 'chat.turn-info',
  chatId: 'c1',
  turn: 2,
  extra: { row: 'a2' },
};

describe('TurnInfoPanel chat binding and context loading', () => {
  it('loads the context preview once when not loaded and skips when already loaded', async () => {
    const app = mountPanel(TURN_CONTEXT);
    await flush();
    expect(app.find('[data-turn-info-panel]').exists()).toBe(true);
    expect(mocks.chat.loadContextPreview).toHaveBeenCalledTimes(1);
    expect(mocks.chat.loadContextPreview).toHaveBeenCalledWith('c1');

    mocks.chat.loadContextPreview.mockClear();
    mocks.chat.contextPreview = makeContextPreview();
    const loaded = mountPanel(TURN_CONTEXT);
    await flush();
    expect(mocks.chat.loadContextPreview).not.toHaveBeenCalled();
    expect(loaded.find('[data-turn-info-context-summary]').exists()).toBe(true);
  });

  it('waits for an in-flight store context load and prefers context.chatId', async () => {
    mocks.chat.contextLoading = true;
    const app = mountPanel(TURN_CONTEXT);
    await flush();
    expect(mocks.chat.loadContextPreview).not.toHaveBeenCalled();
    expect(app.find('[data-turn-info-context-loading]').exists()).toBe(true);
    app.unmount();

    mocks.chat.contextLoading = false;
    mocks.chat.turns = [makeTurn()];
    const prefixed = mountPanel({
      surfaceId: 'chat.turn-info',
      chatId: 'ctx-chat',
      turn: 2,
    });
    await flush();
    expect(mocks.chat.loadContextPreview).toHaveBeenCalledWith('ctx-chat');
    // A preview for another chat is never shown under this chat's turn.
    mocks.chat.contextPreview = makeContextPreview({ chat_id: 'c1' });
    await flush();
    expect(prefixed.find('[data-turn-info-context-summary]').exists()).toBe(false);
    expect(prefixed.find('[data-turn-info-context-empty]').exists()).toBe(true);
  });

  it('retries the context load for the open chat when a foreign in-flight load settles', async () => {
    // The panel is open on chat B while an in-flight load belongs to chat A.
    mocks.chat.contextLoading = true;
    const app = mountPanel({ surfaceId: 'chat.turn-info', chatId: 'chat-b', turn: 2 });
    await flush();
    expect(mocks.chat.loadContextPreview).not.toHaveBeenCalled();

    // Chat A's load settles: loading flips false with a chat-A preview stored.
    mocks.chat.contextLoading = false;
    mocks.chat.contextPreview = makeContextPreview({ chat_id: 'chat-a' });
    await flush();
    // The mismatch is now detectable, so chat B's load dispatches automatically.
    expect(mocks.chat.loadContextPreview).toHaveBeenCalledTimes(1);
    expect(mocks.chat.loadContextPreview).toHaveBeenCalledWith('chat-b');

    // Settling our own dispatch for chat B must not re-dispatch (no loop).
    mocks.chat.loadContextPreview.mockClear();
    mocks.chat.contextLoading = true;
    mocks.chat.contextPreview = makeContextPreview({ chat_id: 'chat-b' });
    await flush();
    mocks.chat.contextLoading = false;
    await flush();
    expect(mocks.chat.loadContextPreview).not.toHaveBeenCalled();
    app.unmount();
  });

  it('shows the open-chat hint and no controls when no chat resolves', async () => {
    mocks.chat.activeChatId = null;
    mocks.chat.turns = [];
    const app = mountPanel({ surfaceId: 'chat.turn-info', turn: 2 });
    await flush();
    expect(app.find('[data-turn-info-no-chat]').text()).toContain(
      'Open a chat to inspect turn details.',
    );
    expect(app.find('[data-turn-info-refresh]').exists()).toBe(false);
    expect(app.find('[data-turn-info-overview]').exists()).toBe(false);
    expect(mocks.chat.loadContextPreview).not.toHaveBeenCalled();
  });
});

describe('TurnInfoPanel turn metadata', () => {
  it('renders overview, row metadata, badges, anchored row, and variant groups', async () => {
    const app = mountPanel(TURN_CONTEXT);
    await flush();

    expect(app.find('[data-turn-info-turn-missing]').exists()).toBe(false);
    const overview = app.find('[data-turn-info-overview]');
    expect(overview.text()).toContain('Turn ordinal');
    expect(overview.find('[data-meta-value="ordinal"]').text()).toBe('2');
    expect(overview.find('[data-meta-value="key"]').text()).toBe('boundary:b1');
    expect(overview.find('[data-meta-value="grouping"]').text()).toBe('Boundary + tail');
    expect(overview.find('[data-meta-value="boundary"]').text()).toBe('b1 (Reader)');
    expect(overview.find('[data-meta-value="tail"]').text()).toBe('History');
    expect(overview.find('[data-meta-value="rows"]').text()).toBe('3 total (2 tail)');
    expect(overview.find('[data-meta-value="positions"]').text()).toBe('1 to 3');
    expect(overview.find('[data-meta-value="variants"]').text()).toBe('1');
    expect(overview.find('[data-meta-value="anchored"]').text()).toBe('a2');

    const rows = app.findAll('[data-turn-info-row]');
    expect(rows.map((row) => row.attributes('data-turn-info-row'))).toEqual(['b1', 'p1', 'a2']);
    expect(rows[0]!.text()).toContain('Reader');
    expect(rows[0]!.text()).toContain('Boundary');
    expect(rows[0]!.text()).toContain('User');
    expect(rows[0]!.attributes('data-anchored')).toBeUndefined();
    expect(rows[0]!.find('[data-meta-value="created_at"]').text()).toBe(formatTimestamp(TIMESTAMP));
    expect(rows[0]!.find('[data-meta-value="updated_at"]').text()).toBe(
      formatTimestamp(TIMESTAMP + 60_000),
    );
    expect(rows[0]!.find('[data-meta-value="revision"]').text()).toBe('2');
    expect(rows[0]!.find('[data-meta-value="job_id"]').text()).toBe('none');
    expect(rows[0]!.find('[data-meta-value="phase"]').text()).toBe('reply');

    expect(rows[1]!.text()).toContain('Mira');
    expect(rows[1]!.text()).toContain('Party');
    expect(rows[1]!.find('[data-meta-value="member"]').text()).toBe('m1');
    expect(rows[1]!.find('[data-meta-value="origin"]').text()).toBe('party');
    expect(rows[1]!.find('[data-meta-value="job_id"]').text()).toBe('job-8');

    const anchored = app.find('[data-turn-info-row="a2"]');
    expect(anchored.find('[data-slot="root"]').exists()).toBe(true);
    expect(anchored.attributes('data-anchored')).toBe('true');
    expect(anchored.text()).toContain('Aria');
    expect(anchored.text()).toContain('Anchored row');
    expect(anchored.text()).toContain('Variant 2 of 3');
    expect(anchored.find('[data-meta-value="id"]').text()).toBe('a2');
    expect(anchored.find('[data-meta-value="author"]').text()).toBe('Aria');
    expect(anchored.find('[data-meta-value="role"]').text()).toBe('assistant');
    expect(anchored.find('[data-meta-value="origin"]').text()).toBe('none');
    expect(anchored.find('[data-meta-value="position"]').text()).toBe('3');
    expect(anchored.find('[data-meta-value="revision"]').text()).toBe('4');
    expect(anchored.find('[data-meta-value="job_id"]').text()).toBe('job-7');
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' });

    const variants = app.find('[data-turn-info-variants]');
    expect(variants.findAll('li')).toHaveLength(1);
    const group = variants.find('[data-variant-group="main"]');
    expect(group.find('[data-slot="root"]').exists()).toBe(true);
    expect(group.text()).toContain('main');
    expect(group.text()).toContain('reply');
    expect(group.text()).toContain('Candidates');
    expect(group.find('[data-meta-value="candidates"]').text()).toBe('3');
    expect(group.find('[data-meta-value="selected"]').text()).toBe('2 of 3');
    expect(group.find('[data-meta-value="rows"]').text()).toBe('a2');
  });

  it('shows missing-turn and empty variant/row states honestly', async () => {
    mocks.chat.turns = [];
    const missing = mountPanel({ surfaceId: 'chat.turn-info', chatId: 'c1', turn: 9 });
    await flush();
    expect(missing.find('[data-turn-info-turn-missing]').text()).toContain(
      'Turn 9 is not available',
    );
    expect(missing.find('[data-turn-info-overview]').exists()).toBe(false);
    missing.unmount();

    mocks.chat.turns = [
      makeTurn({
        key: 'orphan:o1',
        turnOrdinal: 5,
        boundary: null,
        orphan: true,
        rows: [],
        tailRows: [],
        variantGroups: [],
      }),
    ];
    const empty = mountPanel({ surfaceId: 'chat.turn-info', chatId: 'c1', turn: 5 });
    await flush();
    expect(empty.find('[data-turn-info-overview]').find('[data-meta-value="grouping"]').text()).toBe(
      'Ungrouped tail',
    );
    expect(empty.find('[data-turn-info-overview]').find('[data-meta-value="boundary"]').text()).toBe(
      'None',
    );
    expect(empty.find('[data-turn-info-rows-empty]').text()).toContain('no committed rows');
    expect(empty.find('[data-turn-info-variants-empty]').text()).toContain('No variant groups');
  });

  it('resolves the turn from the anchored row when the ordinal is stale', async () => {
    const app = mountPanel({ surfaceId: 'chat.turn-info', chatId: 'c1', turn: 99, extra: { row: 'a2' } });
    await flush();
    expect(app.find('[data-turn-info-overview]').find('[data-meta-value="ordinal"]').text()).toBe(
      '2',
    );
    expect(app.find('[data-turn-info-row="a2"]').attributes('data-anchored')).toBe('true');
  });
});

describe('TurnInfoPanel context contribution', () => {
  it('renders turn-filtered blocks, summary, budget, main blocks, warnings, and compression status', async () => {
    mocks.chat.contextPreview = makeContextPreview();
    const app = mountPanel(TURN_CONTEXT);
    await flush();

    const warnings = app.find('[data-turn-info-context-warnings]');
    expect(warnings.text()).toContain('Context warning');

    const summary = app.find('[data-turn-info-context-summary]');
    expect(summary.text()).toContain('Chat');
    expect(summary.find('[data-meta-value="token_estimate"]').text()).toBe('~500 tokens');
    expect(summary.find('[data-meta-value="prefix_hash"]').text()).toBe('prefix-abc');

    const blocks = app.find('[data-turn-info-blocks]');
    expect(blocks.text()).toContain('Turn prompt blocks (2)');
    expect(blocks.find('[data-turn-info-block-tokens]').text()).toBe('52 tokens');
    const items = blocks.findAll('[data-block-item]');
    expect(items).toHaveLength(2);
    expect(items[0]!.text()).toContain('Turn user');
    expect(items[1]!.text()).toContain('Turn reply');
    expect(items[1]!.text()).toContain('Compressed');
    expect(items[1]!.text()).toContain('42 tokens');
    expect(blocks.text()).not.toContain('Other turn');

    const compression = app.find('[data-turn-info-compression]');
    expect(compression.find('[data-turn-info-compression-status]').text()).toBe(
      '1 of 2 turn prompt blocks compressed.',
    );
    const note = compression.find('[data-turn-info-compression-note]').text();
    expect(note).toContain('server-owned');
    expect(note).toContain('editing a turn clears its compressed state');
    expect(compression.findAll('button')).toHaveLength(0);
    expect(
      app.findAll('button').some((button) =>
        /force|regenerate|compress/i.test(
          `${button.attributes('aria-label') ?? ''} ${button.text()}`,
        ),
      ),
    ).toBe(false);

    const budget = app.find('[data-turn-info-budget]');
    expect(budget.text()).toContain('8192');
    expect(budget.text()).toContain('auto');
    expect(budget.find('[data-budget-section="used"]').text()).toContain('Compression');
    expect(budget.find('[data-budget-section="targets"]').text()).toContain('100');

    const main = app.find('[data-turn-info-main-blocks]');
    expect(main.text()).toContain('Main blocks (1)');
    expect(main.text()).toContain('Main reply');
    expect(main.text()).not.toContain('Other main');

    expect(app.find('[data-turn-info-readonly-note]').text()).toContain('Read-only preview');
  });

  it('shows loading, error, empty states and a single Refresh control with real feedback', async () => {
    mocks.chat.contextLoading = true;
    const loading = mountPanel(TURN_CONTEXT);
    await flush();
    const loadingBlock = loading.find('[data-turn-info-context-loading]');
    expect(loadingBlock.exists()).toBe(true);
    expect(loadingBlock.attributes('aria-busy')).toBe('true');
    expect(loading.find('[data-turn-info-context-empty]').exists()).toBe(false);
    loading.unmount();

    mocks.chat.contextLoading = false;
    mocks.chat.contextError = {
      message: 'Context failed',
      code: 'internal',
      requestId: 'req-1',
    };
    const failed = mountPanel(TURN_CONTEXT);
    await flush();
    const alert = failed.find('[data-turn-info-context-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.attributes('role')).toBe('alert');
    expect(alert.text()).toContain('Context failed');
    expect(alert.text()).toContain('Code: internal');
    expect(alert.text()).toContain('Request ID: req-1');
    expect(alert.text()).toContain('Use Refresh to retry.');
    expect(failed.find('[data-turn-info-context-summary]').exists()).toBe(false);
    expect(failed.findAll('[data-turn-info-refresh]')).toHaveLength(1);
    expect(failed.find('[data-turn-info-refresh]').text()).toContain('Refresh');
    await failed.find('[data-turn-info-refresh]').trigger('click');
    await flush();
    expect(mocks.chat.loadContextPreview).toHaveBeenLastCalledWith('c1');
    expect(mocks.chat.loadContextPreview).toHaveBeenCalledTimes(2);
    failed.unmount();

    mocks.chat.contextError = null;
    const empty = mountPanel(TURN_CONTEXT);
    await flush();
    const emptyText = empty.find('[data-turn-info-context-empty]');
    expect(emptyText.exists()).toBe(true);
    expect(emptyText.text()).toContain('No context preview loaded yet. Use Refresh to load it.');
    await empty.find('[data-turn-info-refresh]').trigger('click');
    await flush();
    expect(mocks.chat.loadContextPreview).toHaveBeenLastCalledWith('c1');
  });

  it('handles a preview with no turn blocks, no budget, and no main blocks', async () => {
    mocks.chat.contextPreview = makeContextPreview({
      blocks: [
        makeBlock({ name: 'Other only', turn_id: 'z9', tokens: 20, compressed: false }),
      ],
      main: [],
      budget: null,
      warnings: [],
    });
    const app = mountPanel(TURN_CONTEXT);
    await flush();
    expect(app.find('[data-turn-info-context-warnings]').exists()).toBe(false);
    expect(app.find('[data-turn-info-blocks]').text()).toContain('Turn prompt blocks (0)');
    expect(app.find('[data-turn-info-blocks]').text()).toContain('No prompt blocks for this turn.');
    expect(app.find('[data-turn-info-compression-status]').text()).toBe(
      'No prompt blocks for this turn.',
    );
    expect(app.find('[data-turn-info-budget]').text()).toContain('No budget data.');
    expect(app.find('[data-turn-info-main-blocks]').text()).toContain(
      'No main blocks for this turn.',
    );
  });
});
