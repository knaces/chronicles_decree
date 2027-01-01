import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import type { BehaviorSubject } from 'rxjs';
import type { ExtensionDoc, RecordDoc } from '@/sync';
import type {
  ChatImageResponse,
  ChatStateResponse,
  Party,
  PromptContextResponse,
  PromptPayloadResponse,
} from '@/contracts/wire.generated';
import type { ImageRow } from '../chat-core';

const mocks = vi.hoisted(() => ({
  outbox$: undefined as unknown as BehaviorSubject<unknown[]>,
  draft$: undefined as unknown as BehaviorSubject<unknown>,
  chat$: undefined as unknown as BehaviorSubject<unknown>,
  rows$: undefined as unknown as BehaviorSubject<unknown[]>,
  images$: undefined as unknown as BehaviorSubject<unknown[]>,
  live$: undefined as unknown as BehaviorSubject<unknown[]>,
  jobs$: undefined as unknown as BehaviorSubject<unknown[]>,
  party$: undefined as unknown as BehaviorSubject<RecordDoc<Party> | undefined>,
  extensionDocsById: new Map<string, BehaviorSubject<ExtensionDoc[]>>(),
  extensionDefsById: new Map<string, BehaviorSubject<RecordDoc<{ definitions: unknown[] }> | undefined>>(),
  open: vi.fn(),
  contextPreview: vi.fn(),
  partyGet: vi.fn(),
  partyUpdate: vi.fn(),
  search: vi.fn(),
  payloadPreview: vi.fn(),
  extensionsList: vi.fn(),
  updateImage: vi.fn(),
  deleteImage: vi.fn(),
  deleteImageGroup: vi.fn(),
  moveImage: vi.fn(),
  reanchorImage: vi.fn(),
  loadOlderImages: vi.fn(),
  updateSettings: vi.fn(),
  setDraft: vi.fn(async () => {}),
  clearDraft: vi.fn(async () => {}),
  getDraft: vi.fn(async () => ''),
  sendChat: vi.fn(async () => ({ messageKey: 'mk-send-1' })),
  stopChat: vi.fn(async () => ({ messageKey: 'mk-cancel-1' })),
  stopAndSendChat: vi.fn(async () => ({
    cancel: { messageKey: 'mk-cancel-1' },
    send: { messageKey: 'mk-send-1' },
  })),
  branch: vi.fn(),
  writeUiStateValue: vi.fn(async () => ({ row: {}, outbox: {} })),
  retryFailed: vi.fn(async () => true),
  discardFailed: vi.fn(async () => true),
  readUiState: vi.fn(async () => ({ rows: [] })),
  connectionsList: vi.fn(),
  profileEffective: vi.fn(),
  stepUp: vi.fn(),
}));

vi.mock('@/sync', async () => {
  const { BOOTING_SYNC_STATUS } = await import('@/sync/worker-rpc');
  const { BehaviorSubject: Subject, of } = await import('rxjs');
  const { createMirrorMock } = await import('./mirror-mock');
  const mirror = createMirrorMock();
  const outbox$ = new Subject<unknown[]>([]);
  const draft$ = new Subject<unknown>(undefined);
  const chat$ = new Subject<unknown>(undefined);
  const rows$ = new Subject<unknown[]>([]);
  const images$ = new Subject<unknown[]>([]);
  const live$ = new Subject<unknown[]>([]);
  const jobs$ = new Subject<unknown[]>([]);
  const party$ = new Subject<RecordDoc<Party> | undefined>(undefined);
  mocks.outbox$ = outbox$ as unknown as BehaviorSubject<unknown[]>;
  mocks.draft$ = draft$ as unknown as BehaviorSubject<unknown>;
  mocks.chat$ = chat$ as unknown as BehaviorSubject<unknown>;
  mocks.rows$ = rows$ as unknown as BehaviorSubject<unknown[]>;
  mocks.images$ = images$ as unknown as BehaviorSubject<unknown[]>;
  mocks.live$ = live$ as unknown as BehaviorSubject<unknown[]>;
  mocks.jobs$ = jobs$ as unknown as BehaviorSubject<unknown[]>;
  mocks.party$ = party$ as unknown as BehaviorSubject<RecordDoc<Party> | undefined>;

  function extensionDocs$(id: string) {
    let subject = mocks.extensionDocsById.get(id);
    if (!subject) {
      subject = new Subject<ExtensionDoc[]>([]);
      mocks.extensionDocsById.set(id, subject);
    }
    return subject;
  }
  function extensionDefs$(id: string) {
    let subject = mocks.extensionDefsById.get(id);
    if (!subject) {
      subject = new Subject<RecordDoc<{ definitions: unknown[] }> | undefined>(undefined);
      mocks.extensionDefsById.set(id, subject);
    }
    return subject;
  }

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
  const chatState: ChatStateResponse = {
    chat: { id: 'c1', name: 'Chat 1', created_at: 1, updated_at: 1, revision: 1, active_at: 1, preview: {} },
    settings: { values: {}, revision: 0, updated_at: 1 },
    rows: [],
    has_more_rows: false,
    has_more_images: false,
    images: [],
    actions: [],
    jobs: [],
    stages: [],
  };
  const contextState: PromptContextResponse = {
    chat_id: 'c1',
    blocks: [],
    main: [],
    budget: null,
    lore_activation: null,
    party_prompts: {},
    prefix_hash: 'prefix-1',
    previous_response_id: '',
    prompt_cache_key: 'cache-1',
    token_estimate: 0,
    warnings: [],
  };
  const partyFixture: Party = {
    created_at: 1,
    members: [],
    fallback: 'none', order: 'roster',
    response_mode: 'parallel',
    revision: 1,
    universe_reaction: 'off',
    updated_at: 1,
    user: { character_id: '', name: 'User' },
  };
  mocks.open.mockResolvedValue(chatState);
  mocks.contextPreview.mockResolvedValue(contextState);
  mocks.partyGet.mockResolvedValue(partyFixture);
  mocks.partyUpdate.mockResolvedValue(partyFixture);
  mocks.search.mockResolvedValue({ hits: [] });
  mocks.updateSettings.mockResolvedValue({ values: {}, revision: 1, updated_at: 1 });
  mocks.connectionsList.mockResolvedValue([
    {
      api_id: 'api1',
      context_size: 8192,
      created_at: 1,
      extra_headers: {},
      id: 'conn-1',
      max_concurrency: 2,
      model: 'gpt-4o-mini',
      name: 'Chat',
      options: {},
      party: {},
      provider_config: {},
      revision: 1,
      scroll: {},
      tokenizer: '',
      type: 'chat',
      updated_at: 1,
    },
  ]);
  mocks.profileEffective.mockResolvedValue({ values: {} });
  mocks.payloadPreview.mockResolvedValue(payloadFixture());
  mocks.extensionsList.mockResolvedValue({ definitions: [], records: [] });
  mocks.updateImage.mockResolvedValue(makeImage({ revision: 2 }));
  mocks.deleteImage.mockResolvedValue({});
  mocks.deleteImageGroup.mockResolvedValue({ deleted_ids: ['img1'] });
  mocks.moveImage.mockResolvedValue(makeImage({ revision: 2, position: 10 }));
  mocks.reanchorImage.mockResolvedValue(makeImage({ revision: 2, anchor_turn_id: 'r1' }));

  const applyMergePatch = (target: unknown, patch: Record<string, unknown>): unknown => {
    const base =
      target && typeof target === 'object' && !Array.isArray(target)
        ? { ...(target as Record<string, unknown>) }
        : {};
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete base[key];
      else if (value && typeof value === 'object' && !Array.isArray(value)) {
        base[key] = applyMergePatch(base[key], value as Record<string, unknown>);
      } else {
        base[key] = value;
      }
    }
    return base;
  };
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
    observeExtensions: (id: string) => extensionDocs$(id).asObservable(),
    observeRecords: mirror.observeRecords,
    observeRecord: (kind: string, id: string) => {
      if (kind === 'party') return party$.asObservable();
      if (kind === 'chat_extensions') return extensionDefs$(id).asObservable();
      return mirror.observeRecord(kind, id);
    },
    getDraft: mocks.getDraft,
    setDraft: mocks.setDraft,
    clearDraft: mocks.clearDraft,
    sendChat: mocks.sendChat,
    stopChat: mocks.stopChat,
    stopAndSendChat: mocks.stopAndSendChat,
    writeUiStateValue: mocks.writeUiStateValue,
    retryFailed: mocks.retryFailed,
    discardFailed: mocks.discardFailed,
    readUiState: mocks.readUiState,
    providers: mirror.providers({ connections: { list: mocks.connectionsList } }),
    profile: mirror.profile({ effective: { get: mocks.profileEffective } }),
    prompting: {
      tokens: { count: vi.fn(async () => ({ counts: [0], encoding: 'cl100k' })) },
    },
    chats: {
      open: mocks.open,
      contextPreview: mocks.contextPreview,
      partyGet: mocks.partyGet,
      partyUpdate: mocks.partyUpdate,
      search: mocks.search,
      updateSettings: mocks.updateSettings,
      payloadPreview: mocks.payloadPreview,
      extensionsList: mocks.extensionsList,
      updateImage: mocks.updateImage,
      deleteImage: mocks.deleteImage,
      deleteImageGroup: mocks.deleteImageGroup,
      moveImage: mocks.moveImage,
      reanchorImage: mocks.reanchorImage,
      loadOlderRows: vi.fn(),
      loadOlderImages: mocks.loadOlderImages,
      updateRow: vi.fn(),
      deleteRow: vi.fn(),
      deleteRowsRange: vi.fn(),
      moveRow: vi.fn(),
      branch: mocks.branch,
      selectVariant: vi.fn(),
      removeVariant: vi.fn(),
      runCommand: vi.fn(),
    },
    auth: { stepUp: mocks.stepUp },
  };
  return {
    BOOTING_SYNC_STATUS,
    sync,
    applyMergePatch,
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
  };
});

import { useChatStore } from '../chat';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function chatStateFor(chatId: string): ChatStateResponse {
  return {
    chat: { id: chatId, name: `Chat ${chatId}`, created_at: 1, updated_at: 1, revision: 1, active_at: 1, preview: {} },
    settings: { values: {}, revision: 0, updated_at: 1 },
    rows: [],
    has_more_rows: false,
    has_more_images: false,
    images: [],
    actions: [],
    jobs: [],
    stages: [],
  };
}

function makeImage(overrides: Partial<ChatImageResponse> = {}): ImageRow {
  return {
    id: 'img1',
    short_id: 'picture-1',
    tags: [],
    position: 5,
    anchor_turn_id: null,
    variant_of: '',
    status: 'ready',
    origin: 'scene',
    prompt: 'prompt',
    negative: '',
    focus: '',
    width: 512,
    height: 512,
    seed: 0,
    steps: 20,
    cfg: 7,
    provider: 'p',
    model: 'm',
    mime: 'image/png',
    error: '',
    created_at: 100,
    updated_at: 100,
    revision: 1,
    ...overrides,
  };
}

function payloadFixture(overrides: Partial<PromptPayloadResponse> = {}): PromptPayloadResponse {
  return {
    blocks: [],
    budget: null,
    cached: false,
    chat_id: 'c1',
    grouping: 'full_round',
    lore_activation: null,
    main: [],
    main_key: 'main-key',
    context_size: 8192,
    prefix_hash: 'prefix-hash',
    previous_response_id: '',
    profile: 'scene',
    prompt_cache_key: 'cache-key',
    rebuild_turns: 0,
    rebuilt: false,
    scope_id: 'main',
    surface: 'user',
    token_estimate: 10,
    total_tokens: 10,
    turns_since_rebuild: 0,
    warnings: [],
    ...overrides,
  };
}

beforeEach(async () => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  for (const value of Object.values(mocks)) {
    if (
      value &&
      typeof value === 'object' &&
      'mockReset' in value &&
      typeof (value as { mockReset?: unknown }).mockReset === 'function'
    ) {
      (value as unknown as { mockReset: () => void }).mockReset();
    }
  }
  mocks.stepUp.mockResolvedValue({ step_up: true });
  mocks.open.mockResolvedValue(chatStateFor('c1'));
  mocks.contextPreview.mockResolvedValue({
    chat_id: 'c1',
    blocks: [],
    main: [],
    budget: null,
    lore_activation: null,
    party_prompts: {},
    prefix_hash: 'prefix-1',
    previous_response_id: '',
    prompt_cache_key: 'cache-1',
    token_estimate: 0,
    warnings: [],
  });
  mocks.partyGet.mockResolvedValue({
    created_at: 1,
    members: [],
    fallback: 'none', order: 'roster',
    response_mode: 'parallel',
    revision: 1,
    universe_reaction: 'off',
    updated_at: 1,
    user: { character_id: '', name: 'User' },
  });
  mocks.partyUpdate.mockResolvedValue({
    created_at: 1,
    members: [],
    fallback: 'none', order: 'roster',
    response_mode: 'parallel',
    revision: 2,
    universe_reaction: 'off',
    updated_at: 2,
    user: { character_id: '', name: 'User' },
  });
  mocks.payloadPreview.mockResolvedValue(payloadFixture());
  mocks.extensionsList.mockResolvedValue({ definitions: [], records: [] });
  mocks.updateImage.mockResolvedValue(makeImage({ revision: 2 }));
  mocks.deleteImage.mockResolvedValue({});
  mocks.deleteImageGroup.mockResolvedValue({ deleted_ids: ['img1'] });
  mocks.moveImage.mockResolvedValue(makeImage({ revision: 2, position: 10 }));
  mocks.reanchorImage.mockResolvedValue(makeImage({ revision: 2, anchor_turn_id: 'r1' }));
  mocks.updateSettings.mockResolvedValue({ values: {}, revision: 1, updated_at: 1 });
  mocks.search.mockResolvedValue({ hits: [] });
  mocks.connectionsList.mockResolvedValue([
    {
      api_id: 'api1',
      context_size: 8192,
      created_at: 1,
      extra_headers: {},
      id: 'conn-1',
      max_concurrency: 2,
      model: 'gpt-4o-mini',
      name: 'Chat',
      options: {},
      party: {},
      provider_config: {},
      revision: 1,
      scroll: {},
      tokenizer: '',
      type: 'chat',
      updated_at: 1,
    },
  ]);
  mocks.profileEffective.mockResolvedValue({ values: {} });
  mocks.extensionDocsById.clear();
  mocks.extensionDefsById.clear();
  mocks.outbox$.next([]);
  mocks.draft$.next(undefined);
  mocks.chat$.next(undefined);
  mocks.rows$.next([]);
  mocks.images$.next([]);
  mocks.live$.next([]);
  mocks.jobs$.next([]);
  mocks.party$.next(undefined);
});

describe('chat store party writes', () => {
  it('updates the party roster, clears partyError, and adopts the current party on 409', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    const input = {
      expected_revision: 1,
      members: [],
      fallback: 'none', order: 'roster',
      response_mode: 'parallel',
      universe_reaction: 'off',
      user: { character_id: '', name: 'User' },
    };
    const updated = {
      created_at: 1,
      members: [],
      fallback: 'none', order: 'roster',
      response_mode: 'parallel',
      revision: 2,
      universe_reaction: 'off',
      updated_at: 2,
      user: { character_id: '', name: 'User' },
    };
    mocks.partyUpdate.mockResolvedValueOnce(updated);
    await expect(chat.updateParty(input)).resolves.toEqual(updated);
    expect(mocks.partyUpdate).toHaveBeenCalledWith('c1', input);
    expect(chat.partyError).toBeNull();
    expect(chat.partyLoaded).toBe(true);

    mocks.partyUpdate.mockRejectedValueOnce({
      status: 500,
      code: 'internal',
      message: 'party boom',
      requestId: 'req-party',
    });
    await expect(chat.updateParty(input)).resolves.toBeNull();
    expect(chat.partyError).toEqual({
      status: 500,
      code: 'internal',
      message: 'party boom',
      requestId: 'req-party',
    });
    expect(chat.error).toBeNull();
    chat.clearPartyError();
    expect(chat.partyError).toBeNull();

    mocks.partyGet.mockClear();
    mocks.partyUpdate.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'party revision conflict',
      current: updated,
    });
    await expect(chat.updateParty(input)).resolves.toBeNull();
    expect(mocks.partyGet).toHaveBeenCalledWith('c1');
    expect(chat.partyError).toMatchObject({
      status: 409,
      code: 'conflict',
      message: 'party revision conflict',
    });

    // Switching chats clears partyError.
    mocks.open.mockResolvedValueOnce(chatStateFor('c2'));
    await chat.openChat('c2');
    expect(chat.partyError).toBeNull();
    mocks.partyUpdate.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'party conflict on c2',
    });
    await expect(chat.updateParty(input)).resolves.toBeNull();
    expect(chat.partyError?.message).toBe('party conflict on c2');
  });
});

describe('chat store image row mutations', () => {
  it('sends CAS bodies to the facade, records imageError, and resyncs on conflicts', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');

    const updated = makeImage({ revision: 2, prompt: 'new' });
    const updateBody = { expected_revision: 1, prompt: 'new', negative: '', focus: '', tags: [] };
    mocks.updateImage.mockResolvedValueOnce(updated);
    await expect(chat.updateImage('img1', updateBody)).resolves.toEqual(updated);
    expect(mocks.updateImage).toHaveBeenCalledWith('c1', 'img1', updateBody);
    expect(chat.imageError).toBeNull();

    mocks.deleteImage.mockResolvedValueOnce({});
    await expect(chat.deleteImage('img1', 2)).resolves.toBe(true);
    expect(mocks.deleteImage).toHaveBeenCalledWith('c1', 'img1', { expected_revision: 2 });

    mocks.deleteImageGroup.mockResolvedValueOnce({ deleted_ids: ['img1', 'img2'] });
    await expect(chat.deleteImageGroup('img1', 2)).resolves.toEqual(['img1', 'img2']);
    expect(mocks.deleteImageGroup).toHaveBeenCalledWith('c1', 'img1', { expected_revision: 2 });

    const moveBody = { expected_revision: 3, before: { kind: 'row', id: 'r1' } };
    const moved = makeImage({ revision: 4, position: 5 });
    mocks.moveImage.mockResolvedValueOnce(moved);
    await expect(chat.moveImage('img1', moveBody)).resolves.toEqual(moved);
    expect(mocks.moveImage).toHaveBeenCalledWith('c1', 'img1', moveBody);

    const anchorBody = { expected_revision: 4, anchor_turn_id: 'r9' };
    const anchored = makeImage({ revision: 5, anchor_turn_id: 'r9' });
    mocks.reanchorImage.mockResolvedValueOnce(anchored);
    await expect(chat.reanchorImage('img1', anchorBody)).resolves.toEqual(anchored);
    expect(mocks.reanchorImage).toHaveBeenCalledWith('c1', 'img1', anchorBody);

    // Non-conflict failure records imageError only and returns null/false.
    mocks.updateImage.mockRejectedValueOnce({
      status: 400,
      code: 'validation',
      message: 'bad image',
    });
    await expect(chat.updateImage('img1', updateBody)).resolves.toBeNull();
    expect(chat.imageError).toEqual({ status: 400, code: 'validation', message: 'bad image' });
    expect(chat.error).toBeNull();
    chat.clearImageError();
    expect(chat.imageError).toBeNull();

    mocks.deleteImageGroup.mockRejectedValueOnce({
      status: 500,
      code: 'internal',
      message: 'delete boom',
    });
    await expect(chat.deleteImageGroup('img1', 2)).resolves.toBeNull();
    expect(chat.imageError?.message).toBe('delete boom');

    mocks.deleteImage.mockRejectedValueOnce({
      status: 400,
      code: 'validation',
      message: 'bad delete',
    });
    await expect(chat.deleteImage('img1', 1)).resolves.toBe(false);
    expect(chat.imageError?.message).toBe('bad delete');

    // 409 conflict triggers resyncChat and keeps the inline image error.
    mocks.open.mockClear();
    mocks.updateImage.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'image revision conflict',
      current: updated,
    });
    await expect(chat.updateImage('img1', updateBody)).resolves.toBeNull();
    expect(chat.imageError?.code).toBe('conflict');
    await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledWith('c1'));
    expect(chat.imageError?.code).toBe('conflict');

    // Switching chats resets imageError; no-active-chat writes are no-ops.
    mocks.open.mockResolvedValueOnce(chatStateFor('c2'));
    await chat.openChat('c2');
    expect(chat.imageError).toBeNull();
    chat.closeChat();
    mocks.updateImage.mockClear();
    await expect(chat.updateImage('img1', updateBody)).resolves.toBeNull();
    expect(mocks.updateImage).not.toHaveBeenCalled();
  });
});

describe('chat store media error tracking and retry routing', () => {
  function chatDocWithMoreImages() {
    return {
      id: 'c1',
      name: 'Chat 1',
      created_at: 1,
      updated_at: 1,
      revision: 1,
      settings: { values: {}, revision: 0, updated_at: 1 },
      has_more_rows: false,
      has_more_images: true,
      synced_at: 1,
    };
  }

  it('records older/refresh/resync media errors separately and dispatches the recorded op on retry', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    mocks.open.mockClear();
    mocks.chat$.next(chatDocWithMoreImages());
    await nextTick();
    expect(chat.hasMoreImages).toBe(true);

    // Older paging failure: media-scoped only (generic chat.error stays null).
    mocks.loadOlderImages.mockRejectedValueOnce({
      status: 503,
      code: 'unavailable',
      message: 'older page failed',
      requestId: 'req-older',
    });
    await expect(chat.loadOlderImages()).resolves.toBeNull();
    expect(chat.lastMediaError).toMatchObject({
      status: 503,
      code: 'unavailable',
      message: 'older page failed',
      requestId: 'req-older',
    });
    expect(chat.lastMediaErrorOp).toBe('older');
    expect(chat.error).toBeNull();

    // retryMedia clears the recorded error and re-dispatches loadOlderImages.
    mocks.loadOlderImages.mockResolvedValueOnce({ images: [], has_more: false });
    await chat.retryMedia();
    expect(mocks.loadOlderImages).toHaveBeenCalledTimes(2);
    expect(mocks.open).not.toHaveBeenCalled();
    expect(chat.lastMediaError).toBeNull();
    expect(chat.lastMediaErrorOp).toBeNull();
    expect(chat.error).toBeNull();

    // Refresh failure: media-scoped only; retry dispatches refreshActive.
    mocks.open.mockRejectedValueOnce({
      status: 500,
      code: 'internal',
      message: 'refresh failed',
      requestId: 'req-refresh',
    });
    await expect(chat.refreshActive()).resolves.toBe(false);
    expect(chat.lastMediaError?.message).toBe('refresh failed');
    expect(chat.lastMediaErrorOp).toBe('refresh');
    expect(chat.error).toBeNull();

    mocks.open.mockResolvedValueOnce(chatStateFor('c1'));
    await chat.retryMedia();
    expect(mocks.open).toHaveBeenCalledTimes(2);
    expect(chat.lastMediaError).toBeNull();
    expect(chat.lastMediaErrorOp).toBeNull();
    expect(chat.error).toBeNull();

    // Generic resync failure keeps chat.error and records media op resync.
    mocks.open.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'resync failed',
      requestId: 'req-resync',
    });
    await expect(chat.resyncChat()).resolves.toBe(false);
    expect(chat.error?.message).toBe('resync failed');
    expect(chat.lastMediaError?.message).toBe('resync failed');
    expect(chat.lastMediaErrorOp).toBe('resync');

    mocks.open.mockResolvedValueOnce(chatStateFor('c1'));
    await chat.retryMedia();
    expect(mocks.open).toHaveBeenCalledTimes(4);
    expect(mocks.loadOlderImages).toHaveBeenCalledTimes(2);
    expect(chat.error).toBeNull();
    expect(chat.lastMediaError).toBeNull();
    expect(chat.lastMediaErrorOp).toBeNull();

    // Media error tracking resets on chat switch.
    mocks.loadOlderImages.mockRejectedValueOnce({
      status: 500,
      code: 'internal',
      message: 'older on c1',
    });
    await chat.loadOlderImages();
    expect(chat.lastMediaErrorOp).toBe('older');
    mocks.open.mockResolvedValueOnce(chatStateFor('c2'));
    await chat.openChat('c2');
    expect(chat.lastMediaError).toBeNull();
    expect(chat.lastMediaErrorOp).toBeNull();
  });

  it('does not dispatch retryMedia without a recorded media op', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    mocks.open.mockClear();
    await chat.retryMedia();
    expect(mocks.loadOlderImages).not.toHaveBeenCalled();
    expect(mocks.open).not.toHaveBeenCalled();
    expect(chat.lastMediaError).toBeNull();
  });
});

describe('chat store payload preview and extensions', () => {
  it('loads payload preview with sequence guard and resets on chat switch', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    expect(chat.payloadPreview).toBeNull();
    expect(chat.payloadLoading).toBe(false);
    expect(chat.payloadError).toBeNull();

    const payload = payloadFixture();
    mocks.payloadPreview.mockResolvedValueOnce(payload);
    await expect(chat.loadPayloadPreview()).resolves.toEqual(payload);
    expect(mocks.payloadPreview).toHaveBeenCalledWith('c1', {});
    expect(chat.payloadPreview).toEqual(payload);
    expect(chat.payloadLoading).toBe(false);
    expect(chat.payloadError).toBeNull();

    const input = { surface: 'party' as const, grouping: 'party_rows' };
    const partyPayload = payloadFixture({ surface: 'party' });
    mocks.payloadPreview.mockResolvedValueOnce(partyPayload);
    await chat.loadPayloadPreview(input);
    expect(mocks.payloadPreview).toHaveBeenLastCalledWith('c1', input);

    mocks.payloadPreview.mockRejectedValueOnce({
      status: 503,
      code: 'unavailable',
      message: 'payload offline',
    });
    await expect(chat.loadPayloadPreview()).resolves.toBeNull();
    expect(chat.payloadError).toEqual({
      status: 503,
      code: 'unavailable',
      message: 'payload offline',
    });
    expect(chat.payloadPreview).toEqual(partyPayload);

    const stalePending = deferred<PromptPayloadResponse>();
    const fresh = payloadFixture({ profile: 'fresh' });
    mocks.payloadPreview.mockReturnValueOnce(stalePending.promise);
    mocks.payloadPreview.mockResolvedValueOnce(fresh);
    const stale = chat.loadPayloadPreview();
    const latest = chat.loadPayloadPreview({ surface: 'user' });
    expect(chat.payloadLoading).toBe(true);
    await expect(latest).resolves.toEqual(fresh);
    expect(chat.payloadLoading).toBe(false);
    stalePending.resolve(payloadFixture({ profile: 'stale' }));
    await expect(stale).resolves.toBeNull();
    expect(chat.payloadPreview?.profile).toBe('fresh');
    expect(chat.payloadError).toBeNull();

    mocks.open.mockResolvedValueOnce(chatStateFor('c2'));
    await chat.openChat('c2');
    expect(chat.payloadPreview).toBeNull();
    expect(chat.payloadLoading).toBe(false);
    expect(chat.payloadError).toBeNull();
  });

  it('projects extension records/definitions from mirrors and loads via extensionsList', async () => {
    const chat = useChatStore();
    await chat.openChat('c1');
    expect(chat.extensionsLoaded).toBe(false);
    expect(chat.extensionRecords).toEqual([]);
    expect(chat.extensionDefinitions).toEqual([]);

    const docs$ = mocks.extensionDocsById.get('c1');
    const defs$ = mocks.extensionDefsById.get('c1');
    expect(docs$).toBeDefined();
    expect(defs$).toBeDefined();
    docs$?.next([
      {
        chatId: 'c1',
        extUid: 'demo.stats',
        namespace: 'stats',
        entry: 'hero',
        value: { hp: 12, mood: 'wary' },
        revision: 2,
        createdAt: 100,
        updatedAt: 200,
        storedAt: 300,
      },
      {
        chatId: 'c1',
        extUid: 'demo.stats',
        namespace: 'stats',
        entry: 'mara',
        value: { hp: 9 },
        revision: 1,
        createdAt: 50,
        updatedAt: 60,
        storedAt: 300,
      },
    ]);
    defs$?.next({
      kind: 'chat_extensions',
      id: 'c1',
      updatedAt: 1,
      data: { definitions: [{ ext_uid: 'demo.stats', name: 'stats' }] },
    });
    await nextTick();
    expect(chat.extensionRecords).toEqual([
      {
        ext_uid: 'demo.stats',
        namespace: 'stats',
        entry: 'hero',
        value: { hp: 12, mood: 'wary' },
        revision: 2,
        created_at: 100,
        updated_at: 200,
      },
      {
        ext_uid: 'demo.stats',
        namespace: 'stats',
        entry: 'mara',
        value: { hp: 9 },
        revision: 1,
        created_at: 50,
        updated_at: 60,
      },
    ]);
    expect(chat.extensionDefinitions).toEqual([{ ext_uid: 'demo.stats', name: 'stats' }]);

    mocks.extensionsList.mockResolvedValueOnce({ definitions: [], records: [] });
    await chat.loadExtensions();
    expect(mocks.extensionsList).toHaveBeenCalledWith('c1');
    expect(chat.extensionsLoaded).toBe(true);
    expect(chat.extensionsLoading).toBe(false);
    expect(chat.extensionsError).toBeNull();

    mocks.extensionsList.mockRejectedValueOnce({
      status: 503,
      code: 'unavailable',
      message: 'ext offline',
    });
    await chat.loadExtensions();
    expect(chat.extensionsError).toEqual({
      status: 503,
      code: 'unavailable',
      message: 'ext offline',
    });
    expect(chat.extensionsLoaded).toBe(true);

    // Chat switch resets loaded/error and re-subscribes observers to the new chat.
    mocks.open.mockResolvedValueOnce(chatStateFor('c2'));
    await chat.openChat('c2');
    expect(chat.extensionsLoaded).toBe(false);
    expect(chat.extensionsError).toBeNull();
    expect(chat.extensionsLoading).toBe(false);
    expect(chat.extensionRecords).toEqual([]);
    expect(chat.extensionDefinitions).toEqual([]);

    mocks.extensionsList.mockRejectedValueOnce({
      status: 500,
      code: 'internal',
      message: 'ext failed',
    });
    await chat.loadExtensions('c2');
    expect(mocks.extensionsList).toHaveBeenLastCalledWith('c2');
    expect(chat.extensionsError?.message).toBe('ext failed');
    expect(chat.extensionsLoaded).toBe(false);

    mocks.extensionsList.mockResolvedValueOnce({ definitions: [], records: [] });
    await chat.loadExtensions();
    expect(chat.extensionsError).toBeNull();
    expect(chat.extensionsLoaded).toBe(true);

    const c2Docs = mocks.extensionDocsById.get('c2');
    c2Docs?.next([
      {
        chatId: 'c2',
        extUid: 'demo.stats',
        namespace: 'stats',
        entry: 'hero',
        value: { hp: 1 },
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
        storedAt: 1,
      },
    ]);
    await nextTick();
    expect(chat.extensionRecords.map((rec) => rec.entry)).toEqual(['hero']);

    chat.closeChat();
    expect(chat.extensionRecords).toEqual([]);
    expect(chat.extensionsLoaded).toBe(false);
  });
});
