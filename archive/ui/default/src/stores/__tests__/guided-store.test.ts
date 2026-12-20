import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import { useGuidedStore } from '../guided';
import type { GuidedHostContext } from '../guided-core';

// Guided store behavior with a mocked sync facade: session request
// persistence across close, cancel, host binding resolution/apply on finish,
// stale-host detection, artifact editing, and job reopen rehydration.

interface GuidedSyncMock {
  jobs$: {
    next: (value: unknown[]) => void;
  };
  outbox$: {
    next: (value: unknown[]) => void;
  };
  live$: {
    next: (value: unknown) => void;
  };
  card: ReturnType<typeof vi.fn>;
  preview: ReturnType<typeof vi.fn>;
  cancel: ReturnType<typeof vi.fn>;
}

vi.mock('@/sync', async () => {
  const { BehaviorSubject, of } = await import('rxjs');
  const status = {
    state: 'authenticated',
    capabilities: null,
    authStatus: null,
    account: null,
    authMode: 'single',
    hasAccounts: true,
    setupAllowed: false,
    needsSetup: false,
    error: null,
    online: true,
    updatedAt: 1,
  };
  const jobs$ = new BehaviorSubject<unknown[]>([]);
  const outbox$ = new BehaviorSubject<unknown[]>([]);
  const live$ = new BehaviorSubject<unknown>(undefined);
  const mock: GuidedSyncMock = {
    jobs$,
    outbox$,
    live$,
    card: vi.fn(async (_payload: unknown, key?: string) => ({
      messageKey: key ?? 'guided:key',
      outboxSeq: 1,
    })),
    preview: vi.fn(async () => ({})),
    cancel: vi.fn(async () => ({})),
  };
  (globalThis as unknown as { __guidedSyncMock?: GuidedSyncMock }).__guidedSyncMock = mock;
  return {
    sync: {
      status$: of(status),
      observeJobs: () => jobs$.asObservable(),
      observeOutbox: () => outbox$.asObservable(),
      observeLive: () => live$.asObservable(),
      guided: {
        get: vi.fn(async () => ({})),
        preview: mock.preview,
        card: mock.card,
      },
      guidedCancel: mock.cancel,
    },
  };
});

function syncMock(): GuidedSyncMock {
  return (globalThis as unknown as { __guidedSyncMock: GuidedSyncMock }).__guidedSyncMock;
}

function makeHost(draftName: string): GuidedHostContext {
  return {
    surface: 'library:universes',
    entityKind: 'universes',
    entityId: 'u1',
    draft: { name: draftName, tags: [], data: {} },
  };
}

function guidedJob(id: string, artifact: Record<string, unknown>, state = 'done') {
  return {
    id,
    action_id: 'act:1',
    kind: 'guided',
    priority: 0,
    state,
    owner: { kind: 'guided', id: '' },
    created_at: 100,
    updated_at: 100,
    localUpdatedAt: 100,
    artifacts: [{ kind: 'guided', row: { kind: 'universe', artifact } }],
  };
}

function outboxRow(messageKey: string, jobId: string, payload?: Record<string, unknown>) {
  return {
    seq: 1,
    messageKey,
    group: 'guided:actions',
    intentKind: 'action-stream',
    state: 'inflight',
    attempts: 0,
    jobId,
    payload,
    createdAt: 100,
    updatedAt: 100,
  };
}

describe('guided store session lifecycle', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    const m = syncMock();
    m.jobs$.next([]);
    m.outbox$.next([]);
    m.live$.next(undefined);
    m.card.mockClear();
    m.preview.mockClear();
    m.cancel.mockClear();
  });

  it('keeps requests across close, clears on forceClose, and cancels active requests', async () => {
    const guided = useGuidedStore();
    expect(guided.requestCount).toBe(0);
    const result = await guided.generate('universe', 'a city');
    expect(result.ok).toBe(true);
    const id = result.value as string;
    expect(guided.requestCount).toBe(1);
    expect(guided.requestById(id)?.status).toBe('queued');
    expect(guided.requests[0]?.body.context).toBeUndefined();

    guided.closeDialog();
    expect(guided.open).toBe(false);
    expect(guided.requestCount).toBe(1);

    const cancelled = await guided.cancel(id);
    expect(cancelled.ok).toBe(true);
    expect(syncMock().cancel).toHaveBeenCalledTimes(1);

    guided.forceClose();
    expect(guided.requestCount).toBe(0);
    expect(guided.activeHost).toBeNull();
  });

  it('resolves bound host, applies finish merge once to the active binding, and clears session', async () => {
    const guided = useGuidedStore();
    const host = makeHost('Old');
    const apply = vi.fn();
    const unbind = guided.bindHost({ id: 'universe-editor', resolve: () => host, apply });
    guided.openDialog();
    expect(guided.open).toBe(true);
    expect(guided.activeHost).toEqual(host);
    expect(guided.activeBindingId).toBe('universe-editor');

    const result = await guided.generate('universe', 'a city');
    const id = result.value as string;
    const request = guided.requestById(id);
    expect(request?.hostSnapshot).toBe(guided.hostSummary);

    syncMock().outbox$.next([outboxRow(request?.messageKey ?? '', 'job:1')]);
    await nextTick();
    syncMock().jobs$.next([guidedJob('job:1', { name: 'Ember' })]);
    await nextTick();
    expect(guided.requestById(id)?.status).toBe('done');
    expect(guided.requestById(id)?.artifacts[0]).toEqual({
      kind: 'universe',
      artifact: { name: 'Ember' },
    });

    const okEdit = guided.updateArtifact(id, { name: 'Ember Edited' });
    expect(okEdit).toBe(true);
    expect(guided.requestById(id)?.artifacts[0]).toEqual({
      kind: 'universe',
      artifact: { name: 'Ember Edited' },
    });

    expect(guided.accept(id)).toBe(true);
    expect(guided.updateArtifact(id, { name: 'Nope' })).toBe(false);
    const merged = guided.finishMerge();
    expect(apply).toHaveBeenCalledTimes(1);
    const applied = apply.mock.calls[0]?.[0] as { artifacts: unknown[]; host: unknown };
    expect(applied.artifacts[0]).toEqual({
      kind: 'universe',
      artifact: { name: 'Ember Edited' },
    });
    expect(applied.host).toEqual(host);
    expect(merged).not.toBeNull();
    expect(guided.open).toBe(false);
    expect(guided.requestCount).toBe(0);
    expect(guided.activeHost).toBeNull();
    unbind();
  });

  it('marks host stale when the bound draft changed after requests were created', async () => {
    const guided = useGuidedStore();
    let current = makeHost('Original');
    guided.bindHost({ id: 'universe-editor', resolve: () => current });
    guided.openDialog();
    await guided.generate('universe', 'a city');
    expect(guided.staleHost).toBe(false);

    guided.closeDialog();
    current = makeHost('Changed');
    guided.openDialog();
    expect(guided.activeHost?.draft?.name).toBe('Changed');
    expect(guided.staleHost).toBe(true);
  });

  it('clears stale activeHost when reopening without a bound host', async () => {
    const guided = useGuidedStore();
    guided.openDialog(makeHost('Old'));
    expect(guided.activeHost).not.toBeNull();
    guided.closeDialog();
    guided.openDialog();
    expect(guided.activeHost).toBeNull();
  });

  it('reopens a guided job notification by recovering its artifact and frozen body', async () => {
    const guided = useGuidedStore();
    const host = makeHost('Host');
    guided.bindHost({ id: 'universe-editor', resolve: () => host });
    const payload = { kind: 'universe', brief: 'Open a city' };
    syncMock().outbox$.next([outboxRow('guided:job:1', 'job:1', payload)]);
    syncMock().jobs$.next([guidedJob('job:1', { name: 'Recovered' })]);
    await nextTick();

    guided.openJob('job:1');
    expect(guided.open).toBe(true);
    expect(guided.requestCount).toBe(1);
    const request = guided.requests[0];
    expect(request?.jobId).toBe('job:1');
    expect(request?.status).toBe('done');
    expect(request?.brief).toBe('Open a city');
    expect(request?.hasFrozenBody).toBe(true);
    expect(request?.artifacts[0]).toEqual({ kind: 'universe', artifact: { name: 'Recovered' } });
    expect(guided.staleHost).toBe(false);

    // Second open reuses the recovered request rather than duplicating it.
    guided.closeDialog();
    guided.openJob('job:1');
    expect(guided.requestCount).toBe(1);
  });

  it('recovers a job without an outbox payload as a non-retryable error', async () => {
    const guided = useGuidedStore();
    syncMock().jobs$.next([
      { ...guidedJob('job:2', { name: 'Broken' }, 'error'), error: 'upstream failed', code: 'upstream' },
    ]);
    await nextTick();
    guided.openJob('job:2');
    const request = guided.requests[0];
    expect(request?.status).toBe('error');
    expect(request?.hasFrozenBody).toBe(false);
    expect(request?.error?.code).toBe('upstream');
  });
});
