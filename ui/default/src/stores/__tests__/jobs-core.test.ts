import { describe, expect, it } from 'vitest';
import type { JobDoc } from '@/sync';
import type { ActionOwner } from '../../contracts/wire.generated';
import {
  dockWorstStatus,
  groupNotifications,
  isTerminalTransition,
  jobLocation,
  selectActiveJobs,
  selectCompletedJobs,
  selectDockJobs,
  selectQueuedJobs,
  shouldToast,
  toastDurationMs,
} from '../jobs-core';
import type { ToastContext } from '../jobs-core';

let seq = 0;
function makeJob(
  overrides: Partial<JobDoc> & { id: string; state: JobDoc['state'] },
): JobDoc {
  seq += 1;
  const owner: ActionOwner = overrides.owner ?? { kind: 'chat', id: 'chat:1' };
  return {
    action_id: `act:${overrides.id}`,
    kind: 'reply',
    owner,
    priority: 0,
    chat_id: 'chat:1',
    created_at: seq,
    updated_at: seq,
    chatId: 'chat:1',
    localUpdatedAt: seq,
    ...overrides,
  } as JobDoc;
}

const ctx = (overrides: Partial<ToastContext> = {}): ToastContext => ({
  dockExpanded: false,
  dockJobIds: [],
  acknowledgedIds: new Set(),
  suppressedIds: new Set(),
  ...overrides,
});

describe('job selectors', () => {
  const running = makeJob({ id: 'running', state: 'running' });
  const queued1 = makeJob({ id: 'q1', state: 'queued' });
  const queued2 = makeJob({ id: 'q2', state: 'queued' });
  const done1 = makeJob({
    id: 'done1',
    state: 'done',
    kind: 'image',
    finished_at: 1_000,
  });
  const done2 = makeJob({
    id: 'done2',
    state: 'done',
    finished_at: 5_000,
  });
  const error1 = makeJob({
    id: 'error1',
    state: 'error',
    finished_at: 3_000,
  });
  const jobs = [queued2, done1, running, error1, queued1, done2];

  it('active jobs: running first, queued by priority then created_at', () => {
    expect(selectActiveJobs(jobs).map((job) => job.id)).toEqual(['running', 'q1', 'q2']);
  });

  it('queued jobs sorted by priority then created_at', () => {
    expect(selectQueuedJobs(jobs).map((job) => job.id)).toEqual(['q1', 'q2']);
  });

  it('queued jobs honor higher priority first', () => {
    const low = makeJob({ id: 'low', state: 'queued', priority: 0 });
    const high = makeJob({ id: 'high', state: 'queued', priority: 5 });
    expect(selectQueuedJobs([low, high]).map((job) => job.id)).toEqual(['high', 'low']);
  });

  it('completed newest first and capped', () => {
    expect(selectCompletedJobs(jobs).map((job) => job.id)).toEqual(['done2', 'error1', 'done1']);
    expect(selectCompletedJobs(jobs, 2).map((job) => job.id)).toEqual(['done2', 'error1']);
  });

  it('dock order active first then recent terminal, max 3, exclusions respected', () => {
    expect(selectDockJobs(jobs).map((job) => job.id)).toEqual(['running', 'q1', 'q2']);
    const withoutQueued = selectDockJobs(jobs, { excludeIds: new Set(['q1', 'q2']) });
    expect(withoutQueued.map((job) => job.id)).toEqual(['running', 'done2', 'error1']);
    expect(selectDockJobs(jobs, { excludeIds: new Set(['q1', 'q2']), cap: 2 }).map((job) => job.id)).toEqual([
      'running',
      'done2',
    ]);
  });

  it('worst dock status severity', () => {
    expect(dockWorstStatus([])).toBe('idle');
    expect(dockWorstStatus([done1, queued1])).toBe('queued');
    expect(dockWorstStatus([queued1, running])).toBe('running');
    expect(dockWorstStatus([running, error1])).toBe('error');
    expect(dockWorstStatus([done1, error1])).toBe('error');
  });

  it('notification grouping filters by category and hides cleared/dismissed', () => {
    const groups = groupNotifications(jobs, {
      filter: 'all',
      clearedIds: new Set(['done1']),
      dismissedIds: new Set(['q2']),
    });
    expect(groups.active.map((job) => job.id)).toEqual(['running', 'q1']);
    expect(groups.completed.map((job) => job.id)).toEqual(['done2', 'error1']);

    const chats = groupNotifications(jobs, { filter: 'chat' });
    expect(chats.active.map((job) => job.id)).toEqual(['running', 'q1', 'q2']);
    expect(chats.completed.map((job) => job.id)).toEqual(['done2', 'error1']);

    const images = groupNotifications(jobs, { filter: 'images' });
    expect(images.active).toEqual([]);
    expect(images.completed.map((job) => job.id)).toEqual(['done1']);
  });

  it('detects live -> terminal transitions only', () => {
    expect(isTerminalTransition('running', done1)).toBe(true);
    expect(isTerminalTransition('queued', error1)).toBe(true);
    expect(isTerminalTransition(undefined, done1)).toBe(false);
    expect(isTerminalTransition('done', done1)).toBe(false);
    expect(isTerminalTransition('running', running)).toBe(false);
  });
});

describe('toast gating', () => {
  const done = makeJob({ id: 'done', state: 'done' });
  const error = makeJob({ id: 'error', state: 'error' });
  const cancelled = makeJob({ id: 'cancelled', state: 'cancelled' });
  const running = makeJob({ id: 'running', state: 'running' });

  it('only terminal jobs toast; durations 5s done/cancelled, persistent error', () => {
    expect(shouldToast(running, ctx())).toBe(false);
    expect(shouldToast(done, ctx())).toBe(true);
    expect(toastDurationMs(done)).toBe(5000);
    expect(toastDurationMs(error)).toBeNull();
    expect(toastDurationMs(cancelled)).toBe(5000);
  });

  it('suppressed while its card is visible in an expanded dock', () => {
    expect(shouldToast(error, ctx({ dockExpanded: true, dockJobIds: ['error'] }))).toBe(false);
    expect(shouldToast(error, ctx({ dockExpanded: true, dockJobIds: ['other'] }))).toBe(true);
  });

  it('cancelled toasts only when dock is collapsed', () => {
    expect(shouldToast(cancelled, ctx({ dockExpanded: true }))).toBe(false);
    expect(shouldToast(cancelled, ctx({ dockExpanded: false }))).toBe(true);
  });

  it('acked or suppressed ids never toast', () => {
    expect(shouldToast(done, ctx({ acknowledgedIds: new Set(['done']) }))).toBe(false);
    expect(shouldToast(done, ctx({ suppressedIds: new Set(['done']) }))).toBe(false);
  });
});

describe('job location', () => {
  it('routes chat, guided, and entity jobs by owner {kind,id}', () => {
    expect(jobLocation(makeJob({ id: 'j1', state: 'running', chatId: 'c1', turn_id: 't1' }))).toEqual({
      kind: 'chat',
      chatId: 'c1',
      turnId: 't1',
      imageId: null,
    });
    expect(
      jobLocation(
        makeJob({
          id: 'j2',
          state: 'running',
          kind: 'guided',
          owner: { kind: 'guided', id: '' },
          chatId: null,
          chat_id: undefined,
        }),
      ),
    ).toEqual({ kind: 'guided' });
    expect(
      jobLocation(
        makeJob({
          id: 'j3',
          state: 'running',
          kind: 'entity_image',
          owner: { kind: 'universe', id: 'u1' },
          chatId: null,
          chat_id: undefined,
        }),
      ),
    ).toEqual({ kind: 'entity', entityKind: 'universe', entityId: 'u1' });
    expect(
      jobLocation(
        makeJob({
          id: 'j4',
          state: 'running',
          kind: 'entity_image',
          owner: { kind: 'character', id: 'ch1' },
          chatId: null,
          chat_id: undefined,
        }),
      ),
    ).toEqual({ kind: 'entity', entityKind: 'character', entityId: 'ch1' });
  });
});
