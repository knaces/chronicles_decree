import { describe, expect, it } from 'vitest';
import type {
  Card,
  CardData,
  GuidedCatalogResponse,
  GuidedScopeResponse,
  Sheet,
  SheetData,
} from '@/contracts/wire.generated';
import {
  GUIDED_GREETING_KIND,
  applyGuidedMerges,
  buildGuidedHostContext,
  buildGuidedPayload,
  characterValueFromSheet,
  computeGuidedAcceptBlockReason,
  computeGuidedFinishBlockReason,
  computeGuidedGenerateBlockReason,
  computeGuidedMergeIssues,
  computeGuidedRetryBlockReason,
  guidedConnectionOptions,
  guidedConnectionWarning,
  guidedGreetingScenarioOptions,
  guidedHostDraftKey,
  guidedInvalidReasonLabel,
  guidedKindAppliesToHost,
  guidedNextKinds,
  guidedReachableKinds,
  guidedResultSources,
  guidedWebSearchBlock,
  guidedRequestStateColor,
  guidedRequestStateLabel,
  guidedRetryCountdownLabel,
  guidedShortenHint,
  guidedStartKind,
  guidedTruncationCauseLabel,
  isGuidedHostStale,
  mergeCharacterIntoSheet,
  mergeGreetingsIntoUniverse,
  mergeScenarioIntoUniverse,
  mergeUniverseShell,
  parseGuidedArtifactDraft,
  parseGuidedFitError,
  parseGuidedInvalidDetails,
  resolveGuidedHostState,
  snapshotGuidedHost,
  universeValueFromCard,
  guidedLandings,
  validateSchemaOverrideText,
  validateTemplateOverrideText,
} from '../guided-helpers';
import type {
  CharacterDraftValue,
  GuidedAcceptedArtifact,
  GuidedGenerateGateInput,
  UniverseDraftValue,
} from '../guided-helpers';

function scope(kind: string, next?: string[]): GuidedScopeResponse {
  return {
    connection_required: false,
    kind,
    label: kind.charAt(0).toUpperCase() + kind.slice(1),
    ...(next ? { next_kinds: next } : {}),
    profile_schema_override: false,
    profile_template_override: false,
    request_overrides: true,
    schema_source: 'shipped',
    template_source: 'shipped',
  };
}

function catalog(scopes: GuidedScopeResponse[] = [
  scope('universe', ['scenario']),
  scope('scenario', ['greeting']),
  scope('greeting'),
  scope('character'),
]): GuidedCatalogResponse {
  return {
    catalog_version: '1',
    overrides: {},
    schemas: {},
    scopes,
    shipped: {},
    templates: {},
    web_search_protocols: [],
  };
}

function universeDraft(): UniverseDraftValue {
  return {
    name: 'Old Ember',
    created_by: 'old-author',
    created_date: '2026-01-01',
    version: '0.5',
    tags: ['old', 'tag'],
    data: {
      note: 'old note',
      example: 'old example',
      instructions: [{ name: 'core', instructions: 'old core' }],
      post_instructions: [{ name: 'guard', instructions: 'old guard' }],
      scenarios: [
        { name: 'Harbor', instruction: 'harbor instruction', greetings: ['Greeting A'] },
      ],
      lorebook: [{ key: 'lore-key', position: 1, spec: { description: 'keep me' } }],
      characters: [
        {
          key: 'mara',
          name: 'Mara',
          data: { description: { description: 'desc' }, notes: { description: 'notes' } },
        },
      ],
      regex: { request: [{ name: 'rule' }] },
      extensions: [{ ext_uid: 'ext-1' }],
    },
  };
}

function characterDraft(): CharacterDraftValue {
  return {
    name: 'Old Mara',
    persona: false,
    created_by: 'old-author',
    created_date: '2026-01-01',
    version: '0.5',
    tags: ['old', 'tag', 'three'],
    data: {
      description: {
        description: 'old description',
        enabled: true,
        priority: 777,
        match: { keyword: { list: ['mara'], fuzzy: true }, match_turns: 3 },
        surfaces: ['user', 'party'],
        ignore_budget: true,
      },
      notes: {
        description: 'old notes',
        enabled: true,
        transient: true,
        priority: 900,
      },
      entries: [
        { key: 'secret', position: 2, spec: { description: 'secret lore' } },
        { key: 'hooks', position: 4, spec: { description: 'hook lore' } },
      ],
      personality: 'old personality',
      example: 'old example',
    },
  };
}

function accepted(
  overrides: Partial<GuidedAcceptedArtifact> & { kind: string; artifact: Record<string, unknown> },
): GuidedAcceptedArtifact {
  return {
    requestId: overrides.requestId ?? `req-${overrides.kind}`,
    kind: overrides.kind,
    host: overrides.host ?? { hostKind: 'universe', hostId: 'u1' },
    stepIndex: overrides.stepIndex ?? 0,
    targetScenario: overrides.targetScenario ?? null,
    artifact: overrides.artifact,
    draftJson: overrides.draftJson ?? JSON.stringify(overrides.artifact),
  };
}

const VALID_UNIVERSE_ARTIFACT = {
  name: 'New Ember',
  note: 'new note',
  created_by: 'guided',
  version: '1.0',
  tags: ['new', 'world', 'ash'],
  example: 'new example',
  instructions: [
    { name: 'premise', instructions: 'new premise' },
    { name: 'pacing', instructions: 'new pacing' },
  ],
  post_instructions: [{ name: 'agency', instructions: 'never speak for user' }],
};

const VALID_SCENARIO_ARTIFACT = {
  name: 'Depths',
  note: 'scenario note',
  instruction: 'descend into the depths',
  post_instruction: 'keep tension',
  image_style: 'dark watercolor',
};

const VALID_GREETING_ARTIFACT = { greetings: ['Hello {{user}}.', 'Welcome.'] };

const VALID_CHARACTER_ARTIFACT = {
  name: 'New Mara',
  note: 'innkeeper',
  created_by: 'guided',
  version: '2.0',
  tags: ['fantasy', 'mentor', 'keeper'],
  persona: true,
  appearance: 'new appearance',
  personality: 'new personality',
  example: 'new example',
  description: 'new description',
  notes: 'new notes',
  instructions: [{ name: 'speech', instructions: 'No contractions.', scope: ['party'], default_toggle: true }],
};

function baseGateInput(): GuidedGenerateGateInput {
  return {
    catalogLoaded: true,
    catalogLoading: false,
    catalogError: null,
    kind: 'universe',
    kindAvailable: true,
    hasBoundHost: true,
    hostKind: 'universe',
    hasHostValue: true,
    hasContext: true,
    isGreetingStep: false,
    connectionId: 'chat-1',
    connectionCount: 2,
    brief: 'a city of ash',
    templateError: null,
    schemaError: null,
    greetingTarget: '',
    greetingScenarioOptions: ['Harbor'],
    fitBlockMessage: null,
    scenarioBlockMessage: null,
    liveCard: false,
  };
}

describe('guided catalog derivation', () => {
  it('derives start, next kinds, and reachability from catalog next_kinds (never hardcoded)', () => {
    const cat = catalog();
    expect(guidedStartKind(cat, 'universe')).toBe('universe');
    expect(guidedStartKind(cat, 'character')).toBe('character');
    expect(guidedStartKind(cat, null)).toBe('universe');
    expect(guidedNextKinds(cat, 'universe')).toEqual(['scenario']);
    expect(guidedNextKinds(cat, 'scenario')).toEqual(['greeting']);
    expect(guidedNextKinds(cat, 'greeting')).toEqual([]);
    expect(guidedNextKinds(cat, 'character')).toEqual([]);
    expect(guidedReachableKinds(cat, 'universe')).toEqual(['universe', 'scenario', 'greeting']);
    expect(guidedReachableKinds(cat, 'character')).toEqual(['character']);
    expect(guidedKindAppliesToHost(cat, 'universe', 'greeting')).toBe(true);
    expect(guidedKindAppliesToHost(cat, 'character', 'scenario')).toBe(false);
    expect(guidedKindAppliesToHost(cat, 'character', 'character')).toBe(true);
  });

  it('follows a different catalog chain without hardcoding', () => {
    const cat = catalog([
      scope('universe', ['greeting']),
      scope('greeting'),
      scope('character'),
    ]);
    expect(guidedReachableKinds(cat, 'universe')).toEqual(['universe', 'greeting']);
    expect(guidedReachableKinds(cat, 'universe')).not.toContain('scenario');
    expect(guidedKindAppliesToHost(cat, 'universe', 'scenario')).toBe(false);
    // next_kinds pointing at a missing scope are filtered out.
    const missing = catalog([scope('universe', ['ghost', 'greeting']), scope('greeting')]);
    expect(guidedNextKinds(missing, 'universe')).toEqual(['greeting']);
  });

  it('tolerates an empty or missing catalog', () => {
    expect(guidedStartKind(null, 'universe')).toBe('');
    expect(guidedReachableKinds(null, 'universe')).toEqual([]);
    expect(guidedKindAppliesToHost(null, 'universe', 'universe')).toBe(false);
  });
});

describe('guided host state, snapshots, and stale guard', () => {
  it('prefers the draft value, falls back to the derived entity, and handles both draft shapes', () => {
    const binding = { hostKind: 'universe' as const, hostId: 'u1' };
    const draftValue = universeDraft();
    const entityValue = { ...universeDraft(), name: 'Entity Ember' };
    const fromDraft = resolveGuidedHostState(
      binding,
      { value: draftValue, revision: 4, expectedRevision: 3 },
      { value: entityValue, revision: 9 },
    );
    expect(fromDraft.hasDraft).toBe(true);
    expect(fromDraft.value?.name).toBe('Old Ember');
    expect(fromDraft.revision).toBe(4);
    expect(fromDraft.expectedRevision).toBe(3);
    expect(fromDraft.draftKey).toBe('universe:u1');

    const fromEntity = resolveGuidedHostState(binding, null, { value: entityValue, revision: 9 });
    expect(fromEntity.hasDraft).toBe(false);
    expect(fromEntity.value?.name).toBe('Entity Ember');
    expect(fromEntity.revision).toBe(9);
    expect(fromEntity.expectedRevision).toBeNull();

    // Structural handling: a value without a data object is not accepted; the
    // entity fallback still supplies the universe value.
    const mismatched = resolveGuidedHostState(
      binding,
      { value: { name: 'Broken', data: 'nope' }, revision: 1, expectedRevision: 1 },
      { value: entityValue, revision: 9 },
    );
    expect(mismatched.hasDraft).toBe(true);
    expect(mismatched.value?.name).toBe('Entity Ember');
  });

  it('normalizes values from Card and Sheet entities and matches draftKey', () => {
    const card: Card = {
      created_at: 1,
      created_by: 'author',
      created_date: '2026-01-01',
      data: { note: 'n' } as CardData,
      display_name: 'Ember',
      fingerprint: 'fp',
      id: 'u1',
      name: '20260101_Ember',
      revision: 3,
      tags: ['one', 'two', 'three'],
      updated_at: 1,
      version: '1.0',
    };
    const sheet: Sheet = {
      created_at: 1,
      created_by: 'author',
      created_date: '2026-01-01',
      data: {
        description: { description: 'desc' },
        notes: { description: 'notes' },
      } as SheetData,
      display_name: 'Mara',
      fingerprint: 'fp',
      id: 'c1',
      name: '20260101_Mara',
      persona: true,
      revision: 5,
      tags: ['one'],
      updated_at: 1,
      version: '1.0',
    };
    expect(universeValueFromCard(card)).toEqual({
      name: '20260101_Ember',
      created_by: 'author',
      created_date: '2026-01-01',
      version: '1.0',
      tags: ['one', 'two', 'three'],
      data: { note: 'n' },
    });
    expect(characterValueFromSheet(sheet).persona).toBe(true);
    expect(characterValueFromSheet(sheet).data.description.description).toBe('desc');
    expect(guidedHostDraftKey('universe', 'u1')).toBe('universe:u1');
    expect(guidedHostDraftKey('character', 'c1')).toBe('character:c1');
  });

  it('marks stale when value, revision, or expected revision changed or host disappeared', () => {
    const binding = { hostKind: 'universe' as const, hostId: 'u1' };
    const state = resolveGuidedHostState(
      binding,
      { value: universeDraft(), revision: 2, expectedRevision: 2 },
      null,
    );
    const snapshot = snapshotGuidedHost(binding, state);
    expect(isGuidedHostStale(snapshot, state)).toBe(false);
    expect(isGuidedHostStale(snapshot, null)).toBe(true);

    const changedValue = { ...universeDraft(), name: 'Edited' };
    expect(
      isGuidedHostStale(snapshot, resolveGuidedHostState(binding, {
        value: changedValue,
        revision: 2,
        expectedRevision: 2,
      }, null)),
    ).toBe(true);
    expect(
      isGuidedHostStale(snapshot, resolveGuidedHostState(binding, {
        value: universeDraft(),
        revision: 3,
        expectedRevision: 3,
      }, null)),
    ).toBe(true);
    expect(
      isGuidedHostStale(snapshot, resolveGuidedHostState(binding, {
        value: universeDraft(),
        revision: 2,
        expectedRevision: 1,
      }, null)),
    ).toBe(true);

    // Snapshot is a deep copy: mutating the source later does not alter it.
    const mutable = universeDraft();
    const mutableState = resolveGuidedHostState(
      binding,
      { value: mutable, revision: 1, expectedRevision: 1 },
      null,
    );
    const captured = snapshotGuidedHost(binding, mutableState);
    mutable.data.scenarios![0]!.greetings = ['mutated'];
    const capturedValue = captured.value as UniverseDraftValue;
    expect(capturedValue.data.scenarios?.[0]?.greetings).toEqual(['Greeting A']);
    expect(isGuidedHostStale(captured, mutableState)).toBe(true);
  });
});

describe('guided host context projection', () => {
  it('produces a deterministic structured JSON string for universe hosts across steps', () => {
    const host = universeDraft();
    const contextA = buildGuidedHostContext('universe', host, {
      kind: 'universe',
      path: ['universe'],
      hostId: 'u1',
    });
    const contextB = buildGuidedHostContext('universe', host, {
      kind: 'universe',
      path: ['universe'],
      hostId: 'u1',
    });
    expect(contextA).toBe(contextB);
    const parsed = JSON.parse(contextA) as Record<string, any>;
    expect(Object.keys(parsed)).toEqual(['host_kind', 'host', 'step']);
    expect(parsed.host_kind).toBe('universe');
    expect(parsed.host).toMatchObject({
      id: 'u1',
      kind: 'universe',
      name: 'Old Ember',
      note: 'old note',
      example: 'old example',
      scenarios: [{ name: 'Harbor', note: 'harbor instruction' }],
      instructions: ['core'],
      post_instructions: ['guard'],
      characters: ['Mara'],
    });
    for (const metadata of ['tags', 'created_by', 'version']) {
      expect(parsed.host).not.toHaveProperty(metadata);
    }
    expect(parsed.step).toEqual({ kind: 'universe', path: ['universe'], target_scenario: '' });

    const greetingStep = buildGuidedHostContext('universe', host, {
      kind: 'greeting',
      path: ['universe', 'scenario', 'greeting'],
      hostId: 'u1',
      targetScenario: 'Harbor',
    });
    const greetingParsed = JSON.parse(greetingStep) as Record<string, any>;
    expect(greetingParsed.step).toEqual({
      kind: 'greeting',
      path: ['universe', 'scenario', 'greeting'],
      target_scenario: 'Harbor',
    });
    expect(greetingParsed.host.scenarios).toMatchObject([{ name: 'Harbor', greetings: ['Greeting A'] }]);
  });

  it('sends other scenarios in full only where their text is of use', () => {
    const host = universeDraft();
    host.data.scenarios = [
      { name: 'Harbor', note: 'By the sea', instruction: 'harbor text', greetings: ['Greeting A'] },
      { name: 'Depths', note: '', instruction: 'd'.repeat(500), greetings: ['Greeting B'] },
    ];
    const scenarios = (kind: string, targetScenario?: string): unknown =>
      JSON.parse(buildGuidedHostContext('universe', host, { kind, path: [kind], targetScenario })).host
        .scenarios;
    const harbor = { name: 'Harbor', note: 'By the sea' };
    const depths = { name: 'Depths', note: 'd'.repeat(200) };
    expect(scenarios('universe')).toEqual([harbor, depths]);
    expect(scenarios('scenario')).toEqual([harbor, depths]);
    expect(scenarios('greeting', 'Harbor')).toEqual([
      { ...harbor, instruction: 'harbor text', greetings: ['Greeting A'] },
      depths,
    ]);
    const full = [
      { ...harbor, instruction: 'harbor text' },
      { name: 'Depths', note: '', instruction: 'd'.repeat(500) },
    ];
    expect(scenarios('lorebook')).toEqual(full);
    expect(scenarios('character')).toEqual(full);
  });

  it('projects character fields relevant to character generation', () => {
    const host = characterDraft();
    const context = buildGuidedHostContext('character', host, {
      kind: 'character',
      path: ['character'],
      hostId: 'c1',
    });
    const parsed = JSON.parse(context) as Record<string, any>;
    expect(parsed.host).toMatchObject({
      id: 'c1',
      kind: 'character',
      name: 'Old Mara',
      persona: false,
      description: 'old description',
      notes: 'old notes',
      personality: 'old personality',
      example: 'old example',
      entries: ['secret', 'hooks'],
    });
    expect(parsed.host.scenarios).toBeUndefined();
  });

  it('returns an empty string when no host value is available', () => {
    expect(buildGuidedHostContext('universe', null, { kind: 'universe', path: ['universe'] })).toBe('');
    expect(
      buildGuidedHostContext('character', undefined, { kind: 'character', path: ['character'] }),
    ).toBe('');
  });
});

describe('where finished drafts landed', () => {
  it('names what is new, with the scenario around a new greeting', () => {
    const before = universeDraft();
    const lore = structuredClone(before);
    lore.data.lorebook!.push({ key: 'new', position: 2, spec: { description: 'x' } } as never);
    expect(guidedLandings(before, lore)).toEqual({ open: ['lorebook/1'], scrollTo: 'lorebook/1' });

    const greeting = structuredClone(before);
    greeting.data.scenarios![0]!.greetings!.push('Greeting B');
    expect(guidedLandings(before, greeting)).toEqual({
      open: ['scenarios/0', 'scenarios/0/greetings/1'],
      scrollTo: 'scenarios/0/greetings/1',
    });

    const scenario = structuredClone(before);
    scenario.data.scenarios!.push({ name: 'Depths', greetings: ['Down.'] });
    expect(guidedLandings(before, scenario)).toEqual({
      open: ['scenarios/1', 'scenarios/1/greetings/0'],
      scrollTo: 'scenarios/1',
    });
    expect(guidedLandings(before, before)).toBeNull();
  });
});

describe('guided payload builder and overrides', () => {
  it('builds the shared strict payload, omitting unset optionals and trimming brief', () => {
    const minimal = buildGuidedPayload({
      kind: 'universe',
      brief: '  a city of ash  ',
      connectionId: 'chat-1',
      templateOverride: '   ',
      schemaOverride: '',
      context: '',
    });
    expect(minimal).toEqual({
      kind: 'universe',
      brief: 'a city of ash',
      connection_id: 'chat-1',
    });
    expect('template' in minimal).toBe(false);
    expect('schema' in minimal).toBe(false);
    expect('context' in minimal).toBe(false);

    const full = buildGuidedPayload({
      kind: 'greeting',
      brief: 'opening',
      connectionId: 'chat-2',
      templateOverride: '{{SCHEMA}}\n{{BRIEF}}',
      schemaOverride: '{"type":"object"}',
      context: '{"host_kind":"universe"}',
    });
    expect(full).toEqual({
      kind: 'greeting',
      brief: 'opening',
      template: '{{SCHEMA}}\n{{BRIEF}}',
      schema: '{"type":"object"}',
      connection_id: 'chat-2',
      context: '{"host_kind":"universe"}',
    });
    // The same context built by the projection feeds the payload identically.
    const projected = buildGuidedHostContext('universe', universeDraft(), {
      kind: 'greeting',
      path: ['universe', 'scenario', 'greeting'],
      hostId: 'u1',
      targetScenario: 'Harbor',
    });
    const fromProjection = buildGuidedPayload({
      kind: 'greeting',
      brief: 'opening',
      connectionId: 'chat-2',
      templateOverride: '',
      schemaOverride: '',
      context: projected,
    });
    expect(fromProjection.context).toBe(projected);
  });

  it('wants the description in edited instructions once', () => {
    expect(validateTemplateOverrideText(null)).toBeNull();
    expect(validateTemplateOverrideText('Write. {{BRIEF}}')).toBeNull();
    expect(validateTemplateOverrideText(' ')).toContain('empty');
    expect(validateTemplateOverrideText('Write.')).toContain('{{BRIEF}}');
    expect(validateTemplateOverrideText('{{BRIEF}} {{BRIEF}}')).toContain('once');
  });

  it('validates schema override JSON text as UX-only validation', () => {
    expect(validateSchemaOverrideText(null)).toBeNull();
    expect(validateSchemaOverrideText('  ')).toContain('empty');
    expect(validateSchemaOverrideText('{"type":"object"}')).toBeNull();
    expect(validateSchemaOverrideText('{bad')).toContain('valid JSON');
    expect(validateSchemaOverrideText('[1,2]')).toBe('The result format must be a JSON object.');
    expect(validateSchemaOverrideText('"text"')).toBe('The result format must be a JSON object.');
  });

  it('parses artifact draft JSON into an object with inline errors', () => {
    expect(parseGuidedArtifactDraft('{"name":"X"}')).toEqual({ value: { name: 'X' }, error: null });
    expect(parseGuidedArtifactDraft('').error).toBe('Result JSON is empty.');
    expect(parseGuidedArtifactDraft('{nope').error).toContain('Invalid JSON');
    expect(parseGuidedArtifactDraft('[1]').error).toBe('Result must be a JSON object.');
    expect(parseGuidedArtifactDraft('null').error).toBe('Result must be a JSON object.');
  });
});

describe('guided connection resolution and warnings', () => {
  const connections = [
    { id: 'chat-1', name: 'Chatty', model: 'gpt-x', type: 'chat' },
    { id: 'chat-2', name: 'Other', model: '', type: 'chat' },
    { id: 'img-1', name: 'Painter', model: 'img', type: 'image' },
  ];

  it('lists chat connections and warns on missing connection or unresolved default', () => {
    expect(guidedConnectionOptions(connections)).toEqual([
      { label: 'Chatty (gpt-x)', value: 'chat-1' },
      { label: 'Other', value: 'chat-2' },
    ]);
    expect(guidedConnectionWarning(false, [], '')).toBeNull();
    expect(guidedConnectionWarning(true, [], '')).toContain('No chat connection');
    expect(guidedConnectionWarning(true, connections, '')).toContain('Choose the connection');
    expect(guidedConnectionWarning(true, connections, 'chat-1')).toBeNull();
  });
});

describe('guided diagnostics, fit error, and labels', () => {
  it('parses guided_invalid details with truncation cause and validation errors', () => {
    const details = parseGuidedInvalidDetails({
      kind: 'scenario',
      reason: 'validation_failed',
      message: 'bad fields',
      raw_tail: '{"name":',
      finish_reason: 'stop',
      response_id: 'resp-1',
      truncated: true,
      truncation_cause: 'output_cap',
      validation_errors: [{ path: 'instruction', message: 'must not be blank' }, 'junk'],
    });
    expect(details).toEqual({
      kind: 'scenario',
      reason: 'validation_failed',
      message: 'bad fields',
      raw_tail: '{"name":',
      finish_reason: 'stop',
      response_id: 'resp-1',
      truncated: true,
      truncation_cause: 'output_cap',
      validation_errors: [{ path: 'instruction', message: 'must not be blank' }],
    });
    expect(parseGuidedInvalidDetails({ error: 'nope', code: 'validation' })).toBeNull();
    expect(parseGuidedInvalidDetails(null)).toBeNull();
    expect(guidedInvalidReasonLabel('truncated')).toBe('Output truncated');
    expect(guidedInvalidReasonLabel('validation_failed')).toBe('Schema validation failed');
    expect(guidedInvalidReasonLabel('malformed')).toBe('Malformed output');
    expect(guidedTruncationCauseLabel('output_cap')).toBe('Output cap reached');
    expect(guidedTruncationCauseLabel('custom')).toBe('custom');
    if (!details) throw new Error('expected diagnostics');
    expect(guidedShortenHint(details)).toContain('output cap');
    expect(
      guidedShortenHint({ ...details, truncation_cause: undefined, reason: 'malformed' }),
    ).toContain('Shorten the brief');
  });

  it('extracts fit overflow from the validation error envelope details', () => {
    const fitError = parseGuidedFitError({
      message: 'guided prompt does not fit: prompt tokens 90 + output cap 16 exceed context size 40',
      code: 'validation',
      status: 400,
      details: {
        error: 'guided prompt does not fit: prompt tokens 90 + output cap 16 exceed context size 40',
        code: 'validation',
        prompt_tokens: 90,
        output_cap: 16,
        context_size: 40,
      },
    });
    expect(fitError).toEqual({
      message:
        'guided prompt does not fit: prompt tokens 90 + output cap 16 exceed context size 40',
      prompt_tokens: 90,
      output_cap: 16,
      context_size: 40,
    });
    expect(
      parseGuidedFitError({
        message: 'nested',
        code: 'validation',
        details: { details: { prompt_tokens: 1, output_cap: 2, context_size: 3 } },
      }),
    ).toMatchObject({ prompt_tokens: 1, output_cap: 2, context_size: 3 });
    expect(
      parseGuidedFitError({ message: 'not fit', code: 'validation', details: { error: 'x' } }),
    ).toBeNull();
    expect(
      parseGuidedFitError({
        message: 'other code',
        code: 'not_configured',
        details: { prompt_tokens: 1, output_cap: 2, context_size: 3 },
      }),
    ).toBeNull();
  });

  it('formats state labels, colors, and retry countdowns', () => {
    expect(guidedRequestStateLabel('queued')).toBe('Queued');
    expect(guidedRequestStateLabel('running')).toBe('Running');
    expect(guidedRequestStateLabel('done')).toBe('Completed');
    expect(guidedRequestStateLabel('error')).toBe('Failed');
    expect(guidedRequestStateLabel('cancelled')).toBe('Cancelled');
    expect(guidedRequestStateColor('running')).toBe('info');
    expect(guidedRequestStateColor('done')).toBe('success');
    expect(guidedRequestStateColor('error')).toBe('error');
    expect(guidedRequestStateColor('queued')).toBe('neutral');
    expect(guidedRetryCountdownLabel(1000 + 4_200, 1000)).toBe('Retry in 5s');
    expect(guidedRetryCountdownLabel(1000, 5000)).toBe('Retrying...');
    expect(guidedRetryCountdownLabel(null, 5000)).toBeNull();
  });
});

describe('guided generate disabled reason order', () => {
  it('resolves in order kind -> connection -> brief -> schema -> context -> target -> fit -> scenario -> live', () => {
    expect(computeGuidedGenerateBlockReason(baseGateInput())).toBeNull();

    const allBad: GuidedGenerateGateInput = {
      ...baseGateInput(),
      catalogLoaded: false,
      kindAvailable: false,
      connectionId: '',
      brief: '   ',
      schemaError: 'bad schema',
      hasBoundHost: false,
      hasHostValue: false,
      hasContext: false,
      isGreetingStep: true,
      hostKind: 'universe',
      greetingTarget: '',
      greetingScenarioOptions: [],
      fitBlockMessage: 'does not fit',
      scenarioBlockMessage: 'scenario blocked',
      liveCard: true,
    };
    const steps: Array<[string, Partial<GuidedGenerateGateInput>]> = [
      ['kind', { catalogLoaded: true, kindAvailable: true }],
      ['connection', { connectionId: 'chat-1' }],
      ['brief', { brief: 'brief' }],
      ['schema', { schemaError: null }],
      ['context', { hasBoundHost: true, hasHostValue: true, hasContext: true }],
      ['target', { greetingTarget: 'Harbor', greetingScenarioOptions: ['Harbor'] }],
      ['fit', { fitBlockMessage: null }],
      ['scenario', { scenarioBlockMessage: null }],
      ['live', { liveCard: false }],
    ];
    let state: GuidedGenerateGateInput = { ...allBad };
    for (const [expectedCode, patch] of steps) {
      const reason = computeGuidedGenerateBlockReason(state);
      expect(reason?.code).toBe(expectedCode);
      state = { ...state, ...patch };
    }
    expect(computeGuidedGenerateBlockReason(state)).toBeNull();
  });

  it('reports catalog error/loading as kind, greeting target reasons as target, and scenario host mismatch as scenario', () => {
    const base = baseGateInput();
    expect(
      computeGuidedGenerateBlockReason({
        ...base,
        catalogError: { message: 'down', code: 'internal' },
      })?.code,
    ).toBe('kind');
    expect(
      computeGuidedGenerateBlockReason({
        ...base,
        catalogLoaded: false,
        catalogLoading: true,
      }),
    ).toMatchObject({ code: 'kind', message: 'Loading...' });

    const greeting = { ...base, kind: 'greeting', isGreetingStep: true };
    expect(
      computeGuidedGenerateBlockReason({ ...greeting, greetingScenarioOptions: [] })?.code,
    ).toBe('target');
    expect(computeGuidedGenerateBlockReason({ ...greeting, greetingTarget: '' })?.code).toBe(
      'target',
    );
    expect(
      computeGuidedGenerateBlockReason({ ...greeting, greetingTarget: 'Ghost' })?.code,
    ).toBe('target');
    expect(
      computeGuidedGenerateBlockReason({ ...greeting, greetingTarget: 'Harbor' }),
    ).toBeNull();
    expect(
      computeGuidedGenerateBlockReason({ ...greeting, hostKind: 'character' })?.message,
    ).toContain('universe host');
    expect(
      computeGuidedGenerateBlockReason({ ...base, scenarioBlockMessage: 'needs universe' }),
    ).toEqual({ code: 'scenario', message: 'needs universe' });
  });
});

describe('guided accept/retry/finish gates', () => {
  function requestLike(overrides: Record<string, unknown> = {}) {
    return {
      state: 'done' as const,
      host: { hostKind: 'universe' as const, hostId: 'u1' },
      draftError: null as string | null,
      frozenBody: { kind: 'universe', brief: 'x' } as unknown,
      ...overrides,
    };
  }

  it('accept block: unbound -> other host -> not done -> invalid JSON', () => {
    expect(
      computeGuidedAcceptBlockReason(requestLike(), { hasBoundHost: true, hostMatches: true }),
    ).toBeNull();
    expect(
      computeGuidedAcceptBlockReason(requestLike(), { hasBoundHost: true, hostMatches: false })
        ?.code,
    ).toBe('other_host');
    expect(
      computeGuidedAcceptBlockReason(
        requestLike({ host: null }),
        { hasBoundHost: true, hostMatches: true },
      )?.code,
    ).toBe('unbound');
    expect(
      computeGuidedAcceptBlockReason(requestLike(), { hasBoundHost: false, hostMatches: false })
        ?.code,
    ).toBe('unbound');
    expect(
      computeGuidedAcceptBlockReason(requestLike({ state: 'running' }), {
        hasBoundHost: true,
        hostMatches: true,
      })?.code,
    ).toBe('not_done');
    const invalid = computeGuidedAcceptBlockReason(
      requestLike({ draftError: 'Invalid JSON: nope' }),
      { hasBoundHost: true, hostMatches: true },
    );
    expect(invalid).toEqual({ code: 'invalid_json', message: 'Invalid JSON: nope' });
  });

  it('retry block: state -> missing body -> live card', () => {
    expect(computeGuidedRetryBlockReason(requestLike({ state: 'done' }), false)?.code).toBe('state');
    expect(computeGuidedRetryBlockReason(requestLike({ state: 'error' }), false)).toBeNull();
    expect(
      computeGuidedRetryBlockReason(requestLike({ state: 'cancelled' }), false),
    ).toBeNull();
    expect(
      computeGuidedRetryBlockReason(requestLike({ state: 'error', frozenBody: null }), false)?.code,
    ).toBe('no_body');
    expect(computeGuidedRetryBlockReason(requestLike({ state: 'error' }), true)?.code).toBe('live');
  });

  it('finish block order: host -> accepted -> draft -> value -> stale -> merge issues', () => {
    expect(
      computeGuidedFinishBlockReason({
        hasBoundHost: true,
        acceptedCount: 1,
        hasHostDraft: true,
        hostValueAvailable: true,
        staleHost: false,
        mergeIssues: [],
      }),
    ).toBeNull();
    expect(
      computeGuidedFinishBlockReason({
        hasBoundHost: false,
        acceptedCount: 0,
        hasHostDraft: false,
        hostValueAvailable: false,
        staleHost: true,
        mergeIssues: [{ requestId: 'r', kind: 'universe', message: 'issue' }],
      })?.code,
    ).toBe('no_host');
    expect(
      computeGuidedFinishBlockReason({
        hasBoundHost: true,
        acceptedCount: 0,
        hasHostDraft: false,
        hostValueAvailable: false,
        staleHost: true,
        mergeIssues: [],
      })?.code,
    ).toBe('no_accepted');
    expect(
      computeGuidedFinishBlockReason({
        hasBoundHost: true,
        acceptedCount: 1,
        hasHostDraft: false,
        hostValueAvailable: false,
        staleHost: true,
        mergeIssues: [],
      })?.code,
    ).toBe('no_draft');
    expect(
      computeGuidedFinishBlockReason({
        hasBoundHost: true,
        acceptedCount: 1,
        hasHostDraft: true,
        hostValueAvailable: false,
        staleHost: true,
        mergeIssues: [],
      })?.code,
    ).toBe('host_unavailable');
    expect(
      computeGuidedFinishBlockReason({
        hasBoundHost: true,
        acceptedCount: 1,
        hasHostDraft: true,
        hostValueAvailable: true,
        staleHost: true,
        mergeIssues: [],
      })?.code,
    ).toBe('stale_host');
    expect(
      computeGuidedFinishBlockReason({
        hasBoundHost: true,
        acceptedCount: 1,
        hasHostDraft: true,
        hostValueAvailable: true,
        staleHost: false,
        mergeIssues: [{ requestId: 'r', kind: 'scenario', message: 'duplicate' }],
      }),
    ).toEqual({ code: 'merge_invalid', message: 'duplicate' });
  });
});

describe('guided merge validation', () => {
  it('validates universe shell name, scenario unique names, greetings, and character names', () => {
    const host = universeDraft();
    expect(
      computeGuidedMergeIssues('universe', host, [
        accepted({ kind: 'universe', artifact: VALID_UNIVERSE_ARTIFACT }),
      ]),
    ).toEqual([]);

    expect(
      computeGuidedMergeIssues('universe', host, [
        accepted({ kind: 'universe', artifact: { ...VALID_UNIVERSE_ARTIFACT, name: ' ' } }),
      ])[0]?.message,
    ).toContain('Universe result needs a non-empty name');

    // Duplicate against draft scenarios (trimmed exact match).
    expect(
      computeGuidedMergeIssues('universe', host, [
        accepted({ kind: 'scenario', artifact: { ...VALID_SCENARIO_ARTIFACT, name: ' Harbor ' } }),
      ])[0]?.message,
    ).toContain('already exists');

    // Duplicate against instruction/post-instruction names (server shared namespace).
    expect(
      computeGuidedMergeIssues('universe', host, [
        accepted({ kind: 'scenario', artifact: { ...VALID_SCENARIO_ARTIFACT, name: 'core' } }),
      ])[0]?.message,
    ).toContain('already exists');

    // Duplicate between accepted scenarios.
    expect(
      computeGuidedMergeIssues('universe', host, [
        accepted({ requestId: 'a', kind: 'scenario', artifact: VALID_SCENARIO_ARTIFACT }),
        accepted({ requestId: 'b', kind: 'scenario', stepIndex: 1, artifact: VALID_SCENARIO_ARTIFACT }),
      ])[0]?.message,
    ).toContain('duplicated by another accepted scenario');

    // Scenario names are case-sensitive after trim (server rule).
    expect(
      computeGuidedMergeIssues('universe', host, [
        accepted({ kind: 'scenario', artifact: { ...VALID_SCENARIO_ARTIFACT, name: 'harbor' } }),
      ]),
    ).toEqual([]);

    // Greeting target validation.
    expect(
      computeGuidedMergeIssues('universe', host, [
        accepted({
          kind: GUIDED_GREETING_KIND,
          artifact: VALID_GREETING_ARTIFACT,
          targetScenario: 'Ghost',
        }),
      ])[0]?.message,
    ).toContain('is not on this c');
    expect(
      computeGuidedMergeIssues('universe', host, [
        accepted({
          kind: GUIDED_GREETING_KIND,
          artifact: VALID_GREETING_ARTIFACT,
          targetScenario: 'Harbor',
        }),
      ]),
    ).toEqual([]);
    expect(
      computeGuidedMergeIssues('universe', host, [
        accepted({
          kind: GUIDED_GREETING_KIND,
          artifact: { greetings: [] },
          targetScenario: 'Harbor',
        }),
      ])[0]?.message,
    ).toContain('at least one non-empty greeting');

    // A character result joins the characters of a universe; a lorebook needs entries.
    expect(
      computeGuidedMergeIssues('universe', host, [
        accepted({ kind: 'character', artifact: { name: 'Mara', description: 'Keeper.' } }),
      ]),
    ).toEqual([]);
    expect(
      computeGuidedMergeIssues('universe', host, [
        accepted({ kind: 'lorebook', artifact: { name: 'Lore', entries: [] } }),
      ])[0]?.message,
    ).toContain('at least one entry');
    const characterHost = characterDraft();
    const characterBinding = { hostKind: 'character' as const, hostId: 'c1' };
    expect(
      computeGuidedMergeIssues('character', characterHost, [
        accepted({ kind: 'character', host: characterBinding, artifact: VALID_CHARACTER_ARTIFACT }),
      ]),
    ).toEqual([]);
    expect(
      computeGuidedMergeIssues('character', characterHost, [
        accepted({
          kind: 'character',
          host: characterBinding,
          artifact: { ...VALID_CHARACTER_ARTIFACT, name: '' },
        }),
      ])[0]?.message,
    ).toContain('Character result needs a non-empty name');
    expect(
      computeGuidedMergeIssues('character', characterHost, [
        accepted({ kind: 'scenario', host: characterBinding, artifact: VALID_SCENARIO_ARTIFACT }),
      ])[0]?.message,
    ).toContain('Only character results');
  });
});

describe('guided merges', () => {
  it('universe shell replaces identity/tags/note/example/instructions and preserves other sections', () => {
    const host = universeDraft();
    const merged = mergeUniverseShell(host, VALID_UNIVERSE_ARTIFACT);
    expect(merged.name).toBe('New Ember');
    expect([merged.created_by, merged.version]).toEqual(['old-author', '0.5']);
    expect(merged.tags).toEqual(['new', 'world', 'ash']);
    expect(merged.data.note).toBe('new note');
    expect(merged.data.example).toBe('new example');
    expect(merged.data.instructions).toEqual(VALID_UNIVERSE_ARTIFACT.instructions);
    expect(merged.data.post_instructions).toEqual(VALID_UNIVERSE_ARTIFACT.post_instructions);
    expect(merged.data.scenarios).toEqual(host.data.scenarios);
    expect(merged.data.lorebook).toEqual(host.data.lorebook);
    expect(merged.data.characters).toEqual(host.data.characters);
    expect(merged.data.regex).toEqual(host.data.regex);
    expect(merged.data.extensions).toEqual(host.data.extensions);
    expect(host.name).toBe('Old Ember');
    expect(merged.data.scenarios).not.toBe(host.data.scenarios);
  });

  it('scenario appends mapped fields without greetings and never overwrites', () => {
    const host = universeDraft();
    const merged = mergeScenarioIntoUniverse(host, VALID_SCENARIO_ARTIFACT);
    expect(merged.data.scenarios).toHaveLength(2);
    expect(merged.data.scenarios?.[0]).toEqual(host.data.scenarios?.[0]);
    expect(merged.data.scenarios?.[1]).toEqual({
      name: 'Depths',
      note: 'scenario note',
      instruction: 'descend into the depths',
      post_instruction: 'keep tension',
      image_style: 'dark watercolor',
    });
    expect(merged.data.scenarios?.[1]).not.toHaveProperty('greetings');
    expect(merged.data.scenarios?.[1]).not.toHaveProperty('scope');
    expect(host.data.scenarios).toHaveLength(1);
  });

  it('greeting appends in order to the target scenario', () => {
    const host = universeDraft();
    const appended = mergeGreetingsIntoUniverse(
      host,
      VALID_GREETING_ARTIFACT,
      'Harbor',
    );
    expect(appended.data.scenarios?.[0]?.greetings).toEqual([
      'Greeting A',
      'Hello {{user}}.',
      'Welcome.',
    ]);
    expect(appended.data.scenarios?.[0]?.instruction).toBe('harbor instruction');
    expect(host.data.scenarios?.[0]?.greetings).toEqual(['Greeting A']);
    const missing = mergeGreetingsIntoUniverse(
      host,
      VALID_GREETING_ARTIFACT,
      'Ghost',
    );
    expect(missing.data.scenarios?.[0]?.greetings).toEqual(['Greeting A']);
  });

  it('character merge replaces shell fields while preserving entries and insertion triggers', () => {
    const host = characterDraft();
    const merged = mergeCharacterIntoSheet(host, VALID_CHARACTER_ARTIFACT);
    expect(merged.name).toBe('New Mara');
    expect([merged.created_by, merged.version]).toEqual(['old-author', '0.5']);
    expect(merged.tags).toEqual(['fantasy', 'mentor', 'keeper']);
    expect(merged.persona).toBe(true);
    expect(merged.data.description.description).toBe('new description');
    expect(merged.data.notes.description).toBe('new notes');
    expect(merged.data.note).toBe('innkeeper');
    expect(merged.data.appearance).toBe('new appearance');
    expect(merged.data.personality).toBe('new personality');
    expect(merged.data.example).toBe('new example');
    // Insertion triggers and extra entries preserved.
    expect(merged.data.description.enabled).toBe(true);
    expect(merged.data.description.priority).toBe(777);
    expect(merged.data.description.match).toEqual({
      keyword: { list: ['mara'], fuzzy: true },
      match_turns: 3,
    });
    expect(merged.data.description.surfaces).toEqual(['user', 'party']);
    expect(merged.data.description.ignore_budget).toBe(true);
    expect(merged.data.notes.transient).toBe(true);
    expect(merged.data.notes.priority).toBe(900);
    expect(merged.data.entries).toEqual(host.data.entries);
    expect(merged.data.entries).not.toBe(host.data.entries);
    // Original host untouched.
    expect(host.name).toBe('Old Mara');
    expect(host.data.description.description).toBe('old description');
  });

  it('applies accepted artifacts in step order (universe -> scenario -> greetings)', () => {
    const host = universeDraft();
    const merged = applyGuidedMerges('universe', host, [
      accepted({
        requestId: 'g',
        kind: GUIDED_GREETING_KIND,
        stepIndex: 2,
        targetScenario: 'Harbor',
        artifact: VALID_GREETING_ARTIFACT,
      }),
      accepted({
        requestId: 's',
        kind: 'scenario',
        stepIndex: 1,
        artifact: VALID_SCENARIO_ARTIFACT,
      }),
      accepted({
        requestId: 'u',
        kind: 'universe',
        stepIndex: 0,
        artifact: VALID_UNIVERSE_ARTIFACT,
      }),
    ]) as UniverseDraftValue;
    expect(merged.name).toBe('New Ember');
    expect(merged.data.scenarios).toHaveLength(2);
    expect(merged.data.scenarios?.[0]?.greetings).toEqual(['Greeting A', 'Hello {{user}}.', 'Welcome.']);
    expect(merged.data.scenarios?.[1]?.name).toBe('Depths');
    expect(merged.data.lorebook).toHaveLength(1);
  });

  it('applies character artifacts on a character host', () => {
    const host = characterDraft();
    const merged = applyGuidedMerges('character', host, [
      accepted({
        kind: 'character',
        host: { hostKind: 'character', hostId: 'c1' },
        artifact: VALID_CHARACTER_ARTIFACT,
      }),
    ]) as CharacterDraftValue;
    expect(merged.name).toBe('New Mara');
    expect(merged.data.entries).toHaveLength(2);
    expect(merged.data.description.enabled).toBe(true);
  });
});

describe('guided host scenario helpers', () => {
  it('offers each host scenario once as a greeting target', () => {
    const draft = universeDraft();
    draft.data.scenarios = [
      { name: ' Harbor ', greetings: [] },
      { name: 'Harbor', greetings: [] },
      { name: '' },
      { name: 'Depths' },
    ];
    expect(guidedGreetingScenarioOptions('universe', draft)).toEqual(['Harbor', 'Depths']);
    expect(guidedGreetingScenarioOptions('character', draft)).toEqual([]);
    expect(guidedGreetingScenarioOptions('universe', null)).toEqual([]);
  });
});

describe('guided research helpers', () => {
  it('sends sources with text only, and search only when it is on', () => {
    const input = {
      kind: 'lorebook', brief: ' b ', connectionId: '', templateOverride: '', schemaOverride: '', context: '',
    };
    const source = { id: 's1', url: 'https://example.com', title: ' T ', text: 'facts', truncated: true };
    expect(
      buildGuidedPayload({
        ...input,
        sources: [source, { ...source, id: 's2', url: '', title: '', text: ' ' }, { ...source, id: 's3', url: '', title: '' }],
        webSearch: true,
      }),
    ).toEqual({
      kind: 'lorebook',
      brief: 'b',
      sources: [{ url: 'https://example.com', title: 'T', text: 'facts' }, { text: 'facts' }],
      web_search: true,
    });
    expect(buildGuidedPayload({ ...input, sources: [], webSearch: false, style: '' })).toEqual({ kind: 'lorebook', brief: 'b' });
    expect(buildGuidedPayload({ ...input, style: 'party' })).toEqual({ kind: 'lorebook', brief: 'b', style: 'party' });
  });

  it('offers only http and https pages as links', () => {
    expect(
      guidedResultSources([
        { url: 'https://example.com/a', title: 'A' },
        { url: 'http://example.com/b' },
        { url: 'javascript:alert(1)', title: 'bad' },
        { url: 'data:text/html,x' },
        'x',
      ]),
    ).toEqual([
      { url: 'https://example.com/a', title: 'A' },
      { url: 'http://example.com/b', title: 'http://example.com/b' },
    ]);
    expect(guidedResultSources(undefined)).toEqual([]);
  });

  it('names why a connection cannot search', () => {
    expect(guidedWebSearchBlock('openrouter', ['nanogpt', 'openrouter'])).toBeNull();
    expect(guidedWebSearchBlock('koboldcpp', ['nanogpt', 'openrouter'])).toContain('cannot search the web');
    expect(guidedWebSearchBlock(undefined, ['openrouter'])).toBe('Choose a connection first.');
  });
});
