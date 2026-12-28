// @vitest-environment happy-dom
import { createPinia, setActivePinia } from 'pinia';
import { BehaviorSubject } from 'rxjs';
import { reactive } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  session: null as any,
  drafts: null as any,
  lastActive: null as any,
  noteActivity: vi.fn(async () => undefined),
}));

vi.mock('@/sync', () => ({
  sync: { account: { observeLastActive: () => mocks.lastActive, noteActivity: mocks.noteActivity } },
}));
vi.mock('../session', () => ({ useSessionStore: () => mocks.session }));
vi.mock('../drafts', () => ({ useDraftsStore: () => mocks.drafts }));

import { useLogoutStore } from '../logout';

const LEFT = { unsent: 1, drafts: 2, documents: 0 };

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000_000 });
  vi.clearAllMocks();
  setActivePinia(createPinia());
  mocks.lastActive = new BehaviorSubject<number | undefined>(Date.now());
  mocks.session = reactive({
    authenticated: true,
    account: { has_password: true, idle_logout_minutes: 15 },
    clearError: vi.fn(),
    logout: vi.fn(async () => ({ left: null }) as any),
  });
  mocks.drafts = { dirtyKeys: [], requestLeave: vi.fn(async () => true) };
});
afterEach(() => vi.useRealTimers());

describe('logOut', () => {
  it('asks nothing when nothing would be lost', async () => {
    const store = useLogoutStore();
    await expect(store.logOut()).resolves.toBe(true);
    expect(store.question).toBeNull();
  });

  it('stays when the person keeps an unsaved editor open', async () => {
    mocks.drafts.requestLeave.mockResolvedValue(false);
    await expect(useLogoutStore().logOut()).resolves.toBe(false);
    expect(mocks.session.logout).not.toHaveBeenCalled();
  });

  it.each([[true, 2], [false, 1]])('names what would be lost; going on: %s', async (goOn, times) => {
    mocks.session.logout.mockResolvedValueOnce({ left: LEFT });
    const store = useLogoutStore();
    const done = store.logOut();
    await vi.waitFor(() => expect(store.question).toEqual(['1 message or change not sent yet', 'text typed in 2 chats']));
    store.answer(goOn);
    await expect(done).resolves.toBe(goOn);
    expect(mocks.session.logout).toHaveBeenCalledTimes(times);
  });
});

describe('inactivity', () => {
  it('has no limit when off or without a password', () => {
    mocks.session.account.has_password = false;
    const store = useLogoutStore();
    expect(store.limit).toBe(0);
    store.noteActivity();
    expect(mocks.noteActivity).not.toHaveBeenCalled();
  });

  it('warns a minute before, when only Stay counts as use, and covers the page at the end', () => {
    const store = useLogoutStore();
    vi.advanceTimersByTime(13 * 60_000);
    store.noteActivity();
    expect(mocks.noteActivity).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(90_000);
    store.noteActivity();
    expect([store.warning, store.over]).toEqual([true, false]);
    expect(mocks.noteActivity).toHaveBeenCalledTimes(1);
    store.stay();
    expect(mocks.noteActivity).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(60_000);
    store.tick();
    expect(store.over).toBe(true);
    store.stay();
    expect(mocks.noteActivity).toHaveBeenCalledTimes(2);
  });
});
