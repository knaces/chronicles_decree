import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearAllTables, db } from '../db';
import { createRpcMethods } from '../rpc-methods';
import type { WorkerContext } from '../rpc-methods';
import { replaceChatFromSnapshot } from '../resync';
import { jsonResponse, makeChatState, makeSettings } from './fixtures';

const roster = { members: [], fallback: 'none', order: 'roster', response_mode: 'parallel', universe_reaction: 'off' };
const rosterBody = { ...roster, expected_revision: 1, user: { name: 'Aria', character_id: '' } };
const party = {
  ...roster,
  user: rosterBody.user,
  created_at: 1,
  updated_at: 1,
  revision: 2,
};
const openChat = vi.fn(async () => makeChatState({}));
const ctx = { openChat } as unknown as WorkerContext;
const call = createRpcMethods();

beforeEach(async () => {
  await clearAllTables();
  openChat.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it('reloads the chat rows after a setting that rewrites the greeting', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ settings: makeSettings() })));
  const update = (patch: Record<string, unknown>) =>
    call('chats.settings.update', { chatId: 'c1', body: { expected_revision: 1, patch } }, ctx);
  await update({ 'history.main_turns': 9 });
  expect(openChat).not.toHaveBeenCalled();
  await update({ greeting_index: 1 });
  expect(openChat).toHaveBeenCalledExactlyOnceWith('c1');
});

it('reloads the opening greeting after a roster change, until the story starts', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ party })));
  const update = () => call('chats.party.update', { chatId: 'c1', body: rosterBody }, ctx);
  await update();
  expect(openChat).toHaveBeenCalledExactlyOnceWith('c1');

  await replaceChatFromSnapshot(makeChatState({}));
  expect(await db.rows.count()).toBeGreaterThan(1);
  await update();
  expect(openChat).toHaveBeenCalledTimes(1);
});

it('reloads the chats of a scenario that the save of its card renamed', async () => {
  for (const [id, scenario] of [['c1', 'Night'], ['c2', 'Day']]) {
    const state = makeChatState({});
    await replaceChatFromSnapshot({
      ...state,
      chat: { ...state.chat, id: id! },
      settings: { ...makeSettings(), values: { universe_id: 'u1', scenario } },
      rows: [],
    });
  }
  const chats = await db.chats.toArray();
  const universe = {
    id: 'u1', name: 'Mill', display_name: 'Mill', created_by: '', created_date: '', version: '', tags: [], data: {},
    fingerprint: '', created_at: 1, updated_at: 2, revision: 2,
  };
  vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL) =>
    jsonResponse(String(url).includes('/chats') ? { chats } : { universe })));
  const save = (more: object) =>
    call('library.universes.update', { id: 'u1', body: { expected_revision: 1, name: 'Mill', data: {}, ...more } }, ctx);
  await save({});
  expect(openChat).not.toHaveBeenCalled();
  await save({ renamed_scenarios: { Night: 'Midnight' } });
  expect(openChat).toHaveBeenCalledExactlyOnceWith('c1');
});
