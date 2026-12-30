import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { draftKey, useDraftsStore } from '../drafts';
import type { DraftEcho } from '../drafts';
import { mergeEdits } from '@/shared/merge-edits';

interface Value {
  name: string;
  tags?: string[];
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function value(name: string): Value {
  return { name, tags: ['x'] };
}

function conflictError(current: unknown, message = 'revision mismatch') {
  return { status: 409, code: 'conflict', message, current };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 4; i++) await Promise.resolve();
}

describe('draft key', () => {
  it('uses kind:id for the default main channel and kind:id:channel otherwise', () => {
    expect(draftKey('universe', 'u1')).toBe('universe:u1');
    expect(draftKey('universe', 'u1', 'main')).toBe('universe:u1');
    expect(draftKey('universe', 'u1', 'notes')).toBe('universe:u1:notes');
  });
});

describe('drafts store', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('opens clean drafts, tracks dirty by value diff, and saves snapshots with expected_revision', async () => {
    const store = useDraftsStore();
    const save = vi.fn(async (payload: Value, expected: number): Promise<DraftEcho<Value>> => ({
      value: payload,
      revision: expected + 1,
    }));
    const key = store.open<Value>({
      kind: 'universe',
      id: 'u1',
      value: value('a'),
      revision: 1,
      save,
    });
    expect(key).toBe('universe:u1');
    const draft = store.get<Value>(key)!;
    expect(draft.baseline).toEqual(value('a'));
    expect(draft.value).toEqual(value('a'));
    expect(draft.revision).toBe(1);
    expect(draft.expectedRevision).toBe(1);
    expect(store.isDirty(key)).toBe(false);
    expect(store.dirtyKeys).toEqual([]);
    expect(store.hasDirty).toBe(false);

    // Clean save is a no-op (no request, no echo adoption).
    await expect(store.save(key)).resolves.toEqual({ ok: true, reason: 'clean' });
    expect(save).not.toHaveBeenCalled();

    store.setValue<Value>(key, value('b'));
    expect(store.isDirty(key)).toBe(true);
    expect(store.dirtyKeys).toEqual(['universe:u1']);
    expect(store.hasDirty).toBe(true);

    await expect(store.save(key)).resolves.toEqual({ ok: true });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(value('b'), 1);
    const after = store.get<Value>(key)!;
    expect(after.baseline).toEqual(value('b'));
    expect(after.value).toEqual(value('b'));
    expect(after.revision).toBe(2);
    expect(after.expectedRevision).toBe(2);
    expect(after.saving).toBe(false);
    expect(store.isDirty(key)).toBe(false);
  });

  it('blocks concurrent saves while in flight and retains edits made during save', async () => {
    const store = useDraftsStore();
    const first = deferred<DraftEcho<Value>>();
    const second = deferred<DraftEcho<Value>>();
    const save = vi
      .fn<(payload: Value, expected: number) => Promise<DraftEcho<Value>>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const key = store.open<Value>({
      kind: 'universe',
      id: 'u1',
      value: value('a'),
      revision: 1,
      save,
    });
    store.setValue<Value>(key, value('b'));

    const saving = store.save(key);
    expect(store.get(key)!.saving).toBe(true);
    await expect(store.save(key)).resolves.toEqual({ ok: false, reason: 'saving' });
    expect(save).toHaveBeenCalledTimes(1);

    // Edit while the first save is in flight.
    store.setValue<Value>(key, value('c'));
    first.resolve({ value: value('b'), revision: 2 });
    await expect(saving).resolves.toEqual({ ok: true });

    const after = store.get<Value>(key)!;
    expect(after.baseline).toEqual(value('b'));
    expect(after.value).toEqual(value('c'));
    expect(after.revision).toBe(2);
    expect(after.expectedRevision).toBe(2);
    expect(after.saving).toBe(false);
    expect(store.isDirty(key)).toBe(true);

    const nextSave = store.save(key);
    expect(save).toHaveBeenLastCalledWith(value('c'), 2);
    second.resolve({ value: value('c'), revision: 3 });
    await expect(nextSave).resolves.toEqual({ ok: true });
    expect(store.get<Value>(key)!.baseline).toEqual(value('c'));
    expect(store.isDirty(key)).toBe(false);
  });

  it('adopts external snapshots when clean and holds local edits with stale when dirty', () => {
    const store = useDraftsStore();
    const save = vi.fn();
    const key = store.open<Value>({
      kind: 'universe',
      id: 'u1',
      value: value('a'),
      revision: 1,
      save,
    });

    store.external<Value>(key, value('server-1'), 2);
    expect(store.get<Value>(key)!.value).toEqual(value('server-1'));
    expect(store.get<Value>(key)!.baseline).toEqual(value('server-1'));
    expect(store.get<Value>(key)!.revision).toBe(2);
    expect(store.get<Value>(key)!.stale).toBe(false);
    expect(store.isDirty(key)).toBe(false);

    store.setValue<Value>(key, value('local'));
    store.external<Value>(key, value('server-2'), 3);
    const dirtyDraft = store.get<Value>(key)!;
    expect(dirtyDraft.value).toEqual(value('local'));
    expect(dirtyDraft.baseline).toEqual(value('server-1'));
    expect(dirtyDraft.revision).toBe(2);
    expect(dirtyDraft.stale).toBe(true);
    expect(store.isDirty(key)).toBe(true);

    // Re-opening with the same stale server snapshot keeps local edits and dirty state.
    store.open<Value>({
      kind: 'universe',
      id: 'u1',
      value: value('server-1'),
      revision: 2,
      save,
    });
    expect(store.get<Value>(key)!.value).toEqual(value('local'));
    expect(store.get<Value>(key)!.stale).toBe(true);
  });

  it('captures save failure inline and clears it without losing the dirty value', async () => {
    const store = useDraftsStore();
    const save = vi.fn().mockRejectedValueOnce({
      status: 500,
      code: 'internal',
      message: 'Save offline',
    });
    const key = store.open<Value>({
      kind: 'universe',
      id: 'u1',
      value: value('a'),
      revision: 1,
      save,
    });
    store.setValue<Value>(key, value('b'));
    const result = await store.save(key);
    expect(result.ok).toBe(false);
    expect(result.error).toEqual({ status: 500, code: 'internal', message: 'Save offline' });
    const draft = store.get<Value>(key)!;
    expect(draft.saving).toBe(false);
    expect(draft.value).toEqual(value('b'));
    expect(draft.error).toEqual({ status: 500, code: 'internal', message: 'Save offline' });
    expect(draft.conflict).toBeNull();
    expect(store.isDirty(key)).toBe(true);

    store.clearError(key);
    expect(store.get<Value>(key)!.error).toBeNull();
  });

  it('captures 409 conflicts with current and resubmits via overwrite using the current revision', async () => {
    const store = useDraftsStore();
    const current = { id: 'u1', name: 'server', revision: 4 };
    const save = vi
      .fn<(payload: Value, expected: number) => Promise<DraftEcho<Value>>>()
      .mockRejectedValueOnce(conflictError(current, 'changed on server'))
      .mockImplementationOnce(async (payload, expected) => ({
        value: payload,
        revision: expected + 1,
      }));
    const key = store.open<Value>({
      kind: 'universe',
      id: 'u1',
      value: value('a'),
      revision: 1,
      save,
    });
    store.setValue<Value>(key, value('local'));

    const failed = await store.save(key);
    expect(failed.ok).toBe(false);
    expect(failed.conflict).toEqual({
      current,
      message: 'changed on server',
      code: 'conflict',
      revision: 4,
    });
    const draft = store.get<Value>(key)!;
    expect(draft.error).toBeNull();
    expect(draft.conflict?.current).toEqual(current);
    expect(draft.conflict?.revision).toBe(4);
    expect(store.isDirty(key)).toBe(true);

    const overwritten = await store.overwrite(key);
    expect(overwritten.ok).toBe(true);
    expect(save).toHaveBeenLastCalledWith(value('local'), 4);
    const after = store.get<Value>(key)!;
    expect(after.conflict).toBeNull();
    expect(after.baseline).toEqual(value('local'));
    expect(after.value).toEqual(value('local'));
    expect(after.revision).toBe(5);
    expect(store.isDirty(key)).toBe(false);
  });

  it('reloads by adopting conflict.current through the adopt transform or refetching through load', async () => {
    const store = useDraftsStore();
    const adopt = (raw: unknown): DraftEcho<Value> | null => {
      const entity = raw as { name?: string; revision?: number };
      if (typeof entity?.name !== 'string' || typeof entity.revision !== 'number') return null;
      return { value: { name: entity.name }, revision: entity.revision };
    };
    const save = vi.fn().mockRejectedValue(conflictError({ name: 'server', revision: 7 }));
    const key = store.open<Value>({
      kind: 'universe',
      id: 'u1',
      value: value('a'),
      revision: 1,
      save,
      adopt,
    });
    store.setValue<Value>(key, value('local'));
    await store.save(key);
    expect(store.get(key)!.conflict?.revision).toBe(7);

    const reloaded = await store.reload(key);
    expect(reloaded.ok).toBe(true);
    const after = store.get<Value>(key)!;
    expect(after.value).toEqual({ name: 'server' });
    expect(after.baseline).toEqual({ name: 'server' });
    expect(after.revision).toBe(7);
    expect(after.expectedRevision).toBe(7);
    expect(after.conflict).toBeNull();
    expect(after.stale).toBe(false);
    expect(store.isDirty(key)).toBe(false);

    // Adopt transform returning null falls back to load().
    const load = vi.fn(async (): Promise<DraftEcho<Value>> => ({
      value: { name: 'fresh' },
      revision: 9,
    }));
    const save2 = vi.fn().mockRejectedValueOnce(conflictError({ name: 'x', revision: 8 }));
    const key2 = store.open<Value>({
      kind: 'universe',
      id: 'u2',
      value: value('a'),
      revision: 1,
      save: save2,
      load,
      adopt: () => null,
    });
    store.setValue<Value>(key2, value('local2'));
    await store.save(key2);
    await expect(store.reload(key2)).resolves.toEqual({ ok: true });
    expect(load).toHaveBeenCalledTimes(1);
    expect(store.get<Value>(key2)!.value).toEqual({ name: 'fresh' });
    expect(store.get<Value>(key2)!.revision).toBe(9);
  });

  it('reports reload failure inline and keeps conflict state', async () => {
    const store = useDraftsStore();
    const save = vi.fn().mockRejectedValue(conflictError(undefined, 'changed'));
    const load = vi.fn().mockRejectedValue({ status: 503, code: 'unavailable', message: 'offline' });
    const key = store.open<Value>({
      kind: 'universe',
      id: 'u1',
      value: value('a'),
      revision: 1,
      save,
      load,
      adopt: () => null,
    });
    store.setValue<Value>(key, value('local'));
    await store.save(key);
    const reloaded = await store.reload(key);
    expect(reloaded.ok).toBe(false);
    expect(store.get<Value>(key)!.error).toEqual({
      status: 503,
      code: 'unavailable',
      message: 'offline',
    });
    expect(store.get<Value>(key)!.conflict).not.toBeNull();
    expect(store.isDirty(key)).toBe(true);
  });

  it('discard resets to baseline, close only removes clean or discarded drafts, and channels are distinct', () => {
    const store = useDraftsStore();
    const save = vi.fn();
    const key = store.open<Value>({
      kind: 'universe',
      id: 'u1',
      value: value('a'),
      revision: 1,
      save,
    });
    store.setValue<Value>(key, value('local'));
    expect(store.close(key)).toBe(false);
    expect(store.get(key)).toBeDefined();

    store.discard(key);
    expect(store.get<Value>(key)!.value).toEqual(value('a'));
    expect(store.isDirty(key)).toBe(false);
    expect(store.close(key)).toBe(true);
    expect(store.get(key)).toBeUndefined();
    expect(store.close(key)).toBe(true);

    const dirtyKey = store.open<Value>({
      kind: 'universe',
      id: 'u2',
      value: value('a'),
      revision: 1,
      save,
    });
    store.setValue<Value>(dirtyKey, value('local'));
    expect(store.close(dirtyKey, { discard: true })).toBe(true);
    expect(store.get(dirtyKey)).toBeUndefined();

    const main = store.open<Value>({
      kind: 'universe',
      id: 'u3',
      value: value('a'),
      revision: 1,
      save,
    });
    const notes = store.open<Value>({
      kind: 'universe',
      id: 'u3',
      channel: 'notes',
      value: value('n'),
      revision: 1,
      save,
    });
    expect(main).toBe('universe:u3');
    expect(notes).toBe('universe:u3:notes');
    expect(main).not.toBe(notes);
    expect(store.get(main)!.channel).toBe('main');
    expect(store.get(notes)!.channel).toBe('notes');
  });

  it('resolves the same key to the same draft from any consumer', () => {
    const store = useDraftsStore();
    const save = vi.fn();
    const first = store.open<Value>({
      kind: 'universe',
      id: 'u1',
      value: value('a'),
      revision: 1,
      save,
    });
    store.setValue<Value>(first, value('local'));
    const second = store.open<Value>({
      kind: 'universe',
      id: 'u1',
      value: value('a'),
      revision: 1,
      save,
    });
    expect(second).toBe(first);
    expect(store.get<Value>(first)!.value).toEqual(value('local'));
    expect(Object.keys(store.drafts)).toEqual(['universe:u1']);
  });

  it('share guard: requestLeave with no dirty drafts resolves true without opening a guard', async () => {
    const store = useDraftsStore();
    await expect(store.requestLeave()).resolves.toBe(true);
    await expect(store.requestLeave(['missing'])).resolves.toBe(true);
    expect(store.pendingGuard).toBeNull();
  });

  it('single dirty guard: Stay cancels, Save saves and proceeds', async () => {
    const store = useDraftsStore();
    const save = vi.fn(async (payload: Value, expected: number): Promise<DraftEcho<Value>> => ({
      value: payload,
      revision: expected + 1,
    }));
    const key = store.open<Value>({
      kind: 'universe',
      id: 'u1',
      value: value('a'),
      revision: 1,
      save,
    });
    store.setValue<Value>(key, value('local'));

    const stayDecision = store.requestLeave();
    expect(store.pendingGuard).toMatchObject({
      keys: ['universe:u1'],
      mode: 'single',
      busy: false,
      error: null,
    });
    store.guardStay();
    await expect(stayDecision).resolves.toBe(false);
    expect(store.pendingGuard).toBeNull();
    expect(store.isDirty(key)).toBe(true);

    const saveDecision = store.requestLeave();
    await expect(store.guardSave()).resolves.toBe(true);
    await expect(saveDecision).resolves.toBe(true);
    expect(store.pendingGuard).toBeNull();
    expect(save).toHaveBeenCalledTimes(1);
    expect(store.isDirty(key)).toBe(false);
  });

  it('single dirty guard: Discard clears the draft and proceeds', async () => {
    const store = useDraftsStore();
    const key = store.open<Value>({
      kind: 'universe',
      id: 'u1',
      value: value('a'),
      revision: 1,
      save: vi.fn(),
    });
    store.setValue<Value>(key, value('local'));
    const decision = store.requestLeave();
    store.guardDiscard();
    await expect(decision).resolves.toBe(true);
    expect(store.pendingGuard).toBeNull();
    expect(store.get(key)).toBeUndefined();
    expect(store.drafts).toEqual({});
  });

  it('multi-dirty guard saves sequentially and keeps the guard open inline on failure', async () => {
    const store = useDraftsStore();
    const calls: string[] = [];
    const first = deferred<DraftEcho<Value>>();
    const second = deferred<DraftEcho<Value>>();
    const saveA = vi.fn((payload: Value, expected: number) => {
      calls.push(`a:${expected}`);
      return first.promise;
    });
    const saveB = vi.fn((payload: Value, expected: number) => {
      calls.push(`b:${expected}`);
      return second.promise;
    });
    const keyA = store.open<Value>({
      kind: 'universe',
      id: 'a',
      value: value('a'),
      revision: 1,
      save: saveA,
    });
    const keyB = store.open<Value>({
      kind: 'character',
      id: 'b',
      value: value('b'),
      revision: 3,
      save: saveB,
    });
    store.setValue<Value>(keyA, value('local-a'));
    store.setValue<Value>(keyB, value('local-b'));

    const decision = store.requestLeave();
    expect(store.pendingGuard).toMatchObject({
      keys: ['universe:a', 'character:b'],
      mode: 'multiple',
      busy: false,
    });
    // Second request while pending shares the same decision once it resolves.
    const secondDecision = store.requestLeave();

    const saving = store.guardSave();
    await flushMicrotasks();
    expect(calls).toEqual(['a:1']);
    expect(store.pendingGuard?.busy).toBe(true);
    first.resolve({ value: value('local-a'), revision: 2 });
    await flushMicrotasks();
    expect(calls).toEqual(['a:1', 'b:3']);
    second.resolve({ value: value('local-b'), revision: 4 });
    await expect(saving).resolves.toBe(true);
    await expect(decision).resolves.toBe(true);
    await expect(secondDecision).resolves.toBe(true);
    expect(store.pendingGuard).toBeNull();
    expect(store.isDirty(keyA)).toBe(false);
    expect(store.isDirty(keyB)).toBe(false);
  });

  it('multi-dirty guard stays open with inline error when a save fails, then discards all', async () => {
    const store = useDraftsStore();
    const keyA = store.open<Value>({
      kind: 'universe',
      id: 'a',
      value: value('a'),
      revision: 1,
      save: vi.fn().mockRejectedValue({ status: 500, code: 'internal', message: 'boom' }),
    });
    const keyB = store.open<Value>({
      kind: 'character',
      id: 'b',
      value: value('b'),
      revision: 1,
      save: vi.fn().mockResolvedValue({ value: value('b'), revision: 2 }),
    });
    store.setValue<Value>(keyA, value('local-a'));
    store.setValue<Value>(keyB, value('local-b'));

    let settled: boolean | null = null;
    const decision = store.requestLeave().then((value) => {
      settled = value;
      return value;
    });
    await expect(store.guardSave()).resolves.toBe(false);
    expect(store.pendingGuard).not.toBeNull();
    expect(store.pendingGuard?.busy).toBe(false);
    expect(store.pendingGuard?.error).toEqual({
      status: 500,
      code: 'internal',
      message: 'boom',
    });
    expect(settled).toBeNull();
    expect(store.drafts['character:b']!.baseline).toEqual(value('b'));

    store.guardDiscard();
    await expect(decision).resolves.toBe(true);
    expect(settled).toBe(true);
    expect(store.pendingGuard).toBeNull();
    expect(store.drafts).toEqual({});
  });

  describe('leaving while a save is running', () => {
    function saving(key = 'u1') {
      const store = useDraftsStore();
      const answer = deferred<DraftEcho<Value>>();
      const save = vi.fn(() => answer.promise);
      const draft = store.open<Value>({
        kind: 'universe', id: key, value: value('a'), revision: 1, save,
      });
      store.setValue<Value>(draft, value('b'));
      void store.save(draft);
      return { store, draft, answer, save };
    }

    it('waits and leaves without a prompt once saved', async () => {
      const { store, answer, save } = saving();
      const first = store.requestLeave();
      const second = store.requestLeave();
      expect(store.pendingGuard).toMatchObject({ waiting: true });
      answer.resolve({ value: value('b'), revision: 2 });
      await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
      expect(store.pendingGuard).toBeNull();
      expect(save).toHaveBeenCalledOnce();
    });

    it('asks with the error when the save is refused', async () => {
      const { store, draft, answer } = saving();
      const leave = store.requestLeave([draft]);
      answer.reject({ status: 400, code: 'validation', message: 'Refused' });
      await vi.waitFor(() => expect(store.pendingGuard?.waiting).toBe(false));
      expect(store.pendingGuard).toMatchObject({ keys: [draft], error: { message: 'Refused' } });
      store.guardStay();
      await expect(leave).resolves.toBe(false);
      expect(store.isDirty(draft)).toBe(true);
    });

    it('asks about text typed during the save and about other drafts', async () => {
      const { store, draft, answer } = saving();
      const other = store.open<Value>({
        kind: 'universe', id: 'u2', value: value('a'), revision: 1, save: vi.fn(),
      });
      const leave = store.requestLeave([draft]);
      store.setValue<Value>(draft, value('c'));
      store.setValue<Value>(other, value('b'));
      void store.requestLeave();
      answer.resolve({ value: value('b'), revision: 2 });
      await vi.waitFor(() => expect(store.pendingGuard?.waiting).toBe(false));
      expect(store.pendingGuard).toMatchObject({ keys: [draft, other], error: null });
      store.guardDiscard();
      await expect(leave).resolves.toBe(true);
    });

    it('Stay ends the wait and the save still finishes', async () => {
      const { store, draft, answer } = saving();
      const leave = store.requestLeave();
      store.guardStay();
      await expect(leave).resolves.toBe(false);
      answer.resolve({ value: value('b'), revision: 2 });
      await flushMicrotasks();
      expect(store.pendingGuard).toBeNull();
      expect(store.isDirty(draft)).toBe(false);
    });
  });

  it('requestLeave(keys) guards only the requested dirty subset', async () => {
    const store = useDraftsStore();
    const keyA = store.open<Value>({
      kind: 'universe',
      id: 'a',
      value: value('a'),
      revision: 1,
      save: vi.fn(),
    });
    const keyB = store.open<Value>({
      kind: 'universe',
      id: 'b',
      value: value('b'),
      revision: 1,
      save: vi.fn(),
    });
    store.setValue<Value>(keyB, value('local-b'));
    expect(store.isDirty(keyA)).toBe(false);

    const decision = store.requestLeave([keyA, keyB]);
    expect(store.pendingGuard?.keys).toEqual(['universe:b']);
    expect(store.pendingGuard?.mode).toBe('single');
    store.guardStay();
    await expect(decision).resolves.toBe(false);
  });
});

describe('unsaved edits across the reload after a session ended', () => {
  const save = async (next: Value, revision: number): Promise<DraftEcho<Value>> => ({
    value: next,
    revision: revision + 1,
  });
  const open = (store: ReturnType<typeof useDraftsStore>, kind: string, revision = 1) =>
    store.open<Value>({ kind, id: 'u1', value: value(revision === 1 ? 'a' : 'b'), revision, save });

  /** A page that loads for an account, after whatever came before it. */
  async function load(accountId: string): Promise<ReturnType<typeof useDraftsStore>> {
    setActivePinia(createPinia());
    const { useSessionStore } = await import('../session');
    useSessionStore().$patch({} as never);
    vi.spyOn(useSessionStore(), 'account', 'get').mockReturnValue({ id: accountId } as never);
    return useDraftsStore();
  }

  beforeEach(() => {
    const stored = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, text: string) => stored.set(key, text),
      removeItem: (key: string) => stored.delete(key),
    });
    return () => vi.unstubAllGlobals();
  });

  it('gives an edit back once, marks it stale when the entity changed, and never stores a secret', async () => {
    const before = await load('acc:1');
    for (const kind of ['universe', 'promptbook', 'secret']) {
      before.setValue(open(before, kind), value('typed'));
    }
    before.keepForReload();
    expect(before.kept).toBe(true);
    expect(sessionStorage.getItem('nuxtui:kept-edits')).not.toContain('secret');

    const after = await load('acc:1');
    // An editor asks before it opens anything, to build the tab the edits are in.
    const id = before.drafts[open(before, 'universe')]!.id;
    expect(after.hasKeptEdits(id)).toBe(true);
    expect(after.hasKeptEdits(`${id}x`)).toBe(false);
    expect(after.hasKeptEdits('')).toBe(false);
    const same = open(after, 'universe');
    expect(after.get<Value>(same)).toMatchObject({ value: value('typed'), stale: false });
    expect(after.isDirty(same)).toBe(true);
    const changed = open(after, 'promptbook', 2);
    expect(after.get<Value>(changed)).toMatchObject({
      value: value('typed'),
      revision: 1,
      stale: true,
    });
    expect(after.isDirty(open(after, 'secret'))).toBe(false);

    after.close(same, { discard: true });
    expect(after.isDirty(open(after, 'universe'))).toBe(false);
  });

  it('drops them when someone else signs in', async () => {
    const before = await load('acc:1');
    before.setValue(open(before, 'universe'), value('typed'));
    before.keepForReload();
    const other = await load('acc:2');
    expect(other.isDirty(open(other, 'universe'))).toBe(false);
    const back = await load('acc:1');
    expect(back.isDirty(open(back, 'universe'))).toBe(false);
  });
});

describe('unfinished text', () => {
  it('is not lost to a newer record from the server', () => {
    setActivePinia(createPinia());
    const store = useDraftsStore();
    const key = store.open<Value>({ kind: 'universe', id: 'u1', value: value('a'), revision: 1, save: vi.fn() });
    store.setUnfinished('field', key, 'Finish the number');
    store.external(key, value('server'), 2);
    expect(store.get<Value>(key)).toMatchObject({ value: value('a'), revision: 1 });
    store.setUnfinished('field', key, '');
    store.external(key, value('server'), 2);
    expect(store.get<Value>(key)).toMatchObject({ value: value('server'), revision: 2 });
  });
});

describe('a draft that saves itself', () => {
  interface Form { name: string; note: string }
  beforeEach(() => {
    setActivePinia(createPinia());
  });
  type Save = (value: Form, expected: number) => Promise<DraftEcho<Form>>;
  function open(store: ReturnType<typeof useDraftsStore>, save: Save, extra: object = {}): string {
    return store.open<Form>({
      kind: 'party', id: 'c1', value: { name: 'a', note: 'x' }, revision: 1, save,
      auto: { merge: mergeEdits, ...extra },
      adopt: (current) => current as DraftEcho<Form>,
    });
  }

  it('takes a change from elsewhere under what is edited here', () => {
    const store = useDraftsStore();
    const key = open(store, vi.fn());
    store.setValue<Form>(key, { name: 'mine', note: 'x' });
    store.external(key, { name: 'a', note: 'theirs' }, 2);
    expect(store.get<Form>(key)).toMatchObject({
      value: { name: 'mine', note: 'theirs' }, baseline: { name: 'a', note: 'theirs' }, revision: 2, stale: false,
    });
  });

  it('keeps what is typed during a save, with a change that arrives meanwhile', async () => {
    const store = useDraftsStore();
    const answer = deferred<DraftEcho<Form>>();
    const key = open(store, () => answer.promise);
    store.setValue<Form>(key, { name: 'mine', note: 'x' });
    const saving = store.save(key);
    store.setValue<Form>(key, { name: 'mine, longer', note: 'x' });
    store.external(key, { name: 'mine', note: 'theirs' }, 3);
    answer.resolve({ value: { name: 'mine', note: 'x' }, revision: 2 });
    await saving;
    expect(store.get<Form>(key)).toMatchObject({ value: { name: 'mine, longer', note: 'theirs' }, revision: 3, saving: false });
  });

  it('still has to save what goes back to the stored text while another text is being saved', async () => {
    const store = useDraftsStore();
    const answer = deferred<DraftEcho<Form>>();
    const save = vi.fn<Save>(async (value, expected) => ({ value, revision: expected + 1 }));
    save.mockImplementationOnce(() => answer.promise);
    const key = open(store, save);
    store.setValue<Form>(key, { name: 'undone', note: 'x' });
    void store.save(key);
    store.setValue<Form>(key, { name: 'a', note: 'x' });
    expect(store.isDirty(key)).toBe(true);
    expect(store.close(key)).toBe(false);
    const left = store.requestLeave();
    answer.resolve({ value: { name: 'undone', note: 'x' }, revision: 2 });
    expect(await left).toBe(true);
    expect(save).toHaveBeenLastCalledWith({ name: 'a', note: 'x' }, 2);
  });

  it('puts itself on top of a conflicting change and gives up when that never ends', async () => {
    const store = useDraftsStore();
    const save = vi.fn<Save>();
    save.mockRejectedValueOnce(conflictError({ value: { name: 'a', note: 'theirs' }, revision: 5 }));
    save.mockImplementationOnce(async (value, expected) => ({ value, revision: expected + 1 }));
    const key = open(store, save);
    store.setValue<Form>(key, { name: 'mine', note: 'x' });
    expect(await store.save(key)).toMatchObject({ ok: true });
    expect(save).toHaveBeenLastCalledWith({ name: 'mine', note: 'theirs' }, 5);

    save.mockClear().mockRejectedValue(conflictError({ value: { name: 'b', note: 'b' }, revision: 9 }));
    store.setValue<Form>(key, { name: 'again', note: 'theirs' });
    expect(await store.save(key)).toMatchObject({ ok: false });
    expect(save).toHaveBeenCalledTimes(4);
    expect(store.get<Form>(key)?.value.name).toBe('again');
  });

  it('is saved when it is left, without what is not finished; only a refusal asks', async () => {
    const store = useDraftsStore();
    const save = vi.fn<Save>(async (value, expected) => ({ value, revision: expected + 1 }));
    const key = open(store, save, { savable: (value: Form, stored: Form) => ({ ...value, note: value.note || stored.note }) });
    store.setValue<Form>(key, { name: 'mine', note: '' });
    expect(await store.requestLeave()).toBe(true);
    expect(save).toHaveBeenCalledExactlyOnceWith({ name: 'mine', note: 'x' }, 1);
    expect(store.hasDirty).toBe(false);

    save.mockRejectedValue({ message: 'No room', code: 'internal' });
    store.setValue<Form>(key, { name: 'more', note: 'x' });
    void store.requestLeave();
    await vi.waitFor(() => expect(store.pendingGuard?.keys).toEqual([key]));
  });
});
