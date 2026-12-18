import { defineStore } from 'pinia';
import { onScopeDispose, reactive, ref } from 'vue';
import { sync } from '@/sync';
import type { MediaRawUploadRequest, MediaUploadRequest } from '@/sync';
import type { JsonObject, JsonValue } from '../contracts/common';
import { routePath } from '../contracts/endpoints';
import type {
  ChatImageAnchorRequestStrict,
  ChatImageGroupDeleteResponse,
  ChatImageMoveNeighbor,
  ChatImageMoveRequestStrict,
  ChatImageResponse,
  ChatImageUpdateRequestStrict,
  EntityMediaAssetResponse,
  EntityMediaUpdateRequestStrict,
} from '../contracts/wire.generated';
import { toUiError } from './helpers';
import { useChatStore } from './chat';
import { withStepUp } from './step-up';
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
/** Editable image metadata fields written through `PUT /chats/{id}/images/{imageID}`. */
export type ImageMetadataPatch = Partial<Pick<ImageRow, 'prompt' | 'negative' | 'focus'>>;
export interface ImageMoveNeighbors {
  before?: ChatImageMoveNeighbor | null;
  after?: ChatImageMoveNeighbor | null;
}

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

  function resolveChatTarget(
    chatId?: string | null,
  ): { chat: ReturnType<typeof useChatStore>; chatId: string } | null {
    const chat = useChatStore();
    const targetId = chatId ?? chat.activeChatId;
    if (!targetId || chat.activeChatId !== targetId) return null;
    return { chat, chatId: targetId };
  }

  function inspectorTargetError(
    message = "Image is not available in this window's chat data",
  ): UiError {
    const ui: UiError = { message, code: 'not_found' };
    inspector.error = ui;
    return ui;
  }

  function recordInspectorFailure(
    err: unknown,
    chat: { resyncChat: () => Promise<unknown> } | null,
  ): UiError {
    const ui = toUiError(err);
    inspector.error = ui;
    if (ui.status === 409 && chat) void chat.resyncChat();
    return ui;
  }

  /** Remove deleted ids from the lightbox snapshot and close a stale inspector. */
  function pruneDeletedImages(ids: readonly string[]): void {
    if (ids.length === 0) return;
    const removed = new Set(ids);
    if (inspector.imageId && removed.has(inspector.imageId)) closeInspector();
    if (lightbox.images.length === 0) return;
    const currentId = lightbox.images[lightbox.index]?.id ?? null;
    const next = lightbox.images.filter((entry) => !removed.has(entry.id));
    if (next.length === lightbox.images.length) return;
    if (next.length === 0) {
      closeLightbox();
      return;
    }
    const keptIndex = currentId ? next.findIndex((entry) => entry.id === currentId) : -1;
    if (keptIndex >= 0) {
      lightbox.images = next;
      lightbox.index = keptIndex;
      return;
    }
    lightbox.images = next;
    lightbox.index = clamp(lightbox.index, 0, next.length - 1);
    resetTransform();
  }

  function clearInspectorError(): void {
    inspector.error = null;
  }

  /** Replace editable metadata (prompt/negative/focus) with row-revision CAS. */
  async function updateImage(
    imageId: string,
    patch: ImageMetadataPatch = {},
    chatId?: string | null,
  ): Promise<ActionResult<ImageRow>> {
    const target = resolveChatTarget(chatId);
    const row = target?.chat.images.find((entry) => entry.id === imageId);
    if (!target || !row) return { ok: false, error: inspectorTargetError() };
    const body: ChatImageUpdateRequestStrict = {
      expected_revision: row.revision,
      prompt: patch.prompt ?? row.prompt,
      negative: patch.negative ?? row.negative,
      focus: patch.focus ?? row.focus,
    };
    inspector.saving = true;
    inspector.error = null;
    try {
      const updated = await withStepUp(() =>
        sync.chats.updateImage(target.chatId, imageId, body),
      );
      if (inspector.imageId === updated.id) {
        inspector.chatId = target.chatId;
        inspector.draft = inspectorDraftFromImage(updated);
      }
      return { ok: true, value: updated };
    } catch (err) {
      return { ok: false, error: recordInspectorFailure(err, target.chat) };
    } finally {
      inspector.saving = false;
    }
  }

  /** Set or detach (`null`) the row's boundary turn anchor with row-revision CAS. */
  async function reanchorImage(
    imageId: string,
    anchorTurnId: string | null,
    chatId?: string | null,
  ): Promise<ActionResult<ImageRow>> {
    const target = resolveChatTarget(chatId);
    const row = target?.chat.images.find((entry) => entry.id === imageId);
    if (!target || !row) return { ok: false, error: inspectorTargetError() };
    const body: ChatImageAnchorRequestStrict = {
      expected_revision: row.revision,
      anchor_turn_id: anchorTurnId === null ? null : anchorTurnId.trim(),
    };
    inspector.saving = true;
    inspector.error = null;
    try {
      const updated = await withStepUp(() =>
        sync.chats.reanchorImage(target.chatId, imageId, body),
      );
      if (inspector.imageId === updated.id) {
        inspector.chatId = target.chatId;
        inspector.draft = { ...inspector.draft, anchor_turn_id: updated.anchor_turn_id ?? null };
      }
      return { ok: true, value: updated };
    } catch (err) {
      return { ok: false, error: recordInspectorFailure(err, target.chat) };
    } finally {
      inspector.saving = false;
    }
  }

  /** Reposition one image row relative to a row or image neighbor with revision CAS. */
  async function moveImage(
    imageId: string,
    neighbors: ImageMoveNeighbors,
    chatId?: string | null,
  ): Promise<ActionResult<ImageRow>> {
    const target = resolveChatTarget(chatId);
    const row = target?.chat.images.find((entry) => entry.id === imageId);
    if (!target || !row) return { ok: false, error: inspectorTargetError() };
    const body: ChatImageMoveRequestStrict = { expected_revision: row.revision };
    if (neighbors.before) body.before = { kind: neighbors.before.kind, id: neighbors.before.id };
    if (neighbors.after) body.after = { kind: neighbors.after.kind, id: neighbors.after.id };
    inspector.saving = true;
    inspector.error = null;
    try {
      const updated = await withStepUp(() =>
        sync.chats.moveImage(target.chatId, imageId, body),
      );
      if (inspector.imageId === updated.id) inspector.chatId = target.chatId;
      return { ok: true, value: updated };
    } catch (err) {
      return { ok: false, error: recordInspectorFailure(err, target.chat) };
    } finally {
      inspector.saving = false;
    }
  }

  /** Delete one image row with explicit target revision CAS; prune local views. */
  async function deleteImage(
    imageId: string,
    expectedRevision: number,
    chatId?: string | null,
  ): Promise<ActionResult<string>> {
    const target = resolveChatTarget(chatId);
    if (!target) return { ok: false, error: inspectorTargetError() };
    inspector.saving = true;
    inspector.error = null;
    try {
      await withStepUp(() =>
        sync.chats.deleteImage(target.chatId, imageId, {
          expected_revision: expectedRevision,
        }),
      );
      pruneDeletedImages([imageId]);
      return { ok: true, value: imageId };
    } catch (err) {
      return { ok: false, error: recordInspectorFailure(err, target.chat) };
    } finally {
      inspector.saving = false;
    }
  }

  /** Delete a variant group with target revision CAS; prune all returned ids. */
  async function deleteImageGroup(
    imageId: string,
    expectedRevision: number,
    chatId?: string | null,
  ): Promise<ActionResult<string[]>> {
    const target = resolveChatTarget(chatId);
    if (!target) return { ok: false, error: inspectorTargetError() };
    inspector.saving = true;
    inspector.error = null;
    try {
      const res: ChatImageGroupDeleteResponse = await withStepUp(() =>
        sync.chats.deleteImageGroup(target.chatId, imageId, {
          expected_revision: expectedRevision,
        }),
      );
      const deleted = [...(res.deleted_ids ?? [])];
      pruneDeletedImages(deleted);
      return { ok: true, value: deleted };
    } catch (err) {
      return { ok: false, error: recordInspectorFailure(err, target.chat) };
    } finally {
      inspector.saving = false;
    }
  }

  // --- Entity gallery --------------------------------------------------------

  async function loadGallery(kind: GalleryKind, id: string): Promise<GalleryAsset[] | null> {
    gallery.kind = kind;
    gallery.entityId = id;
    gallery.loading = true;
    gallery.error = null;
    try {
      const assets = await withStepUp(() => sync.media.list(kind, id));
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
      const asset = await withStepUp(() => sync.media.upload(kind, id, input));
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
      const asset = await withStepUp(() => sync.media.uploadRaw(kind, id, input));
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
      const asset = await withStepUp(() => sync.media.update(kind, id, assetId, body));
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
      await withStepUp(() => sync.media.delete(kind, id, assetId, body));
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
   * Submit an entity image.generate action (`image.generate` on the entity's
   * owner actions route, grouped `character:<id>:actions` / `universe:<id>:actions`).
   */
  async function generate(
    kind: GalleryKind,
    id: string,
    params: GalleryGenerateParams = {},
  ): Promise<ActionResult<string>> {
    const payload: JsonObject = {};
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) payload[key] = value;
    }
    const isCharacter = kind === 'characters';
    const options = {
      group: `${isCharacter ? 'character' : 'universe'}:${id}:actions`,
    };
    gallery.busy = true;
    gallery.error = null;
    try {
      const res = isCharacter
        ? await sync.characterImage(id, payload, options)
        : await sync.universeImage(id, payload, options);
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
    setZoom,
    pan,
    resetTransform,
    // inspector / image actions
    openInspector,
    closeInspector,
    setInspectorField,
    regenerate,
    updateImage,
    reanchorImage,
    moveImage,
    deleteImage,
    deleteImageGroup,
    clearInspectorError,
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
    isTurnCollapsed,
  };
});
