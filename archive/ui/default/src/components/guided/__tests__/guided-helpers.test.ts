import { describe, expect, it } from 'vitest';
import type { GuidedPreviewResponse } from '@/contracts/wire.generated';
import type { GuidedRequest, UiError } from '@/stores';
import {
  createGuidedRequest,
  freezeGuidedBody,
  guidedRequestReducer,
} from '@/stores/guided-core';
import {
  artifactRawJson,
  buildGuidedPreviewBody,
  extractGuidedDiagnostics,
  generateDisabledReason,
  guidedDiagnosticHint,
  guidedFinishState,
  guidedGenerateTargetError,
  guidedKindChain,
  guidedKindLabel,
  guidedScenarioTargets,
  guidedStatusLabel,
  guidedStatusSeverity,
  parseJsonObjectInput,
  preferredGuidedConnection,
  projectGuidedHostContext,
  requestCanAccept,
  requestCanCancel,
  requestCanDismiss,
  requestCanRetry,
  requestLatestData,
  stepHasAcceptedResult,
  summarizeGuidedArtifact,
  summarizeGuidedHostContext,
} from '../guided-helpers';
import type { GuidedHostContext } from '@/stores';

function makePreview(overrides: Partial<GuidedPreviewResponse> = {}): GuidedPreviewResponse {
  return {
    kind: 'universe',
    prompt_tokens: 100,
    context_size: 4096,
    output_cap: 512,
    fits: true,
    blocks: [],
    connection_id: 'conn1',
    prompt: 'prompt',
    schema_source: 'shipped',
    template_source: 'shipped',
    ...overrides,
  };
}

function makeRequest(overrides: Partial<GuidedRequest> = {}): GuidedRequest {
  const body = freezeGuidedBody({ kind: 'universe', brief: 'a floating market' });
  return { ...createGuidedRequest({ id: 'g1', body, now: 10 }), ...overrides };
}

describe('guided input parsing and request body builder', () => {
  it('parses optional JSON object overrides', () => {
    expect(parseJsonObjectInput('   ')).toEqual({ ok: true, value: null });
    expect(parseJsonObjectInput('null')).toEqual({ ok: true, value: null });
    expect(parseJsonObjectInput('{"type":"object"}')).toEqual({
      ok: true,
      value: { type: 'object' },
    });
    const invalid = parseJsonObjectInput('{bad');
    expect(invalid.ok).toBe(false);
    const array = parseJsonObjectInput('[1,2]');
    expect(array.ok).toBe(false);
    if (!array.ok) expect(array.error).toContain('JSON object');
  });

  it('builds the real preview body fields and omits empty optionals', () => {
    expect(
      buildGuidedPreviewBody({
        kind: 'scenario',
        connectionId: null,
        brief: 'brief',
      }),
    ).toEqual({ kind: 'scenario', brief: 'brief' });

    expect(
      buildGuidedPreviewBody({
        kind: 'universe',
        connectionId: 'conn1',
        brief: 'brief',
        template: 'T {{SCHEMA}} {{BRIEF}}',
        schema: '  {"type":"object"}  ',
      }),
    ).toEqual({
      kind: 'universe',
      brief: 'brief',
      connection_id: 'conn1',
      template: 'T {{SCHEMA}} {{BRIEF}}',
      schema: '{"type":"object"}',
    });

    expect(
      buildGuidedPreviewBody({
        kind: 'greeting',
        connectionId: '  ',
        brief: 'brief',
        template: '   ',
        schema: '  ',
        context: '  ',
      }),
    ).toEqual({ kind: 'greeting', brief: 'brief' });

    expect(
      buildGuidedPreviewBody({
        kind: 'scenario',
        connectionId: 'conn1',
        brief: 'brief',
        context: '  host_surface: library:universes\nhost_draft:\n  {"name":"X"}  ',
      }),
    ).toEqual({
      kind: 'scenario',
      brief: 'brief',
      connection_id: 'conn1',
      context: 'host_surface: library:universes\nhost_draft:\n  {"name":"X"}',
    });
  });

  it('builds a structured host-draft context summary and sends it identically to preview and card bodies', () => {
    expect(summarizeGuidedHostContext(null)).toBe('');
    const host = {
      surface: 'library:universes',
      entityKind: 'universes',
      entityId: 'u1',
      draft: { name: 'Sky Market', tags: ['guided'] },
    };
    const summary = summarizeGuidedHostContext(host);
    expect(summary).toContain('host_surface: library:universes');
    expect(summary).toContain('entity_kind: universes');
    expect(summary).toContain('entity_id: u1');
    expect(summary).toContain('"name": "Sky Market"');
    const preview = buildGuidedPreviewBody({
      kind: 'scenario',
      connectionId: 'c1',
      brief: 'add a market',
      context: summary,
    });
    const card = freezeGuidedBody({
      kind: 'scenario',
      brief: 'add a market',
      connectionId: 'c1',
      context: summary,
    });
    expect(preview.context).toBe(card.context);
    expect(preview.context).toBe(summary);
  });
});

describe('guided connection default', () => {
  it('accepts only a valid profile Guided role default among chat connections', () => {
    const connections = [{ id: 'conn1' }, { id: 'conn2' }];
    expect(preferredGuidedConnection(connections, 'conn2')).toBe('conn2');
    expect(preferredGuidedConnection(connections, '  conn1  ')).toBe('conn1');
    expect(preferredGuidedConnection(connections, 'missing')).toBeNull();
    expect(preferredGuidedConnection(connections, null)).toBeNull();
    expect(preferredGuidedConnection(connections, undefined)).toBeNull();
    expect(preferredGuidedConnection(connections, '   ')).toBeNull();
    expect(preferredGuidedConnection([], 'conn1')).toBeNull();
  });
});

describe('generate disabled reasons', () => {
  const base = {
    kind: 'universe' as const,
    connectionId: 'conn1',
    brief: 'a city',
    schemaError: null,
    preview: { loading: false, data: makePreview(), error: null },
  };

  it('reports schema, connection, brief, and preview blocks in order', () => {
    expect(generateDisabledReason({ ...base, schemaError: 'Invalid JSON' })).toBe('Invalid JSON');
    expect(generateDisabledReason({ ...base, connectionId: null })).toBe('Select a connection');
    expect(generateDisabledReason({ ...base, brief: '   ' })).toBe('Enter a brief');
    expect(
      generateDisabledReason({
        ...base,
        preview: {
          loading: false,
          data: makePreview({
            blocks: [{ name: 'system', role: 'system', text: 'hi', tokens: 100 }],
          }),
          error: null,
        },
      }),
    ).toBeNull();
  });

  it('blocks while preview loads, fails, is missing, or does not fit', () => {
    expect(
      generateDisabledReason({
        ...base,
        preview: { loading: true, data: null, error: null },
      }),
    ).toBe('Checking preview fit...');
    const error: UiError = { message: 'network down', code: 'network' };
    expect(
      generateDisabledReason({ ...base, preview: { loading: false, data: null, error } }),
    ).toBe('Preview failed: network down');
    expect(
      generateDisabledReason({ ...base, preview: { loading: false, data: null, error: null } }),
    ).toBe('Preview has not run yet');
    expect(
      generateDisabledReason({
        ...base,
        preview: { loading: false, data: makePreview({ kind: 'character' }), error: null },
      }),
    ).toBe('Checking preview fit...');
    expect(
      generateDisabledReason({
        ...base,
        preview: {
          loading: false,
          data: makePreview({ prompt_tokens: 5000, context_size: 4096, fits: false }),
          error: null,
        },
      }),
    ).toBe('Prompt exceeds connection context size');
    expect(
      generateDisabledReason({
        ...base,
        preview: {
          loading: false,
          data: makePreview({ fits: false, reason: 'empty brief' }),
          error: null,
        },
      }),
    ).toBe('Preview does not fit: empty brief');
    expect(
      generateDisabledReason({
        ...base,
        preview: {
          loading: false,
          data: makePreview({ fits: false }),
          error: null,
        },
      }),
    ).toBe('Preview does not fit: context limit');
    expect(generateDisabledReason(base)).toBeNull();
  });
});

describe('guided artifact previews and diagnostics', () => {
  it('summarizes each artifact kind using the shipped guided_* schemas', () => {
    const universe = summarizeGuidedArtifact('universe', {
      name: 'Ember',
      note: 'A market above the clouds.',
      created_by: 'guided',
      version: '1',
      tags: ['guided', 'fantasy', 'sky'],
      example: 'Ember: The stalls open at dawn.',
      instructions: [
        { name: 'core_premise', instructions: 'Narrate a sky market.', default_toggle: true },
        { name: 'pacing_rule', instructions: 'Keep scenes tight.' },
      ],
      post_instructions: [{ name: 'agency_guard', instructions: 'Never speak for {{user}}.' }],
    });
    expect(universe.title).toBe('Ember');
    expect(universe.subtitle).toBe('A market above the clouds.');
    expect(universe.lines.find((line) => line.label === 'Instructions')?.items?.[0]).toContain(
      'core_premise',
    );
    expect(universe.lines.find((line) => line.label === 'Instructions')?.items?.[0]).toContain(
      'Narrate a sky market',
    );
    expect(universe.lines.find((line) => line.label === 'Post instructions')?.items?.length).toBe(1);
    expect(universe.lines.find((line) => line.label === 'Example text')?.text).toContain('stalls');
    expect(universe.lines.find((line) => line.label === 'Tags')?.items).toEqual([
      'guided',
      'fantasy',
      'sky',
    ]);

    const scenario = summarizeGuidedArtifact('scenario', {
      name: 'Market',
      note: 'Arrival at dawn',
      instruction: 'Describe the market arrival.',
      post_instruction: 'Keep the tone warm.',
      image_style: 'watercolor',
    });
    expect(scenario.title).toBe('Market');
    expect(scenario.subtitle).toBe('Arrival at dawn');
    expect(scenario.lines.find((line) => line.label === 'Instruction')?.text).toBe(
      'Describe the market arrival.',
    );
    expect(scenario.lines.find((line) => line.label === 'Post instruction')?.text).toBe(
      'Keep the tone warm.',
    );
    expect(scenario.lines.find((line) => line.label === 'Image style')?.text).toBe('watercolor');

    const greeting = summarizeGuidedArtifact('greeting', {
      greetings: ['Welcome, {{user}}.', 'The bell rings.'],
    });
    expect(greeting.title).toBe('Greetings (2)');
    expect(greeting.lines.find((line) => line.label === 'Greetings')?.items?.length).toBe(2);

    const character = summarizeGuidedArtifact('character', {
      name: 'Mara',
      note: 'Innkeeper',
      created_by: 'guided',
      version: '1',
      tags: ['fantasy', 'mentor', 'innkeeper'],
      persona: false,
      personality: 'Plain spoken',
      example: 'Mara: You look tired.',
      description: { content: 'Keeps careful notes on every guest.' },
      notes: { content: 'Wipes the bar when nervous.' },
    });
    expect(character.title).toBe('Mara');
    expect(character.subtitle).toBe('Innkeeper');
    expect(character.lines.find((line) => line.label === 'Description')?.text).toContain(
      'careful notes',
    );
    expect(character.lines.find((line) => line.label === 'Notes')?.text).toContain('bar');
    expect(character.lines.find((line) => line.label === 'Personality')?.text).toBe('Plain spoken');
    expect(character.lines.find((line) => line.label === 'Example')?.text).toContain('tired');
    expect(guidedKindLabel('greeting')).toBe('Greeting');
    expect(guidedKindLabel('lorebook')).toBe('lorebook');
  });

  it('extracts canonical D-144 diagnostics (truncation_cause) and hints', () => {
    expect(extractGuidedDiagnostics(null)).toBeNull();
    expect(extractGuidedDiagnostics({ message: 'x', code: 'error' })).toBeNull();
    const error: UiError = {
      message: 'Malformed output',
      code: 'guided_invalid',
      details: {
        raw_tail: '{"name": "M',
        finish_reason: 'length',
        response_id: 'resp-1',
        truncated: true,
        truncation_cause: 'max_tokens',
        reason: 'json parse',
        validation_errors: [{ path: 'name', message: 'required' }],
      },
    };
    const diagnostics = extractGuidedDiagnostics(error);
    expect(diagnostics).toEqual({
      rawTail: '{"name": "M',
      finishReason: 'length',
      responseId: 'resp-1',
      truncationCause: 'max_tokens',
      truncated: true,
      validationErrors: [{ path: 'name', message: 'required' }],
      reason: 'json parse',
    });
    expect(guidedDiagnosticHint(diagnostics)).toContain('cut off');
    // Legacy/non-canonical raw/truncation keys are ignored.
    expect(
      extractGuidedDiagnostics({
        message: 'x',
        code: 'guided_invalid',
        details: { raw: 'tail', truncation: 'output_cap' },
      }),
    ).toBeNull();
    expect(
      guidedDiagnosticHint({
        rawTail: '',
        finishReason: 'length',
        responseId: null,
        truncationCause: 'output_cap',
        truncated: true,
        validationErrors: [],
        reason: null,
      }),
    ).toContain('output cap');
    expect(
      guidedDiagnosticHint({
        rawTail: '',
        finishReason: 'stop',
        responseId: null,
        truncationCause: null,
        truncated: false,
        validationErrors: [{ path: 'name', message: 'required' }],
        reason: 'validation_failed',
      }),
    ).toContain('schema');
  });

  it('extracts raw artifact JSON and latest data from {kind, artifact} rows', () => {
    const request = makeRequest();
    const running = guidedRequestReducer(request, { type: 'running' });
    const withArtifact = guidedRequestReducer(running, {
      type: 'artifact',
      artifact: { kind: 'universe', artifact: { name: 'U' } },
    });
    const done = guidedRequestReducer(withArtifact, { type: 'done' });
    expect(requestLatestData(done)).toEqual({ name: 'U' });
    expect(artifactRawJson(done.artifacts[0]!)).toBe('{\n  "name": "U"\n}');
    expect(artifactRawJson({ kind: 'greeting', artifact: 'plain' })).toBe('plain');
    const nonObject = guidedRequestReducer(running, {
      type: 'artifact',
      artifact: { kind: 'greeting', artifact: 'plain' },
    });
    expect(requestLatestData(nonObject)).toBeNull();
  });
});

describe('guided request statuses and actions', () => {
  it('labels/severities statuses and tracks accept/cancel/retry/dismiss gates', () => {
    let req = makeRequest();
    expect(guidedStatusLabel(req.status)).toBe('Queued');
    expect(guidedStatusSeverity(req.status)).toBe('info');
    expect(requestCanCancel(req)).toBe(true);
    expect(requestCanAccept(req)).toBe(false);
    expect(requestCanDismiss(req)).toBe(false);

    req = guidedRequestReducer(req, { type: 'running' });
    expect(guidedStatusLabel(req.status)).toBe('Running');
    req = guidedRequestReducer(req, {
      type: 'artifact',
      artifact: { kind: 'greeting', artifact: { text: 'Hello' } },
    });
    expect(requestCanAccept(req)).toBe(false);
    req = guidedRequestReducer(req, { type: 'done' });
    expect(guidedStatusLabel(req.status)).toBe('Done');
    expect(guidedStatusSeverity(req.status)).toBe('success');
    expect(requestCanAccept(req)).toBe(true);
    expect(requestCanCancel(req)).toBe(false);
    expect(requestCanDismiss(req)).toBe(true);

    const accepted = guidedRequestReducer(req, { type: 'accept' });
    expect(accepted.accepted).toBe(true);
    expect(requestCanAccept(accepted)).toBe(false);

    const runningReq = guidedRequestReducer(makeRequest(), { type: 'running' });
    const errored = guidedRequestReducer(runningReq, {
      type: 'error',
      error: { message: 'invalid', code: 'guided_invalid' },
    });
    expect(guidedStatusLabel(errored.status)).toBe('Error');
    expect(guidedStatusSeverity(errored.status)).toBe('danger');
    expect(requestCanRetry(errored)).toBe(true);
    expect(requestCanAccept(errored)).toBe(false);

    const retried = guidedRequestReducer(errored, { type: 'retry' });
    expect(retried.attempt).toBe(2);
    expect(retried.status).toBe('queued');
    expect(requestCanCancel(retried)).toBe(true);

    const dismissed = guidedRequestReducer(req, { type: 'dismiss' });
    expect(dismissed.dismissed).toBe(true);
    expect(requestCanAccept(dismissed)).toBe(false);
    expect(requestCanDismiss(dismissed)).toBe(false);
  });

  it('freezes optional card payload fields from real request inputs', () => {
    expect(
      freezeGuidedBody({
        kind: 'universe',
        brief: 'x',
        connectionId: 'c1',
        template: 'T',
        schema: '{"type":"object"}',
        context: 'host_surface: library:universes',
      }),
    ).toEqual({
      kind: 'universe',
      brief: 'x',
      connection_id: 'c1',
      template: 'T',
      schema: '{"type":"object"}',
      context: 'host_surface: library:universes',
    });
  });
});

function acceptedRequest(
  kind: string,
  data: Record<string, unknown>,
  hostSnapshot = '',
): GuidedRequest {
  const base = createGuidedRequest({
    id: `g:${kind}:${JSON.stringify(data).length}`,
    body: freezeGuidedBody({ kind, brief: 'brief' }),
    hostSnapshot,
  });
  let req = guidedRequestReducer(base, {
    type: 'artifact',
    artifact: { kind, artifact: data },
  });
  req = guidedRequestReducer(req, { type: 'done' });
  return guidedRequestReducer(req, { type: 'accept' });
}

describe('guided stepper/chaining helpers', () => {
  it('derives the host chain from catalog next_kinds and character hosts are single-step', () => {
    const scopes = [
      { kind: 'universe', label: 'Universe', next_kinds: ['scenario'] },
      { kind: 'scenario', label: 'Scenario', next_kinds: ['greeting'] },
      { kind: 'greeting', label: 'Greeting' },
      { kind: 'character', label: 'Character' },
    ];
    const universeChain = guidedKindChain(
      { surface: 'library:universes', entityKind: 'universes' },
      scopes,
    );
    expect(universeChain.map((step) => step.kind)).toEqual(['universe', 'scenario', 'greeting']);
    expect(universeChain[1]?.label).toBe('Scenario');

    const characterChain = guidedKindChain(
      { surface: 'library:characters', entityKind: 'characters' },
      scopes,
    );
    expect(characterChain.map((step) => step.kind)).toEqual(['character']);

    // Fallback rules when the catalog is unavailable.
    expect(
      guidedKindChain({ surface: 'library:universes', entityKind: 'universes' }, null).map(
        (step) => step.kind,
      ),
    ).toEqual(['universe', 'scenario', 'greeting']);
  });

  it('gates Next on accepted results for the current step', () => {
    const done = guidedRequestReducer(
      guidedRequestReducer(makeRequest({ kind: 'universe' }), {
        type: 'artifact',
        artifact: { kind: 'universe', artifact: { name: 'U' } },
      }),
      { type: 'done' },
    );
    expect(stepHasAcceptedResult([done], 'universe')).toBe(false);
    const accepted = guidedRequestReducer(done, { type: 'accept' });
    expect(stepHasAcceptedResult([accepted], 'universe')).toBe(true);
    expect(stepHasAcceptedResult([accepted], 'scenario')).toBe(false);
    expect(stepHasAcceptedResult([guidedRequestReducer(accepted, { type: 'dismiss' })], 'universe')).toBe(
      false,
    );
  });

  it('lists scenario targets from accepted results and host draft', () => {
    const accepted = acceptedRequest('scenario', { name: 'Tavern' });
    const host: GuidedHostContext = {
      surface: 'library:universes',
      entityKind: 'universes',
      entityId: 'u1',
      draft: {
        name: 'U',
        data: {
          scenarios: [
            { name: 'Base', greetings: ['hi'] },
            { name: 'Tavern', greetings: [] },
            { name: '' },
          ],
        },
      },
    };
    expect(guidedScenarioTargets(host, [accepted])).toEqual([
      { value: 'Tavern', label: 'Tavern (accepted)', source: 'batch' },
      { value: 'Base', label: 'Base (draft)', source: 'host' },
    ]);
    expect(guidedScenarioTargets(null, [])).toEqual([]);
  });

  it('reports explicit greeting target preflight errors', () => {
    expect(guidedGenerateTargetError('universe', [], null)).toBeNull();
    expect(guidedGenerateTargetError('greeting', [], null)).toContain('Add or accept a scenario');
    expect(
      guidedGenerateTargetError(
        'greeting',
        [{ value: 'Base', label: 'Base', source: 'host' }],
        null,
      ),
    ).toBe('Select a target scenario for greetings');
    expect(
      guidedGenerateTargetError(
        'greeting',
        [{ value: 'Base', label: 'Base', source: 'host' }],
        'Other',
      ),
    ).toBe('Select a target scenario for greetings');
    expect(
      guidedGenerateTargetError(
        'greeting',
        [{ value: 'Base', label: 'Base', source: 'host' }],
        'Base',
      ),
    ).toBeNull();
  });
});

describe('guided validation preflight reasons', () => {
  const base = {
    kind: 'greeting' as const,
    connectionId: 'conn1',
    brief: 'hello',
    schemaError: null,
    preview: { loading: false, data: makePreview({ kind: 'greeting' }), error: null },
  };

  it('blocks unknown kinds, context errors, and missing targets with explicit reasons', () => {
    expect(
      generateDisabledReason({ ...base, allowedKinds: ['universe', 'scenario'] }),
    ).toBe('Unknown guided kind "greeting"');
    expect(generateDisabledReason({ ...base, contextError: 'context too large' })).toBe(
      'context too large',
    );
    expect(
      generateDisabledReason({ ...base, targetError: 'Select a target scenario for greetings' }),
    ).toBe('Select a target scenario for greetings');
    expect(generateDisabledReason({ ...base, allowedKinds: ['greeting'] })).toBeNull();
  });
});

describe('guided host projection and finish guard', () => {
  const host: GuidedHostContext = {
    surface: 'library:universes',
    entityKind: 'universes',
    entityId: 'u1',
    draft: {
      name: 'Old',
      tags: ['old'],
      data: {
        note: 'old note',
        instructions: [{ name: 'base', instructions: 'base' }],
        scenarios: [{ name: 'Base', greetings: ['hi'] }],
      },
    },
  };

  it('projects accepted results into the host draft for the next stepper request context', () => {
    const universe = acceptedRequest('universe', {
      name: 'Ember',
      note: 'new note',
      created_by: 'guided',
      version: '1',
      tags: ['fantasy', 'cozy', 'ash'],
      instructions: [{ name: 'core', instructions: 'Core.' }],
      post_instructions: [{ name: 'post', instructions: 'Post.' }],
    });
    const scenario = acceptedRequest('scenario', { name: 'Tavern', instruction: 'Warm.' });
    const projected = projectGuidedHostContext(host, [universe, scenario], {
      greetingTarget: 'Tavern',
    });
    expect(projected?.draft).toMatchObject({ name: 'Ember' });
    const summary = summarizeGuidedHostContext(projected);
    expect(summary).toContain('host_surface: library:universes');
    expect(summary).toContain('"name": "Ember"');
    expect(summary).toContain('"Tavern"');
    // Original host untouched.
    expect(host.draft?.name).toBe('Old');
  });

  it('disables Finish without accepted results, host, or matching host snapshot', () => {
    expect(guidedFinishState({ requests: [], host }).reason).toContain('Accept at least one');
    const universe = acceptedRequest('universe', {
      name: 'Ember',
      tags: ['a', 'b', 'c'],
      instructions: [{ name: 'core', instructions: 'x' }],
      post_instructions: [{ name: 'post', instructions: 'y' }],
    });
    expect(guidedFinishState({ requests: [universe], host: null }).reason).toContain(
      'No host draft is attached',
    );
    const stale = guidedFinishState({
      requests: [{ ...universe, hostSnapshot: 'host_surface: other' }],
      host,
    });
    expect(stale.canFinish).toBe(false);
    expect(stale.stale).toBe(true);
    expect(stale.reason).toContain('Host draft changed');
    const ok = guidedFinishState({
      requests: [{ ...universe, hostSnapshot: summarizeGuidedHostContext(host) }],
      host,
      hostSummary: summarizeGuidedHostContext(host),
    });
    expect(ok.canFinish).toBe(true);
    expect(ok.requiresConfirm).toBe(false);
  });

  it('requires confirmation when universe and accepted scenarios are both merged', () => {
    const hostSnapshot = summarizeGuidedHostContext(host);
    const universe = acceptedRequest(
      'universe',
      {
        name: 'Ember',
        tags: ['a', 'b', 'c'],
        instructions: [{ name: 'core', instructions: 'x' }],
        post_instructions: [{ name: 'post', instructions: 'y' }],
      },
      hostSnapshot,
    );
    const scenario = acceptedRequest(
      'scenario',
      { name: 'Tavern', instruction: 'Warm.' },
      hostSnapshot,
    );
    const state = guidedFinishState({
      requests: [universe, scenario],
      host,
      hostSummary: hostSnapshot,
    });
    expect(state.canFinish).toBe(true);
    expect(state.requiresConfirm).toBe(true);
    expect(state.confirmMessage).toContain('replaces the card shell');
  });

  it('validates duplicate scenario names and greeting target selection', () => {
    const hostSnapshot = summarizeGuidedHostContext(host);
    const dup = acceptedRequest('scenario', { name: 'Base', instruction: 'Warm.' }, hostSnapshot);
    const dupState = guidedFinishState({
      requests: [dup],
      host,
      hostSummary: hostSnapshot,
    });
    expect(dupState.canFinish).toBe(false);
    expect(dupState.reason).toContain('already exists');

    const greeting = acceptedRequest('greeting', { greetings: ['Welcome.'] }, hostSnapshot);
    const missingTarget = guidedFinishState({
      requests: [greeting],
      host,
      hostSummary: hostSnapshot,
      options: { greetingMode: 'replace', greetingTarget: null },
    });
    expect(missingTarget.canFinish).toBe(false);
    expect(missingTarget.reason).toBe('Select a target scenario for greetings');
    const targeted = guidedFinishState({
      requests: [greeting],
      host,
      hostSummary: hostSnapshot,
      options: { greetingMode: 'replace', greetingTarget: 'Base' },
    });
    expect(targeted.canFinish).toBe(true);
  });

  it('validates character targets and cross-kind results', () => {
    const characterHost: GuidedHostContext = {
      surface: 'library:characters',
      entityKind: 'characters',
      entityId: null,
      draft: { name: '', tags: [], persona: false, data: { description: { description: '' }, notes: { description: '' } } },
    };
    const hostSnapshot = summarizeGuidedHostContext(characterHost);
    const character = acceptedRequest(
      'character',
      {
        name: 'Mara',
        tags: ['a', 'b', 'c'],
        persona: false,
        personality: 'Dry',
        example: 'Line',
        description: { content: 'New' },
      },
      hostSnapshot,
    );
    const ok = guidedFinishState({
      requests: [character],
      host: characterHost,
      hostSummary: hostSnapshot,
    });
    expect(ok.canFinish).toBe(true);
    const unnamed = acceptedRequest(
      'character',
      { name: ' ', description: { content: 'x' } },
      hostSnapshot,
    );
    expect(
      guidedFinishState({
        requests: [unnamed],
        host: characterHost,
        hostSummary: hostSnapshot,
      }).reason,
    ).toContain('requires a name');
    const scenarioInCharacter = acceptedRequest('scenario', { name: 'Tavern' }, hostSnapshot);
    expect(
      guidedFinishState({
        requests: [character, scenarioInCharacter],
        host: characterHost,
        hostSummary: hostSnapshot,
      }).reason,
    ).toContain('Cannot merge scenario');
  });
});
