import { describe, expect, it } from 'vitest';
import {
  artifactDataAsJson,
  clearAcceptedMarkers,
  createGuidedRequest,
  freezeGuidedBody,
  guidedRequestReducer,
  isGuidedHostStale,
  mergeAcceptedArtifacts,
  summarizeGuidedHostContext,
} from '../guided-core';
import type { GuidedArtifact, GuidedRequest } from '../guided-core';

function artifact(kind: string, data: Record<string, unknown>): GuidedArtifact {
  return { kind, artifact: data };
}

function makeRequest(overrides: Partial<GuidedRequest> = {}): GuidedRequest {
  const body = freezeGuidedBody({ kind: 'universe', brief: 'a tavern' });
  const base = createGuidedRequest({ id: 'g1', body, now: 100 });
  return { ...base, ...overrides };
}

function completeRequest(id: string, kind: 'universe' | 'scenario', data: Record<string, unknown>): GuidedRequest {
  let req = makeRequest({ id, kind });
  req = guidedRequestReducer(req, { type: 'artifact', artifact: artifact(kind, data) });
  req = guidedRequestReducer(req, { type: 'done' });
  return req;
}

describe('freezeGuidedBody + createGuidedRequest', () => {
  it('clones inputs and omits undefined optional fields', () => {
    const body = freezeGuidedBody({
      kind: 'universe',
      brief: 'brief',
      connectionId: 'conn:1',
      template: 'tpl {{BRIEF}}',
      schema: '{"type":"object"}',
    });
    expect(body).toEqual({
      kind: 'universe',
      brief: 'brief',
      connection_id: 'conn:1',
      template: 'tpl {{BRIEF}}',
      schema: '{"type":"object"}',
    });

    const minimal = freezeGuidedBody({ kind: 'character', brief: 'x' });
    expect(minimal).toEqual({ kind: 'character', brief: 'x' });
  });

  it('starts queued, attempt 1, with a cloned frozen body', () => {
    const body = freezeGuidedBody({ kind: 'greeting', brief: 'hello' });
    const req = createGuidedRequest({ id: 'r1', body, now: 50 });
    expect(req).toMatchObject({
      id: 'r1',
      kind: 'greeting',
      brief: 'hello',
      status: 'queued',
      attempt: 1,
      artifacts: [],
      accepted: false,
      dismissed: false,
      createdAt: 50,
      hostSnapshot: '',
      hasFrozenBody: true,
    });
    expect(req.body).not.toBe(body);
    expect(req.body).toEqual(body);

    const recovering = createGuidedRequest({
      id: 'r2',
      body,
      hostSnapshot: 'host_surface: library:universes',
      hasFrozenBody: false,
      now: 60,
    });
    expect(recovering.hostSnapshot).toBe('host_surface: library:universes');
    expect(recovering.hasFrozenBody).toBe(false);
  });

  it('detects stale host snapshots across non-dismissed requests', () => {
    const summary = summarizeGuidedHostContext({
      surface: 'library:universes',
      entityKind: 'universes',
      entityId: 'u1',
      draft: { name: 'A' },
    });
    const live = makeRequest({ hostSnapshot: summary });
    expect(isGuidedHostStale([live], summary)).toBe(false);
    expect(isGuidedHostStale([live], `${summary}\nchanged`)).toBe(true);
    expect(isGuidedHostStale([{ ...live, dismissed: true }], 'other')).toBe(false);
    expect(isGuidedHostStale([], 'anything')).toBe(false);
  });
});

describe('guidedRequestReducer transitions', () => {
  it('queued -> running -> progress -> artifact -> done', () => {
    let req = makeRequest();
    req = guidedRequestReducer(req, { type: 'running' });
    expect(req.status).toBe('running');
    req = guidedRequestReducer(req, { type: 'progress', text: 'Drafting ' });
    expect(req.progressText).toBe('Drafting ');
    const row = artifact('universe', { name: 'U' });
    req = guidedRequestReducer(req, { type: 'artifact', artifact: row });
    expect(req.artifacts).toHaveLength(1);
    expect(req.artifacts[0]).toEqual({ kind: 'universe', artifact: { name: 'U' } });
    req = guidedRequestReducer(req, { type: 'done' });
    expect(req.status).toBe('done');
    expect(req.error).toBeNull();
  });

  it('error carries normalized error; terminal states ignore late progress/running', () => {
    let req = makeRequest();
    req = guidedRequestReducer(req, {
      type: 'error',
      error: { status: 422, code: 'guided_invalid', message: 'bad output' },
    });
    expect(req.status).toBe('error');
    expect(req.error?.code).toBe('guided_invalid');
    expect(req.error?.status).toBe(422);
    expect(guidedRequestReducer(req, { type: 'progress', text: 'late' }).status).toBe('error');
    const done = guidedRequestReducer(makeRequest(), { type: 'done' });
    expect(guidedRequestReducer(done, { type: 'cancelled' }).status).toBe('done');
  });

  it('cancelled maps to error with code cancelled', () => {
    const req = guidedRequestReducer(makeRequest({ status: 'running' }), { type: 'cancelled' });
    expect(req.status).toBe('error');
    expect(req.error).toMatchObject({ code: 'cancelled' });
  });

  it('retry increments attempt and reuses the frozen body', () => {
    const body = freezeGuidedBody({
      kind: 'scenario',
      brief: 'brief v1',
      template: 'tpl',
    });
    let req = createGuidedRequest({ id: 'r1', body, now: 1 });
    req = { ...req, messageKey: 'guided:r1:1', jobId: 'job:1', progressText: 'partial' };
    req = guidedRequestReducer(req, { type: 'artifact', artifact: artifact('scenario', { name: 'A' }) });
    req = guidedRequestReducer(req, { type: 'error', error: { code: 'upstream', message: 'fail' } });
    const frozenBefore = JSON.parse(JSON.stringify(req.body));

    const retried = guidedRequestReducer(req, { type: 'retry' });
    expect(retried.attempt).toBe(2);
    expect(retried.status).toBe('queued');
    expect(retried.error).toBeNull();
    expect(retried.artifacts).toEqual([]);
    expect(retried.jobId).toBeNull();
    expect(retried.messageKey).toBeNull();
    expect(retried.progressText).toBe('');
    expect(retried.body).toEqual(frozenBefore);
    expect(retried.body).toBe(req.body);
    expect(JSON.stringify(retried.body)).toBe(JSON.stringify(frozenBefore));
  });

  it('accept only applies to done requests with artifacts; dismiss clears accepted', () => {
    const queued = makeRequest();
    expect(guidedRequestReducer(queued, { type: 'accept' }).accepted).toBe(false);
    const doneNoArtifact = guidedRequestReducer(makeRequest(), { type: 'done' });
    expect(guidedRequestReducer(doneNoArtifact, { type: 'accept' }).accepted).toBe(false);

    const done = completeRequest('g1', 'universe', { name: 'U' });
    const accepted = guidedRequestReducer(done, { type: 'accept' });
    expect(accepted.accepted).toBe(true);
    const dismissed = guidedRequestReducer(accepted, { type: 'dismiss' });
    expect(dismissed.dismissed).toBe(true);
    expect(dismissed.accepted).toBe(false);
  });

  it('artifact-edit updates the latest artifact only for done, unaccepted requests', () => {
    const queued = makeRequest();
    const edit = artifact('universe', { name: 'Edited' });
    expect(guidedRequestReducer(queued, { type: 'artifact-edit', artifact: edit }).artifacts).toEqual(
      [],
    );
    const errorReq = guidedRequestReducer(makeRequest(), {
      type: 'error',
      error: { message: 'fail', code: 'guided' },
    });
    expect(
      guidedRequestReducer(errorReq, { type: 'artifact-edit', artifact: edit }).artifacts,
    ).toEqual([]);
    const done = completeRequest('g1', 'universe', { name: 'U' });
    const edited = guidedRequestReducer(done, { type: 'artifact-edit', artifact: edit });
    expect(edited.artifacts[0]).toEqual(edit);
    const accepted = guidedRequestReducer(edited, { type: 'accept' });
    expect(
      guidedRequestReducer(accepted, {
        type: 'artifact-edit',
        artifact: artifact('universe', { name: 'Ignored' }),
      }),
    ).toBe(accepted);
  });
});

describe('mergeAcceptedArtifacts', () => {
  it('returns null when nothing is accepted', () => {
    const reqs = [completeRequest('a', 'universe', { name: 'U' })];
    expect(mergeAcceptedArtifacts(reqs, null, 10)).toBeNull();
  });

  it('deep-merges accepted artifact objects in order into data and byKind', () => {
    const u1 = guidedRequestReducer(completeRequest('u1', 'universe', { name: 'U', meta: { a: 1, tags: ['x'] } }), {
      type: 'accept',
    });
    const u2 = guidedRequestReducer(completeRequest('u2', 'universe', { meta: { b: 2, tags: ['y'] } }), {
      type: 'accept',
    });
    const s1 = guidedRequestReducer(completeRequest('s1', 'scenario', { name: 'S', greetings: ['hi'] }), {
      type: 'accept',
    });
    const dismissed = guidedRequestReducer(
      completeRequest('u3', 'universe', { name: 'Nope' }),
      { type: 'dismiss' },
    );
    const rejected = completeRequest('u4', 'universe', { name: 'Not accepted' });

    const merged = mergeAcceptedArtifacts([u1, u2, dismissed, s1, rejected], { surface: 'universe-editor' }, 777);
    expect(merged).not.toBeNull();
    expect(merged?.mergedAt).toBe(777);
    expect(merged?.host).toEqual({ surface: 'universe-editor' });
    expect(merged?.data).toEqual({
      name: 'S',
      meta: { a: 1, b: 2, tags: ['y'] },
      greetings: ['hi'],
    });
    expect(merged?.byKind.universe).toEqual({ name: 'U', meta: { a: 1, b: 2, tags: ['y'] } });
    expect(merged?.byKind.scenario).toEqual({ name: 'S', greetings: ['hi'] });
    expect(merged?.artifacts).toHaveLength(3);
    // Inputs are not mutated.
    expect(u1.artifacts[0]).toMatchObject({
      artifact: { name: 'U', meta: { a: 1, tags: ['x'] } },
    });
  });

  it('clearAcceptedMarkers clears accepted flags without dropping requests', () => {
    const accepted = guidedRequestReducer(completeRequest('u1', 'universe', { name: 'U' }), { type: 'accept' });
    const cleared = clearAcceptedMarkers([accepted, completeRequest('u2', 'universe', { name: 'V' })]);
    expect(cleared).toHaveLength(2);
    expect(cleared.every((req) => !req.accepted)).toBe(true);
  });

  it('artifactDataAsJson returns the artifact payload object or {}', () => {
    expect(artifactDataAsJson(artifact('universe', { name: 'U' }))).toEqual({ name: 'U' });
    expect(artifactDataAsJson(artifact('universe', 'raw' as unknown as Record<string, unknown>))).toEqual({});
    expect(artifactDataAsJson(null)).toEqual({});
  });
});
