import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearAllTables, db } from '../db';
import type { RowDoc, UiStateDoc } from '../db';
import { replaceChatFromSnapshot, resyncChat } from '../resync';
import { createRpcMethods } from '../rpc-methods';
import { applyUiStateFeedEvent, writeUiStateValue } from '../ui-state';
import type { WorkerContext } from '../rpc-methods';
import { jsonResponse, makeChat, makeChatState, makeRow, makeSettings, makeUiStateEvent, makeUiStateRow } from './fixtures';

// What is written here while an older answer is on its way stays.

beforeEach(clearAllTables);
afterEach(() => vi.unstubAllGlobals());

const context = (given: Partial<WorkerContext> = {}): WorkerContext =>
  new Proxy(given, { get: (target, key) => Reflect.get(target, key) ?? (async () => undefined) }) as WorkerContext;

it('a value read for the feed does not replace one written meanwhile', async () => {
  const address = { namespace: 'ui.prefs', key: 'theme', scope: 'ui' };
  await db.uiState.put({
    ui: 'nuxtui', ...address, value: 'one', revision: 1, schemaVersion: 1, updatedAt: 1, pending: false, localUpdatedAt: 1,
  } as unknown as UiStateDoc);
  let release!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((done) => (release = done))));
  const echo = applyUiStateFeedEvent(makeUiStateEvent({ seq: 1, op: 'put', key: 'theme' }));
  await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  await writeUiStateValue(address, 'two');
  release(jsonResponse(makeUiStateRow({ key: 'theme', value: 'one', revision: 1 })));
  await echo;
  expect(await db.uiState.get(['nuxtui', 'ui.prefs', 'theme', 'ui'])).toMatchObject({ value: 'two', pending: true });
});

it('a chat read before its settings were saved does not bring the old ones back', async () => {
  const state = (revision: number) =>
    makeChatState({
      chat: makeChat({ id: 'c1' }),
      rows: [makeRow({ id: 'r1', position: 1 })],
      settings: makeSettings({ revision, values: { a: revision } }),
    });
  await replaceChatFromSnapshot(state(1));
  const reads: Array<(response: Response) => void> = [];
  vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) =>
    init?.method && init.method !== 'GET'
      ? Promise.resolve(jsonResponse({ settings: makeSettings({ revision: 2, values: { a: 2 } }) }))
      : new Promise<Response>((done) => reads.push(done)),
  ));
  const pending = resyncChat('c1');
  await vi.waitFor(() => expect(reads).toHaveLength(1));
  await createRpcMethods()('chats.settings.update', { chatId: 'c1', body: { expected_revision: 1, patch: { a: 2 } } }, context());
  reads[0]!(jsonResponse(state(1)));
  // The older answer is dropped and the chat is read once more.
  await vi.waitFor(() => expect(reads).toHaveLength(2));
  expect((await db.chats.get('c1'))?.settings.revision).toBe(2);
  reads[1]!(jsonResponse(state(2)));
  await pending;
  expect((await db.chats.get('c1'))?.settings.revision).toBe(2);
});

it('a deleted message counts as deleted when the stored values cannot be read again', async () => {
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === 'DELETE' ? jsonResponse({}) : jsonResponse({ error: 'x', code: 'internal' }, 500),
  ));
  await db.rows.put({ ...makeRow({ id: 'r1' }), chatId: 'c1' } as RowDoc);
  await db.records.put({ kind: 'chat_extensions', id: 'c1', data: { definitions: [{}] }, updatedAt: 1 } as never);
  const openChat = vi.fn(async () => undefined);
  await createRpcMethods()(
    'rows.delete',
    { chatId: 'c1', rowId: 'r1', body: { expected_revision: 1 } },
    context({ openChat } as unknown as Partial<WorkerContext>),
  );
  expect(openChat).toHaveBeenCalled();
});
