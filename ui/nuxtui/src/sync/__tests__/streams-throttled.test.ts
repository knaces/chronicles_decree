import 'fake-indexeddb/auto';
import { beforeEach, expect, it } from 'vitest';
import { clearAllTables, db } from '../db';
import { StreamSession } from '../streams';
import type { StreamEvent } from '../streams';

beforeEach(clearAllTables);
it('a job stops reading as waiting once text arrives after a mid-job provider wait', async () => {
  const s = await StreamSession.open({ jobId: 'j1', chatId: 'c1', operation: 'send' });
  const ev = (e: unknown, n: number) => s.apply(e as StreamEvent, n);
  await ev({ event: 'start', job_id: 'j1', action_id: 'a1', operation: 'send', stages: [
    { stage: 'main', kind: 'main', role: 'assistant', position: 10 },
    { stage: 'party:1', kind: 'party', role: 'assistant', position: 11 }] }, 1);
  await ev({ event: 'stage', stage: 'party:1', state: 'start' }, 2);
  await ev({ event: 'throttled', job_id: 'j1', attempt: 1, retry_after: 2, network: false }, 3);
  expect((await db.jobs.get('j1'))?.throttled).toBe(true);
  await ev({ event: 'delta', stage: 'party:1', sequence: 1, text: 'Hello' }, 4);
  await s.flush();
  expect((await db.live.get('j1'))?.status).toBe('running');
  expect((await db.jobs.get('j1'))?.throttled).toBe(false);
});
