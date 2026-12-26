import { describe, expect, it } from 'vitest';
import { joinContinuation } from '@/shared/turns';
import { applyStreamEvent, createLiveState, liveDocToState, liveStateToDoc } from '../streams';
import type { StreamEvent } from '../streams';

const start = {
  event: 'start',
  job_id: 'j1',
  action_id: 'a1',
  operation: 'continue',
  stages: [{ stage: 'main', kind: 'continue', role: 'assistant', position: 10 }],
  extend_row_id: 'r1',
} as unknown as StreamEvent;

const run = (events: StreamEvent[]) =>
  events.reduce(
    (state, event) => applyStreamEvent(state, event).state,
    createLiveState({ jobId: 'j1', chatId: 'c1' }),
  );

describe('continue stream state', () => {
  it('keeps the extended row id through the live document', () => {
    const state = run([start]);
    expect(state.extendRowId).toBe('r1');
    expect(liveDocToState(liveStateToDoc(state)).extendRowId).toBe('r1');
  });

  it('keeps the row that gets a new version the same way', () => {
    const state = run([{ ...start, extend_row_id: undefined, rewrite_row_id: 'p1' } as unknown as StreamEvent]);
    expect(liveDocToState(liveStateToDoc(state)).rewriteRowId).toBe('p1');
    const snapshot = { event: 'snapshot', job_id: 'j1', state: 'running', last_seq: 3, stages: [], rewrite_row_id: 'p2' };
    expect(run([snapshot as unknown as StreamEvent]).rewriteRowId).toBe('p2');
  });

  it('takes the extended row id from a snapshot, and drops it when absent', () => {
    const snapshot = { event: 'snapshot', job_id: 'j1', state: 'running', last_seq: 3, stages: [] };
    const extended = run([{ ...snapshot, extend_row_id: 'r1' } as unknown as StreamEvent]);
    expect(extended.extendRowId).toBe('r1');
    const plain = applyStreamEvent(extended, snapshot as unknown as StreamEvent).state;
    expect(plain.extendRowId).toBeUndefined();
  });

  it.each([
    { event: 'delta', stage: 'main', sequence: 1, text: 'x' },
    { event: 'reasoning', stage: 'main', sequence: 1, text: 'x' },
    { event: 'commit', rows: [] },
    { event: 'artifact', kind: 'guided', row: { kind: 'x', artifact: null } },
  ])('ends the retry notice when $event output arrives', (output) => {
    const throttled = { event: 'throttled', attempt: 1, retry_after: 2, network: false };
    const state = run([start, throttled as unknown as StreamEvent]);
    expect(state.throttled).toBeDefined();
    expect(applyStreamEvent(state, output as unknown as StreamEvent).state.throttled).toBeUndefined();
  });

  it('joins a continuation the way the server does', () => {
    expect(joinContinuation('It rained.', 'Then it stopped.')).toBe('It rained.\n\nThen it stopped.');
    expect(joinContinuation('It rained', 'for days ')).toBe('It rained for days');
    expect(joinContinuation('It rained', ', hard')).toBe('It rained, hard');
    expect(joinContinuation('It rained ', ' hard')).toBe('It rained hard');
    expect(joinContinuation('It rained', '\nHard')).toBe('It rained\nHard');
    expect(joinContinuation('It rained', '')).toBe('It rained');
  });
});
