// Pure chat UI helpers local to the chat workspace: row/stage display badges,
// image-to-turn grouping, selection range math, and confirm count snapshots.
// No store/DOM access so tests can cover every rule in Node.

import type { ImageRow, Row } from '@/stores/types';
import type { LiveStageVM, RowOrigin, RowRole, TurnVM } from '@/stores/chat-core';
import { jsonEqual } from '@/stores/helpers';

/**
 * Module-stable empty parts list for the vendor UChatMessage `:parts` required
 * prop. TurnMessage/LiveStageRow render their own `#content` slot; one shared
 * array keeps prop identity stable across renders and prop updates.
 */
export const EMPTY_MESSAGE_PARTS: { type: 'text'; text: string }[] = [];

/** Maps directly to the Nuxt UI `color` prop accepted by `UBadge`. */
export type BadgeSeverity = 'primary' | 'secondary' | 'success' | 'info' | 'warning' | 'error' | 'neutral';

export interface BadgeVM {
  label: string;
  severity: BadgeSeverity;
}

export function speakerName(row: Pick<Row, 'author' | 'role' | 'member_id'>): string {
  const author = (row.author ?? '').trim();
  if (author) return author;
  if (row.member_id) return row.member_id;
  if (row.role === 'user') return 'User';
  if (row.role === 'system') return 'System';
  return 'Assistant';
}

export function initials(name: string): string {
  const cleaned = (name ?? '').trim();
  if (!cleaned) return '?';
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${(words[0] ?? '').charAt(0)}${(words[1] ?? '').charAt(0)}`.toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}

export interface AvatarVM {
  initials: string;
  /** Optional image source when the data owner supplies one. */
  src: string | null;
  alt: string;
}

/** Shared row-header avatar: initials fallback, optional image when supplied. */
export function avatarFor(name: string, src?: string | null): AvatarVM {
  const label = (name ?? '').trim() || '?';
  const url = typeof src === 'string' ? src.trim() : '';
  return {
    initials: initials(label),
    src: url.length > 0 ? url : null,
    alt: label,
  };
}

export function formatTimestamp(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '';
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return date.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return String(ms);
  }
}

function originBadge(origin: RowOrigin): BadgeVM | null {
  if (origin === 'greeting') return { label: 'Greeting', severity: 'info' };
  if (origin === 'party') return { label: 'Party', severity: 'info' };
  if (origin === 'universe') return { label: 'Universe', severity: 'neutral' };
  return null;
}

function roleBadge(role: RowRole): BadgeVM | null {
  if (role === 'user') return { label: 'User', severity: 'secondary' };
  return null;
}

/** All canonical row badges in priority order (header shows first 3). */
export function rowBadges(row: Row): BadgeVM[] {
  const badges: BadgeVM[] = [];
  const origin = originBadge(row.origin);
  if (origin) badges.push(origin);
  const role = roleBadge(row.role);
  if (role) badges.push(role);
  if (row.meta?.phase === 'continue') badges.push({ label: 'Follow-up', severity: 'secondary' });
  return badges;
}

/** Split badges into visible header badges and overflow details. */
export function splitBadges(
  badges: readonly BadgeVM[],
  max = 3,
): { visible: BadgeVM[]; hidden: BadgeVM[] } {
  return {
    visible: badges.slice(0, max),
    hidden: badges.slice(max),
  };
}

export function stageBadges(stage: Pick<LiveStageVM, 'origin' | 'phase' | 'state' | 'kind'>): BadgeVM[] {
  const badges: BadgeVM[] = [];
  const origin = originBadge(stage.origin);
  if (origin) badges.push(origin);
  if (stage.phase === 'continue') badges.push({ label: 'Follow-up', severity: 'secondary' });
  if (stage.state === 'start' || stage.state === 'streaming') {
    badges.push({ label: 'Live', severity: 'success' });
  }
  if (stage.state === 'error') badges.push({ label: 'Error', severity: 'error' });
  return badges;
}

export function stageDisplayName(stage: LiveStageVM, memberNames?: Record<string, string>): string {
  if (stage.kind === 'party_group') return 'Party';
  if (stage.memberId && memberNames && memberNames[stage.memberId]) {
    return memberNames[stage.memberId] as string;
  }
  if (stage.kind === 'party' && stage.author) return stage.author;
  if (stage.kind === 'universe') return stage.author || 'Universe';
  if (stage.phase === 'continue') return 'Assistant (continue)';
  return stage.author || 'Assistant';
}

// --- Images anchored to turns ----------------------------------------------

/**
 * Group chat images by turn key. Explicit `anchor_turn_id` (a row id) wins;
 * otherwise the image falls into the last turn whose rows sit at or before the
 * image's position (interleaving by position).
 */
export function groupImagesByTurn(
  images: readonly ImageRow[],
  turns: readonly TurnVM[],
): Record<string, ImageRow[]> {
  const out: Record<string, ImageRow[]> = {};
  for (const turn of turns) out[turn.key] = [];
  if (turns.length === 0 || images.length === 0) return out;
  const rowTurn = new Map<string, string>();
  for (const turn of turns) {
    for (const row of turn.rows) rowTurn.set(row.id, turn.key);
  }
  const spans = turns
    .map((turn) => ({
      key: turn.key,
      maxPos: turn.rows.reduce((max, row) => Math.max(max, row.position), Number.NEGATIVE_INFINITY),
    }))
    .filter((span) => Number.isFinite(span.maxPos))
    .sort((a, b) => a.maxPos - b.maxPos);
  const sortedImages = [...images].sort((a, b) => {
    if (a.position !== b.position) return a.position - b.position;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  for (const image of sortedImages) {
    let key: string | undefined;
    if (image.anchor_turn_id) key = rowTurn.get(image.anchor_turn_id);
    if (!key) {
      for (const span of spans) {
        if (span.maxPos <= image.position) key = span.key;
        else break;
      }
    }
    if (!key) key = turns[0]?.key;
    if (!key) continue;
    const bucket = out[key];
    if (bucket) bucket.push(image);
  }
  return out;
}

/**
 * Structural signature of the turn partition consumed by `groupImagesByTurn`:
 * turn keys plus each turn's row ids and positions (live text/variant churn is
 * excluded so image grouping is memoized across token updates).
 */
export function turnImagePartitionKey(turns: readonly TurnVM[]): string {
  let out = '';
  for (const turn of turns) {
    out += `${turn.key}(`;
    for (const row of turn.rows) out += `${row.id}@${row.position},`;
    out += ')';
  }
  return out;
}

export interface StableTurnWindow {
  list: TurnVM[];
  byKey: Map<string, TurnVM>;
}

/**
 * Reuse previously projected `TurnVM` objects whose content is structurally
 * unchanged so row children receive stable `turn` prop references per update
 * (only the live tail re-renders per token).
 */
export function stabilizeTurns(
  previous: ReadonlyMap<string, TurnVM>,
  next: readonly TurnVM[],
): StableTurnWindow {
  const byKey = new Map<string, TurnVM>();
  const list: TurnVM[] = [];
  for (const turn of next) {
    const cached = previous.get(turn.key);
    const stable = cached && jsonEqual(cached, turn) ? cached : turn;
    byKey.set(turn.key, stable);
    list.push(stable);
  }
  return { list, byKey };
}

// --- Selection ranges + image counts ---------------------------------------

function sortRowsByPosition<T extends { id: string; position: number }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => {
    if (a.position !== b.position) return a.position - b.position;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/** Row ids between two rows (inclusive) in display order. */
export function rangeBetween(
  rows: readonly Pick<Row, 'id' | 'position'>[],
  anchorId: string,
  targetId: string,
): string[] {
  const sorted = sortRowsByPosition(rows);
  const anchorIndex = sorted.findIndex((row) => row.id === anchorId);
  const targetIndex = sorted.findIndex((row) => row.id === targetId);
  if (targetIndex < 0) return [];
  if (anchorIndex < 0) return [sorted[targetIndex]?.id as string];
  const start = Math.min(anchorIndex, targetIndex);
  const end = Math.max(anchorIndex, targetIndex);
  return sorted.slice(start, end + 1).map((row) => row.id);
}

/**
 * Expand a selection so it stays contiguous: keep existing selection and add
 * the range between the nearest selected row and the clicked row.
 */
export function extendContiguousSelection(
  rows: readonly Pick<Row, 'id' | 'position'>[],
  selectedIds: readonly string[],
  clickedId: string,
): string[] {
  if (!rows.some((row) => row.id === clickedId)) return [...selectedIds];
  if (selectedIds.includes(clickedId)) {
    return selectedIds.filter((id) => id !== clickedId);
  }
  if (selectedIds.length === 0) return [clickedId];
  const sorted = sortRowsByPosition(rows);
  const clickedIndex = sorted.findIndex((row) => row.id === clickedId);
  if (clickedIndex < 0) return [...selectedIds];
  let nearestIndex = -1;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const id of selectedIds) {
    const idx = sorted.findIndex((row) => row.id === id);
    if (idx < 0) continue;
    const distance = Math.abs(idx - clickedIndex);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearestIndex = idx;
    }
  }
  if (nearestIndex < 0) return [...selectedIds, clickedId];
  const start = Math.min(nearestIndex, clickedIndex);
  const end = Math.max(nearestIndex, clickedIndex);
  const merged = new Set(selectedIds);
  for (let i = start; i <= end; i++) {
    const row = sorted[i];
    if (row) merged.add(row.id);
  }
  return sortRowsByPosition(rows)
    .filter((row) => merged.has(row.id))
    .map((row) => row.id);
}

/** Count images a server range delete would remove (anchor in range or position within). */
export function countImagesInRange(
  images: readonly Pick<ImageRow, 'id' | 'anchor_turn_id' | 'position'>[],
  start: number,
  end: number,
  rowIdsInRange: readonly string[],
): number {
  const ids = new Set(rowIdsInRange);
  let count = 0;
  for (const image of images) {
    const anchored = Boolean(image.anchor_turn_id && ids.has(image.anchor_turn_id));
    const positioned = image.position >= start && image.position <= end;
    if (anchored || positioned) count++;
  }
  return count;
}

export interface SelectionInfo {
  selectedCount: number;
  rangeRowIds: string[];
  startPosition: number | null;
  endPosition: number | null;
  imageCount: number;
}

/** Resolve the contiguous delete range and counts for a row selection. */
export function selectionInfo(
  rows: readonly Pick<Row, 'id' | 'position'>[],
  selectedIds: readonly string[],
  images: readonly Pick<ImageRow, 'id' | 'anchor_turn_id' | 'position'>[] = [],
): SelectionInfo {
  const selectedSet = new Set(selectedIds);
  const selectedRows = rows.filter((row) => selectedSet.has(row.id));
  if (selectedRows.length === 0) {
    return {
      selectedCount: 0,
      rangeRowIds: [],
      startPosition: null,
      endPosition: null,
      imageCount: 0,
    };
  }
  const positions = selectedRows.map((row) => row.position);
  const startPosition = Math.min(...positions);
  const endPosition = Math.max(...positions);
  const rangeRowIds = rows
    .filter((row) => row.position >= startPosition && row.position <= endPosition)
    .map((row) => row.id);
  return {
    selectedCount: selectedRows.length,
    rangeRowIds,
    startPosition,
    endPosition,
    imageCount: countImagesInRange(images, startPosition, endPosition, rangeRowIds),
  };
}

// --- Row move destination helpers ------------------------------------------

export interface MoveDestinationOption {
  label: string;
  value: string;
}

function orderedMoveRows(rows: readonly Row[], rowId: string): Row[] {
  return [...rows]
    .filter((candidate) => candidate.id !== rowId)
    .sort((a, b) => {
      if (a.position !== b.position) return a.position - b.position;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
}

/** Destination choices for moving a row: "Before <speaker>: <preview>" or "At the end". */
export function moveDestinationOptions(
  rows: readonly Row[],
  rowId: string,
): MoveDestinationOption[] {
  const options = orderedMoveRows(rows, rowId).map((candidate) => {
    const text = candidate.text ?? '';
    const preview = text.replace(/\s+/g, ' ').trim().slice(0, 36);
    return {
      label: `Before ${speakerName(candidate)}: ${preview}${text.length > 36 ? '...' : ''}`,
      value: `before:${candidate.id}`,
    };
  });
  options.push({ label: 'At the end', value: 'end' });
  return options;
}

/** Resolve before/after neighbor ids for a move destination, or null when invalid. */
export function moveNeighbors(
  rows: readonly Row[],
  rowId: string,
  destination: string,
): { before: string | null; after: string | null } | null {
  if (!destination) return null;
  const ordered = orderedMoveRows(rows, rowId);
  if (destination === 'end') {
    const last = ordered[ordered.length - 1];
    if (!last) return null;
    return { before: last.id, after: null };
  }
  if (destination.startsWith('before:')) {
    const targetId = destination.slice('before:'.length);
    const index = ordered.findIndex((candidate) => candidate.id === targetId);
    if (index < 0) return null;
    const before = index > 0 ? ordered[index - 1] ?? null : null;
    return { before: before?.id ?? null, after: targetId };
  }
  return null;
}

// --- Confirm-count snapshots ------------------------------------------------

export type ConfirmCounts = Record<string, number>;

/** Snapshot the live tail counts for a turn (drives regenerate/delete confirms). */
export function turnTailCounts(
  turn: Pick<TurnVM, 'tailRows'>,
  turnImages: readonly Pick<ImageRow, 'id' | 'anchor_turn_id' | 'position'>[] = [],
): ConfirmCounts {
  const tail = turn.tailRows;
  const primary = tail.filter((row) => row.origin !== 'party' && row.origin !== 'universe').length;
  const party = tail.filter((row) => row.origin === 'party').length;
  const positions = tail.map((row) => row.position);
  let images = 0;
  if (positions.length > 0) {
    const start = Math.min(...positions);
    const end = Math.max(...positions);
    images = countImagesInRange(
      turnImages,
      start,
      end,
      tail.map((row) => row.id),
    );
  }
  return { rows: tail.length, primary, party, images };
}

/** Snapshot the full turn counts (boundary + tail rows and anchored images). */
export function turnDeleteCounts(
  turn: Pick<TurnVM, 'rows'>,
  turnImages: readonly Pick<ImageRow, 'id' | 'anchor_turn_id' | 'position'>[] = [],
): ConfirmCounts {
  const rows = turn.rows;
  let images = turnImages.length;
  if (rows.length > 0 && turnImages.length > 0) {
    const start = Math.min(...rows.map((row) => row.position));
    const end = Math.max(...rows.map((row) => row.position));
    images = countImagesInRange(
      turnImages,
      start,
      end,
      rows.map((row) => row.id),
    );
  }
  return { rows: rows.length, images };
}

export const CONFIRM_LABELS: Record<string, string> = {
  rows: 'rows',
  primary: 'primary rows',
  party: 'party rows',
  images: 'images',
};

/**
 * Compare counts shown in an open confirm dialog with recomputed live counts.
 * Returns a human message describing the change, or null when identical.
 */
export function compareConfirmCounts(
  shown: ConfirmCounts,
  current: ConfirmCounts,
  keys?: readonly string[],
): string | null {
  const fields = keys ?? Array.from(new Set([...Object.keys(shown), ...Object.keys(current)]));
  const changes: string[] = [];
  for (const field of fields) {
    const before = shown[field] ?? 0;
    const after = current[field] ?? 0;
    if (before !== after) {
      const label = CONFIRM_LABELS[field] ?? field;
      changes.push(`${label} ${before} -> ${after}`);
    }
  }
  if (changes.length === 0) return null;
  return `The turn changed since this dialog opened (${changes.join(', ')}). Nothing was sent; review the new counts and confirm again.`;
}

/** Format elapsed milliseconds as a compact human duration. */
export function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0s';
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${seconds}s`;
}
