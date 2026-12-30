import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jsonResponse } from './fixtures';

const ACCOUNT = {
  id: 'acc:1',
  username: 'ana',
  is_admin: false,
  active: true,
  has_password: true,
  idle_logout_minutes: 15,
  ui: '',
  media_limit_bytes: 0,
  created_at: 1,
  updated_at: 1,
  revision: 1,
};
const MINUTE = 60_000;

let db: typeof import('../db');
let worker: typeof import('../worker');
/** Drafts on the server by the browser they were typed in. */
let kept: Record<string, { value: { chats: Record<string, string> }; updated_at: number }>;
let calls: string[];
/** Whether the server takes drafts. */
let keeps: boolean;
/** Whether the server gives them back. */
let gives: boolean;

function row(key: string): Record<string, unknown> {
  return { ui: 'nuxtui-kept', namespace: 'chat', key, scope: 'ui', bytes: 1, revision: 1, schema_version: 1, ...kept[key] };
}

const keptChats = (): unknown[] => Object.values(kept).map(({ value }) => value.chats);

async function serve(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input);
  const method = init?.method ?? 'GET';
  calls.push(`${method} ${url}`);
  if (url === '/capabilities') return jsonResponse({ api_version: '1', build_version: 'test', features: {} });
  if (url === '/auth/status') {
    return jsonResponse({
      mode: 'multi', has_accounts: true, user_count: 2, login_required: true, auto_login: false,
      setup_allowed: false, authenticated: true, step_up_required: false, account: ACCOUNT,
    });
  }
  if (url === '/account') return jsonResponse({ account: ACCOUNT });
  if (url === '/ui-state/read') {
    const { ui } = JSON.parse(String(init?.body));
    if (ui === 'nuxtui-kept' && !gives) return jsonResponse({ code: 'internal', error: 'broken' }, 500);
    const rows = ui === 'nuxtui-kept' ? Object.keys(kept).map(row) : [];
    return jsonResponse({ ui, rows, limits: { bytes_per_profile: 1, bytes_per_ui: 1, row_bytes: 1, rows_per_ui: 1 } });
  }
  if (url.startsWith('/ui-state/nuxtui-kept/')) {
    const key = decodeURIComponent(url.split('?')[0].split('/').pop()!);
    if (method === 'PUT') {
      if (!keeps) return jsonResponse({ code: 'internal', error: 'no room' }, 500);
      kept[key] = { value: JSON.parse(String(init?.body)).value, updated_at: Date.now() };
      return jsonResponse(row(key));
    }
    if (method === 'DELETE') delete kept[key];
    return jsonResponse({});
  }
  if (url === '/ui-state/events') {
    return new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('', 'AbortError'))));
  }
  return jsonResponse({});
}

async function start(): Promise<void> {
  vi.resetModules();
  db = await import('../db');
  worker = await import('../worker');
}

/** The database after the worker closed it. */
async function reopened(): Promise<typeof import('../db')> {
  vi.resetModules();
  return import('../db');
}

beforeEach(async () => {
  kept = {};
  keeps = true;
  gives = true;
  calls = [];
  vi.stubGlobal('fetch', vi.fn(serve));
  await start();
  await db.clearAllTables();
});

afterEach(async () => {
  await worker.retire();
  vi.unstubAllGlobals();
});

describe('logging out', () => {
  it('keeps typed drafts on the server, ends the session and leaves an empty database', async () => {
    await worker.refreshAuth();
    await db.db.drafts.put({ key: 'chat:c1', chatId: 'c1', text: 'half a thought', updatedAt: 1 });
    expect(await worker.logout({ force: false })).toEqual({ left: null });
    await worker.retire();
    expect(keptChats()).toEqual([{ c1: 'half a thought' }]);
    expect(calls).toContain('POST /auth/logout');
    const after = await reopened();
    // The browser's own name is all that stays.
    expect((await after.db.meta.toArray()).map(({ key }) => key)).toEqual([after.META_BROWSER_ID]);
    for (const table of after.db.tables) if (table.name !== 'meta') expect(await table.count(), table.name).toBe(0);
  });

  /** Type into c1 and log out, then start the worker of the next login. */
  async function leaveWith(text: string): Promise<void> {
    await worker.refreshAuth();
    await db.db.drafts.put({ key: 'chat:c1', chatId: 'c1', text, updatedAt: 1 });
    expect(await worker.logout({ force: false })).toEqual({ left: null });
    await worker.retire();
    await start();
  }

  it('gives the drafts back at the next login and keeps no copy', async () => {
    await leaveWith('half a thought');
    await worker.refreshAuth();
    expect((await db.db.drafts.get('chat:c1'))?.text).toBe('half a thought');
    expect(kept).toEqual({});
  });

  it('leaves the drafts of another browser alone, until they are old', async () => {
    const day = 24 * 60 * MINUTE;
    kept = {
      other: { value: { chats: { c1: 'typed on the phone' } }, updated_at: Date.now() - 29 * day },
      gone: { value: { chats: { c1: 'typed long ago' } }, updated_at: Date.now() - 31 * day },
    };
    await leaveWith('half a thought');
    expect(kept.other.value).toEqual({ chats: { c1: 'typed on the phone' } });
    await worker.refreshAuth();
    expect((await db.db.drafts.get('chat:c1'))?.text).toBe('half a thought');
    expect(Object.keys(kept)).toEqual(['other']);
  });

  it('asks again for drafts that could not be read, and replaces them by no later log out', async () => {
    await leaveWith('half a thought');
    gives = false;
    await worker.refreshAuth();
    expect(await db.db.drafts.count()).toBe(0);
    await db.db.drafts.put({ key: 'chat:c2', chatId: 'c2', text: 'another one', updatedAt: 1 });
    expect(await worker.logout({ force: false })).toEqual({ left: { unsent: 0, drafts: 1, documents: 0 } });
    gives = true;
    expect(await worker.logout({ force: false })).toEqual({ left: null });
    expect(keptChats()).toEqual([{ c1: 'half a thought', c2: 'another one' }]);
  });

  it('stays logged in and says what would be lost, until told to go on', async () => {
    await worker.refreshAuth();
    keeps = false;
    await db.db.drafts.put({ key: 'chat:c1', chatId: 'c1', text: 'half a thought', updatedAt: 1 });
    await db.db.outbox.add({
      messageKey: 'k', group: 'chat:c1:turn', chatId: 'c1', intentKind: 'action-stream', state: 'failed',
      attempts: 1, createdAt: 1, updatedAt: 1,
    });
    expect(await worker.logout({ force: false })).toEqual({ left: { unsent: 1, drafts: 1, documents: 0 } });
    expect(calls).not.toContain('POST /auth/logout');
    expect(await db.db.drafts.count()).toBe(1);
    expect(await worker.logout({ force: true })).toEqual({ left: null });
  });
});

describe('logging out with another interface in use', () => {
  /** The database of a copy made from another version, with other tables. */
  async function otherInterface(): Promise<Dexie> {
    const other = new Dexie('my-ui-ui-v3');
    other.version(1).stores({ meta: 'key', drafts: 'key', outbox: '++seq', extra: 'id' });
    await other.open();
    await other.table('meta').bulkPut([{ key: 'browser:id', value: 'b' }, { key: 'auth:account', value: ACCOUNT }]);
    await other.table('drafts').put({ key: 'chat:c9', chatId: 'c9', text: 'typed there' });
    await other.table('outbox').add({ intentKind: 'action', state: 'failed' });
    await other.table('extra').put({ id: 'x' });
    return other;
  }

  it('counts what it has not sent, and empties it as well', async () => {
    const other = await otherInterface();
    await worker.refreshAuth();
    expect(await worker.logout({ force: false })).toEqual({ left: { unsent: 1, drafts: 1, documents: 0 } });
    expect(await other.table('drafts').count()).toBe(1);
    expect(await worker.logout({ force: true })).toEqual({ left: null });
    await worker.retire();
    expect(await other.table('meta').toCollection().primaryKeys()).toEqual(['browser:id']);
    for (const name of ['drafts', 'outbox', 'extra']) expect(await other.table(name).count(), name).toBe(0);
    await other.delete();
  });
});

describe('logging out after inactivity', () => {
  it('leaves a used browser alone and reports the use', async () => {
    await worker.refreshAuth();
    await db.setMeta(db.META_LAST_ACTIVE, Date.now() - MINUTE);
    await worker.checkIdle();
    expect(calls).toContain('POST /account/activity');
    expect(calls.some((call) => call.includes('/auth/logout'))).toBe(false);
  });

  it('logs out and empties the database once the time is over', async () => {
    await worker.refreshAuth();
    await db.db.drafts.put({ key: 'chat:c1', chatId: 'c1', text: 'half a thought', updatedAt: 1 });
    await db.setMeta(db.META_LAST_ACTIVE, Date.now() - 16 * MINUTE);
    await worker.checkIdle();
    expect(calls).toContain('POST /auth/logout?reason=inactive');
    expect(keptChats()).toEqual([{ c1: 'half a thought' }]);
    const after = await reopened();
    // The browser's own name is all that stays.
    expect((await after.db.meta.toArray()).map(({ key }) => key)).toEqual([after.META_BROWSER_ID]);
    for (const table of after.db.tables) if (table.name !== 'meta') expect(await table.count(), table.name).toBe(0);
  });
});
