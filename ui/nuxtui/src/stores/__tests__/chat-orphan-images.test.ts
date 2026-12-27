import { describe, expect, it } from 'vitest';
import { withoutOrphanedImages } from '../chat-core';
import type { ImageRow, Row } from '../chat-core';

const row = (id: string, pictures?: string[]) => ({ id, variants: [], meta: pictures ? { pictures } : {} }) as unknown as Row;
const image = (id: string, extra: Partial<ImageRow> = {}) =>
  ({ id, status: 'ready', anchor_turn_id: 't1', variant_of: '', ...extra }) as ImageRow;

describe('withoutOrphanedImages', () => {
  it('shows an automatic picture only beside the version of the reply it was made for', () => {
    const images = [
      image('user'),
      image('shown', { reply_row_id: 'r1' }),
      image('other-version', { reply_row_id: 'r1' }),
      image('making-for-other', { reply_row_id: 'r1', status: 'generating' }),
      image('unloaded', { reply_row_id: 'old', anchor_turn_id: 't0' }),
    ];
    const kept = withoutOrphanedImages(images, [row('t1'), row('r1', ['shown'])]);
    expect(kept.map((item) => item.id)).toEqual(['user', 'shown', 'unloaded']);
  });
});
