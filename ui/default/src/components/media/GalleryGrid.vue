<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import {
  Button,
  Dialog,
  FileUpload,
  InputText,
  Message,
  ProgressSpinner,
  Skeleton,
  Tag,
  Textarea,
  useConfirm,
  useToast,
} from 'openvue';
import { useMediaStore, type GalleryAsset } from '@/stores';
import type { GalleryKind } from '@/stores';
import type { SurfaceContext } from '@/surfaces';

// Entity gallery grid (characters/universes) over the media store: list,
// upload (FileUpload choose event -> metadata upload), edit tags/note
// Dialog, delete confirm, and Imagine generation (characters only).

type GalleryKindInput = GalleryKind | 'universe' | 'character';

const props = defineProps<{
  kind?: GalleryKindInput;
  entityId?: string;
  context?: SurfaceContext;
}>();

const media = useMediaStore();
const confirm = useConfirm();
const toast = useToast();

const normalizedKind = computed<GalleryKind>(() => {
  const raw =
    props.kind ??
    (props.context?.entityKind === 'universe'
      ? 'universe'
      : props.context?.entityKind === 'character'
        ? 'character'
        : undefined);
  if (raw === 'universe' || raw === 'universes') return 'universes';
  if (raw === 'character' || raw === 'characters') return 'characters';
  return 'universes';
});

const resolvedEntityId = computed(() => props.entityId ?? props.context?.entityId ?? '');

const assets = computed<GalleryAsset[]>(() => {
  if (media.gallery.entityId !== resolvedEntityId.value) return [];
  if (media.gallery.kind !== normalizedKind.value) return [];
  return media.gallery.assets;
});

const failedImages = reactive(new Set<string>());

async function reload(): Promise<void> {
  const id = resolvedEntityId.value;
  if (!id) return;
  failedImages.clear();
  await media.loadGallery(normalizedKind.value, id);
}

watch(
  [normalizedKind, resolvedEntityId],
  () => {
    void reload();
  },
  { immediate: true },
);

function assetUrl(asset: GalleryAsset): string | null {
  return media.galleryAssetUrl(asset, normalizedKind.value, resolvedEntityId.value);
}

function assetLabel(asset: GalleryAsset): string {
  return asset.id;
}

function onImgError(assetId: string): void {
  failedImages.add(assetId);
}

// --- Upload -----------------------------------------------------------------

async function uploadFirstFile(file: File): Promise<void> {
  const id = resolvedEntityId.value;
  if (!id) return;
  const asset = await media.upload(normalizedKind.value, id, {
    file,
    filename: file.name,
    mime: file.type || undefined,
  });
  if (asset) {
    toast.add({
      severity: 'success',
      summary: 'Image uploaded',
      detail: assetLabel(asset),
      life: 2500,
      group: 'gallery',
    });
  }
}

function onFileSelect(event: { files?: unknown }): void {
  const files = Array.isArray(event.files) ? (event.files as File[]) : [];
  const first = files[0];
  if (!first) return;
  void uploadFirstFile(first);
}

// --- Edit dialog ------------------------------------------------------------

const editOpen = ref(false);
const editingId = ref<string | null>(null);
const editingRevision = ref<number | null>(null);
const editTags = ref('');
const editNote = ref('');
const editSaving = ref(false);
const editError = ref<string | null>(null);

function setEditTags(value: string | null | undefined): void {
  editTags.value = value ?? '';
}
function setEditNote(value: string | null | undefined): void {
  editNote.value = value ?? '';
}
function setGenPrompt(value: string | null | undefined): void {
  genPrompt.value = value ?? '';
}
function setGenNegative(value: string | null | undefined): void {
  genNegative.value = value ?? '';
}
function setGenFocus(value: string | null | undefined): void {
  genFocus.value = value ?? '';
}

function openEdit(asset: GalleryAsset): void {
  editingId.value = asset.id;
  editingRevision.value = asset.revision;
  editTags.value = (asset.tags ?? []).join(', ');
  editNote.value = asset.note ?? '';
  editError.value = null;
  editOpen.value = true;
}

function parseTags(text: string): string[] {
  return text
    .split(',')
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0);
}

async function saveEdit(): Promise<void> {
  const id = editingId.value;
  if (!id || editSaving.value) return;
  editSaving.value = true;
  editError.value = null;
  try {
    const asset = await media.updateAsset(id, {
      tags: parseTags(editTags.value),
      note: editNote.value.trim(),
      expected_revision: editingRevision.value ?? undefined,
    });
    if (!asset) {
      editError.value = media.gallery.error?.message ?? 'Failed to save image settings';
      return;
    }
    editOpen.value = false;
    toast.add({
      severity: 'success',
      summary: 'Image updated',
      detail: assetLabel(asset),
      life: 2200,
      group: 'gallery',
    });
  } finally {
    editSaving.value = false;
  }
}

function onEditVisible(visible: boolean): void {
  if (!visible) editOpen.value = false;
}

// --- Delete -----------------------------------------------------------------

function remove(asset: GalleryAsset): void {
  const label = assetLabel(asset);
  confirm.require({
    header: 'Delete gallery image',
    message: `Delete "${label}" (${asset.id}) from this gallery? This cannot be undone.`,
    acceptLabel: 'Delete',
    rejectLabel: 'Cancel',
    accept: () => {
      void (async () => {
        const ok = await media.deleteAsset(asset.id, asset.revision);
        if (ok) {
          toast.add({
            severity: 'success',
            summary: 'Image deleted',
            detail: label,
            life: 2200,
            group: 'gallery',
          });
        }
      })();
    },
  });
}

// --- Generate (Imagine) -----------------------------------------------------

const genOpen = ref(false);
const genPrompt = ref('');
const genNegative = ref('');
const genFocus = ref('');
const genSaving = ref(false);
const genError = ref<string | null>(null);

function openGenerate(): void {
  genError.value = null;
  genOpen.value = true;
}

function onGenVisible(visible: boolean): void {
  if (!visible) genOpen.value = false;
}

async function submitGenerate(): Promise<void> {
  const id = resolvedEntityId.value;
  if (!id || genSaving.value) return;
  genSaving.value = true;
  genError.value = null;
  try {
    const result = await media.generate(normalizedKind.value, id, {
      prompt: genPrompt.value.trim() || undefined,
      negative: genNegative.value.trim() || undefined,
      focus: genFocus.value.trim() || undefined,
    });
    if (!result.ok) {
      genError.value = result.error?.message ?? result.reason ?? 'Generate failed';
      return;
    }
    genOpen.value = false;
    toast.add({
      severity: 'info',
      summary: 'Gallery image job queued',
      detail: id,
      life: 2500,
      group: 'gallery',
    });
  } finally {
    genSaving.value = false;
  }
}
</script>

<template>
  <section class="gallery-grid u-col u-gap-3" aria-label="Entity gallery">
    <header class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap; justify-content: space-between">
      <div class="u-flex u-gap-2" style="align-items: center; min-width: 0">
        <strong class="u-truncate" style="font-size: 0.9rem">Gallery</strong>
        <span class="u-muted" style="font-size: 0.78rem">
          {{ assets.length }} image{{ assets.length === 1 ? '' : 's' }}
        </span>
        <ProgressSpinner
          v-if="media.gallery.busy"
          style="width: 1.1rem; height: 1.1rem"
          stroke-width="3"
        />
      </div>
      <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
        <FileUpload
          mode="basic"
          choose-label="Upload image"
          accept="image/png,image/jpeg,image/webp,image/gif"
          :multiple="false"
          :auto="false"
          custom-upload
          :show-upload-button="false"
          :disabled="!resolvedEntityId || media.gallery.busy"
          @select="onFileSelect"
        />
        <Button
          v-if="normalizedKind === 'characters'"
          label="Imagine"
          size="small"
          severity="secondary"
          :disabled="!resolvedEntityId"
          @click="openGenerate"
        />
        <Button
          label="Refresh"
          size="small"
          text
          :loading="media.gallery.loading"
          :disabled="!resolvedEntityId"
          @click="reload"
        />
      </div>
    </header>

    <Message v-if="!resolvedEntityId" severity="info" :closable="false">
      Select an entity to manage its gallery.
    </Message>

    <template v-else>
      <Message v-if="media.gallery.error" severity="error" :closable="false">
        <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
          <span>{{ media.gallery.error.message }}</span>
          <Button label="Retry" size="small" text @click="reload" />
        </div>
      </Message>

      <div v-if="media.gallery.loading && assets.length === 0" class="gallery-grid-tiles">
        <Skeleton v-for="n in 4" :key="n" width="100%" height="8rem" border-radius="8px" />
      </div>

      <div v-else-if="assets.length === 0" class="u-muted gallery-grid-empty">
        No gallery images yet. Upload one{{
          normalizedKind === 'characters' ? ' or use Imagine to generate one' : ''
        }}.
      </div>

      <div v-else class="gallery-grid-tiles">
        <article
          v-for="asset in assets"
          :key="asset.id"
          class="gallery-tile u-col u-gap-1"
        >
          <div class="gallery-tile-frame">
            <img
              v-if="assetUrl(asset) && !failedImages.has(asset.id)"
              :src="assetUrl(asset) ?? undefined"
              :alt="assetLabel(asset)"
              loading="lazy"
              @error="onImgError(asset.id)"
            />
            <span v-else class="u-muted gallery-tile-fallback">{{ assetLabel(asset) }}</span>
          </div>
          <div class="u-flex u-gap-1" style="align-items: center; justify-content: space-between">
            <span class="u-truncate" style="font-size: 0.8rem">{{ assetLabel(asset) }}</span>
            <span class="u-muted" style="font-size: 0.7rem">{{ asset.mime }}</span>
          </div>
          <div v-if="asset.tags && asset.tags.length > 0" class="u-flex u-gap-1" style="flex-wrap: wrap">
            <Tag v-for="tag in asset.tags" :key="tag" :value="tag" severity="secondary" />
          </div>
          <p v-if="asset.note" class="u-muted" style="font-size: 0.75rem; margin: 0">
            {{ asset.note }}
          </p>
          <div class="u-flex u-gap-1" style="flex-wrap: wrap; align-items: center">
            <Button label="Edit" size="small" text :aria-label="`Edit ${assetLabel(asset)}`" @click="openEdit(asset)" />
            <Button label="Delete" size="small" text severity="danger" :aria-label="`Delete ${assetLabel(asset)}`" @click="remove(asset)" />
          </div>
        </article>
      </div>
    </template>

    <p class="u-muted" style="font-size: 0.72rem; margin: 0">
      Gallery images are stored as asset metadata; uploads send the file bytes to the gallery API.
    </p>

    <Dialog
      :visible="editOpen"
      header="Edit gallery image"
      :modal="true"
      :dismissable-mask="false"
      :draggable="false"
      :style="{ width: 'min(28rem, 95vw)' }"
      @update:visible="onEditVisible"
    >
      <div class="u-col u-gap-2">
        <label class="gallery-label" for="gallery-edit-tags">Tags (comma separated)</label>
        <InputText
          id="gallery-edit-tags"
          :model-value="editTags"
          aria-label="Image tags"
          fluid
          @update:model-value="setEditTags"
        />
        <label class="gallery-label" for="gallery-edit-note">Note</label>
        <Textarea
          id="gallery-edit-note"
          :model-value="editNote"
          aria-label="Image note"
          :auto-resize="true"
          rows="2"
          fluid
          @update:model-value="setEditNote"
        />
        <Message v-if="editError" severity="error" :closable="false">{{ editError }}</Message>
        <div class="u-flex u-gap-2" style="justify-content: flex-end">
          <Button label="Cancel" size="small" text @click="editOpen = false" />
          <Button label="Save" size="small" :loading="editSaving" @click="saveEdit" />
        </div>
      </div>
    </Dialog>

    <Dialog
      :visible="genOpen"
      header="Generate gallery image"
      :modal="true"
      :dismissable-mask="false"
      :draggable="false"
      :style="{ width: 'min(28rem, 95vw)' }"
      @update:visible="onGenVisible"
    >
      <div class="u-col u-gap-2">
        <label class="gallery-label" for="gallery-gen-prompt">Prompt</label>
        <Textarea
          id="gallery-gen-prompt"
          :model-value="genPrompt"
          aria-label="Generation prompt"
          :auto-resize="true"
          rows="2"
          fluid
          @update:model-value="setGenPrompt"
        />
        <label class="gallery-label" for="gallery-gen-negative">Negative prompt</label>
        <InputText
          id="gallery-gen-negative"
          :model-value="genNegative"
          aria-label="Negative prompt"
          fluid
          @update:model-value="setGenNegative"
        />
        <label class="gallery-label" for="gallery-gen-focus">Focus</label>
        <InputText
          id="gallery-gen-focus"
          :model-value="genFocus"
          aria-label="Generation focus"
          fluid
          @update:model-value="setGenFocus"
        />
        <Message v-if="genError" severity="error" :closable="false">{{ genError }}</Message>
        <div class="u-flex u-gap-2" style="justify-content: flex-end">
          <Button label="Cancel" size="small" text @click="genOpen = false" />
          <Button label="Generate" size="small" :loading="genSaving" @click="submitGenerate" />
        </div>
      </div>
    </Dialog>
  </section>
</template>

<style scoped>
.gallery-grid {
  min-width: 0;
}
.gallery-grid-empty {
  padding: 0.75rem 0.25rem;
  font-size: 0.85rem;
}
.gallery-grid-tiles {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(10rem, 1fr));
  gap: 0.65rem;
  min-width: 0;
}
.gallery-tile {
  padding: 0.5rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  border-radius: 8px;
  min-width: 0;
}
.gallery-tile-frame {
  position: relative;
  width: 100%;
  aspect-ratio: 1 / 1;
  overflow: hidden;
  border-radius: 6px;
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.1));
  display: flex;
  align-items: center;
  justify-content: center;
}
.gallery-tile-frame img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.gallery-tile-fallback {
  font-size: 0.75rem;
  padding: 0.35rem;
  text-align: center;
  overflow-wrap: anywhere;
}
.gallery-label {
  font-size: 0.78rem;
  font-weight: 600;
}
</style>
