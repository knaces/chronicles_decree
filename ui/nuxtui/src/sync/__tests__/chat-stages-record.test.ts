import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllTables, db } from '../db';
import { removeChatLocal, replaceChatFromSnapshot } from '../resync';
import { makeChatState } from './fixtures';

beforeEach(async () => {
  await clearAllTables();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('chat_stages mirror', () => {
  it('replaces overlay stages from the state snapshot and removes them with the chat', async () => {
    const state = makeChatState({
      stages: [
        {
          stage: 'main',
          position: 20,
          row_id: 'r2',
          row_revision: 2,
          candidates: ['first', 'second'],
          selected: 1,
          dirty: false,
        },
      ],
    });
    await replaceChatFromSnapshot(state);
    const doc = await db.records.get(['chat_stages', 'c1']);
    expect(doc?.data).toEqual(state.stages);

    const next = makeChatState({
      stages: [
        {
          stage: 'main',
          position: 20,
          row_id: 'r2',
          row_revision: 2,
          candidates: ['second'],
          selected: 0,
          dirty: false,
        },
      ],
    });
    await replaceChatFromSnapshot(next);
    const updated = await db.records.get(['chat_stages', 'c1']);
    expect(updated?.data).toEqual(next.stages);

    await removeChatLocal('c1');
    expect(await db.records.get(['chat_stages', 'c1'])).toBeUndefined();
  });
});
