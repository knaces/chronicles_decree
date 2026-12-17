<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Button, Dialog, InputText, Message, Tag, Textarea, useToast } from 'openvue';
import { useChatStore, useMediaStore } from '@/stores';
import type { ImageDraftPatch } from '@/stores';
import type { SurfaceContext } from '@/surfaces';
import { copyText, formatTimestamp } from './surface-utils';
import { imageStatusLabel, imageStatusSeverity } from '../media/media-helpers';

// Overlay image inspector (own Dialog bound to media.inspector). Generation
// override fields feed the single `image.regenerate` action (image rows have
// no in-place update/delete route); read-only metadata shows provider/model/
// status/anchor/variant/revision info.

defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();
const media = useMediaStore();
const toast = useToast();

const image = computed(() => {
  const id = media.inspector.imageId;
  if (!id) return null;
  return chat.images.find((entry) => entry.id === id) ?? null;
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

const saving = computed(() => busy.value || media.inspector.saving);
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
            <div v-else class="u-col" style="align-items: center; justify-content: center; gap: 0.35rem; padding: 0.5rem; height: 100%">
              <span class="u-muted" style="font-size: 0.78rem; text-align: center">
                {{ image.status === 'ready' ? 'Preview unavailable' : imageStatusLabel(image.status) }}
              </span>
              <span v-if="image.status === 'error' && image.error" style="font-size: 0.75rem; text-align: center">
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

        <div class="u-col u-gap-2">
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

          <label class="media-inspector-label" for="media-inspector-anchor">Anchor turn id</label>
          <InputText
            id="media-inspector-anchor"
            aria-label="Image anchor turn id"
            :model-value="draftAnchor()"
            placeholder="Optional row id to anchor the generated image"
            fluid
            @update:model-value="setAnchorField"
          />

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
          <Button label="Regenerate" size="small" :loading="saving" @click="onRegenerate" />
        </div>
        <p class="u-muted" style="font-size: 0.75rem; margin: 0">
          Regenerate submits a new variant using these generation overrides. Image rows cannot be
          edited or deleted in place.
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
