import { describe, expect, it } from 'vitest';
import { expressionTag, feelingsOf, withExpressionTag } from '../expressions';

const pictures = [{ name: 'joy', media_id: 'm1' }, { name: 'anger', media_id: 'm2' }];
const speaker = (member_id: string) => ({ member_id, entity_kind: 'character', entity_id: 'x', pictures });
const row = (position: number, expression?: string, extra: Partial<{ origin: string; member_id: string; role: string }> = {}) => ({
  id: `r${position}`,
  position,
  role: 'assistant',
  origin: '',
  member_id: '',
  meta: expression ? { expression } : {},
  ...extra,
});

describe('feelingsOf', () => {
  it('keeps each speaker on its last feeling and skips who has no pictures', () => {
    const out = feelingsOf(
      [
        row(3),
        row(1),
        row(2, 'joy'),
        row(4, 'anger', { origin: 'party', member_id: 'p1' }),
        row(5, undefined, { origin: 'party', member_id: 'p2' }),
        row(6, undefined, { role: 'user' }),
        row(7, 'gone'),
      ],
      [speaker(''), speaker('p1')],
    );
    expect([...out.byRow].map(([id, feeling]) => [id, feeling.name])).toEqual([
      ['r1', ''],
      ['r2', 'joy'],
      ['r3', 'joy'],
      ['r4', 'anger'],
      ['r7', 'joy'],
    ]);
    expect(out.unknown).toEqual([':gone']);
    expect(out.latest.get('p1')).toBe('anger');
  });
});

describe('pictures by id', () => {
  it('shows a chosen picture, also for a speaker without feelings', () => {
    const chosen = [{ name: 'Mara, angry-1', entity_kind: 'universe', entity_id: 'u1.mara', media_id: 'm9' }];
    const out = feelingsOf([row(1), row(2, 'Mara, angry-1'), row(3)], [{ ...speaker(''), pictures: [] }], chosen);
    expect([...out.byRow].map(([id, feeling]) => [id, feeling.name])).toEqual([
      ['r2', 'Mara, angry-1'],
      ['r3', 'Mara, angry-1'],
    ]);
    expect(out.unknown).toEqual([]);
  });
});

describe('expression tags', () => {
  it('reads, replaces and removes the tag without touching the others', () => {
    const tags = withExpressionTag(['pose', 'expression:joy'], ' Very Happy ');
    expect(tags).toEqual(['pose', 'expression:very_happy']);
    expect(expressionTag(tags)).toBe('very_happy');
    expect(withExpressionTag(tags, '')).toEqual(['pose']);
  });
});
