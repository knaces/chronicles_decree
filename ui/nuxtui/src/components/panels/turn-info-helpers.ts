// Pure view-model helpers for the chat.turn-info surface: turn overview,
// row metadata (speaker/badges/timestamps/meta/variants), variant groups,
// and per-turn context-block filtering/compression status from the existing
// context preview. No store/DOM access so tests can cover every rule in Node.
import type { Row, TurnVM } from '@/stores';
import { variantsForRow } from '@/stores/chat-core';
import type { Block, PromptContextResponse } from '@/contracts/wire.generated';
import { formatTimestamp, rowBadges, speakerName } from '@/components/chat/helpers';
import type { BadgeVM } from '@/components/chat/helpers';
import type { KeyValueRow } from '@/components/context/context-helpers';

export interface TurnRowVariant {
  stage: string;
  selected: number;
  total: number;
}

export interface TurnRowView {
  row: Row;
  speaker: string;
  badges: BadgeVM[];
  boundary: boolean;
  anchored: boolean;
  variant: TurnRowVariant | null;
  metaRows: KeyValueRow[];
}

export interface VariantGroupView {
  key: string;
  stage: string;
  badges: BadgeVM[];
  rows: KeyValueRow[];
}

export interface TurnBlockSummary {
  blockCount: number;
  tokenCount: number;
  compressedCount: number;
  status: string;
}

function timestampValue(ms: number | null | undefined): string {
  const formatted = formatTimestamp(ms);
  if (formatted) return formatted;
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? String(ms) : 'unknown';
}

function originLabel(origin: string): string {
  if (origin === 'greeting') return 'Greeting';
  if (origin === 'party') return 'Party';
  if (origin === 'universe') return 'Universe';
  return origin || 'none';
}

function positionSpan(rows: readonly Row[]): string {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const row of rows) {
    if (!Number.isFinite(row.position)) continue;
    min = Math.min(min, row.position);
    max = Math.max(max, row.position);
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return '';
  return min === max ? String(min) : `${min} to ${max}`;
}

/** Boundary/grouping label for the turn overview. */
export function turnGroupingLabel(turn: Pick<TurnVM, 'orphan' | 'boundary'>): string {
  if (turn.orphan) return 'Ungrouped tail';
  if (!turn.boundary) return 'No boundary';
  if (turn.boundary.origin === 'greeting') return 'Greeting';
  return 'Boundary + tail';
}

/** Overview key/value rows: turn ordinal/key, grouping, boundary, tail, counts. */
export function turnOverviewRows(
  turn: TurnVM,
  chatId?: string | null,
  anchorRowId?: string | null,
): KeyValueRow[] {
  const rows: KeyValueRow[] = [];
  const id = typeof chatId === 'string' ? chatId.trim() : '';
  if (id) rows.push({ key: 'chat', label: 'Chat', value: id, mono: true, copyable: true });
  rows.push(
    { key: 'ordinal', label: 'Turn ordinal', value: String(turn.turnOrdinal) },
    { key: 'key', label: 'Turn key', value: turn.key, mono: true, copyable: true },
    { key: 'grouping', label: 'Grouping', value: turnGroupingLabel(turn) },
    {
      key: 'boundary',
      label: 'Boundary',
      value: turn.boundary ? `${turn.boundary.id} (${speakerName(turn.boundary)})` : 'None',
    },
    { key: 'tail', label: 'Tail', value: turn.isTail ? 'Current tail' : 'History' },
    {
      key: 'rows',
      label: 'Rows',
      value: `${turn.rows.length} total (${turn.tailRows.length} tail)`,
    },
  );
  const span = positionSpan(turn.rows);
  if (span) rows.push({ key: 'positions', label: 'Positions', value: span });
  rows.push({
    key: 'variants',
    label: 'Variant groups',
    value: String(turn.variantGroups.length),
  });
  if (turn.liveStages.length > 0) {
    rows.push({ key: 'live', label: 'Live stages', value: String(turn.liveStages.length) });
  }
  const anchor = typeof anchorRowId === 'string' ? anchorRowId.trim() : '';
  if (anchor && turn.rows.some((row) => row.id === anchor)) {
    rows.push({ key: 'anchored', label: 'Anchored row', value: anchor, mono: true, copyable: true });
  }
  return rows;
}

/** Metadata rows for one row (all fields exposed by the row contract). */
export function turnRowMetaRows(row: Row): KeyValueRow[] {
  const rows: KeyValueRow[] = [
    { key: 'id', label: 'Row id', value: row.id, mono: true, copyable: true },
    { key: 'author', label: 'Author', value: row.author || 'none' },
    { key: 'role', label: 'Role', value: row.role || 'none' },
    { key: 'origin', label: 'Origin', value: row.origin || 'none' },
  ];
  if (row.member_id) {
    rows.push({ key: 'member', label: 'Member', value: row.member_id, mono: true, copyable: true });
  }
  if (row.parent) {
    rows.push({ key: 'parent', label: 'Parent row', value: row.parent, mono: true, copyable: true });
  }
  const jobId = row.meta?.job_id ?? '';
  rows.push(
    { key: 'position', label: 'Position', value: String(row.position) },
    { key: 'revision', label: 'Revision', value: String(row.revision) },
    { key: 'created_at', label: 'Created', value: timestampValue(row.created_at) },
    { key: 'updated_at', label: 'Updated', value: timestampValue(row.updated_at) },
    {
      key: 'job_id',
      label: 'Job id',
      value: jobId || 'none',
      mono: Boolean(jobId),
      copyable: Boolean(jobId),
    },
    { key: 'phase', label: 'Phase', value: row.meta?.phase || 'none' },
  );
  return rows;
}

/** Row metadata views in canonical projection order, with anchor + variant info. */
export function turnRowViewModels(turn: TurnVM, anchorRowId?: string | null): TurnRowView[] {
  const anchor = typeof anchorRowId === 'string' ? anchorRowId.trim() : '';
  const boundaryId = turn.boundary?.id ?? '';
  return turn.rows.map((row) => {
    const info = variantsForRow(turn, row.id);
    return {
      row,
      speaker: speakerName(row),
      badges: rowBadges(row),
      boundary: boundaryId.length > 0 && row.id === boundaryId,
      anchored: anchor.length > 0 && row.id === anchor,
      variant: info
        ? { stage: info.group.stage, selected: info.index + 1, total: info.total }
        : null,
      metaRows: turnRowMetaRows(row),
    };
  });
}

/** Variant group views: stage, phase/origin/member badges, bound rows/counts. */
export function turnVariantGroupViews(turn: TurnVM): VariantGroupView[] {
  return turn.variantGroups.map((group, index) => {
    const total = Array.isArray(group.candidates) ? group.candidates.length : 0;
    const rawIndex = Number.isFinite(group.selectedIndex) ? Math.trunc(group.selectedIndex) : 0;
    const clamped = total > 0 ? Math.min(Math.max(rawIndex, 0), total - 1) + 1 : 0;
    const badges: BadgeVM[] = [];
    if (group.phase) badges.push({ label: group.phase, severity: 'secondary' });
    if (group.origin) {
      badges.push({ label: originLabel(group.origin), severity: 'neutral' });
    }
    if (group.memberId) {
      badges.push({ label: `Member ${group.memberId}`, severity: 'neutral' });
    }
    const rows: KeyValueRow[] = [
      {
        key: 'rows',
        label: 'Bound rows',
        value: group.rowIds.join(', ') || 'none',
        mono: group.rowIds.length > 0,
      },
      { key: 'candidates', label: 'Candidates', value: String(total) },
      {
        key: 'selected',
        label: 'Selected',
        value: total > 0 ? `${clamped} of ${total}` : 'none',
      },
    ];
    return {
      key: group.key || `${group.stage}:${index}`,
      stage: group.stage || 'variant',
      badges,
      rows,
    };
  });
}

function turnRowIds(turn: TurnVM | null | undefined): Set<string> {
  const ids = new Set<string>();
  if (!turn) return ids;
  for (const row of turn.rows) ids.add(row.id);
  return ids;
}

/** Prompt blocks belonging to this turn (block.turn_id is the row id). */
export function turnContextBlocks(
  preview: PromptContextResponse | null | undefined,
  turn: TurnVM | null | undefined,
): Block[] {
  if (!preview || !turn) return [];
  const ids = turnRowIds(turn);
  if (ids.size === 0) return [];
  const blocks = Array.isArray(preview.blocks) ? preview.blocks : [];
  return blocks.filter(
    (block) => typeof block.turn_id === 'string' && ids.has(block.turn_id),
  );
}

/** Main prompt blocks belonging to this turn. */
export function turnMainBlocks(
  preview: PromptContextResponse | null | undefined,
  turn: TurnVM | null | undefined,
): Block[] {
  if (!preview || !turn) return [];
  const ids = turnRowIds(turn);
  if (ids.size === 0) return [];
  const blocks = Array.isArray(preview.main) ? preview.main : [];
  return blocks.filter(
    (block) => typeof block.turn_id === 'string' && ids.has(block.turn_id),
  );
}

/** Derived compression state for the turn from available block flags only. */
export function turnBlockSummary(blocks: readonly Block[]): TurnBlockSummary {
  const blockCount = blocks.length;
  let tokenCount = 0;
  let compressedCount = 0;
  for (const block of blocks) {
    if (typeof block.tokens === 'number' && Number.isFinite(block.tokens)) {
      tokenCount += block.tokens;
    }
    if (block.compressed === true) compressedCount += 1;
  }
  const noun = blockCount === 1 ? 'block' : 'blocks';
  const status =
    blockCount === 0
      ? 'No prompt blocks for this turn.'
      : `${compressedCount} of ${blockCount} turn prompt ${noun} compressed.`;
  return { blockCount, tokenCount, compressedCount, status };
}
