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
  guidedKindLabel,
  guidedStatusLabel,
  guidedStatusSeverity,
  parseJsonObjectInput,
  requestCanAccept,
  requestCanCancel,
  requestCanDismiss,
  requestCanRetry,
  requestLatestData,
  summarizeGuidedArtifact,
  summarizeGuidedHostContext,
} from '../guided-helpers';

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
  it('summarizes each artifact kind', () => {
    const universe = summarizeGuidedArtifact('universe', {
      name: 'sky-market',
      display_name: 'Sky Market',
      description: 'A market above the clouds.',
      instruction_sets: [{ name: 'Premise', text: 'Narrate a market.' }],
      scenarios: [{ name: 'Opening', description: 'Arrival', greetings: [{ title: 'Open', text: 'Hi' }] }],
      cast: [{ name: 'Guide', role: 'NPC', description: 'Knows more' }],
      tags: ['guided'],
    });
    expect(universe.title).toBe('Sky Market');
    expect(universe.lines.find((line) => line.label === 'Scenarios')?.items?.[0]).toContain('Opening');
    expect(universe.lines.find((line) => line.label === 'Cast')?.items?.[0]).toContain('Guide');
    expect(universe.lines.find((line) => line.label === 'Instructions')?.items?.length).toBe(1);

    const scenario = summarizeGuidedArtifact('scenario', {
      name: 'Market',
      greetings: [{ title: 'A', text: 'Text A' }, { title: 'B', text: 'Text B' }],
    });
    expect(scenario.title).toBe('Market');
    expect(scenario.lines.find((line) => line.label === 'Greetings')?.items?.length).toBe(2);

    const greeting = summarizeGuidedArtifact('greeting', { title: 'Opening', text: 'Welcome.' });
    expect(greeting.title).toBe('Opening');
    expect(greeting.lines.find((line) => line.label === 'Text')?.text).toBe('Welcome.');

    const character = summarizeGuidedArtifact('character', {
      display_name: 'Mara',
      description: 'Innkeeper',
      personality: 'Plain spoken',
      entries: [{ title: 'Background', text: 'Keeps keys.' }],
    });
    expect(character.title).toBe('Mara');
    expect(character.lines.find((line) => line.label === 'Lore entries')?.items?.length).toBe(1);
    expect(guidedKindLabel('greeting')).toBe('Greeting');
    expect(guidedKindLabel('lorebook')).toBe('lorebook');
  });

  it('extracts D-144 diagnostics from error details', () => {
    expect(extractGuidedDiagnostics(null)).toBeNull();
    expect(extractGuidedDiagnostics({ message: 'x', code: 'error' })).toBeNull();
    const error: UiError = {
      message: 'Malformed output',
      code: 'guided_invalid',
      details: {
        raw_tail: '{"name": "M',
        finish_reason: 'length',
        response_id: 'resp-1',
        truncation_cause: 'max_tokens',
        reason: 'json parse',
        validation_errors: [{ path: 'name', message: 'required' }],
      },
    };
    expect(extractGuidedDiagnostics(error)).toEqual({
      rawTail: '{"name": "M',
      finishReason: 'length',
      responseId: 'resp-1',
      truncationCause: 'max_tokens',
      validationErrors: [{ path: 'name', message: 'required' }],
      reason: 'json parse',
    });
    expect(
      extractGuidedDiagnostics({ message: 'x', code: 'guided_invalid', details: { raw: 'tail' } })?.rawTail,
    ).toBe('tail');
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
