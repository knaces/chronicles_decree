import { describe, expect, it } from 'vitest';
import { applyStreamEvent, createLiveState, parseStreamFrame } from '../streams';
import type { StreamEvent } from '../streams';

const fresh = () => createLiveState({ jobId: 'j1', chatId: 'c1' });
const image = { event: 'artifact', kind: 'image', row: { id: 'img1' } } as unknown as StreamEvent;
const removed = { kind: 'image_deleted', row: { id: 'img1' } };

describe('stage progress and replaced pictures', () => {
  it('reads progress frames', () => {
    const parsed = parseStreamFrame({ id: '4', event: 'progress', data: '{"stages_total":3}' });
    expect(parsed?.event).toEqual({ event: 'progress', stages_total: 3 });
  });

  it('removes a replaced picture from the job and the mirror', () => {
    const withImage = applyStreamEvent(fresh(), image).state;
    const result = applyStreamEvent(withImage, { event: 'artifact', ...removed } as unknown as StreamEvent);
    expect(result.state.artifacts).toEqual([]);
    expect(result.effects).toContainEqual({ type: 'delete-image', id: 'img1' });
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
});
