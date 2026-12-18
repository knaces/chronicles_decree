import { defineStore } from 'pinia';
import { computed, onScopeDispose, reactive, ref } from 'vue';
import { Subscription } from 'rxjs';
import { sync } from '@/sync';
import type { RecordKind, SillyTavernImportOptions } from '@/sync';
import type { JsonValue } from '../contracts/common';
import type {
  APIInputStrict,
  APIPatchRequestStrict,
  BookInputStrict,
  BundleImportRequestStrict,
  BundleImportResponse,
  CardInputStrict,
  SillyTavernImportResponse,
  SillyTavernPreviewResponse,
  CharacterUpdateRequestStrict,
  ConnectionInputStrict,
  ConnectionPatchRequestStrict,
  CreateAccountRequestStrict,
  JSONBundle,
  JSONBundleStrict,
  LorebookUpdateRequestStrict,
  PromptbookInputStrict,
  PromptbookUpdateRequestStrict,
  PutSecretRequestStrict,
  QuickReplyUpdateRequestStrict,
  QuickreplyInputStrict,
  SheetInputStrict,
  TemplatesImportRequestStrict,
  TemplatesImportResponse,
  TemplatesResponse,
  UniverseUpdateRequestStrict,
} from '../contracts/wire.generated';
import {
  COLLECTION_KINDS,
  MAX_BULK,
  applyDraftField,
  applyDraftPatch,
  applyReloadFromCurrent,
  applySaveConflict,
  applySaveError,
  applySaveSuccess,
  asEntity,
  createDraft,
  createWorkspaceState,
  draftSummary,
  filterEntities,
  hiddenSelectedCount,
  isDraftDirty,
  rebaseDraftOnCurrent,
  resetDraftField,
  runBulk,
  stripReadonly,
} from './collections-core';
import type {
  BulkFailure,
  BulkRunResult,
  CollectionDraft,
  CollectionEntity,
  CollectionKind,
  CollectionSort,
  CollectionWorkspaceState,
  DirtyDraftSummary,
} from './collections-core';
import { normalizeCanonicalDraftValue } from './canonical-name';
import { buildAccountUpdateRequest, expectedRevisionOf } from './settings-core';
import type { AccountPatchInput } from './settings-core';
import { asJsonObject, isConflictError, isRecord, toUiError } from './helpers';
import { withStepUp } from './step-up';
import type { ActionResult, UiError } from './types';

// Generic collection workspace store: list/detail/draft/conflict/commands/bulk
// per collection kind. Entity data is read reactively from the Dexie records
// mirror (or list results for non-observed kinds); adapters map server DTOs to
// typed CRUD bodies (flat PUT bodies + `expected_revision`). One active draft
// per kind; dirtyDrafts() drives the multi-dirty sheet and close/unload guards.

export type { CollectionKind } from './collections-core';

export interface CollectionUpdateInput {
  value: Record<string, unknown>;
  baseline: Record<string, unknown> | null;
  expectedRevision: number;
}

export interface CollectionAdapter {
  kind: CollectionKind;
  /** Dexie records kind observed reactively; null/undefined = list results only. */
  observeKind?: RecordKind | null;
  list(query?: Record<string, string> | null): Promise<unknown[]>;
  get?(id: string): Promise<unknown>;
  create?(body: Record<string, unknown>): Promise<unknown>;
  update?(id: string, input: CollectionUpdateInput): Promise<unknown>;
  remove?(id: string, input: { expectedRevision: number; scope?: string }): Promise<unknown>;
  export?(id: string): Promise<unknown>;
  exportArchive?(id: string): Promise<Blob>;
  bulkItem?(action: string, id: string, entity?: CollectionEntity): Promise<void>;
  reorder?(ids: string[]): Promise<unknown>;
  test?(id: string): Promise<unknown>;
  /** Normalize one list item into an entity. */
  normalizeItem?: (item: unknown) => unknown;
  /** Normalize create/get/update responses into an entity. */
  normalizeEntity?: (value: unknown) => unknown;
}

export interface BulkProgress {
  kind: CollectionKind;
  action: string;
  done: number;
  total: number;
  running: boolean;
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function optionalStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((entry): entry is string => typeof entry === 'string');
}

function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function pickFields(
  source: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (source[key] !== undefined) out[key] = source[key];
  }
  return out;
}

function withId(item: unknown): unknown {
  if (!isRecord(item)) return item;
  if (typeof item.id === 'string' && item.id.length > 0) return item;
  if (typeof item.name === 'string' && item.name.length > 0) return { ...item, id: item.name };
  return item;
}

function requireEntity(value: unknown, label: string): CollectionEntity {
  const entity = asEntity(value);
  if (!entity) throw new Error(`Expected ${label} entity from server response`);
  return entity;
}

function entityRevision(entity: CollectionEntity | null | undefined): number {
  return expectedRevisionOf(
    entity && typeof entity === 'object' ? (entity as { revision?: number }) : null,
    undefined,
  );
}

const CONNECTION_INPUT_KEYS = [
  'api_id',
  'type',
  'model',
  'tokenizer',
  'context_size',
  'max_concurrency',
  'name',
  'extra_headers',
  'options',
  'party',
  'scroll',
  'provider_config',
] as const;

const API_INPUT_KEYS = [
  'base_url',
  'protocol',
  'auth_mode',
  'auth_header',
  'secret_name',
  'fixed_host',
  'fixed_port',
  'extra_headers',
  'endpoint_mode',
  'max_concurrency',
] as const;

const SHEET_UPDATE_KEYS = [
  'name',
  'data',
  'persona',
  'tags',
  'created_by',
  'created_date',
  'version',
] as const;

function buildCardCreate(raw: Record<string, unknown>): CardInputStrict {
  const body: Record<string, unknown> = {
    name: str(raw.name),
    data: asJsonObject(raw.data),
  };
  const tags = optionalStringArray(raw.tags);
  if (tags) body.tags = tags;
  const createdBy = optionalString(raw.created_by);
  if (createdBy) body.created_by = createdBy;
  const createdDate = optionalString(raw.created_date);
  if (createdDate) body.created_date = createdDate;
  const version = optionalString(raw.version);
  if (version) body.version = version;
  return body as unknown as CardInputStrict;
}

function buildUniverseUpdate(
  raw: Record<string, unknown>,
  expectedRevision: number,
): UniverseUpdateRequestStrict {
  const body = buildCardCreate(raw) as unknown as Record<string, unknown>;
  return { ...body, expected_revision: expectedRevision } as unknown as UniverseUpdateRequestStrict;
}

function buildSheetCreate(raw: Record<string, unknown>): SheetInputStrict {
  const body: Record<string, unknown> = {
    name: str(raw.name),
    data: asJsonObject(raw.data),
  };
  const persona = optionalBoolean(raw.persona);
  if (persona !== undefined) body.persona = persona;
  const tags = optionalStringArray(raw.tags);
  if (tags) body.tags = tags;
  const createdBy = optionalString(raw.created_by);
  if (createdBy) body.created_by = createdBy;
  const createdDate = optionalString(raw.created_date);
  if (createdDate) body.created_date = createdDate;
  const version = optionalString(raw.version);
  if (version) body.version = version;
  return body as unknown as SheetInputStrict;
}

function buildCharacterUpdate(
  raw: Record<string, unknown>,
  expectedRevision: number,
): CharacterUpdateRequestStrict {
  const body: Record<string, unknown> = { expected_revision: expectedRevision };
  for (const key of SHEET_UPDATE_KEYS) {
    if (raw[key] !== undefined) body[key] = raw[key];
  }
  body.data = asJsonObject(raw.data);
  body.name = str(raw.name);
  return body as unknown as CharacterUpdateRequestStrict;
}

function buildBookCreate(raw: Record<string, unknown>): BookInputStrict {
  const body: Record<string, unknown> = { name: str(raw.name) };
  const tags = optionalStringArray(raw.tags);
  if (tags) body.tags = tags;
  const createdDate = optionalString(raw.created_date);
  if (createdDate) body.created_date = createdDate;
  const version = optionalString(raw.version);
  if (version) body.version = version;
  return body as unknown as BookInputStrict;
}

function buildLorebookUpdate(
  raw: Record<string, unknown>,
  expectedRevision: number,
): LorebookUpdateRequestStrict {
  const body = buildBookCreate(raw) as unknown as Record<string, unknown>;
  return { ...body, expected_revision: expectedRevision } as unknown as LorebookUpdateRequestStrict;
}

function buildPromptbookCreate(raw: Record<string, unknown>): PromptbookInputStrict {
  const body: Record<string, unknown> = {
    name: str(raw.name),
    placement: str(raw.placement),
    text: str(raw.text),
  };
  const scope = optionalStringArray(raw.scope);
  if (scope) body.scope = scope;
  const tags = optionalStringArray(raw.tags);
  if (tags) body.tags = tags;
  const createdBy = optionalString(raw.created_by);
  if (createdBy) body.created_by = createdBy;
  const version = optionalString(raw.version);
  if (version) body.version = version;
  return body as unknown as PromptbookInputStrict;
}

function buildPromptbookUpdate(
  raw: Record<string, unknown>,
  expectedRevision: number,
): PromptbookUpdateRequestStrict {
  const body = buildPromptbookCreate(raw) as unknown as Record<string, unknown>;
  return {
    ...body,
    expected_revision: expectedRevision,
  } as unknown as PromptbookUpdateRequestStrict;
}

function buildQuickReplyCreate(raw: Record<string, unknown>): QuickreplyInputStrict {
  const body: Record<string, unknown> = { name: str(raw.name), text: str(raw.text) };
  const shortcut = optionalString(raw.shortcut);
  if (shortcut !== undefined) body.shortcut = shortcut;
  const category = optionalString(raw.category);
  if (category !== undefined) body.category = category;
  const createdBy = optionalString(raw.created_by);
  if (createdBy) body.created_by = createdBy;
  const version = optionalString(raw.version);
  if (version) body.version = version;
  const tags = optionalStringArray(raw.tags);
  if (tags) body.tags = tags;
  return body as unknown as QuickreplyInputStrict;
}

function buildQuickReplyUpdate(
  raw: Record<string, unknown>,
  expectedRevision: number,
): QuickReplyUpdateRequestStrict {
  const body = buildQuickReplyCreate(raw) as unknown as Record<string, unknown>;
  return {
    ...body,
    expected_revision: expectedRevision,
  } as unknown as QuickReplyUpdateRequestStrict;
}

function buildSecretBody(raw: Record<string, unknown>): PutSecretRequestStrict {
  if (typeof raw.value !== 'string') {
    throw new Error('A secret value is required');
  }
  const body: PutSecretRequestStrict = { value: raw.value };
  if (typeof raw.account === 'string' && raw.account.trim().length > 0) {
    body.account = raw.account.trim();
  }
  return body;
}

const ADAPTERS: Partial<Record<CollectionKind, CollectionAdapter>> = {
  universes: {
    kind: 'universes',
    observeKind: 'universe',
    list: () => withStepUp(() => sync.library.universes.list()),
    get: (id) => withStepUp(() => sync.library.universes.get(id)),
    create: async (raw) =>
      withStepUp(() => sync.library.universes.create(buildCardCreate(raw))),
    update: async (id, input) =>
      withStepUp(() =>
        sync.library.universes.update(id, buildUniverseUpdate(input.value, input.expectedRevision)),
      ),
    remove: (id, input) =>
      withStepUp(() =>
        sync.library.universes.delete(id, { expected_revision: input.expectedRevision }),
      ),
    export: (id) => withStepUp(() => sync.library.bundles.exportBundle('universe', id)),
    exportArchive: (id) => withStepUp(() => sync.library.bundles.exportArchive('universe', id)),
  },
  characters: {
    kind: 'characters',
    observeKind: 'character',
    list: () => withStepUp(() => sync.library.characters.list()),
    get: (id) => withStepUp(() => sync.library.characters.get(id)),
    create: async (raw) =>
      withStepUp(() => sync.library.characters.create(buildSheetCreate(raw))),
    update: async (id, input) =>
      withStepUp(() =>
        sync.library.characters.update(id, buildCharacterUpdate(input.value, input.expectedRevision)),
      ),
    remove: (id, input) =>
      withStepUp(() =>
        sync.library.characters.delete(id, { expected_revision: input.expectedRevision }),
      ),
    export: (id) => withStepUp(() => sync.library.bundles.exportBundle('character', id)),
    exportArchive: (id) => withStepUp(() => sync.library.bundles.exportArchive('character', id)),
  },
  lorebooks: {
    kind: 'lorebooks',
    observeKind: 'lorebook',
    list: () => withStepUp(() => sync.library.lorebooks.list()),
    get: (id) => withStepUp(() => sync.library.lorebooks.get(id)),
    create: async (raw) =>
      withStepUp(() => sync.library.lorebooks.create(buildBookCreate(raw))),
    update: async (id, input) =>
      withStepUp(() =>
        sync.library.lorebooks.update(id, buildLorebookUpdate(input.value, input.expectedRevision)),
      ),
    remove: (id, input) =>
      withStepUp(() =>
        sync.library.lorebooks.delete(id, { expected_revision: input.expectedRevision }),
      ),
    export: (id) => withStepUp(() => sync.library.bundles.exportBundle('lorebook', id)),
    exportArchive: (id) => withStepUp(() => sync.library.bundles.exportArchive('lorebook', id)),
  },
  promptbook: {
    kind: 'promptbook',
    observeKind: 'promptbook',
    list: () => withStepUp(() => sync.library.promptbook.list()),
    get: (id) => withStepUp(() => sync.library.promptbook.get(id)),
    create: async (raw) =>
      withStepUp(() => sync.library.promptbook.create(buildPromptbookCreate(raw))),
    update: async (id, input) =>
      withStepUp(() =>
        sync.library.promptbook.update(
          id,
          buildPromptbookUpdate(input.value, input.expectedRevision),
        ),
      ),
    remove: (id, input) =>
      withStepUp(() =>
        sync.library.promptbook.delete(id, { expected_revision: input.expectedRevision }),
      ),
    export: (id) => withStepUp(() => sync.library.bundles.exportBundle('promptbook', id)),
    exportArchive: (id) => withStepUp(() => sync.library.bundles.exportArchive('promptbook', id)),
  },
  quickReplies: {
    kind: 'quickReplies',
    observeKind: 'quick_reply',
    list: () => withStepUp(() => sync.library.quickReplies.list()),
    get: (id) => withStepUp(() => sync.library.quickReplies.get(id)),
    create: async (raw) =>
      withStepUp(() => sync.library.quickReplies.create(buildQuickReplyCreate(raw))),
    update: async (id, input) =>
      withStepUp(() =>
        sync.library.quickReplies.update(
          id,
          buildQuickReplyUpdate(input.value, input.expectedRevision),
        ),
      ),
    remove: (id, input) =>
      withStepUp(() =>
        sync.library.quickReplies.delete(id, { expected_revision: input.expectedRevision }),
      ),
    reorder: (ids) => withStepUp(() => sync.library.quickReplies.reorder({ ids })),
    bulkItem: async (action, id, entity) => {
      if (action !== 'delete') throw new Error(`Unsupported quick reply bulk action "${action}"`);
      await withStepUp(() =>
        sync.library.quickReplies.delete(id, { expected_revision: entityRevision(entity) }),
      );
    },
  },
  connections: {
    kind: 'connections',
    observeKind: 'connection',
    list: () => withStepUp(() => sync.providers.connections.list()),
    get: (id) => withStepUp(() => sync.providers.connections.get(id)),
    create: async (raw) =>
      withStepUp(() =>
        sync.providers.connections.create(
          pickFields(raw, CONNECTION_INPUT_KEYS) as unknown as ConnectionInputStrict,
        ),
      ),
    update: async (id, input) => {
      const body = {
        ...pickFields(input.value, CONNECTION_INPUT_KEYS),
        expected_revision: input.expectedRevision,
      } as unknown as ConnectionPatchRequestStrict;
      return withStepUp(() => sync.providers.connections.update(id, body));
    },
    remove: (id, input) =>
      withStepUp(() =>
        sync.providers.connections.delete(id, { expected_revision: input.expectedRevision }),
      ),
    test: (id) => withStepUp(() => sync.providers.connections.test(id)),
  },
  apis: {
    kind: 'apis',
    observeKind: 'api',
    list: () => withStepUp(() => sync.providers.apis.list()),
    get: (id) => withStepUp(() => sync.providers.apis.get(id)),
    create: async (raw) =>
      withStepUp(() =>
        sync.providers.apis.create(pickFields(raw, API_INPUT_KEYS) as unknown as APIInputStrict),
      ),
    update: async (id, input) => {
      const body = {
        ...pickFields(input.value, API_INPUT_KEYS),
        expected_revision: input.expectedRevision,
      } as unknown as APIPatchRequestStrict;
      return withStepUp(() => sync.providers.apis.update(id, body));
    },
    remove: (id, input) =>
      withStepUp(() =>
        sync.providers.apis.delete(id, { expected_revision: input.expectedRevision }),
      ),
  },
  secrets: {
    kind: 'secrets',
    observeKind: 'secret',
    list: () => withStepUp(() => sync.providers.secrets.list()),
    create: async (raw) => {
      const name = str(raw.name).trim();
      if (!name) throw new Error('Secret name is required');
      return withId(await withStepUp(() => sync.providers.secrets.put(name, buildSecretBody(raw))));
    },
    update: async (id, input) =>
      withId(
        await withStepUp(() => sync.providers.secrets.put(id, buildSecretBody(input.value))),
      ),
    remove: (id) => withStepUp(() => sync.providers.secrets.delete(id)),
    normalizeItem: withId,
    normalizeEntity: withId,
  },
  shared: {
    kind: 'shared',
    observeKind: 'shared',
    list: (query) => {
      const root = query?.root ?? query?.scope ?? 'public';
      return withStepUp(() => sync.library.shared.list(root));
    },
    normalizeItem: withId,
  },
  users: {
    kind: 'users',
    observeKind: 'account',
    list: () => withStepUp(() => sync.admin.accounts.list()),
    create: async (raw) => {
      const body: CreateAccountRequestStrict = {
        username: str(raw.username),
        is_admin: raw.is_admin === true,
      };
      if (raw.invite === true) body.invite = true;
      else if (typeof raw.password === 'string' && raw.password.length > 0) {
        body.password = raw.password;
      }
      if (typeof raw.actor_password === 'string' && raw.actor_password.length > 0) {
        body.actor_password = raw.actor_password;
      }
      return withStepUp(() => sync.admin.accounts.create(body));
    },
    update: async (id, input) => {
      const raw = input.value;
      const patch: AccountPatchInput = {};
      if (typeof raw.username === 'string') patch.username = raw.username;
      if (typeof raw.is_admin === 'boolean') patch.is_admin = raw.is_admin;
      if (typeof raw.active === 'boolean') patch.active = raw.active;
      if (typeof raw.password === 'string') patch.password = raw.password;
      if (raw.clear_password === true) patch.clear_password = true;
      return withStepUp(() =>
        sync.admin.accounts.update(
          id,
          buildAccountUpdateRequest(patch, input.expectedRevision),
        ),
      );
    },
    remove: (id, input) =>
      withStepUp(() =>
        sync.admin.accounts.delete(id, { expected_revision: input.expectedRevision }),
      ),
    normalizeItem: withId,
    normalizeEntity: withId,
  },
  backups: {
    kind: 'backups',
    observeKind: 'backup',
    list: () => withStepUp(() => sync.admin.backups.list()),
    get: async (id) => {
      const detail = await withStepUp(() => sync.admin.backups.get(id));
      return detail.backup;
    },
    create: async () => withId(await withStepUp(() => sync.admin.backups.create())),
    remove: (id) => withStepUp(() => sync.admin.backups.delete(id)),
    normalizeItem: withId,
    normalizeEntity: withId,
  },
};

function normalizeAdapterItem(adapter: CollectionAdapter, item: unknown): CollectionEntity {
  const normalized = adapter.normalizeItem ? adapter.normalizeItem(item) : item;
  return requireEntity(normalized, adapter.kind);
}

function normalizeAdapterEntity(adapter: CollectionAdapter, value: unknown): CollectionEntity {
  const normalized = adapter.normalizeEntity ? adapter.normalizeEntity(value) : value;
  return requireEntity(normalized, adapter.kind);
}

export const useCollectionsStore = defineStore('collections', () => {
  /** Entities keyed by collection kind (reactive mirrors/list results). */
  const records = reactive<Record<string, CollectionEntity[]>>({});
  /** Per-kind workspace state (search/filter/sort/selection/draft/loading). */
  const workspaces = reactive<Record<string, CollectionWorkspaceState>>({});
  for (const kind of COLLECTION_KINDS) {
    records[kind] = [];
    workspaces[kind] = createWorkspaceState(kind);
  }

  const bulkProgress = ref<BulkProgress | null>(null);
  const testResults = ref<Record<string, unknown>>({});
  const libraryError = ref<UiError | null>(null);
  const initialized = ref(false);

  const subscriptions = new Map<string, Subscription>();
  onScopeDispose(() => {
    for (const sub of subscriptions.values()) sub.unsubscribe();
    subscriptions.clear();
  });

  function workspace(kind: CollectionKind): CollectionWorkspaceState {
    if (!workspaces[kind]) workspaces[kind] = createWorkspaceState(kind);
    if (!records[kind]) records[kind] = [];
    return workspaces[kind] as CollectionWorkspaceState;
  }

  function adapterFor(kind: CollectionKind): CollectionAdapter | null {
    return ADAPTERS[kind] ?? null;
  }

  function listFor(kind: CollectionKind): CollectionEntity[] {
    return records[kind] ?? [];
  }

  function subscribeRecords(kind: CollectionKind, adapter: CollectionAdapter): void {
    if (!adapter.observeKind) return;
    if (subscriptions.has(kind)) return;
    const sub = sync.observeRecords(adapter.observeKind).subscribe({
      next: (docs) => {
        try {
          records[kind] = docs.map((doc) => {
            const entity = asEntity(doc.data);
            if (entity) return entity;
            if (isRecord(doc.data)) {
              return { ...(doc.data as Record<string, unknown>), id: doc.id } as CollectionEntity;
            }
            return { id: doc.id };
          });
        } catch (err) {
          workspace(kind).error = toUiError(err);
        }
      },
      error: (err: unknown) => {
        workspace(kind).error = toUiError(err);
      },
    });
    subscriptions.set(kind, sub);
  }

  // --- Filtering / sorting ---------------------------------------------------

  const filteredByKind = computed<Record<string, CollectionEntity[]>>(() => {
    const out: Record<string, CollectionEntity[]> = {};
    for (const kind of COLLECTION_KINDS) {
      const ws = workspaces[kind];
      if (!ws) {
        out[kind] = [];
        continue;
      }
      out[kind] = filterEntities(records[kind] ?? [], {
        search: ws.search,
        filters: ws.filters,
        sort: ws.sort,
      });
    }
    return out;
  });

  /** Filtered + sorted entities for a kind (search over name/desc/tags, filter chips, sort). */
  function filtered(kind: CollectionKind): CollectionEntity[] {
    return filteredByKind.value[kind] ?? [];
  }

  function setSearch(kind: CollectionKind, text: string): void {
    workspace(kind).search = text;
  }

  function setFilter(kind: CollectionKind, key: string, value: string | null | undefined): void {
    const ws = workspace(kind);
    const next = { ...ws.filters };
    if (value === null || value === undefined || value === '') delete next[key];
    else next[key] = value;
    ws.filters = next;
  }

  function setSort(kind: CollectionKind, sort: CollectionSort | null): void {
    workspace(kind).sort = sort;
  }

  function select(kind: CollectionKind, id: string | null): void {
    workspace(kind).selectedId = id;
  }

  function toggleSelection(kind: CollectionKind, id: string): void {
    const ws = workspace(kind);
    const index = ws.selection.indexOf(id);
    if (index >= 0) ws.selection = ws.selection.filter((entry) => entry !== id);
    else ws.selection = [...ws.selection, id];
  }

  function clearSelection(kind: CollectionKind): void {
    workspace(kind).selection = [];
  }

  /** Hidden selected rows count (selection keys survive filters). */
  function hiddenSelected(kind: CollectionKind): number {
    return hiddenSelectedCount(workspace(kind).selection, filtered(kind));
  }

  function selectionSurvivesFilter(kind: CollectionKind): boolean {
    return hiddenSelected(kind) > 0;
  }

  // --- Loading ---------------------------------------------------------------

  async function refresh(
    kind: CollectionKind,
    query?: Record<string, string> | null,
  ): Promise<CollectionEntity[] | null> {
    const ws = workspace(kind);
    if (query !== undefined) ws.query = query;
    const adapter = adapterFor(kind);
    if (!adapter) {
      ws.error = { message: `Collection "${kind}" is not supported here`, code: 'not_supported' };
      return null;
    }
    ws.loading = true;
    ws.error = null;
    try {
      subscribeRecords(kind, adapter);
      const items = await adapter.list(ws.query);
      const normalized = items.map((item) => normalizeAdapterItem(adapter, item));
      records[kind] = normalized;
      ws.loaded = true;
      return normalized;
    } catch (err) {
      ws.error = toUiError(err);
      return null;
    } finally {
      ws.loading = false;
    }
  }

  /** Subscribe the records mirror (once) and load the list for a kind. */
  async function ensureLoaded(kind: CollectionKind): Promise<boolean> {
    const ws = workspace(kind);
    if (ws.loaded || ws.loading) return ws.loaded;
    const adapter = adapterFor(kind);
    if (!adapter) {
      ws.error = { message: `Collection "${kind}" is not supported here`, code: 'not_supported' };
      return false;
    }
    subscribeRecords(kind, adapter);
    const result = await refresh(kind);
    return result !== null;
  }

  // --- Draft model -----------------------------------------------------------

  function beginEdit(kind: CollectionKind, id?: string | null): CollectionDraft | null {
    const ws = workspace(kind);
    const entityId = id ?? ws.selectedId;
    if (!entityId) return startCreate(kind);
    const entity = listFor(kind).find((item) => item.id === entityId);
    if (!entity) {
      ws.error = { message: 'The selected entity is no longer available', code: 'not_found' };
      return null;
    }
    ws.creating = false;
    ws.selectedId = entity.id;
    ws.draft = createDraft(
      entity.id,
      normalizeCanonicalDraftValue(kind, entity as Record<string, unknown>) as CollectionEntity,
    );
    return ws.draft;
  }

  function startCreate(
    kind: CollectionKind,
    initial?: Record<string, unknown>,
  ): CollectionDraft {
    const ws = workspace(kind);
    ws.creating = true;
    ws.selectedId = null;
    ws.draft = createDraft(
      null,
      null,
      normalizeCanonicalDraftValue(kind, initial ?? {}, { isNew: true }),
    );
    return ws.draft;
  }

  function editDraft(kind: CollectionKind, patch: Record<string, unknown>): CollectionDraft | null {
    const ws = workspace(kind);
    if (!ws.draft) return null;
    ws.draft = applyDraftPatch(ws.draft, patch);
    return ws.draft;
  }

  function setField(kind: CollectionKind, path: string, value: unknown): CollectionDraft | null {
    const ws = workspace(kind);
    if (!ws.draft) return null;
    ws.draft = applyDraftField(ws.draft, path, value);
    return ws.draft;
  }

  function resetField(kind: CollectionKind, path: string): CollectionDraft | null {
    const ws = workspace(kind);
    if (!ws.draft) return null;
    ws.draft = resetDraftField(ws.draft, path);
    return ws.draft;
  }

  function isDirty(kind: CollectionKind): boolean {
    return workspace(kind).draft?.dirty ?? false;
  }

  function discard(kind: CollectionKind): void {
    const ws = workspace(kind);
    ws.draft = null;
    ws.creating = false;
  }

  /** Save the active draft (create with server input body, or update with expected_revision). */
  async function save(kind: CollectionKind): Promise<ActionResult<CollectionEntity>> {
    const ws = workspace(kind);
    const draft = ws.draft;
    if (!draft) return { ok: false, reason: 'No draft to save' };
    if (draft.saving) return { ok: false, reason: 'Save already in flight' };
    const adapter = adapterFor(kind);
    if (!adapter) {
      ws.error = { message: `Collection "${kind}" is not supported here`, code: 'not_supported' };
      return { ok: false, error: ws.error };
    }
    const isNew = draft.entityId === null;
    if (!isNew && !draft.dirty) {
      return { ok: true, value: draft.baseline ?? undefined };
    }
    const editSeqAtStart = draft.editSeq;
    const draftRef = draft;
    draft.saving = true;
    draft.error = null;

    try {
      let saved: CollectionEntity;
      if (isNew) {
        if (!adapter.create) {
          throw { message: `Creating ${kind} is not supported`, code: 'not_supported' } as UiError;
        }
        const body = stripReadonly(draft.value);
        // created_by/version are card/sheet metadata preserved from drafts
        // (including guided merges) even though they are readonly for diffs.
        for (const key of ['created_by', 'version'] as const) {
          const value = draft.value[key];
          if (typeof value === 'string' && value.trim().length > 0) body[key] = value;
        }
        const raw = await adapter.create(body);
        saved = normalizeCanonicalDraftValue(
          kind,
          normalizeAdapterEntity(adapter, raw) as Record<string, unknown>,
        ) as CollectionEntity;
      } else {
        if (!adapter.update) {
          throw { message: `Updating ${kind} is not supported`, code: 'not_supported' } as UiError;
        }
        const baseline = (draft.baseline as Record<string, unknown> | null) ?? null;
        if (!isDraftDirty(draft.value, baseline)) {
          if (ws.draft === draftRef) {
            ws.draft = {
              ...draftRef,
              saving: false,
              dirty: false,
              savedAt: Date.now(),
              error: null,
              conflict: null,
            };
          }
          return { ok: true, value: (draft.baseline ?? savedFromValue(draft.value)) as CollectionEntity };
        }
        const raw = await adapter.update(draft.entityId as string, {
          value: draft.value,
          baseline,
          expectedRevision: entityRevision(draft.baseline),
        });
        saved = normalizeCanonicalDraftValue(
          kind,
          normalizeAdapterEntity(adapter, raw) as Record<string, unknown>,
        ) as CollectionEntity;
      }

      if (ws.draft === draftRef) {
        ws.draft = applySaveSuccess(draftRef, saved, editSeqAtStart, Date.now());
        if (isNew) {
          ws.creating = false;
          ws.selectedId = saved.id;
        }
      }
      ws.error = null;
      return { ok: true, value: saved };
    } catch (err) {
      let resultError: UiError;
      if (ws.draft === draftRef) {
        if (isConflictError(err)) {
          const ui = toUiError(err);
          const currentRaw = asEntity(ui.current) ?? null;
          const current = currentRaw
            ? (normalizeCanonicalDraftValue(
                kind,
                currentRaw as Record<string, unknown>,
              ) as CollectionEntity)
            : null;
          ws.draft = applySaveConflict(draftRef, err, current);
          resultError = ws.draft.error ?? ui;
        } else {
          ws.draft = applySaveError(draftRef, err);
          resultError = ws.draft.error ?? toUiError(err);
        }
      } else {
        resultError = toUiError(err);
      }
      return { ok: false, error: resultError };
    }
  }

  /** Build a pseudo entity from draft values only for the empty-patch echo case. */
  function savedFromValue(value: Record<string, unknown>): CollectionEntity {
    return { ...(value as CollectionEntity), id: typeof value.id === 'string' ? value.id : '' };
  }

  /** Reload the draft from the conflict's current entity (or refetch). */
  async function reload(kind: CollectionKind): Promise<boolean> {
    const ws = workspace(kind);
    const draft = ws.draft;
    if (!draft) return false;
    const adapter = adapterFor(kind);
    let current: CollectionEntity | null = draft.conflict?.current ?? null;
    if (!current && draft.entityId && adapter?.get) {
      try {
        current = normalizeAdapterEntity(adapter, await adapter.get(draft.entityId));
      } catch (err) {
        ws.draft = applySaveError(draft, err);
        return false;
      }
    }
    if (!current && draft.entityId) {
      await refresh(kind);
      current = listFor(kind).find((item) => item.id === draft.entityId) ?? null;
    }
    if (!current) {
      const ui: UiError = {
        message: 'The entity no longer exists on the server',
        code: 'not_found',
      };
      if (ws.draft === draft) ws.draft = applySaveError(draft, ui);
      ws.error = ui;
      return false;
    }
    const normalizedCurrent = normalizeCanonicalDraftValue(
      kind,
      current as Record<string, unknown>,
    ) as CollectionEntity;
    if (ws.draft === draft) ws.draft = applyReloadFromCurrent(draft, normalizedCurrent);
    ws.error = null;
    return true;
  }

  /** Overwrite: rebase on the conflict's current entity and save again. */
  async function overwrite(kind: CollectionKind): Promise<ActionResult<CollectionEntity>> {
    const ws = workspace(kind);
    const draft = ws.draft;
    if (!draft) return { ok: false, reason: 'No draft to overwrite' };
    const current = draft.conflict?.current ?? null;
    if (!current) return { ok: false, reason: 'No conflict to overwrite' };
    ws.draft = rebaseDraftOnCurrent(draft, current);
    return save(kind);
  }

  function dirtyDrafts(): DirtyDraftSummary[] {
    const out: DirtyDraftSummary[] = [];
    for (const kind of COLLECTION_KINDS) {
      const draft = workspaces[kind]?.draft;
      if (draft && draft.dirty) out.push(draftSummary(kind, draft));
    }
    return out;
  }

  function dirtyCount(): number {
    return dirtyDrafts().length;
  }

  /** Save every dirty draft in kind order; returns per-kind failures. */
  async function saveAll(): Promise<{
    saved: CollectionKind[];
    failed: Array<{ kind: CollectionKind; error: UiError }>;
  }> {
    const saved: CollectionKind[] = [];
    const failed: Array<{ kind: CollectionKind; error: UiError }> = [];
    for (const kind of COLLECTION_KINDS) {
      const draft = workspaces[kind]?.draft;
      if (!draft || !draft.dirty) continue;
      const result = await save(kind);
      if (result.ok) saved.push(kind);
      else failed.push({ kind, error: result.error ?? { message: 'Save failed', code: 'error' } });
    }
    return { saved, failed };
  }

  function discardAll(): void {
    for (const kind of COLLECTION_KINDS) {
      const ws = workspaces[kind];
      if (ws?.draft) {
        ws.draft = null;
        ws.creating = false;
      }
    }
  }

  // --- Entity commands -------------------------------------------------------

  function cleanupAfterDelete(kind: CollectionKind, id: string): void {
    const ws = workspace(kind);
    ws.selection = ws.selection.filter((entry) => entry !== id);
    if (ws.selectedId === id) ws.selectedId = null;
    if (ws.draft?.entityId === id) ws.draft = null;
    records[kind] = listFor(kind).filter((entity) => entity.id !== id);
  }

  /** Delete an entity; 404 counts as success. Body carries `{expected_revision}`. */
  async function deleteEntity(kind: CollectionKind, id: string): Promise<ActionResult> {
    const ws = workspace(kind);
    const adapter = adapterFor(kind);
    if (!adapter?.remove) {
      return { ok: false, reason: `Deleting ${kind} is not supported` };
    }
    const existing = listFor(kind).find((entity) => entity.id === id) ?? null;
    ws.error = null;
    try {
      await adapter.remove(id, {
        expectedRevision: entityRevision(existing),
        scope: typeof ws.query?.scope === 'string' ? ws.query.scope : undefined,
      });
      cleanupAfterDelete(kind, id);
      return { ok: true };
    } catch (err) {
      const ui = toUiError(err);
      if (ui.status === 404 || ui.code === 'not_found') {
        cleanupAfterDelete(kind, id);
        return { ok: true };
      }
      ws.error = ui;
      return { ok: false, error: ui };
    }
  }

  async function exportEntity(kind: CollectionKind, id: string): Promise<unknown | null> {
    const ws = workspace(kind);
    const adapter = adapterFor(kind);
    if (!adapter?.export) {
      ws.error = { message: `Exporting ${kind} is not supported`, code: 'not_supported' };
      return null;
    }
    ws.error = null;
    try {
      return await adapter.export(id);
    } catch (err) {
      ws.error = toUiError(err);
      return null;
    }
  }

  async function exportEntityArchive(kind: CollectionKind, id: string): Promise<Blob | null> {
    const ws = workspace(kind);
    const adapter = adapterFor(kind);
    if (!adapter?.exportArchive) {
      ws.error = { message: `Archive exporting ${kind} is not supported`, code: 'not_supported' };
      return null;
    }
    ws.error = null;
    try {
      return await adapter.exportArchive(id);
    } catch (err) {
      ws.error = toUiError(err);
      return null;
    }
  }

  async function testConnection(id: string): Promise<unknown | null> {
    const ws = workspace('connections');
    ws.error = null;
    try {
      const result = await withStepUp(() => sync.providers.connections.test(id));
      testResults.value = { ...testResults.value, [id]: result };
      return result;
    } catch (err) {
      ws.error = toUiError(err);
      return null;
    }
  }

  async function reorderQuickReplies(ids: string[]): Promise<CollectionEntity[] | null> {
    const ws = workspace('quickReplies');
    ws.error = null;
    try {
      const items = await withStepUp(() => sync.library.quickReplies.reorder({ ids }));
      const normalized = items.map((item) => requireEntity(item, 'quickReplies'));
      records.quickReplies = normalized;
      return normalized;
    } catch (err) {
      ws.error = toUiError(err);
      return null;
    }
  }

  // --- Library bundles / templates ------------------------------------------

  async function importBundle(
    bundle: JSONBundle,
    mode: string,
  ): Promise<BundleImportResponse | null> {
    libraryError.value = null;
    try {
      const body: BundleImportRequestStrict = {
        bundle: bundle as JSONBundleStrict,
        mode,
      };
      return await withStepUp(() => sync.library.bundles.importBundle(body));
    } catch (err) {
      libraryError.value = toUiError(err);
      return null;
    }
  }

  async function importArchive(
    data: Blob | ArrayBuffer | Uint8Array,
    mode?: string,
    contentType?: string,
  ): Promise<BundleImportResponse | null> {
    libraryError.value = null;
    try {
      return await withStepUp(() => sync.library.bundles.importArchive(data, mode, contentType));
    } catch (err) {
      libraryError.value = toUiError(err);
      return null;
    }
  }

  async function previewSillyTavern(
    data: Blob | ArrayBuffer | Uint8Array,
    contentType: string | undefined,
    opts: SillyTavernImportOptions,
  ): Promise<SillyTavernPreviewResponse | null> {
    libraryError.value = null;
    try {
      return await withStepUp(() =>
        sync.library.sillyTavern.preview(data, contentType, opts),
      );
    } catch (err) {
      libraryError.value = toUiError(err);
      return null;
    }
  }

  async function importSillyTavern(
    data: Blob | ArrayBuffer | Uint8Array,
    contentType: string | undefined,
    opts: SillyTavernImportOptions,
  ): Promise<SillyTavernImportResponse | null> {
    libraryError.value = null;
    try {
      return await withStepUp(() => sync.library.sillyTavern.import(data, contentType, opts));
    } catch (err) {
      libraryError.value = toUiError(err);
      return null;
    }
  }

  async function listTemplates(): Promise<TemplatesResponse | null> {
    libraryError.value = null;
    try {
      return await withStepUp(() => sync.library.templates.list());
    } catch (err) {
      libraryError.value = toUiError(err);
      return null;
    }
  }

  async function importTemplates(
    body: TemplatesImportRequestStrict,
  ): Promise<TemplatesImportResponse | null> {
    libraryError.value = null;
    try {
      return await withStepUp(() => sync.library.templates.import(body));
    } catch (err) {
      libraryError.value = toUiError(err);
      return null;
    }
  }

  function clearLibraryError(): void {
    libraryError.value = null;
  }

  // --- Bulk ------------------------------------------------------------------

  /**
   * Serial bulk operation (cap 100) with progress and partial failures kept
   * selected; succeeded ids are removed from the selection.
   */
  async function bulk(
    kind: CollectionKind,
    action: string,
    ids: string[],
  ): Promise<BulkRunResult | null> {
    const ws = workspace(kind);
    const adapter = adapterFor(kind);
    if (!adapter?.bulkItem) {
      ws.error = { message: `Bulk ${action} is not supported for ${kind}`, code: 'not_supported' };
      return null;
    }
    if (ws.draft && ws.draft.dirty && ws.draft.entityId !== null && ids.includes(ws.draft.entityId)) {
      ws.error = {
        message: 'Save or discard the dirty draft before running bulk actions on it',
        code: 'dirty_draft',
      };
      return null;
    }
    ws.error = null;
    bulkProgress.value = {
      kind,
      action,
      done: 0,
      total: ids.length,
      running: true,
    };
    const result = await runBulk({
      ids,
      limit: MAX_BULK,
      run: (id) =>
        adapter.bulkItem!(
          action,
          id,
          listFor(kind).find((entity) => entity.id === id),
        ),
      onProgress: (done, total) => {
        if (bulkProgress.value) bulkProgress.value = { ...bulkProgress.value, done, total };
      },
    });
    bulkProgress.value = {
      kind,
      action,
      done: result.attempted,
      total: result.total,
      running: false,
    };
    if (result.overLimit) {
      ws.error = {
        message: `Bulk actions are limited to ${MAX_BULK} items`,
        code: 'validation',
      };
      return result;
    }
    const succeeded = new Set(result.succeeded);
    ws.selection = ws.selection.filter((id) => !succeeded.has(id));
    if (action === 'delete') {
      records[kind] = listFor(kind).filter((entity) => !succeeded.has(entity.id));
      if (ws.draft?.entityId && succeeded.has(ws.draft.entityId)) ws.draft = null;
      if (ws.selectedId && succeeded.has(ws.selectedId)) ws.selectedId = null;
    }
    if (result.failures.length > 0) {
      const failedIds = result.failures.map((failure) => failure.id);
      for (const id of failedIds) {
        if (!ws.selection.includes(id)) ws.selection = [...ws.selection, id];
      }
    }
    return result;
  }

  function clearBulkProgress(): void {
    bulkProgress.value = null;
  }

  function partialFailures(result: BulkRunResult | null): BulkFailure[] {
    return result?.failures ?? [];
  }

  function setQuery(kind: CollectionKind, query: Record<string, string> | null): void {
    workspace(kind).query = query;
  }

  function clearError(kind: CollectionKind): void {
    workspace(kind).error = null;
    if (workspace(kind).draft) {
      const draft = workspace(kind).draft as CollectionDraft;
      if (draft.error) workspace(kind).draft = { ...draft, error: null };
    }
  }

  function init(): void {
    initialized.value = true;
  }

  return {
    // state
    records,
    workspaces,
    filteredByKind,
    bulkProgress,
    testResults,
    libraryError,
    initialized,
    // lookups
    workspace,
    filtered,
    listFor,
    hiddenSelected,
    selectionSurvivesFilter,
    dirtyDrafts,
    dirtyCount,
    partialFailures,
    // loading
    init,
    ensureLoaded,
    refresh,
    setQuery,
    // workspace UI state
    setSearch,
    setFilter,
    setSort,
    select,
    toggleSelection,
    clearSelection,
    // draft
    beginEdit,
    startCreate,
    editDraft,
    setField,
    resetField,
    isDirty,
    save,
    reload,
    overwrite,
    discard,
    saveAll,
    discardAll,
    clearError,
    // commands
    deleteEntity,
    exportEntity,
    exportEntityArchive,
    testConnection,
    reorderQuickReplies,
    importBundle,
    importArchive,
    previewSillyTavern,
    importSillyTavern,
    listTemplates,
    importTemplates,
    clearLibraryError,
    bulk,
    clearBulkProgress,
  };
});

/** Re-exported JSON helper type for collection draft patches in UI typing. */
export type CollectionFieldValue = JsonValue;
export type {
  BundleImportResponse,
  SillyTavernImportResponse,
  SillyTavernPreviewResponse,
  TemplatesResponse,
} from '../contracts/wire.generated';
