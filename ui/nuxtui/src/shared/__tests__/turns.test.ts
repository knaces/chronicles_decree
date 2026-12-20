import { describe, expect, it } from 'vitest';
import { deriveTurns, isTailRow, isTurnBoundary, sortRows } from '../turns';
import type { TurnRowLike } from '../turns';
import { makeRow } from '../../sync/__tests__/fixtures';

function r(
  id: string,
  position: number,
  role: string,
  origin = '',
  extra: Partial<TurnRowLike> = {},
): TurnRowLike {
  return { id, position, role, origin, ...extra };
}

describe('deriveTurns', () => {
  it('groups rows by boundary (user or greeting) with tails and sorts by (position, id)', () => {
    const rows: TurnRowLike[] = [
      r('u2', 30, 'user', '', { turn_ordinal: 2 }),
      r('g', 0, 'assistant', 'greeting', { turn_ordinal: 0 }),
      r('a1', 10, 'assistant'),
      r('p1', 11, 'assistant', 'party', { member_id: 'm1' }),
      r('a2', 20, 'assistant', 'universe'),
      r('u2b', 40, 'assistant'),
      r('a3', 31, 'assistant'),
    ];
    const turns = deriveTurns(rows);
    expect(turns.map((t) => t.ordinal)).toEqual([0, 2]);
    expect(turns.map((t) => t.boundary?.id)).toEqual(['g', 'u2']);
    expect(turns[0]?.tail.map((row) => row.id)).toEqual(['a1', 'p1', 'a2']);
    expect(turns[0]?.rows.map((row) => row.id)).toEqual(['g', 'a1', 'p1', 'a2']);
    expect(turns[1]?.tail.map((row) => row.id)).toEqual(['a3', 'u2b']);
    expect(turns.every((t) => !t.orphan)).toBe(true);
    expect(turns.every((t) => t.boundary === null || !t.tail.includes(t.boundary))).toBe(true);
  });

  it('puts rows before any boundary into an orphan (ungrouped) turn with boundary = null', () => {
    const rows: TurnRowLike[] = [
      r('x', 1, 'assistant', 'universe'),
      r('y', 2, 'assistant'),
      r('u1', 3, 'user'),
      r('a1', 4, 'assistant'),
    ];
    const turns = deriveTurns(rows);
    expect(turns).toHaveLength(2);
    expect(turns[0]?.orphan).toBe(true);
    expect(turns[0]?.boundary).toBeNull();
    expect(turns[0]?.tail.map((row) => row.id)).toEqual(['x', 'y']);
    expect(turns[0]?.key).toBe('orphan:x');
    expect(turns[1]?.boundary?.id).toBe('u1');
    expect(turns[1]?.tail.map((row) => row.id)).toEqual(['a1']);
  });

  it('falls back to incrementing ordinals when turn_ordinal is missing', () => {
    const rows: TurnRowLike[] = [
      r('g', 0, 'assistant', 'greeting'),
      r('u1', 5, 'user'),
      r('u2', 10, 'user'),
      r('u3', 15, 'user', '', { turn_ordinal: 7 }),
      r('u4', 20, 'user'),
    ];
    const turns = deriveTurns(rows);
    expect(turns.map((t) => t.ordinal)).toEqual([0, 1, 2, 7, 8]);
  });

  it('does not mutate input and exposes boundary/tail predicates', () => {
    const rows = [r('u', 2, 'user'), r('a', 1, 'assistant')];
    const sorted = sortRows(rows);
    expect(sorted.map((row) => row.id)).toEqual(['a', 'u']);
    expect(rows.map((row) => row.id)).toEqual(['u', 'a']);
    expect(isTurnBoundary(r('g', 0, 'assistant', 'greeting'))).toBe(true);
    expect(isTurnBoundary(r('u', 0, 'user'))).toBe(true);
    expect(isTurnBoundary(r('a', 0, 'assistant'))).toBe(false);
    expect(isTailRow(r('p', 0, 'assistant', 'party'))).toBe(true);
    expect(isTailRow(r('u', 0, 'user'))).toBe(false);
  });

  it('derives from committed wire rows (numeric timestamps, empty-string parent/member)', () => {
    const rows = [
      makeRow({ id: 'u1', position: 1, role: 'user', author: 'User', turn_ordinal: 1 }),
      makeRow({ id: 'a1', position: 2, role: 'assistant', author: 'Universe', turn_ordinal: 1 }),
    ];
    const turns = deriveTurns(rows);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.boundary?.id).toBe('u1');
    expect(turns[0]?.tail.map((row) => row.id)).toEqual(['a1']);
  });

  it('dedupes repeated row positions deterministically by id', () => {
    const turns = deriveTurns([r('b', 5, 'user'), r('a', 5, 'user')]);
    expect(turns.map((t) => t.boundary?.id)).toEqual(['a', 'b']);
  });
});
