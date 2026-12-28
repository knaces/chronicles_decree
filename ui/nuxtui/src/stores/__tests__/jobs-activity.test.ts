import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import type { JobDoc, RecordDoc } from '@/sync';
import type { ActionOwner, ActionResponse } from '@/contracts/wire.generated';

const mocks = vi.hoisted(() => ({
  jobs$: null as null | { next: (value: JobDoc[]) => void },
  records$: null as null | { next: (value: RecordDoc<ActionResponse[]>[]) => void },
  stopChat: vi.fn(),
  guidedCancel: vi.fn(),
  submitAction: vi.fn(),
}));

vi.mock('@/sync', async () => {
  const { BOOTING_SYNC_STATUS } = await import('@/sync/worker-rpc');
  const { BehaviorSubject } = await import('rxjs');
  const jobs$ = new BehaviorSubject<JobDoc[]>([]);
  const records$ = new BehaviorSubject<RecordDoc<ActionResponse[]>[]>([]);
  mocks.jobs$ = jobs$;
  mocks.records$ = records$;
  const sync = {
    observeJobs: () => jobs$.asObservable(),
    observeRecords: (kind: string) => {
      if (kind === 'chat_actions') return records$.asObservable();
      return new BehaviorSubject([]).asObservable();
    },
    observeUiState: () => new BehaviorSubject([]).asObservable(),
    observeOutbox: () => new BehaviorSubject([]).asObservable(),
    observeUiStateHydrated: () => new BehaviorSubject(true).asObservable(),
    stopChat: mocks.stopChat,
    guidedCancel: mocks.guidedCancel,
    submitAction: mocks.submitAction,
  };
  return { BOOTING_SYNC_STATUS, sync };
});

import { useJobsStore } from '../jobs';
import { toQueuedActionRow } from '../jobs-core';
import type { ActivityActiveItem, ActivityActionItem } from '../jobs-core';
import { DEDUPE_CAP } from '@/shared/dedupe';

let seq = 0;
function makeJob(
  overrides: Partial<JobDoc> & { id: string; state: JobDoc['state'] },
): JobDoc {
  seq += 1;
  const { id, ...rest } = overrides;
  const owner: ActionOwner = overrides.owner ?? { kind: 'chat', id: 'c1' };
  return {
    action_id: `act:${id}`,
    kind: 'reply',
    priority: 0,
    owner,
    chat_id: 'c1',
    created_at: seq,
    updated_at: seq,
    chatId: 'c1',
    localUpdatedAt: seq,
    ...rest,
    id,
  } as JobDoc;
}

function makeAction(overrides: Partial<ActionResponse> & { id: string }): ActionResponse {
  seq += 1;
  const { id, ...rest } = overrides;
  const owner: ActionOwner = overrides.owner ?? { kind: 'chat', id: 'c1' };
  return {
    owner,
    type: 'send',
    payload: {},
    state: 'queued',
    seq,
    job_id: '',
    created_at: seq,
    updated_at: seq,
    revision: 1,
    ...rest,
    id,
  };
}

function actionItem(recordId: string, action: ActionResponse): ActivityActionItem {
  const row = toQueuedActionRow(recordId, action);
  return {
    source: 'action',
    key: `action:${row.chatId ?? ''}:${row.id}`,
    id: row.id,
    action: row,
    kind: row.kind,
    owner: row.owner,
    chatId: row.chatId,
    state: row.state,
    phase: null,
    priority: 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  mocks.stopChat.mockReset();
  mocks.guidedCancel.mockReset();
  mocks.submitAction.mockReset();
  mocks.stopChat.mockResolvedValue({ messageKey: 'mk-cancel' });
  mocks.guidedCancel.mockResolvedValue({ messageKey: 'mk-guided-cancel' });
  mocks.submitAction.mockResolvedValue({ messageKey: 'mk-entity-cancel' });
  mocks.jobs$?.next([]);
  mocks.records$?.next([]);
});

describe('jobs store Activity active list', () => {
  it('merges running/queued jobs with unshadowed queued actions and counts them active', async () => {
    const jobs = useJobsStore();
    const running = makeJob({
      id: 'run-1',
      state: 'running',
      kind: 'reply',
      created_at: 10,
      priority: 1,
      action_id: 'act:run-1',
    });
    const queuedJob = makeJob({
      id: 'qj-1',
      state: 'queued',
      kind: 'image',
      created_at: 5,
      priority: 2,
      action_id: 'a-shadow-action',
    });
    mocks.jobs$?.next([queuedJob, running]);
    mocks.records$?.next([
      {
        kind: 'chat_actions',
        id: 'c1',
        updatedAt: 1,
        data: [
          makeAction({
            id: 'a-shadow-job',
            type: 'image',
            state: 'running',
            job_id: 'qj-1',
            created_at: 1,
          }),
          makeAction({
            id: 'a-shadow-action',
            type: 'send',
            state: 'running',
            job_id: 'j-other',
            created_at: 2,
          }),
          makeAction({
            id: 'a-q',
            type: 'send',
            state: 'queued',
            created_at: 20,
            seq: 2,
          }),
          makeAction({
            id: 'a-terminal',
            type: 'send',
            state: 'done',
            created_at: 3,
          }),
        ],
      },
    ]);
    await nextTick();

    // The running action whose id matches a live job's action_id is shadowed.
    expect(jobs.queuedActions.map((row) => row.id)).toEqual([
      'a-shadow-job',
      'a-shadow-action',
      'a-q',
    ]);
    expect(jobs.activeItems.map((item) => `${item.source}:${item.id}`)).toEqual([
      'job:run-1',
      'job:qj-1',
      'action:a-q',
    ]);
    expect(jobs.activeCount).toBe(3);

    // Shadowed action id also excluded when matching job.action_id.
    mocks.jobs$?.next([
      makeJob({ id: 'j-img', state: 'running', kind: 'image', action_id: 'a-shadow-action' }),
    ]);
    await nextTick();
    expect(jobs.activeItems.map((item) => `${item.source}:${item.id}`)).toEqual([
      'job:j-img',
      'action:a-shadow-job',
      'action:a-q',
    ]);
  });

  it('updates activeCount to zero when jobs and queued actions clear', async () => {
    const jobs = useJobsStore();
    expect(jobs.activeItems).toEqual([]);
    expect(jobs.activeCount).toBe(0);
    mocks.jobs$?.next([makeJob({ id: 'j1', state: 'running' })]);
    await nextTick();
    expect(jobs.activeCount).toBe(1);
    mocks.jobs$?.next([]);
    await nextTick();
    expect(jobs.activeCount).toBe(0);
  });
});

describe('jobs store cancelActivityItem routing', () => {
  it('routes chat jobs and chat actions through stopChat in the cancel group', async () => {
    const jobs = useJobsStore();
    mocks.jobs$?.next([makeJob({ id: 'j-img', state: 'running', kind: 'image' })]);
    await nextTick();
    const jobItem = jobs.activeItems[0] as ActivityActiveItem;
    await expect(jobs.cancelActivityItem(jobItem)).resolves.toEqual({ ok: true });
    expect(mocks.stopChat).toHaveBeenCalledWith('c1', { group: 'chat:c1:cancel', actionId: 'act:j-img' });

    mocks.stopChat.mockClear();
    const item = actionItem('c1', makeAction({ id: 'a-q', type: 'send', state: 'queued' }));
    await expect(jobs.cancelActivityItem(item)).resolves.toEqual({ ok: true });
    expect(mocks.stopChat).toHaveBeenCalledWith('c1', { group: 'chat:c1:cancel', actionId: 'a-q' });
    expect(mocks.guidedCancel).not.toHaveBeenCalled();
  });

  it('routes guided jobs/actions to guidedCancel and entity owners to submitAction', async () => {
    const jobs = useJobsStore();

    const guidedJob = makeJob({
      id: 'j-guided',
      state: 'running',
      kind: 'guided',
      owner: { kind: 'guided', id: '' },
      chat_id: undefined,
      chatId: null,
    });
    mocks.jobs$?.next([guidedJob]);
    await nextTick();
    await expect(jobs.cancelActivityItem(jobs.activeItems[0]!)).resolves.toEqual({ ok: true });
    expect(mocks.guidedCancel).toHaveBeenCalledWith({ group: 'guided:cancel', actionId: 'act:j-guided' });

    mocks.guidedCancel.mockClear();
    const guidedAction = actionItem(
      '',
      makeAction({ id: 'a-card', type: 'card', owner: { kind: 'guided', id: '' } }),
    );
    await expect(jobs.cancelActivityItem(guidedAction)).resolves.toEqual({ ok: true });
    expect(mocks.guidedCancel).toHaveBeenCalledWith({ group: 'guided:cancel', actionId: 'a-card' });

    mocks.submitAction.mockClear();
    const universeJob = makeJob({
      id: 'j-universe',
      state: 'running',
      kind: 'entity_image',
      owner: { kind: 'universe', id: 'u1' },
      chat_id: undefined,
      chatId: null,
    });
    mocks.jobs$?.next([universeJob]);
    await nextTick();
    await expect(jobs.cancelActivityItem(jobs.activeItems[0]!)).resolves.toEqual({ ok: true });
    expect(mocks.submitAction).toHaveBeenCalledWith(
      'universes.actions.submit',
      { id: 'u1' },
      { type: 'cancel', payload: { action_id: 'act:j-universe' } },
    );

    mocks.submitAction.mockClear();
    const characterAction = actionItem(
      '',
      makeAction({
        id: 'a-char',
        type: 'image.generate',
        owner: { kind: 'character', id: 'ch1' },
      }),
    );
    await expect(jobs.cancelActivityItem(characterAction)).resolves.toEqual({ ok: true });
    expect(mocks.submitAction).toHaveBeenCalledWith(
      'characters.actions.submit',
      { id: 'ch1' },
      { type: 'cancel', payload: { action_id: 'a-char' } },
    );
    expect(mocks.stopChat).not.toHaveBeenCalled();
  });

  it('returns a reason for ownerless items and records routed errors on lastError', async () => {
    const jobs = useJobsStore();
    const orphanJob = makeJob({
      id: 'j-orphan',
      state: 'running',
      kind: 'custom',
      owner: { kind: 'system', id: 'sys' },
      chat_id: undefined,
      chatId: null,
    });
    mocks.jobs$?.next([orphanJob]);
    await nextTick();
    await expect(jobs.cancelActivityItem(jobs.activeItems[0]!)).resolves.toEqual({
      ok: false,
      reason: 'This job cannot be cancelled from the UI',
    });

    const orphanAction = actionItem(
      '',
      makeAction({ id: 'a-orphan', type: 'custom', owner: { kind: 'system', id: 'sys' } }),
    );
    await expect(jobs.cancelActivityItem(orphanAction)).resolves.toEqual({
      ok: false,
      reason: 'This action cannot be cancelled from the UI',
    });

    mocks.stopChat.mockRejectedValueOnce({ status: 500, code: 'internal', message: 'boom' });
    const chatItem = actionItem('c1', makeAction({ id: 'a-fail', type: 'send' }));
    const failed = await jobs.cancelActivityItem(chatItem);
    expect(failed).toEqual({
      ok: false,
      error: { status: 500, code: 'internal', message: 'boom' },
    });
    expect(jobs.lastError).toEqual({ status: 500, code: 'internal', message: 'boom' });

    await expect(jobs.cancelActivityItem(chatItem)).resolves.toEqual({ ok: true });
    expect(jobs.lastError).toBeNull();
  });
});

describe('jobs store terminal toast gate', () => {
  it('uses the session acknowledged set with visibility context', () => {
    const jobs = useJobsStore();
    const done = makeJob({
      id: 'd1',
      state: 'done',
      kind: 'reply',
      chat_id: 'c1',
      chatId: 'c1',
    });
    const base = {
      activityVisible: false,
      mediaVisible: false,
      chatVisibleIds: [] as string[],
    };
    expect(jobs.shouldToastTerminal(done, base)).toBe(true);
    const automatic = { ...done, artifacts: [{ kind: 'image', row: { reply_row_id: 'r1' } }] } as unknown as typeof done;
    expect(jobs.shouldToastTerminal(automatic, base)).toBe(false);
    expect(jobs.shouldToastTerminal(done, { ...base, chatVisibleIds: ['c1'] })).toBe(false);
    expect(jobs.shouldToastTerminal(done, { ...base, activityVisible: true })).toBe(false);

    jobs.consumeTerminal('d1');
    expect(jobs.shouldToastTerminal(done, base)).toBe(false);

    const image = makeJob({
      id: 'i1',
      state: 'done',
      kind: 'image',
      chat_id: 'c1',
      chatId: 'c1',
    });
    expect(jobs.shouldToastTerminal(image, base)).toBe(true);
    expect(jobs.shouldToastTerminal(image, { ...base, mediaVisible: true })).toBe(false);

    const running = makeJob({ id: 'r1', state: 'running', kind: 'reply' });
    expect(jobs.shouldToastTerminal(running, base)).toBe(false);
  });
});

describe('jobs store terminal dedupe ownership and pruning', () => {
  it('claims each terminal id once, drains queue duplicates, and ignores empty ids', () => {
    const jobs = useJobsStore();
    expect(jobs.consumeTerminal('')).toBe(false);
    expect(jobs.consumeTerminal('x1')).toBe(true);
    expect(jobs.consumeTerminal('x1')).toBe(false);
    expect(jobs.acknowledgedIds.has('x1')).toBe(true);
  });

  it('prunes acknowledged/cleared ids and queued toasts on job disappearance', async () => {
    const jobs = useJobsStore();
    const done = makeJob({ id: 'p1', state: 'done', kind: 'reply', chat_id: 'c1', chatId: 'c1' });
    mocks.jobs$?.next([done]);
    await nextTick();
    jobs.clearCompleted('c2');
    expect(jobs.completedIn('c1').map((job) => job.id)).toEqual(['p1']);
    expect(jobs.completedIn('c2')).toEqual([]);
    jobs.clearCompleted(null);
    expect(jobs.completedIn(null)).toEqual([]);
    jobs.consumeTerminal('p1');
    expect(jobs.clearedCompletedIds.has('p1')).toBe(true);
    expect(jobs.acknowledgedIds.has('p1')).toBe(true);

    mocks.jobs$?.next([]);
    await nextTick();
    expect(jobs.clearedCompletedIds.has('p1')).toBe(false);
    expect(jobs.acknowledgedIds.has('p1')).toBe(false);
    expect(jobs.recentTerminals.some((entry) => entry.id === 'p1')).toBe(false);
  });

  it('keeps acknowledged ids bounded with LRU eviction', () => {
    const jobs = useJobsStore();
    for (let index = 0; index < DEDUPE_CAP + 2; index += 1) {
      jobs.consumeTerminal(`cap-${index}`);
    }
    expect(jobs.acknowledgedIds.size).toBe(DEDUPE_CAP);
    expect(jobs.acknowledgedIds.has('cap-0')).toBe(false);
    expect(jobs.acknowledgedIds.has(`cap-${DEDUPE_CAP + 1}`)).toBe(true);
  });
});
