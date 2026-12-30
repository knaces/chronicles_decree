import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import type { Ref } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { sync } from '@/sync';
import type { JsonObject } from '../contracts/common';
import type { ActionSubmitResult, EntityMediaKind, JobDoc, RecordDoc } from '@/sync';
import {
  COLLECTION_KINDS,
  LIBRARY_VIEW_KINDS,
  collectionKindForViewKind,
  mediaKindForImageKind,
} from '@/shared/entity-kinds';
import type { EntityImageKind, LibraryViewKind } from '@/shared/entity-kinds';
import { useCollectionsStore } from './collections';
import { useRetiredTagGroups } from './tag-selection';
import type {
  Book,
  BookInputStrict,
  BundleImportResponse,
  Card,
  CardInputStrict,
  CardPicturePromptRequestStrict,
  AvatarQueryStrict,
  AvatarReference,
  CardPrompt,
  CharacterUpdateRequestStrict,
  EntityMediaAssetResponse,
  EntityMediaUpdateRequestStrict,
  EntityMediaTagsRequestStrict,
  EntitySource,
  EntryInputStrict,
  EntryRecord,
  JSONBundle,
  JSONBundleStrict,
  LorebookDetailResponse,
  LorebookEntriesReorderRequestStrict,
  LorebookEntryUpdateRequestStrict,
  LorebookUpdateRequestStrict,
  PromptbookEntry,
  PromptbookInputStrict,
  PromptbookUpdateRequestStrict,
  QuickReply,
  QuickReplyReorderRequestStrict,
  QuickReplyUpdateRequestStrict,
  QuickreplyInputStrict,
  Sheet,
  SheetInputStrict,
  SillyTavernImportResponse,
  SillyTavernPreviewResponse,
  TemplateItem,
  TemplatesImportRequestStrict,
  TemplatesImportResponse,
  TemplatesResponse,
  UniverseUpdateRequestStrict,
} from '../contracts/wire.generated';
import { toUiError } from './helpers';
import { runStoreMutation } from './mutation';
import type { UiError } from './types';

// Library store: owns per-kind library view state and every
// `sync.library` entity/entry mutation via the facade (step-up wrapped). The
// read catalog arrays stay solely in `stores/collections.ts`; this store only
// derives lorebook entries from the `lorebook_entry` record mirror. Mutations
// capture inline error/conflict state (conflict carries the server `current`).

export { LIBRARY_VIEW_KINDS };
export type { EntityImageKind, LibraryViewKind };
export type { EntityMediaKind } from '@/sync';

export type LibrarySort = 'name' | 'updated' | 'created' | 'position' | 'favorite';

export interface LibraryViewState {
  search: string;
  /** Opaque filter token ('' = all; consumers define placement/category semantics). */
  filter: string;
  /** Keep only what carries every one of these tags. */
  tags: string[];
  favoritesOnly: boolean;
  sort: LibrarySort;
  selectedId: string | null;
  selectedEntryId: string | null;
}

export interface LibraryConflict {
  kind: string;
  action: string;
  id?: string;
  bookId?: string;
  message: string;
  code: string;
  current: unknown;
}

/** Lorebook entries sorted by position, then key, then id. */
export function sortEntryRecords(entries: readonly EntryRecord[]): EntryRecord[] {
  return [...entries].sort((a, b) => {
    if (a.position !== b.position) return a.position - b.position;
    if (a.key !== b.key) return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

function defaultViewState(): LibraryViewState {
  return {
    search: '',
    filter: '',
    tags: [],
    favoritesOnly: false,
    sort: 'name',
    selectedId: null,
    selectedEntryId: null,
  };
}

function initialViews(): Record<LibraryViewKind, LibraryViewState> {
  const views = {} as Record<LibraryViewKind, LibraryViewState>;
  for (const kind of LIBRARY_VIEW_KINDS) views[kind] = defaultViewState();
  return views;
}

type LibraryAction = 'list' | 'get' | 'create' | 'update' | 'delete' | 'reorder' | 'export';

// --- Entity galleries -------------------------------------------------------

export interface EntityGalleryConflict {
  action: 'upload' | 'update' | 'delete';
  assetId?: string;
  message: string;
  code: string;
  current: unknown;
}

export interface EntityGalleryState {
  assets: EntityMediaAssetResponse[];
  loading: boolean;
  loaded: boolean;
  error: UiError | null;
  conflict: EntityGalleryConflict | null;
  submittingImage: boolean;
  imageError: UiError | null;
}

export interface EntityMediaUploadInput {
  file: Blob;
  filename?: string;
  mime?: string;
  tags?: string[];
  note?: string;
}

export interface EntityMediaRawUploadInput {
  data: Blob | ArrayBuffer | Uint8Array;
  contentType?: string;
  tags?: string[];
  note?: string;
}

/** Valid `image.generate` action payload keys (entity image jobs). */
export interface EntityImagePayload {
  mode?: 'scene' | 'focus' | 'raw';
  prompt?: string;
  negative?: string;
  focus?: string;
  width?: number;
  height?: number;
  seed?: number;
  steps?: number;
  cfg?: number;
  connection_id?: string;
  anchor_turn_id?: string;
  variant_of?: string;
  /** Avatars (`kind:id`) not to send along. */
  without_avatars?: string[];
  /** Go on the finished picture, such as the mood it shows. */
  tags?: string[];
}

export type BundleExportKind =
  | 'universe'
  | 'character'
  | 'promptbook'
  | 'lorebook'
  | 'quick_reply'
  | 'connection';
export type ArchiveExportKind = 'universe' | 'character';

/** Library records that know where they came from. */
export type SourceKind = 'universe' | 'character' | 'lorebook' | 'promptbook';
const SOURCE_COLLECTIONS = {
  universe: 'universes',
  character: 'characters',
  lorebook: 'lorebooks',
  promptbook: 'promptbook',
} as const;

// --- Import / templates / SillyTavern flow state ---------------------------

export type ImportMode = 'skip' | 'overwrite' | 'copy';
export type SillyTavernLorebookTarget = 'embedded' | 'user' | 'none';

export interface ImportRequestState<TResult> {
  loading: boolean;
  error: UiError | null;
  result: TResult | null;
}

export interface TemplateCatalogState {
  loading: boolean;
  loaded: boolean;
  error: UiError | null;
  catalog: TemplatesResponse | null;
}

export interface SillyTavernRequestOptions {
  mode?: ImportMode;
  lorebook?: SillyTavernLorebookTarget;
  name?: string;
  file?: string;
}

function emptyRequestState<TResult>(): ImportRequestState<TResult> {
  return { loading: false, error: null, result: null };
}

function emptyCatalogState(): TemplateCatalogState {
  return { loading: false, loaded: false, error: null, catalog: null };
}

/** Wire-strict JSON bundle (exact four keys; component validates before call). */
function bundleForStrict(bundle: JSONBundle): JSONBundleStrict {
  return {
    format: bundle.format,
    version: bundle.version,
    kind: bundle.kind,
    items: bundle.items,
  };
}

const ENTITY_IMAGE_PAYLOAD_KEYS: readonly (keyof EntityImagePayload)[] = [
  'mode',
  'prompt',
  'negative',
  'focus',
  'width',
  'height',
  'seed',
  'steps',
  'cfg',
  'connection_id',
  'anchor_turn_id',
  'variant_of',
  'without_avatars',
  'tags',
];

function emptyGalleryState(): EntityGalleryState {
  return {
    assets: [],
    loading: false,
    loaded: false,
    error: null,
    conflict: null,
    submittingImage: false,
    imageError: null,
  };
}

const EMPTY_GALLERY_STATE: EntityGalleryState = emptyGalleryState();

function sanitizeEntityImagePayload(payload: EntityImagePayload): JsonObject {
  const out: Record<string, unknown> = {};
  for (const key of ENTITY_IMAGE_PAYLOAD_KEYS) {
    const value = payload[key];
    if (value === undefined || value === null) continue;
    if (typeof value === 'number' && !Number.isFinite(value)) continue;
    out[key] = value;
  }
  return out as unknown as JsonObject;
}

interface MutationMeta {
  kind: string;
  action: LibraryAction;
  id?: string;
  bookId?: string;
}

export const useLibraryStore = defineStore('library', () => {
  const error = ref<UiError | null>(null);
  const conflict = ref<LibraryConflict | null>(null);
  const views = ref<Record<LibraryViewKind, LibraryViewState>>(initialViews());
  const entityGalleries = ref<Record<string, EntityGalleryState>>({});
  const entityImageJobsError = ref<UiError | null>(null);
  const bundleImport = ref<ImportRequestState<BundleImportResponse & { warnings?: string[] }>>(emptyRequestState());
  const templatesCatalog = ref<TemplateCatalogState>(emptyCatalogState());
  const templatesImport = ref<ImportRequestState<TemplatesImportResponse>>(emptyRequestState());
  const sillyTavernPreview =
    ref<ImportRequestState<SillyTavernPreviewResponse>>(emptyRequestState());
  const sillyTavernImport = ref<ImportRequestState<SillyTavernImportResponse>>(emptyRequestState());

  // Entity-image jobs are observed from the shared job mirror (never a second
  // jobs store); the gallery derives its indicator/regenerate state from here.
  const jobDocs = useObservable(sync.observeJobs(), {
    initialValue: [] as JobDoc[],
    onError: (err: unknown) => {
      entityImageJobsError.value = toUiError(err);
    },
  });

  const entityImageJobDocs = computed<JobDoc[]>(() =>
    (jobDocs.value ?? []).filter((job) => job.kind === 'entity_image'),
  );

  function entityImageJobsFor(kind: EntityImageKind, id: string): JobDoc[] {
    if (!id) return [];
    return entityImageJobDocs.value
      .filter((job) => job.owner?.kind === kind && job.owner?.id === id)
      .sort((a, b) => {
        const aTime = a.localUpdatedAt ?? a.updated_at ?? a.created_at ?? 0;
        const bTime = b.localUpdatedAt ?? b.updated_at ?? b.created_at ?? 0;
        if (aTime !== bTime) return bTime - aTime;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
  }

  /** The tracks being made for a chat, a universe or (`guided`) the user's own music, and those that ended. */
  function trackJobs(ownerKind: 'chat' | 'universe' | 'guided', id = ''): JobDoc[] {
    return (jobDocs.value ?? []).filter(
      (job) =>
        job.kind === 'music' &&
        (ownerKind === 'chat' ? job.chatId === id : job.owner?.kind === ownerKind && (ownerKind === 'guided' || job.owner.id === id)),
    );
  }

  /** Changes with every gallery change made here and every finished picture or track. */
  const galleryMutations = ref(0);
  const galleryChanges = computed(
    () =>
      `${galleryMutations.value}:${(jobDocs.value ?? [])
        .filter((job) => job.state === 'done' && (job.kind === 'entity_image' || job.kind === 'music'))
        .map((job) => job.id)
        .join()}`,
  );

  // Lorebook entries come from the shared record mirror; sync owns writes.
  const entryDocsObs = useObservable(sync.observeRecords<EntryRecord>('lorebook_entry'), {
    initialValue: [] as RecordDoc<EntryRecord>[],
    onError: (err: unknown) => {
      error.value = toUiError(err);
    },
  });

  const lorebookEntries = computed<EntryRecord[]>(() =>
    sortEntryRecords((entryDocsObs.value ?? []).map((doc) => doc.data)),
  );

  const entriesByBook = computed<Record<string, EntryRecord[]>>(() => {
    const grouped: Record<string, EntryRecord[]> = {};
    for (const entry of lorebookEntries.value) {
      const list = grouped[entry.book_id];
      if (list) list.push(entry);
      else grouped[entry.book_id] = [entry];
    }
    return grouped;
  });

  function entriesForBook(bookId: string): EntryRecord[] {
    return entriesByBook.value[bookId] ?? [];
  }

  function clearError(): void {
    error.value = null;
    conflict.value = null;
  }

  async function runLibraryMutation<T>(meta: MutationMeta, run: () => Promise<T>): Promise<T | null> {
    error.value = null;
    conflict.value = null;
    const result = await runStoreMutation(run, {
      onSuccess: () => {
        error.value = null;
        conflict.value = null;
      },
      onError: (ui) => {
        error.value = ui;
        conflict.value = null;
      },
      onConflict: (ui, nextConflict) => {
        error.value = ui;
        conflict.value = {
          kind: meta.kind,
          action: meta.action,
          ...(meta.id !== undefined ? { id: meta.id } : {}),
          ...(meta.bookId !== undefined ? { bookId: meta.bookId } : {}),
          ...nextConflict,
        };
      },
    });
    return result.ok ? result.value : null;
  }

  // --- Universes -------------------------------------------------------------

  function createUniverse(body: CardInputStrict): Promise<Card | null> {
    return runLibraryMutation({ kind: 'universe', action: 'create' }, () =>
      sync.library.universes.create(body),
    );
  }

  function updateUniverse(id: string, body: UniverseUpdateRequestStrict): Promise<Card | null> {
    return runLibraryMutation({ kind: 'universe', action: 'update', id }, () =>
      sync.library.universes.update(id, body),
    );
  }

  async function deleteUniverse(id: string, expectedRevision: number): Promise<boolean> {
    const result = await runLibraryMutation({ kind: 'universe', action: 'delete', id }, async () => {
      await sync.library.universes.delete(id, { expected_revision: expectedRevision });
      return true;
    });
    return result === true;
  }

  // --- Characters ------------------------------------------------------------

  function createCharacter(body: SheetInputStrict): Promise<Sheet | null> {
    return runLibraryMutation({ kind: 'character', action: 'create' }, () =>
      sync.library.characters.create(body),
    );
  }

  function updateCharacter(
    id: string,
    body: CharacterUpdateRequestStrict,
  ): Promise<Sheet | null> {
    return runLibraryMutation({ kind: 'character', action: 'update', id }, () =>
      sync.library.characters.update(id, body),
    );
  }

  async function deleteCharacter(id: string, expectedRevision: number): Promise<boolean> {
    const result = await runLibraryMutation({ kind: 'character', action: 'delete', id }, async () => {
      await sync.library.characters.delete(id, { expected_revision: expectedRevision });
      return true;
    });
    return result === true;
  }

  // --- Lorebooks + entries ---------------------------------------------------

  function createLorebook(body: BookInputStrict): Promise<Book | null> {
    return runLibraryMutation({ kind: 'lorebook', action: 'create' }, () =>
      sync.library.lorebooks.create(body),
    );
  }

  function updateLorebook(id: string, body: LorebookUpdateRequestStrict): Promise<Book | null> {
    return runLibraryMutation({ kind: 'lorebook', action: 'update', id }, () =>
      sync.library.lorebooks.update(id, body),
    );
  }

  /** A book with its entries in one transaction (the create route takes no entries). */
  function importLorebook(bundle: JSONBundleStrict): Promise<BundleImportResponse | null> {
    return runLibraryMutation({ kind: 'lorebook', action: 'create' }, async () => {
      const result = await sync.library.bundles.importBundle({ bundle, mode: 'copy' });
      await refreshCollectionsAfterImport();
      return result;
    });
  }

  async function deleteLorebook(id: string, expectedRevision: number): Promise<boolean> {
    const result = await runLibraryMutation({ kind: 'lorebook', action: 'delete', id }, async () => {
      await sync.library.lorebooks.delete(id, { expected_revision: expectedRevision });
      return true;
    });
    return result === true;
  }

  /** Fetch a lorebook detail (sync mirrors the book and its entries). */
  function loadLorebook(bookId: string): Promise<LorebookDetailResponse | null> {
    return runLibraryMutation({ kind: 'lorebook', action: 'get', bookId }, () =>
      sync.library.lorebooks.get(bookId),
    );
  }

  /** List a lorebook's entries (sync mirrors them); sorted position/key/id. */
  async function loadLorebookEntries(bookId: string): Promise<EntryRecord[] | null> {
    return runLibraryMutation({ kind: 'lorebook_entry', action: 'list', bookId }, async () => {
      const entries = await sync.library.lorebooks.entries.list(bookId);
      return sortEntryRecords(entries);
    });
  }

  function createLorebookEntry(
    bookId: string,
    body: EntryInputStrict,
  ): Promise<EntryRecord | null> {
    return runLibraryMutation({ kind: 'lorebook_entry', action: 'create', bookId }, () =>
      sync.library.lorebooks.entries.create(bookId, body),
    );
  }

  function updateLorebookEntry(
    bookId: string,
    entryId: string,
    body: LorebookEntryUpdateRequestStrict,
  ): Promise<EntryRecord | null> {
    return runLibraryMutation({ kind: 'lorebook_entry', action: 'update', id: entryId, bookId }, () =>
      sync.library.lorebooks.entries.update(bookId, entryId, body),
    );
  }

  async function deleteLorebookEntry(
    bookId: string,
    entryId: string,
    expectedRevision: number,
  ): Promise<boolean> {
    const result = await runLibraryMutation(
      { kind: 'lorebook_entry', action: 'delete', id: entryId, bookId },
      async () => {
        await sync.library.lorebooks.entries.delete(bookId, entryId, {
          expected_revision: expectedRevision,
        });
        return true;
      },
    );
    return result === true;
  }

  async function reorderLorebookEntries(
    bookId: string,
    body: LorebookEntriesReorderRequestStrict,
  ): Promise<EntryRecord[] | null> {
    return runLibraryMutation({ kind: 'lorebook_entry', action: 'reorder', bookId }, async () => {
      const entries = await sync.library.lorebooks.entries.reorder(bookId, body);
      return sortEntryRecords(entries);
    });
  }

  // --- Promptbook ------------------------------------------------------------

  function createPromptbookEntry(body: PromptbookInputStrict): Promise<PromptbookEntry | null> {
    return runLibraryMutation({ kind: 'promptbook', action: 'create' }, () =>
      sync.library.promptbook.create(body),
    );
  }

  function updatePromptbookEntry(
    id: string,
    body: PromptbookUpdateRequestStrict,
  ): Promise<PromptbookEntry | null> {
    return runLibraryMutation({ kind: 'promptbook', action: 'update', id }, () =>
      sync.library.promptbook.update(id, body),
    );
  }

  async function deletePromptbookEntry(id: string, expectedRevision: number): Promise<boolean> {
    const result = await runLibraryMutation({ kind: 'promptbook', action: 'delete', id }, async () => {
      await sync.library.promptbook.delete(id, { expected_revision: expectedRevision });
      return true;
    });
    return result === true;
  }

  // --- Quick replies ---------------------------------------------------------

  function createQuickReply(body: QuickreplyInputStrict): Promise<QuickReply | null> {
    return runLibraryMutation({ kind: 'quick_reply', action: 'create' }, () =>
      sync.library.quickReplies.create(body),
    );
  }

  function updateQuickReply(
    id: string,
    body: QuickReplyUpdateRequestStrict,
  ): Promise<QuickReply | null> {
    return runLibraryMutation({ kind: 'quick_reply', action: 'update', id }, () =>
      sync.library.quickReplies.update(id, body),
    );
  }

  async function deleteQuickReply(id: string, expectedRevision: number): Promise<boolean> {
    const result = await runLibraryMutation({ kind: 'quick_reply', action: 'delete', id }, async () => {
      await sync.library.quickReplies.delete(id, { expected_revision: expectedRevision });
      return true;
    });
    return result === true;
  }

  /** Reorder quick replies by full `{ids}` permutation (no CAS). */
  function reorderQuickReplies(
    body: QuickReplyReorderRequestStrict,
  ): Promise<QuickReply[] | null> {
    return runLibraryMutation({ kind: 'quick_reply', action: 'reorder' }, () =>
      sync.library.quickReplies.reorder(body),
    );
  }

  // --- Entity galleries + entity image jobs ---------------------------------

  function galleryKeyFor(kind: EntityMediaKind, id: string): string {
    return `${kind}:${id}`;
  }

  function patchGallery(
    kind: EntityMediaKind,
    id: string,
    patch: Partial<EntityGalleryState>,
  ): void {
    const key = galleryKeyFor(kind, id);
    const current = entityGalleries.value[key] ?? emptyGalleryState();
    entityGalleries.value = {
      ...entityGalleries.value,
      [key]: { ...current, ...patch },
    };
  }

  function galleryFor(kind: EntityMediaKind, id: string): EntityGalleryState {
    if (!id) return EMPTY_GALLERY_STATE;
    return entityGalleries.value[galleryKeyFor(kind, id)] ?? EMPTY_GALLERY_STATE;
  }

  function clearEntityMediaError(kind: EntityMediaKind, id: string): void {
    patchGallery(kind, id, { error: null, conflict: null, imageError: null });
  }

  function replaceAsset(
    kind: EntityMediaKind,
    id: string,
    asset: EntityMediaAssetResponse,
  ): void {
    // The list keeps the server's gallery order: replace in place, append new.
    const assets = [...galleryFor(kind, id).assets];
    const at = assets.findIndex((item) => item.id === asset.id);
    if (at < 0) assets.push(asset);
    else assets[at] = asset;
    patchGallery(kind, id, { assets });
  }

  async function runGalleryMutation<T>(
    kind: EntityMediaKind,
    id: string,
    action: EntityGalleryConflict['action'],
    assetId: string | undefined,
    run: () => Promise<T>,
  ): Promise<T | null> {
    patchGallery(kind, id, { error: null, conflict: null });
    const result = await runStoreMutation(run, {
      onSuccess: () => {
        galleryMutations.value += 1;
        patchGallery(kind, id, { error: null, conflict: null });
      },
      onError: (ui) => {
        patchGallery(kind, id, { error: ui, conflict: null });
      },
      onConflict: (_error, nextConflict) => {
        patchGallery(kind, id, {
          error: null,
          conflict: {
            action,
            ...(assetId !== undefined ? { assetId } : {}),
            ...nextConflict,
          },
        });
      },
    });
    return result.ok ? result.value : null;
  }

  async function loadEntityMedia(
    kind: EntityMediaKind,
    id: string,
  ): Promise<EntityMediaAssetResponse[] | null> {
    if (!id) return null;
    patchGallery(kind, id, { loading: true, error: null, conflict: null });
    const applyError = (ui: UiError): void => {
      patchGallery(kind, id, {
        loading: false,
        loaded: true,
        error: ui,
        conflict: null,
      });
    };
    const result = await runStoreMutation(
      async () => [...(await sync.media.list(kind, id))],
      {
        onSuccess: (assets) => {
          patchGallery(kind, id, {
            assets,
            loading: false,
            loaded: true,
            error: null,
            conflict: null,
          });
        },
        onError: applyError,
        onConflict: applyError,
      },
    );
    return result.ok ? result.value : null;
  }

  async function uploadEntityMedia(
    kind: EntityMediaKind,
    id: string,
    input: EntityMediaUploadInput,
  ): Promise<EntityMediaAssetResponse | null> {
    const asset = await runGalleryMutation(kind, id, 'upload', undefined, () =>
      sync.media.upload(kind, id, {
        file: input.file,
        filename: input.filename,
        mime: input.mime,
        tags: input.tags,
        note: input.note,
        field: 'file',
      }),
    );
    if (asset) replaceAsset(kind, id, asset);
    return asset;
  }

  /** Copies a chat picture into a gallery. */
  async function saveChatPicture(
    kind: EntityMediaKind,
    id: string,
    chatId: string,
    imageId: string,
    how: { tags?: string[]; avatar?: boolean } = {},
  ): Promise<EntityMediaAssetResponse | null> {
    const asset = await runGalleryMutation(kind, id, 'upload', undefined, () =>
      sync.media.fromChat(kind, id, chatId, imageId, how),
    );
    // Only the server knows the new order.
    if (asset && how.avatar) await loadEntityMedia(kind, id);
    else if (asset) replaceAsset(kind, id, asset);
    return asset;
  }

  async function uploadEntityMediaRaw(
    kind: EntityMediaKind,
    id: string,
    input: EntityMediaRawUploadInput,
  ): Promise<EntityMediaAssetResponse | null> {
    const asset = await runGalleryMutation(kind, id, 'upload', undefined, () =>
      sync.media.uploadRaw(kind, id, {
        data: input.data,
        contentType: input.contentType,
        tags: input.tags,
        note: input.note,
      }),
    );
    if (asset) replaceAsset(kind, id, asset);
    return asset;
  }

  async function updateEntityMedia(
    kind: EntityMediaKind,
    id: string,
    assetId: string,
    body: EntityMediaUpdateRequestStrict,
  ): Promise<EntityMediaAssetResponse | null> {
    const asset = await runGalleryMutation(kind, id, 'update', assetId, () =>
      sync.media.update(kind, id, assetId, body),
    );
    if (asset) replaceAsset(kind, id, asset);
    return asset;
  }

  async function deleteEntityMedia(
    kind: EntityMediaKind,
    id: string,
    assetId: string,
    expectedRevision: number,
  ): Promise<boolean> {
    const result = await runGalleryMutation(kind, id, 'delete', assetId, async () => {
      await sync.media.delete(kind, id, assetId, { expected_revision: expectedRevision });
      return true;
    });
    if (result === true) {
      const assets = galleryFor(kind, id).assets.filter((asset) => asset.id !== assetId);
      patchGallery(kind, id, { assets, error: null, conflict: null });
      return true;
    }
    return false;
  }

  /** All-or-nothing upload of several images with shared tags and note. */
  async function bulkUploadEntityMedia(
    kind: EntityMediaKind,
    id: string,
    input: { files: readonly File[]; tags?: string[]; note?: string },
  ): Promise<EntityMediaAssetResponse[] | null> {
    const added = await runGalleryMutation(kind, id, 'upload', undefined, () =>
      sync.media.bulkUpload(kind, id, input),
    );
    for (const asset of added ?? []) replaceAsset(kind, id, asset);
    return added;
  }

  /** Add and remove tags on several assets; the server answers with their new revisions. */
  async function tagEntityMedia(
    kind: EntityMediaKind,
    id: string,
    body: EntityMediaTagsRequestStrict,
  ): Promise<boolean> {
    const changed = await runGalleryMutation(kind, id, 'update', undefined, () =>
      sync.media.tags(kind, id, body),
    );
    for (const asset of changed ?? []) replaceAsset(kind, id, asset);
    return changed !== null;
  }

  async function reorderEntityMedia(
    kind: EntityMediaKind,
    id: string,
    assetIds: string[],
  ): Promise<boolean> {
    const assets = await runGalleryMutation(kind, id, 'update', undefined, () =>
      sync.media.reorder(kind, id, { asset_ids: assetIds }),
    );
    if (assets) patchGallery(kind, id, { assets });
    return assets !== null;
  }

  /** Origin-root byte URL for one gallery asset (accessor around sync.media). */
  function entityMediaBytesUrl(
    kind: EntityMediaKind,
    id: string,
    assetId: string,
  ): string {
    if (!id || !assetId) return '';
    return sync.media.assetBytesUrl(kind, id, assetId);
  }

  /** Origin-root URL of the picture a shipped template brings, or ''. */
  function templatePictureUrl(kind: 'universe' | 'character', item: TemplateItem): string {
    return item.picture ? sync.library.templates.pictureUrl(kind, item.name) : '';
  }

  /** Submit an entity image generation action (`image.generate`) for the owner. */
  async function submitEntityImage(
    kind: EntityImageKind,
    id: string,
    payload: EntityImagePayload = {},
  ): Promise<ActionSubmitResult | null> {
    const mediaKind = mediaKindForImageKind(kind);
    if (!id) return null;
    const safePayload = sanitizeEntityImagePayload(payload);
    patchGallery(mediaKind, id, { submittingImage: true, imageError: null });
    const fail = (ui: UiError): void => {
      patchGallery(mediaKind, id, {
        submittingImage: false,
        imageError: ui,
      });
    };
    const result = await runStoreMutation(
      () =>
        kind === 'character'
          ? sync.characterImage(id, safePayload)
          : sync.universeImage(id, safePayload),
      {
        onSuccess: () => {
          patchGallery(mediaKind, id, { submittingImage: false, imageError: null });
        },
        onError: fail,
        onConflict: fail,
      },
    );
    return result.ok ? result.value : null;
  }

  /** The avatars that would go along with a picture; none when asking fails. */
  async function pictureAvatars(query: AvatarQueryStrict): Promise<AvatarReference[]> {
    try {
      return (await sync.media.pictureAvatars(query)).avatars;
    } catch {
      return [];
    }
  }

  /** The picture prompt and size for a card as it stands in an editor. */
  async function picturePrompt(
    card: CardPicturePromptRequestStrict,
  ): Promise<{ made: CardPrompt } | { error: UiError }> {
    try {
      return { made: await sync.media.picturePrompt(card) };
    } catch (cause) {
      return { error: toUiError(cause) };
    }
  }

  // --- Export helpers (Advance tab actions; component builds the download) ---

  function exportBundle(kind: BundleExportKind, id: string): Promise<JSONBundle | null> {
    return runLibraryMutation({ kind, action: 'export', id }, () =>
      sync.library.bundles.exportBundle(kind, id),
    );
  }

  /** `music`: the tracks of a universe too, which are large. */
  function exportArchive(kind: ArchiveExportKind, id: string, music = false): Promise<Blob | null> {
    return runLibraryMutation({ kind, action: 'export', id }, () =>
      sync.library.bundles.exportArchive(kind, id, music),
    );
  }

  // --- Import / templates / SillyTavern flows -------------------------------

  function resetRequestState<TResult>(state: Ref<ImportRequestState<TResult>>): void {
    state.value = emptyRequestState<TResult>();
  }

  /**
   * Refresh every library collection after an import: import responses do not
   * carry the created records, so the lists are read again into the mirror.
   */
  async function refreshCollectionsAfterImport(): Promise<void> {
    const collections = useCollectionsStore();
    await Promise.all(COLLECTION_KINDS.map((kind) => collections.refresh(kind)));
  }

  /** Load the shipped templates catalog with imported-state flags. */
  async function loadTemplates(): Promise<TemplatesResponse | null> {
    templatesCatalog.value = { ...templatesCatalog.value, loading: true, error: null };
    const applyError = (ui: UiError): void => {
      templatesCatalog.value = {
        ...templatesCatalog.value,
        loading: false,
        loaded: true,
        error: ui,
      };
    };
    const result = await runStoreMutation(() => sync.library.templates.list(), {
      onSuccess: (catalog) => {
        templatesCatalog.value = { loading: false, loaded: true, error: null, catalog };
      },
      onError: applyError,
      onConflict: applyError,
    });
    return result.ok ? result.value : null;
  }

  /** `source` is a bundle, or the text of a bundle file that is not plain JSON.
   *  `file` is the name of the file it came from. */
  async function importBundle(
    source: JSONBundle | string,
    mode: ImportMode = 'skip',
    file?: string,
  ): Promise<BundleImportResponse | null> {
    bundleImport.value = { loading: true, error: null, result: null };
    const result = await runStoreMutation(() =>
      sync.library.bundles.importBundle({
        ...(typeof source === 'string' ? { text: source } : { bundle: bundleForStrict(source) }),
        mode,
        ...(file ? { file } : {}),
      }),
    );
    if (!result.ok) {
      bundleImport.value = { loading: false, error: result.error, result: null };
      return null;
    }
    bundleImport.value = { loading: false, error: null, result: result.value };
    await refreshCollectionsAfterImport();
    return result.value;
  }

  /** Library ids of characters bundled with a universe, copied when they are not there yet. */
  async function addUniverseCharacters(
    universeId: string,
    keys: readonly string[],
  ): Promise<string[] | null> {
    const result = await runLibraryMutation({ kind: 'character', action: 'create' }, async () => {
      const res = await sync.library.addUniverseCharacters(universeId, [...keys]);
      await useCollectionsStore().refresh('characters');
      return res.results.flatMap((item) => (item.id ? [item.id] : []));
    });
    return result ?? null;
  }

  async function importArchive(
    data: Blob | ArrayBuffer | Uint8Array,
    mode: ImportMode = 'skip',
    file?: string,
  ): Promise<BundleImportResponse | null> {
    bundleImport.value = { loading: true, error: null, result: null };
    const result = await runStoreMutation(() =>
      sync.library.bundles.importArchive(data, mode, 'application/zip', file),
    );
    if (!result.ok) {
      bundleImport.value = { loading: false, error: result.error, result: null };
      return null;
    }
    bundleImport.value = { loading: false, error: null, result: result.value };
    await refreshCollectionsAfterImport();
    return result.value;
  }

  /** Where a library record came from. */
  function loadSource(kind: SourceKind, id: string): Promise<EntitySource> {
    return sync.library.sources.get(kind, id);
  }

  /** Asks the link of a record whether it holds a new version. */
  function checkSource(kind: SourceKind, id: string): Promise<EntitySource> {
    return sync.library.sources.check(kind, id);
  }

  /** Brings back what came in (`reset`), or what the link holds now (`update`);
   *  null leaves the reason here. */
  function restoreSource(
    step: 'reset' | 'update',
    kind: SourceKind,
    id: string,
    expectedRevision: number,
  ): Promise<EntitySource | null> {
    return runLibraryMutation({ kind, action: 'update', id }, async () => {
      const source = await sync.library.sources[step](kind, id, {
        expected_revision: expectedRevision,
      });
      await useCollectionsStore().refresh(SOURCE_COLLECTIONS[kind]);
      if (kind === 'lorebook') await sync.library.lorebooks.get(id);
      return source;
    });
  }

  /** The server downloads the card file at a public address. */
  async function importLink(url: string, mode: ImportMode = 'skip'): Promise<boolean> {
    bundleImport.value = { loading: true, error: null, result: null };
    const result = await runStoreMutation(() => sync.library.importLink({ url, mode }));
    if (!result.ok) {
      bundleImport.value = { loading: false, error: result.error, result: null };
      return false;
    }
    bundleImport.value = { loading: false, error: null, result: result.value };
    await refreshCollectionsAfterImport();
    return true;
  }

  async function importTemplates(
    body: TemplatesImportRequestStrict,
  ): Promise<TemplatesImportResponse | null> {
    templatesImport.value = { loading: true, error: null, result: null };
    const result = await runStoreMutation(() => sync.library.templates.import(body));
    if (!result.ok) {
      templatesImport.value = { loading: false, error: result.error, result: null };
      return null;
    }
    templatesImport.value = { loading: false, error: null, result: result.value };
    await refreshCollectionsAfterImport();
    await loadTemplates();
    return result.value;
  }

  async function previewSillyTavern(
    data: Blob | ArrayBuffer | Uint8Array,
    contentType?: string,
    opts: SillyTavernRequestOptions = {},
  ): Promise<SillyTavernPreviewResponse | null> {
    sillyTavernPreview.value = { loading: true, error: null, result: null };
    const result = await runStoreMutation(() =>
      sync.library.sillyTavern.preview(data, contentType, opts),
    );
    if (!result.ok) {
      sillyTavernPreview.value = { loading: false, error: result.error, result: null };
      return null;
    }
    sillyTavernPreview.value = { loading: false, error: null, result: result.value };
    return result.value;
  }

  async function importSillyTavern(
    data: Blob | ArrayBuffer | Uint8Array,
    contentType?: string,
    opts: SillyTavernRequestOptions = {},
  ): Promise<SillyTavernImportResponse | null> {
    sillyTavernImport.value = { loading: true, error: null, result: null };
    const result = await runStoreMutation(() =>
      sync.library.sillyTavern.import(data, contentType, opts),
    );
    if (!result.ok) {
      sillyTavernImport.value = { loading: false, error: result.error, result: null };
      return null;
    }
    sillyTavernImport.value = { loading: false, error: null, result: result.value };
    await refreshCollectionsAfterImport();
    await loadTemplates();
    return result.value;
  }

  function clearBundleImportError(): void {
    bundleImport.value = { ...bundleImport.value, error: null };
  }

  function resetBundleImport(): void {
    resetRequestState(bundleImport);
  }

  function clearTemplatesCatalogError(): void {
    templatesCatalog.value = { ...templatesCatalog.value, error: null };
  }

  function clearTemplatesImportError(): void {
    templatesImport.value = { ...templatesImport.value, error: null };
  }

  function resetTemplatesImport(): void {
    resetRequestState(templatesImport);
  }

  function clearSillyTavernPreviewError(): void {
    sillyTavernPreview.value = { ...sillyTavernPreview.value, error: null };
  }

  function resetSillyTavernPreview(): void {
    resetRequestState(sillyTavernPreview);
  }

  function clearSillyTavernImportError(): void {
    sillyTavernImport.value = { ...sillyTavernImport.value, error: null };
  }

  function resetSillyTavernImport(): void {
    resetRequestState(sillyTavernImport);
  }

  /** Clear results/errors for every import flow (dialog fresh-open seam). */
  function resetImportFlows(): void {
    resetBundleImport();
    resetTemplatesImport();
    resetSillyTavernPreview();
    resetSillyTavernImport();
  }

  // --- Per-kind view state ---------------------------------------------------

  function viewFor(kind: LibraryViewKind): LibraryViewState {
    return views.value[kind];
  }

  function patchView(kind: LibraryViewKind, patch: Partial<LibraryViewState>): void {
    views.value = {
      ...views.value,
      [kind]: { ...views.value[kind], ...patch },
    };
  }

  function setSearch(kind: LibraryViewKind, search: string): void {
    patchView(kind, { search });
  }

  function setFilter(kind: LibraryViewKind, filter: string): void {
    patchView(kind, { filter });
  }

  function setTags(kind: LibraryViewKind, tags: string[]): void {
    patchView(kind, { tags });
  }

  useRetiredTagGroups(
    LIBRARY_VIEW_KINDS.map((kind) => ({
      kind: collectionKindForViewKind(kind),
      tags: () => views.value[kind].tags,
      set: (tags: string[]) => setTags(kind, tags),
    })),
  );

  function setFavoritesOnly(kind: LibraryViewKind, favoritesOnly: boolean): void {
    patchView(kind, { favoritesOnly });
  }

  function setSort(kind: LibraryViewKind, sort: LibrarySort): void {
    patchView(kind, { sort });
  }

  function selectRecord(kind: LibraryViewKind, id: string | null): void {
    if (views.value[kind].selectedId === id) {
      patchView(kind, { selectedId: id });
      return;
    }
    patchView(kind, { selectedId: id, selectedEntryId: null });
  }

  function selectEntry(kind: LibraryViewKind, entryId: string | null): void {
    patchView(kind, { selectedEntryId: entryId });
  }

  function resetView(kind: LibraryViewKind): void {
    views.value = { ...views.value, [kind]: defaultViewState() };
  }

  return {
    // state
    error,
    conflict,
    views,
    lorebookEntries,
    entriesByBook,
    // reads
    entriesForBook,
    viewFor,
    // view actions
    setSearch,
    setFilter,
    setTags,
    setFavoritesOnly,
    setSort,
    selectRecord,
    selectEntry,
    resetView,
    clearError,
    // universe mutations
    createUniverse,
    updateUniverse,
    deleteUniverse,
    // character mutations
    createCharacter,
    updateCharacter,
    deleteCharacter,
    // lorebook book mutations
    createLorebook,
    importLorebook,
    updateLorebook,
    deleteLorebook,
    loadLorebook,
    // lorebook entry mutations
    loadLorebookEntries,
    createLorebookEntry,
    updateLorebookEntry,
    deleteLorebookEntry,
    reorderLorebookEntries,
    // promptbook mutations
    createPromptbookEntry,
    updatePromptbookEntry,
    deletePromptbookEntry,
    // quick reply mutations
    createQuickReply,
    updateQuickReply,
    deleteQuickReply,
    reorderQuickReplies,
    // entity galleries + entity image jobs
    galleryFor,
    clearEntityMediaError,
    loadEntityMedia,
    uploadEntityMedia,
    saveChatPicture,
    uploadEntityMediaRaw,
    bulkUploadEntityMedia,
    tagEntityMedia,
    reorderEntityMedia,
    updateEntityMedia,
    deleteEntityMedia,
    entityMediaBytesUrl,
    templatePictureUrl,
    submitEntityImage,
    pictureAvatars,
    picturePrompt,
    galleryChanges,
    entityImageJobDocs,
    trackJobs,
    entityImageJobsFor,
    entityImageJobsError,
    // export helpers
    exportBundle,
    exportArchive,
    // import / templates / SillyTavern flow state + actions
    bundleImport,
    templatesCatalog,
    templatesImport,
    sillyTavernPreview,
    sillyTavernImport,
    refreshCollectionsAfterImport,
    loadTemplates,
    importBundle,
    addUniverseCharacters,
    importArchive,
    importLink,
    loadSource,
    checkSource,
    restoreSource,
    importTemplates,
    previewSillyTavern,
    importSillyTavern,
    clearBundleImportError,
    resetBundleImport,
    clearTemplatesCatalogError,
    clearTemplatesImportError,
    resetTemplatesImport,
    clearSillyTavernPreviewError,
    resetSillyTavernPreview,
    clearSillyTavernImportError,
    resetSillyTavernImport,
    resetImportFlows,
  };
});
