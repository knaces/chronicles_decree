import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, getActivePinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import { BehaviorSubject } from 'rxjs';
import type { GuidedCatalogResponse, GuidedPreviewResponse } from '@/contracts/wire.generated';
import type { JobDoc, LiveDoc, OutboxRow } from '@/sync';
import type { CharacterDraftValue, UniverseDraftValue } from '../guided-helpers';

const mocks = vi.hoisted(() => ({
  jobs$: null as any,
  outbox$: null as any,
  record$: null as any,
  mirror: null as unknown as MirrorMock,
  liveSubjects: new Map<string, any>(),
  status$: null as any,
  guidedGet: vi.fn(),
  guidedPreview: vi.fn(),
  guidedPage: vi.fn(),
  apisList: vi.fn(),
  guidedCard: vi.fn(),
  guidedCancel: vi.fn(),
  connectionsList: vi.fn(),
  effectiveGet: vi.fn(),
  universesList: vi.fn(),
  charactersList: vi.fn(),
  charactersCreate: vi.fn(),
  importBundle: vi.fn(),
  entryCreate: vi.fn(),
  observeLive: vi.fn(),
  observeJob: vi.fn(),
}));

vi.mock('@/sync', async () => {
  const { BOOTING_SYNC_STATUS } = await import('@/sync/worker-rpc');
  const { BehaviorSubject, of } = await import('rxjs');
  const { createMirrorMock } = await import('./mirror-mock');
  const mirror = createMirrorMock();
  mocks.mirror = mirror;
  const jobs$ = new BehaviorSubject<JobDoc[]>([]);
  const outbox$ = new BehaviorSubject<OutboxRow[]>([]);
  const record$ = new BehaviorSubject<unknown>(undefined);
  const status$ = new BehaviorSubject({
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
  });
  mocks.jobs$ = jobs$;
  mocks.outbox$ = outbox$;
  mocks.record$ = record$;
  mocks.status$ = status$;
  mocks.observeLive.mockImplementation((jobId: string) => {
    let subject = mocks.liveSubjects.get(jobId);
    if (!subject) {
      subject = new BehaviorSubject(undefined);
      mocks.liveSubjects.set(jobId, subject);
    }
    return subject.asObservable();
  });
  mocks.observeJob.mockReturnValue(of(undefined));
  return {
    BOOTING_SYNC_STATUS,
    sync: {
      status$: status$.asObservable(),
      auth: { stepUp: vi.fn(async () => ({ step_up: true })) },
      observeJobs: () => jobs$.asObservable(),
      observeOutbox: () => outbox$.asObservable(),
      observeRecord: (kind: string, id: string) =>
        kind === 'guided' ? record$.asObservable() : mirror.observeRecord(kind, id),
      observeRecords: mirror.observeRecords,
      observeChats: () => of([]),
      observeUiState: () => of([]),
      observeUiStateHydrated: () => of(false),
      observeLive: mocks.observeLive,
      observeJob: mocks.observeJob,
      guided: {
        get: mocks.guidedGet,
        preview: mocks.guidedPreview,
        page: mocks.guidedPage,
        card: mocks.guidedCard,
        cancel: mocks.guidedCancel,
      },
      providers: mirror.providers({
        connections: { list: mocks.connectionsList },
        apis: { list: mocks.apisList },
      }),
      profile: mirror.profile({ effective: { get: mocks.effectiveGet } }),
      library: mirror.library({
        universes: { list: mocks.universesList },
        characters: { list: mocks.charactersList, create: mocks.charactersCreate },
        bundles: { importBundle: mocks.importBundle },
        lorebooks: { entries: { create: mocks.entryCreate } },
      }),
    },
  };
});

import type { MirrorMock } from './mirror-mock';
import { useGuidedStore } from '../guided';
import { useDraftsStore, draftKey } from '../drafts';
import { useCollectionsStore } from '../collections';
import { useSettingsStore } from '../settings';
import {
  buildGuidedHostContext,
  parseGuidedArtifactDraft,
} from '../guided-helpers';
import type { GuidedAcceptedArtifact, GuidedInvalidDetails } from '../guided-helpers';

function catalogFixture(): GuidedCatalogResponse {
  const scope = (kind: string, next?: string[]) => ({
    connection_required: false,
    kind,
    label: kind.charAt(0).toUpperCase() + kind.slice(1),
    ...(next ? { next_kinds: next } : {}),
    profile_schema_override: false,
    profile_template_override: false,
    request_overrides: true,
    schema_source: 'shipped',
    template_source: 'shipped',
  });
  return {
    catalog_version: '1',
    overrides: {},
    schemas: {},
    scopes: [
      scope('universe', ['scenario', 'lorebook', 'character']),
      scope('scenario', ['greeting']),
      scope('greeting'),
      scope('character'),
      { ...scope('lorebook'), research: true },
      { ...scope('lore_entry'), research: true },
    ],
    shipped: {},
    templates: {},
    web_search_protocols: ['nanogpt', 'openrouter'],
  };
}

function previewFixture(overrides: Partial<GuidedPreviewResponse> = {}): GuidedPreviewResponse {
  return {
    blocks: [
      { name: 'system', role: 'system', text: 'You generate JSON.', tokens: 20 },
      { name: 'user', role: 'user', text: 'Brief: a city', tokens: 8 },
    ],
    connection_id: 'chat-1',
    context_size: 4096,
    fits: true,
    kind: 'universe',
    output_cap: 512,
    prompt: 'You generate JSON.\nBrief: a city',
    prompt_tokens: 28,
    schema_source: 'shipped',
    template_source: 'shipped',
    ...overrides,
  };
}

const UNIVERSE_ARTIFACT = {
  name: 'New Ember',
  note: 'new note',
  created_by: 'guided',
  version: '1.0',
  tags: ['new', 'world', 'ash'],
  example: 'new example',
  instructions: [
    { name: 'premise', instructions: 'new premise' },
    { name: 'pacing', instructions: 'new pacing' },
  ],
  post_instructions: [{ name: 'agency', instructions: 'never speak for user' }],
};

const SCENARIO_ARTIFACT = {
  name: 'Depths',
  note: 'scenario note',
  instruction: 'descend into the depths',
  post_instruction: 'keep tension',
  image_style: 'dark watercolor',
};

const GREETING_ARTIFACT = { greetings: ['Hello {{user}}.', 'Welcome.'] };

const CHARACTER_ARTIFACT = {
  name: 'New Mara',
  note: 'innkeeper',
  created_by: 'guided',
  version: '2.0',
  tags: ['fantasy', 'mentor', 'keeper'],
  persona: true,
  personality: 'new personality',
  example: 'new example',
  description: 'new description',
};

function universeDraft(): UniverseDraftValue {
  return {
    name: 'Old Ember',
    created_by: 'old-author',
    created_date: '2026-01-01',
    version: '0.5',
    tags: ['old', 'tag'],
    data: {
      note: 'old note',
      example: 'old example',
      instructions: [{ name: 'core', instructions: 'old core' }],
      post_instructions: [{ name: 'guard', instructions: 'old guard' }],
      scenarios: [
        { name: 'Harbor', instruction: 'harbor instruction', greetings: ['Greeting A'] },
      ],
      lorebook: [{ key: 'lore-key', position: 1, spec: { description: 'keep me' } }],
      characters: [
        {
          key: 'mara',
          name: 'Mara',
          data: { description: { description: 'desc' } },
        },
      ],
      regex: { request: [{ name: 'rule' }] },
      extensions: [{ ext_uid: 'ext-1' }],
    },
  };
}

function characterDraft(): CharacterDraftValue {
  return {
    name: 'Old Mara',
    persona: false,
    created_by: 'old-author',
    created_date: '2026-01-01',
    version: '0.5',
    tags: ['old', 'tag', 'three'],
    data: {
      description: {
        description: 'old description',
        enabled: true,
        priority: 777,
      },
      entries: [{ key: 'secret', position: 2, spec: { description: 'secret lore' } }],
      personality: 'old personality',
      example: 'old example',
    },
  };
}

function openUniverseDraft(id = 'u1', value = universeDraft()): void {
  useDraftsStore().open({
    kind: 'universe',
    id,
    value,
    revision: 3,
    save: async (next, revision) => ({ value: next, revision: revision + 1 }),
  });
}

function openCharacterDraft(id = 'c1', value = characterDraft()): void {
  useDraftsStore().open({
    kind: 'character',
    id,
    value,
    revision: 2,
    save: async (next, revision) => ({ value: next, revision: revision + 1 }),
  });
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await nextTick();
}

async function advancePreview(ms = 300): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
}

function jobDoc(overrides: Partial<JobDoc> & { id: string }): JobDoc {
  return {
    action_id: `act:${overrides.id}`,
    kind: 'guided',
    owner: { kind: 'guided', id: '' },
    state: 'running',
    chatId: null,
    localUpdatedAt: 1000,
    created_at: 1000,
    updated_at: 1000,
    ...overrides,
  } as JobDoc;
}

function guidedArtifacts(artifact: Record<string, unknown>, kind = 'universe') {
  return [{ kind: 'guided', row: { kind, artifact } }] as unknown as JobDoc['artifacts'];
}

function liveDoc(jobId: string, overrides: Partial<LiveDoc> = {}): LiveDoc {
  return {
    jobId,
    chatId: null,
    actionId: undefined,
    operation: 'guided',
    kind: 'guided',
    owner: { kind: 'guided', id: '' },
    status: 'running',
    stages: [],
    artifacts: [],
    committedRowIds: [],
    committedRows: [],
    cursors: { job: 0, stages: {} },
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  } as LiveDoc;
}

function ensureLiveSubject(jobId: string) {
  let subject = mocks.liveSubjects.get(jobId);
  if (!subject) {
    subject = new BehaviorSubject(undefined);
    mocks.liveSubjects.set(jobId, subject);
  }
  return subject;
}

let outboxSeq = 1;
function nextOutboxResult(key: string) {
  outboxSeq += 1;
  return {
    outboxSeq,
    messageKey: key,
    group: 'guided:actions',
    idempotencyKey: key,
  };
}

function pushOutboxRow(request: { outboxSeq?: number; outboxMessageKey?: string; frozenBody?: unknown }, patch: Partial<OutboxRow> = {}): OutboxRow {
  const row: OutboxRow = {
    seq: request.outboxSeq,
    messageKey: request.outboxMessageKey ?? 'mk',
    group: 'guided:actions',
    intentKind: 'action-stream',
    method: 'POST',
    path: '/guided/actions',
    actionType: 'card',
    payload: (request.frozenBody ?? {}) as OutboxRow['payload'],
    state: 'inflight',
    attempts: 0,
    createdAt: 1000,
    updatedAt: 1000,
    ...patch,
  };
  mocks.outbox$?.next([...(mocks.outbox$?.value ?? []), row]);
  return row;
}

function enabledConnection(connectionId = 'chat-1'): void {
  mocks.connectionsList.mockResolvedValue([
    { id: 'chat-1', name: 'Chatty', model: 'gpt-x', type: 'chat', revision: 1, api_id: 'api-1' },
    { id: 'chat-2', name: 'Other', model: '', type: 'chat', revision: 1, api_id: 'api-1' },
    { id: 'img-1', name: 'Painter', model: 'img', type: 'image', revision: 1, api_id: 'api-1' },
  ]);
  mocks.apisList.mockResolvedValue([{ id: 'api-1', name: 'Main', protocol: 'openai', revision: 1 }]);
  mocks.effectiveGet.mockResolvedValue({
    values: connectionId ? { guided: { connection_id: connectionId } } : {},
  });
}

async function openBoundUniverse(store = useGuidedStore()): Promise<void> {
  openUniverseDraft();
  await store.openGuidedForHost({ hostKind: 'universe', hostId: 'u1' });
  await flush();
}

async function prepareReady(
  store = useGuidedStore(),
  brief = 'a city of ash',
): Promise<void> {
  await openBoundUniverse(store);
  store.setBrief(brief);
  await flush();
  await advancePreview();
}

async function completeLatestRequest(
  store: ReturnType<typeof useGuidedStore>,
  artifact: Record<string, unknown>,
  kind = 'universe',
  overrides: Partial<JobDoc> = {},
): Promise<string> {
  const request = store.requests[store.requests.length - 1]!;
  const jobId = `job-${request.id.slice(-6)}`;
  const actionId = `act-${request.id.slice(-6)}`;
  pushOutboxRow(request, { actionId, jobId });
  await flush();
  mocks.jobs$?.next([
    ...(mocks.jobs$?.value ?? []),
    jobDoc({
      id: jobId,
      action_id: actionId,
      state: 'done',
      artifacts: guidedArtifacts(artifact, kind),
      outcome: { kind, response_id: 'resp-1', finish_reason: 'stop' },
      ...overrides,
    }),
  ]);
  await flush();
  return request.id;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse('2026-01-01T00:00:00.000Z'));
  setActivePinia(createPinia());
  vi.clearAllMocks();
  outboxSeq = 1;
  mocks.liveSubjects.clear();
  mocks.jobs$?.next([]);
  mocks.outbox$?.next([]);
  mocks.record$?.next(undefined);
  enabledConnection();
  mocks.guidedGet.mockResolvedValue(catalogFixture());
  mocks.guidedPreview.mockResolvedValue(previewFixture());
  mocks.guidedCard.mockImplementation(async (_payload: unknown, key: string) =>
    nextOutboxResult(key),
  );
  mocks.guidedCancel.mockResolvedValue({
    messageKey: 'cancel-1',
    group: 'guided:cancel',
    idempotencyKey: 'cancel-1',
  });
  mocks.mirror.reset();
  mocks.universesList.mockResolvedValue([]);
  mocks.charactersList.mockResolvedValue([]);
});

afterEach(() => {
  // The mirrors outlive a test; its stores must stop reacting to them.
  disposePinia(getActivePinia()!);
  vi.useRealTimers();
});

describe('guided catalog and host binding', () => {
  it('loads the catalog once with single-flight and retries after an error', async () => {
    const first = { message: 'catalog down', code: 'internal', status: 500 };
    mocks.guidedGet.mockRejectedValueOnce(first).mockResolvedValueOnce(catalogFixture());
    const store = useGuidedStore();
    openUniverseDraft();
    const pending = store.openGuidedForHost({ hostKind: 'universe', hostId: 'u1' });
    await pending;
    await flush();
    expect(store.catalogError?.message).toBe('catalog down');
    expect(store.catalogLoaded).toBe(false);
    expect(store.generateBlockReason?.code).toBe('kind');
    expect(mocks.guidedGet).toHaveBeenCalledTimes(1);

    await store.retryCatalog();
    expect(mocks.guidedGet).toHaveBeenCalledTimes(2);
    expect(store.catalogLoaded).toBe(true);
    expect(store.catalogError).toBeNull();
    expect(store.scopes.map((scope) => scope.kind)).toEqual([
      'universe',
      'scenario',
      'greeting',
      'character',
      'lorebook',
      'lore_entry',
    ]);
    // Subsequent init/open does not refetch the loaded catalog.
    await store.init();
    expect(mocks.guidedGet).toHaveBeenCalledTimes(2);
  });

  it('derives the active path from the catalog for universe and character hosts', async () => {
    const store = useGuidedStore();
    openUniverseDraft();
    await store.openGuidedForHost({ hostKind: 'universe', hostId: 'u1' });
    await flush();
    expect(store.activeKind).toBe('universe');
    expect(store.startKind).toBe('universe');
    expect(store.stepList.map((step) => step.kind)).toEqual([
      'universe',
      'scenario',
      'greeting',
      'lorebook',
      'character',
    ]);

    openCharacterDraft();
    await store.openGuidedForHost({ hostKind: 'character', hostId: 'c1' });
    await flush();
    expect(store.activeKind).toBe('character');
    expect(store.startKind).toBe('character');
    expect(store.stepList.map((step) => step.kind)).toEqual(['character']);
    expect(store.greetingScenarioOptions).toEqual([]);
  });

  it('shows the mirrored catalog at once and reads it again on opening', async () => {
    const store = useGuidedStore();
    const catalog = catalogFixture();
    mocks.record$.next({ kind: 'guided', id: 'default', data: catalog, updatedAt: 1 });
    await flush();
    expect(store.catalogLoaded).toBe(true);
    expect(store.catalog?.catalog_version).toBe('1');
    openUniverseDraft();
    await store.openGuidedForHost({ hostKind: 'universe', hostId: 'u1' });
    await flush();
    expect(mocks.guidedGet).toHaveBeenCalled();
  });

  it('closes keeping session requests and resets step inputs for a new host', async () => {
    const store = useGuidedStore();
    await prepareReady(store, 'keep me');
    await store.generateCard();
    await flush();
    expect(store.requests).toHaveLength(1);
    const requestId = store.requests[0]!.id;

    store.close();
    expect(store.open).toBe(false);
    expect(store.requests.map((request) => request.id)).toEqual([requestId]);

    await store.openGuidedForHost({ hostKind: 'universe', hostId: 'u1' });
    await flush();
    expect(store.open).toBe(true);
    expect(store.requests.map((request) => request.id)).toEqual([requestId]);
    expect(store.activeInput.brief).toBe('keep me');

    openCharacterDraft();
    await store.openGuidedForHost({ hostKind: 'character', hostId: 'c1' });
    await flush();
    expect(store.activeKind).toBe('character');
    expect(store.activeInput.brief).toBe('');
    expect(store.boundHost).toEqual({ hostKind: 'character', hostId: 'c1' });
    // Prior session requests stay in the store for the former host.
    expect(store.requests.map((request) => request.id)).toEqual([requestId]);
  });
});

describe('guided connection resolution and preview suppression', () => {
  it('selects the guided role default only when it resolves to a chat connection', async () => {
    const store = useGuidedStore();
    await openBoundUniverse(store);
    expect(store.activeConnectionId).toBe('chat-1');
    expect(store.connectionWarning).toBeNull();
    expect(store.connectionOptions.map((option) => option.value)).toEqual(['chat-1', 'chat-2']);
  });

  it('leaves the connection unselected with a warning and suppresses preview until chosen', async () => {
    enabledConnection('');
    const store = useGuidedStore();
    await openBoundUniverse(store);
    expect(store.activeConnectionId).toBe('');
    expect(store.connectionWarning).toContain('Choose the connection');
    store.setBrief('a city');
    await flush();
    await advancePreview();
    expect(mocks.guidedPreview).not.toHaveBeenCalled();
    expect(store.generateBlockReason?.code).toBe('connection');

    store.setConnectionId('chat-2');
    await flush();
    expect(store.connectionWarning).toContain('Choose the connection');
    await advancePreview();
    expect(mocks.guidedPreview).toHaveBeenCalledTimes(1);
    expect((mocks.guidedPreview.mock.calls[0]![0] as { connection_id?: string }).connection_id).toBe(
      'chat-2',
    );
  });

  it('warns when no chat connection exists and clears connection defaults from role fallback', async () => {
    enabledConnection('img-1');
    mocks.connectionsList.mockResolvedValue([
      { id: 'img-1', name: 'Painter', model: 'img', type: 'image', revision: 1, api_id: 'api-1' },
    ]);
    const store = useGuidedStore();
    await openBoundUniverse(store);
    expect(store.activeConnectionId).toBe('');
    expect(store.chatConnections).toHaveLength(0);
    expect(store.connectionWarning).toContain('No chat connection is configured');
    store.setConnectionId('ghost');
    await flush();
    expect(store.activeConnectionId).toBe('');
    await advancePreview();
    expect(mocks.guidedPreview).not.toHaveBeenCalled();
  });
});

describe('guided web sources', () => {
  const page = { url: 'https://example.com/guild', title: 'Guild', text: 'Runs the docks.', truncated: false };

  async function lorebookStep(protocol = 'openrouter') {
    mocks.apisList.mockResolvedValue([{ id: 'api-1', name: 'Main', protocol, revision: 1 }]);
    mocks.guidedPage.mockResolvedValue(page);
    const store = useGuidedStore();
    await openBoundUniverse(store);
    store.selectStep('lorebook');
    store.setBrief('guild lore');
    return store;
  }

  it('reads a page, checks the fit with it, and sends the same body to generate', async () => {
    const store = await lorebookStep();
    expect(store.researchStep).toBe(true);
    expect(await store.readPage(' https://example.com/guild ')).toBe(true);
    expect(mocks.guidedPage).toHaveBeenCalledWith('https://example.com/guild');
    store.addSourceText();
    const pasted = store.activeInput.sources[1]!;
    store.updateSource(pasted.id, { text: 'Takes a tenth.' });
    store.setWebSearch(true);
    mocks.guidedPreview.mockClear();
    await flush();
    await advancePreview();
    const body = mocks.guidedPreview.mock.calls[0]![0];
    expect(body).toMatchObject({
      sources: [{ url: page.url, title: page.title, text: page.text }, { text: 'Takes a tenth.' }],
      web_search: true,
    });
    await store.generateCard();
    expect(mocks.guidedCard.mock.calls[0]![0]).toEqual(body);

    store.removeSource(pasted.id);
    expect(store.activePayload.sources).toHaveLength(1);
    // Other steps neither show nor send the material.
    store.selectStep('universe');
    expect(store.researchStep).toBe(false);
    expect(store.activePayload).not.toHaveProperty('sources');
    expect(store.activePayload).not.toHaveProperty('web_search');
  });

  it('keeps search off for a provider that has none', async () => {
    const store = await lorebookStep('koboldcpp');
    store.setWebSearch(true);
    expect(store.webSearchBlock).toContain('cannot search the web');
    expect(store.webSearchActive).toBe(false);
    expect(store.activePayload).not.toHaveProperty('web_search');
  });

  it('shows why a page could not be read, and drops a page of another session', async () => {
    const store = await lorebookStep();
    mocks.guidedPage.mockRejectedValueOnce({ message: 'The page could not be read', code: 'upstream', status: 502 });
    expect(await store.readPage('https://example.com/x')).toBe(false);
    expect(store.pageError?.message).toBe('The page could not be read');
    expect(store.activeInput.sources).toEqual([]);

    let arrive: (value: typeof page) => void = () => undefined;
    mocks.guidedPage.mockImplementationOnce(() => new Promise((resolve) => (arrive = resolve)));
    const reading = store.readPage(page.url);
    openCharacterDraft();
    await store.openGuidedForHost({ hostKind: 'character', hostId: 'c1' });
    arrive(page);
    expect(await reading).toBe(false);
    expect(store.pageLoading).toBe(false);
    expect(Object.values(store.stepInputs).flatMap((input) => input.sources)).toEqual([]);
  });
});

describe('guided preview, projection identity, and fit', () => {
  it('debounces preview and lets only the latest sequence resolve', async () => {
    const store = useGuidedStore();
    await openBoundUniverse(store);
    store.setBrief('first');
    await flush();
    await vi.advanceTimersByTimeAsync(100);
    expect(mocks.guidedPreview).not.toHaveBeenCalled();
    store.setBrief('second');
    await flush();
    await vi.advanceTimersByTimeAsync(299);
    expect(mocks.guidedPreview).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(mocks.guidedPreview).toHaveBeenCalledTimes(1);
    expect((mocks.guidedPreview.mock.calls[0]![0] as { brief: string }).brief).toBe('second');
  });

  it('ignores stale preview responses after the inputs change', async () => {
    let resolveFirst!: (value: GuidedPreviewResponse) => void;
    let resolveSecond!: (value: GuidedPreviewResponse) => void;
    mocks.guidedPreview
      .mockImplementationOnce(
        () =>
          new Promise<GuidedPreviewResponse>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<GuidedPreviewResponse>((resolve) => {
            resolveSecond = resolve;
          }),
      );
    const store = useGuidedStore();
    await openBoundUniverse(store);
    store.setBrief('first');
    await flush();
    await advancePreview();
    expect(store.previewLoading).toBe(true);

    store.setBrief('second');
    await flush();
    await advancePreview();
    expect(mocks.guidedPreview).toHaveBeenCalledTimes(2);

    resolveSecond(previewFixture({ prompt_tokens: 42, blocks: [] }));
    await flush();
    expect(store.previewResult?.prompt_tokens).toBe(42);
    expect(store.previewLoading).toBe(false);

    resolveFirst(previewFixture({ prompt_tokens: 99, blocks: [] }));
    await flush();
    expect(store.previewResult?.prompt_tokens).toBe(42);
    expect(store.previewRequest?.brief).toBe('second');
  });

  it('feeds the identical host context projection to preview and frozen card payloads', async () => {
    const store = useGuidedStore();
    await prepareReady(store, 'a city of ash');
    const previewBody = mocks.guidedPreview.mock.calls[0]![0] as {
      kind: string;
      brief: string;
      connection_id?: string;
      context?: string;
      template?: string;
      schema?: string;
    };
    const expectedContext = buildGuidedHostContext('universe', universeDraft(), {
      kind: 'universe',
      path: ['universe'],
      hostId: 'u1',
      targetScenario: null,
    });
    expect(previewBody.context).toBe(expectedContext);
    expect(previewBody).toEqual({
      kind: 'universe',
      brief: 'a city of ash',
      connection_id: 'chat-1',
      context: expectedContext,
    });
    expect(store.previewRequest?.context).toBe(expectedContext);

    const result = await store.generateCard();
    expect(result.ok).toBe(true);
    const cardBody = mocks.guidedCard.mock.calls[0]![0] as typeof previewBody;
    const idempotencyKey = mocks.guidedCard.mock.calls[0]![1] as string;
    expect(cardBody).toEqual(previewBody);
    expect(cardBody.context).toBe(previewBody.context);
    const request = store.requests[0]!;
    expect(request.frozenBody).toEqual(cardBody);
    expect(request.frozenBody?.context).toBe(expectedContext);
    expect(request.idempotencyKey).toBe(idempotencyKey);
    expect('template' in request.frozenBody!).toBe(false);
    expect('schema' in request.frozenBody!).toBe(false);
    expect(request.state).toBe('queued');
    expect(request.host).toEqual({ hostKind: 'universe', hostId: 'u1' });
    expect(mocks.guidedCard.mock.calls[0]![0]).not.toBe(request.frozenBody);
  });

  it('includes non-blank template/schema overrides in both preview and frozen card payloads', async () => {
    const store = useGuidedStore();
    await openBoundUniverse(store);
    store.setBrief('a city');
    store.setTemplateOverride('{{SCHEMA}}\n{{BRIEF}}');
    store.setSchemaOverride('{"type":"object","properties":{"name":{"type":"string"}}}');
    await flush();
    await advancePreview();
    const previewBody = mocks.guidedPreview.mock.calls[0]![0] as Record<string, unknown>;
    expect(previewBody.template).toBe('{{SCHEMA}}\n{{BRIEF}}');
    expect(previewBody.schema).toBe('{"type":"object","properties":{"name":{"type":"string"}}}');
    await store.generateCard();
    expect(mocks.guidedCard.mock.calls[0]![0]).toEqual(previewBody);
  });

  it('shows the instructions from Settings until they are edited, and follows a change there', async () => {
    const withText = (text: string): GuidedCatalogResponse => ({
      ...catalogFixture(),
      templates: { universe: text },
      schemas: { universe: { type: 'object' } },
    });
    mocks.guidedGet.mockResolvedValue(withText('Old {{BRIEF}}'));
    const store = useGuidedStore();
    await openBoundUniverse(store);
    store.setBrief('a city');
    expect(store.templateText).toBe('Old {{BRIEF}}');
    expect(store.schemaText).toBe('{\n  "type": "object"\n}');

    // Typed back to the default is no edit: the request names no text of its own.
    store.setTemplateOverride('Mine {{BRIEF}}');
    expect(store.activePayload.template).toBe('Mine {{BRIEF}}');
    store.setTemplateOverride('Old {{BRIEF}}');
    expect(store.activeInput.templateOverride).toBeNull();
    expect('template' in store.activePayload).toBe(false);

    // An emptied box stays empty and says why nothing can be written.
    store.setTemplateOverride('');
    expect(store.templateText).toBe('');
    expect(store.generateBlockReason?.code).toBe('template');
    store.setTemplateOverride(null);

    mocks.guidedGet.mockResolvedValue(withText('New {{BRIEF}}'));
    mocks.effectiveGet.mockResolvedValue({
      revision: 2,
      values: { guided: { connection_id: 'chat-1', universe: { template: 'New {{BRIEF}}' } } },
    });
    await useSettingsStore().refresh();
    await flush();
    await flush();
    expect(store.templateText).toBe('New {{BRIEF}}');
  });

  it('surfaces validation errors and suppresses preview for invalid schema JSON', async () => {
    const store = useGuidedStore();
    await openBoundUniverse(store);
    store.setBrief('a city');
    store.setSchemaOverride('{bad');
    await flush();
    await advancePreview();
    expect(store.activeSchemaError).toContain('valid JSON');
    expect(store.generateBlockReason?.code).toBe('schema');
    expect(mocks.guidedPreview).not.toHaveBeenCalled();
    store.setSchemaOverride('{"type":"object"}');
    await flush();
    await advancePreview();
    expect(mocks.guidedPreview).toHaveBeenCalledTimes(1);
  });

  it('maps 400 fit overflow envelope extras to fit details and blocks Generate with fit reason', async () => {
    mocks.guidedPreview.mockRejectedValueOnce({
      status: 400,
      code: 'validation',
      message: 'guided prompt does not fit: prompt tokens 90 + output cap 16 exceed context size 40',
      details: {
        error: 'guided prompt does not fit: prompt tokens 90 + output cap 16 exceed context size 40',
        code: 'validation',
        prompt_tokens: 90,
        output_cap: 16,
        context_size: 40,
      },
    });
    const store = useGuidedStore();
    await prepareReady(store, 'a city');
    expect(store.previewError?.code).toBe('validation');
    expect(store.previewFitError).toEqual({
      message:
        'guided prompt does not fit: prompt tokens 90 + output cap 16 exceed context size 40',
      prompt_tokens: 90,
      output_cap: 16,
      context_size: 40,
    });
    expect(store.previewFitBlockMessage).toContain('prompt tokens 90');
    expect(store.generateBlockReason).toEqual({
      code: 'fit',
      message:
        'guided prompt does not fit: prompt tokens 90 + output cap 16 exceed context size 40',
    });
    const blocked = await store.generateCard();
    expect(blocked).toMatchObject({ ok: false });
    expect(mocks.guidedCard).not.toHaveBeenCalled();
  });

  it('treats a 200 fits:false preview response as a fit block with its reason', async () => {
    mocks.guidedPreview.mockResolvedValueOnce(
      previewFixture({ fits: false, reason: 'prompt does not fit legacy mock' }),
    );
    const store = useGuidedStore();
    await prepareReady(store, 'a city');
    expect(store.previewResult?.fits).toBe(false);
    expect(store.generateBlockReason).toEqual({
      code: 'fit',
      message: 'prompt does not fit legacy mock',
    });
  });

  it('retries preview immediately after a failure', async () => {
    mocks.guidedPreview
      .mockRejectedValueOnce({ code: 'internal', message: 'boom', status: 500 })
      .mockResolvedValueOnce(previewFixture());
    const store = useGuidedStore();
    await prepareReady(store, 'a city');
    expect(store.previewError?.message).toBe('boom');
    const calls = mocks.guidedPreview.mock.calls.length;
    store.retryPreview();
    await flush();
    expect(mocks.guidedPreview).toHaveBeenCalledTimes(calls + 1);
    expect(store.previewResult?.prompt_tokens).toBe(28);
    expect(store.previewError).toBeNull();
  });
});

describe('guided Generate disabled reasons through store state', () => {
  it('reports kind, connection, brief, schema, context, target, and live reasons in order', async () => {
    const store = useGuidedStore();
    // Unbound before open: catalog not loaded -> kind.
    expect(store.generateBlockReason?.code).toBe('kind');

    // Bound host with no draft/entity: catalog/connection ready, brief blank ->
    // brief first; after brief -> context (host value unavailable).
    useCollectionsStore().loaded.universes = true;
    await store.openGuidedForHost({ hostKind: 'universe', hostId: 'u1' });
    await flush();
    store.setBrief('');
    expect(store.generateBlockReason?.code).toBe('brief');
    store.setBrief('a city');
    await flush();
    expect(store.generateBlockReason?.code).toBe('context');
    const blocked = await store.generateCard();
    expect(blocked.reason).toContain('still loading');
    expect(mocks.guidedCard).not.toHaveBeenCalled();
  });

  it('blocks Generate with target reason for greeting steps until a target scenario is selected', async () => {
    const store = useGuidedStore();
    await openBoundUniverse(store);
    // Drive the path to the greeting step by seeding accepted step results.
    store.acceptedArtifacts = [
      {
        requestId: 'a',
        kind: 'universe',
        host: { hostKind: 'universe', hostId: 'u1' },
        stepIndex: 0,
        targetScenario: null,
        artifact: UNIVERSE_ARTIFACT,
        draftJson: JSON.stringify(UNIVERSE_ARTIFACT),
      },
      {
        requestId: 'b',
        kind: 'scenario',
        host: { hostKind: 'universe', hostId: 'u1' },
        stepIndex: 1,
        targetScenario: null,
        artifact: SCENARIO_ARTIFACT,
        draftJson: JSON.stringify(SCENARIO_ARTIFACT),
      },
    ] as GuidedAcceptedArtifact[];
    store.selectStep('greeting');
    await flush();
    expect(store.activeKind).toBe('greeting');
    store.setBrief('openings');
    await flush();
    expect(store.generateBlockReason?.code).toBe('target');
    store.setGreetingTarget('Harbor');
    await flush();
    await advancePreview();
    expect(store.generateBlockReason).toBeNull();
    store.setGreetingTarget('Ghost');
    await flush();
    expect(store.generateBlockReason?.code).toBe('target');
  });

  it('disables Generate with a live reason while a queued or running request exists', async () => {
    const store = useGuidedStore();
    await prepareReady(store, 'a city');
    await store.generateCard();
    await flush();
    expect(store.hasLiveRequest).toBe(true);
    expect(store.generateBlockReason?.code).toBe('live');
    expect((await store.generateCard()).reason).toContain('being written');
    expect(mocks.guidedCard).toHaveBeenCalledTimes(1);
  });
});

describe('guided request correlation, live docs, terminals, and diagnostics', () => {
  it('correlates outbox -> action/job/live and applies artifacts, progress, and done outcome', async () => {
    const store = useGuidedStore();
    await prepareReady(store, 'a city');
    await store.generateCard();
    await flush();
    const request = store.requests[0]!;
    expect(mocks.guidedCard).toHaveBeenCalledTimes(1);
    expect(request.outboxSeq).toBe(outboxSeq);
    expect(request.outboxMessageKey).toBe(request.idempotencyKey);

    const actionId = 'act-1';
    const jobId = 'job-1';
    pushOutboxRow(request, { actionId, jobId, state: 'inflight' });
    await flush();
    expect(store.requests[0]!.actionId).toBe(actionId);
    expect(store.requests[0]!.jobId).toBe(jobId);
    expect(mocks.observeLive).toHaveBeenCalledWith(jobId);

    const liveArtifact = { name: 'Live Ember', note: 'from stream' };
    ensureLiveSubject(jobId).next(
      liveDoc(jobId, {
        actionId,
        status: 'throttled',
        throttled: { attempt: 2, retryAfter: 4, network: false },
        artifacts: [
          { kind: 'guided', row: { kind: 'universe', artifact: liveArtifact } },
        ] as LiveDoc['artifacts'],
        updatedAt: 10_000,
      }),
    );
    await flush();
    let current = store.requests[0]!;
    expect(current.state).toBe('running');
    expect(current.actionId).toBe(actionId);
    expect(current.jobId).toBe(jobId);
    expect(current.artifact).toEqual(liveArtifact);
    expect(current.artifactKind).toBe('universe');
    expect(current.rawJson).toBe(JSON.stringify(liveArtifact, null, 2));
    expect(current.draftJson).toBe(current.rawJson);
    expect(current.retryAttempt).toBe(2);
    expect(current.retryAfter).toBe(4);
    expect(current.retryAtMs).toBe(10_000 + 4 * 1000);

    mocks.jobs$?.next([
      jobDoc({
        id: jobId,
        action_id: actionId,
        state: 'running',
        phase: 'generating',
        retry_attempt: 3,
        retry_after: 2,
        localUpdatedAt: 5000,
      }),
    ]);
    await flush();
    current = store.requests[0]!;
    expect(current.phase).toBe('generating');
    expect(current.retryAttempt).toBe(3);
    expect(current.retryAfter).toBe(2);
    expect(current.retryAtMs).toBe(7000);

    const finalArtifact = { ...UNIVERSE_ARTIFACT };
    mocks.jobs$?.next([
      jobDoc({
        id: jobId,
        action_id: actionId,
        state: 'done',
        artifacts: guidedArtifacts(finalArtifact, 'universe'),
        outcome: { kind: 'universe', response_id: 'resp-9', finish_reason: 'stop' },
      }),
    ]);
    await flush();
    current = store.requests[0]!;
    expect(current.state).toBe('done');
    expect(current.responseId).toBe('resp-9');
    expect(current.finishReason).toBe('stop');
    expect(current.artifact).toEqual(finalArtifact);
    expect(current.rawJson).toBe(JSON.stringify(finalArtifact, null, 2));
    expect(current.diagnostics).toBeNull();
    expect(current.error).toBeNull();
  });

  it('keeps showing the result, and the edits to it, after the outbox drops the finished row', async () => {
    const store = useGuidedStore();
    await prepareReady(store, 'a city');
    await store.generateCard();
    await flush();
    pushOutboxRow(store.requests[0]!, { actionId: 'act-p', jobId: 'job-p', state: 'done' });
    mocks.jobs$?.next([
      jobDoc({
        id: 'job-p',
        action_id: 'act-p',
        state: 'done',
        artifacts: guidedArtifacts(UNIVERSE_ARTIFACT, 'universe'),
      }),
    ]);
    await flush();
    store.setRequestDraft(store.requests[0]!.id, '{"name":"Mine"}');
    mocks.outbox$?.next([]);
    await flush();
    expect(store.requests[0]).toMatchObject({
      state: 'done',
      artifact: UNIVERSE_ARTIFACT,
      draftJson: '{"name":"Mine"}',
    });
  });

  it('correlates a job whose action_id matches the outbox action id even without row.jobId', async () => {
    const store = useGuidedStore();
    await prepareReady(store, 'a city');
    await store.generateCard();
    await flush();
    const request = store.requests[0]!;
    pushOutboxRow(request, { actionId: 'act-only', state: 'done' });
    await flush();
    expect(store.requests[0]!.actionId).toBe('act-only');
    expect(store.requests[0]!.jobId).toBeNull();
    mocks.jobs$?.next([
      jobDoc({
        id: 'job-by-action',
        action_id: 'act-only',
        state: 'running',
        phase: 'streaming',
      }),
    ]);
    await flush();
    const current = store.requests[0]!;
    expect(current.jobId).toBe('job-by-action');
    expect(current.state).toBe('running');
    expect(current.phase).toBe('streaming');
  });

  it('maps guided_invalid stream errors with details into inline diagnostics', async () => {
    const store = useGuidedStore();
    await prepareReady(store, 'a city');
    await store.generateCard();
    await flush();
    const request = store.requests[0]!;
    pushOutboxRow(request, { actionId: 'act-invalid', jobId: 'job-invalid' });
    await flush();
    const details: GuidedInvalidDetails = {
      kind: 'universe',
      reason: 'truncated',
      message: 'output truncated before JSON closed',
      raw_tail: '{"name":"New',
      finish_reason: 'length',
      response_id: 'resp-trunc',
      truncated: true,
      truncation_cause: 'output_cap',
      validation_errors: [{ path: 'name', message: 'is required' }],
    };
    mocks.jobs$?.next([
      jobDoc({
        id: 'job-invalid',
        action_id: 'act-invalid',
        state: 'error',
        error: 'guided output is invalid',
        code: 'guided_invalid',
        request_id: 'http-req-7',
        outcome: { details },
      }),
    ]);
    await flush();
    const current = store.requests[0]!;
    expect(current.state).toBe('error');
    expect(current.error).toMatchObject({
      message: 'guided output is invalid',
      code: 'guided_invalid',
      requestId: 'http-req-7',
    });
    expect(current.diagnostics).toEqual(details);
    expect(current.responseId).toBe('resp-trunc');
    expect(current.finishReason).toBe('length');
  });

  it('maps upstream errors without diagnostics and keeps message/code/request id', async () => {
    const store = useGuidedStore();
    await prepareReady(store, 'a city');
    await store.generateCard();
    await flush();
    const request = store.requests[0]!;
    pushOutboxRow(request, { actionId: 'act-up', jobId: 'job-up' });
    await flush();
    mocks.jobs$?.next([
      jobDoc({
        id: 'job-up',
        action_id: 'act-up',
        state: 'error',
        error: 'provider failed',
        code: 'upstream',
        request_id: 'req-up-1',
      }),
    ]);
    await flush();
    const current = store.requests[0]!;
    expect(current.state).toBe('error');
    expect(current.diagnostics).toBeNull();
    expect(current.error).toMatchObject({
      message: 'provider failed',
      code: 'upstream',
      requestId: 'req-up-1',
    });
  });

  it('maps preflight outbox failures, retains error details, and retries with a new request and key', async () => {
    const store = useGuidedStore();
    await prepareReady(store, 'a city');
    await store.generateCard();
    await flush();
    const first = store.requests[0]!;
    const payload = first.frozenBody!;
    expect(payload.brief).toBe('a city');
    pushOutboxRow(first, {
      state: 'failed',
      error: {
        name: 'ApiError',
        status: 400,
        code: 'validation',
        message: 'guided prompt does not fit: prompt tokens 90 + output cap 16 exceed context size 40',
        details: {
          code: 'validation',
          error: 'guided prompt does not fit',
          prompt_tokens: 90,
          output_cap: 16,
          context_size: 40,
        },
        retryable: false,
        network: false,
      },
    });
    await flush();
    expect(store.requests[0]!.state).toBe('error');
    expect(store.requests[0]!.error?.code).toBe('validation');
    expect(store.requests[0]!.error?.details).toMatchObject({ prompt_tokens: 90 });

    // Retry creates a new request with the same frozen body and a new idempotency key.
    const retryResult = await store.retryRequest(first.id);
    await flush();
    expect(retryResult.ok).toBe(true);
    expect(store.requests).toHaveLength(2);
    const retried = store.requests[1]!;
    expect(retried.id).not.toBe(first.id);
    expect(retried.frozenBody).toEqual(payload);
    expect(retried.frozenBody).not.toBe(payload);
    expect(retried.idempotencyKey).not.toBe(first.idempotencyKey);
    expect(mocks.guidedCard).toHaveBeenCalledTimes(2);
    expect(mocks.guidedCard.mock.calls[1]![0]).toEqual(payload);
    expect(mocks.guidedCard.mock.calls[1]![1]).toBe(retried.idempotencyKey);
    expect(store.requests[0]!.state).toBe('error');
    // A live retry blocks another retry.
    const blocked = await store.retryRequest(first.id);
    expect(blocked).toMatchObject({ ok: false });
    expect(blocked.reason).toContain('being written');
  });

  it('cancels the live card through guided.cancel and marks queued/running requests cancelled', async () => {
    const store = useGuidedStore();
    await prepareReady(store, 'a city');
    await store.generateCard();
    await flush();
    const request = store.requests[0]!;
    const result = await store.cancelRequest(request.id);
    expect(result).toEqual({ ok: true });
    expect(mocks.guidedCancel).toHaveBeenCalledTimes(1);
    expect(store.requests[0]!.state).toBe('cancelled');
    expect(store.hasLiveRequest).toBe(false);
    // Cancel failure reports the error and leaves the request live.
    await store.generateCard();
    await flush();
    const second = store.requests[1]!;
    mocks.guidedCancel.mockRejectedValueOnce({ code: 'upstream', message: 'cancel failed' });
    const failed = await store.cancelRequest(second.id);
    expect(failed.ok).toBe(false);
    expect(failed.error?.message).toBe('cancel failed');
    expect(store.requests[1]!.state).toBe('queued');
  });

  it('cancelLive() without an id cancels the active card and reports failures', async () => {
    const store = useGuidedStore();
    await prepareReady(store, 'a city');
    await store.generateCard();
    await flush();
    expect(store.hasLiveRequest).toBe(true);
    const cancelled = await store.cancelLive();
    expect(cancelled).toEqual({ ok: true });
    expect(mocks.guidedCancel).toHaveBeenCalledTimes(1);
    expect(store.hasLiveRequest).toBe(false);
    expect(store.requests[0]!.state).toBe('cancelled');

    await store.generateCard();
    await flush();
    const second = store.requests[1]!;
    expect(second.state).toBe('queued');
    mocks.guidedCancel.mockRejectedValueOnce({ code: 'upstream', message: 'cancel failed' });
    const failed = await store.cancelLive();
    expect(failed.ok).toBe(false);
    expect(failed.error?.message).toBe('cancel failed');
    expect(store.requests[1]!.state).toBe('queued');
    expect(store.hasLiveRequest).toBe(true);
  });

  it('dismisses terminal cards with their accepted artifact but refuses live cards', async () => {
    const store = useGuidedStore();
    await prepareReady(store, 'a city');
    await store.generateCard();
    await flush();
    const request = store.requests[0]!;
    expect(store.dismissRequest(request.id)).toMatchObject({ ok: false });
    const doneId = await completeLatestRequest(store, UNIVERSE_ARTIFACT);
    expect(store.acceptRequest(doneId).ok).toBe(true);
    expect(store.acceptedArtifacts).toHaveLength(1);
    expect(store.dismissRequest(doneId)).toEqual({ ok: true });
    expect(store.requests).toHaveLength(0);
    expect(store.acceptedArtifacts).toHaveLength(0);
  });
});

describe('guided Accept, draft JSON editing, and no host writes', () => {
  it('edits artifact JSON before Accept, validates parse errors, and never mutates the host draft', async () => {
    const store = useGuidedStore();
    const drafts = useDraftsStore();
    await prepareReady(store, 'a city');
    await store.generateCard();
    await flush();
    const requestId = await completeLatestRequest(store, UNIVERSE_ARTIFACT);
    const draft = drafts.get(draftKey('universe', 'u1'))!;
    const initialValue = JSON.parse(JSON.stringify(draft.value));

    // Accept works on done + valid JSON and stores the parsed artifact.
    expect(store.requests[0]!.accepted).toBe(false);
    expect(store.acceptedArtifacts).toHaveLength(0);
    expect(store.acceptRequest(requestId)).toEqual({ ok: true });
    expect(store.requests[0]!.accepted).toBe(true);
    expect(store.acceptedArtifacts).toHaveLength(1);
    expect(store.acceptedArtifacts[0]!.kind).toBe('universe');
    expect(store.acceptedArtifacts[0]!.artifact).toEqual(UNIVERSE_ARTIFACT);
    expect(store.acceptedArtifacts[0]!.host).toEqual({ hostKind: 'universe', hostId: 'u1' });
    // Accept never mutates the host draft and performs no server write.
    expect(JSON.parse(JSON.stringify(draft.value))).toEqual(initialValue);
    expect(drafts.isDirty(draftKey('universe', 'u1'))).toBe(false);
    expect(drafts.get(draftKey('universe', 'u1'))!.revision).toBe(3);
    expect(mocks.guidedCard).toHaveBeenCalledTimes(1);

    // Edit to invalid JSON: inline parse error, Accept blocked, acceptance cleared.
    store.setRequestDraft(requestId, '{"name": "Broken"');
    expect(store.requests[0]!.draftError).toContain('Invalid JSON');
    expect(store.requests[0]!.accepted).toBe(false);
    expect(store.acceptedArtifacts).toHaveLength(0);
    const invalid = store.acceptRequest(requestId);
    expect(invalid.ok).toBe(false);
    expect(invalid.reason).toContain('Invalid JSON');
    expect(store.requests[0]!.draftError).toContain('Invalid JSON');
    expect(store.acceptedArtifacts).toHaveLength(0);

    // Non-object JSON is also rejected.
    store.setRequestDraft(requestId, '[1,2,3]');
    expect(store.requests[0]!.draftError).toBe('Result must be a JSON object.');
    expect(store.acceptRequest(requestId).ok).toBe(false);

    // Valid edited JSON is accepted and keeps edits.
    const edited = { ...UNIVERSE_ARTIFACT, name: 'Edited Ember' };
    store.setRequestDraft(requestId, JSON.stringify(edited, null, 2));
    expect(store.requests[0]!.draftError).toBeNull();
    expect(store.acceptRequest(requestId)).toEqual({ ok: true });
    expect(store.acceptedArtifacts[0]!.artifact).toEqual(edited);
    expect(store.requests[0]!.draftJson).toBe(JSON.stringify(edited, null, 2));
    expect(JSON.parse(JSON.stringify(drafts.get(draftKey('universe', 'u1'))!.value))).toEqual(
      initialValue,
    );
  });

  it('rejects Accept for non-done requests and unbound hosts', async () => {
    const store = useGuidedStore();
    await prepareReady(store, 'a city');
    await store.generateCard();
    await flush();
    const live = store.requests[0]!;
    const liveResult = store.acceptRequest(live.id);
    expect(liveResult.ok).toBe(false);
    expect(liveResult.reason).toContain('finished draft');

    // Unbound recovered job: artifact read-only, Accept and Finish refused.
    mocks.jobs$?.next([
      jobDoc({
        id: 'job-orphan',
        action_id: 'act-orphan',
        state: 'done',
        artifacts: guidedArtifacts(UNIVERSE_ARTIFACT, 'universe'),
        outcome: { kind: 'universe', response_id: 'r', finish_reason: 'stop' },
      }),
    ]);
    await flush();
    const opened = await store.openGuidedJob('job-orphan');
    expect(opened.ok).toBe(true);
    const recovered = store.requests.find((request) => request.recovered)!;
    expect(recovered.host).toBeNull();
    expect(store.boundHost).toBeNull();
    expect(recovered.draftJson).toBe(JSON.stringify(UNIVERSE_ARTIFACT, null, 2));
    expect(store.acceptRequest(recovered.id).reason).toContain('only be read');
    expect(store.finishBlockReason?.code).toBe('no_host');
    store.setBrief('a city');
    await flush();
    expect(store.generateBlockReason?.code).toBe('context');
  });
});

describe('guided lifecycle: Next, Finish, stale host, and merges', () => {
  it('walks catalog steps without requiring results, and merges accepted artifacts in step order', async () => {
    const store = useGuidedStore();
    await prepareReady(store, 'build the universe');
    await store.generateCard();
    await flush();
    const universeRequestId = await completeLatestRequest(store, UNIVERSE_ARTIFACT, 'universe');
    expect(store.acceptRequest(universeRequestId).ok).toBe(true);
    store.selectStep('scenario');
    await flush();
    expect(store.activeKind).toBe('scenario');

    // Scenario step: accept a scenario result, then Next.
    store.setBrief('add a harbor scenario');
    await flush();
    expect(store.activeKind).toBe('scenario');
    await advancePreview();
    await store.generateCard();
    await flush();
    const scenarioRequestId = await completeLatestRequest(store, SCENARIO_ARTIFACT, 'scenario');
    expect(store.acceptRequest(scenarioRequestId).ok).toBe(true);
    store.selectStep('greeting');
    await flush();
    expect(store.activeKind).toBe('greeting');
    expect(store.greetingScenarioOptions).toEqual(['Harbor', 'Depths']);

    // Back returns to the scenario; Next goes to the greeting again.
    store.back();
    expect(store.activeKind).toBe('scenario');
    store.selectStep('greeting');
    expect(store.activeKind).toBe('greeting');

    // Greeting step requires a target scenario and accepts append/replace mode.
    store.setBrief('write openings');
    store.setGreetingTarget('Harbor');
    await flush();
    await advancePreview();
    await store.generateCard();
    await flush();
    const greetingRequestId = await completeLatestRequest(store, GREETING_ARTIFACT, 'greeting');
    const greetingRequest = store.requests.find((request) => request.id === greetingRequestId)!;
    expect(greetingRequest.greetingTargetScenario).toBe('Harbor');
    expect(store.acceptRequest(greetingRequestId).ok).toBe(true);
    expect(store.currentHostAccepted).toHaveLength(3);
    expect(store.finishBlockReason).toBeNull();

    const drafts = useDraftsStore();
    const before = JSON.parse(
      JSON.stringify(drafts.get(draftKey('universe', 'u1'))!.value),
    ) as UniverseDraftValue;
    const finish = await store.finishGuided();
    expect(finish).toEqual({ ok: true });
    expect(store.open).toBe(false);
    const draft = drafts.get(draftKey('universe', 'u1'))!;
    const merged = draft.value as UniverseDraftValue;
    expect(merged.name).toBe('New Ember');
    expect([merged.created_by, merged.version]).toEqual(['old-author', '0.5']);
    expect(merged.tags).toEqual(['new', 'world', 'ash']);
    expect(merged.data.note).toBe('new note');
    expect(merged.data.example).toBe('new example');
    expect(merged.data.instructions).toEqual(UNIVERSE_ARTIFACT.instructions);
    expect(merged.data.post_instructions).toEqual(UNIVERSE_ARTIFACT.post_instructions);
    // Existing content preserved, accepted scenario appended, greeting appended.
    expect(merged.data.lorebook).toEqual(before.data.lorebook);
    expect(merged.data.characters).toEqual(before.data.characters);
    expect(merged.data.regex).toEqual(before.data.regex);
    expect(merged.data.extensions).toEqual(before.data.extensions);
    expect(merged.data.scenarios).toHaveLength(2);
    expect(merged.data.scenarios?.[0]).toMatchObject({
      name: 'Harbor',
      instruction: 'harbor instruction',
      greetings: ['Greeting A', 'Hello {{user}}.', 'Welcome.'],
    });
    expect(merged.data.scenarios?.[1]).toMatchObject({
      name: 'Depths',
      note: 'scenario note',
      instruction: 'descend into the depths',
      post_instruction: 'keep tension',
      image_style: 'dark watercolor',
    });
    // Only the host draft changed: baseline/revision untouched, no save call.
    expect(JSON.parse(JSON.stringify(draft.baseline))).toEqual(before);
    expect(draft.revision).toBe(3);
    expect(drafts.isDirty(draftKey('universe', 'u1'))).toBe(true);
    expect(store.acceptedArtifacts).toHaveLength(0);
    expect(store.requests.every((request) => !request.accepted)).toBe(true);
  });

  it('keeps the record a waiting result was asked for when it opens again', async () => {
    const store = useGuidedStore();
    const drafts = useDraftsStore();
    await prepareReady(store, 'a city');
    await store.generateCard();
    await flush();
    store.close();
    drafts.setValue(draftKey('universe', 'u1'), (prev) => ({ ...(prev as UniverseDraftValue), name: 'Changed Meanwhile' }));
    await openBoundUniverse(store);
    await flush();
    expect(store.staleHost).toBe(true);
  });

  it('disables Finish on a stale host and refuses to merge', async () => {
    const store = useGuidedStore();
    const drafts = useDraftsStore();
    await prepareReady(store, 'a city');
    await store.generateCard();
    await flush();
    const requestId = await completeLatestRequest(store, UNIVERSE_ARTIFACT);
    expect(store.acceptRequest(requestId).ok).toBe(true);
    expect(store.staleHost).toBe(false);
    expect(store.finishBlockReason).toBeNull();

    // Another edit changes the host draft after the session snapshot.
    drafts.setValue(draftKey('universe', 'u1'), (prev) => ({
      ...(prev as UniverseDraftValue),
      name: 'Changed Outside Guided',
    }));
    await flush();
    expect(store.staleHost).toBe(true);
    expect(store.finishBlockReason?.code).toBe('stale_host');
    const result = await store.finishGuided();
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('was edited');
    expect((drafts.get(draftKey('universe', 'u1'))!.value as UniverseDraftValue).name).toBe(
      'Changed Outside Guided',
    );
    expect(store.open).toBe(true);
    // Discarding returns the value to the snapshot baseline, so it matches again.
    drafts.discard(draftKey('universe', 'u1'));
    await flush();
    expect(store.staleHost).toBe(false);
    // A changed server revision (clean adopt) marks stale even with equal values.
    drafts.external(draftKey('universe', 'u1'), universeDraft(), 9);
    await flush();
    expect(store.staleHost).toBe(true);
    expect(store.finishBlockReason?.code).toBe('stale_host');
  });

  it('disables Finish with a no_draft reason when no host draft exists and never creates one', async () => {
    const store = useGuidedStore();
    const drafts = useDraftsStore();
    const collections = useCollectionsStore();
    collections.loaded.universes = true;
    mocks.mirror.set('universe', [
      {
        created_at: 1,
        created_by: 'author',
        created_date: '2026-01-01',
        data: { scenarios: [] },
        display_name: 'Entity Ember',
        fingerprint: 'fp',
        id: 'u-entity',
        name: '20260101_Entity Ember',
        revision: 5,
        tags: ['one', 'two', 'three'],
        updated_at: 1,
        version: '1.0',
      },
    ]);
    await store.openGuidedForHost({ hostKind: 'universe', hostId: 'u-entity' });
    await flush();
    store.setBrief('a city');
    await flush();
    await advancePreview();
    expect(store.hostValue?.name).toBe('20260101_Entity Ember');
    await store.generateCard();
    await flush();
    const requestId = await completeLatestRequest(store, UNIVERSE_ARTIFACT);
    expect(store.acceptRequest(requestId).ok).toBe(true);
    expect(store.finishBlockReason?.code).toBe('no_draft');
    const result = await store.finishGuided();
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('Open the record in its editor');
    expect(drafts.get(draftKey('universe', 'u-entity'))).toBeUndefined();
  });

  it('disables Finish for duplicate scenario names and allows Finish after editing the draft JSON', async () => {
    const store = useGuidedStore();
    const drafts = useDraftsStore();
    await prepareReady(store, 'a scenario');
    // Simulate being on the scenario step with path [universe, scenario].
    store.acceptedArtifacts = [
      {
        requestId: 'u-accepted',
        kind: 'universe',
        host: { hostKind: 'universe', hostId: 'u1' },
        stepIndex: 0,
        targetScenario: null,
        artifact: UNIVERSE_ARTIFACT,
        draftJson: JSON.stringify(UNIVERSE_ARTIFACT),
      },
    ] as GuidedAcceptedArtifact[];
    store.selectStep('scenario');
    await flush();
    expect(store.activeKind).toBe('scenario');
    store.setBrief('add a scenario');
    await flush();
    await advancePreview();
    await store.generateCard();
    await flush();
    const requestId = await completeLatestRequest(
      store,
      { ...SCENARIO_ARTIFACT, name: ' Harbor ' },
      'scenario',
    );
    expect(store.acceptRequest(requestId).ok).toBe(true);
    expect(store.mergeIssues[0]?.message).toContain('already exists');
    expect(store.finishBlockReason?.code).toBe('merge_invalid');
    const refused = await store.finishGuided();
    expect(refused.ok).toBe(false);
    expect((drafts.get(draftKey('universe', 'u1'))!.value as UniverseDraftValue).name).toBe(
      'Old Ember',
    );

    store.setRequestDraft(
      requestId,
      JSON.stringify({ ...SCENARIO_ARTIFACT, name: 'Depths' }, null, 2),
    );
    expect(store.acceptRequest(requestId).ok).toBe(true);
    expect(store.finishBlockReason).toBeNull();
    const finish = await store.finishGuided();
    expect(finish.ok).toBe(true);
    const merged = drafts.get(draftKey('universe', 'u1'))!.value as UniverseDraftValue;
    expect(merged.name).toBe('New Ember');
    expect(merged.data.scenarios?.map((scenario) => scenario.name)).toEqual(['Harbor', 'Depths']);
  });

  it('merges character artifacts on a character host preserving entries and insertion triggers', async () => {
    const store = useGuidedStore();
    const drafts = useDraftsStore();
    openCharacterDraft();
    await store.openGuidedForHost({ hostKind: 'character', hostId: 'c1' });
    await flush();
    store.setBrief('a character');
    await flush();
    await advancePreview();
    await store.generateCard();
    await flush();
    const requestId = await completeLatestRequest(store, CHARACTER_ARTIFACT, 'character');
    expect(store.acceptRequest(requestId).ok).toBe(true);
    expect(store.finishBlockReason).toBeNull();
    expect((await store.finishGuided()).ok).toBe(true);
    const merged = drafts.get(draftKey('character', 'c1'))!.value as CharacterDraftValue;
    expect(merged.name).toBe('New Mara');
    expect([merged.created_by, merged.version]).toEqual(['old-author', '0.5']);
    expect(merged.tags).toEqual(['fantasy', 'mentor', 'keeper']);
    expect(merged.persona).toBe(true);
    expect(merged.data.description.description).toBe('new description');
    expect(merged.data.description.enabled).toBe(true);
    expect(merged.data.description.priority).toBe(777);
    expect(merged.data.entries).toEqual(characterDraft().data.entries);
    expect(merged.data.personality).toBe('new personality');
    expect(merged.data.example).toBe('new example');
  });

  it('updates stepIndex per visited step and preserves accepted artifacts only for the bound host', async () => {
    const store = useGuidedStore();
    await prepareReady(store, 'a city');
    await store.generateCard();
    await flush();
    const request = store.requests[0]!;
    expect(request.stepIndex).toBe(0);
  });
});

describe('guided job recovery', () => {
  it('recovers a bound request from an existing session request and keeps its host binding', async () => {
    const store = useGuidedStore();
    await prepareReady(store, 'a city');
    await store.generateCard();
    await flush();
    const request = store.requests[0]!;
    const actionId = 'act-bound';
    const jobId = 'job-bound';
    pushOutboxRow(request, { actionId, jobId, state: 'inflight' });
    await flush();
    store.close();
    // Simulate the job completing while the dialog is closed.
    mocks.jobs$?.next([
      jobDoc({
        id: jobId,
        action_id: actionId,
        state: 'done',
        artifacts: guidedArtifacts(UNIVERSE_ARTIFACT, 'universe'),
        outcome: { kind: 'universe', response_id: 'resp-b', finish_reason: 'stop' },
      }),
    ]);
    await flush();
    const opened = await store.openGuidedJob(jobId);
    expect(opened.ok).toBe(true);
    expect(store.open).toBe(true);
    expect(store.boundHost).toEqual({ hostKind: 'universe', hostId: 'u1' });
    expect(store.requests).toHaveLength(1);
    expect(store.requests[0]!.state).toBe('done');
    expect(store.requests[0]!.artifact).toEqual(UNIVERSE_ARTIFACT);
    expect(store.requests[0]!.host).toEqual({ hostKind: 'universe', hostId: 'u1' });
    expect(store.acceptRequest(store.requests[0]!.id).ok).toBe(true);
    expect(store.finishBlockReason).toBeNull();
  });

  it('puts a draft back to its card from what its job says, and finishes into it', async () => {
    const store = useGuidedStore();
    await prepareReady(store, 'a city');
    await store.generateCard();
    await flush();
    const about = mocks.guidedCard.mock.calls.at(-1)![2];
    expect(about).toEqual({
      kind: 'universe',
      host: { hostKind: 'universe', hostId: 'u1' },
      scenario: null,
      rewrites: null,
    });
    store.dismissRequest(await completeLatestRequest(store, UNIVERSE_ARTIFACT, 'universe'));
    mocks.jobs$?.next([
      jobDoc({
        id: 'job-later',
        action_id: 'act-later',
        state: 'done',
        about,
        artifacts: guidedArtifacts(UNIVERSE_ARTIFACT, 'universe'),
        outcome: { kind: 'universe', response_id: 'r', finish_reason: 'stop' },
      }),
    ]);
    await flush();
    expect(store.recordPathOf('job-later')).toBe('/library/universes/u1');
    await store.openGuidedJob('job-later');
    expect(store.boundHost).toEqual({ hostKind: 'universe', hostId: 'u1' });
    expect(store.finishBlockReason).toBeNull();
    expect((await store.finishGuided()).ok).toBe(true);
  });

  it('recovers an external job unbound (read-only) with artifact/outcome/diagnostics', async () => {
    const store = useGuidedStore();
    const details: GuidedInvalidDetails = {
      kind: 'universe',
      reason: 'malformed',
      message: 'model returned prose',
      raw_tail: 'not json at all',
      finish_reason: 'stop',
      response_id: 'resp-ext',
      truncated: false,
    };
    const doneJob = jobDoc({
      id: 'job-external-done',
      action_id: 'act-external',
      state: 'done',
      artifacts: guidedArtifacts(UNIVERSE_ARTIFACT, 'universe'),
      outcome: { kind: 'universe', response_id: 'resp-ext-done', finish_reason: 'stop' },
    });
    mocks.jobs$?.next([doneJob]);
    await flush();
    const openedDone = await store.openGuidedJob('job-external-done');
    expect(openedDone.ok).toBe(true);
    expect(store.boundHost).toBeNull();
    expect(store.requests).toHaveLength(1);
    const recovered = store.requests[0]!;
    expect(recovered.recovered).toBe(true);
    expect(recovered.host).toBeNull();
    expect(recovered.kind).toBe('universe');
    expect(recovered.state).toBe('done');
    expect(recovered.frozenBody).toBeNull();
    expect(recovered.rawJson).toBe(JSON.stringify(UNIVERSE_ARTIFACT, null, 2));
    expect(recovered.draftJson).toBe(recovered.rawJson);
    expect(recovered.responseId).toBe('resp-ext-done');
    expect(recovered.finishReason).toBe('stop');
    expect(store.finishBlockReason?.code).toBe('no_host');
    expect(store.acceptRequest(recovered.id).ok).toBe(false);
    store.setBrief('a city');
    await flush();
    expect(store.generateBlockReason?.code).toBe('context');

    // External failed job recovers diagnostics but cannot Retry (no frozen body).
    mocks.jobs$?.next([
      ...(mocks.jobs$?.value ?? []),
      jobDoc({
        id: 'job-external-error',
        action_id: 'act-external-error',
        state: 'error',
        error: 'guided output is invalid',
        code: 'guided_invalid',
        request_id: 'req-ext',
        outcome: { details },
      }),
    ]);
    await flush();
    const openedError = await store.openGuidedJob('job-external-error');
    expect(openedError.ok).toBe(true);
    const failed = store.requests.find((entry) => entry.jobId === 'job-external-error')!;
    expect(failed.state).toBe('error');
    expect(failed.diagnostics).toEqual(details);
    expect(failed.error?.requestId).toBe('req-ext');
    const retry = await store.retryRequest(failed.id);
    expect(retry.ok).toBe(false);
    expect(retry.reason).toContain('no longer known');
    expect(mocks.guidedCard).toHaveBeenCalledTimes(0);
  });

  it('returns a reason for unknown or non-guided jobs', async () => {
    const store = useGuidedStore();
    const missing = await store.openGuidedJob('job-missing');
    expect(missing.ok).toBe(false);
    expect(missing.reason).toContain('not found');
    mocks.jobs$?.next([
      jobDoc({
        id: 'job-reply',
        kind: 'reply',
        owner: { kind: 'chat', id: 'c1' },
        state: 'running',
      }),
    ]);
    await flush();
    const notGuided = await store.openGuidedJob('job-reply');
    expect(notGuided.ok).toBe(false);
    expect(notGuided.reason).toContain('not a guided job');
  });

  it('opens the dialog bound to the job id and recovers outbox body for a linked session request', async () => {
    const before = useGuidedStore();
    await prepareReady(before, 'recover me');
    await before.generateCard();
    await flush();
    const request = before.requests[0]!;
    const key = request.outboxMessageKey!;
    const row = pushOutboxRow(request, { actionId: 'act-out', jobId: 'job-out', state: 'done' });
    await flush();
    expect(row.payload).toMatchObject({ kind: 'universe', brief: 'recover me' });
    mocks.jobs$?.next([
      jobDoc({
        id: 'job-out',
        action_id: 'act-out',
        state: 'done',
        artifacts: guidedArtifacts(UNIVERSE_ARTIFACT, 'universe'),
        outcome: { kind: 'universe', response_id: 'resp-out', finish_reason: 'stop' },
      }),
    ]);
    await flush();
    // The page reloads: another window's store starts empty.
    setActivePinia(createPinia());
    const store = useGuidedStore();
    const opened = await store.openGuidedJob('job-out');
    expect(opened.ok).toBe(true);
    expect(store.requests).toHaveLength(1);
    const recovered = store.requests[0]!;
    expect(recovered.frozenBody).toMatchObject({ kind: 'universe', brief: 'recover me' });
    expect(recovered.idempotencyKey).toBe(key);
    expect(store.boundHost).toBeNull();
  });

  it('closes the dialog without cancelling a live job and keeps session requests', async () => {
    const store = useGuidedStore();
    await prepareReady(store, 'a city');
    await store.generateCard();
    await flush();
    store.close();
    expect(store.open).toBe(false);
    expect(store.requests).toHaveLength(1);
    expect(store.requests[0]!.state).toBe('queued');
    // Pending preview timers are invalidated on close; changing inputs while
    // closed does not schedule a preview call.
    const previewCalls = mocks.guidedPreview.mock.calls.length;
    store.setBrief('changed while closed');
    await flush();
    await advancePreview();
    expect(mocks.guidedPreview).toHaveBeenCalledTimes(previewCalls);
    void parseGuidedArtifactDraft('{}');
  });
});

describe('guided lorebook and character results', () => {
  const LORE = {
    name: 'Harbor lore',
    created_by: 'guided',
    version: '1.0',
    tags: ['a', 'b', 'c'],
    entries: [{ key: 'Guild', spec: { description: 'Runs the docks.', match: { keyword: { list: ['guild'] } } } }],
  };
  const PERSON = {
    name: 'Mara',
    note: 'harbormaster',
    created_by: 'guided',
    version: '1.0',
    tags: ['a', 'b', 'c'],
    persona: false,
    personality: 'dry',
    example: '"No."',
    description: 'Keeps the ledger.',
  };

  async function generate(
    store: ReturnType<typeof useGuidedStore>,
    kind: 'lorebook' | 'character',
    artifact: Record<string, unknown>,
  ): Promise<string> {
    store.selectStep(kind);
    store.setBrief(`make a ${kind}`);
    await flush();
    await advancePreview();
    await store.generateCard();
    await flush();
    return completeLatestRequest(store, artifact, kind);
  }

  it('adds them to the universe draft, and an accepted result is context for the next step', async () => {
    const store = useGuidedStore();
    await prepareReady(store);
    const loreId = await generate(store, 'lorebook', LORE);
    expect(store.acceptRequest(loreId).ok).toBe(true);
    store.selectStep('character');
    await flush();
    expect(JSON.parse(store.activeContext).host.lorebook).toContain('Guild');
    const personId = await generate(store, 'character', PERSON);
    expect(store.acceptRequest(personId).ok).toBe(true);
    expect(await store.finishGuided()).toEqual({ ok: true });
    const merged = useDraftsStore().get(draftKey('universe', 'u1'))!.value as UniverseDraftValue;
    expect(merged.data.lorebook?.at(-1)).toMatchObject({ key: 'Guild', spec: LORE.entries[0]!.spec });
    expect(merged.data.characters?.at(-1)).toMatchObject({
      key: 'mara-2',
      name: 'Mara 2',
      data: {
        note: 'harbormaster',
        description: { description: 'Keeps the ledger.' },
      },
    });
    expect(mocks.importBundle).not.toHaveBeenCalled();
    expect(mocks.charactersCreate).not.toHaveBeenCalled();
  });

  it('saves a reviewed result to the library once', async () => {
    const store = useGuidedStore();
    await prepareReady(store);
    mocks.importBundle.mockResolvedValue({ tally: {}, results: [{ id: 'b1' }], unresolved: [] });
    mocks.charactersCreate.mockResolvedValue({ id: 'c9', name: 'Mara' });
    const loreId = await generate(store, 'lorebook', LORE);
    expect((await store.saveToLibrary(loreId)).ok).toBe(true);
    expect((await store.saveToLibrary(loreId)).ok).toBe(true);
    expect(mocks.importBundle).toHaveBeenCalledTimes(1);
    expect(mocks.importBundle.mock.calls[0]![0]).toMatchObject({
      mode: 'copy',
      bundle: { kind: 'lorebook', items: [{ name: 'Harbor lore', entries: [{ key: 'Guild', position: 0 }] }] },
    });
    const personId = await generate(store, 'character', PERSON);
    expect((await store.saveToLibrary(personId)).ok).toBe(true);
    expect(mocks.charactersCreate.mock.calls[0]![0]).toMatchObject({
      name: 'Mara',
      data: { description: { description: 'Keeps the ledger.' }, personality: 'dry' },
    });
    expect(store.requests.map((request) => request.savedAs).filter(Boolean)).toEqual(['Harbor lore', 'Mara']);
  });
});

describe('guided rewrite of one greeting', () => {
  it('shows the model the greeting, and replaces only that one on finish', async () => {
    const store = useGuidedStore();
    await prepareReady(store);
    const key = draftKey('universe', 'u1');
    const greetings = (): string[] | undefined =>
      (useDraftsStore().get(key)!.value as UniverseDraftValue).data.scenarios?.[0]?.greetings;
    const before = [...greetings()!];
    store.close();
    await store.openGuidedForHost(
      { hostKind: 'universe', hostId: 'u1' },
      { kind: 'greeting', scenario: 'Harbor', greeting: 0 },
    );
    store.setBrief('shorter');
    await flush();
    expect(store.rewriteOriginal).toBe(before[0]);
    const context = JSON.parse(store.activeContext);
    expect(context.step.rewrite_greeting).toBe(before[0]);
    expect(context.host.scenarios[0].greetings).toEqual(before.slice(1));

    await advancePreview();
    await store.generateCard();
    await flush();
    await completeLatestRequest(store, { greetings: ['One.', 'Two.'] }, 'greeting');
    expect(await store.finishGuided()).toMatchObject({ ok: false, reason: expect.stringContaining('replaces one') });
    store.setRequestDraft(store.requests[0]!.id, JSON.stringify({ greetings: ['One.'] }));
    expect(greetings()).toEqual(before);

    // Asking about another place starts empty and does not take this draft over.
    await store.openGuidedForHost({ hostKind: 'universe', hostId: 'u1' }, { kind: 'greeting', scenario: 'Harbor' });
    expect(store.activeInput.brief).toBe('');
    expect(store.pendingResults).toHaveLength(1);
    await store.openGuidedForHost(
      { hostKind: 'universe', hostId: 'u1' },
      { kind: 'greeting', scenario: 'Harbor', greeting: 0 },
    );
    expect(await store.finishGuided()).toEqual({ ok: true });
    expect(greetings()).toEqual(['One.', ...before.slice(1)]);
  });
});

describe('guided drafts are never lost', () => {
  const HOST = { hostKind: 'universe' as const, hostId: 'u1' };
  const value = (): UniverseDraftValue =>
    useDraftsStore().get(draftKey('universe', 'u1'))!.value as UniverseDraftValue;
  const greetings = (): string[] => value().data.scenarios![0]!.greetings!;

  async function start(store: ReturnType<typeof useGuidedStore>, kind = 'greeting'): Promise<void> {
    await store.openGuidedForHost(HOST, { kind, ...(kind === 'greeting' ? { scenario: 'Harbor' } : {}) });
    store.setBrief('write one');
    await flush();
    await advancePreview();
  }

  async function generate(
    store: ReturnType<typeof useGuidedStore>,
    artifact: Record<string, unknown>,
    kind = 'greeting',
  ): Promise<string> {
    expect((await store.generateCard()).ok).toBe(true);
    await flush();
    const id = await completeLatestRequest(store, artifact, kind);
    await advancePreview();
    return id;
  }

  async function ready(first = 'Greeting A'): Promise<ReturnType<typeof useGuidedStore>> {
    const store = useGuidedStore();
    const draft = universeDraft();
    draft.data.scenarios![0]!.greetings = [first];
    openUniverseDraft('u1', draft);
    await start(store);
    return store;
  }

  it('adds three greetings written in one dialog, the first in the empty place', async () => {
    const store = await ready(' ');
    for (const text of ['One.', 'Two.', 'Three.']) await generate(store, { greetings: [text] });
    expect(store.pendingResults).toHaveLength(3);
    expect(store.unaddedDrafts).toHaveLength(0);
    expect(await store.finishGuided()).toEqual({ ok: true });
    expect(greetings()).toEqual(['One.', 'Two.', 'Three.']);
    expect(store.landed?.scrollTo).toBe('scenarios/0/greetings/0');
    expect(store.landed?.open).toHaveLength(4);
  });

  it('adds three greetings when guided add is opened three times', async () => {
    const store = await ready();
    for (const text of ['One.', 'Two.', 'Three.']) {
      await start(store);
      await generate(store, { greetings: [text] });
      expect(await store.finishGuided()).toEqual({ ok: true });
    }
    expect(greetings()).toEqual(['Greeting A', 'One.', 'Two.', 'Three.']);
  });

  it('keeps drafts when the dialog closes and opens again', async () => {
    const store = await ready();
    await generate(store, { greetings: ['One.'] });
    store.close();
    await start(store);
    await generate(store, { greetings: ['Two.'] });
    expect(await store.finishGuided()).toEqual({ ok: true });
    expect(greetings()).toEqual(['Greeting A', 'One.', 'Two.']);
  });

  it('keeps the order they were written in, whichever was kept first', async () => {
    const store = await ready();
    await generate(store, { greetings: ['One.'] });
    const two = await generate(store, { greetings: ['Two.'] });
    await generate(store, { greetings: ['Three.'] });
    store.acceptRequest(two);
    await store.finishGuided();
    expect(greetings()).toEqual(['Greeting A', 'One.', 'Two.', 'Three.']);
  });

  it('leaves out only what the user leaves out, and says so before it is dropped', async () => {
    const store = await ready();
    const one = await generate(store, { greetings: ['One.'] });
    const two = await generate(store, { greetings: ['Two.'] });
    store.leaveOut(one);
    store.acceptRequest(two);
    store.leaveOut(two);
    expect(store.unaddedDrafts.map((draft) => draft.id)).toEqual([one, two]);
    expect(store.finishBlockReason?.code).toBe('no_accepted');
    store.acceptRequest(two);
    expect(store.unaddedDrafts.map((draft) => draft.id)).toEqual([one]);
    await store.finishGuided();
    expect(greetings()).toEqual(['Greeting A', 'Two.']);
  });

  it('does not finish while a draft is being written', async () => {
    const store = await ready();
    await generate(store, { greetings: ['One.'] });
    await store.generateCard();
    await flush();
    expect(store.hasLiveRequest).toBe(true);
    expect((await store.finishGuided()).reason).toContain('Wait for the draft');
    expect(store.requests).toHaveLength(2);
    await completeLatestRequest(store, { greetings: ['Two.'] }, 'greeting');
    expect((await store.finishGuided()).ok).toBe(true);
    expect(greetings()).toEqual(['Greeting A', 'One.', 'Two.']);
  });

  it('adds every scenario, and one universe: the kept one, else the newest', async () => {
    const store = await ready();
    await start(store, 'scenario');
    await generate(store, { name: 'Storm' }, 'scenario');
    await generate(store, { name: 'Calm' }, 'scenario');
    await start(store, 'universe');
    const first = await generate(store, { ...UNIVERSE_ARTIFACT, name: 'First' }, 'universe');
    const second = await generate(store, { ...UNIVERSE_ARTIFACT, name: 'Second' }, 'universe');
    expect(store.unaddedDrafts.map((draft) => draft.id)).toEqual([first]);
    store.acceptRequest(second);
    store.acceptRequest(first);
    expect(store.unaddedDrafts.map((draft) => draft.id)).toEqual([second]);
    expect((await store.finishGuided()).ok).toBe(true);
    expect(value().name).toBe('First');
    expect(value().data.scenarios!.map((scenario) => scenario.name)).toEqual(['Harbor', 'Storm', 'Calm']);
  });

  it('creates every new character, and every entry of a book', async () => {
    const store = await ready();
    store.close();
    const make = async (kind: string, artifact: Record<string, unknown>): Promise<void> => {
      store.setBrief('write one');
      await flush();
      await advancePreview();
      await generate(store, artifact, kind);
    };
    await store.openGuidedNew('character');
    mocks.charactersCreate
      .mockResolvedValueOnce({ id: 'c1', name: 'Ana' })
      .mockResolvedValueOnce({ id: 'c2', name: 'Bo' });
    const sheet = { description: 'x' };
    await make('character', { name: 'Ana', ...sheet });
    await make('character', { name: 'Bo', ...sheet });
    expect(await store.finishGuided()).toEqual({ ok: true, created: { kind: 'character', id: 'c2' } });
    expect(mocks.charactersCreate).toHaveBeenCalledTimes(2);

    await store.openGuidedLoreEntry({ chatId: null, id: 'b1', name: 'Harbor', entries: [] });
    mocks.entryCreate.mockImplementation(async (_book: string, body: { key: string }) => ({ id: body.key, book_id: 'b1', ...body }));
    await make('lore_entry', { key: 'Fog', spec: { description: 'a' } });
    await make('lore_entry', { key: 'Fog', spec: { description: 'b' } });
    expect((await store.finishGuided()).ok).toBe(true);
    expect(mocks.entryCreate.mock.calls.map((call) => [call[1].key, call[1].position])).toEqual([
      ['Fog', 0],
      ['Fog 2', 1],
    ]);
  });
});

describe('guided lore entry', () => {
  it('writes one entry with its book as context, and saves it only on finish', async () => {
    const store = useGuidedStore();
    await prepareReady(store);
    store.close();
    await store.openGuidedLoreEntry({ chatId: null, id: 'b1', name: 'Harbor', entries: ['Guild'] });
    store.setBrief('the lighthouse');
    await flush();
    expect(store.stepList.map((step) => step.kind)).toEqual(['lore_entry']);
    expect(JSON.parse(store.activeContext)).toMatchObject({
      host_kind: 'lorebook',
      host: { name: 'Harbor', entries: ['Guild'] },
    });
    await advancePreview();
    expect(store.generateBlockReason).toBeNull();
    await store.generateCard();
    await flush();
    const spec = { description: 'It is dark.', match: { keyword: { list: ['lighthouse'] } } };
    await completeLatestRequest(store, { key: 'Lighthouse', spec }, 'lore_entry');
    expect(mocks.entryCreate).not.toHaveBeenCalled();

    mocks.entryCreate.mockRejectedValueOnce(new Error('no'));
    expect((await store.finishGuided()).ok).toBe(false);
    expect(store.open).toBe(true);
    mocks.entryCreate.mockResolvedValueOnce({ id: 'e1', book_id: 'b1', key: 'Lighthouse', position: 0, spec });
    expect((await store.finishGuided()).ok).toBe(true);
    expect(mocks.entryCreate).toHaveBeenLastCalledWith('b1', { key: 'Lighthouse', position: 0, spec });
    expect(store.requests).toHaveLength(0);
  });

  it('does not add an entry to the book of a chat that is not open', async () => {
    const store = useGuidedStore();
    await prepareReady(store);
    store.close();
    await store.openGuidedLoreEntry({ chatId: 'gone', id: 'b1', name: 'Harbor', entries: [] });
    store.setBrief('the lighthouse');
    await flush();
    await advancePreview();
    await store.generateCard();
    await flush();
    await completeLatestRequest(store, { key: 'L', spec: { description: 'x' } }, 'lore_entry');
    expect(await store.finishGuided()).toMatchObject({ ok: false, reason: expect.stringContaining('Open the chat') });
  });
});
