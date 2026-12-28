// Shared Vitest harness for Library container component tests: one mocked
// sync facade with BehaviorSubject record mirrors + library RPC mocks, used
// through `vi.mock('@/sync', async () => (await import('./sync-harness')).createSyncModule())`.
import { vi } from 'vitest';
import { BehaviorSubject, of } from 'rxjs';
import { createMirrorMock } from '@/stores/__tests__/mirror-mock';
import { BOOTING_SYNC_STATUS } from '@/sync/worker-rpc';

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

const mirror = createMirrorMock();

export const harness = {
  jobs$: new BehaviorSubject<unknown[]>([]),
  library: {
    universes: {
      list: vi.fn(),
      get: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    characters: {
      list: vi.fn(),
      get: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    lorebooks: {
      list: vi.fn(),
      get: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      entries: {
        list: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
        reorder: vi.fn(),
      },
    },
    promptbook: {
      list: vi.fn(),
      get: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    quickReplies: {
      list: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      reorder: vi.fn(),
    },
    bundles: {
      importBundle: vi.fn(),
      exportBundle: vi.fn(),
      exportArchive: vi.fn(),
      importArchive: vi.fn(),
    },
    sources: { get: vi.fn(), reset: vi.fn(), check: vi.fn(), update: vi.fn() },
    importLink: vi.fn(),
    templates: { list: vi.fn(), import: vi.fn(), pictureUrl: (kind: string, name: string) => `picture/${kind}/${name}` },
    sillyTavern: { preview: vi.fn(), import: vi.fn() },
    shared: { list: vi.fn() },
  },
  media: {
    assetBytesUrl: vi.fn(
      (kind: 'characters' | 'universes', entityId: string, assetId: string) =>
        `/${kind}/${encodeURIComponent(entityId)}/media/${encodeURIComponent(assetId)}/bytes`,
    ),
    list: vi.fn(),
    upload: vi.fn(),
    uploadRaw: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    bulkUpload: vi.fn(),
    tags: vi.fn(),
    reorder: vi.fn(),
    avatars: vi.fn(),
    pictureAvatars: vi.fn(async () => ({ avatars: [] as unknown[] })),
    picturePrompt: vi.fn(),
  },
  writeUiStateValue: vi.fn(),
  uiState$: new BehaviorSubject<unknown[]>([]),
  characterImage: vi.fn(),
  universeImage: vi.fn(),
};

function observeJobs() {
  return harness.jobs$.asObservable();
}

function stepUp() {
  return vi.fn(async () => ({ step_up: true }));
}

let authMock = { stepUp: stepUp() };

export function createSyncModule() {
  return {
    BOOTING_SYNC_STATUS,
    sync: {
      status$: of(status),
      auth: authMock,
      observeRecords: mirror.observeRecords,
      observeRecord: mirror.observeRecord,
      providers: { connections: { list: async () => [] } },
      profile: { effective: { get: async () => ({ values: {} }) } },
      observeJobs,
      characterImage: (...args: unknown[]) => harness.characterImage(...args),
      universeImage: (...args: unknown[]) => harness.universeImage(...args),
      library: mirror.library(harness.library),
      media: harness.media,
      observeUiState: () => harness.uiState$.asObservable(),
      observeOutbox: () => of([]),
      observeUiStateHydrated: () => of(true),
      writeUiStateValue: (...args: unknown[]) => harness.writeUiStateValue(...args),
    },
  };
}

/** Emit one or more mirror records of a kind. */
export function emitRecords(kind: string, items: Array<{ id: string; data: unknown }>): void {
  mirror.replace(kind, items);
}

function resetMockTree(tree: Record<string, unknown>): void {
  for (const value of Object.values(tree)) {
    if (typeof value === 'function' && 'mockReset' in value) {
      (value as ReturnType<typeof vi.fn>).mockReset();
    } else if (value && typeof value === 'object') {
      resetMockTree(value as Record<string, unknown>);
    }
  }
}

/** Reset mirrors + library mock implementations before each test. */
export function resetSyncHarness(): void {
  mirror.reset();
  harness.jobs$ = new BehaviorSubject<unknown[]>([]);
  resetMockTree(harness.library);
  resetMockTree(harness.media);
  harness.writeUiStateValue.mockReset();
  harness.uiState$ = new BehaviorSubject<unknown[]>([]);
  resetMockTree({ characterImage: harness.characterImage, universeImage: harness.universeImage });
  harness.media.assetBytesUrl.mockImplementation(
    (kind: 'characters' | 'universes', entityId: string, assetId: string) =>
      `/${kind}/${encodeURIComponent(entityId)}/media/${encodeURIComponent(assetId)}/bytes`,
  );
  authMock = { stepUp: stepUp() };
}
