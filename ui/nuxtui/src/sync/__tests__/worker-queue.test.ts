import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jsonResponse } from './fixtures';

type DbModule = typeof import('../db');
type OutboxModule = typeof import('../outbox');
type UiStateModule = typeof import('../ui-state');
type WorkerModule = typeof import('../worker');

const ACCOUNT = {
  id: 'acc:1',
  username: 'local',
  is_admin: true,
  active: true,
  has_password: false,
  created_at: 1,
  updated_at: 1,
  revision: 1,
};
const AUTH_STATUS = {
  mode: 'single',
  has_accounts: true,
  user_count: 1,
  login_required: false,
  auto_login: false,
  setup_allowed: false,
  authenticated: true,
  step_up_required: false,
  session_id: 'session-1',
  account: ACCOUNT,
};
const LIMITS = { bytes_per_profile: 1, bytes_per_ui: 1, row_bytes: 1, rows_per_ui: 1 };

class FakePort {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  posted: Array<{ kind?: string }> = [];
  start(): void {}
  close(): void {}
  postMessage(message: unknown): void {
    this.posted.push(structuredClone(message) as { kind?: string });
  }
  send(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }
}

let dbMod: DbModule;
let outbox: OutboxModule;
let uiState: UiStateModule;
let worker: WorkerModule;
/** Every request the queue made, in order. */
let sent: string[];
/** Status for the next save; default 200. */
let saveStatus: () => number;

/** A request the server never finishes: a long generation. */
function openEnded(signal: AbortSignal | null | undefined): Promise<Response> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
      once: true,
    });
  });
}

beforeEach(async () => {
  vi.resetModules();
  dbMod = await import('../db');
  outbox = await import('../outbox');
  uiState = await import('../ui-state');
  await dbMod.clearAllTables();
  await dbMod.setMeta(dbMod.META_ACCOUNT, ACCOUNT);
  await dbMod.setMeta(dbMod.META_MIRROR_SESSION, 'session-1');
  sent = [];
  saveStatus = () => 200;
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/capabilities') {
      return Promise.resolve(jsonResponse({ api_version: '1', build_version: 'test', features: {} }));
    }
    if (url === '/auth/status') return Promise.resolve(jsonResponse(AUTH_STATUS));
    if (url === '/account') return Promise.resolve(jsonResponse({ account: ACCOUNT }));
    if (url === '/ui-state/read') {
      return Promise.resolve(jsonResponse({ ui: 'nuxtui', rows: [], limits: LIMITS }));
    }
    if (url === '/ui-state/events') return openEnded(init?.signal);
    if (url === '/healthz') return Promise.resolve(jsonResponse({ status: 'ok' }));
    if (url.endsWith('/actions')) {
      const { type } = JSON.parse(String(init?.body)) as { type: string };
      sent.push(`${type} ${url}`);
      return type === 'cancel'
        ? Promise.resolve(jsonResponse({ action: { id: 'a1', state: 'done' } }))
        : openEnded(init?.signal);
    }
    if (url.startsWith('/ui-state/nuxtui/')) {
      sent.push(`save ${url.split('/').pop()?.split('?')[0]}`);
      const status = saveStatus();
      return Promise.resolve(
        jsonResponse(status === 200 ? {} : { error: 'busy', code: 'unavailable' }, status),
      );
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  worker = await import('../worker');
});

afterEach(() => {
  worker.stopWorkerRuntime();
  worker.stopFeed();
  worker.stopAllJobTasks();
  vi.unstubAllGlobals();
});

async function boot(): Promise<FakePort> {
  const port = new FakePort();
  worker.attachPort(port as unknown as MessagePort);
  port.send({ kind: 'rpc', id: 'boot', method: 'boot.status' });
  await vi.waitFor(() =>
    expect(port.posted.some((message) => message.kind === 'rpc-result')).toBe(true),
  );
  return port;
}

function generation(chatId: string) {
  return outbox.enqueueIntent({
    messageKey: `chat:${chatId}:send:1`,
    group: `chat:${chatId}:turn`,
    intentKind: 'action-stream',
    method: 'POST',
    path: `/chats/${chatId}/actions`,
    actionType: 'send',
    payload: { text: 'hi' },
    chatId,
  });
}

function save(name: string, group = `ui:${name}`) {
  return outbox.enqueueIntent({
    messageKey: `save:${name}`,
    group,
    intentKind: 'request',
    method: 'DELETE',
    path: uiState.uiStateRowDeletePath({ namespace: 'ui.prefs', key: name }),
  });
}

describe('queue scheduling while generations stream', () => {
  it('still sends saves and Stop when many long generations are open', async () => {
    const port = await boot();
    for (const id of ['c1', 'c2', 'c3', 'c4', 'c5', 'c6']) {
      await generation(id);
      port.send({ kind: 'outbox-nudge' });
      await vi.waitFor(() => expect(sent).toContain(`send /chats/${id}/actions`));
    }
    await save('theme');
    await outbox.enqueueIntent({
      messageKey: 'chat:c1:cancel:1',
      group: 'chat:c1:cancel',
      intentKind: 'action-stream',
      method: 'POST',
      path: '/chats/c1/actions',
      actionType: 'cancel',
      payload: {},
      chatId: 'c1',
    });
    port.send({ kind: 'outbox-nudge' });
    await vi.waitFor(() => {
      expect(sent).toContain('save theme');
      expect(sent).toContain('cancel /chats/c1/actions');
    });
  });

  it('retries a failed save on its own time, not when the generation beside it ends', async () => {
    let failures = 1;
    saveStatus = () => (failures-- > 0 ? 503 : 200);
    await generation('c1');
    await save('theme');
    await boot();
    await vi.waitFor(() => expect(sent.filter((url) => url === 'save theme')).toHaveLength(2), {
      timeout: 3_000,
    });
  });

  it('sends the next row of a group as soon as the one before it settles', async () => {
    await generation('c1');
    await save('first', 'ui:prefs');
    await save('second', 'ui:prefs');
    await boot();
    await vi.waitFor(() => expect(sent).toContain('save second'));
  });

  it('does not spin on a due row that waits behind an open generation', async () => {
    await generation('c1');
    const waiting = await save('later', 'chat:c1:turn');
    await dbMod.db.outbox.update(waiting.seq!, { retryAt: 1 });
    await boot();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const claims = vi.spyOn(dbMod.db.outbox, 'orderBy');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(claims.mock.calls.length).toBeLessThan(3);
    claims.mockRestore();
  });
});

describe('an action clicked while the worker is dead', () => {
  /** `SharedWorker` whose instances reach the worker module only once `alive`. */
  function stubSharedWorker(): { alive: boolean } {
    const state = { alive: false };
    class Port {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onmessageerror = null;
      peer: Port | null = null;
      start(): void {}
      close(): void {}
      postMessage(message: unknown): void {
        const data = structuredClone(message);
        queueMicrotask(() => this.peer?.onmessage?.({ data } as MessageEvent));
      }
    }
    class FakeSharedWorker {
      port = new Port();
      onerror = null;
      constructor() {
        if (!state.alive) return;
        const inner = new Port();
        inner.peer = this.port;
        this.port.peer = inner;
        queueMicrotask(() => worker.attachPort(inner as unknown as MessagePort));
      }
    }
    vi.stubGlobal('SharedWorker', FakeSharedWorker);
    return state;
  }

  it('is stored at once and goes out exactly once after the restart', async () => {
    const shared = stubSharedWorker();
    const { sync } = await import('../facade');
    const client = (await import('../worker-client')).connectWorkerClient();
    try {
      const queued = await sync.sendChat('c1', { text: 'hi' });
      expect(await dbMod.db.outbox.toArray()).toEqual([
        expect.objectContaining({ messageKey: queued.messageKey, state: 'pending' }),
      ]);
      expect(sent).toEqual([]);

      shared.alive = true;
      client.reattach();
      await vi.waitFor(() => expect(sent).toEqual(['send /chats/c1/actions']));
      sync.nudgeOutbox();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(sent).toEqual(['send /chats/c1/actions']);
      expect(await dbMod.db.outbox.count()).toBe(1);
    } finally {
      client.disconnect();
    }
  });

  it('is refused, not stored, once the queue belongs to another session', async () => {
    stubSharedWorker().alive = true;
    const { sync } = await import('../facade');
    const client = (await import('../worker-client')).connectWorkerClient();
    try {
      await vi.waitFor(() => expect(client.session).toBe('session-1'));
      await dbMod.setMeta(dbMod.META_MIRROR_SESSION, 'session-2');
      for (const act of [
        () => sync.sendChat('c1', { text: 'hi' }),
        () => sync.stopChat('c1'),
        () => sync.stopAndSendChat('c1', { text: 'hi' }),
      ]) {
        await expect(act()).rejects.toMatchObject({ name: 'ApiError', code: 'session_ended' });
      }
      expect(await dbMod.db.outbox.count()).toBe(0);
    } finally {
      client.disconnect();
    }
  });
});
