import { describe, expect, it } from 'vitest';
import { withoutOrphanedImages } from '../chat-core';
import type { ImageRow, Row } from '../chat-core';

const row = (id: string, variants: string[] = []) => ({ id, variants }) as unknown as Row;
const image = (id: string, extra: Partial<ImageRow> = {}) =>
  ({ id, status: 'ready', anchor_turn_id: 't1', variant_of: '', ...extra }) as ImageRow;

describe('withoutOrphanedImages', () => {
  it('drops only a finished automatic picture whose reply left a loaded turn', () => {
    const images = [
      image('user'),
      image('kept', { reply_row_id: 'r1' }),
      image('variant', { reply_row_id: 'r0' }),
      image('gone', { reply_row_id: 'old' }),
      image('making', { reply_row_id: 'old', status: 'generating' }),
      image('unloaded', { reply_row_id: 'old', anchor_turn_id: 't0' }),
    ];
    const kept = withoutOrphanedImages(images, [row('t1'), row('r1', ['r0', 'r1'])]);
    expect(kept.map((item) => item.id)).toEqual(['user', 'kept', 'variant', 'making', 'unloaded']);
  });
});
