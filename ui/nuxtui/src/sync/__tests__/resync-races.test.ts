import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearAllTables, db } from '../db';
import { StreamSession } from '../streams';
import type { StreamEvent } from '../streams';
import { loadOlderRows, replaceChatFromSnapshot, resyncChat } from '../resync';
import { jsonResponse, makeJob, makeChat, makeChatState, makeRow } from './fixtures';

const chat = makeChat({ id: 'c1' });
beforeEach(clearAllTables);
afterEach(() => vi.unstubAllGlobals());

it('a slow snapshot does not remove a message committed after it was read', async () => {
  const old = makeRow({ id: 'r1', position: 10 });
  await replaceChatFromSnapshot(makeChatState({ chat, rows: [old] }));
  let release!: (value: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((r) => (release = r))));
  const pending = resyncChat('c1');
  await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  const session = await StreamSession.open({ jobId: 'j2', chatId: 'c1', operation: 'send' });
  await session.apply({ event: 'start', job_id: 'j2', action_id: 'a2', operation: 'send',
    stages: [{ stage: 'main', kind: 'main', role: 'assistant', position: 30 }] } as unknown as StreamEvent, 1);
  await session.apply({ event: 'commit', stage: 'boundary', row_id: 'u2', position: 20,
    rows: [makeRow({ id: 'u2', position: 20, role: 'user', text: 'my new message' })] } as unknown as StreamEvent, 2);
  expect(await db.rows.get(['c1', 'u2'])).toBeDefined();
  expect(await db.live.get('j2')).toBeDefined();
  release(jsonResponse(makeChatState({ chat, rows: [old] })));
  // The older answer is dropped and the chat is read once more.
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  expect(await db.live.get('j2'), 'live reply').toBeDefined();
  release(jsonResponse(makeChatState({ chat, rows: [old, makeRow({ id: 'u2', position: 20, role: 'user' })],
    jobs: [makeJob({ id: 'j2', chat_id: 'c1', state: 'running' })] })));
  await pending;
  expect(await db.rows.get(['c1', 'u2']), 'user message').toBeDefined();
  expect(await db.live.get('j2'), 'live reply').toBeDefined();
});

it('history between the stored messages and a newer window can still be loaded', async () => {
  const rows = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => makeRow({ id: `r${from + i}`, position: from + i }));
  const all = rows(1, 150);
  await replaceChatFromSnapshot(makeChatState({ chat, rows: rows(1, 40), has_more_rows: false }));
  await replaceChatFromSnapshot(makeChatState({ chat, rows: rows(101, 150), has_more_rows: true }));
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const q = new URL(url, 'http://x').searchParams;
    const older = all.filter((r) => r.position < Number(q.get('before_position')));
    const limit = Number(q.get('limit'));
    return jsonResponse({ rows: older.slice(-limit), has_more: older.length > limit });
  }));
  // What the chat store does: page from the oldest stored row until no more.
  for (let i = 0; i < 10 && (await db.chats.get('c1'))?.has_more_rows; i++) {
    const oldest = Math.min(...(await db.rows.toArray()).map((r) => r.position));
    await loadOlderRows('c1', oldest);
  }
  const have = new Set((await db.rows.toArray()).map((r) => r.position));
  expect(all.filter((r) => !have.has(r.position)).map((r) => r.position)).toEqual([]);
});
