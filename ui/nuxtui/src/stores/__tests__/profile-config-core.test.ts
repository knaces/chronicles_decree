import { describe, expect, it } from 'vitest';
import type { ConnectionDTO, Provenance } from '@/contracts/wire.generated';
import { PARTY_ROLE_PAIR_MESSAGE } from '../settings-core';
import {
  BUDGET_SHARES_SUM_MESSAGE,
  EFFECTIVE_SUMMARY_MAX_LENGTH,
  PROFILE_CONFIG_DRAFT_KIND,
  PROFILE_FIELD_DEFS,
  PROFILE_FORM_TABS,
  browserEngineEnabled,
  buildProfileTabPatch,
  formatEffectiveSummary,
  isLeafStored,
  normalizeAdvancedProfileJson,
  profileDraftFromConflictCurrent,
  profileFieldDefs,
  profileProspectiveValues,
  profileSnapshotFromCurrent,
  profileTabDraftFromValues,
  provenanceByPath,
  removeDraftLeaf,
  seedStatusForPath,
  setDraftLeaf,
  validateProfileTab,
} from '../profile-config-core';

function connection(id: string, type: 'chat' | 'image'): ConnectionDTO {
  return {
    api_id: 'api1',
    context_size: 8192,
    created_at: 1,
    extra_headers: {},
    id,
    max_concurrency: 2,
    model: 'gpt-4o-mini',
    name: id,
    options: {},
    party: {},
    provider_config: {},
    revision: 1,
    scroll: {},
    tokenizer: '',
    type,
    updated_at: 1,
  };
}

function provenance(path: string, status: string): Provenance {
  return {
    leaf_hash: `h-${path}`,
    path,
    source_version: '1',
    status,
    unit: 'profile',
    updated_at: 1,
  };
}

const DEFAULT_PATHS = [
  'chat.connection_id',
  'party.role.response_connection_id',
  'party.role.generation_connection_id',
  'image.connection_id',
  'image.text_connection_id',
  'guided.connection_id',
  'reword.connection_id',
  'speech.connection_id',
  'music.connection_id',
  'vectors.connection_id',
];

const NEW_CHAT_PATHS = [
  'chat.new_type',
  'chat.internet_pictures',
  'speech.auto',
  'speech.read',
  'speech.narrator_voice',
  'music.mode',
  'music.categories',
  'music.per_mood',
  'music.auto_max',
  'music.auto_turns',
  'music.auto_rest',
  'prompting.promptbook',
  'prompting.lorebook',
  'party.chat.reading_speed',
  'party.chat.world',
  'party.chat.world_triggers',
  'party.user_character_id',
  'expressions.mode',
  'expressions.several',
  'expressions.keywords',
];

const PROMPT_PATHS = [
  'guided.universe.template',
  'guided.universe.schema',
  'guided.scenario.template',
  'guided.scenario.schema',
  'guided.greeting.template',
  'guided.greeting.schema',
  'guided.character.template',
  'guided.character.schema',
  'guided.lorebook.template',
  'guided.lorebook.schema',
  'guided.lore_entry.template',
  'guided.lore_entry.schema',
  'guided.document.template',
  'guided.document.schema',
  'guided.music.template',
  'guided.music.schema',
  'prompting.music.moods',
  'prompting.music.style',
  'prompting.scene.action_writer_enabled',
  'prompting.scene.action_writer',
  'prompting.scene.image_model',
  'prompting.scene.cot_instruction',
  'prompting.scene.final_instruction',
  'prompting.scene.final_role',
  'prompting.scene.continue_instruction',
  'prompting.scene.draft_instruction',
  'reword.instruction',
  'prompting.scene.expression_writer',
  'prompting.universe.reactions',
  'prompting.universe.party_header',
  'prompting.universe.party_footer',
  'prompting.universe.party_post',
  'prompting.universe.party_post_name',
  'prompting.universe.chat_turn',
  'prompting.universe.party_cot',
  'prompting.universe.party_final',
  'prompting.universe.party_final_name',
  'party.world_advance',
  'prompting.advance.none',
  'prompting.advance.micro_beat',
  'prompting.advance.half_beat',
  'prompting.advance.beat',
  'prompting.advance.full_turn',
  'prompting.party.single',
  'prompting.party.single_sticky',
  'prompting.party.single_asked',
  'prompting.party.narrator',
  'prompting.party.single_chat',
  'prompting.party.chat_answer',
  'prompting.party.chat_pass',
  'prompting.party.chat_leave',
  'prompting.party.group',
  'prompting.party.group_sticky',
  'prompting.party.cot',
  'prompting.party.post',
  'prompting.party.post_piggyback',
  'prompting.party.example',
  'prompting.party.member_info',
  'prompting.party.instruction_append',
];

const QUEUE_PATHS = [
  'generation.api_slots',
  'generation.connection_slots',
  'generation.max_global_jobs',
  'generation.max_chat_jobs',
  'generation.adaptive.enabled',
  'generation.adaptive.min_concurrency',
  'generation.adaptive.pool_max',
  'generation.adaptive.increment_timer_secs',
  'generation.adaptive.initial_cooldown_secs',
  'generation.adaptive.max_cooldown_secs',
  'generation.adaptive.max_retry_wait_secs',
  'generation.adaptive.max_attempts',
];

const IMAGE_PATHS = [
  'image.auto_every',
  'image.auto_max',
  'image.auto_turns',
  'image.auto_rest',
  'image.auto_per_speaker',
  'image.scene_backgrounds',
  'image.scenes_per_place',
  'image.max_tokens',
  'image.max_turns',
  'image.width',
  'image.height',
  'image.steps',
  'image.cfg',
  'prompting.image.focus',
  'prompting.image.focus_instructions.free',
  'prompting.image.focus_instructions.blank',
  'prompting.image.focus_instructions.env',
  'prompting.image.focus_instructions.user',
  'prompting.image.focus_instructions.npc',
  'prompting.image.focus_instructions.active',
  'prompting.image.style',
  'prompting.image.textgen_pre',
  'prompting.image.textgen_post',
  'prompting.image.background',
];

const SCROLL_PATHS = [
  'scroll.turn_grouping',
  'scroll.party_turn_grouping',
  'scroll.lore.allow_overage',
  'scroll.lore.percent',
  'scroll.lore.tokens',
  'scroll.lore.append_percent',
  'scroll.lore.append_tokens',
  'scroll.lore.transient_percent',
  'scroll.recall.max_tokens',
  'scroll.examples.mode',
  'scroll.examples.turns',
  'scroll.connection.budget.mode',
  'scroll.connection.budget.preset',
  'scroll.connection.budget.cot',
  'scroll.connection.budget.compression',
  'scroll.connection.budget.recent_rounds',
  'scroll.connection.budget.rebuild_turns',
  'scroll.connection.budget.shares.reserved',
  'scroll.connection.budget.shares.verbatim',
  'scroll.connection.budget.shares.compression',
  'scroll.connection.cache.ttl_secs',
  'scroll.connection.cache.death_secs',
  'scroll.connection.cache.previous_response_id',
  'scroll.connection.cache.prompt_cache_key',
  'scroll.connection.cache.breakpoints',
  'scroll.connection.cache.breakpoint_ttl',
  'scroll.connection.cache.billing_mode',
  'scroll.connection.cache.keepalive',
];

const COMPRESSION_PATHS = [
  'compression.engines',
  'compression.llm.connection_id',
  'compression.llm.mode',
  'compression.llm.min_chars',
  'compression.llm.context_rows',
  'compression.llm.trim_prompt',
  'compression.llm.summary_prompt',
  'compression.keep_turns',
  'compression.min_chars',
  'compression.use_server',
  'compression.server_profile',
  'compression.server_rate',
];

describe('profile field defs', () => {
  it('owns the exact leaf paths per tab without duplicates', () => {
    const defaults = profileFieldDefs('defaults');
    const newChats = profileFieldDefs('new-chats');
    const prompts = profileFieldDefs('prompts');
    const queue = profileFieldDefs('global-queue');
    const images = profileFieldDefs('images');
    const scroll = profileFieldDefs('scroll');
    const compression = profileFieldDefs('compression');
    expect(defaults.map((def) => def.path).sort()).toEqual([...DEFAULT_PATHS].sort());
    expect(newChats.map((def) => def.path).sort()).toEqual([...NEW_CHAT_PATHS].sort());
    expect(prompts.map((def) => def.path).sort()).toEqual([...PROMPT_PATHS].sort());
    expect(queue.map((def) => def.path).sort()).toEqual([...QUEUE_PATHS].sort());
    expect(images.map((def) => def.path).sort()).toEqual([...IMAGE_PATHS].sort());
    expect(scroll.map((def) => def.path).sort()).toEqual([...SCROLL_PATHS].sort());
    expect(compression.map((def) => def.path).sort()).toEqual([...COMPRESSION_PATHS].sort());
    expect(defaults).toHaveLength(10);
    expect(newChats).toHaveLength(20);
    expect(prompts).toHaveLength(59);
    expect(queue).toHaveLength(12);
    expect(images).toHaveLength(24);
    expect(scroll).toHaveLength(28);
    expect(compression).toHaveLength(12);
    expect(compression.find((def) => def.path === 'compression.engines')).toMatchObject({
      control: 'engines',
      section: 'Engines',
    });
    expect(PROFILE_FIELD_DEFS).toHaveLength(89 + 12 + 24 + 28 + 12);
    const allPaths = PROFILE_FIELD_DEFS.map((def) => def.path);
    expect(new Set(allPaths).size).toBe(allPaths.length);
    expect(PROFILE_FORM_TABS).toEqual([
      'defaults',
      'new-chats',
      'prompts',
      'global-queue',
      'images',
      'scroll',
      'compression',
    ]);
    expect(PROFILE_CONFIG_DRAFT_KIND).toBe('profile_config');
  });

  it('never duplicates prompting.image in defaults', () => {
    const defaults = profileFieldDefs('defaults');
    expect(defaults.some((def) => def.path.startsWith('prompting.image.'))).toBe(false);
    // Role image refs are owned by Defaults, not Images.
    expect(defaults.some((def) => def.path === 'image.connection_id')).toBe(true);
    expect(defaults.some((def) => def.path === 'image.text_connection_id')).toBe(true);
    expect(profileFieldDefs('images').some((def) => def.path === 'image.connection_id')).toBe(false);
  });

  it('carries control metadata (role kinds/pairs, options, bounds, integer flag)', () => {
    const byPath = new Map(PROFILE_FIELD_DEFS.map((def) => [def.path, def]));
    expect(byPath.get('chat.connection_id')).toMatchObject({
      control: 'connection',
      roleKind: 'chat',
      section: 'Default connections',
    });
    expect(byPath.get('party.role.response_connection_id')).toMatchObject({
      control: 'connection',
      roleKind: 'party.response',
      pair: true,
    });
    expect(byPath.get('party.role.generation_connection_id')).toMatchObject({
      roleKind: 'party.generation',
      pair: true,
    });
    expect(byPath.get('party.user_character_id')).toMatchObject({
      control: 'character',
      section: 'Start of a chat',
    });
    expect(byPath.get('prompting.promptbook')).toMatchObject({ control: 'promptbook-refs' });
    expect(byPath.get('prompting.lorebook')).toMatchObject({ control: 'lorebook-refs' });
    expect(byPath.get('prompting.scene.final_role')?.options?.map((opt) => opt.value)).toEqual([
      'system',
      'user',
      'assistant',
    ]);
    expect(byPath.get('prompting.image.focus')?.options?.map((opt) => opt.value)).toEqual([
      'free',
      'blank',
      'env',
      'user',
      'npc',
      'active',
    ]);
    expect(byPath.get('party.world_advance')?.options?.map((opt) => opt.value)).toEqual([
      'none', 'micro_beat', 'half_beat', 'beat', 'full_turn',
    ]);
    expect(byPath.get('generation.api_slots')).toMatchObject({
      control: 'integer',
      integer: true,
      min: 0,
    });
    expect(byPath.get('generation.adaptive.enabled')).toMatchObject({ control: 'boolean' });
    expect(byPath.get('image.cfg')).toMatchObject({ control: 'number', min: 0 });
    expect(byPath.get('image.cfg')?.integer).toBeUndefined();
  });

  it('carries scroll/compression bounds, select options, and share number controls', () => {
    const byPath = new Map(PROFILE_FIELD_DEFS.map((def) => [def.path, def]));
    expect(byPath.get('scroll.turn_grouping')).toMatchObject({
      control: 'select',
      section: 'Turn grouping',
    });
    expect(byPath.get('scroll.turn_grouping')?.options?.map((opt) => opt.value)).toEqual([
      'full_round',
      'party_rows',
    ]);
    expect(byPath.get('scroll.party_turn_grouping')?.options?.map((opt) => opt.value)).toEqual([
      'full_round',
      'party_rows',
    ]);
    expect(byPath.get('scroll.lore.percent')).toMatchObject({
      control: 'integer',
      integer: true,
      min: 0,
      max: 80,
    });
    expect(byPath.get('scroll.lore.append_percent')).toMatchObject({ min: 0, max: 100 });
    expect(byPath.get('scroll.lore.append_tokens')).toMatchObject({ min: 0, max: 64000 });
    expect(byPath.get('scroll.lore.tokens')).toMatchObject({ min: 0, max: 64000 });
    expect(byPath.get('scroll.lore.transient_percent')).toMatchObject({ min: 0, max: 100 });
    expect(byPath.get('scroll.lore.allow_overage')).toMatchObject({ control: 'boolean' });
    expect(byPath.get('scroll.connection.budget.mode')?.options?.map((opt) => opt.value)).toEqual([
      'simple',
      'advanced',
    ]);
    expect(byPath.get('scroll.connection.budget.preset')?.options?.map((opt) => opt.value)).toEqual([
      'balanced',
      'traditional',
    ]);
    expect(
      byPath.get('scroll.connection.budget.compression')?.options?.map((opt) => opt.value),
    ).toEqual(['off', 'balanced']);
    expect(byPath.get('scroll.connection.budget.shares.reserved')).toMatchObject({
      control: 'number',
      min: 0,
      max: 100,
    });
    expect(byPath.get('scroll.connection.budget.shares.reserved')?.integer).toBeUndefined();
    expect(byPath.get('scroll.connection.budget.shares.verbatim')).toMatchObject({
      control: 'number',
      min: 0,
      max: 100,
    });
    expect(byPath.get('scroll.connection.budget.shares.compression')).toMatchObject({
      control: 'number',
      min: 0,
      max: 100,
    });
    expect(
      byPath.get('scroll.connection.cache.previous_response_id')?.options?.map((opt) => opt.value),
    ).toEqual(['auto', 'on', 'off']);
    expect(
      byPath.get('scroll.connection.cache.prompt_cache_key')?.options?.map((opt) => opt.value),
    ).toEqual(['auto', 'on', 'off']);
    expect(byPath.get('scroll.connection.cache.billing_mode')).toMatchObject({
      control: 'select',
      section: 'Prompt cache',
    });
    expect(
      byPath.get('scroll.connection.cache.billing_mode')?.options?.map((opt) => opt.value),
    ).toEqual(['payg', 'subscription']);
    expect(byPath.get('scroll.connection.cache.keepalive')).toMatchObject({
      control: 'select',
      section: 'Prompt cache',
    });
    expect(
      byPath.get('scroll.connection.cache.keepalive')?.options?.map((opt) => opt.value),
    ).toEqual(['auto', 'off']);
    expect(byPath.get('compression.keep_turns')).toMatchObject({
      control: 'integer',
      integer: true,
      min: 0,
    });
    expect(byPath.get('compression.min_chars')).toMatchObject({ control: 'integer', min: 0 });
    expect(byPath.get('compression.use_server')).toMatchObject({ control: 'boolean' });
    expect(byPath.get('compression.server_profile')?.options?.map((opt) => opt.value)).toEqual([
      'off',
      'light',
      'balanced',
      'strong',
      'custom',
    ]);
    expect(byPath.get('compression.server_rate')).toMatchObject({
      control: 'number',
      min: 0,
      max: 1,
    });
  });
});

describe('sparse stored draft helpers', () => {
  it('extracts only non-null tab-owned leaves nested by path', () => {
    const values = {
      chat: { connection_id: 'c1' },
      image: { connection_id: 'img1', width: 1024 },
      prompting: { promptbook: ['pb1'] },
      generation: { api_slots: 4 },
      guided: { universe: { template: '  tpl  ' } },
    };
    expect(profileTabDraftFromValues(values, 'defaults')).toEqual({
      chat: { connection_id: 'c1' },
      image: { connection_id: 'img1' },
    });
    expect(profileTabDraftFromValues(values, 'new-chats')).toEqual({ prompting: { promptbook: ['pb1'] } });
    expect(profileTabDraftFromValues(values, 'prompts')).toEqual({ guided: { universe: { template: '  tpl  ' } } });
    expect(profileTabDraftFromValues(values, 'images')).toEqual({ image: { width: 1024 } });
    expect(profileTabDraftFromValues(values, 'global-queue')).toEqual({
      generation: { api_slots: 4 },
    });
    expect(profileTabDraftFromValues(null, 'defaults')).toEqual({});
  });

  it('sets/removes leaves immutably, pruning empty containers and cloning values', () => {
    let draft: Record<string, unknown> = {};
    draft = setDraftLeaf(draft, 'chat.connection_id', 'c1');
    draft = setDraftLeaf(draft, 'prompting.promptbook', ['a', 'b']);
    const snapshot = JSON.parse(JSON.stringify(draft));
    const next = setDraftLeaf(draft, 'chat.connection_id', 'c2');
    expect(draft).toEqual(snapshot);
    expect(next.chat).toEqual({ connection_id: 'c2' });
    next.chat = { connection_id: 'mutated' };
    expect(draft.chat).toEqual({ connection_id: 'c1' });
    expect(next.prompting).toEqual({ promptbook: ['a', 'b'] });

    const removed = removeDraftLeaf(draft, 'prompting.promptbook');
    expect(removed).toEqual({ chat: { connection_id: 'c1' } });
    expect(draft).toEqual(snapshot);

    const cleared = setDraftLeaf(draft, 'chat.connection_id', undefined);
    expect(cleared).toEqual({ prompting: { promptbook: ['a', 'b'] } });
    const clearedNull = setDraftLeaf(draft, 'chat.connection_id', null);
    expect(clearedNull).toEqual({ prompting: { promptbook: ['a', 'b'] } });
    const removedNested = removeDraftLeaf(next, 'chat.connection_id');
    expect(removedNested).toEqual({ prompting: { promptbook: ['a', 'b'] } });
    expect(removeDraftLeaf({}, 'chat.connection_id')).toEqual({});
  });

  it('detects stored leaves including falsy values but not null/undefined', () => {
    expect(isLeafStored({ chat: { connection_id: 'c1' } }, 'chat.connection_id')).toBe(true);
    expect(isLeafStored({ prompting: { promptbook: [] } }, 'prompting.promptbook')).toBe(true);
    expect(isLeafStored({ image: { cfg: 0 } }, 'image.cfg')).toBe(true);
    expect(isLeafStored({ generation: { adaptive: { enabled: false } } }, 'generation.adaptive.enabled')).toBe(true);
    expect(isLeafStored({ chat: { connection_id: '' } }, 'chat.connection_id')).toBe(true);
    expect(isLeafStored({ chat: { connection_id: null } }, 'chat.connection_id')).toBe(false);
    expect(isLeafStored({}, 'chat.connection_id')).toBe(false);
    expect(isLeafStored(null, 'chat.connection_id')).toBe(false);
  });

  it('builds prospective values by overlaying draft on effective values', () => {
    expect(
      profileProspectiveValues(
        { chat: { connection_id: 'eff' }, prompting: { promptbook: ['a'] } },
        { chat: { connection_id: 'draft' }, prompting: { promptbook: ['b'] } },
      ),
    ).toEqual({ chat: { connection_id: 'draft' }, prompting: { promptbook: ['b'] } });
  });
});

describe('buildProfileTabPatch', () => {
  it('builds nested patch + absolute clear for changed owned leaves only', () => {
    const baseline = {
      chat: { connection_id: 'a', new_type: 'narrative' },
      prompting: { promptbook: ['p1'], scene: { final_role: 'system' } },
      generation: { api_slots: 2 },
    };
    const draft = {
      chat: { connection_id: 'b' },
      prompting: { promptbook: ['p1', 'p2'], lorebook: ['l1'] },
      image: { width: 2048 },
      generation: { api_slots: 9 },
    };
    const body = buildProfileTabPatch('new-chats', baseline, draft, 5);
    expect(body).toEqual({
      expected_revision: 5,
      patch: {
        prompting: { promptbook: ['p1', 'p2'], lorebook: ['l1'] },
      },
      clear: ['chat.new_type'],
    });
  });

  it('treats null draft leaves as absent/clear and ignores non-tab leaves', () => {
    const baseline = { chat: { connection_id: 'a' }, image: { width: 1024 } };
    const draft = { chat: { connection_id: null }, image: { width: 2048 } };
    const body = buildProfileTabPatch('defaults', baseline, draft, 1);
    expect(body).toEqual({ expected_revision: 1, clear: ['chat.connection_id'] });
    const imageBody = buildProfileTabPatch('images', baseline, draft, 2);
    expect(imageBody).toEqual({ expected_revision: 2, patch: { image: { width: 2048 } } });

    const nullAbsent = buildProfileTabPatch(
      'defaults',
      {},
      { chat: { connection_id: null } },
      3,
    );
    expect(nullAbsent).toEqual({ expected_revision: 3 });
  });

  it('returns only expected_revision when values are structurally equal', () => {
    const baseline = {
      prompting: { promptbook: ['a'], scene: { final_role: 'system' } },
      generation: { api_slots: 2 },
    };
    const draft = JSON.parse(JSON.stringify(baseline));
    expect(buildProfileTabPatch('defaults', baseline, draft, 4)).toEqual({
      expected_revision: 4,
    });
    expect(buildProfileTabPatch('global-queue', baseline, { generation: { api_slots: 2 } }, 4)).toEqual({
      expected_revision: 4,
    });
  });

  it('supports clearing when baseline has leaves and draft is empty', () => {
    const body = buildProfileTabPatch(
      'global-queue',
      { generation: { api_slots: 3, adaptive: { enabled: true, pool_max: 8 } } },
      {},
      6,
    );
    expect(body).toEqual({
      expected_revision: 6,
      clear: [
        'generation.api_slots',
        'generation.adaptive.enabled',
        'generation.adaptive.pool_max',
      ],
    });
  });
});

describe('validateProfileTab', () => {
  const connections = [connection('chat-1', 'chat'), connection('img-1', 'image')];

  it('validates changed numeric bounds, booleans, selects, and arrays only', () => {
    // Unchanged inherited defaults never block even if values would be invalid.
    expect(
      validateProfileTab('global-queue', {
        baseline: {},
        draft: {},
        effectiveValues: { generation: { api_slots: 0 } },
      }),
    ).toEqual([]);

    const issues = validateProfileTab('global-queue', {
      baseline: {},
      draft: {
        generation: {
          api_slots: -1,
          connection_slots: 2.5,
          max_global_jobs: '4' as never,
          max_chat_jobs: 4,
          adaptive: {
            enabled: 'yes' as never,
            min_concurrency: 0,
            pool_max: 1,
            increment_timer_secs: 0,
            initial_cooldown_secs: -1,
            max_cooldown_secs: 0,
            max_retry_wait_secs: 0,
            max_attempts: 1.5,
          },
        },
      },
    });
    expect(issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining([
        'generation.api_slots',
        'generation.connection_slots',
        'generation.max_global_jobs',
        'generation.adaptive.enabled',
        'generation.adaptive.min_concurrency',
        'generation.adaptive.increment_timer_secs',
        'generation.adaptive.initial_cooldown_secs',
        'generation.adaptive.max_attempts',
      ]),
    );
    expect(issues.map((issue) => issue.path)).not.toContain('generation.max_chat_jobs');
    expect(issues.map((issue) => issue.path)).not.toContain('generation.adaptive.pool_max');
    // 0 is "no limit".
    expect(
      validateProfileTab('global-queue', {
        baseline: {},
        draft: { generation: { adaptive: { pool_max: 0 } } },
      }).map((issue) => issue.path),
    ).not.toContain('generation.adaptive.pool_max');
    expect(issues.map((issue) => issue.path)).not.toContain('generation.adaptive.max_cooldown_secs');
    expect(issues.map((issue) => issue.path)).not.toContain('generation.adaptive.max_retry_wait_secs');

    expect(
      validateProfileTab('global-queue', {
        baseline: {},
        draft: {
          generation: {
            api_slots: 1,
            adaptive: { enabled: false, pool_max: 4, min_concurrency: 1, max_retry_wait_secs: 0 },
          },
        },
      }),
    ).toEqual([]);
  });

  it('validates images values: cfg > 0, min bounds, select options, string/list types', () => {
    const validDraft = {
      image: { max_tokens: 1, max_turns: 2, width: 512, height: 512, steps: 20, cfg: 0.5 },
      prompting: {
        image: {
          focus: 'env',
          focus_instructions: { env: 'Establishing shot.' },
          style: '',
          textgen_pre: '',
          textgen_post: '',
        },
      },
    };
    expect(
      validateProfileTab('images', { baseline: {}, draft: validDraft, effectiveValues: {} }),
    ).toEqual([]);

    const invalid = validateProfileTab('images', {
      baseline: {},
      draft: {
        image: { max_tokens: 0, max_turns: 1.5, width: -1, cfg: 0 },
        prompting: {
          image: {
            focus: 'unknown',
            focus_instructions: { free: 42 as never },
          },
        },
      },
      effectiveValues: {},
    });
    expect(invalid.map((issue) => issue.path)).toEqual(
      expect.arrayContaining([
        'image.max_tokens',
        'image.max_turns',
        'image.width',
        'image.cfg',
        'prompting.image.focus',
        'prompting.image.focus_instructions.free',
      ]),
    );
    expect(invalid.find((issue) => issue.path === 'image.cfg')?.message).toContain('greater than 0');

    const clears = validateProfileTab('images', {
      baseline: {
        image: { cfg: 0 },
        prompting: { image: { focus: 'bogus' } },
      },
      draft: {},
      effectiveValues: {},
    });
    expect(clears).toEqual([]);
  });

  it('validates string/list/select leaves of new chats and prompts', () => {
    const draft = {
      prompting: {
        scene: { final_role: 'assistant', final_instruction: 42 as never },
        promptbook: ['pb1', 3] as unknown as string[],
        lorebook: 'not-array' as never,
        party: { single: ['bad'] as never },
      },
      party: { user_character_id: 7 as never },
    };
    const wrong = (tab: 'new-chats' | 'prompts', value: Record<string, unknown>) =>
      validateProfileTab(tab, { baseline: {}, draft: value, effectiveValues: {}, connections })
        .map((issue) => issue.path)
        .sort();
    expect(wrong('new-chats', draft)).toEqual(['party.user_character_id', 'prompting.lorebook', 'prompting.promptbook']);
    expect(wrong('prompts', draft)).toEqual(['prompting.party.single', 'prompting.scene.final_instruction']);
    expect(wrong('prompts', { prompting: { scene: { final_role: 'developer' } } })).toEqual(['prompting.scene.final_role']);
  });

  it('validates changed role references via settings-core and party pair when either half changed', () => {
    const missing = validateProfileTab('defaults', {
      baseline: {},
      draft: { chat: { connection_id: 'gone' } },
      effectiveValues: {},
      connections,
    });
    expect(missing).toContainEqual({
      path: 'chat.connection_id',
      message: 'chat.connection_id: connection not found',
    });
    const wrongType = validateProfileTab('defaults', {
      baseline: {},
      draft: { image: { connection_id: 'chat-1' } },
      effectiveValues: {},
      connections,
    });
    expect(wrongType).toContainEqual({
      path: 'image.connection_id',
      message: 'image.connection_id: must reference an image connection',
    });

    // Unchanged inherited role defaults with missing connections do not block.
    expect(
      validateProfileTab('defaults', {
        baseline: {},
        draft: { chat: { connection_id: 'chat-1' } },
        effectiveValues: { guided: { connection_id: 'missing-inherited' } },
        connections,
      }),
    ).toEqual([]);

    // Party pair set one half -> pair error.
    const pairOne = validateProfileTab('defaults', {
      baseline: {},
      draft: { party: { role: { response_connection_id: 'chat-1' } } },
      effectiveValues: {},
      connections,
    });
    expect(pairOne).toContainEqual({
      path: 'party.role.generation_connection_id',
      message: PARTY_ROLE_PAIR_MESSAGE,
    });

    // Party pair both set valid -> no issue.
    expect(
      validateProfileTab('defaults', {
        baseline: {},
        draft: {
          party: {
            role: { response_connection_id: 'chat-1', generation_connection_id: 'img-1' },
          },
        },
        effectiveValues: {},
        connections,
      }),
    ).toContainEqual({
      path: 'party.role.generation_connection_id',
      message: 'party.role.generation_connection_id: must reference a chat connection',
    });

    // Clearing one stored half while the other remains stored still blocks.
    const pairClearedHalf = validateProfileTab('defaults', {
      baseline: { party: { role: { response_connection_id: 'chat-1', generation_connection_id: 'chat-1' } } },
      draft: { party: { role: { generation_connection_id: 'chat-1' } } },
      effectiveValues: {
        party: { role: { response_connection_id: 'chat-1', generation_connection_id: 'chat-1' } },
      },
      connections,
    });
    expect(pairClearedHalf).toContainEqual({
      path: 'party.role.response_connection_id',
      message: PARTY_ROLE_PAIR_MESSAGE,
    });

    // Clearing both stored halves is valid.
    expect(
      validateProfileTab('defaults', {
        baseline: { party: { role: { response_connection_id: 'chat-1', generation_connection_id: 'chat-1' } } },
        draft: {},
        effectiveValues: {
          party: { role: { response_connection_id: 'chat-1', generation_connection_id: 'chat-1' } },
        },
        connections,
      }),
    ).toEqual([]);

    // Changed role non-string gets a string type issue.
    expect(
      validateProfileTab('defaults', {
        baseline: {},
        draft: { chat: { connection_id: 12 as never } },
        effectiveValues: {},
        connections,
      }),
    ).toContainEqual({ path: 'chat.connection_id', message: 'Chat must be a string.' });
  });
});

describe('conflict snapshot normalization', () => {
  it('extracts values/revision safely from a ConfigSnapshot', () => {
    const snap = profileSnapshotFromCurrent({
      values: { chat: { connection_id: 'c1' } },
      revision: 4,
      updated_at: 99,
    });
    expect(snap).toEqual({ values: { chat: { connection_id: 'c1' } }, revision: 4 });
    expect(profileSnapshotFromCurrent(null)).toBeNull();
    expect(profileSnapshotFromCurrent({ values: [], revision: 1 })).toBeNull();
    expect(profileSnapshotFromCurrent({ values: {}, revision: '1' })).toBeNull();
    expect(profileSnapshotFromCurrent({ values: {}, revision: -1 })).toBeNull();
    expect(profileSnapshotFromCurrent({ revision: 1 })).toBeNull();
  });

  it('maps conflict current into a sparse tab draft with baseline and revision', () => {
    const current = {
      values: {
        chat: { connection_id: 'c1' },
        image: { width: 1024 },
        generation: { api_slots: 3 },
      },
      revision: 7,
    };
    expect(profileDraftFromConflictCurrent('defaults', current)).toEqual({
      values: { chat: { connection_id: 'c1' } },
      baseline: { chat: { connection_id: 'c1' } },
      revision: 7,
    });
    expect(profileDraftFromConflictCurrent(current, 'images')).toEqual({
      values: { image: { width: 1024 } },
      baseline: { image: { width: 1024 } },
      revision: 7,
    });
    expect(profileDraftFromConflictCurrent('defaults', { values: {}, revision: 1 })).toEqual({
      values: {},
      baseline: {},
      revision: 1,
    });
    expect(profileDraftFromConflictCurrent('defaults', null)).toBeNull();
    expect(profileDraftFromConflictCurrent('defaults', { values: 'bad', revision: 1 })).toBeNull();
  });
});

describe('provenance and effective summaries', () => {
  it('maps provenance entries by path and finds seed status by path', () => {
    const entries = [provenance('chat.connection_id', 'edited'), provenance('image.cfg', 'seeded')];
    const map = provenanceByPath(entries);
    expect(map['chat.connection_id']?.status).toBe('edited');
    expect(provenanceByPath(null)).toEqual({});
    expect(seedStatusForPath(entries, 'image.cfg')).toEqual(entries[1]);
    expect(seedStatusForPath(entries, 'missing.path')).toBeNull();
    expect(seedStatusForPath(map, 'chat.connection_id')).toEqual(entries[0]);
    expect(seedStatusForPath(null, 'image.cfg')).toBeNull();
    expect(provenanceByPath([{ ...provenance('', 'seeded') }])).toEqual({});
  });

  it('formats short single-line ASCII effective summaries', () => {
    expect(formatEffectiveSummary(undefined)).toBe('');
    expect(formatEffectiveSummary(null)).toBe('');
    expect(formatEffectiveSummary('')).toBe('');
    expect(formatEffectiveSummary('   ')).toBe('');
    expect(formatEffectiveSummary(['a', 'b', 'c'])).toBe('[3]');
    expect(formatEffectiveSummary([])).toBe('[0]');
    expect(formatEffectiveSummary(12)).toBe('12');
    expect(formatEffectiveSummary(false)).toBe('false');
    expect(formatEffectiveSummary('line one\n  line two')).toBe('line one line two');
    const long = 'x'.repeat(EFFECTIVE_SUMMARY_MAX_LENGTH + 20);
    const summary = formatEffectiveSummary(long);
    expect(summary.length).toBe(EFFECTIVE_SUMMARY_MAX_LENGTH);
    expect(summary.endsWith('...')).toBe(true);
    expect(formatEffectiveSummary('y'.repeat(EFFECTIVE_SUMMARY_MAX_LENGTH))).toBe(
      'y'.repeat(EFFECTIVE_SUMMARY_MAX_LENGTH),
    );
    expect(formatEffectiveSummary({ a: 1 })).toBe('{"a":1}');
  });
});

describe('normalizeAdvancedProfileJson', () => {
  it('accepts nested owned leaves/containers and returns a sparse draft', () => {
    const valid = normalizeAdvancedProfileJson('prompts', {
      prompting: { scene: { final_role: 'user', final_instruction: null } },
      guided: { universe: { template: 'tpl' } },
      party: {},
    });
    expect(valid).toEqual({
      ok: true,
      value: {
        prompting: { scene: { final_role: 'user' } },
        guided: { universe: { template: 'tpl' } },
      },
    });
  });

  it('rejects non-object JSON and unknown leaves/containers, scoped per tab', () => {
    expect(normalizeAdvancedProfileJson('defaults', [])).toEqual({
      ok: false,
      errors: ['Advanced JSON must be a JSON object.'],
    });
    expect(normalizeAdvancedProfileJson('defaults', 'x')).toEqual({
      ok: false,
      errors: ['Advanced JSON must be a JSON object.'],
    });
    const unknown = normalizeAdvancedProfileJson('prompts', {
      prompting: { image: { focus: 'user' }, unknown: { deep: 1 } },
      bogus: 1,
    });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(unknown.errors).toContain('Unknown path: prompting.image');
      expect(unknown.errors).toContain('Unknown path: prompting.unknown');
      expect(unknown.errors).toContain('Unknown path: bogus');
    }
    // prompting.image.focus is owned by Images, not Prompts.
    expect(
      normalizeAdvancedProfileJson('prompts', { prompting: { image: { focus: 'user' } } }).ok,
    ).toBe(false);
    expect(
      normalizeAdvancedProfileJson('images', { prompting: { image: { focus: 'user' } } }),
    ).toEqual({ ok: true, value: { prompting: { image: { focus: 'user' } } } });
    expect(
      normalizeAdvancedProfileJson('global-queue', { generation: { api_slots: 4 } }),
    ).toEqual({ ok: true, value: { generation: { api_slots: 4 } } });
    expect(
      normalizeAdvancedProfileJson('defaults', { generation: { api_slots: 4 } }).ok,
    ).toBe(false);
  });

  it('allows empty containers, rejects empty keys, and supports flat dotted keys + null removal', () => {
    expect(normalizeAdvancedProfileJson('new-chats', { chat: {}, prompting: {} })).toEqual({
      ok: true,
      value: {},
    });
    expect(normalizeAdvancedProfileJson('defaults', { '': 1 }).ok).toBe(false);
    expect(
      normalizeAdvancedProfileJson('new-chats', {
        'chat.new_type': 'party',
        prompting: { lorebook: ['l1'] },
      }),
    ).toEqual({
      ok: true,
      value: {
        chat: { new_type: 'party' },
        prompting: { lorebook: ['l1'] },
      },
    });
  });
});

describe('scroll and compression config forms', () => {
  it('builds nested patch + clear bodies for scroll and compression tabs', () => {
    const scrollBody = buildProfileTabPatch(
      'scroll',
      {
        scroll: {
          turn_grouping: 'full_round',
          lore: { percent: 25, tokens: 0 },
          connection: {
            budget: { mode: 'simple', shares: { reserved: 10 } },
            cache: { ttl_secs: 86400 },
          },
        },
      },
      {
        scroll: {
          turn_grouping: 'party_rows',
          lore: { percent: 40, tokens: 0 },
          connection: {
            budget: { mode: 'advanced', shares: { reserved: 10, compression: 20 } },
            cache: { death_secs: 100 },
          },
        },
      },
      11,
    );
    expect(scrollBody).toEqual({
      expected_revision: 11,
      patch: {
        scroll: {
          turn_grouping: 'party_rows',
          lore: { percent: 40 },
          connection: {
            budget: { mode: 'advanced', shares: { compression: 20 } },
            cache: { death_secs: 100 },
          },
        },
      },
      clear: ['scroll.connection.cache.ttl_secs'],
    });

    const compressionBody = buildProfileTabPatch(
      'compression',
      {
        compression: {
          keep_turns: 8,
          min_chars: 80,
          use_server: true,
          server_profile: 'balanced',
        },
      },
      {
        compression: {
          keep_turns: 4,
          server_profile: 'custom',
          server_rate: 0.5,
        },
      },
      12,
    );
    expect(compressionBody).toEqual({
      expected_revision: 12,
      patch: {
        compression: {
          keep_turns: 4,
          server_profile: 'custom',
          server_rate: 0.5,
        },
      },
      clear: ['compression.min_chars', 'compression.use_server'],
    });

    // The new tabs never touch existing tab-owned leaves.
    expect(
      buildProfileTabPatch('scroll', {}, { compression: { keep_turns: 1 } }, 1),
    ).toEqual({ expected_revision: 1 });
    expect(
      buildProfileTabPatch('compression', {}, { scroll: { turn_grouping: 'full_round' } }, 1),
    ).toEqual({ expected_revision: 1 });
  });

  it('normalizes Advanced JSON for scroll and compression owned paths only', () => {
    const scrollDraft = normalizeAdvancedProfileJson('scroll', {
      scroll: {
        turn_grouping: 'full_round',
        lore: { percent: 25 },
        connection: {
          budget: { shares: { reserved: 30, verbatim: null } },
          cache: { ttl_secs: 10 },
        },
      },
    });
    expect(scrollDraft).toEqual({
      ok: true,
      value: {
        scroll: {
          turn_grouping: 'full_round',
          lore: { percent: 25 },
          connection: {
            budget: { shares: { reserved: 30 } },
            cache: { ttl_secs: 10 },
          },
        },
      },
    });

    const scrollUnknown = normalizeAdvancedProfileJson('scroll', {
      scroll: {
        connection: { budget: { shares: { unknown_share: 5 } } },
        lore: { bogus: true },
      },
    });
    expect(scrollUnknown.ok).toBe(false);
    if (!scrollUnknown.ok) {
      expect(scrollUnknown.errors).toContain(
        'Unknown path: scroll.connection.budget.shares.unknown_share',
      );
      expect(scrollUnknown.errors).toContain('Unknown path: scroll.lore.bogus');
    }
    expect(normalizeAdvancedProfileJson('scroll', { compression: { keep_turns: 2 } }).ok).toBe(
      false,
    );

    expect(
      normalizeAdvancedProfileJson('compression', {
        compression: { keep_turns: 4, use_server: false, server_profile: 'strong' },
      }),
    ).toEqual({
      ok: true,
      value: { compression: { keep_turns: 4, use_server: false, server_profile: 'strong' } },
    });
    const compressionUnknown = normalizeAdvancedProfileJson('compression', {
      compression: { keep_turns: 4, unknown: 1 },
    });
    expect(compressionUnknown.ok).toBe(false);
    if (!compressionUnknown.ok) {
      expect(compressionUnknown.errors).toContain('Unknown path: compression.unknown');
    }
    expect(
      normalizeAdvancedProfileJson('compression', { scroll: { turn_grouping: 'party_rows' } }).ok,
    ).toBe(false);
  });

  it('validates scroll and compression bounds, selects, and number leaves', () => {
    const validScroll = {
      scroll: {
        turn_grouping: 'party_rows',
        party_turn_grouping: 'full_round',
        lore: {
          allow_overage: false,
          percent: 80,
          tokens: 64000,
          append_percent: 100,
          append_tokens: 64000,
          transient_percent: 100,
        },
        connection: {
          budget: {
            mode: 'advanced',
            preset: 'traditional',
            compression: 'custom',
            recent_rounds: 0,
            rebuild_turns: 0,
            shares: { reserved: 100, verbatim: 0, compression: 0 },
          },
          cache: {
            ttl_secs: 0,
            death_secs: 0,
            previous_response_id: 'auto',
            prompt_cache_key: 'off',
            breakpoints: 'on',
            breakpoint_ttl: '1h',
            billing_mode: 'subscription',
            keepalive: 'off',
          },
        },
      },
    };
    expect(
      validateProfileTab('scroll', { baseline: {}, draft: validScroll, effectiveValues: {} }),
    ).toEqual([]);

    const invalidScroll = {
      scroll: {
        turn_grouping: 'bad',
        party_turn_grouping: 'rows',
        lore: {
          allow_overage: 'no' as never,
          percent: 81,
          tokens: 64001,
          append_percent: -1,
          append_tokens: 64001,
          transient_percent: 101,
        },
        connection: {
          budget: {
            mode: 'auto',
            preset: 'classic',
            cot: 'yes' as never,
            compression: 'max',
            recent_rounds: -1,
            rebuild_turns: -1,
            shares: {
              reserved: -1,
              verbatim: 100.5,
              compression: 'lots' as never,
            },
          },
          cache: {
            ttl_secs: -1,
            death_secs: -1,
            previous_response_id: 'sometimes',
            prompt_cache_key: 'yes',
            breakpoints: 'yes',
            breakpoint_ttl: '2h',
            billing_mode: 'nope',
            keepalive: 'sometimes',
          },
        },
        recall: { max_tokens: 70000 },
        examples: { mode: 'sometimes', turns: -1 },
      },
    };
    const scrollIssues = validateProfileTab('scroll', {
      baseline: {},
      draft: invalidScroll,
      effectiveValues: {},
    });
    const scrollIssuePaths = scrollIssues.map((issue) => issue.path);
    expect(scrollIssuePaths).toEqual(expect.arrayContaining([...SCROLL_PATHS]));
    expect(scrollIssues.find((issue) => issue.path === 'scroll.lore.percent')?.message).toContain(
      'at most 80',
    );
    expect(
      scrollIssues.find((issue) => issue.path === 'scroll.connection.budget.shares.verbatim')
        ?.message,
    ).toContain('at most 100');
    expect(
      scrollIssues.find((issue) => issue.path === 'scroll.connection.budget.shares.compression')
        ?.message,
    ).toContain('must be a number');

    const validCompression = {
      compression: {
        engines: [
          { id: 'browser', enabled: true },
          { id: 'server', enabled: false },
        ],
        keep_turns: 0,
        min_chars: 64000,
        use_server: true,
        server_profile: 'light',
        server_rate: 1,
      },
    };
    expect(
      validateProfileTab('compression', {
        baseline: {},
        draft: validCompression,
        effectiveValues: {},
      }),
    ).toEqual([]);

    const invalidCompression = {
      compression: {
        engines: 'server' as never,
        keep_turns: 1.5,
        min_chars: -1,
        use_server: 'yes' as never,
        server_profile: 'max',
        server_rate: 1.5,
        llm: {
          connection_id: 'nope',
          mode: 'shrink',
          min_chars: -1,
          context_rows: 51,
          trim_prompt: 1 as never,
          summary_prompt: 2 as never,
        },
      },
    };
    const compressionIssues = validateProfileTab('compression', {
      baseline: {},
      draft: invalidCompression,
      effectiveValues: {},
    });
    expect(compressionIssues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining([...COMPRESSION_PATHS]),
    );
    expect(
      compressionIssues.find((issue) => issue.path === 'compression.server_rate')?.message,
    ).toContain('at most 1');
  });

  it('validates compression.engines strictly (ids, duplicates, extra keys)', () => {
    const run = (engines: unknown) =>
      validateProfileTab('compression', {
        baseline: {},
        draft: { compression: { engines } },
        effectiveValues: {},
      });
    expect(run([{ id: 'browser', enabled: true }])).toEqual([]);
    expect(run([])).toEqual([]);
    expect(run([{ id: 'browser', enabled: true }, { id: 'browser', enabled: false }])).toEqual([
      {
        path: 'compression.engines',
        message: 'Compression engines[1].id duplicates engine browser.',
      },
    ]);
    expect(run([{ id: 'bogus', enabled: true }])).toEqual([
      {
        path: 'compression.engines',
        message: 'Compression engines[0].id must be one of: server, browser, llm.',
      },
    ]);
    expect(run([{ id: 'server', enabled: true, rate: 0.5 }])).toEqual([
      {
        path: 'compression.engines',
        message: 'Compression engines[0].rate is not a known engine key.',
      },
    ]);
    expect(run([{ id: 'server', enabled: 'yes' }])).toEqual([
      {
        path: 'compression.engines',
        message: 'Compression engines[0].enabled must be true or false.',
      },
    ]);
    expect(run('server')).toEqual([
      { path: 'compression.engines', message: 'Compression engines must be a list of engines.' },
    ]);
    expect(
      browserEngineEnabled({ compression: { engines: [{ id: 'browser', enabled: true }] } }),
    ).toBe(true);
    expect(
      browserEngineEnabled({ compression: { engines: [{ id: 'server', enabled: true }, { id: 'browser', enabled: true }] } }),
    ).toBe(true);
    expect(
      browserEngineEnabled({ compression: { engines: [{ id: 'server', enabled: false }, { id: 'browser', enabled: true }] } }),
    ).toBe(true);
    expect(
      browserEngineEnabled({ compression: { engines: [{ id: 'browser', enabled: false }] } }),
    ).toBe(false);
    expect(browserEngineEnabled({ compression: { engines: [{ id: 'server', enabled: true }] } })).toBe(
      false,
    );
    expect(browserEngineEnabled({})).toBe(false);
    expect(browserEngineEnabled(null)).toBe(false);
  });

  it('round-trips billing_mode/keepalive through draft, patch, reset, and validation', () => {
    const values = {
      scroll: {
        connection: {
          cache: { billing_mode: 'subscription', keepalive: 'off', override: { profile: 'x' } },
        },
      },
    };
    // Draft extraction keeps only the typed leaves; the advanced override is
    // not an owned leaf (it stays reachable via raw JSON / server defaults).
    const draft = profileTabDraftFromValues(values, 'scroll');
    expect(draft).toEqual({
      scroll: { connection: { cache: { billing_mode: 'subscription', keepalive: 'off' } } },
    });
    expect(profileTabDraftFromValues({}, 'scroll')).toEqual({});
    expect(isLeafStored(draft, 'scroll.connection.cache.billing_mode')).toBe(true);
    expect(isLeafStored({}, 'scroll.connection.cache.billing_mode')).toBe(false);

    expect(buildProfileTabPatch('scroll', {}, draft, 4)).toEqual({
      expected_revision: 4,
      patch: {
        scroll: { connection: { cache: { billing_mode: 'subscription', keepalive: 'off' } } },
      },
    });
    const reset = removeDraftLeaf(draft, 'scroll.connection.cache.billing_mode');
    // keepalive is unchanged vs baseline, so reset emits only the clear.
    expect(buildProfileTabPatch('scroll', draft, reset, 5)).toEqual({
      expected_revision: 5,
      clear: ['scroll.connection.cache.billing_mode'],
    });

    expect(validateProfileTab('scroll', { baseline: {}, draft, effectiveValues: {} })).toEqual([]);
    expect(
      validateProfileTab('scroll', {
        baseline: {},
        draft: {
          scroll: { connection: { cache: { billing_mode: 'nope', keepalive: 'sometimes' } } },
        },
        effectiveValues: {},
      }).map((issue) => issue.path),
    ).toEqual(['scroll.connection.cache.billing_mode', 'scroll.connection.cache.keepalive']);

    expect(
      normalizeAdvancedProfileJson('scroll', {
        scroll: { connection: { cache: { billing_mode: 'payg', keepalive: 'auto' } } },
      }),
    ).toEqual({
      ok: true,
      value: { scroll: { connection: { cache: { billing_mode: 'payg', keepalive: 'auto' } } } },
    });

    const prov = provenanceByPath([
      provenance('scroll.connection.cache.billing_mode', 'edited'),
      provenance('scroll.connection.cache.keepalive', 'seeded'),
    ]);
    expect(seedStatusForPath(prov, 'scroll.connection.cache.billing_mode')?.status).toBe('edited');
    expect(seedStatusForPath(prov, 'scroll.connection.cache.keepalive')?.status).toBe('seeded');
  });

  it('enforces budget shares sum at most 100 on changed share paths', () => {
    const shares = (value: Record<string, unknown>) => ({
      scroll: { connection: { budget: { shares: value } } },
    });
    const run = (
      baseline: Record<string, unknown>,
      draft: Record<string, unknown>,
      effectiveValues: Record<string, unknown> = {},
      mode = 'advanced',
    ) =>
      validateProfileTab('scroll', {
        baseline,
        draft,
        effectiveValues: {
          scroll: { connection: { budget: { mode, ...((effectiveValues as any).scroll?.connection.budget ?? {}) } } },
        },
      });

    expect(BUDGET_SHARES_SUM_MESSAGE).toBe('The three percentages must total at most 100.');
    expect(run({}, shares({ reserved: 50, verbatim: 40, compression: 20 }))).toEqual([
      { path: 'scroll.connection.budget.shares.reserved', message: BUDGET_SHARES_SUM_MESSAGE },
      { path: 'scroll.connection.budget.shares.verbatim', message: BUDGET_SHARES_SUM_MESSAGE },
      { path: 'scroll.connection.budget.shares.compression', message: BUDGET_SHARES_SUM_MESSAGE },
    ]);

    // Simple does not use them, so they block nothing there.
    expect(run({}, shares({ reserved: 50, verbatim: 40, compression: 20 }), {}, 'simple')).toEqual([]);

    // Exactly 100 is allowed.
    expect(run({}, shares({ reserved: 30, verbatim: 40, compression: 30 }))).toEqual([]);

    // Persisted baseline share is counted when only one share path changed.
    expect(
      run(
        shares({ reserved: 70, verbatim: 20 }),
        shares({ reserved: 70, verbatim: 40 }),
      ),
    ).toEqual([
      { path: 'scroll.connection.budget.shares.verbatim', message: BUDGET_SHARES_SUM_MESSAGE },
    ]);

    // Inherited effective shares are counted with the changed draft share.
    expect(
      run(
        {},
        shares({ compression: 50 }),
        shares({ reserved: 60, verbatim: 10 }),
      ),
    ).toEqual([
      { path: 'scroll.connection.budget.shares.compression', message: BUDGET_SHARES_SUM_MESSAGE },
    ]);

    // Clearing one share reduces the prospective total below the cap.
    expect(run(shares({ reserved: 70, verbatim: 40 }), shares({ reserved: 70 }))).toEqual([]);

    // Unchanged inherited or stored over-limit shares never block unrelated edits.
    expect(
      run(shares({ reserved: 70, verbatim: 40 }), {
        scroll: {
          connection: {
            budget: {
              mode: 'advanced',
              shares: { reserved: 70, verbatim: 40 },
            },
          },
        },
      }),
    ).toEqual([]);
    expect(
      run(
        {},
        { scroll: { turn_grouping: 'party_rows' } },
        shares({ reserved: 70, verbatim: 40 }),
      ),
    ).toEqual([]);
  });
});
