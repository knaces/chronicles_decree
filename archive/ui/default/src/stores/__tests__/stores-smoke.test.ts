import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { ChatImageResponse } from '../../contracts/wire.generated';

// Store-construction smoke test with a mocked sync facade: verifies Pinia
// setup stores create cleanly outside components (observables bind in the
// store effect scope) and pure getters/defaults are wired.

const { status, imageSpies } = vi.hoisted(() => {
  const account = {
    id: 'acc:1',
    username: 'admin',
    is_admin: true,
    active: true,
    has_password: true,
    created_at: 1,
    updated_at: 1,
    revision: 1,
  };
  const status = {
    state: 'authenticated',
    capabilities: { api_version: '1', build_version: 'test', features: {} },
    authStatus: {
      authenticated: true,
      account,
      has_accounts: true,
      user_count: 1,
      login_required: true,
      auto_login: false,
      mode: 'single',
      setup_allowed: false,
      step_up_required: false,
    },
    account,
    authMode: 'single',
    hasAccounts: true,
    setupAllowed: false,
    needsSetup: false,
    error: null,
    online: true,
    updatedAt: 10,
  };
  return {
    status,
    imageSpies: {
      characterImage: null as null | ReturnType<typeof vi.fn>,
      universeImage: null as null | ReturnType<typeof vi.fn>,
    },
  };
});

vi.mock('@/sync', async () => {
  const { of } = await import('rxjs');
  const turns = await vi.importActual<typeof import('@/sync/turns')>('@/sync/turns');
  const mergePatch = (target: unknown, patch: Record<string, unknown>): unknown => {
    const base =
      target && typeof target === 'object' && !Array.isArray(target)
        ? { ...(target as Record<string, unknown>) }
        : {};
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete base[key];
      else if (value && typeof value === 'object' && !Array.isArray(value)) {
        base[key] = mergePatch(base[key], value as Record<string, unknown>);
      } else {
        base[key] = value;
      }
    }
    return base;
  };
  const empty = () => of([]);
  const characterImage = vi.fn(async () => ({ messageKey: 'mk:character' }));
  const universeImage = vi.fn(async () => ({ messageKey: 'mk:universe' }));
  imageSpies.characterImage = characterImage;
  imageSpies.universeImage = universeImage;
  const sync = {
    isSupported: () => true,
    connect: vi.fn(async () => status),
    status$: of(status),
    nudgeOutbox: vi.fn(),
    characterImage,
    universeImage,
    observeChats: empty,
    observeChat: () => of(undefined),
    observeChatRows: empty,
    observeChatImages: empty,
    observeLiveForChat: empty,
    observeChatJobs: empty,
    observeLive: () => of(undefined),
    observeJobs: empty,
    observeOutbox: empty,
    observeUiState: empty,
    observeUiStateHydrated: () => of(false),
    observeRecords: empty,
    observeRecord: () => of(undefined),
    observeExtensions: empty,
    observeDraft: () => of(undefined),
    observeMeta: () => of(undefined),
    chats: { list: vi.fn(async () => ({ chats: [] })) },
  };
  return {
    sync,
    deriveTurns: turns.deriveTurns,
    isTurnBoundary: turns.isTurnBoundary,
    isTailRow: turns.isTailRow,
    sortRows: turns.sortRows,
    applyMergePatch: mergePatch,
    composeMergePatches: mergePatch,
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
    chatScopeOfRecordId: (id: string) => {
      const index = id.indexOf(':');
      if (index <= 0) return null;
      try {
        return decodeURIComponent(id.slice(0, index));
      } catch {
        return null;
      }
    },
  };
});

import {
  useChatLorebooksStore,
  useChatStore,
  useChatsStore,
  useCollectionsStore,
  useExtensionsStore,
  useGuidedStore,
  useHealthStore,
  useJobsStore,
  useLorebookStore,
  useMediaStore,
  useSessionStore,
  useSettingsStore,
  useUiStateStore,
} from '../index';

function makeImage(overrides: Partial<ChatImageResponse> = {}): ChatImageResponse {
  return {
    id: 'img:1',
    position: 1,
    anchor_turn_id: null,
    cfg: 6.5,
    created_at: 1_000,
    error: '',
    focus: '',
    height: 1024,
    mime: 'image/png',
    model: 'model',
    negative: '',
    origin: 'scene',
    prompt: 'p',
    provider: 'provider',
    revision: 1,
    seed: 1,
    status: 'ready',
    steps: 28,
    updated_at: 1_000,
    variant_of: '',
    width: 1024,
    ...overrides,
  };
}

describe('store construction smoke', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('session store exposes server status-derived getters', () => {
    const session = useSessionStore();
    expect(session.authenticated).toBe(true);
    expect(session.isAdmin).toBe(true);
    expect(session.displayName).toBe('admin');
    expect(session.account?.username).toBe('admin');
    expect(session.authMode).toBe('single');
    expect(session.loginRequired).toBe(true);
    expect(session.autoLogin).toBe(false);
    expect(session.userCount).toBe(1);
    expect(session.hasAccounts).toBe(true);
    expect(session.setupAllowed).toBe(false);
    expect(session.authStatus?.mode).toBe('single');
  });

  it('uiState store serves in-memory defaults without creating rows', () => {
    const ui = useUiStateStore();
    ui.init();
    expect(ui.hydrated).toBe(false);
    expect(ui.prefs.tourSeen).toBe(false);
    expect(ui.prefs.theme).toBe('light');
    expect(ui.prefs.confirmStop).toBe(true);
    expect(ui.prefs.quickReplySend).toBe('send');
    expect(ui.layout.leftRailOpen).toBe(true);
    expect(ui.layout.rightRailOpen).toBe(true);
    expect(ui.windows).toEqual([]);
    expect(ui.getValue('ui.prefs', 'theme', 'ui', 'light')).toBe('light');
    expect(ui.getRow('ui.prefs', 'theme')).toBeUndefined();
  });

  it('chats store starts empty with no last chat', () => {
    const chats = useChatsStore();
    expect(chats.chats).toEqual([]);
    expect(chats.lastChatId).toBeNull();
    expect(chats.filterChats('x')).toEqual([]);
  });

  it('health store init is idempotent and computes block state', () => {
    const health = useHealthStore();
    health.init();
    health.init();
    expect(typeof health.isOnline).toBe('boolean');
    expect(health.sendBlockReason('chat:1')).toBeNull();
    expect(health.getChatHealth('chat:1')).toBe('ok');
  });

  it('chat store defaults: empty turns, composer empty, send guarded', async () => {
    const chat = useChatStore();
    expect(chat.activeChatId).toBeNull();
    expect(chat.turns).toEqual([]);
    expect(chat.tailState).toBe('empty');
    expect(chat.sendState).toBe('empty');
    expect(chat.canSend).toBe(false);
    expect(chat.canStop).toBe(false);
    expect(chat.greetingIndex).toBe(0);
    expect(chat.greetingVariants).toEqual([]);
    const result = await chat.send('hello');
    expect(result.ok).toBe(false);
  });

  it('jobs store starts empty with idle dock', () => {
    const jobs = useJobsStore();
    jobs.init();
    expect(jobs.jobs).toEqual([]);
    expect(jobs.dockJobs).toEqual([]);
    expect(jobs.dockWorstStatus).toBe('idle');
    expect(jobs.dockCount).toBe(0);
    expect(jobs.notifications).toEqual({ active: [], completed: [] });
  });

  it('collections store initializes workspace states and empty filtered lists', () => {
    const collections = useCollectionsStore();
    expect(collections.filtered('universes')).toEqual([]);
    expect(collections.workspace('universes').loaded).toBe(false);
    expect(collections.dirtyCount()).toBe(0);
    expect(collections.dirtyDrafts()).toEqual([]);
    const draft = collections.startCreate('universes', { name: 'Fresh' });
    expect(draft.dirty).toBe(false);
    collections.setField('universes', 'name', 'Changed');
    expect(collections.isDirty('universes')).toBe(true);
    expect(collections.dirtyCount()).toBe(1);
    collections.discard('universes');
    expect(collections.dirtyCount()).toBe(0);
  });

  it('settings store reads null data before load without errors', () => {
    const settings = useSettingsStore();
    expect(settings.loaded).toBe(false);
    expect(settings.connections).toEqual([]);
    expect(settings.apis).toEqual([]);
    expect(settings.secrets).toEqual([]);
    expect(settings.connectionRoles).toBeNull();
    expect(settings.defaultConnectionForRole('image.connection_id')).toBeNull();
    expect(settings.effectiveValue('generation.temperature')).toBeUndefined();
    expect(settings.provenanceFor('x')).toBeUndefined();
    // Account/admin/shared state starts empty.
    expect(settings.account).toBeNull();
    expect(settings.sessions).toEqual([]);
    expect(settings.adminAccounts).toEqual([]);
    expect(settings.auditEvents).toEqual([]);
    expect(settings.systemConfig).toBeNull();
    expect(settings.backups).toEqual([]);
    expect(settings.backupDetails).toBeNull();
    expect(settings.restoreStatus).toBeNull();
    expect(settings.adminStatus).toBeNull();
    expect(settings.companionStatus).toBeNull();
    expect(settings.sharedFilesFor('public')).toEqual([]);
    expect(settings.restartRequired).toBe(false);
    expect(settings.sharedFileDownloadUrl('public', 'a b.json')).toBe(
      '/shared-files/a%20b.json?root=public',
    );
    // Profile section views and previews are null until loaded.
    expect(settings.imagesSettings).toBeNull();
    expect(settings.scrollSettings).toBeNull();
    expect(settings.queueSettings).toBeNull();
    expect(settings.compressionSettings).toBeNull();
    expect(settings.guidedCatalog).toBeNull();
    expect(settings.regexResponse).toBeNull();
    expect(settings.contextPreviewResult).toBeNull();
    expect(settings.payloadPreviewResult).toBeNull();
    expect(settings.shareDraftResult).toBeNull();
  });

  it('lorebook store starts empty and exposes cache readers', () => {
    const lorebook = useLorebookStore();
    expect(lorebook.getEntries('lb:1')).toEqual([]);
    expect(lorebook.entryById('lb:1', 'entry:1')).toBeUndefined();
    expect(lorebook.loading['lb:1']).toBeUndefined();
    expect(lorebook.errors['lb:1']).toBeUndefined();
    expect(lorebook.bulkProgress).toBeNull();
  });

  it('chat lorebooks store starts empty and exposes per-chat/book readers', () => {
    const lorebooks = useChatLorebooksStore();
    expect(lorebooks.booksFor('c1')).toEqual([]);
    expect(lorebooks.entriesFor('c1', 'b1')).toEqual([]);
    expect(lorebooks.bookById('c1', 'b1')).toBeUndefined();
    expect(lorebooks.entryById('c1', 'b1', 'e1')).toBeUndefined();
    expect(lorebooks.listError('c1')).toBeNull();
    expect(lorebooks.bookError('c1', 'b1')).toBeNull();
    expect(lorebooks.listLoading['c1']).toBeUndefined();
    expect(lorebooks.bookLoading['c1:b1']).toBeUndefined();
  });

  it('guided store opens/closes and keeps session requests', async () => {
    const guided = useGuidedStore();
    expect(guided.requestCount).toBe(0);
    guided.openDialog({ surface: 'universe-editor' });
    expect(guided.open).toBe(true);
    const bad = await guided.generate('universe', '   ');
    expect(bad.ok).toBe(false);
    guided.closeDialog();
    expect(guided.open).toBe(false);
    guided.forceClose();
    expect(guided.requestCount).toBe(0);
    expect(guided.activeHost).toBeNull();
  });

  it('media store lightbox transform + bytes route URL helpers + collapsed groups', () => {
    const media = useMediaStore();
    const image = makeImage();
    media.openLightbox([image], 0);
    expect(media.lightbox.open).toBe(true);
    expect(media.imageUrl(image, 'chat:1')).toBe('/chats/chat%3A1/images/img%3A1/bytes');
    expect(media.galleryAssetUrl({ id: 'asset:1' }, 'universes', 'uni:1')).toBe(
      '/universes/uni%3A1/media/asset%3A1/bytes',
    );
    media.setZoom(3);
    media.pan(10, -5);
    expect(media.lightbox).toMatchObject({ zoom: 3, panX: 10, panY: -5 });
    media.closeLightbox();
    expect(media.lightbox).toMatchObject({ open: false, zoom: 1, panX: 0, panY: 0 });
    media.toggleTurnGroup('turn:1');
    expect(media.isTurnCollapsed('turn:1')).toBe(true);
    media.toggleTurnGroup('turn:1');
    expect(media.isTurnCollapsed('turn:1')).toBe(false);
  });

  it('media store entity image generation routes universes to universeImage', async () => {
    const media = useMediaStore();
    imageSpies.universeImage?.mockClear();
    imageSpies.characterImage?.mockClear();
    const result = await media.generate('universes', 'u1', { prompt: 'Storm over the tavern' });
    expect(result).toEqual({ ok: true, value: 'mk:universe' });
    expect(imageSpies.universeImage).toHaveBeenCalledWith(
      'u1',
      { prompt: 'Storm over the tavern' },
      { group: 'universe:u1:actions' },
    );
    expect(imageSpies.characterImage).not.toHaveBeenCalled();
    const characterResult = await media.generate('characters', 'ch1', {});
    expect(characterResult).toEqual({ ok: true, value: 'mk:character' });
    expect(imageSpies.characterImage).toHaveBeenCalledWith(
      'ch1',
      {},
      { group: 'character:ch1:actions' },
    );
  });

  it('extensions store viewer opens with nothing selected and tolerates raw definitions', () => {
    const extensions = useExtensionsStore();
    extensions.openViewer();
    expect(extensions.viewer.open).toBe(true);
    expect(extensions.selectedDefinition).toBeNull();
    expect(extensions.groupedRecords).toEqual([]);
    extensions.registerRenderer('demo', { template: '<div />' });
    expect(extensions.rendererFor('demo')).not.toBeNull();
    extensions.unregisterRenderer('demo');
    expect(extensions.rendererFor('demo')).toBeNull();
    extensions.closeViewer();
    expect(extensions.viewer.open).toBe(false);
  });
});
