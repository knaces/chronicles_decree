import { describe, expect, it } from 'vitest';
import type { JobLocation } from '@/stores';
import {
  attemptErrorLines,
  attemptLabel,
  canDismissJob,
  canOpenTarget,
  canRegenerateImageJob,
  canStopJob,
  dockPillLabel,
  formatElapsed,
  jobElapsedMs,
  jobOpenTarget,
  jobStateSeverity,
  jobTitle,
  jobToastContent,
  retryLabel,
  retryRemainingMs,
  selectQueuePanelJobs,
} from '../job-helpers';
import type { JobLike } from '../job-helpers';

let seq = 0;
function makeJob(overrides: Partial<JobLike> & { id?: string; state?: string } = {}): JobLike {
  seq += 1;
  return {
    id: `job-${seq}`,
    kind: 'reply',
    state: 'running',
    owner: { kind: 'chat', id: 'c1' },
    priority: 0,
    created_at: 1_000,
    updated_at: 1_000,
    localUpdatedAt: 1_000,
    ...overrides,
  };
}

describe('job display labels', () => {
  it('builds title from kind and chat/owner', () => {
    expect(jobTitle(makeJob({ kind: 'image', chat_id: 'c1' }))).toBe('Image: chat c1');
    expect(jobTitle(makeJob({ kind: 'reply', chat_id: 'c1' }))).toBe('Reply: chat c1');
    expect(jobTitle(makeJob({ kind: 'guided', owner: { kind: 'guided', id: 'g1' } }))).toBe(
      'Guided: guided g1',
    );
    expect(
      jobTitle(makeJob({ kind: 'tts', owner: { kind: 'character', id: 'ch1' } })),
    ).toBe('Speech: character ch1');
    expect(jobTitle(makeJob({ kind: 'reply', owner: null }))).toBe('Reply');
  });

  it('maps state severity without relying on color alone', () => {
    expect(jobStateSeverity('running')).toBe('info');
    expect(jobStateSeverity('queued')).toBe('info');
    expect(jobStateSeverity('done')).toBe('success');
    expect(jobStateSeverity('cancelled')).toBe('warn');
    expect(jobStateSeverity('error')).toBe('danger');
    expect(jobStateSeverity('idle')).toBe('secondary');
  });

  it('shows retry attempts only above 1 and formats attempt errors', () => {
    expect(attemptLabel({ retry_attempt: 1 })).toBeNull();
    expect(attemptLabel({})).toBeNull();
    expect(attemptLabel({ retry_attempt: 2 })).toBe('Attempt 2');
    expect(attemptLabel({ retry_attempt: 3 })).toBe('Attempt 3');
    expect(
      attemptErrorLines({
        attempt_errors: [
          { stage: 'reply', code: 'upstream', message: 'timed out' },
          { stage: 'primary' },
        ],
      }),
    ).toEqual(['reply (upstream): timed out', 'primary: attempt failed']);
  });
});

describe('elapsed and retry math', () => {
  it('formats elapsed durations', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(5_000)).toBe('0:05');
    expect(formatElapsed(65_000)).toBe('1:05');
    expect(formatElapsed(3_725_000)).toBe('1:02:05');
    expect(formatElapsed(-100)).toBe('0:00');
  });

  it('ticks live elapsed and freezes terminal elapsed from numeric ms fields', () => {
    const started = Date.parse('2026-01-01T00:00:00.000Z');
    const live = makeJob({ state: 'running', started_at: started, created_at: started });
    expect(jobElapsedMs(live, started + 12_000)).toBe(12_000);

    const done = makeJob({
      state: 'done',
      started_at: started,
      finished_at: started + 7_000,
      created_at: started,
      updated_at: started + 7_000,
    });
    expect(jobElapsedMs(done, started + 99_000)).toBe(7_000);
  });

  it('computes retry countdown from retry_after seconds and local mirror time', () => {
    const base = 1_000_000;
    const throttled = makeJob({
      state: 'running',
      throttled: true,
      retry_after: 10,
      localUpdatedAt: base,
    });
    expect(retryRemainingMs(throttled, base + 4_000)).toBe(6_000);
    expect(retryRemainingMs(throttled, base + 20_000)).toBe(0);
    expect(retryLabel(throttled, base + 4_000)).toBe('Retry in 6s');
    expect(retryLabel(throttled, base + 20_000)).toBe('Retrying...');
    expect(retryLabel(makeJob({ state: 'running' }), base)).toBeNull();
  });
});

describe('job actions and targets', () => {
  it('offers stop only for live cancelable jobs and dismiss/regenerate only for terminal jobs', () => {
    const running = makeJob({ state: 'running', kind: 'image', image_id: 'img1', chat_id: 'c1' });
    const doneImage = makeJob({ state: 'done', kind: 'image', image_id: 'img1', chat_id: 'c1' });
    const doneNoImage = makeJob({ state: 'done', kind: 'image', chat_id: 'c1' });
    const entityImage = makeJob({
      state: 'error',
      kind: 'entity_image',
      image_id: 'img2',
      owner: { kind: 'character', id: 'ch1' },
    });
    const universeJob = makeJob({
      state: 'running',
      kind: 'entity_image',
      owner: { kind: 'universe', id: 'u1' },
    });
    const guidedJob = makeJob({
      state: 'queued',
      kind: 'guided',
      owner: { kind: 'guided', id: 'g1' },
    });
    const characterJob = makeJob({
      state: 'running',
      kind: 'entity_image',
      owner: { kind: 'character', id: 'ch1' },
    });

    expect(canStopJob(running)).toBe(true);
    expect(canStopJob(doneImage)).toBe(false);
    expect(canStopJob(universeJob)).toBe(false);
    expect(canStopJob(guidedJob)).toBe(true);
    expect(canStopJob(characterJob)).toBe(true);
    expect(canDismissJob(doneImage)).toBe(true);
    expect(canDismissJob(running)).toBe(false);
    expect(canRegenerateImageJob(running)).toBe(false);
    expect(canRegenerateImageJob(doneImage)).toBe(true);
    expect(canRegenerateImageJob(doneNoImage)).toBe(false);
    expect(canRegenerateImageJob(entityImage)).toBe(false);
  });

  it('maps job locations to routes and guided intent', () => {
    const chatLoc: JobLocation = {
      kind: 'chat',
      chatId: 'c1',
      turnId: 'r7',
      imageId: 'img1',
    };
    expect(jobOpenTarget(chatLoc)).toEqual({
      type: 'route',
      path: '/chat/c1',
      query: { turn: 'r7', image: 'img1' },
    });
    expect(jobOpenTarget({ kind: 'guided' })).toEqual({ type: 'guided' });
    expect(
      jobOpenTarget({ kind: 'entity', entityKind: 'universe', entityId: 'u1' }),
    ).toEqual({ type: 'route', path: '/library/universes', query: { id: 'u1' } });
    expect(jobOpenTarget(null)).toEqual({ type: 'none' });
    expect(canOpenTarget({ type: 'none' })).toBe(false);
    expect(canOpenTarget({ type: 'guided' })).toBe(true);
  });
});

describe('toasts, dock pill, and queue panel selection', () => {
  it('builds terminal toast content and never fake-percentages', () => {
    const done = jobToastContent(makeJob({ state: 'done', kind: 'image', chat_id: 'c1' }));
    expect(done.severity).toBe('success');
    expect(done.summary).toBe('Image complete');
    expect(done.detail).toBe('Image: chat c1');

    const error = jobToastContent(
      makeJob({
        state: 'error',
        kind: 'reply',
        chat_id: 'c1',
        error: 'upstream down',
        code: 'upstream',
        request_id: 'req-1',
      }),
    );
    expect(error.severity).toBe('error');
    expect(error.summary).toBe('Reply failed');
    expect(error.detail).toContain('upstream down');
    expect(error.detail).toContain('[upstream]');
    expect(error.detail).toContain('request req-1');

    const cancelled = jobToastContent(makeJob({ state: 'cancelled', kind: 'continue' }));
    expect(cancelled.severity).toBe('info');
    expect(cancelled.summary).toBe('Continue cancelled');
  });

  it('formats collapsed dock pill with count, worst status, and overflow', () => {
    expect(dockPillLabel({ count: 0, worst: 'idle' })).toBe('0 jobs');
    expect(dockPillLabel({ count: 1, worst: 'running' })).toBe('1 job, running');
    expect(dockPillLabel({ count: 3, worst: 'error', overflowCount: 4 })).toBe(
      '3 jobs, error, +4 more',
    );
  });

  it('selects queued and throttled active jobs in server active order', () => {
    const queuedLow = makeJob({ id: 'q-low', state: 'queued', priority: 1, created_at: 200 });
    const queuedHigh = makeJob({ id: 'q-high', state: 'queued', priority: 2, created_at: 100 });
    const throttled = makeJob({
      id: 't1',
      state: 'running',
      throttled: true,
      retry_after: 5,
      created_at: 300,
    });
    const retryAfter = makeJob({
      id: 't2',
      state: 'running',
      retry_after: 2,
      created_at: 100,
    });
    const running = makeJob({ id: 'r1', state: 'running', created_at: 50 });
    const done = makeJob({ id: 'd1', state: 'done', throttled: true });

    expect(
      selectQueuePanelJobs([
        queuedLow,
        running,
        queuedHigh,
        throttled,
        done,
        retryAfter,
      ]).map((job) => job.id),
    ).toEqual(['t2', 't1', 'q-high', 'q-low']);
  });
});
