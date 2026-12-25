// Pure turn projection: rows sorted by (position, id) grouped into turns.
// A boundary is a user row or a greeting-origin row; every following
// non-boundary row belongs to that turn's tail. Orphan tails (rows before any
// boundary) render as an "Ungrouped" group with boundary = null.
// Live overlay membership is the tail: provisional/live stages replace nothing
// canonical; stores overlay them on the derived tail.

const SENTENCE_ENDS = ".!?\"'*_~`)]}>\u2026\u201d\u2019\u3002\uff01\uff1f\u300d\u300f";
const LEADING_PUNCTUATION = ',.;:!?)]}\u2026\u201d\u2019';

/**
 * A reply plus its streaming continuation, joined as the server joins them on
 * commit (internal/chat/variants.go joinContinuation), so the text does not
 * jump when the commit arrives.
 */
export function joinContinuation(text: string, next: string): string {
  const tail = next.trimEnd();
  if (!tail) return text;
  if (/\s$/u.test(text)) return text + tail.trimStart();
  if (/^\s/u.test(tail)) return text + tail;
  if (SENTENCE_ENDS.includes(text.slice(-1))) return `${text}\n\n${tail}`;
  if (LEADING_PUNCTUATION.includes(tail.charAt(0))) return text + tail;
  return `${text} ${tail}`;
}

export interface TurnRowLike {
  id: string;
  position: number;
  parent?: string;
  role: string;
  author?: string;
  origin: string;
  member_id?: string;
  text?: string;
  meta?: { phase?: string; job_id?: string; [key: string]: unknown };
  turn_ordinal?: number;
  created_at?: number;
  updated_at?: number;
}

export interface DerivedTurn<T extends TurnRowLike = TurnRowLike> {
  key: string;
  ordinal: number;
  boundary: T | null;
  /** All rows in the turn: boundary (if any) followed by the tail. */
  rows: T[];
  /** Non-boundary rows following the boundary (or the orphan rows). */
  tail: T[];
  orphan: boolean;
}

export function isTurnBoundary(row: Pick<TurnRowLike, 'role' | 'origin'>): boolean {
  return row.role === 'user' || row.origin === 'greeting';
}

export function isTailRow(row: Pick<TurnRowLike, 'role' | 'origin'>): boolean {
  return !isTurnBoundary(row);
}

function compareRows(a: TurnRowLike, b: TurnRowLike): number {
  if (a.position !== b.position) return a.position - b.position;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function sortRows<T extends TurnRowLike>(rows: readonly T[]): T[] {
  return [...rows].sort(compareRows);
}

/**
 * Derive turns from canonical (and/or live-overlay) rows. Input is not
 * mutated and is sorted by (position, id). `turn_ordinal` is used when
 * present; otherwise the ordinal increments per boundary (greeting = 0).
 */
export function deriveTurns<T extends TurnRowLike>(rows: readonly T[]): DerivedTurn<T>[] {
  const sorted = sortRows(rows);
  const turns: DerivedTurn<T>[] = [];
  let current: DerivedTurn<T> | null = null;
  let lastOrdinal = -1;

  for (const row of sorted) {
    if (isTurnBoundary(row)) {
      let ordinal: number;
      if (typeof row.turn_ordinal === 'number' && Number.isFinite(row.turn_ordinal)) {
        ordinal = row.turn_ordinal;
      } else if (row.origin === 'greeting') {
        ordinal = 0;
      } else {
        ordinal = lastOrdinal < 0 ? 1 : lastOrdinal + 1;
      }
      if (ordinal > lastOrdinal) lastOrdinal = ordinal;
      current = {
        key: `boundary:${row.id}`,
        ordinal,
        boundary: row,
        rows: [row],
        tail: [],
        orphan: false,
      };
      turns.push(current);
    } else if (current) {
      current.rows.push(row);
      current.tail.push(row);
    } else {
      const ordinal =
        typeof row.turn_ordinal === 'number' && Number.isFinite(row.turn_ordinal)
          ? row.turn_ordinal
          : 0;
      current = {
        key: `orphan:${row.id}`,
        ordinal,
        boundary: null,
        rows: [row],
        tail: [row],
        orphan: true,
      };
      turns.push(current);
    }
  }

  return turns;
}
