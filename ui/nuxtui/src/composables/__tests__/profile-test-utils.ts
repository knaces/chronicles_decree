// Shared Vitest harness for the profile config form tests (Defaults, Global
// Queue, Images, Scroll, Compression): one mocked sync facade with
// BehaviorSubject record mirrors, settings profile/config/defaults mocks, and
// minimal library list mocks used by collections. Use through
// `vi.mock('@/sync', async () => (await import('@/composables/__tests__/profile-test-utils')).createProfileSyncModule())`.
import { vi } from 'vitest';
import { createMirrorMock } from '@/stores/__tests__/mirror-mock';
import { BOOTING_SYNC_STATUS } from '@/sync/worker-rpc';
import { h, nextTick } from 'vue';
import type { Component } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createPinia, setActivePinia } from 'pinia';
import { of } from 'rxjs';
import UApp from '@nuxt/ui/components/App.vue';
import type {
  Book,
  ConnectionDTO,
  DefaultsResponse,
  GuidedCatalogResponse,
  ProfileConfigResponse,
  ProfileEffectiveResponse,
  PromptbookEntry,
  Provenance,
  Sheet,
} from '@/contracts/wire.generated';

const mirror = createMirrorMock();

function makeLibraryMocks() {
  return {
    universes: { list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    characters: { list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    promptbook: { list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    lorebooks: {
      list: vi.fn(),
      get: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      entries: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), reorder: vi.fn() },
    },
    quickReplies: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), reorder: vi.fn() },
  };
}

function profileTestStatus() {
  return {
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
}

export const profileHarness = {
  connectionsList: vi.fn(),
  configGet: vi.fn(),
  configPatch: vi.fn(),
  effectiveGet: vi.fn(),
  defaultsGet: vi.fn(),
  guidedGet: vi.fn(),
  triedModels: vi.fn(),
  library: makeLibraryMocks(),
};

export const profileTestStatus$ = of(profileTestStatus());

export function createProfileSyncModule() {
  return {
    BOOTING_SYNC_STATUS,
    sync: {
      status$: profileTestStatus$,
      auth: { stepUp: vi.fn(async () => ({ step_up: true })) },
      observeRecords: mirror.observeRecords,
      observeRecord: mirror.observeRecord,
      observeJobs: () => of([]),
      observeOutbox: () => of([]),
      observeUiState: () => of([]),
      observeUiStateHydrated: () => of(true),
      guided: { get: mirror.single('guided', profileHarness.guidedGet) },
      providers: {
        ...mirror.providers({ connections: { list: profileHarness.connectionsList } }),
        models: { tried: profileHarness.triedModels },
      },
      profile: mirror.profile({
        config: { get: profileHarness.configGet, patch: profileHarness.configPatch },
        effective: { get: profileHarness.effectiveGet },
      }),
      defaults: mirror.defaults({ get: profileHarness.defaultsGet }),
      library: mirror.library(profileHarness.library),
      media: { list: vi.fn(async () => []) },
    },
  };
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

export function makeConnection(
  id: string,
  type: 'chat' | 'image' = 'chat',
  overrides: Partial<ConnectionDTO> = {},
): ConnectionDTO {
  return {
    api_id: 'api-1',
    context_size: 8192,
    created_at: 1,
    extra_headers: {},
    id,
    max_concurrency: 2,
    model: `${id}-model`,
    name: id,
    options: {},
    party: {},
    provider_config: {},
    revision: 1,
    scroll: {},
    tokenizer: '',
    type,
    updated_at: 1,
    ...overrides,
  };
}

export function makeConfig(
  values: Record<string, unknown> = {},
  revision = 1,
): ProfileConfigResponse {
  return { values, revision };
}

export function makeEffective(
  values: Record<string, unknown> = {},
  serverCompressionAvailable = true,
  serverCompressionReady = serverCompressionAvailable,
): ProfileEffectiveResponse {
  return {
    values,
    server_compression_available: serverCompressionAvailable,
    server_compression_ready: serverCompressionReady, server_compression_block: '',
  };
}

export function makeProvenance(
  entries: Array<{ path: string; status: string }> = [],
): Provenance[] {
  return entries.map((entry) => ({
    leaf_hash: `hash-${entry.path}`,
    path: entry.path,
    source_version: '1',
    status: entry.status,
    unit: 'profile',
    updated_at: 1,
  }));
}

export function makeDefaults(
  entries: Array<{ path: string; status: string }> = [],
): DefaultsResponse {
  return {
    catalog_hash: 'catalog-hash',
    configs: [],
    defines: [],
    provenance: makeProvenance(entries),
    skipped: false,
  };
}

export function makeCharacter(id: string, displayName: string): Sheet {
  return {
    created_at: 1,
    created_by: 'admin',
    created_date: '2026-01-01',
    data: {},
    display_name: displayName,
    fingerprint: `fp-${id}`,
    id,
    name: displayName,
    persona: false,
    revision: 1,
    tags: [],
    updated_at: 1,
    version: '1',
  } as unknown as Sheet;
}

export function makePromptbookEntry(id: string, displayName: string): PromptbookEntry {
  return {
    created_at: 1,
    created_by: 'admin',
    display_name: displayName,
    fingerprint: `fp-${id}`,
    id,
    name: displayName,
    placement: 'after',
    revision: 1,
    scope: [],
    tags: [],
    text: '',
    updated_at: 1,
    version: '1',
  } as unknown as PromptbookEntry;
}

export function makeLorebook(id: string, displayName: string): Book {
  return {
    created_at: 1,
    created_by: 'admin',
    created_date: '2026-01-01',
    display_name: displayName,
    home: 'profile',
    id,
    name: displayName,
    revision: 1,
    tags: [],
    updated_at: 1,
    version: '1',
  } as unknown as Book;
}

/** Guided add with one recognizable shipped text per kind. */
function guidedCatalog(): GuidedCatalogResponse {
  const kinds = ['universe', 'scenario', 'greeting', 'character', 'lorebook', 'lore_entry'];
  return {
    catalog_version: '1',
    overrides: {},
    schemas: {},
    scopes: [],
    shipped: Object.fromEntries(
      kinds.map((kind) => [kind, { template: `Shipped ${kind} {{BRIEF}}`, schema: { title: kind } }]),
    ),
    templates: {},
    web_search_protocols: [],
  };
}

export function resetProfileHarness(): void {
  mirror.reset();
  resetMockTree(profileHarness.library as unknown as Record<string, unknown>);
  profileHarness.connectionsList.mockReset();
  profileHarness.configGet.mockReset();
  profileHarness.configPatch.mockReset();
  profileHarness.effectiveGet.mockReset();
  profileHarness.defaultsGet.mockReset();
  profileHarness.guidedGet.mockReset();
  profileHarness.triedModels.mockReset().mockResolvedValue([]);

  profileHarness.connectionsList.mockResolvedValue([]);
  profileHarness.configGet.mockResolvedValue(makeConfig({}, 1));
  profileHarness.configPatch.mockResolvedValue(makeConfig({}, 2));
  profileHarness.effectiveGet.mockResolvedValue(makeEffective({}));
  profileHarness.defaultsGet.mockResolvedValue(makeDefaults());
  profileHarness.guidedGet.mockResolvedValue(guidedCatalog());
  profileHarness.library.universes.list.mockResolvedValue([]);
  profileHarness.library.characters.list.mockResolvedValue([]);
  profileHarness.library.promptbook.list.mockResolvedValue([]);
  profileHarness.library.lorebooks.list.mockResolvedValue([]);
  profileHarness.library.quickReplies.list.mockResolvedValue([]);
}

export function emitProfileRecords(
  kind: string,
  items: Array<{ id: string; data: unknown }>,
): void {
  mirror.replace(kind, items);
}

export function mountProfileComponent(component: Component, pinia = createPinia()) {
  setActivePinia(pinia);
  // Links in the tab need a router; every address leads nowhere.
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:any(.*)*', component: { render: () => null } }],
  });
  const app = mount(UApp, {
    props: { toaster: null },
    global: { plugins: [pinia, router] },
    slots: { default: () => h(component) },
    attachTo: document.body,
  });
  return { app, pinia };
}

export async function settleProfile(): Promise<void> {
  await nextTick();
  await nextTick();
  await flushPromises();
  await nextTick();
  await flushPromises();
}
