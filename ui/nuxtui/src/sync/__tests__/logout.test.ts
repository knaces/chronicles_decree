import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jsonResponse } from './fixtures';

const ACCOUNT = {
  id: 'acc:1',
  username: 'ana',
  is_admin: false,
  active: true,
  has_password: true,
  idle_logout_minutes: 15,
  created_at: 1,
  updated_at: 1,
  revision: 1,
};
const MINUTE = 60_000;

let db: typeof import('../db');
let worker: typeof import('../worker');
let kept: { chats: Record<string, string> } | null;
let calls: string[];
/** Whether the server takes drafts. */
let keeps: boolean;

function row(): Record<string, unknown> {
  return { ui: 'nuxtui-kept', namespace: 'chat', key: 'drafts', scope: 'ui', bytes: 1, value: kept, revision: 1, schema_version: 1, updated_at: 1 };
}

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
    return jsonResponse({ ui: 'nuxtui', rows: [], limits: { bytes_per_profile: 1, bytes_per_ui: 1, row_bytes: 1, rows_per_ui: 1 } });
  }
  if (url.startsWith('/ui-state/nuxtui-kept/')) {
    if (method === 'PUT') {
      if (!keeps) return jsonResponse({ code: 'internal', error: 'no room' }, 500);
      kept = JSON.parse(String(init?.body)).value;
      return jsonResponse(row());
    }
    if (method === 'DELETE') kept = null;
    else if (!kept) return jsonResponse({ code: 'not_found', error: 'not found' }, 404);
    else return jsonResponse(row());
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
  kept = null;
  keeps = true;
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
    expect(kept).toEqual({ chats: { c1: 'half a thought' } });
    expect(calls).toContain('POST /auth/logout');
    const after = await reopened();
    for (const table of after.db.tables) expect(await table.count(), table.name).toBe(0);
  });

  it('gives the drafts back at the next login and keeps no copy', async () => {
    kept = { chats: { c1: 'half a thought' } };
    await worker.refreshAuth();
    expect((await db.db.drafts.get('chat:c1'))?.text).toBe('half a thought');
    expect(kept).toBeNull();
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
    expect(kept).toEqual({ chats: { c1: 'half a thought' } });
    const after = await reopened();
    for (const table of after.db.tables) expect(await table.count(), table.name).toBe(0);
  });
});
