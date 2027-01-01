<script setup lang="ts">
// `media.inspector` self-dialog surface body: sole metadata/overrides editor
// for a chat image. Sections: metadata (prompt/negative/focus Save), anchor
// apply/detach, move before/after a row or image neighbor, delete single or
// variant group (confirm), and regenerate (variant action). Every write sends
// expected_revision CAS; mutations are disabled while the row is queued or
// generating or a write is in flight, with visible hints for each guard (not
// title-only). Errors come from chat.imageError; a 409 offers Reload, which
// awaits resync with a reloading indicator, keeps the dialog open with inline
// failure, adopts the server snapshot, and discards local drafts (clean
// watcher snapshots adopt server changes; dirty drafts hold and mark stale).
// Overlay Close comes from DialogContainer; window Close comes from the page
// frame. Bound
// to the media store in the root host or to the pinned popout context.
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import FormField from '@/components/container/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import MediaSurfaceFrame from './MediaSurfaceFrame.vue';
import PictureIdInput from './PictureIdInput.vue';
import TagListInput from '@/components/library/editors/TagListInput.vue';
import { cleanGalleryId, galleryIdError } from '@/components/library/gallery-helpers';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import { useMediaDialogFrame } from '@/composables/use-media-dialog-frame';
import { icons } from '@/design/icons';
import { useChatStore, useMediaStore } from '@/stores';
import type { ImageRow, UiError } from '@/stores';
import { formatUiErrorMeta, isConflictError, toUiError } from '@/stores/helpers';
import type { SurfaceContext } from '@/surfaces/types';
import type {
  ChatImageAnchorRequestStrict,
  ChatImageMoveRequestStrict,
  ChatImageUpdateRequestStrict,
} from '@/contracts/wire.generated';
import {
  ANCHOR_DETACHED_VALUE,
  anchorFromSelection,
  anchorLabel,
  anchorSelectionValue,
  buildAnchorOptions,
  buildMoveNeighborOptions,
  buildRegenerateOverrides,
  isImageActive,
  parseMoveNeighborValue,
  regenDraftFromImage,
  pictureSize,
  statusLabel,
  variantGroupSize,
  type AnchorOption,
  type RegenerateDraft,
  type RegenerateNumericField,
} from './media-helpers';

type DeleteMode = 'single' | 'group';
type WriteAction = 'metadata' | 'anchor' | 'move' | 'regenerate';

interface ImageSnapshot {
  id: string;
  revision: number;
  status: string;
  prompt: string;
  negative: string;
  focus: string;
  short_id: string;
  tags: string[];
  anchor_turn_id: string;
}

const props = defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();
const media = useMediaStore();
const uid = useId();

const resolvedChatId = computed<string>(() => props.context?.chatId ?? chat.activeChatId ?? '');
const storeTarget = computed(() => {
  const target = media.inspector;
  return target !== null && target.chatId === resolvedChatId.value ? target : null;
});
const storeManaged = computed(() => storeTarget.value !== null);
const { open, windowHost, closeSurface, onOpenChange } = useMediaDialogFrame({
  storeManaged,
  closeStoreDialog: () => media.closeInspector(),
});
const localId = ref(props.context?.extra?.image ?? '');
watch(
  () => props.context?.extra?.image,
  (id) => {
    if (id) localId.value = id;
  },
);
watch(
  () => storeTarget.value?.imageId,
  (id) => {
    if (id) localId.value = id;
  },
);
const imageId = computed(() => storeTarget.value?.imageId ?? localId.value ?? '');

const images = computed<ImageRow[]>(() => chat.images ?? []);
const turns = computed(() => chat.turns ?? []);
const image = computed<ImageRow | null>(
  () => images.value.find((entry) => entry.id === imageId.value) ?? null,
);

/** How the picture was made; what is unknown is left out. */
const facts = computed(() => {
  const made = image.value;
  if (!made) return '';
  const { width, height } = pictureSize(made);
  return [
    `Status: ${statusLabel(made.status)}`,
    width && height ? `${width} x ${height} px` : '',
    [made.provider, made.model].filter(Boolean).join(' '),
    made.seed ? `Seed ${made.seed}` : '',
    made.steps ? `Steps ${made.steps}` : '',
    made.cfg ? `CFG ${made.cfg}` : '',
  ]
    .filter(Boolean)
    .join(', ');
});

// --- Delete confirmation (single image vs variant group) --------------------------------

const deletion = useConfirmDelete<DeleteMode>({
  doneMessage: 'Image deleted',
  fallbackMessage: 'Failed to delete image',
  revision: () => image.value?.revision ?? 0,
  precondition: () => {
    const img = image.value;
    if (!img) return 'This image is no longer available.';
    if (isImageActive(img)) {
      return 'Image is still generating - delete is disabled until it finishes.';
    }
    return '';
  },
  run: async (mode, revision) => {
    const img = image.value;
    if (!img) {
      return { ok: false, error: 'This image is no longer available.' };
    }
    if (isImageActive(img)) {
      return {
        ok: false,
        error: 'Image is still generating - delete is disabled until it finishes.',
      };
    }
    if (mode === 'group') {
      const deleted = await chat.deleteImageGroup(img.id, revision);
      if (deleted === null) {
        const failure = chat.imageError;
        chat.clearImageError();
        return { ok: false, error: failure ?? 'Failed to delete variant group' };
      }
      return true;
    }
    const ok = await chat.deleteImage(img.id, revision);
    if (!ok) {
      const failure = chat.imageError;
      chat.clearImageError();
      return { ok: false, error: failure ?? 'Failed to delete image' };
    }
    return true;
  },
  onSuccess: () => {
    closeSurface();
  },
});
const {
  open: confirmOpen,
  payload: confirmMode,
  busy: deleteBusy,
  error: confirmError,
  confirmDisabled,
  disabledReason: confirmDisabledReason,
  request: requestDeleteOpen,
  cancel: closeConfirm,
  onOpen: onConfirmOpen,
  confirm: runDelete,
} = deletion;

// --- Write state / disabled reasons ------------------------------------------------------

const writing = ref<WriteAction | null>(null);
const writeBusy = computed(() => writing.value !== null || deleteBusy.value);
const imageActive = computed(() => (image.value ? isImageActive(image.value) : false));
const mutationsDisabled = computed(() => imageActive.value || writeBusy.value);
const disabledReason = computed(() => {
  if (imageActive.value) return 'Image is still generating - editing is disabled until it finishes.';
  if (writeBusy.value) return 'A change is being saved.';
  return '';
});

// --- Errors -------------------------------------------------------------------------------

const imageError = computed(() => chat.imageError ?? null);
const imageErrorMeta = computed(() => formatUiErrorMeta(imageError.value));
const errorIsConflict = computed(() => isConflictError(imageError.value));

const reloading = ref(false);
const reloadError = ref<UiError | null>(null);
const reloadErrorMeta = computed(() => formatUiErrorMeta(reloadError.value));

/**
 * Explicit server reload: awaits resync, keeps the inspector open with inline
 * failure, and adopts the server snapshot (Reload discards local drafts:
 * metadata, anchor selection, and regenerate overrides re-baseline to server
 * values and clear stale markers; Save is re-disabled when clean).
 */
async function reloadImage(): Promise<void> {
  if (reloading.value) return;
  const chatId = resolvedChatId.value;
  const targetImageId = imageId.value;
  if (!chatId) return;
  reloading.value = true;
  reloadError.value = null;
  chat.clearImageError();
  try {
    const read = await chat.resyncChat();
    if (resolvedChatId.value !== chatId || imageId.value !== targetImageId) return;
    if (!read) {
      reloadError.value = chat.lastMediaError ??
        chat.error ?? { message: 'Unable to reload image', code: 'error' };
      return;
    }
    reloadError.value = null;
    const img = image.value;
    if (img) {
      adoptMetadata(img);
      adoptAnchor(img.anchor_turn_id);
      adoptRegen(img);
      regenErrors.value = {};
      regenError.value = '';
      moveNeighbor.value = '';
      metaStale.value = false;
      regenStale.value = false;
    }
  } catch (err) {
    if (resolvedChatId.value === chatId && imageId.value === targetImageId) {
      reloadError.value = toUiError(err);
    }
  } finally {
    reloading.value = false;
  }
}

// --- Metadata draft (baseline adopts server echo; dirty drafts hold) ----------------------

type ImageMetadata = Pick<ImageRow, 'short_id' | 'tags' | 'prompt' | 'negative' | 'focus'>;
const metadataOf = (img: ImageMetadata): ImageMetadata => ({
  short_id: img.short_id, tags: [...img.tags], prompt: img.prompt, negative: img.negative, focus: img.focus,
});
const sameMetadata = (a: ImageMetadata, b: ImageMetadata): boolean => JSON.stringify(metadataOf(a)) === JSON.stringify(metadataOf(b));

const metaBaseline = ref<ImageMetadata>({ short_id: '', tags: [], prompt: '', negative: '', focus: '' });
const draft = ref<ImageMetadata>(metadataOf(metaBaseline.value));
const metaStale = ref(false);
const metaDirty = computed(() => !sameMetadata(draft.value, metaBaseline.value));
const idError = computed(() =>
  galleryIdError(draft.value.short_id, images.value.filter((other) => other.id !== imageId.value).map((other) => other.short_id)),
);

function adoptMetadata(img: ImageMetadata): void {
  metaBaseline.value = metadataOf(img);
  draft.value = metadataOf(img);
  metaStale.value = false;
}

const canSaveMetadata = computed(() => metaDirty.value && !idError.value && !mutationsDisabled.value);

async function saveMetadata(): Promise<void> {
  const img = image.value;
  if (!img || !canSaveMetadata.value) return;
  const body: ChatImageUpdateRequestStrict = {
    expected_revision: img.revision,
    ...metadataOf(draft.value),
    short_id: cleanGalleryId(draft.value.short_id),
  };
  writing.value = 'metadata';
  try {
    const updated = await chat.updateImage(img.id, body);
    if (updated) adoptMetadata(updated);
  } finally {
    if (writing.value === 'metadata') writing.value = null;
  }
}

// --- Anchor draft -------------------------------------------------------------------------

const selectedAnchor = ref(ANCHOR_DETACHED_VALUE);

function adoptAnchor(anchorId: string | null | undefined): void {
  selectedAnchor.value = anchorSelectionValue(anchorId);
}

const anchorItems = computed<AnchorOption[]>(() => {
  const items: AnchorOption[] = [
    { value: ANCHOR_DETACHED_VALUE, label: anchorLabel([], null, image.value?.removed) },
    ...buildAnchorOptions(turns.value),
  ];
  const current = image.value?.anchor_turn_id ?? '';
  if (current && !items.some((option) => option.value === current)) {
    items.push({ value: current, label: `${anchorLabel(turns.value, current)} (current)` });
  }
  return items;
});

const currentAnchorId = computed<string | null>(() => image.value?.anchor_turn_id || null);
const selectedAnchorId = computed<string | null>(() => anchorFromSelection(selectedAnchor.value));
const anchorChanged = computed(() => selectedAnchorId.value !== currentAnchorId.value);
const canApplyAnchor = computed(() => anchorChanged.value && !mutationsDisabled.value);
const canDetachAnchor = computed(() => currentAnchorId.value !== null && !mutationsDisabled.value);
const showAnchorUnchangedHint = computed(() => !mutationsDisabled.value && !anchorChanged.value);

function setSelectedAnchor(value: unknown): void {
  selectedAnchor.value =
    value === null || value === undefined ? ANCHOR_DETACHED_VALUE : String(value);
}

async function writeAnchor(anchorId: string | null, img: ImageRow): Promise<void> {
  const body: ChatImageAnchorRequestStrict = {
    expected_revision: img.revision,
    anchor_turn_id: anchorId,
  };
  writing.value = 'anchor';
  try {
    const updated = await chat.reanchorImage(img.id, body);
    if (updated) adoptAnchor(updated.anchor_turn_id ?? '');
  } finally {
    if (writing.value === 'anchor') writing.value = null;
  }
}

function applyAnchor(): void {
  const img = image.value;
  if (!img || !canApplyAnchor.value) return;
  void writeAnchor(selectedAnchorId.value, img);
}

function detachAnchor(): void {
  const img = image.value;
  if (!img || !canDetachAnchor.value) return;
  void writeAnchor(null, img);
}

// --- Move draft ---------------------------------------------------------------------------

const moveNeighbor = ref('');
const movePosition = ref('before');
const movePositionItems = [
  { label: 'Before', value: 'before' },
  { label: 'After', value: 'after' },
];

const neighborItems = computed<{ label: string; value: string }[]>(() => {
  const img = image.value;
  if (!img) return [];
  return buildMoveNeighborOptions(images.value, turns.value, img.id).map((option) => ({
    label: option.label,
    value: option.value,
  }));
});

const canMove = computed(
  () => Boolean(moveNeighbor.value) && image.value !== null && !mutationsDisabled.value,
);
const showMoveNeighborHint = computed(() => !mutationsDisabled.value && !moveNeighbor.value);

function setMoveNeighbor(value: unknown): void {
  moveNeighbor.value = value === null || value === undefined ? '' : String(value);
}
function setMovePosition(value: unknown): void {
  movePosition.value = String(value) === 'after' ? 'after' : 'before';
}

async function moveSelected(): Promise<void> {
  const img = image.value;
  if (!img || !canMove.value) return;
  const neighbor = parseMoveNeighborValue(moveNeighbor.value);
  if (!neighbor) return;
  const body: ChatImageMoveRequestStrict = {
    expected_revision: img.revision,
    ...(movePosition.value === 'before' ? { before: neighbor } : { after: neighbor }),
  };
  writing.value = 'move';
  try {
    const updated = await chat.moveImage(img.id, body);
    if (updated) moveNeighbor.value = '';
  } finally {
    if (writing.value === 'move') writing.value = null;
  }
}

// --- Delete (single vs variant group) -----------------------------------------------------

const groupSize = computed(() => (image.value ? variantGroupSize(images.value, image.value.id) : 0));
const showGroupDelete = computed(() => groupSize.value > 1);
const showSingleDelete = computed(() => {
  const img = image.value;
  if (!img) return false;
  return !(img.variant_of === '' && groupSize.value > 1);
});

const confirmTitle = computed(() => (confirmMode.value === 'group' ? 'Delete variant group' : 'Delete image'));
const confirmLabel = computed(() => (confirmMode.value === 'group' ? 'Delete group' : 'Delete image'));
const confirmMessage = computed(() => {
  const img = image.value;
  const mode = confirmMode.value;
  if (!img || !mode) return '';
  if (mode === 'group') {
    return `Delete all ${groupSize.value} variants of this picture? This cannot be undone.`;
  }
  return `Delete image ${img.id}? This cannot be undone.`;
});

function requestDelete(mode: DeleteMode): void {
  if (mutationsDisabled.value) return;
  requestDeleteOpen(mode);
}

// --- Regenerate draft ---------------------------------------------------------------------

const regenBaseline = ref({ prompt: '', negative: '', focus: '' });
const regenStale = ref(false);
const regenDraft = ref<RegenerateDraft>({
  prompt: '',
  negative: '',
  focus: '',
  width: '',
  height: '',
  seed: '',
  steps: '',
  cfg: '',
});
const regenErrors = ref<Partial<Record<RegenerateNumericField, string>>>({});
const regenError = ref('');

function adoptRegen(img: Pick<ImageRow, 'prompt' | 'negative' | 'focus'>): void {
  regenBaseline.value = { prompt: img.prompt, negative: img.negative, focus: img.focus };
  regenDraft.value = regenDraftFromImage(img);
  regenStale.value = false;
}

function isRegenMetadataDirty(): boolean {
  return (
    regenDraft.value.prompt !== regenBaseline.value.prompt ||
    regenDraft.value.negative !== regenBaseline.value.negative ||
    regenDraft.value.focus !== regenBaseline.value.focus
  );
}

function setRegenField(field: keyof RegenerateDraft, value: unknown): void {
  const next = value === null || value === undefined ? '' : String(value);
  if (regenDraft.value[field] === next) return;
  regenDraft.value = { ...regenDraft.value, [field]: next };
  if (field !== 'prompt' && field !== 'negative' && field !== 'focus') {
    const nextErrors = { ...regenErrors.value };
    delete nextErrors[field];
    regenErrors.value = nextErrors;
  }
  regenError.value = '';
}

const canRegenerate = computed(() => image.value !== null && !mutationsDisabled.value);

async function runRegenerate(inPlace: boolean): Promise<void> {
  const img = image.value;
  if (!img || !canRegenerate.value) return;
  regenError.value = '';
  const validation = buildRegenerateOverrides(regenDraft.value);
  regenErrors.value = validation.errors;
  if (!validation.ok) return;
  chat.clearImageError();
  writing.value = 'regenerate';
  try {
    const res = inPlace
      ? await chat.regenerateImage(img.id, validation.overrides, true)
      : await chat.regenerateImage(img.id, validation.overrides);
    if (!res.ok) {
      regenError.value = res.error?.message ?? res.reason ?? 'Regenerate failed';
    }
  } finally {
    if (writing.value === 'regenerate') writing.value = null;
  }
}

const replaceOpen = ref(false);

async function confirmReplace(): Promise<void> {
  replaceOpen.value = false;
  await runRegenerate(true);
}

// --- Image snapshot sync (adopt server echo when clean; dirty drafts hold) ----------------

watch(
  () => {
    const img = image.value;
    if (!img) return null;
    return {
      id: img.id,
      revision: img.revision,
      status: img.status,
      prompt: img.prompt,
      negative: img.negative,
      focus: img.focus,
      short_id: img.short_id,
      tags: img.tags,
      anchor_turn_id: img.anchor_turn_id ?? '',
    } as ImageSnapshot;
  },
  (next, prev) => {
    if (!next) return;
    if (!prev || prev.id !== next.id) {
      adoptMetadata(next);
      adoptAnchor(next.anchor_turn_id);
      adoptRegen(next);
      regenErrors.value = {};
      regenError.value = '';
      moveNeighbor.value = '';
      deletion.reset();
      return;
    }
    // Clean drafts adopt the server snapshot; dirty drafts keep local edits
    // and mark stale until an explicit Reload discards them or Save wins CAS.
    const metaWasDirty = metaDirty.value;
    const serverMetaChanged = !sameMetadata(next, metaBaseline.value);
    metaBaseline.value = metadataOf(next);
    if (!metaWasDirty) adoptMetadata(next);
    else if (serverMetaChanged) metaStale.value = true;
    if (metaWasDirty && !metaDirty.value) metaStale.value = false;

    if (prev.anchor_turn_id !== next.anchor_turn_id) adoptAnchor(next.anchor_turn_id);

    const regenWasDirty = isRegenMetadataDirty();
    const serverRegenChanged =
      next.prompt !== regenBaseline.value.prompt ||
      next.negative !== regenBaseline.value.negative ||
      next.focus !== regenBaseline.value.focus;
    regenBaseline.value = {
      prompt: next.prompt,
      negative: next.negative,
      focus: next.focus,
    };
    if (!regenWasDirty) {
      regenDraft.value = {
        ...regenDraft.value,
        prompt: next.prompt,
        negative: next.negative,
        focus: next.focus,
      };
      regenStale.value = false;
    } else if (serverRegenChanged) {
      regenStale.value = true;
    }
    if (regenWasDirty && !isRegenMetadataDirty()) regenStale.value = false;
  },
  { immediate: true },
);

watch(imageId, () => {
  chat.clearImageError();
  reloadError.value = null;
  regenError.value = '';
  regenErrors.value = {};
  moveNeighbor.value = '';
  deletion.reset();
});

// --- Lifecycle ----------------------------------------------------------------------------

onMounted(() => {
  chat.clearImageError();
});
onBeforeUnmount(() => {
  chat.clearImageError();
});
</script>

<template>
  <MediaSurfaceFrame
    title="Image inspector"
    wide
    :unsaved="metaDirty || isRegenMetadataDirty()"
    :window-host="windowHost"
    :open="open"
    @update:open="onOpenChange"
  >
    <template #default>
      <div data-media-inspector class="@container flex w-full min-w-0 max-w-5xl flex-col gap-4 p-3">
        <UAlert
          v-if="imageActive || writeBusy"
          data-inspector-disabled-hint
          color="warning"
          variant="subtle"
          :title="disabledReason"
          role="status"
        />

        <UAlert
          v-if="imageError && imageErrorMeta"
          data-inspector-error
          color="error"
          variant="subtle"
          :title="imageErrorMeta.message"
          :description="imageErrorMeta.meta || undefined"
          role="alert"
        >
          <template v-if="errorIsConflict" #actions>
            <UButton
              data-inspector-reload
              label="Reload"
              size="xs"
              color="neutral"
              variant="outline"
              :loading="reloading"
              :disabled="reloading"
              title="Reload discards local draft"
              @click="reloadImage"
            />
          </template>
        </UAlert>

        <UAlert
          v-if="reloadError && reloadErrorMeta"
          data-inspector-reload-error
          color="error"
          variant="subtle"
          :title="reloadErrorMeta.message"
          :description="reloadErrorMeta.meta || undefined"
          role="alert"
        />

        <p
          v-if="reloading"
          data-inspector-reloading
          class="text-meta text-muted"
          role="status"
        >
          Reloading image...
        </p>

        <div
          v-if="!resolvedChatId || !image"
          data-inspector-unavailable
          class="flex flex-col items-start gap-2"
        >
          <p class="text-sm text-muted">
            {{
              resolvedChatId
                ? 'This image is no longer available in the loaded chat.'
                : 'No chat is selected for this image.'
            }}
          </p>
        </div>

        <template v-else>
          <p class="text-meta text-muted">
            {{ facts }}
          </p>

          <div class="grid min-w-0 grid-cols-1 gap-x-6 gap-y-4 @2xl:grid-cols-2">
            <section class="flex min-w-0 flex-col gap-2" aria-labelledby="inspector-metadata-heading">
              <div class="flex flex-wrap items-center gap-2">
                <h3 id="inspector-metadata-heading" class="text-sm font-semibold text-highlighted">
                  Metadata
                </h3>
                <UBadge
                  v-if="metaDirty"
                  data-inspector-dirty
                  label="Unsaved changes"
                  color="warning"
                  variant="subtle"
                  size="sm"
                />
                <UBadge
                  v-if="metaDirty && metaStale"
                  data-inspector-stale
                  label="Server changed"
                  color="warning"
                  variant="subtle"
                  size="sm"
                />
                <span class="grow" />
                <UButton
                  data-inspector-server-reload
                  label="Reload"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  :loading="reloading"
                  :disabled="reloading"
                  title="Reload discards local draft"
                  @click="reloadImage"
                />
              </div>
              <p
                v-if="metaDirty && metaStale"
                data-inspector-stale-hint
                class="text-meta text-muted"
              >
                Server changed. Reload discards local draft.
              </p>
              <p
                v-else-if="regenStale"
                data-inspector-regen-stale
                class="text-meta text-muted"
              >
                Server changed. Reload discards local draft.
              </p>
              <div class="flex min-w-0 flex-wrap items-start gap-2">
                <FormField label="Id" help="Names this one picture in commands and stored values, after the word chat: chat, tavern-1." name="meta-id" class="min-w-0 max-w-48 flex-1 basis-40">
                  <PictureIdInput
                    v-model="draft.short_id"
                    data-inspector-short-id
                    :saved="image.short_id"
                    :error="idError"
                    :disabled="mutationsDisabled"
                    aria-label="Id"
                  />
                </FormField>
                <FormField label="Tags" help="Words to find the picture by. They go along when it is saved to a gallery." name="meta-tags" class="min-w-0 flex-1 basis-56">
                  <TagListInput v-model="draft.tags" data-inspector-tags aria-label="Tags" :disabled="mutationsDisabled" />
                </FormField>
              </div>
              <FormField label="Prompt" name="meta-prompt">
                <UTextarea
                  data-inspector-prompt
                  v-model="draft.prompt"
                  :rows="3"
                  :disabled="mutationsDisabled"
                  :title="mutationsDisabled ? disabledReason : undefined"
                  aria-label="Prompt"
                  class="w-full"
                />
              </FormField>
              <FormField label="Negative prompt" help="What the picture should not show. Not every model reads it." name="meta-negative">
                <UTextarea
                  data-inspector-negative
                  v-model="draft.negative"
                  :rows="2"
                  :disabled="mutationsDisabled"
                  :title="mutationsDisabled ? disabledReason : undefined"
                  aria-label="Negative prompt"
                  class="w-full"
                />
              </FormField>
              <FormField label="Focus" help="What the picture centres on." name="meta-focus">
                <UTextarea
                  data-inspector-focus
                  v-model="draft.focus"
                  :rows="2"
                  :disabled="mutationsDisabled"
                  :title="mutationsDisabled ? disabledReason : undefined"
                  aria-label="Focus"
                  class="w-full"
                />
              </FormField>
              <div class="flex justify-end">
                <UButton
                  data-inspector-metadata-save
                  label="Save metadata"
                  size="sm"
                  :loading="writing === 'metadata'"
                  :disabled="!canSaveMetadata"
                  :title="mutationsDisabled ? disabledReason : undefined"
                  @click="saveMetadata"
                />
              </div>
            </section>

            <section
              class="flex min-w-0 flex-col gap-2"
              aria-labelledby="inspector-regenerate-heading"
            >
              <h3 id="inspector-regenerate-heading" class="text-sm font-semibold text-highlighted">
                Regenerate
              </h3>
              <p class="text-xs text-muted">
                Numbers left empty come from the current settings.
              </p>
              <FormField label="Prompt" name="regen-prompt">
                <UTextarea
                  data-inspector-regenerate-prompt
                  :autofocus="storeTarget?.part === 'regenerate'"
                  :autofocus-delay="100"
                  :model-value="regenDraft.prompt"
                  :rows="2"
                  :disabled="mutationsDisabled"
                  :title="mutationsDisabled ? disabledReason : undefined"
                  aria-label="Regenerate prompt"
                  class="w-full"
                  @update:model-value="setRegenField('prompt', $event)"
                />
              </FormField>
              <FormField label="Negative prompt" help="What the picture should not show. Not every model reads it." name="regen-negative">
                <UTextarea
                  data-inspector-regenerate-negative
                  :model-value="regenDraft.negative"
                  :rows="2"
                  :disabled="mutationsDisabled"
                  :title="mutationsDisabled ? disabledReason : undefined"
                  aria-label="Regenerate negative prompt"
                  class="w-full"
                  @update:model-value="setRegenField('negative', $event)"
                />
              </FormField>
              <FormField label="Focus" help="What the picture centres on." name="regen-focus">
                <UTextarea
                  data-inspector-regenerate-focus
                  :model-value="regenDraft.focus"
                  :rows="2"
                  :disabled="mutationsDisabled"
                  :title="mutationsDisabled ? disabledReason : undefined"
                  aria-label="Regenerate focus"
                  class="w-full"
                  @update:model-value="setRegenField('focus', $event)"
                />
              </FormField>
              <div class="flex flex-wrap gap-3">
                <FormField label="Width" help="In pixels. The model may round it." name="regen-width" :error="regenErrors.width">
                  <UInput
                    data-inspector-regenerate-width
                    type="number"
                    min="1"
                    placeholder="As before"
                    :model-value="regenDraft.width"
                    :disabled="mutationsDisabled"
                    :title="mutationsDisabled ? disabledReason : undefined"
                    aria-label="Width override"
                    class="w-32"
                    @update:model-value="setRegenField('width', $event)"
                  />
                </FormField>
                <FormField label="Height" help="In pixels. The model may round it." name="regen-height" :error="regenErrors.height">
                  <UInput
                    data-inspector-regenerate-height
                    type="number"
                    min="1"
                    placeholder="As before"
                    :model-value="regenDraft.height"
                    :disabled="mutationsDisabled"
                    :title="mutationsDisabled ? disabledReason : undefined"
                    aria-label="Height override"
                    class="w-32"
                    @update:model-value="setRegenField('height', $event)"
                  />
                </FormField>
                <FormField label="Seed" help="The same seed and prompt give the same picture again. Empty picks one at random." name="regen-seed" :error="regenErrors.seed">
                  <UInput
                    data-inspector-regenerate-seed
                    type="number"
                    min="0"
                    placeholder="As before"
                    :model-value="regenDraft.seed"
                    :disabled="mutationsDisabled"
                    :title="mutationsDisabled ? disabledReason : undefined"
                    aria-label="Seed override"
                    class="w-32"
                    @update:model-value="setRegenField('seed', $event)"
                  />
                </FormField>
                <FormField label="Steps" help="More steps take longer and add detail, up to a point." name="regen-steps" :error="regenErrors.steps">
                  <UInput
                    data-inspector-regenerate-steps
                    type="number"
                    min="1"
                    placeholder="As before"
                    :model-value="regenDraft.steps"
                    :disabled="mutationsDisabled"
                    :title="mutationsDisabled ? disabledReason : undefined"
                    aria-label="Steps override"
                    class="w-32"
                    @update:model-value="setRegenField('steps', $event)"
                  />
                </FormField>
                <FormField label="CFG" help="How closely the picture follows the prompt. Higher is stricter and can look harsh." name="regen-cfg" :error="regenErrors.cfg">
                  <UInput
                    data-inspector-regenerate-cfg
                    type="number"
                    step="0.1"
                    placeholder="As before"
                    :model-value="regenDraft.cfg"
                    :disabled="mutationsDisabled"
                    :title="mutationsDisabled ? disabledReason : undefined"
                    aria-label="CFG override"
                    class="w-32"
                    @update:model-value="setRegenField('cfg', $event)"
                  />
                </FormField>
              </div>
              <UAlert
                v-if="regenError"
                data-inspector-regenerate-error
                color="error"
                variant="subtle"
                :title="regenError"
                role="alert"
              />
              <div class="flex flex-wrap justify-end gap-2">
                <UButton
                  data-inspector-regenerate
                  :icon="icons.rotateCcw"
                  label="Regenerate variant"
                  size="sm"
                  :loading="writing === 'regenerate'"
                  :disabled="!canRegenerate"
                  :title="mutationsDisabled ? disabledReason : undefined"
                  @click="runRegenerate(false)"
                />
                <UButton
                  data-inspector-replace
                  label="Replace picture"
                  size="sm"
                  color="neutral"
                  variant="outline"
                  :disabled="!canRegenerate || writing === 'regenerate'"
                  :title="mutationsDisabled ? disabledReason : undefined"
                  @click="replaceOpen = true"
                />
                <ConfirmDialog
                  :open="replaceOpen"
                  title="Replace picture"
                  message="A new picture takes this one's place. The old picture is lost once the new one is ready."
                  confirm-label="Replace"
                  destructive
                  @update:open="replaceOpen = $event"
                  @confirm="confirmReplace"
                  @cancel="replaceOpen = false"
                />
              </div>
            </section>

            <section class="flex min-w-0 flex-col gap-2" aria-labelledby="inspector-anchor-heading">
              <h3 id="inspector-anchor-heading" class="text-sm font-semibold text-highlighted">
                Anchor
              </h3>
              <p class="text-xs text-muted">
                Current anchor:
                <span data-inspector-anchor-current class="font-medium text-default">
                  {{ anchorLabel(turns, image.anchor_turn_id, image.removed) }}
                </span>
              </p>
              <div class="flex flex-wrap items-end gap-2">
                <FormField label="Belongs to turn" help="The turn the picture is shown with." name="anchor" class="min-w-0 flex-1">
                  <USelect
                    data-inspector-anchor-select
                    :items="anchorItems"
                    :model-value="selectedAnchor"
                    :disabled="mutationsDisabled"
                    :title="mutationsDisabled ? disabledReason : undefined"
                    aria-label="Turn anchor"
                    class="w-full"
                    @update:model-value="setSelectedAnchor"
                  />
                </FormField>
                <UButton
                  data-inspector-anchor-apply
                  label="Apply anchor"
                  size="sm"
                  :loading="writing === 'anchor'"
                  :disabled="!canApplyAnchor"
                  :title="mutationsDisabled ? disabledReason : !anchorChanged ? 'Anchor is unchanged' : undefined"
                  :aria-describedby="
                    showAnchorUnchangedHint ? `${uid}-anchor-hint` : undefined
                  "
                  @click="applyAnchor"
                />
                <UButton
                  data-inspector-anchor-detach
                  label="Detach"
                  size="sm"
                  color="neutral"
                  variant="outline"
                  :loading="writing === 'anchor'"
                  :disabled="!canDetachAnchor"
                  :title="mutationsDisabled ? disabledReason : undefined"
                  @click="detachAnchor"
                />
              </div>
              <p
                v-if="showAnchorUnchangedHint"
                :id="`${uid}-anchor-hint`"
                data-inspector-anchor-hint
                class="text-meta text-muted"
              >
                Anchor is unchanged.
              </p>
            </section>

            <section class="flex min-w-0 flex-col gap-2" aria-labelledby="inspector-move-heading">
              <h3 id="inspector-move-heading" class="text-sm font-semibold text-highlighted">Move</h3>
              <div class="flex flex-wrap items-end gap-2">
                <FormField label="Next to" help="The message or picture to move it to." name="move-neighbor" class="min-w-0 flex-1">
                  <USelect
                    data-inspector-move-neighbor
                    :items="neighborItems"
                    :model-value="moveNeighbor"
                    :disabled="mutationsDisabled"
                    :title="mutationsDisabled ? disabledReason : undefined"
                    placeholder="Choose a row or image"
                    aria-label="Move neighbor"
                    class="w-full"
                    @update:model-value="setMoveNeighbor"
                  />
                </FormField>
                <FormField label="Position" help="Before or after the one picked." name="move-position">
                  <USelect
                    data-inspector-move-position
                    :items="movePositionItems"
                    :model-value="movePosition"
                    :disabled="mutationsDisabled"
                    aria-label="Move position"
                    class="w-32"
                    @update:model-value="setMovePosition"
                  />
                </FormField>
                <UButton
                  data-inspector-move
                  label="Move"
                  size="sm"
                  :loading="writing === 'move'"
                  :disabled="!canMove"
                  :title="mutationsDisabled ? disabledReason : !moveNeighbor ? 'Choose a neighbor first' : undefined"
                  :aria-describedby="showMoveNeighborHint ? `${uid}-move-hint` : undefined"
                  @click="moveSelected"
                />
              </div>
              <p
                v-if="showMoveNeighborHint"
                :id="`${uid}-move-hint`"
                data-inspector-move-hint
                class="text-meta text-muted"
              >
                Choose a neighbor first.
              </p>
            </section>

          </div>

          <section class="flex min-w-0 flex-col gap-2 border-t border-default pt-3" aria-labelledby="inspector-delete-heading">
            <h3 id="inspector-delete-heading" class="text-sm font-semibold text-highlighted">
              Delete
            </h3>
            <div class="flex flex-wrap gap-2">
              <UButton
                v-if="showSingleDelete"
                data-inspector-delete
                label="Delete image"
                size="sm"
                color="error"
                variant="subtle"
                :disabled="mutationsDisabled"
                :title="mutationsDisabled ? disabledReason : undefined"
                @click="requestDelete('single')"
              />
              <UButton
                v-if="showGroupDelete"
                data-inspector-delete-group
                :label="`Delete group (${groupSize})`"
                size="sm"
                color="error"
                variant="subtle"
                :disabled="mutationsDisabled"
                :title="mutationsDisabled ? disabledReason : undefined"
                @click="requestDelete('group')"
              />
            </div>
            <p v-if="!showSingleDelete" class="text-meta text-muted">
              This image is the root of a variant group; delete the whole group instead.
            </p>
          </section>

        </template>
      </div>
    </template>
  </MediaSurfaceFrame>

  <ConfirmDialog
    :open="confirmOpen"
    :title="confirmTitle"
    :message="confirmMessage"
    :confirm-label="confirmLabel"
    destructive
    :busy="deleteBusy"
    :error="confirmError"
    :confirm-disabled="confirmDisabled"
    :confirm-disabled-reason="confirmDisabledReason"
    @update:open="onConfirmOpen"
    @confirm="runDelete"
    @cancel="closeConfirm"
  />
</template>
