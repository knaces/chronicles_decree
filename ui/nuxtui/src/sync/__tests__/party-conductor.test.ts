import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PartyRun } from '../../shared/party-run';
import { clearAllTables, db, getMeta, setMeta } from '../db';
import { createPartyConductor, holdPartyForVoice, partyRunKey, releasePartyVoice, pausePartyRun, startPartyRun, watchPartyChat } from '../party-conductor';
import type { PartyConductor } from '../party-conductor';
import { makeChat, makeRow, makeSettings } from './fixtures';

let conductor: PartyConductor;
const run = (): Promise<PartyRun | undefined> => getMeta<PartyRun>(partyRunKey('c1'));
const asked = () => db.outbox.where('group').equals('chat:c1:turn').toArray();

async function addRow(position: number, change: Record<string, unknown>): Promise<void> {
  await db.rows.put({ ...makeRow({ id: `r${position}`, position, ...change }), chatId: 'c1' } as never);
}

/** Members a and b take turns. */
const pick = vi.fn(async () => {
  const newest = (await db.rows.where('chatId').equals('c1').sortBy('position')).at(-1)!;
  const id = newest.member_id === 'a' ? 'b' : 'a';
  return { after_row_id: newest.id, member_id: id, name: id.toUpperCase(), line: [] };
});

/** The queue as the worker drains it: the reply lands, then its record settles. */
async function answer(text = 'x', result: Record<string, unknown> = { kind: 'done' }): Promise<void> {
  const row = await vi.waitFor(async () => {
    const open = (await asked()).find((one) => one.state === 'pending');
    if (!open) throw new Error('nothing asked');
    return open;
  });
  const { member_ids: members } = row.payload as { member_ids: string[] };
  const count = await db.rows.count();
  if (text) await addRow(count, { text, member_id: members[0], origin: 'party' });
  await db.outbox.update(row.seq!, { state: 'done', result });
}

beforeEach(async () => {
  await clearAllTables();
  pick.mockClear();
  const settings = makeSettings({ values: { chat_type: 'party', 'party.chat.reading_speed': 0, 'party.chat.reply_limit': 3 } });
  await db.chats.put({ ...makeChat(), settings } as never);
  await addRow(0, { role: 'user', text: 'Hello' });
  await watchPartyChat('c1');
  conductor = createPartyConductor({ pick, queued: () => undefined });
});
afterEach(() => conductor.stop());

it('queues one reply at a time up to the limit', async () => {
  await conductor.start();
  await startPartyRun('c1');
  for (let i = 0; i < 3; i += 1) await answer();
  await vi.waitFor(async () => expect((await run())?.paused).toBe('limit'));
  const payloads = (await asked()).map((row) => row.payload);
  expect(payloads).toEqual([
    { member_ids: ['a'], after_row_id: 'r0' },
    { member_ids: ['b'], after_row_id: 'r1' },
    { member_ids: ['a'], after_row_id: 'r2' },
  ]);
});

it('lets nobody write ahead of a voice that reads', async () => {
  await conductor.start();
  await startPartyRun('c1');
  await vi.waitFor(async () => expect(await asked()).toHaveLength(1));
  await holdPartyForVoice('c1');
  await answer();
  await vi.waitFor(async () => expect((await run())?.next?.afterRowId).toBe('r1'));
  expect(await asked()).toHaveLength(1);
  await releasePartyVoice('c1', 'r1');
  await vi.waitFor(async () => expect(await asked()).toHaveLength(2));
});

it('starts nobody after a pause while a reply is written', async () => {
  await conductor.start();
  await startPartyRun('c1');
  await vi.waitFor(async () => expect(await asked()).toHaveLength(1));
  await pausePartyRun('c1');
  await answer();
  await vi.waitFor(async () => expect((await run())?.asked).toBeNull());
  expect(await asked()).toHaveLength(1);
  expect((await run())?.paused).toBe('user');
});

it('says why when a reply fails', async () => {
  await conductor.start();
  await startPartyRun('c1');
  await answer('', { kind: 'done', outcome: { attempt_errors: [{ message: 'No credit left' }] } });
  await vi.waitFor(async () => expect(await run()).toMatchObject({ paused: 'error', error: 'No credit left' }));
});

it('pauses without an error when the server stopped, and Go on asks again', async () => {
  await conductor.start();
  await startPartyRun('c1');
  await answer('', { kind: 'error', code: 'job_lost', error: 'lost' });
  await vi.waitFor(async () => expect(await run()).toMatchObject({ paused: 'user', error: null, next: { memberId: 'a' } }));
  await startPartyRun('c1');
  await vi.waitFor(async () => expect(await asked()).toHaveLength(2));
});

it('is not held by a refused ask once it goes on', async () => {
  await conductor.start();
  await startPartyRun('c1');
  const row = await vi.waitFor(async () => {
    const [one] = await asked();
    if (!one) throw new Error('nothing asked');
    return one;
  });
  await db.outbox.update(row.seq!, { state: 'failed', error: { name: 'ApiError', message: 'No member', code: 'validation' } as never });
  await vi.waitFor(async () => expect(await run()).toMatchObject({ paused: 'error', error: 'No member' }));
  await startPartyRun('c1');
  await vi.waitFor(async () => expect((await asked()).map((one) => one.state)).toEqual(['pending']));
});

it('does not go on by itself after the app was closed', async () => {
  await startPartyRun('c1');
  const stored = (await db.meta.get(partyRunKey('c1')))!;
  await db.meta.put({ ...stored, updatedAt: Date.now() - 60_000 });
  await conductor.start();
  expect((await run())?.paused).toBe('restart');
  expect(pick).not.toHaveBeenCalled();
  await setMeta('unrelated', 1);
  expect(await asked()).toHaveLength(0);
});

/** The next answer about who is next, given by the test. */
function heldPick() {
  let give!: (next: Awaited<ReturnType<typeof pick>>) => void;
  pick.mockImplementationOnce(() => new Promise((resolve) => (give = resolve)));
  return (next: { after_row_id: string; member_id: string; name: string }) => give({ ...next, line: [] });
}

it('drops an answer about who is next once the user wrote or asked again', async () => {
  const give = heldPick();
  await conductor.start();
  await startPartyRun('c1');
  await vi.waitFor(() => expect(pick).toHaveBeenCalledTimes(1));
  await addRow(1, { role: 'user', text: 'Wait, b?' });
  await startPartyRun('c1');
  give({ after_row_id: 'r0', member_id: 'b', name: 'B' });
  await vi.waitFor(async () => expect(await asked()).toHaveLength(1));
  expect((await asked())[0]!.payload).toEqual({ member_ids: ['a'], after_row_id: 'r1' });
});

it('does not pause because nobody answers an older message', async () => {
  const give = heldPick();
  await conductor.start();
  await startPartyRun('c1');
  await vi.waitFor(() => expect(pick).toHaveBeenCalledTimes(1));
  await addRow(1, { role: 'user', text: 'And now?' });
  give({ after_row_id: 'r0', member_id: '', name: '' });
  await vi.waitFor(async () => expect(await asked()).toHaveLength(1));
  expect((await run())?.paused).toBeNull();
});
