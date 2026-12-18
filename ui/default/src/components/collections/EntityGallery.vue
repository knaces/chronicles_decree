<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import {
  Button,
  Dialog,
  Fieldset,
  FileUpload,
  InputText,
  Message,
  Skeleton,
  Tag,
  Textarea,
} from 'openvue';
import { useMediaStore } from '@/stores';
import type { GalleryAsset, GalleryKind } from '@/stores';
import {
  formatByteSize,
  formatTagList,
  parseTagList,
} from './collection-helpers';

// Entity gallery section (universes / characters) over the real media store:
// lists EntityMediaAssetResponse assets (`{id, mime, tags, note, size_bytes,
// revision, ...}`), uploads files, edits tags/note with expected_revision,
// deletes with confirm, and queues an image.generate job on the entity's
// owner actions route. Previews use galleryAssetUrl and fall back to a
// placeholder on load error.

const props = defineProps<{
  kind: GalleryKind;
  entityId: string | null;
}>();

const media = useMediaStore();

const pendingFile = ref<File | null>(null);
const uploadTagsText = ref('');
const uploadNote = ref('');
const uploadError = ref<string | null>(null);
const actionMessage = ref('');
const generating = ref(false);
const generatePrompt = ref('');
const editingId = ref<string | null>(null);
const editTags = ref('');
const editNote = ref('');
const deleteTarget = ref<GalleryAsset | null>(null);
const previewFailed = ref<Record<string, boolean>>({});

const active = computed(
  () => media.gallery.kind === props.kind && media.gallery.entityId === props.entityId,
);
const assets = computed<GalleryAsset[]>(() => (active.value ? media.gallery.assets : []));
const loading = computed(() => active.value && media.gallery.loading);
const busy = computed(() => active.value && media.gallery.busy);
const title = computed(() => (props.kind === 'universes' ? 'Universe gallery' : 'Character gallery'));
const canGenerate = computed(
  () => props.kind === 'characters' || props.kind === 'universes',
);
const displayError = computed<string | null>(() => {
  if (uploadError.value) return uploadError.value;
  if (active.value && media.gallery.error) return media.gallery.error.message;
  return null;
});
const pendingFileLabel = computed(() =>
  pendingFile.value ? `${pendingFile.value.name} (${pendingFile.value.type || 'unknown type'})` : '',
);

function assetUrl(asset: GalleryAsset): string | null {
  if (!props.entityId) return null;
  return media.galleryAssetUrl(asset, props.kind, props.entityId);
}

async function reload(): Promise<void> {
  if (!props.entityId) return;
  uploadError.value = null;
  previewFailed.value = {};
  await media.loadGallery(props.kind, props.entityId);
}

function onPreviewError(assetId: string): void {
  previewFailed.value = { ...previewFailed.value, [assetId]: true };
}

function onFileSelect(event: { files?: unknown }): void {
  const files = Array.isArray(event.files) ? (event.files as File[]) : [];
  pendingFile.value = files[0] ?? null;
  uploadError.value = null;
}

async function uploadFile(): Promise<void> {
  if (!props.entityId) return;
  uploadError.value = null;
  actionMessage.value = '';
  const file = pendingFile.value;
  if (!file) {
    uploadError.value = 'Choose an image file to upload first.';
    return;
  }
  const asset = await media.upload(props.kind, props.entityId, {
    file,
    filename: file.name,
    mime: file.type || undefined,
    tags: parseTagList(uploadTagsText.value),
    note: uploadNote.value.trim(),
  });
  if (!asset) {
    uploadError.value = media.gallery.error?.message ?? 'Upload failed';
    return;
  }
  pendingFile.value = null;
  uploadTagsText.value = '';
  uploadNote.value = '';
  actionMessage.value = `Uploaded asset ${asset.id} (${formatByteSize(asset.size_bytes)})`;
}

function startEdit(asset: GalleryAsset): void {
  editingId.value = asset.id;
  editTags.value = formatTagList(asset.tags);
  editNote.value = asset.note ?? '';
  uploadError.value = null;
}

async function saveEdit(asset: GalleryAsset): Promise<void> {
  uploadError.value = null;
  const updated = await media.updateAsset(asset.id, {
    tags: parseTagList(editTags.value),
    note: editNote.value,
    expected_revision: asset.revision,
  });
  if (!updated) {
    uploadError.value = media.gallery.error?.message ?? 'Could not update asset';
    return;
  }
  editingId.value = null;
  actionMessage.value = 'Asset metadata updated';
}

async function confirmDelete(): Promise<void> {
  const target = deleteTarget.value;
  if (!target) return;
  deleteTarget.value = null;
  uploadError.value = null;
  const ok = await media.deleteAsset(target.id, target.revision);
  if (!ok) {
    uploadError.value = media.gallery.error?.message ?? 'Could not delete asset';
    return;
  }
  if (editingId.value === target.id) editingId.value = null;
  actionMessage.value = `Deleted asset ${target.id}`;
}

async function generate(): Promise<void> {
  if (!props.entityId || generating.value || !canGenerate.value) return;
  generating.value = true;
  uploadError.value = null;
  actionMessage.value = '';
  const result = await media.generate(props.kind, props.entityId, {
    prompt: generatePrompt.value.trim() || undefined,
  });
  generating.value = false;
  if (!result.ok) {
    uploadError.value = result.error?.message ?? media.gallery.error?.message ?? 'Generation failed';
    return;
  }
  generatePrompt.value = '';
  actionMessage.value = 'Image generation queued.';
}

onMounted(() => {
  void reload();
});

watch(
  () => [props.kind, props.entityId] as const,
  () => {
    editingId.value = null;
    deleteTarget.value = null;
    pendingFile.value = null;
    uploadError.value = null;
    actionMessage.value = '';
    previewFailed.value = {};
    void reload();
  },
);
</script>

<template>
  <Fieldset :legend="title">
    <div class="u-col u-gap-3">
      <Message v-if="!entityId" severity="info" :closable="false">
        Save this entity first to manage its gallery{{ canGenerate ? ' and generate images' : '' }}.
      </Message>

      <template v-else>
        <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
          <Button
            label="Refresh"
            size="small"
            severity="secondary"
            outlined
            :loading="loading"
            @click="reload"
          />
          <span class="u-muted" style="font-size: 0.85rem">
            {{ assets.length }} asset{{ assets.length === 1 ? '' : 's' }}
          </span>
        </div>

        <div
          v-if="loading && assets.length === 0"
          class="u-flex u-gap-2"
          aria-busy="true"
          aria-label="Loading gallery"
        >
          <Skeleton v-for="n in 3" :key="n" width="7rem" height="7rem" border-radius="6px" />
        </div>

        <p v-else-if="assets.length === 0" class="u-muted" style="margin: 0">
          No gallery assets yet. Upload an image file below{{ canGenerate ? ' or generate one' : '' }}.
        </p>

        <ul v-else class="gallery-grid">
          <li v-for="asset in assets" :key="asset.id" class="gallery-card u-col u-gap-1">
            <div
              class="u-flex"
              style="height: 7rem; align-items: center; justify-content: center; overflow: hidden; background: var(--p-content-hover-background, rgba(127, 127, 127, 0.08)); border-radius: 6px"
            >
              <img
                v-if="assetUrl(asset) && !previewFailed[asset.id]"
                :src="assetUrl(asset) ?? undefined"
                :alt="`Gallery asset ${asset.id}`"
                loading="lazy"
                style="max-width: 100%; max-height: 100%; object-fit: contain"
                @error="onPreviewError(asset.id)"
              />
              <span v-else class="u-muted" style="font-size: 0.8rem">
                {{ previewFailed[asset.id] ? 'Preview unavailable' : 'No preview' }}
              </span>
            </div>
            <div class="u-col u-gap-1" style="min-width: 0">
              <strong class="u-truncate" style="font-size: 0.82rem">{{ asset.id }}</strong>
              <span class="u-muted" style="font-size: 0.78rem">
                {{ asset.mime || 'unknown mime' }}
                <template v-if="asset.size_bytes > 0"> - {{ formatByteSize(asset.size_bytes) }}</template>
              </span>
            </div>
            <div v-if="(asset.tags ?? []).length > 0" class="u-flex u-gap-1" style="flex-wrap: wrap">
              <Tag v-for="tag in asset.tags" :key="tag" :value="tag" severity="secondary" />
            </div>
            <small v-if="asset.note" class="u-muted">{{ asset.note }}</small>

            <div v-if="editingId === asset.id" class="u-col u-gap-1">
              <label :for="`gallery-tags-${asset.id}`" style="font-size: 0.8rem">Tags (comma separated)</label>
              <InputText :id="`gallery-tags-${asset.id}`" v-model="editTags" size="small" />
              <label :for="`gallery-note-${asset.id}`" style="font-size: 0.8rem">Note</label>
              <InputText :id="`gallery-note-${asset.id}`" v-model="editNote" size="small" />
              <div class="u-flex u-gap-1">
                <Button
                  label="Save"
                  size="small"
                  :loading="busy"
                  :disabled="busy"
                  @click="saveEdit(asset)"
                />
                <Button
                  label="Cancel"
                  size="small"
                  severity="secondary"
                  text
                  :disabled="busy"
                  @click="editingId = null"
                />
              </div>
            </div>
            <div v-else class="u-flex u-gap-1" style="flex-wrap: wrap">
              <Button label="Edit" size="small" severity="secondary" text :disabled="busy" @click="startEdit(asset)" />
              <Button
                label="Delete"
                size="small"
                severity="danger"
                text
                :disabled="busy"
                @click="deleteTarget = asset"
              />
            </div>
          </li>
        </ul>

        <Message v-if="displayError" severity="error" :closable="false" role="alert">
          {{ displayError }}
        </Message>
        <span v-if="actionMessage" role="status" aria-live="polite" class="u-muted">
          {{ actionMessage }}
        </span>

        <Fieldset legend="Upload image" :toggleable="true" :collapsed="true">
          <div class="u-col u-gap-2">
            <div class="u-col u-gap-1">
              <label :for="`gallery-file-${entityId}`">Image file (PNG, JPEG, WebP, GIF)</label>
              <FileUpload
                mode="basic"
                :input-id="`gallery-file-${entityId}`"
                choose-label="Choose image"
                accept="image/png,image/jpeg,image/webp,image/gif"
                :multiple="false"
                :auto="false"
                custom-upload
                :show-upload-button="false"
                :disabled="busy"
                @select="onFileSelect"
              />
              <small v-if="pendingFileLabel" class="u-muted">{{ pendingFileLabel }}</small>
            </div>
            <div class="u-flex u-gap-3" style="flex-wrap: wrap; align-items: flex-end">
              <div class="u-col u-gap-1" style="min-width: 10rem">
                <label :for="`gallery-upload-tags-${entityId}`">Tags</label>
                <InputText
                  :id="`gallery-upload-tags-${entityId}`"
                  v-model="uploadTagsText"
                  size="small"
                  placeholder="comma separated"
                />
              </div>
              <div class="u-col u-gap-1 u-grow" style="min-width: 10rem">
                <label :for="`gallery-upload-note-${entityId}`">Note</label>
                <InputText
                  :id="`gallery-upload-note-${entityId}`"
                  v-model="uploadNote"
                  size="small"
                />
              </div>
            </div>
            <div>
              <Button
                label="Upload image"
                size="small"
                :loading="busy"
                :disabled="busy || !pendingFile"
                @click="uploadFile"
              />
            </div>
          </div>
        </Fieldset>

        <div v-if="canGenerate" class="u-col u-gap-1">
          <label :for="`gallery-gen-${entityId}`">Generate image (Imagine)</label>
          <Textarea
            :id="`gallery-gen-${entityId}`"
            v-model="generatePrompt"
            :rows="2"
            placeholder="Optional prompt override; uses profile image style when empty"
          />
          <div>
            <Button
              label="Generate image"
              size="small"
              :loading="generating"
              :disabled="generating || busy"
              @click="generate"
            />
          </div>
        </div>
      </template>
    </div>

    <Dialog
      :visible="deleteTarget !== null"
      modal
      header="Delete gallery asset"
      :style="{ width: 'min(30rem, 92vw)' }"
      @update:visible="(value: boolean) => { if (!value) deleteTarget = null; }"
    >
      <p v-if="deleteTarget" style="margin: 0">
        Delete asset <strong>{{ deleteTarget.id }}</strong>
        ({{ deleteTarget.mime || 'unknown mime' }}, {{ formatByteSize(deleteTarget.size_bytes) }})
        from this gallery? This cannot be undone.
      </p>
      <template #footer>
        <div class="u-flex u-gap-2" style="justify-content: flex-end; flex-wrap: wrap">
          <Button label="Cancel" severity="secondary" text @click="deleteTarget = null" />
          <Button label="Delete asset" severity="danger" :loading="busy" @click="confirmDelete" />
        </div>
      </template>
    </Dialog>
  </Fieldset>
</template>

<style scoped>
.gallery-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(11rem, 100%), 1fr));
  gap: 0.75rem;
  list-style: none;
  margin: 0;
  padding: 0;
}
.gallery-card {
  min-width: 0;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  border-radius: 8px;
  padding: 0.5rem;
}
</style>
