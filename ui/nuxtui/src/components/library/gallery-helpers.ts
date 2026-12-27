// Pure EntityGallery helpers: server-mirrored upload limits/validation,
// formatting, and entity-image job display rules. Shared by the gallery
// component and its tests; no store/DOM access.

import type { EntityMediaAssetResponse, JobResponse } from '@/contracts/wire.generated';
import type { EntityImageKind, MediaKind } from '@/shared/entity-kinds';
import { entityDisplayName } from '@/shared/entities';
import { draftKey } from '@/stores';
import type { DraftEcho } from '@/stores';
import { runeLength } from './editors/editor-helpers';

export const GALLERY_MAX_FILE_BYTES = 8 * 1024 * 1024;
export const GALLERY_MAX_TAGS = 32;
export const GALLERY_MAX_BULK_FILES = 256;
export const GALLERY_MAX_TAG_RUNES = 64;
export const GALLERY_MAX_NOTE_RUNES = 500;
export const GALLERY_ACCEPTED_MIMES: readonly string[] = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const;
export const GALLERY_ACCEPT_ATTR = GALLERY_ACCEPTED_MIMES.join(',');
export const GALLERY_ACCEPTED_LABEL = 'PNG, JPEG, WebP, or GIF';

/** Entity label via the shared display-name rule, then explicit label, then id. */
export function galleryEntityLabel(
  entity: { name?: unknown; display_name?: unknown } | null | undefined,
  fallbackLabel: string,
  fallbackId: string,
): string {
  const display = entityDisplayName(entity ?? {});
  if (display.length > 0) return display;
  const label = typeof fallbackLabel === 'string' ? fallbackLabel.trim() : '';
  if (label.length > 0) return label;
  return fallbackId;
}

/** Asset alt/label: note when present, otherwise the stable asset id fallback. */
export function galleryAssetLabel(asset: Pick<EntityMediaAssetResponse, 'id' | 'note'>): string {
  const note = typeof asset.note === 'string' ? asset.note.trim() : '';
  return note.length > 0 ? note : `Gallery asset ${asset.id}`;
}

export function galleryFileError(file: {
  type?: string;
  size?: number;
  name?: string;
}): string | null {
  const size = typeof file.size === 'number' ? file.size : 0;
  if (size <= 0) return 'Image file is empty.';
  if (size > GALLERY_MAX_FILE_BYTES) {
    return `Image file is too large. Maximum size is ${GALLERY_MAX_FILE_BYTES / (1024 * 1024)} MiB.`;
  }
  const mime = (file.type ?? '').trim().toLowerCase();
  if (!GALLERY_ACCEPTED_MIMES.includes(mime)) {
    return `Unsupported image type. Use ${GALLERY_ACCEPTED_LABEL}.`;
  }
  return null;
}

/** First problem with a set of files to upload at once, naming the file when there are several. */
export function galleryFilesError(
  files: readonly { type?: string; size?: number; name?: string }[],
): string | null {
  if (files.length > GALLERY_MAX_BULK_FILES) {
    return `At most ${GALLERY_MAX_BULK_FILES} images can be uploaded at once.`;
  }
  for (const file of files) {
    const error = galleryFileError(file);
    if (error) return files.length > 1 ? `${file.name ?? 'File'}: ${error}` : error;
  }
  return null;
}

export function galleryTagsError(tags: readonly string[]): string | null {
  if (tags.length > GALLERY_MAX_TAGS) {
    return `At most ${GALLERY_MAX_TAGS} tags are allowed.`;
  }
  if (tags.some((tag) => runeLength(tag) > GALLERY_MAX_TAG_RUNES)) {
    return `Each tag may be at most ${GALLERY_MAX_TAG_RUNES} characters.`;
  }
  return null;
}

/** The id as it will be stored: lower case, "-" for a space (server `cleanShortID`). */
export function cleanGalleryId(typed: string): string {
  return typed.trim().toLowerCase().replace(/\s+/g, '-');
}

export function galleryIdError(id: string, others: readonly string[]): string | null {
  const clean = cleanGalleryId(id);
  if (!/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,63}$/u.test(clean)) return 'Up to 64 letters, digits, - and _, starting with a letter or digit.';
  return others.includes(clean) ? 'Another picture of this gallery has this id.' : null;
}

export function galleryNoteError(note: string): string | null {
  if (runeLength(note.trim()) > GALLERY_MAX_NOTE_RUNES) {
    return `Note may be at most ${GALLERY_MAX_NOTE_RUNES} characters.`;
  }
  return null;
}

export function formatGalleryBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export type GalleryJobLike = Pick<JobResponse, 'state' | 'kind' | 'owner'> &
  Partial<Pick<JobResponse, 'error' | 'code' | 'image_id'>> & {
    outcome?: unknown;
  };

export function galleryJobStateLabel(state: string): string {
  switch (state) {
    case 'queued':
      return 'Queued';
    case 'running':
      return 'Generating';
    case 'done':
      return 'Ready';
    case 'error':
      return 'Failed';
    case 'cancelled':
      return 'Cancelled';
    default:
      return state;
  }
}

export function isGalleryJobActive(job: Pick<GalleryJobLike, 'state'> | null | undefined): boolean {
  return job?.state === 'queued' || job?.state === 'running';
}

export function isGalleryJobTerminal(job: Pick<GalleryJobLike, 'state'> | null | undefined): boolean {
  return job?.state === 'done' || job?.state === 'error' || job?.state === 'cancelled';
}

export function galleryJobErrorText(job: GalleryJobLike | null | undefined): string {
  if (!job) return '';
  const message = typeof job.error === 'string' ? job.error.trim() : '';
  if (message.length > 0) return message;
  return 'Entity image generation failed.';
}

export function galleryJobMatches(
  job: Pick<GalleryJobLike, 'kind' | 'owner'>,
  kind: EntityImageKind,
  id: string,
): boolean {
  return job.kind === 'entity_image' && job.owner?.kind === kind && job.owner?.id === id;
}

// --- Draft-backed asset edit + upload form values --------------------------

export type GalleryMediaKind = MediaKind;

/** Draft value for one gallery asset edit: id, parsed tags + note. */
export interface GalleryAssetDraftValue {
  shortId: string;
  tags: string[];
  note: string;
}

/** Draft value for the upload form: parsed tags + note + selected file marker. */
export interface GalleryUploadDraftValue {
  tags: string[];
  note: string;
  fileKey: string;
}

export function emptyGalleryUploadDraftValue(): GalleryUploadDraftValue {
  return { tags: [], note: '', fileKey: '' };
}

export function galleryAssetDraftValueFromAsset(
  asset: Pick<EntityMediaAssetResponse, 'short_id' | 'tags' | 'note'>,
): GalleryAssetDraftValue {
  return { shortId: asset.short_id, tags: [...asset.tags], note: asset.note };
}

export function adoptGalleryAssetDraft(current: unknown): DraftEcho<GalleryAssetDraftValue> | null {
  if (typeof current !== 'object' || current === null || Array.isArray(current)) return null;
  const record = current as Partial<EntityMediaAssetResponse>;
  if (typeof record.revision !== 'number' || !Number.isFinite(record.revision)) return null;
  if (!Array.isArray(record.tags) || record.tags.some((tag) => typeof tag !== 'string')) {
    return null;
  }
  if (typeof record.note !== 'string') return null;
  return {
    value: { shortId: record.short_id ?? '', tags: [...record.tags], note: record.note },
    revision: record.revision,
  };
}

/** Stable comparable key for the locally selected upload file (local only). */
export function galleryUploadFileKey(
  file: { name?: string; size?: number; type?: string; lastModified?: number } | null | undefined,
): string {
  if (!file) return '';
  return [
    file.name ?? '',
    typeof file.size === 'number' ? file.size : 0,
    file.type ?? '',
    typeof file.lastModified === 'number' ? file.lastModified : 0,
  ].join(':');
}

/** Channel shared by all asset drafts in one entity gallery. */
export function galleryAssetDraftChannel(
  mediaKind: GalleryMediaKind,
  entityId: string,
): string {
  return `${mediaKind}:${entityId}`;
}

/** Channel-scoped draft key for one media asset in one entity gallery. */
export function galleryAssetDraftKey(
  mediaKind: GalleryMediaKind,
  entityId: string,
  assetId: string,
): string {
  return draftKey('entity_media', assetId, galleryAssetDraftChannel(mediaKind, entityId));
}

/** Channel-scoped draft key for the upload form of one entity gallery. */
export function galleryUploadDraftKey(mediaKind: GalleryMediaKind, entityId: string): string {
  return draftKey('entity_media_upload', entityId, mediaKind);
}
