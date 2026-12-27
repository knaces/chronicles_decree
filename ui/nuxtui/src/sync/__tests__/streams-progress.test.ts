import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { db } from '../db';
import { applyStreamEvent, createLiveState, parseStreamFrame, StreamSession } from '../streams';
import type { StreamEvent } from '../streams';

const fresh = () => createLiveState({ jobId: 'j1', chatId: 'c1' });
const image = { event: 'artifact', kind: 'image', row: { id: 'img1' } } as unknown as StreamEvent;
const removed = { kind: 'image_deleted', row: { id: 'img1' } };

describe('stage progress and replaced pictures', () => {
  it('reads progress frames', () => {
    const parsed = parseStreamFrame({ id: '4', event: 'progress', data: '{"stages_total":3}' });
    expect(parsed?.event).toEqual({ event: 'progress', stages_total: 3 });
  });

  // The picture's tile finds its job by this id.
  it('notes on the job which picture it makes, with its progress', async () => {
    const session = await StreamSession.open({ jobId: 'p1', chatId: 'c1', operation: 'image' });
    await session.apply(image, 1);
    await session.apply({ event: 'progress', image_percent: 40 }, 2);
    session.dispose();
    expect(await db.jobs.get('p1')).toMatchObject({ kind: 'image', image_id: 'img1', image_percent: 40 });
  });

  it('removes a replaced picture from the job and the mirror', () => {
    const withImage = applyStreamEvent(fresh(), image).state;
    const result = applyStreamEvent(withImage, { event: 'artifact', ...removed } as unknown as StreamEvent);
    expect(result.state.artifacts).toEqual([]);
    expect(result.effects).toContainEqual({ type: 'delete-image', id: 'img1' });
  });

  it('names an action the job queued by itself, live and in a snapshot', () => {
    const action = { type: 'image', payload: { mode: 'scene' }, idempotency_key: 'k1' };
    const artifact = { kind: 'action', row: action };
    const live = applyStreamEvent(fresh(), { event: 'artifact', ...artifact } as unknown as StreamEvent);
    expect(live.effects).toEqual([{ type: 'follow-action', action }]);
    expect(live.state.artifacts).toEqual([]);
    const snapshot = { event: 'snapshot', job_id: 'j1', state: 'running', last_seq: 3, stages: [], artifacts: [artifact] };
    expect(applyStreamEvent(fresh(), snapshot as unknown as StreamEvent).effects).toEqual([{ type: 'follow-action', action }]);
  });

  it('applies a snapshot that adds then removes a picture, in order', () => {
    const snapshot = {
      event: 'snapshot',
      job_id: 'j1',
      state: 'running',
      last_seq: 5,
      stages: [],
      artifacts: [{ kind: 'image', row: { id: 'img1' } }, removed],
    } as unknown as StreamEvent;
    const result = applyStreamEvent(fresh(), snapshot);
    expect(result.state.artifacts).toEqual([]);
    expect(result.effects.map((effect) => effect.type)).toEqual(['upsert-image', 'delete-image']);
  });

  it('keeps spoken parts by position, also when a repeated sentence reuses its audio', () => {
    const part = (n: number, id: string) =>
      ({ event: 'artifact', kind: 'audio', row: { id, row_id: 'r1', part: n, parts: 3 } }) as unknown as StreamEvent;
    const events = [part(0, 'a'), part(1, 'b'), part(2, 'a'), part(1, 'b')];
    const state = events.reduce((prev, event) => applyStreamEvent(prev, event).state, fresh());
    const ids = state.artifacts.map((doc) => (doc.kind === 'audio' ? `${doc.row.part}${doc.row.id}` : ''));
    expect(ids.sort()).toEqual(['0a', '1b', '2a']);
  });
});
