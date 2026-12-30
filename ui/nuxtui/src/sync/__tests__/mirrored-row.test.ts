import { expect, it } from 'vitest';
import { mirroredRow } from '../db';
import type { RowDoc } from '../db';

const row = (text: string, known: Partial<RowDoc> = {}) => ({ id: 'r1', role: 'assistant', text, ...known }) as RowDoc;

it('marks a reply written now, and never what the user wrote', () => {
  expect(mirroredRow(row('New.'), undefined, { at: 5, shownAt: 3 })).toMatchObject({ writtenAt: 5, shownAt: 3 });
  expect(mirroredRow(row('Mine.', { role: 'user' }), undefined, { at: 5 }).writtenAt).toBeUndefined();
});

it('keeps what is known while the text stays, and forgets it with an edit or an older version', () => {
  const before = row('Same.', { writtenAt: 5, shownAt: 3, rewording: true });
  expect(mirroredRow(row('Same.'), before)).toEqual(before);
  expect(mirroredRow(row('Edited.'), before).writtenAt).toBeUndefined();
});

it('gives history that is read for the first time no mark', () => {
  expect(mirroredRow(row('Old.'), undefined)).toEqual(row('Old.'));
});
