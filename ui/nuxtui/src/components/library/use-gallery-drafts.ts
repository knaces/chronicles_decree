// Thin gallery draft adapter over the shared draft binding: the upload form
// (one `entity_media_upload` draft per gallery entity, channel-scoped to the
// media kind) and the per-asset metadata edits (one `entity_media` draft per
// asset, channel-scoped to `kind:entityId`) are multi-channel records so
// navigation/switch guards catch unsaved content and saves use the draft
// baseline revision (never the possibly newer mirror). Gallery value/echo
// transforms and upload/update/reload hooks stay domain-side here.

import { computed } from 'vue';
import type { ComputedRef } from 'vue';
import { useDraftBinding } from '@/composables/use-draft-binding';
import type {
  DraftBinding,
  DraftBindingSource,
  DraftBindingTarget,
} from '@/composables/use-draft-binding';
import { useMultiDraftBinding } from '@/composables/use-multi-draft-binding';
import type { MultiDraftBindingEntry } from '@/composables/use-multi-draft-binding';
import { useDraftsStore, useLibraryStore } from '@/stores';
import type { DraftConflict, DraftEcho, DraftSaveResult, DraftState } from '@/stores';
import type { EntityMediaAssetResponse } from '@/contracts/wire.generated';
import {
  adoptGalleryAssetDraft,
  cleanGalleryId,
  emptyGalleryUploadDraftValue,
  galleryAssetDraftChannel,
  galleryAssetDraftKey,
  galleryAssetDraftValueFromAsset,
  galleryFilesError,
  galleryNoteError,
  galleryTagsError,
} from './gallery-helpers';
import type {
  GalleryAssetDraftValue,
  GalleryMediaKind,
  GalleryUploadDraftValue,
} from './gallery-helpers';

export const GALLERY_ASSET_DRAFT_KIND = 'entity_media';
export const GALLERY_UPLOAD_DRAFT_KIND = 'entity_media_upload';

const UPLOAD_BASELINE_ENTITY: { revision: number } = { revision: 0 };

export interface GalleryDraftsOptions {
  mediaKind: ComputedRef<GalleryMediaKind>;
  entityId: ComputedRef<string>;
  assets: ComputedRef<readonly EntityMediaAssetResponse[]>;
  /** Current selected upload files (session-local; validation uses them). */
  getUploadFiles: () => File[];
  /** Clears session-local upload selection after a successful upload save. */
  onUploadSaved: () => void;
}

export interface GalleryUploadDraft {
  state: ComputedRef<DraftState<GalleryUploadDraftValue> | undefined>;
  value: ComputedRef<GalleryUploadDraftValue>;
  saving: ComputedRef<boolean>;
  error: ComputedRef<string>;
  /** Clear inline error and apply an immutable edit while the draft is open. */
  update(mutator: (prev: GalleryUploadDraftValue) => GalleryUploadDraftValue): void;
  clearError(): void;
  save(): Promise<DraftSaveResult>;
}

export interface GalleryDrafts {
  upload: GalleryUploadDraft;
  /** Draft binding for one rendered asset (undefined until its entry syncs). */
  asset(assetId: string): DraftBinding<GalleryAssetDraftValue> | undefined;
  valueFor(asset: EntityMediaAssetResponse): GalleryAssetDraftValue;
  saving(asset: EntityMediaAssetResponse): boolean;
  conflict(asset: EntityMediaAssetResponse): DraftConflict | null;
  stale(asset: EntityMediaAssetResponse): boolean;
  errorMessage(asset: EntityMediaAssetResponse): string;
  dirty(asset: EntityMediaAssetResponse): boolean;
  /** Safe delete CAS revision: open draft baseline, else the source record revision. */
  revisionFor(assetId: string, sourceRevision: number): number;
  /** Non-empty reason blocks delete confirm (saving or unresolved draft conflict). */
  deleteBlockReason(assetId: string): string;
  updateAsset(
    asset: EntityMediaAssetResponse,
    mutator: (prev: GalleryAssetDraftValue) => GalleryAssetDraftValue,
  ): void;
  saveAsset(asset: EntityMediaAssetResponse): Promise<DraftSaveResult>;
  reloadAsset(asset: EntityMediaAssetResponse): Promise<DraftSaveResult>;
  overwriteAsset(asset: EntityMediaAssetResponse): Promise<DraftSaveResult>;
  closeAssetDiscard(assetId: string): void;
}

interface GalleryAssetDraftEntry extends MultiDraftBindingEntry<EntityMediaAssetResponse> {
  mediaKind: GalleryMediaKind;
  entityId: string;
}

export function useGalleryDrafts(options: GalleryDraftsOptions): GalleryDrafts {
  const library = useLibraryStore();
  const drafts = useDraftsStore();

  // --- Upload form draft (channel = media kind, id = gallery entity) --------

  const uploadTarget = computed<DraftBindingTarget | null>(() => {
    const entityId = options.entityId.value;
    if (!entityId) return null;
    return {
      draftId: entityId,
      entityId,
      creating: false,
      channel: options.mediaKind.value,
    };
  });
  const uploadEntity = computed<{ revision: number } | null>(() =>
    options.entityId.value ? UPLOAD_BASELINE_ENTITY : null,
  );

  async function saveUploadDraft(
    value: GalleryUploadDraftValue,
  ): Promise<DraftEcho<GalleryUploadDraftValue>> {
    const kind = options.mediaKind.value;
    const entityId = options.entityId.value;
    const files = options.getUploadFiles();
    const [file] = files;
    if (!file) {
      throw { message: 'Choose an image file to upload.', code: 'validation' };
    }
    const fileError = galleryFilesError(files);
    if (fileError) throw { message: fileError, code: 'validation' };
    const tags = [...value.tags];
    const tagError = galleryTagsError(tags);
    if (tagError) throw { message: tagError, code: 'validation' };
    const note = value.note.trim();
    const noteError = galleryNoteError(note);
    if (noteError) throw { message: noteError, code: 'validation' };
    const asset =
      files.length > 1
        ? await library.bulkUploadEntityMedia(kind, entityId, { files, tags, note })
        : await library.uploadEntityMedia(kind, entityId, {
            file,
            filename: file.name,
            mime: file.type,
            tags,
            note,
          });
    if (!asset) {
      const galleryState = library.galleryFor(kind, entityId);
      const conflictState = galleryState.conflict;
      const ui = galleryState.error ?? { message: 'Failed to upload image', code: 'upload_failed' };
      if (conflictState && conflictState.action === 'upload') {
        throw {
          status: 409,
          code: conflictState.code || 'conflict',
          message: conflictState.message,
          current: conflictState.current,
        };
      }
      throw ui;
    }
    options.onUploadSaved();
    return { value: emptyGalleryUploadDraftValue(), revision: 0 };
  }

  const uploadSource: DraftBindingSource<GalleryUploadDraftValue, { revision: number }> = {
    kind: GALLERY_UPLOAD_DRAFT_KIND,
    target: uploadTarget,
    entity: uploadEntity,
    toValue: () => emptyGalleryUploadDraftValue(),
    save: saveUploadDraft,
  };
  const uploadBinding = useDraftBinding<GalleryUploadDraftValue, { revision: number }>(
    uploadSource,
  );
  const uploadValue = computed<GalleryUploadDraftValue>(
    () => uploadBinding.value.value ?? emptyGalleryUploadDraftValue(),
  );

  const upload: GalleryUploadDraft = {
    state: uploadBinding.state,
    value: uploadValue,
    saving: uploadBinding.saving,
    error: computed(() => uploadBinding.error.value?.message ?? ''),
    update(mutator) {
      const key = uploadBinding.key.value;
      if (!key || !drafts.drafts[key]) return;
      uploadBinding.clearError();
      uploadBinding.update(mutator);
    },
    clearError() {
      uploadBinding.clearError();
    },
    save() {
      return uploadBinding.save();
    },
  };

  // --- Per-asset metadata drafts (channel = kind:entityId, id = asset) ------

  const entries = computed<readonly GalleryAssetDraftEntry[]>(() => {
    const kind = options.mediaKind.value;
    const entityId = options.entityId.value;
    if (!entityId) return [];
    const channel = galleryAssetDraftChannel(kind, entityId);
    return options.assets.value.map((asset) => ({
      id: asset.id,
      draftId: asset.id,
      entityId,
      creating: false,
      channel,
      entity: asset,
      mediaKind: kind,
    }));
  });

  const assetBindings = useMultiDraftBinding<
    GalleryAssetDraftValue,
    EntityMediaAssetResponse,
    GalleryAssetDraftEntry
  >({
    kind: GALLERY_ASSET_DRAFT_KIND,
    entries,
    toValue: (asset) => galleryAssetDraftValueFromAsset(asset),
    adopt: (current) => adoptGalleryAssetDraft(current),
    save: async (value, expectedRevision, entry) => {
      const updated = await library.updateEntityMedia(
        entry.mediaKind,
        entry.entityId,
        entry.draftId,
        {
          expected_revision: expectedRevision,
          short_id: cleanGalleryId(value.shortId),
          tags: [...value.tags],
          note: value.note.trim(),
        },
      );
      if (!updated) {
        const galleryState = library.galleryFor(entry.mediaKind, entry.entityId);
        const conflictState = galleryState.conflict;
        const ui = galleryState.error ?? {
          message: 'Failed to update image asset',
          code: 'save_failed',
        };
        library.clearEntityMediaError(entry.mediaKind, entry.entityId);
        if (
          conflictState &&
          conflictState.action === 'update' &&
          conflictState.assetId === entry.draftId
        ) {
          throw {
            status: 409,
            code: conflictState.code || 'conflict',
            message: conflictState.message,
            current: conflictState.current,
          };
        }
        throw ui;
      }
      return { value: galleryAssetDraftValueFromAsset(updated), revision: updated.revision };
    },
    load: async (entry) => {
      const listed = await library.loadEntityMedia(entry.mediaKind, entry.entityId);
      if (!listed) {
        const error = library.error ?? {
          message: 'Failed to reload gallery assets',
          code: 'reload_failed',
        };
        library.clearEntityMediaError(entry.mediaKind, entry.entityId);
        throw error;
      }
      const record = listed.find((candidate) => candidate.id === entry.draftId);
      if (!record) throw { message: 'Image asset no longer exists', code: 'not_found' };
      return { value: galleryAssetDraftValueFromAsset(record), revision: record.revision };
    },
  });

  function asset(assetId: string): DraftBinding<GalleryAssetDraftValue> | undefined {
    return assetBindings.get(assetId);
  }

  function ensureAsset(
    assetRecord: EntityMediaAssetResponse,
  ): DraftBinding<GalleryAssetDraftValue> | undefined {
    const binding = asset(assetRecord.id);
    binding?.ensureOpen();
    return binding;
  }

  function valueFor(assetRecord: EntityMediaAssetResponse): GalleryAssetDraftValue {
    return asset(assetRecord.id)?.value.value ?? galleryAssetDraftValueFromAsset(assetRecord);
  }

  function saving(assetRecord: EntityMediaAssetResponse): boolean {
    return asset(assetRecord.id)?.saving.value === true;
  }

  function conflict(assetRecord: EntityMediaAssetResponse): DraftConflict | null {
    return asset(assetRecord.id)?.conflict.value ?? null;
  }

  function stale(assetRecord: EntityMediaAssetResponse): boolean {
    return asset(assetRecord.id)?.stale.value === true;
  }

  function errorMessage(assetRecord: EntityMediaAssetResponse): string {
    return asset(assetRecord.id)?.error.value?.message ?? '';
  }

  function dirty(assetRecord: EntityMediaAssetResponse): boolean {
    return asset(assetRecord.id)?.dirty.value === true;
  }

  function revisionFor(assetId: string, sourceRevision: number): number {
    const binding = asset(assetId);
    const revision = binding?.revision.value;
    if (typeof revision === 'number' && Number.isFinite(revision) && revision > 0) {
      return revision;
    }
    return sourceRevision;
  }

  function deleteBlockReason(assetId: string): string {
    const binding = asset(assetId);
    if (!binding) return '';
    if (binding.saving.value) {
      return 'Wait for the current save to finish before deleting this image.';
    }
    if (binding.conflict.value) {
      return 'Resolve the image conflict (Reload or Overwrite) before deleting.';
    }
    return '';
  }

  function updateAsset(
    assetRecord: EntityMediaAssetResponse,
    mutator: (prev: GalleryAssetDraftValue) => GalleryAssetDraftValue,
  ): void {
    const binding = ensureAsset(assetRecord);
    if (!binding || !binding.state.value) return;
    binding.clearError();
    binding.update(mutator);
  }

  function saveAsset(assetRecord: EntityMediaAssetResponse): Promise<DraftSaveResult> {
    const binding = asset(assetRecord.id);
    if (!binding) return Promise.resolve({ ok: false, reason: 'missing' });
    return binding.save();
  }

  async function reloadAsset(assetRecord: EntityMediaAssetResponse): Promise<DraftSaveResult> {
    const binding = asset(assetRecord.id);
    if (!binding) return { ok: false, reason: 'missing' };
    const hadConflict = Boolean(binding.conflict.value);
    const result = await binding.reload();
    if (result.ok && hadConflict) {
      await library.loadEntityMedia(options.mediaKind.value, options.entityId.value);
    }
    return result;
  }

  function overwriteAsset(assetRecord: EntityMediaAssetResponse): Promise<DraftSaveResult> {
    const binding = asset(assetRecord.id);
    if (!binding) return Promise.resolve({ ok: false, reason: 'missing' });
    return binding.overwrite();
  }

  function closeAssetDiscard(assetId: string): void {
    drafts.close(
      galleryAssetDraftKey(options.mediaKind.value, options.entityId.value, assetId),
      { discard: true },
    );
  }

  return {
    upload,
    asset,
    valueFor,
    saving,
    conflict,
    stale,
    errorMessage,
    dirty,
    revisionFor,
    deleteBlockReason,
    updateAsset,
    saveAsset,
    reloadAsset,
    overwriteAsset,
    closeAssetDiscard,
  };
}
