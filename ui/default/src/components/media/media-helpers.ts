import type { ImageRow, TurnVM } from '@/stores';

// Pure media view helpers: lightbox zoom/index math, variant grouping,
// aspect ratios, and turn-group projection for the media panel.

export const LIGHTBOX_MIN_ZOOM = 1;
export const LIGHTBOX_MAX_ZOOM = 8;
export const ZOOM_STEP = 1.25;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return LIGHTBOX_MIN_ZOOM;
  return Math.min(LIGHTBOX_MAX_ZOOM, Math.max(LIGHTBOX_MIN_ZOOM, zoom));
}

export function wrapIndex(index: number, total: number): number {
  if (total <= 0) return 0;
  const value = Number.isFinite(index) ? Math.trunc(index) : 0;
  return ((value % total) + total) % total;
}

export function imageStatusLabel(status: string): string {
  switch (status) {
    case 'queued':
      return 'Queued';
    case 'generating':
      return 'Generating';
    case 'ready':
      return 'Ready';
    case 'error':
      return 'Error';
    case 'cancelled':
      return 'Cancelled';
    default:
      return String(status);
  }
}

export type ImageSeverity = 'secondary' | 'info' | 'success' | 'warn' | 'danger';

export function imageStatusSeverity(status: string): ImageSeverity {
  switch (status) {
    case 'ready':
      return 'success';
    case 'error':
      return 'danger';
    case 'cancelled':
      return 'secondary';
    default:
      return 'info';
  }
}

export function imageAspectRatio(image: Pick<ImageRow, 'width' | 'height'>): string {
  const width = image.width;
  const height = image.height;
  if (typeof width === 'number' && width > 0 && typeof height === 'number' && height > 0) {
    return `${width} / ${height}`;
  }
  return '1 / 1';
}

export function imageAltText(image: Pick<ImageRow, 'prompt'>): string {
  const prompt = image.prompt.trim();
  if (prompt.length === 0) return 'Generated image';
  return prompt.length > 120 ? `${prompt.slice(0, 119)}...` : prompt;
}

function compareImages(a: ImageRow, b: ImageRow): number {
  if (a.position !== b.position) return a.position - b.position;
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Variant group for an image: the root (variant_of ?? id) plus all rows that
 * share that root, ordered by position. Includes the image itself even when
 * it is missing from the provided list.
 */
export function variantGroupFor(image: ImageRow, images: readonly ImageRow[]): ImageRow[] {
  const rootId = image.variant_of || image.id;
  const members = images.filter(
    (entry) => entry.id === rootId || (entry.variant_of !== '' && entry.variant_of === rootId),
  );
  if (!members.some((entry) => entry.id === image.id)) members.push(image);
  return members.sort(compareImages);
}

export interface MediaTurnGroup {
  key: string;
  turnKey: string | null;
  turnOrdinal: number | null;
  anchorTurnId: string | null;
  images: ImageRow[];
}

/**
 * Group images into turn sections using anchor_turn_id matched to turn row or
 * boundary ids. Unmatched anchors and unanchored images keep their own groups
 * ordered after the known turns.
 */
export function groupImagesByTurn(
  images: readonly ImageRow[],
  turns: readonly Pick<TurnVM, 'key' | 'turnOrdinal' | 'rows' | 'boundary'>[],
): MediaTurnGroup[] {
  const turnByRowId = new Map<string, { key: string; ordinal: number; order: number }>();
  const turnOrder = new Map<string, number>();
  turns.forEach((turn, index) => {
    turnOrder.set(turn.key, index);
    if (turn.boundary) {
      turnByRowId.set(turn.boundary.id, { key: turn.key, ordinal: turn.turnOrdinal, order: index });
    }
    for (const row of turn.rows) {
      turnByRowId.set(row.id, { key: turn.key, ordinal: turn.turnOrdinal, order: index });
    }
  });

  const groups = new Map<string, MediaTurnGroup & { order: number }>();
  for (const image of images) {
    const anchor = image.anchor_turn_id ?? null;
    const known = anchor ? turnByRowId.get(anchor) : undefined;
    let key: string;
    if (known) key = `turn:${known.key}`;
    else if (anchor) key = `anchor:${anchor}`;
    else key = 'unanchored';
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        turnKey: known ? known.key : null,
        turnOrdinal: known ? known.ordinal : null,
        anchorTurnId: known ? anchor : anchor,
        images: [],
        order: known ? known.order : turns.length + 1,
      };
      groups.set(key, group);
    }
    group.images.push(image);
  }

  const list = [...groups.values()].map((group) => {
    group.images.sort(compareImages);
    return group;
  });
  list.sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order;
    if (a.key === 'unanchored') return 1;
    if (b.key === 'unanchored') return -1;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
  return list.map(({ order: _order, ...group }) => group);
}

/** Image ids anchored to any of the given turn row ids (including boundary). */
export function imagesForTurnIds(
  images: readonly ImageRow[],
  turnRowIds: ReadonlySet<string>,
): ImageRow[] {
  return images
    .filter((image) => image.anchor_turn_id != null && turnRowIds.has(image.anchor_turn_id))
    .sort(compareImages);
}

/** Pending/error counts for a strip summary (never fabricated progress). */
export function imageStatusCounts(images: readonly ImageRow[]): {
  total: number;
  ready: number;
  pending: number;
  failed: number;
} {
  let ready = 0;
  let pending = 0;
  let failed = 0;
  for (const image of images) {
    if (image.status === 'ready') ready += 1;
    else if (image.status === 'queued' || image.status === 'generating') pending += 1;
    else if (image.status === 'error') failed += 1;
  }
  return { total: images.length, ready, pending, failed };
}
