import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jsonResponse, makeAction, makeChatState, makeJob, makeRow } from './fixtures';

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
  idle_logout_minutes: 0,
  ui: '',
  media_limit_bytes: 0,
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

/** Answers by `METHOD /path`, for the routes one test needs. */
let routes: Record<string, (init?: RequestInit) => Promise<Response>>;
/** Answer to a favorite toggle; default accepts it. */
let favorite: (init?: RequestInit) => Promise<Response>;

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
  routes = {};
  favorite = () => Promise.resolve(jsonResponse({ favorite: true }));
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const route = routes[`${init?.method ?? 'GET'} ${url}`];
    if (route) return route(init);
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
    if (url.endsWith('/favorite')) {
      sent.push(`favorite ${JSON.parse(String(init?.body)).favorite}`);
      return favorite(init);
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  worker = await import('../worker');
});

afterEach(async () => {
  // Ends it as the app does; a worker left running sends rows of the next test.
  await worker.retire();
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

describe('a save that waits for its answer', () => {
  type Sync = (typeof import('../facade'))['sync'];
  type Client = import('../worker-client').WorkerClient;
  let sync: Sync;
  let client: Client;
  let shared: { alive: boolean };
  const star = (on = true) => sync.library.setFavorite('character', 'ch1', on);
  const refuse = (status: number, body: object) => () =>
    Promise.resolve(jsonResponse(body, status));

  beforeEach(async () => {
    shared = stubSharedWorker();
    shared.alive = true;
    ({ sync } = await import('../facade'));
    client = (await import('../worker-client')).connectWorkerClient();
    await vi.waitFor(() => expect(client.latestStatus?.state).toBe('authenticated'));
  });
  afterEach(() => {
    vi.useRealTimers();
    client.disconnect();
  });

  it('returns the answer, updates the mirror, and leaves no row', async () => {
    await expect(star()).resolves.toEqual({ favorite: true });
    expect((await dbMod.db.records.get(['favorites', 'character']))?.data).toEqual({ ids: ['ch1'] });
    expect(await dbMod.db.outbox.count()).toBe(0);
  });

  it('keeps the order of saves of one record', async () => {
    await Promise.all([star(true), star(false)]);
    expect(sent).toEqual(['favorite true', 'favorite false']);
    expect((await dbMod.db.records.get(['favorites', 'character']))?.data).toEqual({ ids: [] });
  });

  it.each([
    ['a conflict with the current record', 409, { code: 'conflict', current: { id: 'ch1', revision: 7 } }],
    ['a validation error with its details', 422, { code: 'validation', details: { field: 'name' } }],
  ])('rejects with %s', async (_name, status, body) => {
    favorite = refuse(status, { error: 'refused', ...body });
    await expect(star()).rejects.toMatchObject({ name: 'ApiError', status, message: 'refused', ...body });
    expect(await dbMod.db.outbox.count()).toBe(0);
    expect(await dbMod.db.records.get(['favorites', 'character'])).toBeUndefined();
  });

  it('asks for the password like a direct call and goes through afterwards', async () => {
    favorite = refuse(403, { error: 'verify', code: 'step_up_required' });
    const { isStepUpRequired } = await import('../transport');
    expect(isStepUpRequired(await star().catch((err: unknown) => err))).toBe(true);
    favorite = refuse(200, { favorite: true });
    await expect(star()).resolves.toEqual({ favorite: true });
  });

  it.each([
    ['no network', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a server error', refuse(503, { error: 'busy', code: 'unavailable' })],
  ])('gives up on the first failure: %s', async (_name, answer) => {
    favorite = answer;
    await expect(star()).rejects.toMatchObject({ name: 'ApiError', retryable: true });
    expect(await dbMod.db.outbox.count()).toBe(0);
    expect(sent).toHaveLength(1);
  });

  it('is sent and retried by the queue when its window is gone', async () => {
    const { queueSave } = await import('../actions');
    favorite = refuse(503, { error: 'busy', code: 'unavailable' });
    const seq = await queueSave('library.favorite.set', { kind: 'character', id: 'ch1', favorite: true }, 'r');
    sync.nudgeOutbox();
    await vi.waitFor(async () => expect((await dbMod.db.outbox.get(seq))?.attempts).toBe(1));
    favorite = refuse(200, { favorite: true });
    await vi.waitFor(async () => expect((await dbMod.db.outbox.get(seq))?.state).toBe('done'), {
      timeout: 3_000,
    });
    expect((await dbMod.db.records.get(['favorites', 'character']))?.data).toEqual({ ids: ['ch1'] });
  });

  it('does not hold later saves of the record behind a refused one nobody waited for', async () => {
    const { queueSave } = await import('../actions');
    favorite = refuse(404, { error: 'gone', code: 'not_found' });
    const seq = await queueSave(
      'library.favorite.set',
      { kind: 'character', id: 'ch1', favorite: true },
      'record:character:ch1',
    );
    sync.nudgeOutbox();
    await vi.waitFor(async () => expect((await dbMod.db.outbox.get(seq))?.state).toBe('failed'));
    const { firstValueFrom } = await import('rxjs');
    expect(await firstValueFrom(sync.observeOutbox())).toMatchObject([{ seq, state: 'failed' }]);
    favorite = refuse(200, { favorite: true });
    await expect(star()).resolves.toEqual({ favorite: true });
  });

  describe('from a form', () => {
    const answer = (body: object, status = 200) => Promise.resolve(jsonResponse(body, status));
    const config = (theme: string, revision: number) => ({ values: { theme }, revision });

    /** The profile form's draft over the real store, facade, queue and worker. */
    async function openForm() {
      const { createPinia, setActivePinia } = await import('pinia');
      const { useDraftsStore } = await import('@/stores/drafts');
      setActivePinia(createPinia());
      const drafts = useDraftsStore();
      drafts.open({
        kind: 'config',
        id: 'default',
        value: { theme: 'a' },
        revision: 1,
        save: async (value, revision) => {
          const res = await sync.profile.config.patch({ expected_revision: revision, patch: value });
          return { value: res.values as { theme: string }, revision: res.revision };
        },
      });
      drafts.setValue('config:default', { theme: 'b' });
      return { drafts, draft: () => drafts.drafts['config:default'] };
    }

    it('keeps what was typed while the save was on its way', async () => {
      let finish = (_: Response): void => undefined;
      routes['PATCH /profile/config'] = () => new Promise((resolve) => (finish = resolve));
      const { drafts, draft } = await openForm();
      const saving = drafts.save('config:default');
      await vi.waitFor(async () =>
        expect((await dbMod.db.outbox.toArray())[0]?.state).toBe('inflight'),
      );
      drafts.setValue('config:default', { theme: 'c' });
      finish(jsonResponse(config('b', 2)));
      await expect(saving).resolves.toEqual({ ok: true });
      expect(draft()).toMatchObject({ value: { theme: 'c' }, baseline: { theme: 'b' }, revision: 2 });
      expect(drafts.isDirty('config:default')).toBe(true);
    });

    it('opens the conflict with the current values, and Overwrite saves on top of them', async () => {
      const revisions: number[] = [];
      routes['PATCH /profile/config'] = (init) => {
        const { expected_revision: expected } = JSON.parse(String(init?.body));
        revisions.push(expected);
        return expected === 5
          ? answer(config('b', 6))
          : answer({ error: 'changed', code: 'conflict', current: config('x', 5) }, 409);
      };
      const { drafts, draft } = await openForm();
      expect((await drafts.save('config:default')).ok).toBe(false);
      expect(draft()).toMatchObject({
        saving: false,
        value: { theme: 'b' },
        conflict: { current: config('x', 5), revision: 5 },
      });
      await expect(drafts.overwrite('config:default')).resolves.toEqual({ ok: true });
      expect(revisions).toEqual([1, 5]);
    });
  });

  it.each([
    ['connection', '/connections/x1', () => sync.providers.connections.delete('x1', { expected_revision: 1 })],
    ['character', '/characters/x1', () => sync.library.characters.delete('x1', { expected_revision: 1 })],
    [
      'lorebook_entry',
      '/lorebooks/b1/entries/x1',
      () => sync.library.lorebooks.entries.delete('b1', 'x1', { expected_revision: 1 }),
    ],
  ])('counts deleting a %s that is already gone as done', async (kind, path, remove) => {
    const { putRecord } = await import('../records');
    await putRecord(kind, 'x1', { id: 'x1' });
    routes[`DELETE ${path}`] = refuse(404, { error: 'not found', code: 'not_found' });
    await expect(remove()).resolves.toEqual({});
    expect(await dbMod.db.records.get([kind, 'x1'])).toBeUndefined();
  });

  it('reads a record again after its refused save is discarded', async () => {
    const entry = { id: 'e1', book_id: 'b1', key: 'k', position: 0, spec: {}, revision: 3 };
    const read = { ...entry, created_at: 1, updated_at: 1 };
    routes['GET /lorebooks'] = refuse(200, { lorebooks: [] });
    routes['GET /lorebooks/b1/entries'] = refuse(200, { entries: [read] });
    await sync.rereadSaved('record:lorebook:b1');
    expect((await dbMod.db.records.get(['lorebook_entry', 'e1']))?.data).toEqual(read);
  });

  it('counts a save sent again as done when the server already has it', async () => {
    const prompt = { id: 'p1', name: 'AB1_P', display_name: 'P', placement: 'main', text: 'new', tags: [], revision: 2 };
    const save = (text: string) =>
      sync.library.promptbook.update('p1', {
        expected_revision: 1,
        name: 'P',
        placement: 'main',
        text,
        tags: [],
      });
    const conflict = (current: object) => refuse(409, { error: 'changed', code: 'conflict', current });
    routes['PUT /promptbook/p1'] = conflict(prompt);
    await expect(save('new')).resolves.toEqual(prompt);
    expect((await dbMod.db.records.get(['promptbook', 'p1']))?.data).toEqual(prompt);
    await expect(save('other')).rejects.toMatchObject({ status: 409, current: prompt });

    const patch = (value: object) => sync.profile.config.patch({ expected_revision: 1, ...value });
    routes['PATCH /profile/config'] = conflict({ values: { scroll: { a: 1 } }, revision: 2 });
    await expect(patch({ patch: { 'scroll.a': 1 }, clear: ['scroll.b'] })).resolves.toMatchObject({
      revision: 2,
    });
    await expect(patch({ patch: { 'scroll.b': false } })).rejects.toMatchObject({ status: 409 });
    await expect(patch({ clear: ['scroll.a'] })).rejects.toMatchObject({ status: 409 });
  });

  describe('inside a chat', () => {
    const row = {
      id: 'r1', position: 1, parent: '', role: 'user', author: '', member_id: '', text: 'new', origin: 'send',
      meta: {}, turn_ordinal: 1, variants: [], variant_index: 0, created_at: 1, updated_at: 2, revision: 2,
    };
    const conflict = (current: object) => refuse(409, { error: 'changed', code: 'conflict', current });
    const edit = (text = 'new') => sync.chats.updateRow('c1', 'r1', { expected_revision: 1, text });

    it('goes out while a reply of that chat is still streaming', async () => {
      await generation('c1');
      sync.nudgeOutbox();
      await vi.waitFor(() => expect(sent).toEqual(['send /chats/c1/actions']));
      routes['PUT /chats/c1/rows/r1'] = refuse(200, { row });
      await expect(edit()).resolves.toMatchObject({ text: 'new' });
      expect(await dbMod.db.rows.get(['c1', 'r1'])).toMatchObject({ text: 'new', revision: 2 });
      expect(await dbMod.db.outbox.count()).toBe(1);
    });

    it('counts a save sent again as done when the server already has it', async () => {
      routes['PUT /chats/c1/rows/r1'] = conflict(row);
      await expect(edit()).resolves.toMatchObject({ revision: 2 });
      await expect(edit('other')).rejects.toMatchObject({ status: 409 });

      routes['PATCH /chats/c1/settings'] = conflict({ values: { 'image.steps': 4 }, revision: 2 });
      const patch = (value: object) => sync.chats.updateSettings('c1', { expected_revision: 1, ...value });
      await expect(patch({ patch: { 'image.steps': 4 }, clear: ['scenario'] })).resolves.toMatchObject({
        revision: 2,
      });
      await expect(patch({ patch: { 'image.steps': 5 } })).rejects.toMatchObject({ status: 409 });
      await expect(patch({ clear: ['image.steps'] })).rejects.toMatchObject({ status: 409 });

      const member = {
        id: 'm1', name: 'Ann', character_id: '', enabled: true, present: true, trigger_mode: 'auto',
        triggers: [], match_turns: 1, fuzzy: true, word_order: 'any_order', cooldown: 0, connection_id: '', overrides: {},
      };
      const party = {
        user: { name: 'Me', character_id: '' }, members: [member],
        order: 'fixed', response_mode: 'one', universe_reaction: 'off', fallback: 'none',
      };
      const stored = {
        ...party, members: [{ ...member, created_at: 1, updated_at: 1, revision: 1 }],
        created_at: 1, updated_at: 1, revision: 2,
      };
      routes['PUT /chats/c1/party'] = conflict(stored);
      routes['GET /chats/c1/state'] = refuse(503, { error: 'busy', code: 'unavailable' });
      const put = (members: object[]) =>
        sync.chats.partyUpdate('c1', { ...party, members, expected_revision: 1 } as never);
      await expect(put([member])).resolves.toMatchObject({ revision: 2 });
      await expect(put([{ ...member, name: 'Bea' }])).rejects.toMatchObject({ status: 409 });
      await expect(put([])).rejects.toMatchObject({ status: 409 });
    });

    it('is saved even when reading the chat again fails', async () => {
      routes['DELETE /chats/c1/rows/r1'] = refuse(404, { error: 'gone', code: 'not_found' });
      routes['GET /chats/c1/state'] = refuse(503, { error: 'busy', code: 'unavailable' });
      await expect(sync.chats.deleteRow('c1', 'r1', { expected_revision: 1 })).resolves.toEqual({});
    });

    it('shows a delete or move among messages scrolled back to', async () => {
      const { makeChatState } = await import('./fixtures');
      const at = (id: string, position: number, turn_ordinal: number) => ({ ...row, id, position, turn_ordinal });
      const store = (...rows: Array<ReturnType<typeof at>>) =>
        dbMod.db.rows.bulkPut(rows.map((stored) => ({ ...stored, chatId: 'c1' })));
      /** The server's messages: the newest two in the snapshot, older ones two a page. */
      const serve = (...rows: Array<ReturnType<typeof at>>) => {
        for (const key of Object.keys(routes)) if (key.includes('/rows?')) delete routes[key];
        const split = Math.max(0, rows.length - 2);
        routes['GET /chats/c1/state'] = refuse(
          200,
          makeChatState({ rows: rows.slice(split), has_more_rows: split > 0 }),
        );
        for (let end = split; end > 0; end -= 2) {
          routes[`GET /chats/c1/rows?limit=200&before_position=${rows[end]!.position}`] = refuse(200, {
            rows: rows.slice(Math.max(0, end - 2), end),
            has_more: end > 2,
          });
        }
      };
      const shown = async () =>
        (await dbMod.db.rows.orderBy('[chatId+position]').toArray()).map((r) => `${r.id}:${r.turn_ordinal}`);
      const [a, b, c] = [at('a', 10, 1), at('b', 20, 2), at('c', 30, 3)];

      // Scrolled back to b; a was never loaded.
      await store(b, c, at('d', 40, 4), at('e', 50, 5), at('f', 60, 6), at('g', 70, 7), at('h', 80, 8));
      routes['DELETE /chats/c1/rows/d'] = refuse(200, {});
      serve(a, b, c, at('e', 50, 4), at('f', 60, 5), at('g', 70, 6), at('h', 80, 7));
      await sync.chats.deleteRow('c1', 'd', { expected_revision: 2 });
      expect(await shown()).toEqual(['b:2', 'c:3', 'e:4', 'f:5', 'g:6', 'h:7']);

      routes['POST /chats/c1/rows/delete-range'] = refuse(200, {});
      serve(a, b, at('f', 60, 3), at('g', 70, 4), at('h', 80, 5));
      await sync.chats.deleteRowsRange('c1', { start_row_id: 'c', end_row_id: 'e' });
      expect(await shown()).toEqual(['b:2', 'f:3', 'g:4', 'h:5']);

      routes['POST /chats/c1/rows/b/move'] = refuse(200, { row: at('b', 65, 3) });
      serve(a, at('f', 60, 2), at('b', 65, 3), at('g', 70, 4), at('h', 80, 5));
      await sync.chats.moveRow('c1', 'b', { before_row_id: 'f', after_row_id: 'g' });
      expect(await shown()).toEqual(['f:2', 'b:3', 'g:4', 'h:5']);
    });

    it('goes through on Retry after a reply being written refused it', async () => {
      const { queueSave } = await import('../actions');
      routes['PUT /chats/c1/rows/r1'] = refuse(409, {
        error: 'chat has a live action', code: 'conflict', action_id: 'a1', job_id: 'j1', kind: 'send',
      });
      const params = { chatId: 'c1', rowId: 'r1', body: { expected_revision: 1, text: 'new' } };
      const seq = await queueSave('rows.update', params, 'chat:c1:saves');
      sync.nudgeOutbox();
      await vi.waitFor(async () => expect((await dbMod.db.outbox.get(seq))?.state).toBe('failed'));
      expect((await dbMod.db.outbox.get(seq))?.error).toMatchObject({ details: { action_id: 'a1' } });

      routes['PUT /chats/c1/rows/r1'] = refuse(200, { row });
      await outbox.retryFailed(seq);
      sync.nudgeOutbox();
      await vi.waitFor(async () => expect((await dbMod.db.outbox.get(seq))?.state).toBe('done'));
      expect(await dbMod.db.rows.get(['c1', 'r1'])).toMatchObject({ text: 'new' });
    });

    it('reads the chat again after its refused save is discarded', async () => {
      const read: string[] = [];
      const answers = {
        state: { error: 'busy', code: 'unavailable' },
        party: { error: 'busy', code: 'unavailable' },
        starred: { notes: [] },
        lorebook: { entries: [], size: null },
      };
      for (const [path, body] of Object.entries(answers)) {
        routes[`GET /chats/c1/${path}`] = () => {
          read.push(path);
          return Promise.resolve(jsonResponse(body, 'error' in body ? 503 : 200));
        };
      }
      await expect(sync.rereadSaved('chat:c1:saves')).rejects.toMatchObject({ status: 503 });
      await vi.waitFor(() => expect(read.sort()).toEqual(Object.keys(answers).sort()));
    });

    it('is dropped with the chat, while the delete itself still gets its answer', async () => {
      const { queueSave } = await import('../actions');
      let finish = (_: Response): void => undefined;
      routes['DELETE /chats/c1'] = () => new Promise((resolve) => (finish = resolve));
      const deleting = sync.chats.delete('c1', { expected_revision: 1 });
      await vi.waitFor(async () => expect((await dbMod.db.outbox.toArray())[0]?.state).toBe('inflight'));
      const params = { chatId: 'c1', rowId: 'r1', body: { expected_revision: 1, text: 'x' } };
      await queueSave('rows.update', params, 'chat:c1:saves');
      await queueSave('rows.update', { ...params, chatId: 'c2' }, 'chat:c2:saves');
      finish(jsonResponse({}));
      await expect(deleting).resolves.toEqual({});
      expect((await dbMod.db.outbox.toArray()).map((left) => left.group)).toEqual(['chat:c2:saves']);
    });
  });

  it('sends a save the page reloaded away from once the worker is back', async () => {
    client.disconnect();
    shared.alive = false;
    routes['PATCH /profile/config'] = () =>
      Promise.resolve(jsonResponse({ values: { theme: 'b' }, revision: 2 }));
    const { queueSave } = await import('../actions');
    const body = { expected_revision: 1, patch: { theme: 'b' } };
    const seq = await queueSave('profile.config.patch', { body }, 'record:profile_config');
    // The old worker died with the request on its way.
    await dbMod.db.outbox.update(seq, { state: 'inflight', leaseToken: 'gone', leaseAt: Date.now() });
    await outbox.reclaimAllInflight();
    shared.alive = true;
    client = (await import('../worker-client')).connectWorkerClient();
    await vi.waitFor(async () => expect((await dbMod.db.outbox.get(seq))?.state).toBe('done'));
    expect((await dbMod.db.records.get(['profile_config', 'default']))?.data).toMatchObject({
      revision: 2,
    });
  });

  it('rejects when a restore empties the queue', async () => {
    favorite = (init) => openEnded(init?.signal);
    const saving = star();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const { firstValueFrom } = await import('rxjs');
    expect(await firstValueFrom(sync.observeOutbox())).toEqual([]);
    await dbMod.db.transaction('rw', dbMod.db.outbox, dbMod.db.drafts, outbox.withdrawQueueWithin);
    await expect(saving).rejects.toMatchObject({ code: 'not_saved' });
  });

  it('is withdrawn when no worker takes it in time', async () => {
    client.disconnect();
    await worker.retire();
    await dbMod.db.open();
    shared.alive = false;
    const { SAVE_WAIT_MS } = await import('../actions');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const saving = star().catch((err: unknown) => err);
    await vi.waitFor(async () => expect(await dbMod.db.outbox.count()).toBe(1));
    await vi.advanceTimersByTimeAsync(SAVE_WAIT_MS);
    vi.useRealTimers();
    expect(await saving).toMatchObject({ code: 'timeout' });
    expect(await dbMod.db.outbox.count()).toBe(0);
  });

  it('is refused, like a UI-state write, once the queue belongs to another session', async () => {
    await dbMod.setMeta(dbMod.META_MIRROR_SESSION, 'session-2');
    const address = { namespace: 'ui.prefs', key: 'theme' };
    for (const act of [
      () => star(),
      () => sync.writeUiStateValue(address, 'dark'),
      () => sync.writeUiStatePatch(address, { a: 1 }),
      () => sync.deleteUiStateRow(address),
    ]) {
      await expect(act()).rejects.toMatchObject({ code: 'session_ended' });
    }
    expect((await dbMod.db.outbox.count()) + (await dbMod.db.uiState.count())).toBe(0);
  });
});

describe('a send and what the server wrote of it', () => {
  type Frame = { seq: number; event: string; data: Record<string, unknown> };
  let port: FakePort;
  /** The job as the server keeps it, and the streams that follow it now. */
  let log: Frame[];
  let ended: string;
  let messageId: string;
  let streams: Set<ReadableStreamDefaultController<Uint8Array>>;
  let attached: number;

  const frame = ({ seq, event, data }: Frame): Uint8Array =>
    new TextEncoder().encode(`id: ${seq}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  function emit(event: string, data: Record<string, unknown> = {}): void {
    const next = { seq: log.length + 1, event, data: { job_id: 'j1', ...data } };
    log.push(next);
    if (event === 'start') messageId = 'u1';
    const last = { job_done: 'done', cancelled: 'cancelled', error: 'error' }[event];
    if (last) ended = last;
    for (const stream of streams) {
      stream.enqueue(frame(next));
      if (last) stream.close();
    }
    if (last) streams.clear();
  }

  /** Follows the job after the cursor; an ended one answers with its snapshot and end. */
  function follow(init?: RequestInit): Promise<Response> {
    const seq = Number(new Headers(init?.headers).get('Last-Event-ID') ?? 0);
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        if (ended) {
          const end = log.at(-1)!;
          const data = {
            job_id: 'j1',
            state: ended,
            last_seq: end.seq,
            stages: [],
            ...(messageId ? { message_id: messageId } : {}),
            ...(ended === 'error' ? { error: 'refused', code: 'upstream' } : {}),
          };
          stream.enqueue(frame({ seq: end.seq, event: 'snapshot', data }));
          stream.enqueue(frame(end));
          stream.close();
          return;
        }
        for (const past of log) if (past.seq > seq) stream.enqueue(frame(past));
        streams.add(stream);
        init?.signal?.addEventListener('abort', () => {
          if (!streams.delete(stream)) return;
          stream.error(new DOMException('Aborted', 'AbortError'));
        });
      },
    });
    return Promise.resolve(new Response(body, { headers: { 'content-type': 'text/event-stream' } }));
  }

  const row = async () => (await dbMod.db.outbox.toArray())[0]!;
  const draft = async () => (await dbMod.db.drafts.get('chat:c1'))?.text;
  const waiting = () => emit('throttled', { attempt: 1, retry_after: 1, network: false });
  const start = () =>
    emit('start', { action_id: 'a1', chat_id: 'c1', operation: 'send', stages: [], boundary_id: 'u1' });
  const refuse = () => emit('error', { error: 'refused', code: 'upstream' });

  async function lostConnection(change: () => void): Promise<void> {
    for (const stream of streams) stream.error(new TypeError('network error'));
    streams.clear();
    change();
    await vi.waitFor(async () => expect((await row()).state).toBe('pending'));
    await dbMod.db.outbox.update((await row()).seq!, { retryAt: undefined });
    port.send({ kind: 'outbox-nudge' });
  }

  /** The worker dies in the middle of its work and leaves its mirror as it was. */
  async function reload(change: () => void): Promise<void> {
    const [jobs, live, meta] = await Promise.all([
      dbMod.db.jobs.toArray(), dbMod.db.live.toArray(), dbMod.db.meta.toArray(),
    ]);
    await worker.retire();
    change();
    vi.resetModules();
    dbMod = await import('../db');
    outbox = await import('../outbox');
    await dbMod.db.jobs.bulkPut(jobs);
    await dbMod.db.live.bulkPut(live);
    await dbMod.db.meta.bulkPut(meta);
    worker = await import('../worker');
    port = await boot();
  }

  async function openChat(): Promise<void> {
    port.send({ kind: 'rpc', id: 'open', method: 'chats.open', params: { id: 'c1' } });
    await vi.waitFor(() =>
      expect(port.posted).toContainEqual(expect.objectContaining({ kind: 'rpc-result', id: 'open' })),
    );
  }

  beforeEach(async () => {
    log = [];
    ended = messageId = '';
    streams = new Set();
    attached = 0;
    routes['POST /chats/c1/actions'] = follow;
    routes['GET /jobs/j1/events'] = (init) => {
      attached += 1;
      return follow(init);
    };
    routes['GET /chats/c1/state'] = () =>
      Promise.resolve(
        jsonResponse(
          makeChatState({
            rows: messageId ? [makeRow({ id: 'u1', role: 'user', text: 'hi' })] : [],
            jobs: ended ? [] : [makeJob()],
          }),
        ),
      );
    await dbMod.db.drafts.put({ key: 'chat:c1', chatId: 'c1', text: 'hi', updatedAt: 1 });
    await outbox.enqueueIntent({
      messageKey: 's1',
      group: 'chat:c1:turn',
      intentKind: 'action-stream',
      method: 'POST',
      path: '/chats/c1/actions',
      actionType: 'send',
      payload: { text: 'hi' },
      chatId: 'c1',
      fromDraft: true,
    });
    port = await boot();
    await vi.waitFor(() => expect(streams.size).toBe(1));
  });

  const interruptions: [string, (change: () => void) => Promise<void>][] = [
    ['live', async (change) => change()],
    ['after a lost connection', lostConnection],
    ['after a reload', reload],
  ];
  const endings: [string, boolean, () => void, string, string | undefined][] = [
    ['refused before the start', false, refuse, 'failed', 'hi'],
    ['stopped before the start', false, () => emit('cancelled'), 'done', 'hi'],
    ['refused after a wait', true, refuse, 'failed', 'hi'],
    ['stopped after a wait', true, () => emit('cancelled'), 'done', 'hi'],
    ['answered after a wait', true, () => { start(); emit('job_done'); }, 'done', undefined],
    ['written, then its reply failed', false, () => { start(); refuse(); }, 'done', undefined],
    ['written, then its reply stopped', false, () => { start(); emit('cancelled'); }, 'done', undefined],
  ];
  describe.each(interruptions)('%s', (_, interrupt) => {
    it.each(endings)('%s', async (_name, waits, end, state, left) => {
      if (waits) {
        waiting();
        await vi.waitFor(async () => expect((await dbMod.db.live.get('j1'))?.status).toBe('throttled'));
        expect(await draft()).toBe('hi');
      }
      await interrupt(end);
      await vi.waitFor(async () => expect((await row()).state).toBe(state));
      expect(await draft()).toBe(left);
      expect(await dbMod.db.live.count()).toBe(0);
      expect(streams.size).toBe(0);
      // A refused send is told by its row alone.
      if (left) expect(await dbMod.db.jobs.count()).toBe(0);
    });
  });

  it('takes the text out of the draft at the start, before the reply is there', async () => {
    waiting();
    start();
    await vi.waitFor(async () => expect(await draft()).toBeUndefined());
    expect((await row()).state).toBe('inflight');
  });

  it('is followed by one stream when its chat is opened again during the wait', async () => {
    waiting();
    await vi.waitFor(async () => expect(await dbMod.db.live.count()).toBe(1));
    await openChat();
    expect([streams.size, attached]).toEqual([1, 0]);
    waiting();
    start();
    emit('job_done');
    await vi.waitFor(async () => expect((await row()).state).toBe('done'));
    expect([await dbMod.db.live.count(), attached]).toEqual([0, 0]);
  });

  it('takes the job over from a chat that was opened before the wait', async () => {
    await openChat();
    await vi.waitFor(() => expect(streams.size).toBe(2));
    waiting();
    await vi.waitFor(() => expect(streams.size).toBe(1));
    expect(await draft()).toBe('hi');
    refuse();
    await vi.waitFor(async () => expect((await row()).state).toBe('failed'));
    expect([await draft(), await dbMod.db.live.count(), await dbMod.db.jobs.count()]).toEqual(['hi', 0, 0]);
  });

  it('is followed by one stream after a reload during the wait', async () => {
    waiting();
    await vi.waitFor(async () => expect(await dbMod.db.live.count()).toBe(1));
    await reload(() => undefined);
    await vi.waitFor(async () => expect([(await row()).lastEventId, streams.size]).toEqual([1, 1]));
    await openChat();
    waiting();
    await vi.waitFor(() => expect(streams.size).toBe(1));
    refuse();
    await vi.waitFor(async () => expect((await row()).state).toBe('failed'));
    expect([await draft(), await dbMod.db.live.count()]).toEqual(['hi', 0]);
  });

  it.each([
    ['refused', refuse, 'failed', 'hi'],
    ['answered', () => { start(); emit('job_done'); }, 'done', undefined],
  ])('reads the same from an answer that only names the job: %s', async (_name, end, state, left) => {
    routes['POST /chats/c1/actions'] = () => Promise.resolve(jsonResponse(makeAction({ state: 'running' }), 202));
    await lostConnection(() => undefined);
    await vi.waitFor(() => expect(attached).toBe(1));
    expect(await draft()).toBe('hi');
    end();
    await vi.waitFor(async () => expect((await row()).state).toBe(state));
    expect([await draft(), await dbMod.db.live.count()]).toEqual([left, 0]);
  });
});
