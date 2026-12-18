<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Button, Dialog, InputText, Message, Tag, Textarea, useConfirm, useToast } from 'openvue';
import { useChatStore, useMediaStore } from '@/stores';
import type { ImageDraftPatch, ImageMoveNeighbors, ImageRow } from '@/stores';
import type { SurfaceContext } from '@/surfaces';
import { copyText, formatTimestamp } from './surface-utils';
import {
  imageStatusLabel,
  imageStatusSeverity,
  variantGroupFor,
} from '../media/media-helpers';

// Overlay image inspector (own Dialog bound to media.inspector). Prompt,
// negative, and focus feed both Save metadata (PUT image row with revision
// CAS) and Regenerate overrides; width/height/seed/steps/cfg feed Regenerate
// only. Anchor, move, delete, and group delete target the committed image row.

defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();
const media = useMediaStore();
const toast = useToast();
const confirm = useConfirm();

const image = computed(() => {
  const id = media.inspector.imageId;
  if (!id) return null;
  return chat.images.find((entry) => entry.id === id) ?? null;
});

const sortedImages = computed<ImageRow[]>(() =>
  [...chat.images].sort(
    (a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  ),
);

const imageIndex = computed(() => {
  const id = image.value?.id;
  if (!id) return -1;
  return sortedImages.value.findIndex((entry) => entry.id === id);
});

// Move one slot earlier/later in (position, id) order using image neighbors:
// place between the new predecessor/successor (midpoint) or before/after the
// edge neighbor when the slot is at the boundary.
const moveEarlierNeighbors = computed<ImageMoveNeighbors | null>(() => {
  const index = imageIndex.value;
  if (index <= 0) return null;
  const successor = sortedImages.value[index - 1];
  if (!successor) return null;
  const predecessor = sortedImages.value[index - 2];
  if (predecessor) {
    return {
      before: { kind: 'image', id: predecessor.id },
      after: { kind: 'image', id: successor.id },
    };
  }
  return { after: { kind: 'image', id: successor.id } };
});

const moveLaterNeighbors = computed<ImageMoveNeighbors | null>(() => {
  const index = imageIndex.value;
  const list = sortedImages.value;
  if (index < 0 || index >= list.length - 1) return null;
  const predecessor = list[index + 1];
  if (!predecessor) return null;
  const successor = list[index + 2];
  if (successor) {
    return {
      before: { kind: 'image', id: predecessor.id },
      after: { kind: 'image', id: successor.id },
    };
  }
  return { before: { kind: 'image', id: predecessor.id } };
});

const previewUrl = computed<string | null>(() => {
  const current = image.value;
  if (!current) return null;
  return media.imageUrl(current, media.inspector.chatId ?? chat.activeChatId);
});
const imgFailed = ref(false);
watch(
  () => `${media.inspector.imageId ?? ''}:${previewUrl.value ?? ''}`,
  () => {
    imgFailed.value = false;
  },
);

// Ensure a popout window has the inspector's chat loaded for image lookup/actions.
watch(
  () => media.inspector.open,
  (open) => {
    if (!open) return;
    const chatId = media.inspector.chatId;
    if (chatId && chat.activeChatId !== chatId && !chat.activeChatId) {
      void chat.openChat(chatId);
    }
  },
);

function onVisible(visible: boolean): void {
  if (!visible) media.closeInspector();
}

type StringField = 'prompt' | 'negative' | 'focus';
type NumberField = 'width' | 'height' | 'seed' | 'steps' | 'cfg';

function draftString(key: StringField): string {
  const value: ImageDraftPatch[StringField] = media.inspector.draft[key];
  if (typeof value === 'string') return value;
  return value === null || value === undefined ? '' : String(value);
}

function draftAnchor(): string {
  const value = media.inspector.draft.anchor_turn_id;
  return typeof value === 'string' ? value : '';
}

function draftNumber(key: NumberField): string {
  const value: ImageDraftPatch[NumberField] = media.inspector.draft[key];
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
}

function setStringField(key: StringField, value: string | null | undefined): void {
  media.setInspectorField(key, value ?? '');
}

function setAnchorField(value: string | null | undefined): void {
  const trimmed = (value ?? '').trim();
  media.setInspectorField('anchor_turn_id', trimmed.length > 0 ? trimmed : null);
}

function setNumberField(
  key: NumberField,
  value: string | null | undefined,
  integer = false,
): void {
  const raw = (value ?? '').trim();
  if (raw === '') {
    media.setInspectorField(key, null);
    return;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return;
  media.setInspectorField(key, integer ? Math.trunc(parsed) : parsed);
}

const busy = ref(false);
const saving = computed(() => busy.value || media.inspector.saving);
const activeRow = computed(() => {
  const status = image.value?.status;
  return status === 'queued' || status === 'generating';
});
const mutationsDisabled = computed(() => activeRow.value || saving.value);

const variantGroup = computed<ImageRow[]>(() => {
  const current = image.value;
  if (!current) return [];
  return variantGroupFor(current, sortedImages.value);
});
const variantCount = computed(() => variantGroup.value.length);
const isGroupRoot = computed(() => {
  const current = image.value;
  if (!current) return false;
  return (current.variant_of ?? '') === '' && variantCount.value > 1;
});
const metadataDirty = computed(() => {
  const current = image.value;
  if (!current) return false;
  return (
    draftString('prompt') !== current.prompt ||
    draftString('negative') !== current.negative ||
    draftString('focus') !== current.focus
  );
});
const canApplyAnchor = computed(
  () =>
    Boolean(image.value) &&
    !mutationsDisabled.value &&
    draftAnchor().trim().length > 0,
);
const canDetachAnchor = computed(
  () =>
    Boolean(image.value) &&
    !mutationsDisabled.value &&
    image.value?.anchor_turn_id != null,
);

function resolveActionChatId(): string | null {
  return media.inspector.chatId ?? chat.activeChatId;
}

async function copyImageId(): Promise<void> {
  const id = image.value?.id ?? media.inspector.imageId;
  if (!id) return;
  const ok = await copyText(id);
  toast.add({
    severity: ok ? 'success' : 'error',
    summary: ok ? 'Image id copied' : 'Copy failed',
    detail: id,
    life: 1800,
    group: 'media',
  });
}

async function onRegenerate(): Promise<void> {
  const current = image.value;
  if (!current || busy.value || media.inspector.saving) return;
  busy.value = true;
  try {
    const result = await media.regenerate(current.id);
    if (result.ok) {
      toast.add({
        severity: 'info',
        summary: 'Image regenerate queued',
        detail: result.value ?? current.id,
        life: 2500,
        group: 'media',
      });
    } else if (!media.inspector.error) {
      toast.add({
        severity: 'error',
        summary: 'Regenerate failed',
        detail: result.reason ?? result.error?.message ?? current.id,
        life: 3000,
        group: 'media',
      });
    }
  } finally {
    busy.value = false;
  }
}

async function onSaveMetadata(): Promise<void> {
  const current = image.value;
  if (!current || mutationsDisabled.value || !metadataDirty.value) return;
  const result = await media.updateImage(
    current.id,
    {
      prompt: draftString('prompt'),
      negative: draftString('negative'),
      focus: draftString('focus'),
    },
    resolveActionChatId(),
  );
  if (result.ok) {
    toast.add({
      severity: 'success',
      summary: 'Image metadata saved',
      detail: result.value?.id ?? current.id,
      life: 2000,
      group: 'media',
    });
  }
}

async function onApplyAnchor(): Promise<void> {
  const current = image.value;
  const anchor = draftAnchor().trim();
  if (!current || mutationsDisabled.value || !anchor) return;
  const result = await media.reanchorImage(current.id, anchor, resolveActionChatId());
  if (result.ok) {
    toast.add({
      severity: 'success',
      summary: 'Image anchor updated',
      detail: anchor,
      life: 2000,
      group: 'media',
    });
  }
}

async function onDetachAnchor(): Promise<void> {
  const current = image.value;
  if (!current || mutationsDisabled.value) return;
  const result = await media.reanchorImage(current.id, null, resolveActionChatId());
  if (result.ok) {
    toast.add({
      severity: 'success',
      summary: 'Image anchor detached',
      detail: current.id,
      life: 2000,
      group: 'media',
    });
  }
}

async function onMove(direction: 'earlier' | 'later'): Promise<void> {
  const current = image.value;
  const neighbors =
    direction === 'earlier' ? moveEarlierNeighbors.value : moveLaterNeighbors.value;
  if (!current || !neighbors || mutationsDisabled.value) return;
  const result = await media.moveImage(current.id, neighbors, resolveActionChatId());
  if (result.ok) {
    toast.add({
      severity: 'success',
      summary: direction === 'earlier' ? 'Image moved earlier' : 'Image moved later',
      detail: current.id,
      life: 1800,
      group: 'media',
    });
  }
}

function onDeleteImage(): void {
  const current = image.value;
  if (!current || mutationsDisabled.value || isGroupRoot.value) return;
  confirm.require({
    header: 'Delete image',
    message: `Delete image ${current.id}? This removes its row and stored bytes and cannot be undone.`,
    acceptProps: { label: 'Delete image', severity: 'danger' },
    rejectProps: { label: 'Cancel', severity: 'secondary', text: true },
    accept: async () => {
      const result = await media.deleteImage(
        current.id,
        current.revision,
        resolveActionChatId(),
      );
      if (result.ok) {
        toast.add({
          severity: 'success',
          summary: 'Image deleted',
          detail: result.value ?? current.id,
          life: 2000,
          group: 'media',
        });
      }
    },
  });
}

function onDeleteGroup(): void {
  const current = image.value;
  if (!current || mutationsDisabled.value) return;
  const count = variantCount.value;
  const label = `${count} image${count === 1 ? '' : 's'}`;
  confirm.require({
    header: 'Delete image group',
    message: `Delete ${label} in this variant group? This removes the root and all variants with their stored bytes and cannot be undone.`,
    acceptProps: { label: `Delete ${label}`, severity: 'danger' },
    rejectProps: { label: 'Cancel', severity: 'secondary', text: true },
    accept: async () => {
      const result = await media.deleteImageGroup(
        current.id,
        current.revision,
        resolveActionChatId(),
      );
      if (result.ok) {
        toast.add({
          severity: 'success',
          summary: 'Image group deleted',
          detail: `${result.value?.length ?? count} removed`,
          life: 2500,
          group: 'media',
        });
      }
    },
  });
}

async function reloadInspector(): Promise<void> {
  media.clearInspectorError();
  const chatId = resolveActionChatId();
  if (!chatId) return;
  await chat.resyncChat();
}

async function copyRequestId(): Promise<void> {
  const requestId = media.inspector.error?.requestId;
  if (!requestId) return;
  const ok = await copyText(requestId);
  toast.add({
    severity: ok ? 'success' : 'error',
    summary: ok ? 'Request id copied' : 'Copy failed',
    detail: requestId,
    life: 1800,
    group: 'media',
  });
}
</script>

<template>
  <Dialog
    :visible="media.inspector.open"
    header="Image inspector"
    :modal="true"
    :dismissable-mask="false"
    :close-on-escape="true"
    :draggable="false"
    :style="{ width: 'min(40rem, 95vw)' }"
    @update:visible="onVisible"
  >
    <div class="u-col u-gap-3 media-inspector">
      <Message v-if="!image" severity="warn" :closable="false">
        Image {{ media.inspector.imageId ?? '' }} is not available in this window's chat data.
      </Message>

      <template v-else>
        <div class="u-flex u-gap-3" style="flex-wrap: wrap; align-items: flex-start">
          <div class="media-inspector-preview">
            <img
              v-if="previewUrl && !imgFailed && image.status === 'ready'"
              :src="previewUrl"
              :alt="image.prompt || 'Image preview'"
              @error="imgFailed = true"
            />
            <div
              v-else
              class="u-col"
              style="align-items: center; justify-content: center; gap: 0.35rem; padding: 0.5rem; height: 100%"
            >
              <span class="u-muted" style="font-size: 0.78rem; text-align: center">
                {{ image.status === 'ready' ? 'Preview unavailable' : imageStatusLabel(image.status) }}
              </span>
              <span
                v-if="image.status === 'error' && image.error"
                style="font-size: 0.75rem; text-align: center"
              >
                {{ image.error }}
              </span>
            </div>
          </div>

          <div class="u-col u-gap-1 u-grow" style="min-width: 12rem">
            <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <Tag
                :value="imageStatusLabel(image.status)"
                :severity="imageStatusSeverity(image.status)"
              />
              <span class="u-muted" style="font-size: 0.78rem">{{ image.origin || 'unknown origin' }}</span>
              <Button label="Copy id" size="small" text @click="copyImageId" />
            </div>
            <Message v-if="image.status === 'error' && image.error" severity="error" :closable="false">
              {{ image.error }}
            </Message>
            <dl class="media-inspector-meta">
              <dt>Image id</dt>
              <dd>{{ image.id }}</dd>
              <dt>Position</dt>
              <dd>{{ image.position }}</dd>
              <dt>Anchor turn</dt>
              <dd>{{ image.anchor_turn_id ?? 'none' }}</dd>
              <dt>Variant of</dt>
              <dd>{{ image.variant_of || 'none' }}</dd>
              <dt>Provider</dt>
              <dd>{{ image.provider || 'n/a' }}</dd>
              <dt>Model</dt>
              <dd>{{ image.model || 'n/a' }}</dd>
              <dt>Revision</dt>
              <dd>{{ image.revision }}</dd>
              <dt>Created</dt>
              <dd>{{ formatTimestamp(image.created_at) }}</dd>
              <dt>Updated</dt>
              <dd>{{ formatTimestamp(image.updated_at) }}</dd>
              <dt v-if="image.mime">Mime</dt>
              <dd v-if="image.mime">{{ image.mime }}</dd>
            </dl>
          </div>
        </div>

        <Message v-if="activeRow" severity="info" :closable="false">
          This image is still {{ imageStatusLabel(image.status).toLowerCase() }}. Wait for it to
          finish or cancel the generating job before editing, moving, or deleting it.
        </Message>

        <div class="u-col u-gap-2">
          <span class="media-inspector-label">Editable metadata</span>
          <label class="media-inspector-label" for="media-inspector-prompt">Prompt</label>
          <Textarea
            id="media-inspector-prompt"
            aria-label="Image prompt"
            :model-value="draftString('prompt')"
            :auto-resize="true"
            rows="2"
            fluid
            @update:model-value="setStringField('prompt', $event)"
          />

          <label class="media-inspector-label" for="media-inspector-negative">Negative prompt</label>
          <Textarea
            id="media-inspector-negative"
            aria-label="Negative prompt"
            :model-value="draftString('negative')"
            :auto-resize="true"
            rows="2"
            fluid
            @update:model-value="setStringField('negative', $event)"
          />

          <label class="media-inspector-label" for="media-inspector-focus">Focus</label>
          <InputText
            id="media-inspector-focus"
            aria-label="Image focus"
            :model-value="draftString('focus')"
            fluid
            @update:model-value="setStringField('focus', $event)"
          />
          <div>
            <Button
              label="Save metadata"
              size="small"
              :loading="media.inspector.saving"
              :disabled="mutationsDisabled || !metadataDirty"
              @click="onSaveMetadata"
            />
          </div>
        </div>

        <div class="u-col u-gap-2">
          <label class="media-inspector-label" for="media-inspector-anchor">Anchor turn id</label>
          <InputText
            id="media-inspector-anchor"
            aria-label="Image anchor turn id"
            :model-value="draftAnchor()"
            placeholder="Boundary row id to anchor this image"
            fluid
            @update:model-value="setAnchorField"
          />
          <div class="u-flex u-gap-2" style="flex-wrap: wrap; align-items: center">
            <Button
              label="Apply anchor"
              size="small"
              :disabled="!canApplyAnchor"
              @click="onApplyAnchor"
            />
            <Button
              label="Detach anchor"
              size="small"
              severity="secondary"
              outlined
              :disabled="!canDetachAnchor"
              @click="onDetachAnchor"
            />
            <span class="u-muted" style="font-size: 0.75rem">
              Current anchor: {{ image.anchor_turn_id ?? 'none' }}
            </span>
          </div>
        </div>

        <div class="u-col u-gap-2">
          <span class="media-inspector-label">Generation overrides (Regenerate)</span>
          <div class="media-inspector-grid">
            <div class="u-col u-gap-1">
              <label class="media-inspector-label" for="media-inspector-width">Width</label>
              <InputText
                id="media-inspector-width"
                aria-label="Image width"
                type="number"
                :model-value="draftNumber('width')"
                fluid
                @update:model-value="setNumberField('width', $event, true)"
              />
            </div>
            <div class="u-col u-gap-1">
              <label class="media-inspector-label" for="media-inspector-height">Height</label>
              <InputText
                id="media-inspector-height"
                aria-label="Image height"
                type="number"
                :model-value="draftNumber('height')"
                fluid
                @update:model-value="setNumberField('height', $event, true)"
              />
            </div>
            <div class="u-col u-gap-1">
              <label class="media-inspector-label" for="media-inspector-seed">Seed</label>
              <InputText
                id="media-inspector-seed"
                aria-label="Image seed"
                type="number"
                :model-value="draftNumber('seed')"
                fluid
                @update:model-value="setNumberField('seed', $event, false)"
              />
            </div>
            <div class="u-col u-gap-1">
              <label class="media-inspector-label" for="media-inspector-steps">Steps</label>
              <InputText
                id="media-inspector-steps"
                aria-label="Image steps"
                type="number"
                :model-value="draftNumber('steps')"
                fluid
                @update:model-value="setNumberField('steps', $event, true)"
              />
            </div>
            <div class="u-col u-gap-1">
              <label class="media-inspector-label" for="media-inspector-cfg">CFG</label>
              <InputText
                id="media-inspector-cfg"
                aria-label="Image CFG scale"
                type="number"
                :model-value="draftNumber('cfg')"
                fluid
                @update:model-value="setNumberField('cfg', $event, false)"
              />
            </div>
          </div>
        </div>

        <Message v-if="media.inspector.error" severity="error" :closable="false">
          <div class="u-col u-gap-1">
            <span>{{ media.inspector.error.message }}</span>
            <div v-if="media.inspector.error.requestId" class="u-flex u-gap-2" style="align-items: center">
              <span style="font-size: 0.78rem">Request {{ media.inspector.error.requestId }}</span>
              <Button label="Copy request id" size="small" text @click="copyRequestId" />
            </div>
          </div>
        </Message>

        <div class="u-flex u-gap-2" style="flex-wrap: wrap; align-items: center">
          <Button label="Reload chat" size="small" severity="secondary" text :loading="chat.resyncing" @click="reloadInspector" />
          <Button label="Regenerate" size="small" :loading="busy" :disabled="saving && !busy" @click="onRegenerate" />
          <Button
            label="Move earlier"
            size="small"
            severity="secondary"
            outlined
            :disabled="mutationsDisabled || !moveEarlierNeighbors"
            @click="onMove('earlier')"
          />
          <Button
            label="Move later"
            size="small"
            severity="secondary"
            outlined
            :disabled="mutationsDisabled || !moveLaterNeighbors"
            @click="onMove('later')"
          />
          <Button
            label="Delete image"
            size="small"
            severity="danger"
            outlined
            :disabled="mutationsDisabled || isGroupRoot"
            @click="onDeleteImage"
          />
          <Button
            v-if="variantCount > 1"
            :label="`Delete group (${variantCount})`"
            size="small"
            severity="danger"
            :disabled="mutationsDisabled"
            @click="onDeleteGroup"
          />
        </div>
        <p class="u-muted" style="font-size: 0.75rem; margin: 0">
          Prompt, negative, and focus also feed Regenerate overrides together with the generation
          fields above. Regenerate submits a new variant; Save metadata updates only this row's
          editable metadata.
        </p>
        <p v-if="isGroupRoot" class="u-muted" style="font-size: 0.75rem; margin: 0">
          This image is the root of a variant group ({{ variantCount }} images). Delete the group
          to remove the root and all variants.
        </p>
      </template>
    </div>
  </Dialog>
</template>

<style scoped>
.media-inspector {
  min-width: 0;
}
.media-inspector-preview {
  width: 10rem;
  height: 10rem;
  flex: none;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.08));
}
.media-inspector-preview img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.media-inspector-meta {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.1rem 0.6rem;
  margin: 0.25rem 0 0;
  font-size: 0.78rem;
}
.media-inspector-meta dt {
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.media-inspector-meta dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.media-inspector-label {
  font-size: 0.78rem;
  font-weight: 600;
}
.media-inspector-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(6rem, 1fr));
  gap: 0.5rem;
}
</style>
