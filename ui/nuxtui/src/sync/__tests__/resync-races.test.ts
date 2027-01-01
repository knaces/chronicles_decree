import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearAllTables, db } from '../db';
import { StreamSession } from '../streams';
import type { StreamEvent } from '../streams';
import { loadOlderImages, loadOlderRows, replaceChatFromSnapshot, resyncChat } from '../resync';
import { jsonResponse, makeJob, makeChat, makeChatState, makeImage, makeRow } from './fixtures';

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

/** Answers each request only when told to, in the order they were made. */
function heldAnswers(): Array<(body: unknown) => void> {
  const answers: Array<(body: unknown) => void> = [];
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((r) => answers.push((body) => r(jsonResponse(body))))));
  return answers;
}

it('a model that thinks for long does not keep a resync waiting', async () => {
  await replaceChatFromSnapshot(makeChatState({ chat, rows: [makeRow({ id: 'r1', position: 10 })] }));
  const session = await StreamSession.open({ jobId: 'j2', chatId: 'c1', operation: 'send' });
  await session.apply({ event: 'start', job_id: 'j2', action_id: 'a2', operation: 'send',
    stages: [{ stage: 'main', kind: 'main', role: 'assistant', position: 30 }] } as unknown as StreamEvent, 1);
  const answers = heldAnswers();
  const pending = resyncChat('c1');
  await vi.waitFor(() => expect(answers).toHaveLength(1));
  await session.apply({ event: 'reasoning', stage: 'main', sequence: 1, text: 'hm' } as unknown as StreamEvent, 2);
  answers[0]!(makeChatState({ chat, rows: [makeRow({ id: 'r1', position: 10 })],
    jobs: [makeJob({ id: 'j2', chat_id: 'c1', state: 'running' })] }));
  await pending;
  expect(fetch).toHaveBeenCalledTimes(1);
  expect((await db.live.get('j2'))?.stages[0]?.reasoning).toBe('hm');
});

it('a slow page of older messages does not bring back a deleted one or undo an edit', async () => {
  const row = (n: number, text = `r${n}`) => makeRow({ id: `r${n}`, position: n, text });
  await replaceChatFromSnapshot(makeChatState({ chat, rows: [row(3)], has_more_rows: true }));
  const answers = heldAnswers();
  const page = loadOlderRows('c1', 3);
  await vi.waitFor(() => expect(answers).toHaveLength(1));
  // Another window deleted r1 and edited r2; its resync is faster than the page.
  await replaceChatFromSnapshot(makeChatState({ chat, rows: [row(2, 'edited'), row(3)], has_more_rows: false }));
  answers[0]!({ rows: [row(1), row(2)], has_more: false });
  await vi.waitFor(() => expect(answers).toHaveLength(2));
  answers[1]!({ rows: [row(2, 'edited')], has_more: false });
  await page;
  expect((await db.rows.toArray()).sort((a, b) => a.position - b.position).map((r) => r.text)).toEqual(['edited', 'r3']);
});

it('a browser that sees a chat for the first time can load its older pictures', async () => {
  const image = (n: number) => makeImage({ id: `i${n}`, position: n });
  await replaceChatFromSnapshot(makeChatState({ chat, images: [image(3)], has_more_images: true }));
  expect((await db.chats.get('c1'))?.has_more_images).toBe(true);
  vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ images: [image(1), image(2)], has_more: false, next_before_position: 1 })));
  await loadOlderImages('c1', 3);
  expect((await db.chats.get('c1'))?.has_more_images).toBe(false);
  // Pictures that came meanwhile leave a gap to the stored ones, which go.
  await replaceChatFromSnapshot(makeChatState({ chat, images: [image(8), image(9)], has_more_images: true }));
  expect((await db.images.toArray()).map((i) => i.id).sort()).toEqual(['i8', 'i9']);
});
