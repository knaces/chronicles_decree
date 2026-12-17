import { defineStore } from 'pinia';
import { onScopeDispose, reactive, ref } from 'vue';
import { sync } from '@/sync';
import type { MediaRawUploadRequest, MediaUploadRequest } from '@/sync';
import type { JsonObject, JsonValue } from '../contracts/common';
import { routePath } from '../contracts/endpoints';
import type {
  ChatImageResponse,
  EntityMediaAssetResponse,
  EntityMediaUpdateRequestStrict,
} from '../contracts/wire.generated';
import { toUiError } from './helpers';
import { useChatStore } from './chat';
import type { ActionResult, UiError } from './types';

// Media store: lightbox transform state, image regenerate inspector,
// entity gallery (universes/characters) over /media routes (multipart/raw
// uploads, PUT metadata, DELETE `{expected_revision}`, /bytes URLs), and
// session-only collapsed media-panel turn groups. Image bytes stay on the
// server: the store exposes URL helpers only.

export type GalleryKind = 'universes' | 'characters';
export type GalleryAsset = EntityMediaAssetResponse;
export type ImageRow = ChatImageResponse;
export type GalleryUploadRequest = MediaUploadRequest;
export type GalleryRawUploadRequest = MediaRawUploadRequest;

export interface LightboxState {
  open: boolean;
  images: ImageRow[];
  index: number;
  zoom: number;
  panX: number;
  panY: number;
}

/** Editable image generation overrides (action image payload fields only). */
export type ImageDraftPatch = Partial<
  Pick<
    ChatImageResponse,
    'prompt' | 'negative' | 'focus' | 'width' | 'height' | 'seed' | 'steps' | 'cfg' | 'anchor_turn_id'
  >
>;

export interface ImageInspectorState {
  open: boolean;
  imageId: string | null;
  chatId: string | null;
  draft: ImageDraftPatch;
  saving: boolean;
  error: UiError | null;
}

export interface GalleryState {
  kind: GalleryKind;
  entityId: string;
  assets: GalleryAsset[];
  loading: boolean;
  busy: boolean;
  selectedId: string | null;
  error: UiError | null;
}

export interface GalleryAssetPatch {
  tags?: string[];
  note?: string;
  expected_revision?: number;
}

export interface GalleryGenerateParams {
  mode?: string;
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
  [key: string]: JsonValue | undefined;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 8;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function inspectorDraftFromImage(image: ImageRow): ImageDraftPatch {
  return {
    prompt: image.prompt,
    negative: image.negative,
    focus: image.focus,
    width: image.width,
    height: image.height,
    seed: image.seed,
    steps: image.steps,
    cfg: image.cfg,
    anchor_turn_id: image.anchor_turn_id ?? null,
  };
}

function draftToOverrides(draft: ImageDraftPatch): JsonObject {
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(draft)) {
    if (value !== undefined) out[key] = value as JsonValue;
  }
  return out;
}

export const useMediaStore = defineStore('media', () => {
  const lightbox = reactive<LightboxState>({
    open: false,
    images: [],
    index: 0,
    zoom: 1,
    panX: 0,
    panY: 0,
  });

  const inspector = reactive<ImageInspectorState>({
    open: false,
    imageId: null,
    chatId: null,
    draft: {},
    saving: false,
    error: null,
  });

  const gallery = reactive<GalleryState>({
    kind: 'universes',
    entityId: '',
    assets: [],
    loading: false,
    busy: false,
    selectedId: null,
    error: null,
  });

  /** Session-only collapsed media panel turn groups (keyed by turn key/id). */
  const collapsedTurns = reactive(new Set<string>());

  function resetTransform(): void {
    lightbox.zoom = 1;
    lightbox.panX = 0;
    lightbox.panY = 0;
  }

  function openLightbox(images: ImageRow[], index = 0): void {
    lightbox.images = [...images];
    lightbox.index = lightbox.images.length > 0 ? clamp(index, 0, lightbox.images.length - 1) : 0;
    lightbox.open = true;
    resetTransform();
  }

  function closeLightbox(): void {
    lightbox.open = false;
    lightbox.images = [];
    lightbox.index = 0;
    resetTransform();
  }

  function setIndex(index: number): void {
    if (lightbox.images.length === 0) {
      lightbox.index = 0;
      return;
    }
    lightbox.index = clamp(index, 0, lightbox.images.length - 1);
    resetTransform();
  }

  function nextImage(): void {
    const total = lightbox.images.length;
    if (total <= 1) return;
    lightbox.index = (lightbox.index + 1) % total;
    resetTransform();
  }

  function prevImage(): void {
    const total = lightbox.images.length;
    if (total <= 1) return;
    lightbox.index = (lightbox.index - 1 + total) % total;
    resetTransform();
  }

  function setZoom(zoom: number): void {
    if (!Number.isFinite(zoom)) return;
    lightbox.zoom = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
    if (lightbox.zoom === MIN_ZOOM) {
      lightbox.panX = 0;
      lightbox.panY = 0;
    }
  }

  function pan(dx: number, dy: number): void {
    if (lightbox.zoom <= MIN_ZOOM) return;
    lightbox.panX += dx;
    lightbox.panY += dy;
  }

  // --- Inspector -------------------------------------------------------------

  function openInspector(image: ImageRow, chatId?: string | null): void {
    const chat = useChatStore();
    inspector.open = true;
    inspector.imageId = image.id;
    inspector.chatId = chatId ?? chat.activeChatId;
    inspector.draft = inspectorDraftFromImage(image);
    inspector.saving = false;
    inspector.error = null;
  }

  function closeInspector(): void {
    inspector.open = false;
    inspector.imageId = null;
    inspector.chatId = null;
    inspector.draft = {};
    inspector.saving = false;
    inspector.error = null;
  }

  function setInspectorField(key: keyof ImageDraftPatch, value: unknown): void {
    const next: ImageDraftPatch = { ...inspector.draft };
    (next as Record<string, unknown>)[key] = value;
    inspector.draft = next;
    inspector.error = null;
  }

  /**
   * Submit the edited overrides as an `image.regenerate` action. Image rows have
   * no update route (D-110), so edits only apply as a new variant.
   */
  async function saveInspector(
    opts: { regenerate?: boolean } = {},
  ): Promise<ActionResult<string>> {
    const imageId = inspector.imageId;
    if (!imageId) return { ok: false, reason: 'No image open' };
    if (opts.regenerate === false) {
      return {
        ok: false,
        reason: 'Image rows cannot be edited in place (no update route); apply edits as regenerate',
      };
    }
    const chat = useChatStore();
    inspector.saving = true;
    inspector.error = null;
    try {
      const res = await chat.regenerateImage(imageId, draftToOverrides(inspector.draft));
      if (!res.ok) {
        inspector.error =
          res.error ?? { message: res.reason ?? 'Regenerate failed', code: 'error' };
      }
      return res;
    } catch (err) {
      const ui = toUiError(err);
      inspector.error = ui;
      return { ok: false, error: ui };
    } finally {
      inspector.saving = false;
    }
  }

  /** Regenerate an image (variant) via the chat `image.regenerate` action. */
  async function regenerate(
    imageId: string,
    overrides?: ImageDraftPatch | JsonObject,
  ): Promise<ActionResult<string>> {
    const chat = useChatStore();
    const payload: JsonObject =
      overrides === undefined
        ? draftToOverrides(inspector.draft)
        : draftToOverrides(overrides as ImageDraftPatch);
    const res = await chat.regenerateImage(imageId, payload);
    if (!res.ok && res.error) inspector.error = res.error;
    return res;
  }

  // --- Entity gallery --------------------------------------------------------

  async function loadGallery(kind: GalleryKind, id: string): Promise<GalleryAsset[] | null> {
    gallery.kind = kind;
    gallery.entityId = id;
    gallery.loading = true;
    gallery.error = null;
    try {
      const assets = await sync.media.list(kind, id);
      gallery.assets = assets;
      if (gallery.selectedId && !gallery.assets.some((asset) => asset.id === gallery.selectedId)) {
        gallery.selectedId = null;
      }
      return gallery.assets;
    } catch (err) {
      gallery.error = toUiError(err);
      gallery.assets = [];
      return null;
    } finally {
      gallery.loading = false;
    }
  }

  function ensureGalleryTarget(kind: GalleryKind, id: string): void {
    if (gallery.entityId !== id || gallery.kind !== kind) {
      gallery.kind = kind;
      gallery.entityId = id;
      gallery.assets = [];
      gallery.selectedId = null;
    }
  }

  /** Multipart entity media upload (`POST /{kind}/{id}/media`). */
  async function upload(
    kind: GalleryKind,
    id: string,
    input: GalleryUploadRequest,
  ): Promise<GalleryAsset | null> {
    ensureGalleryTarget(kind, id);
    gallery.busy = true;
    gallery.error = null;
    try {
      const asset = await sync.media.upload(kind, id, input);
      if (gallery.entityId === id && gallery.kind === kind) {
        gallery.assets = [...gallery.assets, asset];
        gallery.selectedId = asset.id;
      }
      return asset;
    } catch (err) {
      gallery.error = toUiError(err);
      return null;
    } finally {
      gallery.busy = false;
    }
  }

  /** Raw body entity media upload (`POST /{kind}/{id}/media`). */
  async function uploadRaw(
    kind: GalleryKind,
    id: string,
    input: GalleryRawUploadRequest,
  ): Promise<GalleryAsset | null> {
    ensureGalleryTarget(kind, id);
    gallery.busy = true;
    gallery.error = null;
    try {
      const asset = await sync.media.uploadRaw(kind, id, input);
      if (gallery.entityId === id && gallery.kind === kind) {
        gallery.assets = [...gallery.assets, asset];
        gallery.selectedId = asset.id;
      }
      return asset;
    } catch (err) {
      gallery.error = toUiError(err);
      return null;
    } finally {
      gallery.busy = false;
    }
  }

  async function updateAsset(
    assetId: string,
    patch: GalleryAssetPatch,
  ): Promise<GalleryAsset | null> {
    const kind = gallery.kind;
    const id = gallery.entityId;
    if (!id) return null;
    const existing = gallery.assets.find((asset) => asset.id === assetId);
    const body: EntityMediaUpdateRequestStrict = {
      expected_revision: patch.expected_revision ?? existing?.revision ?? 0,
      note: patch.note ?? existing?.note ?? '',
      tags: patch.tags ?? existing?.tags ?? [],
    };
    gallery.busy = true;
    gallery.error = null;
    try {
      const asset = await sync.media.update(kind, id, assetId, body);
      gallery.assets = gallery.assets.map((entry) => (entry.id === assetId ? asset : entry));
      return asset;
    } catch (err) {
      gallery.error = toUiError(err);
      return null;
    } finally {
      gallery.busy = false;
    }
  }

  async function deleteAsset(assetId: string, expectedRevision?: number): Promise<boolean> {
    const kind = gallery.kind;
    const id = gallery.entityId;
    if (!id) return false;
    const existing = gallery.assets.find((asset) => asset.id === assetId);
    const body = { expected_revision: expectedRevision ?? existing?.revision ?? 0 };
    gallery.busy = true;
    gallery.error = null;
    try {
      await sync.media.delete(kind, id, assetId, body);
      gallery.assets = gallery.assets.filter((asset) => asset.id !== assetId);
      if (gallery.selectedId === assetId) gallery.selectedId = null;
      return true;
    } catch (err) {
      gallery.error = toUiError(err);
      return false;
    } finally {
      gallery.busy = false;
    }
  }

  /**
   * Submit an entity image.generate action. Only character owners register an
   * action route (`characters.actions.submit`); universe image generation is
   * not available on the server contract.
   */
  async function generate(
    kind: GalleryKind,
    id: string,
    params: GalleryGenerateParams = {},
  ): Promise<ActionResult<string>> {
    if (kind !== 'characters') {
      const ui: UiError = {
        message: 'Universe image generation is not available (no universe actions route)',
        code: 'not_supported',
      };
      gallery.error = ui;
      return { ok: false, error: ui };
    }
    const payload: JsonObject = {};
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) payload[key] = value;
    }
    gallery.busy = true;
    gallery.error = null;
    try {
      const res = await sync.characterImage(id, payload, {
        group: `character:${id}:actions`,
      });
      return { ok: true, value: res.messageKey };
    } catch (err) {
      const ui = toUiError(err);
      gallery.error = ui;
      return { ok: false, error: ui };
    } finally {
      gallery.busy = false;
    }
  }

  /** URL helper for an in-chat image: `/chats/{id}/images/{imageID}/bytes`. */
  function imageUrl(image: Pick<ImageRow, 'id'>, chatId?: string | null): string | null {
    const resolvedChatId = chatId ?? useChatStore().activeChatId;
    if (!resolvedChatId) return null;
    return routePath('chats.images.bytes', { id: resolvedChatId, imageID: image.id });
  }

  /** URL helper for a gallery asset: `/{kind}/{id}/media/{assetID}/bytes`. */
  function galleryAssetUrl(
    asset: Pick<GalleryAsset, 'id'>,
    kind: GalleryKind = gallery.kind,
    entityId: string = gallery.entityId,
  ): string | null {
    if (!entityId) return null;
    return routePath(`${kind}.media.bytes`, { id: entityId, assetID: asset.id });
  }

  // --- Session-only media panel state ---------------------------------------

  function toggleTurnGroup(turnKey: string): void {
    if (collapsedTurns.has(turnKey)) collapsedTurns.delete(turnKey);
    else collapsedTurns.add(turnKey);
  }

  function setTurnCollapsed(turnKey: string, collapsed: boolean): void {
    if (collapsed) collapsedTurns.add(turnKey);
    else collapsedTurns.delete(turnKey);
  }

  function isTurnCollapsed(turnKey: string): boolean {
    return collapsedTurns.has(turnKey);
  }

  // Cleanup is reactive state only; no subscriptions are held here.
  onScopeDispose(() => {
    collapsedTurns.clear();
  });

  return {
    // state
    lightbox,
    inspector,
    gallery,
    collapsedTurns,
    // lightbox
    openLightbox,
    closeLightbox,
    setIndex,
    nextImage,
    prevImage,
    setZoom,
    pan,
    resetTransform,
    // inspector / image actions
    openInspector,
    closeInspector,
    setInspectorField,
    saveInspector,
    regenerate,
    imageUrl,
    // gallery
    loadGallery,
    upload,
    uploadRaw,
    updateAsset,
    deleteAsset,
    generate,
    galleryAssetUrl,
    // media panel
    toggleTurnGroup,
    setTurnCollapsed,
    isTurnCollapsed,
  };
});
