import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import type { Subject } from 'rxjs';
import type { OutboxRow, RecordDoc } from '@/sync';
import type { Party, StarredListResponse } from '../../contracts/wire.generated';

const mocks = vi.hoisted(() => ({
  outbox$: undefined as unknown as Subject<OutboxRow[]>,
  draft$: undefined as unknown as Subject<unknown>,
  chat$: undefined as unknown as Subject<unknown>,
  rows$: undefined as unknown as Subject<unknown[]>,
  images$: undefined as unknown as Subject<unknown[]>,
  live$: undefined as unknown as Subject<unknown[]>,
  jobs$: undefined as unknown as Subject<unknown[]>,
  party$: undefined as unknown as Subject<RecordDoc<Party> | undefined>,
  starred$: undefined as unknown as Subject<RecordDoc<StarredListResponse> | undefined>,
  open: vi.fn(),
  setDraft: vi.fn(async () => {}),
  clearDraft: vi.fn(async () => {}),
  getDraft: vi.fn(async () => ''),
  sendChat: vi.fn(async () => ({ messageKey: 'mk-send-1' })),
  writeUiStateValue: vi.fn(async () => ({ row: {}, outbox: {} })),
  retryFailed: vi.fn(async () => true),
  discardFailed: vi.fn(async () => true),
}));

vi.mock('@/sync', async () => {
  const { BehaviorSubject, Subject, of } = await import('rxjs');
  const outbox$ = new BehaviorSubject<OutboxRow[]>([]);
  const draft$ = new BehaviorSubject<unknown>(undefined);
  const chat$ = new BehaviorSubject<unknown>(undefined);
  const rows$ = new BehaviorSubject<unknown[]>([]);
  const images$ = new BehaviorSubject<unknown[]>([]);
  const live$ = new BehaviorSubject<unknown[]>([]);
  const jobs$ = new BehaviorSubject<unknown[]>([]);
  const party$ = new Subject<RecordDoc<Party> | undefined>();
  const starred$ = new Subject<RecordDoc<StarredListResponse> | undefined>();
  mocks.outbox$ = outbox$;
  mocks.draft$ = draft$;
  mocks.chat$ = chat$;
  mocks.rows$ = rows$;
  mocks.images$ = images$;
  mocks.live$ = live$;
  mocks.jobs$ = jobs$;
  mocks.party$ = party$;
  mocks.starred$ = starred$;
  const status = {
    state: 'authenticated',
    capabilities: null,
    authStatus: null,
    account: null,
    authMode: 'single',
    hasAccounts: true,
    setupAllowed: false,
    needsSetup: false,
    error: null,
    online: true,
    updatedAt: 1,
  };
  const chatState = {
    chat: {
      id: 'c1',
      name: 'Chat 1',
      created_at: 1,
      updated_at: 1,
      revision: 1,
      settings: { values: {}, revision: 0, updated_at: 1 },
      has_more_rows: false,
      has_more_images: false,
      synced_at: 1,
    },
    settings: { values: {}, revision: 0, updated_at: 1 },
    rows: [],
    has_more_rows: false,
    images: [],
    actions: [],
    jobs: [],
  };
  mocks.open.mockResolvedValue(chatState);
  const sync = {
    isSupported: () => true,
    status$: of(status),
    observeChats: () => of([]),
    observeChat: () => chat$.asObservable(),
    observeChatRows: () => rows$.asObservable(),
    observeChatImages: () => images$.asObservable(),
    observeLiveForChat: () => live$.asObservable(),
    observeChatJobs: () => jobs$.asObservable(),
    observeDraft: () => draft$.asObservable(),
    observeOutbox: () => outbox$.asObservable(),
    observeUiState: () => of([]),
    observeUiStateHydrated: () => of(false),
    observeRecords: (kind: string) =>
      kind === 'connection'
        ? of([
            {
              kind: 'connection',
              id: 'conn-1',
              data: { id: 'conn-1', type: 'chat', name: 'Chat' },
              updatedAt: 1,
            },
          ])
        : of([]),
    observeRecord: (kind: string) => {
      if (kind === 'party') return party$.asObservable();
      if (kind === 'starred') return starred$.asObservable();
      return of(undefined);
    },
    observeExtensions: () => of([]),
    observeMeta: () => of(undefined),
    observeJobs: () => of([]),
    open: mocks.open,
    getDraft: mocks.getDraft,
    setDraft: mocks.setDraft,
    clearDraft: mocks.clearDraft,
    sendChat: mocks.sendChat,
    writeUiStateValue: mocks.writeUiStateValue,
    retryFailed: mocks.retryFailed,
    discardFailed: mocks.discardFailed,
    chats: {
      list: vi.fn(async () => ({ chats: [] })),
      partyGet: vi.fn(async () => null),
      starredList: vi.fn(async () => ({ notes: [] })),
      updateSettings: vi.fn(),
    },
    prompting: { tokens: { count: vi.fn(async () => ({ counts: [0] })) } },
  };
  return {
    sync,
    deriveTurns: () => [],
    isTurnBoundary: () => false,
    isTailRow: () => false,
    sortRows: (rows: unknown[]) => rows,
    applyMergePatch: () => ({}),
    composeMergePatches: () => ({}),
    isPlainJsonObject: (value: unknown) =>
      typeof value === 'object' && value !== null && !Array.isArray(value),
    SINGLETON_RECORD_ID: 'default',
    RECORD_KINDS: [],
    UI_NAMESPACES: {
      layout: 'ui.layout',
      prefs: 'ui.prefs',
      editor: 'ui.editor',
      surfaces: 'ui.surfaces',
      windows: 'ui.windows',
    },
    UI_OWNER_ID: 'default',
    chatScopePrefix: (chatId: string) => `${encodeURIComponent(chatId)}:`,
    chatBookKey: (chatId: string, bookId: string) =>
      `${encodeURIComponent(chatId)}:${encodeURIComponent(bookId)}`,
    chatEntryScopePrefix: (chatId: string, bookId: string) =>
      `${encodeURIComponent(chatId)}:${encodeURIComponent(bookId)}:`,
    chatEntryRecordId: (chatId: string, bookId: string, entryId: string) =>
      `${encodeURIComponent(chatId)}:${encodeURIComponent(bookId)}:${encodeURIComponent(entryId)}`,
    chatScopeOfRecordId: () => null,
  };
});

import { useChatStore } from '../chat';
import { useSettingsStore } from '../settings';

function outboxRow(overrides: Partial<OutboxRow> = {}): OutboxRow {
  return {
    seq: 1,
    messageKey: 'chat:c1:send:1',
    group: 'chat:c1:turn',
    intentKind: 'action-stream',
    method: 'POST',
    path: '/chats/c1/actions',
    actionType: 'send',
    payload: { text: 'hello' },
    chatId: 'c1',
    state: 'failed',
    attempts: 0,
    error: {
      name: 'ApiError',
      code: 'validation',
      message: 'bad request',
      status: 400,
      retryable: false,
      network: false,
    },
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  mocks.outbox$.next([]);
  mocks.draft$.next(undefined);
  mocks.chat$.next(undefined);
  mocks.rows$.next([]);
  mocks.images$.next([]);
  mocks.live$.next([]);
  mocks.jobs$.next([]);
});

describe('pending send rehydration from outbox', () => {
  it('restores draft after reload for a failed pre-seal send and exposes recovery', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    mocks.outbox$.next([outboxRow()]);
    await nextTick();
    await vi.waitFor(() => expect(chat.draftText).toBe('hello'));
    expect(chat.error?.message).toBe('bad request');
    expect(chat.failedActionRows).toHaveLength(1);

    expect(await chat.retryFailedAction(1)).toBe(true);
    expect(mocks.retryFailed).toHaveBeenCalledWith(1);
    expect(await chat.discardFailedAction(1)).toBe(true);
    expect(mocks.discardFailed).toHaveBeenCalledWith(1);
  });

  it('clears the unchanged draft when a rehydrated inflight send was already accepted', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    chat.setDraft('hello');
    mocks.outbox$.next([
      outboxRow({ state: 'inflight', jobId: 'j1', error: undefined }),
    ]);
    await nextTick();
    await vi.waitFor(() => expect(chat.draftText).toBe(''));
  });

  it('tracks party and starred records reactively across windows', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    mocks.party$.next({
      kind: 'party',
      id: 'c1',
      data: {
        members: [],
        order: [],
        response_mode: 'single',
        universe_reaction: false,
        user: { name: 'User' },
        created_at: 1,
        updated_at: 1,
        revision: 2,
      },
      updatedAt: 1,
    } as unknown as RecordDoc<Party>);
    await nextTick();
    await vi.waitFor(() => expect(chat.party?.revision).toBe(2));

    mocks.starred$.next({
      kind: 'starred',
      id: 'c1',
      data: {
        notes: [
          {
            id: 'sn2',
            entry_id: 'e1',
            lorebook_id: 'b1',
            book_scope: 'chat',
            position: 2,
            enabled: true,
            comment: '',
            title: 'second',
            text: 'two',
            created_at: 1,
            updated_at: 1,
            revision: 1,
          },
          {
            id: 'sn1',
            entry_id: 'e2',
            lorebook_id: 'b1',
            book_scope: 'chat',
            position: 1,
            enabled: true,
            comment: '',
            title: 'first',
            text: 'one',
            created_at: 1,
            updated_at: 1,
            revision: 1,
          },
        ],
      },
      updatedAt: 1,
    } as unknown as RecordDoc<StarredListResponse>);
    await nextTick();
    await vi.waitFor(() =>
      expect(chat.starred.map((note) => note.id)).toEqual(['sn1', 'sn2']),
    );
  });
});

describe('sendSeq', () => {
  it('increments on an accepted send but not on rehydrated pending sends', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    expect(chat.sendSeq).toBe(0);

    mocks.outbox$.next([
      outboxRow({ state: 'pending', messageKey: 'chat:c1:send:rehydrated' }),
    ]);
    await nextTick();
    expect(chat.pendingSends.some((entry) => entry.messageKey === 'chat:c1:send:rehydrated')).toBe(
      true,
    );
    expect(chat.sendSeq).toBe(0);

    // Accept the rehydrated send so the composer is idle again.
    mocks.outbox$.next([outboxRow({ state: 'done', messageKey: 'chat:c1:send:rehydrated' })]);
    await nextTick();
    await vi.waitFor(() => expect(chat.pendingSends).toEqual([]));
    expect(chat.sendSeq).toBe(0);

    // A chat connection override + loaded profile settings make send state 'text'.
    await vi.waitFor(() => expect(useSettingsStore().loaded).toBe(true));
    mocks.chat$.next({
      id: 'c1',
      name: 'Chat 1',
      settings: { values: { connection_id: 'conn-1' }, revision: 0, updated_at: 1 },
      has_more_rows: false,
      has_more_images: false,
      synced_at: 1,
    });
    await nextTick();
    chat.setDraft('hello');
    expect(chat.sendState).toBe('text');

    const result = await chat.send();
    expect(result).toEqual({ ok: true, messageKey: 'mk-send-1' });
    expect(mocks.sendChat).toHaveBeenCalledTimes(1);
    expect(chat.sendSeq).toBe(1);
  });
});
