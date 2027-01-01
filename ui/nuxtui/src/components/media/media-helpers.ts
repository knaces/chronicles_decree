// Pure media view helpers shared by chat.media, media.lightbox,
// media.inspector, and the timeline media card. No store, DOM, or network
// access so tests can cover every rule in Node.
import type { TurnVM } from '@/stores';
import type { ImageRow } from '@/stores/types';
import type { JsonObject } from '@/contracts/common';

// --- Sorting, variant groups, and aspect -------------------------------------------------

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Sort images by shared position then id. */
export function compareImages(a: Pick<ImageRow, 'id' | 'position'>, b: Pick<ImageRow, 'id' | 'position'>): number {
  if (a.position !== b.position) return a.position - b.position;
  return compareId(a.id, b.id);
}

export function sortImages(images: readonly ImageRow[]): ImageRow[] {
  return [...images].sort(compareImages);
}

/** Variant group root id: `variant_of` when set, otherwise the image id. */
export function groupRootId(image: Pick<ImageRow, 'id' | 'variant_of'>): string {
  return image.variant_of && image.variant_of.length > 0 ? image.variant_of : image.id;
}

export interface VariantImageGroup {
  rootId: string;
  images: ImageRow[];
}

/** One entry per variant root in first-appearance order; members sorted. */
export function groupVariantImages(images: readonly ImageRow[]): VariantImageGroup[] {
  const sorted = sortImages(images);
  const buckets = new Map<string, ImageRow[]>();
  for (const image of sorted) {
    const rootId = groupRootId(image);
    const bucket = buckets.get(rootId);
    if (bucket) bucket.push(image);
    else buckets.set(rootId, [image]);
  }
  return [...buckets.entries()].map(([rootId, members]) => ({
    rootId,
    images: members.sort(compareImages),
  }));
}

export interface VariantGroupResult {
  rootId: string;
  images: ImageRow[];
  /** 0-based index of the requested image in the sorted group. */
  index: number;
  count: number;
}

/** Sorted variant group containing `imageId` plus its 0-based index/count (n/m). */
export function variantGroup(images: readonly ImageRow[], imageId: string): VariantGroupResult {
  const sorted = sortImages(images);
  const subject = sorted.find((image) => image.id === imageId);
  if (!subject) return { rootId: '', images: [], index: 0, count: 0 };
  const rootId = groupRootId(subject);
  const members = sorted.filter(
    (image) => image.id === rootId || (image.variant_of !== '' && image.variant_of === rootId),
  );
  return {
    rootId,
    images: members,
    index: Math.max(0, members.findIndex((image) => image.id === imageId)),
    count: members.length,
  };
}

/** Count of images sharing the variant root of `imageId` (0 when absent). */
export function variantGroupSize(images: readonly ImageRow[], imageId: string): number {
  return variantGroup(images, imageId).count;
}

export function wrapIndex(index: number, total: number): number {
  if (total <= 0) return 0;
  const value = Number.isFinite(index) ? Math.trunc(index) : 0;
  return ((value % total) + total) % total;
}

type PictureSize = Pick<ImageRow, 'width' | 'height' | 'file_width' | 'file_height'>;

/** The size of the file that came back; until there is one, the size asked for. */
export function pictureSize(image: PictureSize): { width: number; height: number } {
  return image.file_width && image.file_height
    ? { width: image.file_width, height: image.file_height }
    : { width: image.width, height: image.height };
}

/** Width over height; 1 while the size is unknown. */
export function pictureRatio(image: PictureSize): number {
  const { width, height } = pictureSize(image);
  const ratio = Number(width) / Number(height);
  return Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
}

export function aspectRatio(image: PictureSize): string {
  const { width, height } = pictureSize(image);
  if (
    typeof width === 'number' &&
    Number.isFinite(width) &&
    width > 0 &&
    typeof height === 'number' &&
    Number.isFinite(height) &&
    height > 0
  ) {
    return `${width} / ${height}`;
  }
  return '1 / 1';
}

// --- Status, labels, and URLs ------------------------------------------------------------

export function statusLabel(status: string): string {
  switch (status) {
    case 'queued':
      return 'Queued';
    case 'generating':
      return 'Generating';
    case 'ready':
      return 'Ready';
    case 'error':
      return 'Failed';
    case 'cancelled':
      return 'Cancelled';
    default:
      return status;
  }
}

/** How far a picture is, where the program that makes it tells; else empty. */
export function pictureProgress(
  job: { image_percent?: number; images_ahead?: number } | null | undefined,
): string {
  if (job?.image_percent) return `${job.image_percent}% done`;
  const ahead = job?.images_ahead ?? 0;
  if (ahead === 0) return '';
  return ahead === 1 ? 'Waiting for 1 other picture' : `Waiting for ${ahead} other pictures`;
}

export function isImageActive(image: Pick<ImageRow, 'status'>): boolean {
  return image.status === 'queued' || image.status === 'generating';
}

export function imageErrorLabel(image: Pick<ImageRow, 'error'>): string {
  const message = (image.error ?? '').trim();
  return message.length > 0 ? message : 'Generation failed';
}

/** Alt/aria label carrying status plus a prompt/id snippet. */
export function imageAriaLabel(image: Pick<ImageRow, 'id' | 'status' | 'prompt'>): string {
  const prompt = (image.prompt ?? '').trim();
  const detail = prompt.length > 0 ? (prompt.length > 80 ? `${prompt.slice(0, 79)}...` : prompt) : image.id;
  return `Image ${statusLabel(image.status)}: ${detail}`;
}

/** Append `?retry=N` / `&retry=N` to a bytes route; retry <= 0 keeps the base. */
export function imageUrlWithRetry(baseUrl: string | null | undefined, retry: number): string {
  if (!baseUrl) return '';
  if (!Number.isFinite(retry) || retry <= 0) return baseUrl;
  const separator = baseUrl.includes('?')
    ? baseUrl.endsWith('?') || baseUrl.endsWith('&')
      ? ''
      : '&'
    : '?';
  return `${baseUrl}${separator}retry=${Math.trunc(retry)}`;
}

// --- Turn grouping (chat.media sections) -------------------------------------------------

export interface TurnOpenTarget {
  rowId: string;
  turnOrdinal: number;
}

export interface MediaTurnGroup {
  /** `turn:<turn key>`, `anchor:<anchor id>`, `unanchored`, or `removed`. */
  key: string;
  label: string;
  turnKey: string | null;
  turnOrdinal: number | null;
  anchorTurnId: string | null;
  openTurn: TurnOpenTarget | null;
  count: number;
  images: ImageRow[];
}

/** Turn containing a boundary or row id (null when not loaded). */
export function turnForAnchor(turns: readonly TurnVM[], anchorId: string | null | undefined): TurnVM | null {
  if (!anchorId) return null;
  for (const turn of turns) {
    if (turn.boundary?.id === anchorId) return turn;
    if (turn.rows.some((row) => row.id === anchorId)) return turn;
  }
  return null;
}

/** Pictures of turns and versions that were deleted or written again. */
const REMOVED_LABEL = 'No longer in the story';

const isTurnless = (group: MediaTurnGroup): boolean => group.key === 'unanchored' || group.key === 'removed';

/**
 * Group images into turn sections by `anchor_turn_id` matched against turn
 * boundary and row ids. Unmatched anchors form `anchor:<id>` groups after
 * turns; then come the unanchored images and, last, those that are no longer
 * part of the story.
 */
export function groupImagesByTurn(
  images: readonly ImageRow[],
  turns: readonly TurnVM[],
): MediaTurnGroup[] {
  const rowTurn = new Map<string, { turn: TurnVM; order: number }>();
  turns.forEach((turn, order) => {
    if (turn.boundary && !rowTurn.has(turn.boundary.id)) {
      rowTurn.set(turn.boundary.id, { turn, order });
    }
    for (const row of turn.rows) {
      if (!rowTurn.has(row.id)) rowTurn.set(row.id, { turn, order });
    }
  });

  interface WorkingGroup {
    group: MediaTurnGroup;
    turnOrder: number;
  }
  const working = new Map<string, WorkingGroup>();

  function ensure(entry: WorkingGroup): WorkingGroup {
    const existing = working.get(entry.group.key);
    if (existing) return existing;
    working.set(entry.group.key, entry);
    return entry;
  }

  for (const image of sortImages(images)) {
    const anchor = image.anchor_turn_id && image.anchor_turn_id.length > 0 ? image.anchor_turn_id : null;
    if (anchor) {
      const matched = rowTurn.get(anchor);
      if (matched) {
        const key = `turn:${matched.turn.key}`;
        const entry = ensure({
          turnOrder: matched.order,
          group: {
            key,
            label: `Turn ${matched.turn.turnOrdinal}`,
            turnKey: matched.turn.key,
            turnOrdinal: matched.turn.turnOrdinal,
            anchorTurnId: anchor,
            openTurn: { rowId: anchor, turnOrdinal: matched.turn.turnOrdinal },
            count: 0,
            images: [],
          },
        });
        entry.group.images.push(image);
        continue;
      }
      const anchorKey = `anchor:${anchor}`;
      const entry = ensure({
        turnOrder: Number.POSITIVE_INFINITY,
        group: {
          key: anchorKey,
          label: `Anchored to ${anchor}`,
          turnKey: null,
          turnOrdinal: null,
          anchorTurnId: anchor,
          openTurn: null,
          count: 0,
          images: [],
        },
      });
      entry.group.images.push(image);
      continue;
    }
    const entry = ensure({
      turnOrder: Number.POSITIVE_INFINITY,
      group: {
        key: image.removed ? 'removed' : 'unanchored',
        label: image.removed ? REMOVED_LABEL : 'Unanchored images',
        turnKey: null,
        turnOrdinal: null,
        anchorTurnId: null,
        openTurn: null,
        count: 0,
        images: [],
      },
    });
    entry.group.images.push(image);
  }

  const ranked = [...working.values()].map((entry) => {
    const sorted = sortImages(entry.group.images);
    return {
      turnOrder: entry.turnOrder,
      group: { ...entry.group, images: sorted, count: sorted.length },
    };
  });
  const rank = (group: MediaTurnGroup): number =>
    group.key === 'removed' ? 3 : group.key === 'unanchored' ? 2 : group.openTurn ? 0 : 1;
  ranked.sort((a, b) => {
    const ra = rank(a.group);
    const rb = rank(b.group);
    if (ra !== rb) return ra - rb;
    if (ra === 0 && a.turnOrder !== b.turnOrder) return a.turnOrder - b.turnOrder;
    return compareId(a.group.key, b.group.key);
  });
  return ranked.map((entry) => entry.group);
}

/**
 * Turn groups in story order for stepping through a chat's pictures. Groups
 * whose turn is not loaded sort by their pictures' positions, so they stay
 * before the loaded turns; pictures without a turn stay last.
 */
export function galleryTurns(
  images: readonly ImageRow[],
  turns: readonly TurnVM[],
): MediaTurnGroup[] {
  const first = (group: MediaTurnGroup): number =>
    isTurnless(group) ? Number.POSITIVE_INFINITY : (group.images[0]?.position ?? 0);
  return groupImagesByTurn(images, turns).sort((a, b) => first(a) - first(b) || 0);
}

/** The newest `count` turns that have pictures, newest first; loaded or not. */
export function newestPictureTurns(
  images: readonly ImageRow[],
  turns: readonly TurnVM[],
  count: number,
): MediaTurnGroup[] {
  return galleryTurns(images, turns)
    .filter((group) => !isTurnless(group))
    .slice(-count)
    .reverse();
}

/** Heading for one group of the gallery viewer. */
export function galleryTurnLabel(group: MediaTurnGroup): string {
  if (group.turnOrdinal !== null) return group.label;
  return group.anchorTurnId ? 'Turn not loaded' : group.label;
}

/** Chat route that scrolls to a group's turn. */
export function turnLocation(chatId: string, target: TurnOpenTarget) {
  return {
    path: `/chat/${encodeURIComponent(chatId)}`,
    query: { turn: String(target.turnOrdinal), row: target.rowId },
  };
}

// --- Anchor options / labels --------------------------------------------------------------

export const ANCHOR_DETACHED_VALUE = '__detached__';

export interface AnchorOption {
  value: string;
  label: string;
}

/** Boundary turn row options for the inspector anchor select (in turn order). */
export function buildAnchorOptions(turns: readonly TurnVM[]): AnchorOption[] {
  const options: AnchorOption[] = [];
  const seen = new Set<string>();
  for (const turn of turns) {
    const boundary = turn.boundary;
    if (!boundary || seen.has(boundary.id)) continue;
    seen.add(boundary.id);
    const text = snippet(boundary.text, 32);
    options.push({
      value: boundary.id,
      label: `Turn ${turn.turnOrdinal}${text ? ` - ${text}` : ''}`,
    });
  }
  return options;
}

/** Human label for a current anchor: its turn, an unloaded message, or none. */
export function anchorLabel(
  turns: readonly TurnVM[],
  anchorId: string | null | undefined,
  removed = false,
): string {
  if (!anchorId) return removed ? REMOVED_LABEL : 'Detached';
  const turn = turnForAnchor(turns, anchorId);
  return turn ? `Turn ${turn.turnOrdinal}` : 'A message not loaded here';
}

export function anchorSelectionValue(anchorId: string | null | undefined): string {
  return anchorId && anchorId.length > 0 ? anchorId : ANCHOR_DETACHED_VALUE;
}

export function anchorFromSelection(selection: string | null | undefined): string | null {
  if (!selection || selection === ANCHOR_DETACHED_VALUE) return null;
  return selection;
}

// --- Move neighbor options ----------------------------------------------------------------

export interface MoveNeighborOption {
  /** Select value `${kind}:${id}`. */
  value: string;
  kind: 'row' | 'image';
  id: string;
  label: string;
}

export interface MoveNeighborRef {
  kind: 'row' | 'image';
  id: string;
}

function snippet(text: string | null | undefined, max: number): string {
  const normalized = (text ?? '').replace(/\s+/g, ' ').trim();
  if (normalized.length === 0) return '';
  return normalized.length > max ? `${normalized.slice(0, max - 1)}...` : normalized;
}

export function moveNeighborValue(kind: 'row' | 'image', id: string): string {
  return `${kind}:${id}`;
}

/**
 * Neighbor options for the inspector move select: other images (sorted by
 * position) followed by all boundary/row ids in position order. The self
 * image is excluded.
 */
export function buildMoveNeighborOptions(
  images: readonly ImageRow[],
  turns: readonly TurnVM[],
  excludeImageId: string,
): MoveNeighborOption[] {
  const options: MoveNeighborOption[] = [];
  for (const [index, image] of sortImages(images).entries()) {
    if (image.id === excludeImageId) continue;
    const prompt = snippet(image.prompt, 40);
    options.push({
      value: moveNeighborValue('image', image.id),
      kind: 'image',
      id: image.id,
      label: `Picture ${index + 1}${prompt ? ` - ${prompt}` : ''}`,
    });
  }
  const rows: { row: TurnVM['rows'][number]; ordinal: number }[] = [];
  const seen = new Set<string>();
  for (const turn of turns) {
    if (turn.boundary && !seen.has(turn.boundary.id)) {
      seen.add(turn.boundary.id);
      rows.push({ row: turn.boundary, ordinal: turn.turnOrdinal });
    }
    for (const row of turn.rows) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      rows.push({ row, ordinal: turn.turnOrdinal });
    }
  }
  rows.sort((a, b) =>
    a.row.position !== b.row.position ? a.row.position - b.row.position : compareId(a.row.id, b.row.id),
  );
  for (const entry of rows) {
    const text = snippet(entry.row.text, 32);
    options.push({
      value: moveNeighborValue('row', entry.row.id),
      kind: 'row',
      id: entry.row.id,
      label: `Turn ${entry.ordinal}, ${entry.row.role === 'user' ? 'message' : 'reply'}${text ? ` - ${text}` : ''}`,
    });
  }
  return options;
}

export function parseMoveNeighborValue(value: string | null | undefined): MoveNeighborRef | null {
  if (!value) return null;
  const separator = value.indexOf(':');
  if (separator <= 0) return null;
  const kind = value.slice(0, separator);
  const id = value.slice(separator + 1);
  if ((kind !== 'row' && kind !== 'image') || id.length === 0) return null;
  return { kind, id };
}

// --- Regenerate overrides -----------------------------------------------------------------

export interface RegenerateDraft {
  prompt: string;
  negative: string;
  focus: string;
  width: string;
  height: string;
  seed: string;
  steps: string;
  cfg: string;
}

export type RegenerateNumericField = 'width' | 'height' | 'seed' | 'steps' | 'cfg';

export interface RegenerateValidation {
  ok: boolean;
  overrides: JsonObject;
  errors: Partial<Record<RegenerateNumericField, string>>;
}

/** Inspector regenerate draft: metadata prefilled from the image, numerics inherit (empty). */
export function regenDraftFromImage(image: Pick<ImageRow, 'prompt' | 'negative' | 'focus'>): RegenerateDraft {
  return {
    prompt: image.prompt,
    negative: image.negative,
    focus: image.focus,
    width: '',
    height: '',
    seed: '',
    steps: '',
    cfg: '',
  };
}

type ParsedNumber = { kind: 'empty' } | { kind: 'invalid' } | { kind: 'value'; value: number };

function parseNumberInput(raw: string): ParsedNumber {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { kind: 'empty' };
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) return { kind: 'invalid' };
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return { kind: 'invalid' };
  return { kind: 'value', value };
}

interface NumericSpec {
  field: RegenerateNumericField;
  integer: boolean;
  allowZero: boolean;
  error: string;
}

const NUMERIC_SPECS: readonly NumericSpec[] = [
  { field: 'width', integer: true, allowZero: false, error: 'Width must be a positive whole number' },
  { field: 'height', integer: true, allowZero: false, error: 'Height must be a positive whole number' },
  { field: 'seed', integer: true, allowZero: true, error: 'Seed must be a non-negative whole number' },
  { field: 'steps', integer: true, allowZero: false, error: 'Steps must be a positive whole number' },
  { field: 'cfg', integer: false, allowZero: false, error: 'CFG must be a positive number' },
];

/**
 * Build `image.regenerate` overrides from the inspector draft. Metadata is
 * always included; empty numeric inputs inherit (omitted); invalid numerics
 * produce per-field errors.
 */
export function buildRegenerateOverrides(draft: RegenerateDraft): RegenerateValidation {
  const errors: Partial<Record<RegenerateNumericField, string>> = {};
  const overrides: JsonObject = {
    prompt: draft.prompt,
    negative: draft.negative,
    focus: draft.focus,
  };
  for (const spec of NUMERIC_SPECS) {
    const raw = draft[spec.field] ?? '';
    if (raw.trim().length === 0) continue;
    const parsed = parseNumberInput(raw);
    if (parsed.kind === 'empty') continue;
    if (parsed.kind === 'invalid') {
      errors[spec.field] = spec.error;
      continue;
    }
    if (spec.integer && !Number.isInteger(parsed.value)) {
      errors[spec.field] = spec.error;
      continue;
    }
    if (spec.allowZero ? parsed.value < 0 : parsed.value <= 0) {
      errors[spec.field] = spec.error;
      continue;
    }
    overrides[spec.field] = parsed.value;
  }
  return { ok: Object.keys(errors).length === 0, overrides, errors };
}
