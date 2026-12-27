<script setup lang="ts">
// Shared EntityGallery for the Character and Universe editors: asset list
// (library store `sync.media.list`), PNG/JPEG/WebP/GIF upload through
// UFileUpload with client-side type/size/tag/note validation (server remains
// authoritative), per-asset tag/note edit + delete with revision CAS, inline
// conflict Reload/Overwrite, asset bytes via the library store URL accessor
// (never fetch here), a full-size viewer, and entity_image job indicator
// with terminal-success refresh; the picture dialog starts from the card as it
// stands in the editor. The first picture is the avatar.
// Asset edits and the upload form are channel-scoped draft records managed by
// useGalleryDrafts over the shared draft binding (baseline revision CAS, never
// the possibly newer mirror; clean drafts close on target switch or unmount).
// Delete uses the shared useConfirmDelete controller over the draft baseline
// revision (conflicted drafts block with a reason; failure keeps confirm open
// with an inline error); tags edit through the shared TagListInput parser.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import UFileUpload from '@nuxt/ui/components/FileUpload.vue';
import FormField from '@/components/container/FormField.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import { copyToClipboard } from '@/components/context/context-helpers';
import DragGrip from '@/components/container/DragGrip.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import GalleryTagBar from '@/components/library/GalleryTagBar.vue';
import EntityAvatar from '@/components/media/EntityAvatar.vue';
import ImageJobDialog from '@/components/chat/ImageJobDialog.vue';
import type { CardPicture } from '@/components/chat/ImageJobDialog.vue';
import GalleryViewer from '@/components/library/GalleryViewer.vue';
import TagSetPicker from '@/components/library/TagSetPicker.vue';
import PublicLinkButton from '@/components/media/PublicLinkButton.vue';
import TagListInput from '@/components/library/editors/TagListInput.vue';
import { placeBefore, useDragOrder } from '@/composables/use-drag-order';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import { icons } from '@/design/icons';
import { useLibraryStore } from '@/stores';
import type { CardPicturePromptRequestStrict, EntityMediaAssetResponse } from '@/contracts/wire.generated';
import { expressionTag, withExpressionTag } from '@/shared/expressions';
import {
  GALLERY_ACCEPT_ATTR,
  GALLERY_ACCEPTED_LABEL,
  formatGalleryBytes,
  galleryAssetLabel,
  galleryEntityLabel,
  galleryFilesError,
  galleryJobErrorText,
  galleryJobStateLabel,
  galleryIdError,
  galleryNoteError,
  galleryTagsError,
  galleryUploadFileKey,
  isGalleryJobActive,
} from '@/components/library/gallery-helpers';
import type {
  GalleryAssetDraftValue,
  GalleryMediaKind,
  GalleryUploadDraftValue,
} from '@/components/library/gallery-helpers';
import { useGalleryDrafts } from '@/components/library/use-gallery-drafts';

const props = withDefaults(
  defineProps<{
    entityKind: 'character' | 'universe';
    entityId: string;
    entityLabel?: string;
    entity?: { name?: unknown; display_name?: unknown } | null;
    /** The card as it stands in the editor, saved or not. */
    card: () => CardPicturePromptRequestStrict;
  }>(),
  { entityLabel: '', entity: null },
);

const library = useLibraryStore();

const mediaKind = computed<GalleryMediaKind>(() =>
  props.entityKind === 'character' ? 'characters' : 'universes',
);
const state = computed(() => library.galleryFor(mediaKind.value, props.entityId));
const assets = computed(() => state.value.assets);
const conflict = computed(() => state.value.conflict);
const stateError = computed(() => state.value.error);
const imageError = computed(() => state.value.imageError);
const reloading = ref(false);
const failedThumbs = ref<Record<string, boolean>>({});
const thumbRetries = ref<Record<string, number>>({});
const displayLabel = computed(() =>
  galleryEntityLabel(props.entity, props.entityLabel, props.entityId),
);

// --- Avatar chip ------------------------------------------------------------

const avatarAsset = computed(() => assets.value[0] ?? null);
const avatarUrl = computed(() =>
  avatarAsset.value
    ? library.entityMediaBytesUrl(mediaKind.value, props.entityId, avatarAsset.value.id)
    : '',
);

// --- Full-size viewer -------------------------------------------------------

const viewedId = ref<string | null>(null);
const pictures = computed(() =>
  assets.value.map((asset) => ({
    id: asset.id,
    src: library.entityMediaBytesUrl(mediaKind.value, props.entityId, asset.id),
    label: galleryAssetLabel(asset),
    note: asset.note,
  })),
);

// --- Draft-backed asset edits + upload form ---------------------------------

const uploadFiles = ref<File[]>([]);
/** Pictures ticked for bulk tagging. */
const selected = ref<string[]>([]);
const bulkBusy = ref(false);
const uploadRejected = ref<string | null>(null);
const seenJobStates = new Map<string, string>();
let jobsInitialized = false;

const galleryDrafts = useGalleryDrafts({
  mediaKind,
  entityId: computed(() => props.entityId),
  assets,
  getUploadFiles: () => uploadFiles.value,
  onUploadSaved: () => {
    uploadFiles.value = [];
    uploadRejected.value = null;
  },
});

const uploadState = galleryDrafts.upload.state;
const uploadValue = galleryDrafts.upload.value;

function assetValue(asset: EntityMediaAssetResponse): GalleryAssetDraftValue {
  return galleryDrafts.valueFor(asset);
}

function assetSaving(asset: EntityMediaAssetResponse): boolean {
  return galleryDrafts.saving(asset);
}

function assetConflict(asset: EntityMediaAssetResponse) {
  return galleryDrafts.conflict(asset);
}

function assetStale(asset: EntityMediaAssetResponse): boolean {
  return galleryDrafts.stale(asset);
}

function assetError(asset: EntityMediaAssetResponse): string {
  return galleryDrafts.errorMessage(asset);
}

async function loadAssets(showLoading = true): Promise<void> {
  if (!props.entityId) return;
  if (!showLoading && reloading.value) return;
  if (!showLoading) reloading.value = true;
  try {
    await library.loadEntityMedia(mediaKind.value, props.entityId);
  } finally {
    if (!showLoading) reloading.value = false;
  }
}

function reloadAssets(): Promise<void> {
  return loadAssets(false);
}

watch(
  [mediaKind, () => props.entityId],
  ([kind, id], old) => {
    if (old) {
      const [oldKind, oldId] = old as [GalleryMediaKind, string];
      if (oldKind !== kind || oldId !== id) {
        uploadFiles.value = [];
        uploadRejected.value = null;
        selected.value = [];
      }
    }
    failedThumbs.value = {};
    thumbRetries.value = {};
    seenJobStates.clear();
    jobsInitialized = false;
    if (!id) return;
    const current = library.galleryFor(kind, id);
    if (!current.loading) {
      void library.loadEntityMedia(kind, id);
    }
  },
  { immediate: true },
);

watch(uploadState, (next) => {
  if (!next) {
    uploadFiles.value = [];
    uploadRejected.value = null;
  }
});

const uploadTags = computed(() => uploadValue.value.tags);
const uploadNote = computed(() => uploadValue.value.note);
const uploadFileError = computed(() =>
  uploadFiles.value.length > 0 ? galleryFilesError(uploadFiles.value) : null,
);
const uploadSummary = computed(() => {
  const files = uploadFiles.value;
  if (files.length === 0) return '';
  const bytes = formatGalleryBytes(files.reduce((sum, file) => sum + file.size, 0));
  return files.length === 1 ? `${files[0]!.name} - ${bytes}` : `${files.length} images - ${bytes}`;
});
const uploadTagError = computed(() => galleryTagsError(uploadTags.value));
const uploadNoteError = computed(() => galleryNoteError(uploadNote.value));
const uploading = computed(() => uploadState.value?.saving === true);
const uploadValid = computed(
  () =>
    uploadFiles.value.length > 0 &&
    uploadFileError.value === null &&
    uploadTagError.value === null &&
    uploadNoteError.value === null,
);
const uploadCanSubmit = computed(() => uploadValid.value && !uploading.value);
const uploadError = computed(() => uploadState.value?.error?.message ?? '');
const galleryErrorTitle = computed(
  () => uploadError.value || stateError.value?.message || 'Gallery request failed',
);

function updateUploadDraft(
  mutator: (prev: GalleryUploadDraftValue) => GalleryUploadDraftValue,
): void {
  galleryDrafts.upload.update(mutator);
}

function onUploadFile(value: unknown): void {
  uploadRejected.value = null;
  const files = (Array.isArray(value) ? value : value ? [value] : []) as File[];
  uploadFiles.value = files;
  const fileKey = files.map((file) => galleryUploadFileKey(file)).join('|');
  updateUploadDraft((prev) => ({ ...prev, fileKey }));
}

function onUploadReject(files: File[]): void {
  const names = files.map((file) => file.name).filter((name) => name.length > 0);
  uploadRejected.value = names.length > 0
    ? `Unsupported image file: ${names.join(', ')}. Use ${GALLERY_ACCEPTED_LABEL}.`
    : `Unsupported image type. Use ${GALLERY_ACCEPTED_LABEL}.`;
  uploadFiles.value = [];
  updateUploadDraft((prev) => ({ ...prev, fileKey: '' }));
}

function setUploadTags(value: string[]): void {
  const next = [...value];
  updateUploadDraft((prev) => ({ ...prev, tags: next }));
}

function setUploadNote(value: unknown): void {
  const next = value === null || value === undefined ? '' : String(value);
  updateUploadDraft((prev) => ({ ...prev, note: next }));
}

async function submitUpload(): Promise<void> {
  if (!uploadCanSubmit.value) return;
  await galleryDrafts.upload.save();
}

// --- Asset edit / delete ----------------------------------------------------

const activeAssetId = ref<string | null>(null);
const assetReloadingId = ref<string | null>(null);

function draftTags(asset: EntityMediaAssetResponse): string[] {
  return assetValue(asset).tags;
}

function draftTagError(asset: EntityMediaAssetResponse): string | null {
  return galleryTagsError(draftTags(asset));
}

function draftIdError(asset: EntityMediaAssetResponse): string | null {
  const others = assets.value.filter((other) => other.id !== asset.id).map((other) => other.short_id);
  return galleryIdError(assetValue(asset).shortId, others);
}

function setAssetShortId(asset: EntityMediaAssetResponse, value: unknown): void {
  galleryDrafts.updateAsset(asset, (prev) => ({ ...prev, shortId: String(value ?? '') }));
}

/** What was copied last, so its button can say so. */
const copied = ref('');
async function copyText(key: string, text: string): Promise<void> {
  copied.value = (await copyToClipboard(text)) ? key : '';
}

function draftNoteError(asset: EntityMediaAssetResponse): string | null {
  return galleryNoteError(assetValue(asset).note);
}

function assetCanSave(asset: EntityMediaAssetResponse): boolean {
  return (
    activeAssetId.value === null &&
    !deleting.value &&
    !assetSaving(asset) &&
    galleryDrafts.dirty(asset) &&
    draftIdError(asset) === null &&
    draftTagError(asset) === null &&
    draftNoteError(asset) === null
  );
}

function assetBusy(asset: EntityMediaAssetResponse): boolean {
  return activeAssetId.value === asset.id || assetSaving(asset);
}

function setAssetTags(asset: EntityMediaAssetResponse, value: string[]): void {
  const nextTags = [...value];
  galleryDrafts.updateAsset(asset, (prev) => ({ ...prev, tags: nextTags }));
}

/** Committed on change, so typing is not rewritten into a tag mid-word. */
function setAssetExpression(asset: EntityMediaAssetResponse, event: Event): void {
  const name = (event.target as HTMLInputElement).value;
  setAssetTags(asset, withExpressionTag(assetValue(asset).tags, name));
}

function setAssetNote(asset: EntityMediaAssetResponse, value: unknown): void {
  const nextNote = value === null || value === undefined ? '' : String(value);
  galleryDrafts.updateAsset(asset, (prev) => ({ ...prev, note: nextNote }));
}

async function saveAsset(asset: EntityMediaAssetResponse): Promise<void> {
  if (!assetCanSave(asset)) return;
  activeAssetId.value = asset.id;
  try {
    await galleryDrafts.saveAsset(asset);
  } finally {
    activeAssetId.value = null;
  }
}

async function reloadAsset(asset: EntityMediaAssetResponse): Promise<void> {
  if (assetReloadingId.value !== null || assetSaving(asset)) return;
  assetReloadingId.value = asset.id;
  try {
    await galleryDrafts.reloadAsset(asset);
  } finally {
    assetReloadingId.value = null;
  }
}

async function overwriteAsset(asset: EntityMediaAssetResponse): Promise<void> {
  if (assetSaving(asset) || activeAssetId.value !== null) return;
  activeAssetId.value = asset.id;
  try {
    await galleryDrafts.overwriteAsset(asset);
  } finally {
    activeAssetId.value = null;
  }
}

// --- Thumbnail load fallback ------------------------------------------------

function thumbFailed(assetId: string): boolean {
  return failedThumbs.value[assetId] === true;
}

function thumbKey(assetId: string): string {
  return `${assetId}:${thumbRetries.value[assetId] ?? 0}`;
}

function onThumbError(assetId: string): void {
  failedThumbs.value = { ...failedThumbs.value, [assetId]: true };
}

function retryThumb(assetId: string): void {
  failedThumbs.value = { ...failedThumbs.value, [assetId]: false };
  thumbRetries.value = {
    ...thumbRetries.value,
    [assetId]: (thumbRetries.value[assetId] ?? 0) + 1,
  };
}

function forgetThumb(assetId: string): void {
  if (failedThumbs.value[assetId]) {
    const next = { ...failedThumbs.value };
    delete next[assetId];
    failedThumbs.value = next;
  }
  if (thumbRetries.value[assetId] !== undefined) {
    const next = { ...thumbRetries.value };
    delete next[assetId];
    thumbRetries.value = next;
  }
}

function thumbFallbackLabel(asset: EntityMediaAssetResponse): string {
  return `${galleryAssetLabel(asset)} (image unavailable)`;
}

// --- Delete confirm (draft revision + conflict state) -----------------------

interface GalleryDeletePayload {
  assetId: string;
  sourceRevision: number;
}

const deletion = useConfirmDelete<GalleryDeletePayload>({
  doneMessage: 'Image deleted',
  fallbackMessage: 'Failed to delete image asset',
  revision: (pending) => galleryDrafts.revisionFor(pending.assetId, pending.sourceRevision),
  precondition: (pending) => galleryDrafts.deleteBlockReason(pending.assetId),
  run: async (pending, revision) => {
    const ok = await library.deleteEntityMedia(
      mediaKind.value,
      props.entityId,
      pending.assetId,
      revision,
    );
    if (ok) return true;
    const gallery = library.galleryFor(mediaKind.value, props.entityId);
    const conflictState = gallery.conflict;
    if (
      conflictState &&
      conflictState.action === 'delete' &&
      conflictState.assetId === pending.assetId
    ) {
      return {
        ok: false,
        error: {
          message: conflictState.message,
          code: conflictState.code || 'conflict',
        },
      };
    }
    return {
      ok: false,
      error: gallery.error ?? {
        message: 'Failed to delete image asset',
        code: 'delete_failed',
      },
    };
  },
  onSuccess: (pending) => {
    galleryDrafts.closeAssetDiscard(pending.assetId);
    forgetThumb(pending.assetId);
  },
});

const {
  open: deleteDialogOpen,
  payload: deletePayload,
  busy: deleting,
  error: deleteError,
  disabledReason: deleteDisabledReason,
  confirmDisabled: deleteConfirmDisabled,
  request: requestDeleteConfirm,
  cancel: cancelDelete,
  onOpen: onDeleteOpen,
  confirm: confirmDelete,
} = deletion;

const pendingDeleteAsset = computed(() =>
  deletePayload.value
    ? assets.value.find((asset) => asset.id === deletePayload.value!.assetId) ?? null
    : null,
);
const deleteMessage = computed(() =>
  deletePayload.value ? 'Delete this gallery image asset? This cannot be undone.' : '',
);

function requestDeleteAsset(asset: EntityMediaAssetResponse): void {
  if (activeAssetId.value !== null || deleting.value || assetSaving(asset)) return;
  requestDeleteConfirm({ assetId: asset.id, sourceRevision: asset.revision });
}

// --- Selection, bulk tags, and order ----------------------------------------

function toggleSelected(assetId: string): void {
  selected.value = selected.value.includes(assetId)
    ? selected.value.filter((id) => id !== assetId)
    : [...selected.value, assetId];
}

watch(assets, (list) => {
  const present = new Set(list.map((asset) => asset.id));
  if (selected.value.some((id) => !present.has(id))) {
    selected.value = selected.value.filter((id) => present.has(id));
  }
});

async function applyBulkTags(change: { add?: string[]; remove?: string[] }): Promise<boolean> {
  bulkBusy.value = true;
  try {
    return await library.tagEntityMedia(mediaKind.value, props.entityId, {
      asset_ids: [...selected.value],
      ...change,
    });
  } finally {
    bulkBusy.value = false;
  }
}

const order = useDragOrder(() => assets.value.map((asset) => asset.id), moveAsset);
async function moveAsset(id: string, beforeId: string | null): Promise<void> {
  if (bulkBusy.value) return;
  const ids = placeBefore(assets.value.map((asset) => asset.id), id, beforeId);
  bulkBusy.value = true;
  try {
    await library.reorderEntityMedia(mediaKind.value, props.entityId, ids);
  } finally {
    bulkBusy.value = false;
  }
}

// --- Entity image job indicator + regenerate -------------------------------

const jobs = computed(() => library.entityImageJobsFor(props.entityKind, props.entityId));
const latestJob = computed(() => jobs.value[0] ?? null);
const jobActive = computed(() => isGalleryJobActive(latestJob.value));
const submittingImage = computed(() => state.value.submittingImage);
const canGenerate = computed(() => !jobActive.value && !submittingImage.value);
const jobAlertColor = computed(() => {
  const job = latestJob.value;
  if (!job) return 'info';
  if (job.state === 'error') return 'error';
  if (job.state === 'done') return 'success';
  if (job.state === 'cancelled') return 'warning';
  return 'info';
});
const jobErrorText = computed(() => {
  const job = latestJob.value;
  if (!job || job.state !== 'error') return '';
  return galleryJobErrorText(job);
});

watch(
  () =>
    jobs.value.map((job) => ({ id: job.id, state: job.state })),
  (list) => {
    let shouldRefresh = false;
    const present = new Set<string>();
    for (const job of list) {
      present.add(job.id);
      const previous = seenJobStates.get(job.id);
      if (previous !== job.state) {
        if (jobsInitialized && job.state === 'done' && previous !== 'done') {
          shouldRefresh = true;
        }
        seenJobStates.set(job.id, job.state);
      }
    }
    for (const id of [...seenJobStates.keys()]) {
      if (!present.has(id)) seenJobStates.delete(id);
    }
    jobsInitialized = true;
    if (shouldRefresh) void reloadAssets();
  },
  { immediate: true },
);

// --- Picture dialog ----------------------------------------------------------

type PictureRequest = CardPicture & { prompt: string };

const pictureOpen = ref(false);
const pictureLoading = ref(false);
const pictureError = ref('');
const picture = ref<PictureRequest>({ prompt: '', width: 0, height: 0, mood: null });
/** What was asked for last, to start from when the user tries again. */
const lastPicture = ref<PictureRequest | null>(null);
const fromLast = ref(false);
watch(
  () => props.entityId,
  () => {
    lastPicture.value = null;
    pictureOpen.value = false;
  },
);

async function readCard(): Promise<void> {
  const id = props.entityId;
  const card = props.card();
  fromLast.value = false;
  pictureError.value = '';
  pictureLoading.value = true;
  const result = await library.picturePrompt(card);
  if (id !== props.entityId) return;
  pictureLoading.value = false;
  if ('error' in result) pictureError.value = result.error.message;
  else picture.value = { ...result.made, mood: card.character ? '' : null };
}

function openPicture(): void {
  if (!canGenerate.value) return;
  library.clearEntityMediaError(mediaKind.value, props.entityId);
  pictureOpen.value = true;
  if (!lastPicture.value) {
    void readCard();
    return;
  }
  picture.value = { ...lastPicture.value };
  fromLast.value = true;
}

const pictureOwner = computed(() => ({ entity_kind: props.entityKind, entity_id: props.entityId }));
async function generateImage({ withoutAvatars, ...request }: PictureRequest & { withoutAvatars: string[] }): Promise<void> {
  const { prompt, width, height, mood } = request;
  const tags = withExpressionTag([], mood ?? '');
  const sent = await library.submitEntityImage(props.entityKind, props.entityId, {
    mode: 'raw',
    prompt,
    width,
    height,
    ...(tags.length > 0 ? { tags } : {}),
    ...(withoutAvatars.length > 0 ? { without_avatars: withoutAvatars } : {}),
  });
  if (!sent) return;
  lastPicture.value = request;
  pictureOpen.value = false;
}

// --- Conflict / error retry -------------------------------------------------

async function handleReload(): Promise<void> {
  if (reloading.value) return;
  await reloadAssets();
}

function dismissError(): void {
  galleryDrafts.upload.clearError();
  library.clearEntityMediaError(mediaKind.value, props.entityId);
}
</script>

<template>
  <section
    v-if="entityId"
    data-entity-gallery
    :data-gallery-kind="entityKind"
    :data-gallery-entity-id="entityId"
    class="flex min-w-0 flex-col gap-4"
  >
    <header class="flex flex-wrap items-center gap-3">
      <EntityAvatar data-gallery-avatar :src="avatarUrl" :name="displayLabel || 'Entity'" class="size-14" />
      <div class="min-w-0 flex-1">
        <p data-gallery-entity-label class="min-w-0 truncate text-sm font-medium text-highlighted">
          {{ displayLabel }}
        </p>
        <p data-gallery-count class="text-xs text-muted">
          {{ assets.length }} {{ assets.length === 1 ? 'asset' : 'assets' }}
        </p>
      </div>
      <UButton
        data-gallery-generate
        label="Generate image"
        size="sm"
        color="neutral"
        variant="outline"
        :icon="icons.plus"
        :disabled="!canGenerate"
        @click="openPicture"
       class="touch-target touch-square"/>
    </header>

    <!-- Entity image job indicator -->
    <UAlert
      v-if="latestJob"
      data-gallery-job
      :data-gallery-job-state="latestJob.state"
      :color="jobAlertColor"
      variant="subtle"
      :title="`Entity image: ${galleryJobStateLabel(latestJob.state)}`"
      :description="jobErrorText"
      role="status"
    />

    <!-- Conflict / operation error (inline Reload, never toast-only) -->
    <UAlert
      v-if="conflict"
      data-gallery-conflict
      :data-gallery-conflict-action="conflict.action"
      color="warning"
      variant="subtle"
      :title="conflict.message"
      role="alert"
    >
      <template #actions>
        <UButton
          data-gallery-conflict-reload
          label="Reload"
          size="xs"
          color="neutral"
          variant="outline"
          :loading="reloading"
          :disabled="reloading"
          @click="handleReload"
         class="touch-target touch-square"/>
      </template>
    </UAlert>

    <UAlert
      v-if="stateError || uploadError"
      data-gallery-error
      color="error"
      variant="subtle"
      :title="galleryErrorTitle"
      role="alert"
    >
      <template #actions>
        <UButton
          data-gallery-error-retry
          label="Retry"
          size="xs"
          color="error"
          variant="outline"
          :loading="reloading"
          :disabled="reloading"
          @click="handleReload"
         class="touch-target touch-square"/>
        <UButton
          data-gallery-error-dismiss
          label="Dismiss"
          size="xs"
          color="neutral"
          variant="ghost"
          @click="dismissError"
         class="touch-target touch-square"/>
      </template>
    </UAlert>

    <!-- Upload -->
    <form
      data-gallery-upload
      class="flex min-w-0 flex-col gap-2 rounded-md border border-default p-3"
      novalidate
      @submit.prevent="submitUpload"
    >
      <h3 class="text-sm font-semibold text-highlighted">Upload images</h3>
      <UFileUpload
        data-gallery-upload-input
        class="w-full max-w-md"
        :model-value="uploadFiles"
        :accept="GALLERY_ACCEPT_ATTR"
        multiple
        :preview="false"
        variant="button"
        :label="`Choose images (${GALLERY_ACCEPTED_LABEL}, max 8 MiB each)`"
        :disabled="uploading"
        @update:model-value="onUploadFile"
        @reject="onUploadReject"
      />
      <p
        v-if="uploadRejected"
        data-gallery-upload-field-error="file"
        class="text-xs text-error"
        role="alert"
      >
        {{ uploadRejected }}
      </p>
      <p
        v-else-if="uploadFileError"
        data-gallery-upload-field-error="file"
        class="text-xs text-error"
        role="alert"
      >
        {{ uploadFileError }}
      </p>
      <p v-if="uploadSummary" data-gallery-upload-file class="text-xs text-muted">
        {{ uploadSummary }}
      </p>
      <div class="flex min-w-0 flex-wrap items-start gap-3">
        <FormField label="Tags" help="Up to 32." class="min-w-0 max-w-md flex-1 basis-64">
          <TagListInput
            data-gallery-upload-tags
            :model-value="uploadTags"
            aria-label="Upload tags"
            :disabled="uploading"
            @update:model-value="setUploadTags"
          />
          <p
            v-if="uploadTagError"
            data-gallery-upload-field-error="tags"
            class="text-xs text-error"
            role="alert"
          >
            {{ uploadTagError }}
          </p>
        </FormField>
        <FormField label="Note" help="Up to 500 characters." class="min-w-0 max-w-md flex-1 basis-64">
          <UTextarea
            data-gallery-upload-note
            :model-value="uploadNote"
            :rows="2"
            aria-label="Upload note"
            :disabled="uploading"
            class="w-full"
            @update:model-value="setUploadNote"
          />
          <p
            v-if="uploadNoteError"
            data-gallery-upload-field-error="note"
            class="text-xs text-error"
            role="alert"
          >
            {{ uploadNoteError }}
          </p>
        </FormField>
      </div>
      <TagSetPicker :tags="uploadTags" :disabled="uploading" @apply="setUploadTags" />
      <div class="flex flex-wrap items-center justify-end gap-2">
        <UButton
          data-gallery-upload-submit
          type="submit"
          label="Upload"
          size="sm"
          :loading="uploading"
          :disabled="!uploadCanSubmit"
         class="touch-target touch-square"/>
      </div>
    </form>

    <!-- Assets -->
    <div class="flex min-w-0 flex-col gap-2">
      <div class="flex items-center justify-between gap-2">
        <h3 class="text-sm font-semibold text-highlighted">Gallery assets</h3>
        <span
          v-if="state.loading && assets.length > 0"
          data-gallery-refreshing
          class="text-xs text-muted"
          aria-live="polite"
        >
          Refreshing...
        </span>
      </div>

      <div
        v-if="state.loading && assets.length === 0"
        data-gallery-loading
        aria-busy="true"
        aria-live="polite"
        class="flex flex-col gap-2"
      >
        <USkeleton class="h-20 w-full" />
        <USkeleton class="h-20 w-full" />
      </div>
      <p
        v-else-if="assets.length === 0 && !stateError"
        data-gallery-empty
        class="text-sm text-muted"
      >
        No gallery images yet. Upload a PNG, JPEG, WebP, or GIF image.
      </p>

      <GalleryTagBar
        v-if="selected.length > 0"
        :selected="selected.length"
        :total="assets.length"
        :busy="bulkBusy"
        :apply="applyBulkTags"
        @select-all="selected = assets.map((asset) => asset.id)"
        @clear="selected = []"
      />

      <UCard
        as="article"
        v-for="(asset, index) in assets"
        :key="asset.id"
        :data-gallery-asset="asset.id"
        :data-gallery-asset-id="asset.id"
        v-bind="order.item(asset.id)"
        class="min-w-0"
        :ui="{ body: 'flex min-w-0 flex-col gap-2 p-3 sm:flex-row' }"
      >
        <div
          v-if="thumbFailed(asset.id)"
          :data-gallery-asset-thumb-fallback="asset.id"
          role="img"
          :aria-label="thumbFallbackLabel(asset)"
          class="flex size-28 shrink-0 flex-col items-center justify-center gap-1 rounded-md border border-default bg-elevated p-2 text-center text-xs text-muted"
        >
          <UIcon :name="icons.alertCircle" class="size-5 shrink-0" aria-hidden="true" />
          <span>Image unavailable</span>
          <UButton
            :data-gallery-asset-thumb-retry="asset.id"
            label="Retry"
            :aria-label="`Retry picture ${index + 1}`"
            size="xs"
            color="neutral"
            variant="outline"
            @click="retryThumb(asset.id)"
           class="touch-target touch-square"/>
        </div>
        <button
          v-else
          type="button"
          :data-gallery-asset-open="asset.id"
          :aria-label="`View picture ${index + 1} at full size`"
          title="View at full size"
          class="size-28 shrink-0 cursor-zoom-in overflow-hidden rounded-md border border-default p-0 focus-visible:outline-2 focus-visible:outline-primary"
          @click="viewedId = asset.id"
        >
          <img
            :key="thumbKey(asset.id)"
            :data-gallery-asset-thumb="asset.id"
            :src="library.entityMediaBytesUrl(mediaKind, entityId, asset.id)"
            :alt="galleryAssetLabel(asset)"
            loading="lazy"
            class="size-full object-cover object-top"
            @error="onThumbError(asset.id)"
          />
        </button>
        <div class="flex min-w-0 flex-1 flex-col gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <DragGrip :order="order" :id="asset.id" :label="`picture ${index + 1}`" :disabled="bulkBusy" />
            <UCheckbox
              :data-gallery-asset-select="asset.id"
              :model-value="selected.includes(asset.id)"
              label="Select"
              :aria-label="`Select picture ${index + 1}`"
              @update:model-value="toggleSelected(asset.id)"
            />
            <UBadge :label="asset.mime.replace('image/', '').toUpperCase()" color="neutral" variant="subtle" size="sm" />
            <span
              data-gallery-asset-size
              :data-gallery-asset-revision="asset.revision"
              class="text-xs text-muted"
            >
              {{ formatGalleryBytes(asset.size_bytes) }}
            </span>
          </div>
          <div
            v-if="asset.tags.length > 0"
            data-gallery-asset-tags-display
            class="flex flex-wrap gap-1"
          >
            <UBadge
              v-for="tag in asset.tags"
              :key="tag"
              :label="tag"
              color="neutral"
              variant="outline"
              size="sm"
            />
            <UButton
              :data-gallery-asset-copy-tags="asset.id"
              :icon="copied === `tags:${asset.id}` ? icons.check : icons.copy"
              :aria-label="copied === `tags:${asset.id}` ? 'Tags copied' : 'Copy the tags'"
              :title="copied === `tags:${asset.id}` ? 'Tags copied' : 'Copy the tags'"
              size="xs"
              color="neutral"
              variant="ghost"
              square
              class="hit-target"
              @click="copyText(`tags:${asset.id}`, asset.tags.join(', '))"
            />
          </div>
          <div class="flex min-w-0 flex-wrap items-start gap-2">
            <FormField label="Id" help="Names this one picture in commands and stored values. It stays the same when the card is exported." class="min-w-0 max-w-48 flex-1 basis-40">
              <UInput
                :data-gallery-asset-short-id="asset.id"
                :model-value="assetValue(asset).shortId"
                :aria-label="`Id of picture ${index + 1}`"
                :disabled="activeAssetId !== null || deleting || assetSaving(asset)"
                class="w-full"
                @update:model-value="setAssetShortId(asset, $event)"
              >
                <template #trailing>
                  <UButton
                    :data-gallery-asset-copy-id="asset.id"
                    :icon="copied === `id:${asset.id}` ? icons.check : icons.copy"
                    :aria-label="copied === `id:${asset.id}` ? 'Id copied' : 'Copy the id'"
                    :title="copied === `id:${asset.id}` ? 'Id copied' : 'Copy the id'"
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    square
                    class="hit-target"
                    @click="copyText(`id:${asset.id}`, asset.short_id)"
                  />
                </template>
              </UInput>
              <p
                v-if="draftIdError(asset)"
                :data-gallery-asset-field-error="`id:${asset.id}`"
                class="text-xs text-error"
                role="alert"
              >
                {{ draftIdError(asset) }}
              </p>
            </FormField>
            <FormField label="Tags" help="Words to find the picture by. A card's rules can look for several at once." class="min-w-0 max-w-sm flex-1 basis-56">
              <TagListInput
                :data-gallery-asset-tags="asset.id"
                :model-value="assetValue(asset).tags"
                :aria-label="`Tags for picture ${index + 1}`"
                :disabled="activeAssetId !== null || deleting || assetSaving(asset)"
                @update:model-value="setAssetTags(asset, $event)"
              />
              <p
                v-if="draftTagError(asset)"
                :data-gallery-asset-field-error="`tags:${asset.id}`"
                class="text-xs text-error"
                role="alert"
              >
                {{ draftTagError(asset) }}
              </p>
            </FormField>
            <FormField label="Expression" help="The feeling this picture shows. Replies with that feeling use it." class="min-w-0 max-w-48 flex-1 basis-40">
              <UInput
                :data-gallery-asset-expression="asset.id"
                :model-value="expressionTag(assetValue(asset).tags)"
                placeholder="Such as joy"
                :aria-label="`Expression shown by picture ${index + 1}`"
                :disabled="activeAssetId !== null || deleting || assetSaving(asset)"
                class="w-full"
                @change="setAssetExpression(asset, $event)"
              />
            </FormField>
            <FormField label="Note" help="For yourself. Never sent to the AI." class="min-w-0 max-w-sm flex-1 basis-56">
              <UTextarea
                :data-gallery-asset-note="asset.id"
                :model-value="assetValue(asset).note"
                :rows="2"
                :aria-label="`Note for picture ${index + 1}`"
                :disabled="activeAssetId !== null || deleting || assetSaving(asset)"
                class="w-full"
                @update:model-value="setAssetNote(asset, $event)"
              />
              <p
                v-if="draftNoteError(asset)"
                :data-gallery-asset-field-error="`note:${asset.id}`"
                class="text-xs text-error"
                role="alert"
              >
                {{ draftNoteError(asset) }}
              </p>
            </FormField>
          </div>
          <p
            v-if="assetStale(asset)"
            :data-gallery-asset-stale="asset.id"
            class="text-xs text-warning"
            role="status"
          >
            This picture changed elsewhere since you opened it. Saving checks for conflicts first.
          </p>
          <UAlert
            v-if="assetConflict(asset)"
            :data-gallery-asset-conflict="asset.id"
            data-gallery-asset-conflict-action="update"
            color="warning"
            variant="subtle"
            :title="assetConflict(asset)?.message"
            role="alert"
          >
            <template #actions>
              <UButton
                :data-gallery-asset-conflict-reload="asset.id"
                label="Reload"
                size="xs"
                color="neutral"
                variant="outline"
                :loading="assetReloadingId === asset.id"
                :disabled="assetSaving(asset) || assetReloadingId !== null"
                @click="reloadAsset(asset)"
               class="touch-target touch-square"/>
              <UButton
                :data-gallery-asset-conflict-overwrite="asset.id"
                label="Overwrite"
                size="xs"
                color="warning"
                variant="outline"
                :loading="assetSaving(asset)"
                :disabled="assetSaving(asset) || activeAssetId !== null || deleting"
                @click="overwriteAsset(asset)"
               class="touch-target touch-square"/>
            </template>
          </UAlert>
          <UAlert
            v-if="assetError(asset)"
            :data-gallery-asset-error="asset.id"
            color="error"
            variant="subtle"
            :title="assetError(asset)"
            role="alert"
          >
            <template #actions>
              <UButton
                :data-gallery-asset-retry="asset.id"
                label="Retry"
                size="xs"
                color="error"
                variant="outline"
                :loading="assetSaving(asset)"
                :disabled="!assetCanSave(asset)"
                @click="saveAsset(asset)"
               class="touch-target touch-square"/>
            </template>
          </UAlert>
          <div class="flex flex-wrap items-center justify-end gap-2">
            <UButton
              :data-gallery-asset-save="asset.id"
              label="Save"
              size="sm"
              :loading="assetBusy(asset)"
              :disabled="!assetCanSave(asset)"
              @click="saveAsset(asset)"
             class="touch-target touch-square"/>
            <UButton
              v-if="index > 0"
              :data-gallery-asset-avatar="asset.id"
              label="Use as avatar"
              title="Moves it to the first place: the first picture stands for them in chats and lists"
              size="sm"
              color="neutral"
              variant="outline"
              :disabled="bulkBusy"
              class="touch-target"
              @click="moveAsset(asset.id, assets[0]?.id ?? null)"
            />
            <UBadge v-else data-gallery-asset-is-avatar label="Avatar" color="primary" variant="subtle" />
            <PublicLinkButton
              :kind="entityKind"
              :owner-id="entityId"
              :media-id="asset.id"
            />
            <UButton
              :data-gallery-asset-delete="asset.id"
              label="Delete"
              size="sm"
              color="error"
              variant="outline"
              :disabled="activeAssetId !== null || deleting || assetSaving(asset)"
              @click="requestDeleteAsset(asset)"
             class="touch-target touch-square"/>
          </div>
        </div>
      </UCard>
    </div>

    <ImageJobDialog
      v-model:open="pictureOpen"
      :prompt="picture.prompt"
      :card="picture"
      :owner="pictureOwner"
      :loading="pictureLoading"
      :busy="submittingImage"
      :error="pictureError || imageError?.message || null"
      @submit-card="generateImage"
    >
      <template #note>
        <p class="m-0 flex flex-wrap items-center gap-x-2 text-meta text-muted">
          <template v-if="fromLast">
            Your last prompt.
            <UButton
              data-gallery-prompt-from-card
              label="Start again from the card"
              size="xs"
              color="neutral"
              variant="link"
              class="touch-target p-0"
              @click="readCard"
            />
          </template>
          <template v-else>Made from the card as you see it now, saved or not. Sent exactly as written here.</template>
        </p>
      </template>
    </ImageJobDialog>

    <GalleryViewer v-model:shown-id="viewedId" :pictures="pictures" />

    <ConfirmDialog
      :open="deleteDialogOpen"
      title="Delete image"
      :message="deleteMessage"
      confirm-label="Delete"
      :busy="deleting"
      :error="deleteError"
      :confirm-disabled="deleteConfirmDisabled"
      :confirm-disabled-reason="deleteDisabledReason"
      destructive
      @update:open="onDeleteOpen"
      @confirm="confirmDelete"
      @cancel="cancelDelete"
    />
  </section>
</template>
