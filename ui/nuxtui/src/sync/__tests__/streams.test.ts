import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatImageResponse, ChatRow } from '../../contracts/wire.generated';
import type { ChatDoc, LiveStageDoc } from '../db';
import { clearAllTables, db, getMeta, jobCursorKey } from '../db';
import {
  StreamProtocolError,
  StreamSession,
  applyStreamEvent,
  createLiveState,
  liveDocToState,
  liveStateToDoc,
  parseStreamFrame,
} from '../streams';
import type { StreamEvent, StreamScheduler } from '../streams';
import { makeChat, makeImage, makeRow, makeSettings } from './fixtures';

function makeChatDoc(id: string): ChatDoc {
  return {
    ...makeChat({ id, name: `Chat ${id}` }),
    settings: makeSettings(),
    has_more_rows: false,
    has_more_images: false,
    synced_at: 1,
  };
}

class ManualScheduler implements StreamScheduler {
  tasks = new Map<number, () => void>();
  private next = 1;
  setTimeout(handler: () => void): unknown {
    const id = this.next++;
    this.tasks.set(id, handler);
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.tasks.delete(handle as number);
  }
  get pending(): number {
    return this.tasks.size;
  }
  runAll(): void {
    const entries = [...this.tasks.values()];
    this.tasks.clear();
    for (const fn of entries) fn();
  }
}

function startEvent(
  stages: Array<Record<string, unknown>> = [{ stage: 'main', kind: 'main', role: 'assistant', position: 10 }],
  overrides: Record<string, unknown> = {},
): StreamEvent {
  return {
    event: 'start',
    job_id: 'j1',
    action_id: 'a1',
    operation: 'send',
    stages: stages as never,
    ...overrides,
  } as StreamEvent;
}

function initialState() {
  return createLiveState({
    jobId: 'j1',
    chatId: 'c1',
    actionId: 'a1',
    operation: 'send',
    now: 100,
  });
}

function apply(state: ReturnType<typeof initialState>, event: StreamEvent, seq?: number | null) {
  return applyStreamEvent(state, event, { seq, now: 1000 });
}

function step(state: ReturnType<typeof initialState>, event: StreamEvent, seq?: number | null) {
  return apply(state, event, seq).state;
}

describe('parseStreamFrame', () => {
  it('derives the event name from the frame event line and ignores unknown names', () => {
    expect(
      parseStreamFrame({ event: 'future_event', data: '{"event":"future_event"}' }),
    ).toBeNull();
    expect(parseStreamFrame({ data: '{"stage":"main"}' })).toBeNull();

    const parsed = parseStreamFrame({
      id: '7',
      event: 'delta',
      data: JSON.stringify({ stage: 'main', sequence: 1, text: 'hi' }),
    });
    expect(parsed?.seq).toBe(7);
    expect(parsed?.event).toEqual({
      event: 'delta',
      stage: 'main',
      sequence: 1,
      text: 'hi',
    });
  });

  it('validates payloads per server structs (no event field in data)', () => {
    const start = parseStreamFrame({
      id: '1',
      event: 'start',
      data: JSON.stringify({
        job_id: 'j1',
        action_id: 'a1',
        chat_id: 'c1',
        operation: 'send',
        stages: [{ stage: 'main', kind: 'main', role: 'assistant', position: 10 }],
        reserved: [{ stage: 'main', row_id: 'r1', member: '', position: 10 }],
        boundary_id: 'r0',
        boundary_position: 5,
        primary_position: 10,
      }),
    });
    expect(start?.event.event).toBe('start');
    if (start?.event.event === 'start') {
      expect(start.event.stages[0]?.stage).toBe('main');
      expect(start.event.reserved?.[0]?.row_id).toBe('r1');
      expect(start.event.boundary_position).toBe(5);
    }

    const done = parseStreamFrame({
      event: 'job_done',
      data: JSON.stringify({ job_id: 'j1', outcome: { ok: true, count: 2 } }),
    });
    expect(done?.event.event).toBe('job_done');
    if (done?.event.event === 'job_done') {
      expect(done.event.outcome).toEqual({ ok: true, count: 2 });
    }

    const err = parseStreamFrame({
      event: 'error',
      data: JSON.stringify({ error: 'bad', code: 'guided_invalid', details: { raw_tail: 'x' } }),
    });
    expect(err?.event.event).toBe('error');
    if (err?.event.event === 'error') {
      expect(err.event.details).toEqual({ raw_tail: 'x' });
    }
  });

  it('parses reasoning events and snapshot reasoning maps', () => {
    const reasoning = parseStreamFrame({
      id: '4',
      event: 'reasoning',
      data: JSON.stringify({ stage: 'main', sequence: 2, text: 'think' }),
    });
    expect(reasoning?.seq).toBe(4);
    expect(reasoning?.event).toEqual({
      event: 'reasoning',
      stage: 'main',
      sequence: 2,
      text: 'think',
    });

    const snapshot = parseStreamFrame({
      id: '9',
      event: 'snapshot',
      data: JSON.stringify({
        job_id: 'j1',
        state: 'running',
        last_seq: 9,
        stages: [{ stage: 'main', state: 'streaming' }],
        provisional: { main: 'hi' },
        reasoning: { main: 'why', 'party:1': 'how' },
      }),
    });
    expect(snapshot?.seq).toBe(9);
    expect(snapshot?.event.event).toBe('snapshot');
    if (snapshot?.event.event === 'snapshot') {
      expect(snapshot.event.reasoning).toEqual({ main: 'why', 'party:1': 'how' });
    }

    const snapshotNoReasoning = parseStreamFrame({
      event: 'snapshot',
      data: JSON.stringify({ job_id: 'j1', state: 'running', last_seq: 1, stages: [] }),
    });
    expect(snapshotNoReasoning?.event.event).toBe('snapshot');
    if (snapshotNoReasoning?.event.event === 'snapshot') {
      expect(snapshotNoReasoning.event.reasoning).toBeUndefined();
    }

    // Unknown future events remain ignored.
    expect(
      parseStreamFrame({
        event: 'reasoning_v2',
        data: JSON.stringify({ stage: 'main', sequence: 2, text: 'x' }),
      }),
    ).toBeNull();

    // Malformed reasoning payloads are protocol errors.
    expect(() =>
      parseStreamFrame({
        event: 'reasoning',
        data: JSON.stringify({ stage: 'main', sequence: 'one', text: 'x' }),
      }),
    ).toThrow(StreamProtocolError);
    expect(() =>
      parseStreamFrame({
        event: 'reasoning',
        data: JSON.stringify({ stage: 'main', sequence: 1 }),
      }),
    ).toThrow(StreamProtocolError);
  });

  it('throws StreamProtocolError on malformed JSON, invalid payload and bad ids', () => {
    expect(() => parseStreamFrame({ event: 'delta', data: 'not-json' })).toThrow(
      StreamProtocolError,
    );
    expect(() =>
      parseStreamFrame({ event: 'delta', data: JSON.stringify({ stage: 'main' }) }),
    ).toThrow(StreamProtocolError);
    expect(() =>
      parseStreamFrame({
        event: 'commit',
        data: JSON.stringify({ event: 'job_done', job_id: 'j1' }),
      }),
    ).toThrow(StreamProtocolError);
    expect(() =>
      parseStreamFrame({
        id: 'abc',
        event: 'job_done',
        data: JSON.stringify({ job_id: 'j1' }),
      }),
    ).toThrow(StreamProtocolError);
  });

  it('validates image and guided artifact rows by kind', () => {
    const image = makeImage();
    const parsed = parseStreamFrame({
      event: 'artifact',
      data: JSON.stringify({ kind: 'image', row: image }),
    });
    expect(parsed?.event.event).toBe('artifact');
    if (parsed?.event.event === 'artifact') {
      expect((parsed.event.row as ChatImageResponse).id).toBe(image.id);
    }
    expect(() =>
      parseStreamFrame({
        event: 'artifact',
        data: JSON.stringify({ kind: 'image', row: { id: 'bad' } }),
      }),
    ).toThrow(StreamProtocolError);

    const guided = parseStreamFrame({
      event: 'artifact',
      data: JSON.stringify({ kind: 'guided', row: { kind: 'universe', artifact: { name: 'X' } } }),
    });
    if (guided?.event.event === 'artifact') {
      expect(guided.event.row).toEqual({ kind: 'universe', artifact: { name: 'X' } });
    }
  });
});

describe('pure stream reducer', () => {
  it('accumulates deltas by stage/sequence and retracts exact unicode runes', () => {
    let state = step(initialState(), startEvent());
    state = step(state, { event: 'delta', stage: 'main', sequence: 1, text: 'a😀b' });
    expect(state.stages[0]?.text).toBe('a😀b');
    expect(state.stages[0]?.state).toBe('streaming');

    state = step(state, { event: 'retract', stage: 'main', runes: 2 });
    // 3 runes total ("a", "😀", "b"): removing 2 removes the emoji + b.
    expect(state.stages[0]?.text).toBe('a');

    // Duplicate/replayed delta sequence is ignored.
    state = step(state, { event: 'delta', stage: 'main', sequence: 1, text: 'ZZ' });
    expect(state.stages[0]?.text).toBe('a');
  });

  it('keeps party stages that stream at the same time apart', () => {
    let state = step(
      initialState(),
      startEvent([
        { stage: 'party:1', kind: 'party', role: 'assistant', member_id: '1', position: 20 },
        { stage: 'party:2', kind: 'party', role: 'assistant', member_id: '2', position: 30 },
      ]),
    );
    state = step(state, { event: 'delta', stage: 'party:1', sequence: 1, text: 'Alice ' });
    state = step(state, { event: 'delta', stage: 'party:2', sequence: 1, text: 'Bob <' });
    state = step(state, { event: 'delta', stage: 'party:1', sequence: 2, text: 'speaks' });
    state = step(state, { event: 'retract', stage: 'party:2', runes: 1 });
    state = step(state, { event: 'delta', stage: 'party:2', sequence: 2, text: 'nods' });
    expect(state.stages.map((stage) => stage.text)).toEqual(['Alice speaks', 'Bob nods']);

    // One member settling leaves the other one streaming.
    state = step(state, { event: 'commit', rows: [], stage: 'party:1' });
    state = step(state, { event: 'stage', stage: 'party:1', state: 'done' });
    state = step(state, { event: 'delta', stage: 'party:2', sequence: 3, text: '.' });
    expect(state.stages).toHaveLength(1);
    expect(state.stages[0]).toMatchObject({ id: 'party:2', state: 'streaming', text: 'Bob nods.' });
  });

  it('accumulates reasoning per stage with sequence dedupe independent of visible text', () => {
    let state = step(
      initialState(),
      startEvent([
        { stage: 'main', kind: 'main', role: 'assistant', position: 10 },
        { stage: 'party:1', kind: 'party', role: 'assistant', member_id: '1', position: 20 },
      ]),
    );
    state = step(state, { event: 'reasoning', stage: 'main', sequence: 1, text: 'Think ' });
    expect(state.stages[0]?.reasoning).toBe('Think ');
    expect(state.stages[0]?.reasoningSeq).toBe(1);
    expect(state.stages[0]?.state).toBe('streaming');
    expect(state.stages[0]?.text).toBe('');

    state = step(state, { event: 'reasoning', stage: 'party:1', sequence: 1, text: 'Plan.' });
    state = step(state, { event: 'reasoning', stage: 'main', sequence: 2, text: 'deeper' });
    expect(state.stages[0]?.reasoning).toBe('Think deeper');
    expect(state.stages[0]?.reasoningSeq).toBe(2);
    expect(state.stages[1]?.reasoning).toBe('Plan.');
    expect(state.stages[1]?.reasoningSeq).toBe(1);

    // Duplicate and older sequences are ignored; per-stage cursors are independent.
    state = step(state, { event: 'reasoning', stage: 'main', sequence: 2, text: 'DUP' });
    state = step(state, { event: 'reasoning', stage: 'main', sequence: 1, text: 'OLD' });
    expect(state.stages[0]?.reasoning).toBe('Think deeper');
    expect(state.stages[0]?.reasoningSeq).toBe(2);
    state = step(state, { event: 'reasoning', stage: 'main', sequence: 4, text: '!' });
    state = step(state, { event: 'reasoning', stage: 'main', sequence: 3, text: 'LATE' });
    expect(state.stages[0]?.reasoning).toBe('Think deeper!');
    expect(state.stages[0]?.reasoningSeq).toBe(4);

    // Visible deltas/retractions never touch reasoning.
    state = step(state, { event: 'delta', stage: 'main', sequence: 1, text: 'Answer' });
    expect(state.stages[0]?.text).toBe('Answer');
    expect(state.stages[0]?.reasoning).toBe('Think deeper!');
    state = step(state, { event: 'retract', stage: 'main', runes: 2 });
    expect(state.stages[0]?.reasoning).toBe('Think deeper!');
  });

  it('clears reasoning on terminal stage states and initializes stage start without clearing others', () => {
    const started = apply(step(initialState(), startEvent()), {
      event: 'stage',
      stage: 'other',
      state: 'start',
    });
    expect(started.state.stages.map((stage) => stage.id)).toEqual(['main', 'other']);
    expect(started.state.stages[1]).toMatchObject({
      state: 'start',
      text: '',
      reasoning: '',
      reasoningSeq: 0,
    });

    for (const terminal of ['done', 'remove', 'error'] as const) {
      let state = step(
        initialState(),
        startEvent([
          { stage: 'main', kind: 'main', role: 'assistant', position: 10 },
          { stage: 'party:1', kind: 'party', role: 'assistant', member_id: '1', position: 20 },
        ]),
      );
      state = step(state, { event: 'reasoning', stage: 'main', sequence: 1, text: 'main think' });
      state = step(state, {
        event: 'reasoning',
        stage: 'party:1',
        sequence: 1,
        text: 'party think',
      });
      // Stage start for an existing stage keeps other stages' reasoning.
      state = step(state, { event: 'stage', stage: 'main', state: 'start' });
      expect(state.stages[0]?.reasoning).toBe('main think');
      expect(state.stages[1]?.reasoning).toBe('party think');

      const terminalEvent: StreamEvent =
        terminal === 'error'
          ? { event: 'stage', stage: 'main', state: 'error', error: 'boom', code: 'upstream' }
          : { event: 'stage', stage: 'main', state: terminal };
      state = step(state, terminalEvent);
      expect(state.stages[0]?.state).toBe(terminal);
      expect(state.stages[0]?.text).toBe('');
      expect(state.stages[0]?.reasoning).toBe('');
      expect(state.stages[0]?.reasoningSeq).toBe(0);
      expect(state.stages[1]?.reasoning).toBe('party think');

      // Late reasoning to a terminal stage is dropped.
      state = step(state, { event: 'reasoning', stage: 'main', sequence: 2, text: 'late' });
      expect(state.stages[0]?.reasoning).toBe('');
    }
  });

  it('commit drops its stage reasoning and never merges reasoning into committed rows', () => {
    let state = step(
      initialState(),
      startEvent([
        { stage: 'main', kind: 'main', role: 'assistant', position: 10 },
        { stage: 'party:1', kind: 'party', role: 'assistant', member_id: '1', position: 20 },
      ]),
    );
    state = step(state, { event: 'reasoning', stage: 'main', sequence: 1, text: 'secret plan' });
    state = step(state, { event: 'reasoning', stage: 'party:1', sequence: 1, text: 'party plan' });
    state = step(state, { event: 'delta', stage: 'main', sequence: 1, text: 'visible' });
    const row = makeRow({ id: 'r1', position: 12, text: 'visible' });
    const result = apply(state, { event: 'commit', rows: [row], stage: 'main' });
    expect(result.state.stages.map((stage) => stage.id)).toEqual(['party:1']);
    expect(result.state.stages[0]?.reasoning).toBe('party plan');
    expect(result.state.committedRows).toEqual([row]);
    expect(JSON.stringify(result.state.committedRows)).not.toContain('secret plan');
    expect(JSON.stringify(result.effects)).not.toContain('secret plan');

    // Commit without a stage keeps active-stage reasoning (mock behavior) and
    // still never copies reasoning into committed rows/effects.
    const row2 = makeRow({ id: 'r2', position: 22, text: 'party answer' });
    const next = apply(result.state, { event: 'commit', rows: [row2] });
    expect(next.state.stages.map((stage) => stage.id)).toEqual(['party:1']);
    expect(next.state.stages[0]?.reasoning).toBe('party plan');
    expect(JSON.stringify(next.state.committedRows)).not.toContain('party plan');
    expect(JSON.stringify(next.effects)).not.toContain('party plan');
  });

  it('snapshot replaces reasoning map (gap/resume) and accepts post-snapshot increments', () => {
    let state = step(initialState(), startEvent());
    state = step(state, { event: 'reasoning', stage: 'main', sequence: 1, text: 'old' });
    state = step(state, { event: 'reasoning', stage: 'main', sequence: 2, text: 'older' });
    state = step(state, { event: 'delta', stage: 'main', sequence: 1, text: 'old text' });
    const committed = makeRow({ id: 'r0', position: 1, role: 'user', text: 'hi' });
    const result = apply(state, {
      event: 'snapshot',
      job_id: 'j1',
      state: 'running',
      last_seq: 12,
      stages: [
        { stage: 'main', state: 'streaming' },
        { stage: 'party:1', state: 'streaming' },
      ],
      provisional: { main: 'fresh', 'party:1': 'party text' },
      reasoning: { main: 'fresh reasoning', 'party:1': 'party reasoning' },
      committed_rows: [committed],
    });
    expect(result.state.stages.map((stage) => stage.id)).toEqual(['main', 'party:1']);
    expect(result.state.stages[0]).toMatchObject({
      state: 'streaming',
      text: 'fresh',
      reasoning: 'fresh reasoning',
      reasoningSeq: 0,
    });
    expect(result.state.stages[1]).toMatchObject({
      text: 'party text',
      reasoning: 'party reasoning',
      reasoningSeq: 0,
    });
    expect(result.state.cursors.stages).toEqual({});
    expect(result.state.cursors.job).toBe(12);
    expect(result.state.committedRowIds).toEqual(['r0']);

    // Snapshot replacement is authoritative: omitted reasoning/stages are cleared.
    const cleared = apply(result.state, {
      event: 'snapshot',
      job_id: 'j1',
      state: 'running',
      last_seq: 13,
      stages: [{ stage: 'main', state: 'streaming' }],
      provisional: { main: 'fresh' },
    });
    expect(cleared.state.stages.map((stage) => stage.id)).toEqual(['main']);
    expect(cleared.state.stages[0]?.reasoning).toBe('');
    expect(cleared.state.stages[0]?.reasoningSeq).toBe(0);

    // Post-snapshot increments are accepted from a fresh sequence cursor and deduped.
    let resumed = step(result.state, {
      event: 'reasoning',
      stage: 'main',
      sequence: 5,
      text: ' +',
    });
    expect(resumed.stages[0]?.reasoning).toBe('fresh reasoning +');
    expect(resumed.stages[0]?.reasoningSeq).toBe(5);
    resumed = step(resumed, { event: 'reasoning', stage: 'main', sequence: 5, text: ' DUP' });
    expect(resumed.stages[0]?.reasoning).toBe('fresh reasoning +');

    // Terminal snapshots carry no reasoning even if a payload includes it.
    const terminal = apply(result.state, {
      event: 'snapshot',
      job_id: 'j1',
      state: 'done',
      last_seq: 14,
      stages: [{ stage: 'main', state: 'done' }],
      reasoning: { main: 'must not persist' },
      committed_rows: [committed],
    });
    expect(terminal.state.stages[0]?.reasoning).toBe('');
    expect(terminal.state.stages[0]?.reasoningSeq).toBe(0);
    expect(JSON.stringify(terminal.state.stages)).not.toContain('must not persist');
  });

  it('terminal job events leave no stage reasoning in state', () => {
    let state = step(initialState(), startEvent());
    state = step(state, { event: 'reasoning', stage: 'main', sequence: 1, text: 'plan' });
    expect(state.stages[0]?.reasoning).toBe('plan');

    const done = apply(state, { event: 'job_done', job_id: 'j1', outcome: { ok: true } });
    expect(done.state.stages).toEqual([]);
    expect(JSON.stringify(done.state)).not.toContain('plan');

    const cancelled = apply(state, { event: 'cancelled', job_id: 'j1' });
    expect(cancelled.state.stages).toEqual([]);
    expect(JSON.stringify(cancelled.state)).not.toContain('plan');

    const errored = apply(state, { event: 'error', error: 'failed', code: 'upstream' });
    expect(errored.state.stages).toEqual([]);
    expect(JSON.stringify(errored.state)).not.toContain('plan');
  });

  it('drops provisional text on terminal stage states and stores errors', () => {
    let state = step(initialState(), startEvent());
    state = step(state, { event: 'delta', stage: 'main', sequence: 1, text: 'partial' });
    const done = apply(state, { event: 'stage', stage: 'main', state: 'done' });
    expect(done.state.stages[0]?.state).toBe('done');
    expect(done.state.stages[0]?.text).toBe('');

    const errored = apply(
      step(initialState(), startEvent()),
      { event: 'stage', stage: 'main', state: 'error', error: 'boom', code: 'upstream' },
    );
    expect(errored.state.stages[0]?.state).toBe('error');
    expect(errored.state.stages[0]?.error).toBe('boom');
    expect(errored.state.stages[0]?.code).toBe('upstream');
    expect(errored.effects).toContainEqual({
      type: 'stage-error',
      stageId: 'main',
      error: 'boom',
      code: 'upstream',
    });
  });

  it('commit dedupes by row id, keeps active stages and drops committed/done stages', () => {
    let state = step(
      initialState(),
      startEvent([
        { stage: 'main', kind: 'main', role: 'assistant', position: 10 },
        { stage: 'party:1', kind: 'party', role: 'assistant', member_id: '1', position: 20 },
      ]),
    );
    state = step(state, { event: 'stage', stage: 'party:1', state: 'done' });
    const row = makeRow({ id: 'r1', position: 12, text: 'v1' });
    const commit = apply(state, { event: 'commit', rows: [row] });
    expect(commit.effects).toContainEqual({ type: 'commit-rows', rows: [row], stageId: null });
    expect(commit.state.committedRowIds).toEqual(['r1']);
    expect(commit.state.stages.map((stage) => stage.id)).toEqual(['main']);

    const again = apply(commit.state, {
      event: 'commit',
      rows: [{ ...row, text: 'v2' }],
      stage: 'main',
    });
    expect(again.state.committedRowIds).toEqual(['r1']);
    expect(again.state.committedRows).toHaveLength(1);
    expect(again.state.committedRows[0]?.text).toBe('v2');
    expect(again.state.stages).toEqual([]);
  });

  it('handles image and guided artifacts with row payloads', () => {
    const image = makeImage({ id: 'img1', anchor_turn_id: 'r1' });
    let result = apply(initialState(), { event: 'artifact', kind: 'image', row: image });
    expect(result.effects).toContainEqual({ type: 'upsert-image', row: image });
    expect(result.state.artifacts).toEqual([{ kind: 'image', row: image }]);

    const guided = { kind: 'universe', artifact: { name: 'Generated' } };
    result = apply(result.state, { event: 'artifact', kind: 'guided', row: guided });
    expect(result.state.artifacts).toContainEqual({ kind: 'guided', row: guided });
  });

  it('snapshot replaces job-local state completely and sets cursor to last_seq', () => {
    let state = step(initialState(), startEvent());
    state = step(state, { event: 'delta', stage: 'main', sequence: 1, text: 'old' });
    state = step(state, { event: 'artifact', kind: 'guided', row: { kind: 'old', artifact: {} } });
    const image = makeImage({ id: 'img1' });
    const committed = makeRow({ id: 'r1', position: 2, text: 'committed' });
    const result = apply(state, {
      event: 'snapshot',
      job_id: 'j1',
      state: 'running',
      last_seq: 12,
      stages: [
        { stage: 'main', state: 'start' },
        { stage: 'party:1', state: 'streaming' },
      ],
      provisional: { main: 'fresh' },
      committed_rows: [committed, committed],
      artifacts: [{ kind: 'image', row: image }],
      outcome: { partial: true },
    });
    expect(result.state.stages.map((stage: LiveStageDoc) => stage.id)).toEqual(['main', 'party:1']);
    expect(result.state.stages[0]?.text).toBe('fresh');
    expect(result.state.stages[1]?.text).toBe('');
    // Old guided artifact and stages are replaced, not merged.
    expect(result.state.artifacts).toEqual([{ kind: 'image', row: image }]);
    expect(result.state.committedRowIds).toEqual(['r1']);
    expect(result.state.committedRows).toHaveLength(1);
    expect(result.state.cursors.job).toBe(12);
    expect(result.state.outcome).toEqual({ partial: true });
    expect(result.effects).toContainEqual({ type: 'upsert-image', row: image });
    expect(result.effects).toContainEqual({
      type: 'commit-rows',
      rows: [committed],
      stageId: null,
      replayed: true,
    });

    // Reapplying the same snapshot is idempotent.
    const again = apply(result.state, {
      event: 'snapshot',
      job_id: 'j1',
      state: 'running',
      last_seq: 12,
      stages: [
        { stage: 'main', state: 'start' },
        { stage: 'party:1', state: 'streaming' },
      ],
      provisional: { main: 'fresh' },
      committed_rows: [committed, committed],
      artifacts: [{ kind: 'image', row: image }],
      outcome: { partial: true },
    });
    expect(again.state.stages.map((stage) => stage.id)).toEqual(['main', 'party:1']);
    expect(again.state.committedRowIds).toEqual(['r1']);
    expect(again.state.artifacts).toEqual([{ kind: 'image', row: image }]);
  });

  it('records throttled state and produces terminal events for job_done/cancelled/error', () => {
    let state = step(initialState(), startEvent());
    state = step(state, { event: 'throttled', attempt: 2, retry_after: 4, network: true });
    expect(state.throttled).toEqual({ attempt: 2, retryAfter: 4, network: true });

    const done = apply(state, {
      event: 'job_done',
      job_id: 'j1',
      outcome: { turns: 1 },
    });
    expect(done.terminal).toEqual({ kind: 'done', jobId: 'j1', outcome: { turns: 1 } });
    expect(done.state.stages).toEqual([]);
    expect(done.state.artifacts).toEqual([]);

    const cancelled = apply(state, { event: 'cancelled', job_id: 'j1' });
    expect(cancelled.terminal).toEqual({ kind: 'cancelled', jobId: 'j1' });

    const errored = apply(state, {
      event: 'error',
      error: 'provider failed',
      code: 'upstream',
      details: { raw_tail: 'tail' },
    });
    expect(errored.terminal).toEqual({
      kind: 'error',
      jobId: 'j1',
      error: 'provider failed',
      code: 'upstream',
      details: { raw_tail: 'tail' },
    });
  });

  it('throws StreamProtocolError for delta/retract on unknown stages and ignores late stage terminals', () => {
    const state = initialState();
    expect(() =>
      apply(state, { event: 'delta', stage: 'nope', sequence: 1, text: 'x' }),
    ).toThrow(StreamProtocolError);
    expect(() => apply(state, { event: 'retract', stage: 'nope', runes: 1 })).toThrow(
      StreamProtocolError,
    );
    const result = apply(state, { event: 'stage', stage: 'nope', state: 'done' });
    expect(result.state.stages).toEqual(state.stages);
    expect(() =>
      apply(state, { event: 'reasoning', stage: 'nope', sequence: 1, text: 'x' }),
    ).toThrow(StreamProtocolError);
  });
});

describe('live doc mapping', () => {
  it('round-trips stage reasoning and reasoningSeq through live doc mapping', () => {
    let state = step(initialState(), startEvent());
    state = step(state, { event: 'reasoning', stage: 'main', sequence: 1, text: 'A' });
    state = step(state, { event: 'reasoning', stage: 'main', sequence: 2, text: 'B' });
    const doc = liveStateToDoc(state, 500);
    expect(doc.stages[0]?.reasoning).toBe('AB');
    expect(doc.stages[0]?.reasoningSeq).toBe(2);
    expect(doc.stages[0]?.text).toBe('');

    const restored = liveDocToState(doc);
    expect(restored.stages[0]?.reasoning).toBe('AB');
    expect(restored.stages[0]?.reasoningSeq).toBe(2);
    expect(restored.stages[0]?.text).toBe('');

    // Reducer cloning preserves reasoning and does not mutate the source doc.
    const next = step(restored, { event: 'reasoning', stage: 'main', sequence: 3, text: 'C' });
    expect(next.stages[0]?.reasoning).toBe('ABC');
    expect(next.stages[0]?.reasoningSeq).toBe(3);
    expect(restored.stages[0]?.reasoning).toBe('AB');
  });
});

describe('StreamSession Dexie applier', () => {
  beforeEach(async () => {
    await clearAllTables();
    await db.chats.put(makeChatDoc('c1'));
  });

  it('coalesces delta writes until the ~40ms timer or flush and persists live text', async () => {
    const scheduler = new ManualScheduler();
    const session = await StreamSession.open({
      jobId: 'j1',
      chatId: 'c1',
      actionId: 'a1',
      operation: 'send',
      scheduler,
    });
    await session.apply(startEvent(), 1);
    await session.apply({ event: 'delta', stage: 'main', sequence: 1, text: 'Hel' }, 2);
    await session.apply({ event: 'delta', stage: 'main', sequence: 2, text: 'lo' }, 3);
    expect(session.pendingDelta).toBe(true);
    expect(scheduler.pending).toBe(1);

    let live = await db.live.get('j1');
    expect(live?.stages[0]?.text).toBe('');
    expect(await getMeta<number>(jobCursorKey('j1'))).toBe(1);

    scheduler.runAll();
    expect(scheduler.pending).toBe(0);
    await vi.waitFor(async () => {
      live = await db.live.get('j1');
      expect(live?.stages[0]?.text).toBe('Hello');
      expect(await getMeta<number>(jobCursorKey('j1'))).toBe(3);
    });
    session.dispose();
  });

  it('flushes before retract/stage/commit and persists canonical rows deduped by id', async () => {
    const scheduler = new ManualScheduler();
    const session = await StreamSession.open({
      jobId: 'j1',
      chatId: 'c1',
      actionId: 'a1',
      operation: 'send',
      scheduler,
      about: { kind: 'greeting' },
    });
    await session.apply(startEvent(), 1);
    await session.apply({ event: 'delta', stage: 'main', sequence: 1, text: 'abc' }, 2);
    await session.apply({ event: 'retract', stage: 'main', runes: 1 }, 3);
    expect(scheduler.pending).toBe(0);
    let live = await db.live.get('j1');
    expect(live?.stages[0]?.text).toBe('ab');

    await session.apply({ event: 'stage', stage: 'main', state: 'done' }, 4);
    const row = makeRow({ id: 'r1', position: 2, text: 'ab', updated_at: 1_700_000_100_000 });
    await session.apply({ event: 'commit', rows: [row], stage: 'main' }, 5);
    // Dedupe/upsert by row id on repeated commit.
    await session.apply(
      { event: 'commit', rows: [{ ...row, text: 'ab-final', revision: 2 }] },
      6,
    );
    const rows = await db.rows.where('[chatId+position]').equals(['c1', 2]).toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.text).toBe('ab-final');
    live = await db.live.get('j1');
    expect(live?.stages).toEqual([]);
    const job = await db.jobs.get('j1');
    expect(job?.kind).toBe('reply');
    expect(job?.owner).toEqual({ kind: 'chat', id: 'c1' });
    await session.apply({ event: 'job_done', job_id: 'j1', outcome: { ok: true } }, 7);
    expect(await db.live.get('j1')).toBeUndefined();
    const doneJob = await db.jobs.get('j1');
    expect(doneJob?.state).toBe('done');
    expect(doneJob?.about).toEqual({ kind: 'greeting' });
    expect(doneJob?.outcome).toEqual({ ok: true });
    expect(doneJob?.finished_at).toEqual(expect.any(Number));
    expect(await getMeta(jobCursorKey('j1'))).toBeUndefined();
    const summary = await db.chats.get('c1');
    expect(summary?.updated_at).toBe(1_700_000_100_000);
    session.dispose();
  });

  it('snapshot replaces live state and persists committed rows + image artifacts', async () => {
    const session = await StreamSession.open({
      jobId: 'j1',
      chatId: 'c1',
      actionId: 'a1',
      operation: 'send',
    });
    await session.apply(startEvent(), 1);
    await session.apply({ event: 'delta', stage: 'main', sequence: 1, text: 'old' }, 2);
    const image = makeImage({ id: 'img1', anchor_turn_id: 'r1' });
    const committed = makeRow({ id: 'r1', position: 1, role: 'user', author: 'User' });
    await session.apply(
      {
        event: 'snapshot',
        job_id: 'j1',
        state: 'running',
        last_seq: 20,
        stages: [{ stage: 'main', state: 'streaming' }],
        provisional: { main: 'new' },
        committed_rows: [committed],
        artifacts: [{ kind: 'image', row: image }],
      },
      null,
    );
    const live = await db.live.get('j1');
    expect(live?.stages[0]?.text).toBe('new');
    expect(live?.cursors.job).toBe(20);
    expect(await getMeta<number>(jobCursorKey('j1'))).toBe(20);
    expect((await db.rows.get(['c1', 'r1']))?.id).toBe('r1');
    const imgDoc = await db.images.get(['c1', 'img1']);
    expect(imgDoc?.anchorTurnId).toBe('r1');
    session.dispose();
  });

  it('terminal cancelled/error clear live doc and mark the job mirror', async () => {
    const session = await StreamSession.open({
      jobId: 'j1',
      chatId: 'c1',
      actionId: 'a1',
      operation: 'send',
    });
    await session.apply(startEvent(), 1);
    await session.apply({ event: 'delta', stage: 'main', sequence: 1, text: 'hi' }, 2);
    const result = await session.apply(
      {
        event: 'error',
        error: 'provider failed',
        code: 'upstream',
        details: { raw_tail: 'x' },
      },
      3,
    );
    expect(result.terminal?.kind).toBe('error');
    expect(await db.live.get('j1')).toBeUndefined();
    const job = await db.jobs.get('j1');
    expect(job?.state).toBe('error');
    expect(job?.error).toBe('provider failed');
    expect(job?.code).toBe('upstream');
    expect(job?.outcome).toEqual({ details: { raw_tail: 'x' } });
    session.dispose();
  });

  it('guided artifacts survive terminal clearing through the job mirror row shape', async () => {
    const session = await StreamSession.open({
      jobId: 'j2',
      chatId: null,
      actionId: 'a2',
      operation: 'card',
    });
    await session.apply(
      {
        event: 'start',
        job_id: 'j2',
        action_id: 'a2',
        operation: 'card',
        stages: [],
      },
      1,
    );
    const guidedRow = { kind: 'universe', artifact: { name: 'Generated' } };
    await session.apply({ event: 'artifact', kind: 'guided', row: guidedRow }, 2);
    await session.apply({ event: 'job_done', job_id: 'j2' }, 3);
    expect(await db.live.get('j2')).toBeUndefined();
    const job = await db.jobs.get('j2');
    expect(job?.state).toBe('done');
    expect(job?.kind).toBe('guided');
    expect(job?.owner).toEqual({ kind: 'guided', id: '' });
    expect(job?.artifacts).toEqual([{ kind: 'guided', row: guidedRow }]);
    session.dispose();
  });

  it('persists reasoning increments to the live doc and resumes across sessions', async () => {
    const scheduler = new ManualScheduler();
    const first = await StreamSession.open({
      jobId: 'j1',
      chatId: 'c1',
      actionId: 'a1',
      operation: 'send',
      scheduler,
    });
    await first.apply(startEvent(), 1);
    await first.apply({ event: 'reasoning', stage: 'main', sequence: 1, text: 'Think ' }, 2);
    await first.apply({ event: 'reasoning', stage: 'main', sequence: 2, text: 'deep' }, 3);
    // Reasoning persists immediately (not coalesced); no pending timer remains.
    expect(scheduler.pending).toBe(0);
    expect(first.pendingDelta).toBe(false);
    let live = await db.live.get('j1');
    expect(live?.stages[0]?.reasoning).toBe('Think deep');
    expect(live?.stages[0]?.reasoningSeq).toBe(2);
    expect(await getMeta<number>(jobCursorKey('j1'))).toBe(3);
    first.dispose();

    // Another window/session resumes from the shared Dexie live doc.
    const second = await StreamSession.open({ jobId: 'j1', chatId: 'c1', scheduler });
    expect(second.currentState.stages[0]?.reasoning).toBe('Think deep');
    expect(second.currentState.stages[0]?.reasoningSeq).toBe(2);
    await second.apply({ event: 'reasoning', stage: 'main', sequence: 2, text: 'DUP' }, 4);
    live = await db.live.get('j1');
    expect(live?.stages[0]?.reasoning).toBe('Think deep');
    await second.apply({ event: 'reasoning', stage: 'main', sequence: 3, text: '!' }, 5);
    live = await db.live.get('j1');
    expect(live?.stages[0]?.reasoning).toBe('Think deep!');
    expect(live?.stages[0]?.reasoningSeq).toBe(3);
    expect(await getMeta<number>(jobCursorKey('j1'))).toBe(5);
    second.dispose();
  });

  it('flushes pending deltas before persisting reasoning, preserving order', async () => {
    const scheduler = new ManualScheduler();
    const session = await StreamSession.open({
      jobId: 'j1',
      chatId: 'c1',
      actionId: 'a1',
      operation: 'send',
      scheduler,
    });
    await session.apply(startEvent(), 1);
    await session.apply({ event: 'reasoning', stage: 'main', sequence: 1, text: 'plan ' }, 2);
    await session.apply({ event: 'delta', stage: 'main', sequence: 1, text: 'Hel' }, 3);
    expect(scheduler.pending).toBe(1);
    await session.apply({ event: 'reasoning', stage: 'main', sequence: 2, text: 'more' }, 4);
    expect(scheduler.pending).toBe(0);
    const live = await db.live.get('j1');
    expect(live?.stages[0]).toMatchObject({
      text: 'Hel',
      reasoning: 'plan more',
      deltaSeq: 1,
      reasoningSeq: 2,
    });
    expect(live?.cursors.job).toBe(4);
    expect(await getMeta<number>(jobCursorKey('j1'))).toBe(4);
    session.dispose();
  });

  it('clears reasoning on stage terminal/commit and never persists it in rows', async () => {
    const session = await StreamSession.open({
      jobId: 'j1',
      chatId: 'c1',
      actionId: 'a1',
      operation: 'send',
    });
    await session.apply(startEvent(), 1);
    await session.apply({ event: 'reasoning', stage: 'main', sequence: 1, text: 'secret plan' }, 2);
    await session.apply({ event: 'delta', stage: 'main', sequence: 1, text: 'answer' }, 3);
    await session.apply({ event: 'stage', stage: 'main', state: 'done' }, 4);
    let live = await db.live.get('j1');
    expect(live?.stages[0]?.reasoning).toBe('');
    expect(live?.stages[0]?.reasoningSeq).toBe(0);
    expect(live?.stages[0]?.text).toBe('');
    await session.apply({ event: 'reasoning', stage: 'main', sequence: 2, text: 'late' }, 5);
    live = await db.live.get('j1');
    expect(live?.stages[0]?.reasoning).toBe('');

    const row = makeRow({ id: 'r1', position: 12, text: 'answer', updated_at: 1_700_000_100_000 });
    await session.apply({ event: 'commit', rows: [row], stage: 'main' }, 6);
    live = await db.live.get('j1');
    expect(live?.stages).toEqual([]);
    expect(live?.committedRows).toEqual([row]);
    expect(JSON.stringify(live)).not.toContain('secret plan');
    const stored = await db.rows.get(['c1', 'r1']);
    expect(stored?.text).toBe('answer');
    expect(JSON.stringify(stored)).not.toContain('secret plan');

    await session.apply({ event: 'job_done', job_id: 'j1', outcome: { ok: true } }, 7);
    expect(await db.live.get('j1')).toBeUndefined();
    session.dispose();
  });

  it('persists snapshot reasoning replacement and clears it on terminal snapshot', async () => {
    const session = await StreamSession.open({
      jobId: 'j1',
      chatId: 'c1',
      actionId: 'a1',
      operation: 'send',
    });
    await session.apply(startEvent(), 1);
    await session.apply({ event: 'reasoning', stage: 'main', sequence: 1, text: 'old' }, 2);
    await session.apply(
      {
        event: 'snapshot',
        job_id: 'j1',
        state: 'running',
        last_seq: 20,
        stages: [{ stage: 'main', state: 'streaming' }],
        provisional: { main: 'new' },
        reasoning: { main: 'restored reasoning' },
      },
      null,
    );
    let live = await db.live.get('j1');
    expect(live?.stages[0]).toMatchObject({
      text: 'new',
      reasoning: 'restored reasoning',
      reasoningSeq: 0,
    });
    expect(live?.cursors.job).toBe(20);
    expect(await getMeta<number>(jobCursorKey('j1'))).toBe(20);
    await session.apply({ event: 'reasoning', stage: 'main', sequence: 4, text: ' +' }, 21);
    live = await db.live.get('j1');
    expect(live?.stages[0]?.reasoning).toBe('restored reasoning +');
    expect(live?.stages[0]?.reasoningSeq).toBe(4);

    // Terminal replay: snapshot carries no reasoning, then terminal drops the live doc.
    await session.apply(
      {
        event: 'snapshot',
        job_id: 'j1',
        state: 'done',
        last_seq: 22,
        stages: [{ stage: 'main', state: 'done' }],
        reasoning: { main: 'must not persist' },
      },
      22,
    );
    live = await db.live.get('j1');
    expect(live?.stages[0]?.reasoning).toBe('');
    expect(JSON.stringify(live)).not.toContain('must not persist');
    await session.apply({ event: 'job_done', job_id: 'j1' }, 22);
    expect(await db.live.get('j1')).toBeUndefined();
    session.dispose();
  });
});
