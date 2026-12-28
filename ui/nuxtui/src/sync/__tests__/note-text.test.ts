import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dropNoteText, noteEdits, NOTE_PAUSE_MS, queueNoteText } from '../actions';
import { clearAllTables, db } from '../db';
import { claimOutboxRows, drainOutbox, enqueueIntent } from '../outbox';
import type { OutboxRow } from '../outbox';
import { getRecordDoc, putRecord } from '../records';
import { createRpcMethods } from '../rpc-methods';
import type { WorkerContext } from '../rpc-methods';
import { ApiError } from '../transport';
import type { StarredListResponse } from '../../contracts/wire.generated';
import { jsonResponse, makeStarredEntry } from './fixtures';

beforeEach(clearAllTables);
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const later = (): number => Date.now() + NOTE_PAUSE_MS + 1;
const names = (rows: OutboxRow[]): (string | undefined)[] => rows.map((row) => row.actionType);
const queueSend = (type = 'send') =>
  enqueueIntent({
    messageKey: type,
    group: `chat:c1:${type === 'draft' ? 'draft' : 'turn'}`,
    intentKind: 'action-stream',
    actionType: type,
    chatId: 'c1',
    payload: {},
  });

describe('queued note text', () => {
  it('keeps one save per note with the latest text and what was typed before it', async () => {
    await queueNoteText('c1', 'n1', { create: true, text: 'R' });
    await queueNoteText('c1', 'n1', { create: true, text: 'Rain' });
    await queueNoteText('c1', 'n1', { create: true, title: 'Weather' });
    await queueNoteText('c1', 'n2', { create: false, text: 'Other' });
    expect(await noteEdits('c1')).toEqual([
      { id: 'n1', create: true, title: 'Weather', text: 'Rain', failed: false, offline: false, message: '' },
      { id: 'n2', create: false, text: 'Other', failed: false, offline: false, message: '' },
    ]);
    expect(await noteEdits('c2')).toEqual([]);
  });

  it('waits for a pause in typing', async () => {
    await queueNoteText('c1', 'n1', { create: false, text: 'Rain' });
    expect(await claimOutboxRows({ now: Date.now() })).toEqual([]);
    expect(names(await claimOutboxRows({ now: later() }))).toEqual(['chats.starred.write']);
  });

  it.each(['send', 'draft'])('goes before a %s of the same chat, without the pause', async (type) => {
    await queueNoteText('c1', 'n1', { create: false, text: 'Rain' });
    await queueSend(type);
    const ran: (string | undefined)[] = [];
    await drainOutbox({
      execute: async (row) => {
        ran.push(row.actionType);
        return { result: {} };
      },
    });
    expect(ran).toEqual(['chats.starred.write', type]);
  });

  it('lets the message go when the server refuses the note', async () => {
    await queueNoteText('c1', 'n1', { create: false, text: 'Rain' });
    await queueSend();
    const ran: (string | undefined)[] = [];
    await drainOutbox({
      execute: async (row) => {
        ran.push(row.actionType);
        if (row.actionType === 'send') return { result: {} };
        throw new ApiError({ status: 400, code: 'validation', message: 'Too long', retryable: false, network: false });
      },
    });
    expect(ran).toEqual(['chats.starred.write', 'send']);
    expect(await noteEdits('c1')).toMatchObject([{ id: 'n1', text: 'Rain', failed: true, message: 'Too long' }]);
  });

  it('keeps text it could not send and says there is no connection', async () => {
    await queueNoteText('c1', 'n1', { create: false, text: 'Rain' });
    await drainOutbox({
      now: later,
      execute: async () => {
        throw new ApiError({ status: 0, code: 'network', message: 'offline', retryable: true, network: true });
      },
    }, { maxRounds: 1 });
    expect(await noteEdits('c1')).toMatchObject([{ text: 'Rain', failed: false, offline: true }]);
  });

  it('forgets the text of a note that goes away', async () => {
    await queueNoteText('c1', 'n1', { create: false, text: 'Rain' });
    await dropNoteText('c1', 'n1');
    expect(await db.outbox.count()).toBe(0);
  });
});

describe('chats.starred.write', () => {
  const ctx = { ready: async () => undefined } as unknown as WorkerContext;
  const stored = makeStarredEntry({ id: 'n1', title: 'Weather', text: 'Sun', revision: 4 });
  const write = (params: Record<string, unknown>) =>
    createRpcMethods()('chats.starred.write', { chatId: 'c1', noteId: 'n1', ...params }, ctx);
  /** Answers note calls in order and everything else (lorebook re-reads) with an empty list. */
  function serve(...answers: Response[]): { method: string; body: unknown }[] {
    const calls: { method: string; body: unknown }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (!url.includes('/starred')) return jsonResponse({ books: [], book: { id: 'cb1' }, entries: [] });
      calls.push({ method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined });
      return answers.shift() ?? jsonResponse({ error: 'unexpected', code: 'internal' }, 500);
    });
    return calls;
  }

  it('creates a new note under the id the browser gave it', async () => {
    const calls = serve(jsonResponse({ note: stored }));
    await write({ create: true, text: ' Sun ' });
    expect(calls[0]).toEqual({
      method: 'POST',
      body: { id: 'n1', entry_id: '', lorebook_id: '', book_scope: '', title: '', text: 'Sun', comment: '' },
    });
  });

  it('updates the note when only the answer to its creation was lost', async () => {
    const calls = serve(
      jsonResponse({ error: 'exists', code: 'conflict', current: stored }, 409),
      jsonResponse({ note: { ...stored, text: 'Rain', revision: 5 } }),
    );
    await write({ create: true, text: 'Rain' });
    expect(calls[1]).toEqual({ method: 'PATCH', body: { text: 'Rain', expected_revision: 4 } });
  });

  it('lays the typed text over a change made elsewhere', async () => {
    await putRecord('starred', 'c1', { notes: [stored] });
    const calls = serve(
      jsonResponse({ error: 'changed', code: 'conflict', current: { ...stored, revision: 9 } }, 409),
      jsonResponse({ note: { ...stored, text: 'Rain', revision: 10 } }),
    );
    await write({ create: false, text: 'Rain' });
    expect(calls.map((call) => call.body)).toEqual([
      { text: 'Rain', expected_revision: 4 },
      { text: 'Rain', expected_revision: 9 },
    ]);
    const cached = await getRecordDoc<StarredListResponse>('starred', 'c1');
    expect(cached?.data.notes?.[0]).toMatchObject({ text: 'Rain', revision: 10 });
  });

  it('never sends an empty text, and says so when the note is gone', async () => {
    await putRecord('starred', 'c1', { notes: [stored] });
    const calls = serve(jsonResponse({ notes: [] }));
    await write({ create: false, text: '  ' });
    expect(calls).toEqual([]);
    await putRecord('starred', 'c1', { notes: [] });
    await expect(write({ create: false, text: 'Rain' })).rejects.toMatchObject({ status: 404 });
  });
});
