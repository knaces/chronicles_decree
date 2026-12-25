import { describe, expect, it } from 'vitest';
import type {
  Block,
  BudgetReport,
  Payload,
  PromptContextResponse,
  PromptLoreActivation,
  PromptPayloadResponse,
} from '@/contracts/wire.generated';
import {
  PAYLOAD_SURFACES,
  blockBadges,
  blockTitle,
  blockViews,
  budgetSections,
  budgetSummaryRows,
  budgetView,
  buildPayloadRequest,
  contextMetaRows,
  isPayloadSurface,
  partyPromptTitle,
  loreActivationGroups,
  loreActivationView,
  partyPromptSummaries,
  partyPromptSummary,
  payloadBadges,
  payloadMetaRows,
  prettyJson,
} from '../context-helpers';
import {
  MISSING_DEFINITION_NOTICE,
  definitionForExtUid,
  definitionsByExtUid,
  extensionColumns,
  extensionDefinitionsJson,
  extensionDisplayTitle,
  extensionGroupView,
  extensionGroupViews,
  extensionJson,
  extensionRecordJson,
  extensionRecordKey,
  extensionTableRows,
  extensionValueJson,
  formatExtensionCell,
  groupExtensionRecords,
  humanizeFieldName,
  namespaceForDefinition,
  parseExtensionDefinitions,
  rawExtensionRecord,
} from '../extension-helpers';
import type { ExtensionDefinition, ExtensionNamespaceDef } from '../extension-helpers';
import { extensionRendererKeys } from '../extension-renderers';
import type { ExtensionRecordView } from '@/contracts/wire.generated';

function baseBlock(overrides: Partial<Block> = {}): Block {
  return {
    section: 'instructions',
    source: 'universe',
    name: 'Setting',
    role: 'system',
    scope: ['user', 'party'],
    member: 'm1',
    turn_id: 't-1',
    tokens: 42,
    compressed: true,
    text: 'Hello block',
    ...overrides,
  };
}

function baseBudget(overrides: Partial<BudgetReport> = {}): BudgetReport {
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
    lore_dropped: ['LoreDropA', 'LoreDropB'],
    summary_on: true,
    at: 1_700_000_000_000,
    warnings: ['budget-warn-1'],
    ...overrides,
  };
}

function baseActivation(overrides: Partial<PromptLoreActivation> = {}): PromptLoreActivation {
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

function baseRecord(
  overrides: Partial<ExtensionRecordView> & { entry: string },
): ExtensionRecordView {
  return {
    ext_uid: 'demo.stats',
    namespace: 'stats',
    value: { hp: 12, mood: 'wary' },
    revision: 1,
    created_at: 1000,
    updated_at: 2000,
    ...overrides,
  };
}

const rawDefinition = {
  ext_uid: 'demo.stats',
  name: 'stats',
  title: 'Demo Stats',
  description: 'Tracks party hit points and mood as chat-scoped records.',
  namespaces: [
    {
      name: 'stats',
      label: 'Stats',
      description: 'Per-entry stat block for one tracked character or object.',
      section: 'party',
      fields: [
        { name: 'hp', type: 'number', label: 'HP', description: 'Hit points', default: 10 },
        { name: 'mood', type: 'string', label: 'Mood', description: 'Current mood', default: 'calm' },
      ],
      columns: ['hp', 'mood'],
      schema: {
        type: 'object',
        properties: { hp: { type: 'number' }, mood: { type: 'string' } },
        required: ['hp'],
      },
    },
  ],
};

describe('budget helpers', () => {
  it('formats summary rows and optional fields, and returns empty for null', () => {
    expect(budgetSummaryRows(null)).toEqual([]);
    expect(budgetView(null)).toBeNull();
    expect(budgetSections(null)).toEqual([]);

    const rows = budgetSummaryRows(baseBudget());
    const byKey = Object.fromEntries(rows.map((row) => [row.key, row]));
    expect(byKey.mcw?.value).toBe('8192');
    expect(byKey.available?.value).toBe('7600');
    expect(byKey.mode?.value).toBe('balanced');
    expect(byKey.preset?.value).toBe('default');
    expect(byKey.scale?.value).toBe('1.25');
    expect(byKey.lore_ceiling?.value).toBe('512');
    expect(byKey.lore_dropped?.value).toBe('2');
    expect(byKey.compression?.value).toBe('auto');
    expect(byKey.summary_on?.value).toBe('on');
    expect(byKey.at?.value.length).toBeGreaterThan(0);
    expect(rows.map((row) => row.key)).toContain('scale');
  });

  it('omits optional rows when absent and keeps the core four', () => {
    const minimal = baseBudget({
      scale: undefined,
      lore_ceiling: undefined,
      compression: undefined,
      hard_error: undefined,
      lore_dropped: undefined,
      summary_on: undefined,
      at: undefined,
      warnings: undefined,
    });
    expect(budgetSummaryRows(minimal).map((row) => row.key)).toEqual([
      'mcw',
      'available',
      'mode',
      'preset',
    ]);
    const view = budgetView(minimal);
    expect(view?.hardError).toBeNull();
    expect(view?.loreDropped).toEqual([]);
    expect(view?.warnings).toEqual([]);
  });

  it('formats hard/used/targets sections with labels and values', () => {
    const sections = budgetSections(baseBudget());
    expect(sections.map((section) => [section.key, section.label])).toEqual([
      ['hard', 'Hard limits'],
      ['used', 'Used'],
      ['targets', 'Targets'],
    ]);
    expect(sections[0]?.rows).toEqual([
      { key: 'current_turn', label: 'Current turn', value: '100' },
      { key: 'instructions', label: 'Instructions', value: '200' },
      { key: 'lore', label: 'Lore', value: '300' },
      { key: 'recent_rounds', label: 'Recent rounds', value: '400' },
    ]);
    expect(sections[1]?.rows).toEqual([
      { key: 'compression', label: 'Compression', value: '10' },
      { key: 'lore', label: 'Lore', value: '50' },
      { key: 'summary', label: 'Summary', value: '20' },
      { key: 'verbatim', label: 'Verbatim', value: '1000' },
    ]);
    expect(sections[2]?.rows).toEqual([
      { key: 'compression', label: 'Compression', value: '100' },
      { key: 'reserved', label: 'Reserved', value: '200' },
      { key: 'summary', label: 'Summary', value: '300' },
      { key: 'verbatim', label: 'Verbatim', value: '400' },
    ]);
  });

  it('collects hard error, dropped lore and warnings in the view model', () => {
    const view = budgetView(baseBudget());
    expect(view?.hardError).toBe('over mcw');
    expect(view?.loreDropped).toEqual(['LoreDropA', 'LoreDropB']);
    expect(view?.warnings).toEqual(['budget-warn-1']);
    expect(view?.summary.length).toBeGreaterThan(4);
    expect(view?.sections).toHaveLength(3);
  });
});

describe('lore activation helpers', () => {
  it('returns null/empty for null activation and all five groups otherwise', () => {
    expect(loreActivationGroups(null)).toEqual([]);
    expect(loreActivationView(null)).toBeNull();

    const groups = loreActivationGroups(baseActivation());
    expect(groups.map((group) => [group.key, group.label])).toEqual([
      ['baked', 'Baked'],
      ['transient', 'Transient'],
      ['appends', 'Appends'],
      ['deferred', 'Deferred'],
      ['dropped', 'Dropped'],
    ]);
    expect(groups[0]?.items).toEqual(['The Silver Key']);
    expect(groups[4]?.items).toEqual(['Dropped One']);

    const view = loreActivationView(baseActivation());
    expect(view?.usage).toBe('120 / 500 tokens');
    expect(view?.warnings).toEqual(['lore-warn-1']);
    expect(view?.hasItems).toBe(true);
  });

  it('reports empty groups honestly', () => {
    const empty = baseActivation({
      baked: [],
      transient: [],
      appends: [],
      deferred: [],
      dropped: [],
      warnings: [],
      used: 0,
      budget: 0,
    });
    expect(loreActivationGroups(empty).every((group) => group.items.length === 0)).toBe(true);
    const view = loreActivationView(empty);
    expect(view?.usage).toBe('0 / 0 tokens');
    expect(view?.hasItems).toBe(false);
    expect(view?.warnings).toEqual([]);
  });
});

describe('block view models', () => {
  it('titles blocks by name then source then generic fallback', () => {
    expect(blockTitle(0, baseBlock())).toBe('1. Setting');
    expect(blockTitle(2, baseBlock({ name: '  ', source: 'promptbook' }))).toBe('3. promptbook');
    expect(blockTitle(1, baseBlock({ name: undefined, source: ' ' }))).toBe('2. Block');
  });

  it('names recalled turns instead of showing their internal tag', () => {
    const recall = baseBlock({ source: 'chat-recall', name: 'recall:0a1b2c3d' });
    expect(blockTitle(3, recall)).toBe('4. Recalled old turns');
    expect(blockBadges(recall)).toContainEqual({ label: 'Recalled old turns', color: 'info' });
  });

  it('builds ordered badges for section/source/role/scope/member/turn/tokens/compressed', () => {
    expect(blockBadges(baseBlock())).toEqual([
      { label: 'instructions', color: 'secondary' },
      { label: 'universe', color: 'info' },
      { label: 'system', color: 'secondary' },
      { label: 'user', color: 'neutral' },
      { label: 'party', color: 'neutral' },
      { label: 'member m1', color: 'neutral' },
      { label: 'turn t-1', color: 'neutral' },
      { label: '42 tokens', color: 'info' },
      { label: 'Compressed', color: 'warning' },
    ]);

    const minimal = blockBadges({
      section: 'lore',
      source: '',
      text: '',
      tokens: 5,
    });
    expect(minimal).toEqual([
      { label: 'lore', color: 'secondary' },
      { label: '5 tokens', color: 'info' },
    ]);
  });

  it('maps block lists defensively and tracks empty text', () => {
    expect(blockViews(null)).toEqual([]);
    expect(blockViews([])).toEqual([]);
    const views = blockViews([baseBlock(), baseBlock({ name: 'Empty', text: '' })]);
    expect(views).toHaveLength(2);
    expect(views[0]?.title).toBe('1. Setting');
    expect(views[0]?.hasText).toBe(true);
    expect(views[0]?.text).toBe('Hello block');
    expect(views[1]?.hasText).toBe(false);
    expect(views[1]?.text).toBe('');
  });
});

describe('context and payload metadata rows', () => {
  const contextResponse: PromptContextResponse = {
    chat_id: 'c1',
    token_estimate: 120,
    prefix_hash: 'ph-1',
    prompt_cache_key: 'pk-1',
    previous_response_id: 'prev-1',
    warnings: ['w'],
    blocks: [],
    main: [],
    party_prompts: {},
    budget: null,
    lore_activation: null,
  };

  it('builds context rows with copyable monospace keys and omits empty keys', () => {
    expect(contextMetaRows(null)).toEqual([]);
    const rows = contextMetaRows(contextResponse);
    expect(rows.map((row) => row.key)).toEqual([
      'chat_id',
      'token_estimate',
      'prefix_hash',
      'prompt_cache_key',
      'previous_response_id',
    ]);
    expect(rows[0]).toEqual({ key: 'chat_id', label: 'Chat', value: 'c1' });
    expect(rows[1]?.value).toBe('~120 tokens');
    const prefix = rows.find((row) => row.key === 'prefix_hash');
    expect(prefix).toEqual({
      key: 'prefix_hash',
      label: 'Prefix hash',
      value: 'ph-1',
      mono: true,
      copyable: true,
    });
    expect(rows.find((row) => row.key === 'previous_response_id')?.copyable).toBe(true);

    const sparse = contextMetaRows({
      ...contextResponse,
      prefix_hash: '',
      prompt_cache_key: '',
      previous_response_id: '',
    });
    expect(sparse.map((row) => row.key)).toEqual(['chat_id', 'token_estimate']);
  });

  it('builds payload meta rows and badges', () => {
    const payload: PromptPayloadResponse = {
      chat_id: 'c1',
      profile: 'profile-x',
      surface: 'party',
      grouping: 'individual',
      scope_id: 'scope-a',
      prefix_hash: 'ph-p',
      prompt_cache_key: 'pk-p',
      previous_response_id: 'prev-p',
      main_key: 'main-p',
      token_estimate: 150,
      total_tokens: 140,
      max_window: 8192,
      rebuild_turns: 4,
      turns_since_rebuild: 2,
      cached: true,
      rebuilt: false,
      blocks: [baseBlock()],
      main: [baseBlock()],
      budget: null,
      lore_activation: null,
      warnings: ['pw'],
    };

    expect(payloadMetaRows(null)).toEqual([]);
    expect(payloadMetaRows(payload)).toEqual([
      { key: 'prefix_hash', label: 'Prefix hash', value: 'ph-p', mono: true, copyable: true },
      {
        key: 'prompt_cache_key',
        label: 'Prompt cache key',
        value: 'pk-p',
        mono: true,
        copyable: true,
      },
      {
        key: 'previous_response_id',
        label: 'Previous response id',
        value: 'prev-p',
        mono: true,
        copyable: true,
      },
      { key: 'main_key', label: 'Main key', value: 'main-p', mono: true, copyable: true },
      { key: 'token_estimate', label: 'Token estimate', value: '~150 tokens' },
      { key: 'total_tokens', label: 'Total tokens', value: '140' },
      { key: 'max_window', label: 'Max window', value: '8192' },
      { key: 'rebuild_turns', label: 'Rebuild turns', value: '4' },
      { key: 'turns_since_rebuild', label: 'Turns since rebuild', value: '2' },
    ]);

    expect(payloadMetaRows({ ...payload, prefix_hash: '', main_key: '' }).map((r) => r.key)).toEqual(
      ['prompt_cache_key', 'previous_response_id', 'token_estimate', 'total_tokens', 'max_window', 'rebuild_turns', 'turns_since_rebuild'],
    );

    expect(payloadBadges(null)).toEqual([]);
    expect(payloadBadges(payload)).toEqual([
      { label: 'profile-x', color: 'secondary' },
      { label: 'party', color: 'secondary' },
      { label: 'individual', color: 'secondary' },
      { label: 'scope scope-a', color: 'secondary' },
      { label: '1 blocks', color: 'secondary' },
      { label: '1 main blocks', color: 'secondary' },
      { label: 'Cached', color: 'success' },
    ]);
    expect(payloadBadges({ ...payload, cached: false, rebuilt: true })).toContainEqual({
      label: 'Rebuilt',
      color: 'info',
    });
    expect(payloadBadges({ ...payload, cached: false, rebuilt: true })).not.toContainEqual({
      label: 'Cached',
      color: 'success',
    });
  });
});

describe('party prompt summaries', () => {
  const payload: Payload = {
    blocks: [baseBlock()],
    main: [],
    max_window: 8192,
    rebuild_turns: 4,
    turns_since_rebuild: 1,
    token_estimate: 30,
    total_tokens: 25,
    prefix_hash: 'ph-a',
    warnings: ['party-warn'],
  };

  it('summarizes block/main counts, tokens, warnings and JSON', () => {
    expect(partyPromptSummaries(null)).toEqual([]);
    expect(partyPromptSummaries({})).toEqual([]);

    const summaries = partyPromptSummaries({ zeta: payload, alpha: { ...payload, blocks: [baseBlock(), baseBlock()] } });
    expect(summaries.map((entry) => entry.key)).toEqual(['alpha', 'zeta']);
    expect(summaries[0]?.summary).toBe('2 blocks - 0 main blocks - ~30 tokens - 25 total tokens');
    expect(summaries[1]?.summary).toBe('1 blocks - 0 main blocks - ~30 tokens - 25 total tokens');
    expect(summaries[0]?.blockCount).toBe(2);
    expect(summaries[0]?.mainCount).toBe(0);
    expect(summaries[0]?.tokenEstimate).toBe(30);
    expect(summaries[0]?.totalTokens).toBe(25);
    expect(summaries[0]?.prefixHash).toBe('ph-a');
    expect(summaries[0]?.warnings).toEqual(['party-warn']);
    expect(summaries[0]?.json).toContain('"prefix_hash": "ph-a"');
    expect(summaries[0]?.json).toContain('"token_estimate": 30');
  });

  it('handles empty/missing payload fields', () => {
    const summary = partyPromptSummary('k', null);
    expect(summary).toMatchObject({
      key: 'k',
      blockCount: 0,
      mainCount: 0,
      tokenEstimate: null,
      totalTokens: null,
      prefixHash: '',
      warnings: [],
      summary: '0 blocks - 0 main blocks',
    });
    expect(summary.json).toBe('{}');
  });
});

describe('payload request helpers', () => {
  it('validates allowed surfaces and omits empty/invalid values', () => {
    expect([...PAYLOAD_SURFACES]).toEqual(['user', 'party', 'universe']);
    expect(isPayloadSurface('user')).toBe(true);
    expect(isPayloadSurface('party')).toBe(true);
    expect(isPayloadSurface('universe')).toBe(true);
    expect(isPayloadSurface('')).toBe(false);
    expect(isPayloadSurface('admin')).toBe(false);
    expect(isPayloadSurface(null)).toBe(false);
    expect(isPayloadSurface(1)).toBe(false);

    expect(buildPayloadRequest('party')).toEqual({ surface: 'party' });
    expect(buildPayloadRequest('universe')).toEqual({ surface: 'universe' });
    expect(buildPayloadRequest('')).toEqual({});
    expect(buildPayloadRequest(null)).toEqual({});
    expect(buildPayloadRequest(undefined)).toEqual({});
    expect(buildPayloadRequest('bogus')).toEqual({});
  });
});

describe('prettyJson', () => {
  it('pretty prints JSON and falls back on undefined/circular', () => {
    expect(prettyJson({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(prettyJson(undefined)).toBe('undefined');
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(prettyJson(circular)).toBe('[object Object]');
  });
});

describe('extension definition parsing', () => {
  it('normalizes a valid definition envelope with namespaces and fields', () => {
    const definitions = parseExtensionDefinitions([rawDefinition]);
    expect(definitions).toHaveLength(1);
    const definition = definitions[0] as ExtensionDefinition;
    expect(definition.extUid).toBe('demo.stats');
    expect(definition.title).toBe('Demo Stats');
    expect(definition.name).toBe('stats');
    expect(definition.description).toBe('Tracks party hit points and mood as chat-scoped records.');
    expect(definition.raw).toBe(rawDefinition);
    expect(definition.namespaces).toHaveLength(1);
    const namespace = definition.namespaces[0] as ExtensionNamespaceDef;
    expect(namespace).toMatchObject({
      name: 'stats',
      label: 'Stats',
      section: 'party',
      description: 'Per-entry stat block for one tracked character or object.',
    });
    expect(namespace.fields).toEqual([
      { name: 'hp', type: 'number', label: 'HP' },
      { name: 'mood', type: 'string', label: 'Mood' },
    ]);
    expect(namespace.schema).toEqual(rawDefinition.namespaces[0]?.schema);
    expect(namespace.columns).toEqual(['hp', 'mood']);
  });

  it('falls back title/name/label and skips malformed entries', () => {
    const definitions = parseExtensionDefinitions([
      null,
      'string',
      {},
      { ext_uid: '   ' },
      { ext_uid: ' a ' },
      { ext_uid: 'a', namespaces: [] },
      { ext_uid: 'b', name: 'bee', namespaces: 'bad' },
      {
        ext_uid: 'c',
        namespaces: [
          null,
          {},
          { name: '   ' },
          { name: 'ns1', fields: 'not-array' },
          { name: 'ns1', fields: [{ name: 'x' }] },
          {
            name: 'ns2',
            fields: [null, { label: 'no name' }, { name: 'ok', type: '  ' }],
          },
        ],
      },
    ]);
    expect(definitions.map((definition) => definition.extUid)).toEqual(['a', 'b', 'c']);

    const a = definitionForExtUid(definitions, 'a');
    expect(a).toMatchObject({ title: 'a', name: 'a', namespaces: [] });

    const b = definitionForExtUid(definitions, 'b');
    expect(b?.title).toBe('bee');
    expect(b?.name).toBe('bee');
    expect(b?.namespaces).toEqual([]);

    const c = definitionForExtUid(definitions, 'c');
    expect(c?.title).toBe('c');
    expect(c?.namespaces.map((entry) => entry.name)).toEqual(['ns1', 'ns2']);
    expect(c?.namespaces[0]).toMatchObject({ name: 'ns1', label: 'ns1', fields: [] });
    expect(c?.namespaces[1]?.fields).toEqual([{ name: 'ok' }]);
  });

  it('maps definitions by ext uid and resolves namespaces/titles', () => {
    const definitions = parseExtensionDefinitions([rawDefinition, { ext_uid: 'other' }]);
    const map = definitionsByExtUid(definitions);
    expect([...map.keys()]).toEqual(['demo.stats', 'other']);
    expect(definitionsByExtUid(null).size).toBe(0);
    expect(definitionForExtUid(definitions, 'missing')).toBeNull();
    expect(definitionForExtUid(definitions, null)).toBeNull();

    const definition = definitionForExtUid(definitions, 'demo.stats');
    expect(namespaceForDefinition(definition, 'stats')?.name).toBe('stats');
    expect(namespaceForDefinition(definition, 'missing')).toBeNull();
    expect(namespaceForDefinition(null, 'stats')).toBeNull();
    expect(extensionDisplayTitle(definition, 'demo.stats')).toBe('Demo Stats');
    expect(extensionDisplayTitle(definitionForExtUid(definitions, 'other'), 'other')).toBe('other');
    expect(extensionDisplayTitle(null, 'demo.stats')).toBe('demo.stats');
  });
});

describe('extension records, columns, cells and raw fallback', () => {
  const definitions = parseExtensionDefinitions([rawDefinition]);

  it('groups records by (ext_uid, namespace) and sorts ext/namespace/entry', () => {
    const records = [
      baseRecord({ entry: 'zeta', ext_uid: 'demo.stats', namespace: 'stats' }),
      baseRecord({ entry: 'alpha', ext_uid: 'demo.stats', namespace: 'stats' }),
      baseRecord({ entry: 'other', ext_uid: 'other.ext', namespace: 'inv', value: {} }),
      baseRecord({ entry: 'beta', ext_uid: 'demo.stats', namespace: 'stats', revision: 2 }),
      baseRecord({ entry: 'beta', ext_uid: 'demo.stats', namespace: 'stats', revision: 1 }),
      baseRecord({ entry: 'a', ext_uid: 'demo.stats', namespace: 'inv', value: {} }),
    ];
    const groups = groupExtensionRecords(records);
    expect(groups.map((group) => [group.extUid, group.namespace])).toEqual([
      ['demo.stats', 'inv'],
      ['demo.stats', 'stats'],
      ['other.ext', 'inv'],
    ]);
    const stats = groups[1];
    expect(stats?.records.map((record) => `${record.entry}:${record.revision}`)).toEqual([
      'alpha:1',
      'beta:1',
      'beta:2',
      'zeta:1',
    ]);
    expect(groupExtensionRecords(null)).toEqual([]);
    // Malformed records are skipped defensively.
    expect(groupExtensionRecords([{ ext_uid: 5 } as unknown as ExtensionRecordView])).toEqual([]);
  });

  it('derives columns from fields with humanized labels', () => {
    expect(extensionColumns(null)).toEqual([]);
    const stats = namespaceForDefinition(definitionForExtUid(definitions, 'demo.stats'), 'stats');
    expect(extensionColumns(stats)).toEqual([
      { key: 'hp', label: 'HP', type: 'number' },
      { key: 'mood', label: 'Mood', type: 'string' },
    ]);
    const unlabeled: ExtensionNamespaceDef = {
      name: 'x',
      label: 'X',
      fields: [{ name: 'hit_points' }, { name: 'max-hp' }],
    };
    expect(extensionColumns(unlabeled)).toEqual([
      { key: 'hit_points', label: 'Hit points' },
      { key: 'max-hp', label: 'Max hp' },
    ]);
    expect(humanizeFieldName('')).toBe('');
  });

  it('stringifies cells safely: primitives text, objects compact JSON, missing dash', () => {
    expect(formatExtensionCell(undefined)).toBe('-');
    expect(formatExtensionCell(null)).toBe('-');
    expect(formatExtensionCell('text')).toBe('text');
    expect(formatExtensionCell(12)).toBe('12');
    expect(formatExtensionCell(true)).toBe('true');
    expect(formatExtensionCell({ a: 1 })).toBe('{"a":1}');
    expect(formatExtensionCell([1, 2])).toBe('[1,2]');
    expect(formatExtensionCell(BigInt(5))).toBe('5');
  });

  it('builds table rows with entry/revision/updated and formatted cells', () => {
    const columns = [
      { key: 'hp', label: 'HP' },
      { key: 'mood', label: 'Mood' },
    ];
    const rows = extensionTableRows(
      [
        baseRecord({ entry: 'hero', value: { hp: 12, mood: 'wary' } }),
        baseRecord({ entry: 'npc', value: { hp: 1 } }),
      ],
      columns,
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      entry: 'hero',
      revision: 1,
      updated_at: 2000,
      cells: { hp: '12', mood: 'wary' },
      value: { hp: 12, mood: 'wary' },
    });
    expect(rows[1]?.cells).toEqual({ hp: '1', mood: '-' });
  });

  it('builds raw envelopes, value-only JSON, definitions JSON and record keys', () => {
    const record = baseRecord({ entry: 'hero' });
    expect(rawExtensionRecord(record)).toEqual({
      ext_uid: 'demo.stats',
      namespace: 'stats',
      entry: 'hero',
      value: { hp: 12, mood: 'wary' },
      revision: 1,
      created_at: 1000,
      updated_at: 2000,
    });
    expect(extensionRecordJson(record)).toContain('"ext_uid": "demo.stats"');
    expect(extensionRecordJson(record)).toContain('"hp": 12');
    expect(extensionValueJson(record)).toBe('{\n  "hp": 12,\n  "mood": "wary"\n}');
    expect(extensionJson({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(extensionDefinitionsJson([rawDefinition])).toContain('"ext_uid": "demo.stats"');
    expect(extensionDefinitionsJson(null)).toBe('[]');
    expect(extensionRecordKey(record)).toBe('demo.stats\u0000stats\u0000hero');
  });

  it('chooses table mode only when definition namespace fields + object values exist', () => {
    const records = [baseRecord({ entry: 'hero' })];
    const group = groupExtensionRecords(records)[0]!;

    const table = extensionGroupView(group, definitions);
    expect(table.mode).toBe('table');
    expect(table.notice).toBeNull();
    expect(table.definition?.extUid).toBe('demo.stats');
    expect(table.namespaceDef?.name).toBe('stats');
    expect(table.columns).toHaveLength(2);
    expect(table.rows).toHaveLength(1);
    expect(table.records).toHaveLength(1);

    const missingDefinition = extensionGroupView(group, []);
    expect(missingDefinition.mode).toBe('raw');
    expect(missingDefinition.definition).toBeNull();
    expect(missingDefinition.namespaceDef).toBeNull();
    expect(missingDefinition.notice).toBe(
      `No definition found for extension "demo.stats". ${MISSING_DEFINITION_NOTICE}`,
    );

    const unknownNamespaceGroup = groupExtensionRecords([
      baseRecord({ entry: 'sword', namespace: 'inventory', value: { qty: 1 } }),
    ])[0]!;
    const unknownNamespace = extensionGroupView(unknownNamespaceGroup, definitions);
    expect(unknownNamespace.mode).toBe('raw');
    expect(unknownNamespace.namespaceDef).toBeNull();
    expect(unknownNamespace.notice).toContain(
      'No definition found for namespace "inventory" in extension "demo.stats".',
    );
    expect(unknownNamespace.notice).toContain(MISSING_DEFINITION_NOTICE);

    const noColumnsDefs = parseExtensionDefinitions([
      { ext_uid: 'demo.stats', namespaces: [{ name: 'stats', fields: [] }] },
    ]);
    const noColumns = extensionGroupView(group, noColumnsDefs);
    expect(noColumns.mode).toBe('raw');
    expect(noColumns.notice).toBe('Namespace "stats" declares no fields; showing raw records.');

    const nonObjectGroup = groupExtensionRecords([
      baseRecord({ entry: 'flag', value: 'raw-string' }),
    ])[0]!;
    const nonObject = extensionGroupView(nonObjectGroup, definitions);
    expect(nonObject.mode).toBe('raw');
    expect(nonObject.notice).toBe(
      'Records in namespace "stats" are not object values; showing raw JSON.',
    );

    const views = extensionGroupViews(records, [rawDefinition]);
    expect(views).toHaveLength(1);
    expect(views[0]?.mode).toBe('table');
  });
});

describe('extension renderer key selection', () => {
  it('prefers ext_uid:namespace then ext_uid and trims inputs', () => {
    expect(extensionRendererKeys('demo.stats', 'stats')).toEqual([
      'demo.stats:stats',
      'demo.stats',
    ]);
    expect(extensionRendererKeys(' demo.stats ', ' stats ')).toEqual([
      'demo.stats:stats',
      'demo.stats',
    ]);
    expect(extensionRendererKeys('demo.stats', null)).toEqual(['demo.stats']);
    expect(extensionRendererKeys('demo.stats', '')).toEqual(['demo.stats']);
    expect(extensionRendererKeys('demo.stats', '  ')).toEqual(['demo.stats']);
    expect(extensionRendererKeys('', 'stats')).toEqual([]);
    expect(extensionRendererKeys('   ', 'stats')).toEqual([]);
  });
});

describe('party prompt titles', () => {
  it('names the member or the group instead of the scope key', () => {
    const party = { members: [{ id: 'm1', name: 'Mira' }] };
    expect(partyPromptTitle(party, 'party:m1')).toBe('Mira');
    expect(partyPromptTitle(party, 'party:group')).toBe('Party group');
    expect(partyPromptTitle(null, 'party:m9')).toBe('m9');
  });
});
