import { describe, expect, it } from 'vitest';
import type { ImageRow, TurnVM } from '@/stores';
import {
  LIGHTBOX_MAX_ZOOM,
  LIGHTBOX_MIN_ZOOM,
  clampZoom,
  groupImagesByTurn,
  imageAspectRatio,
  imageStatusCounts,
  imageStatusLabel,
  imageStatusSeverity,
  variantGroupFor,
  wrapIndex,
} from '../media-helpers';

const TIMESTAMP = Date.parse('2026-01-01T00:00:00.000Z');

function makeImage(overrides: Partial<ImageRow> & { id: string }): ImageRow {
  return {
    position: 0,
    status: 'ready',
    origin: 'scene',
    prompt: 'a scene',
    anchor_turn_id: null,
    cfg: 0,
    error: '',
    focus: '',
    height: 512,
    mime: 'image/png',
    model: '',
    negative: '',
    provider: '',
    revision: 1,
    seed: 0,
    steps: 0,
    variant_of: '',
    width: 512,
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
    ...overrides,
  };
}

function makeTurn(ordinal: number, boundaryId: string, rowIds: string[]): TurnVM {
  const rows = rowIds.map((id, index) => ({
    id,
    position: ordinal * 10 + index,
    parent: '',
    role: index === 0 ? 'user' : 'assistant',
    author: 'A',
    member_id: '',
    text: 'text',
    origin: '',
    meta: { phase: 'reply' },
    turn_ordinal: ordinal,
    revision: 1,
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
  }));
  const boundary = {
    ...rows[0]!,
    id: boundaryId,
    position: ordinal * 10,
  };
  return {
    key: `turn-${ordinal}`,
    turnOrdinal: ordinal,
    boundary,
    rows: [boundary, ...rows],
    tailRows: rows.slice(1),
    isTail: false,
    orphan: false,
    liveStages: [],
    variantGroups: [],
    hasLive: false,
  };
}

describe('lightbox zoom and index helpers', () => {
  it('clamps zoom within min/max and ignores non-finite values', () => {
    expect(clampZoom(0.2)).toBe(LIGHTBOX_MIN_ZOOM);
    expect(clampZoom(1)).toBe(1);
    expect(clampZoom(3.5)).toBe(3.5);
    expect(clampZoom(99)).toBe(LIGHTBOX_MAX_ZOOM);
    expect(clampZoom(Number.NaN)).toBe(LIGHTBOX_MIN_ZOOM);
  });

  it('wraps index around image count both directions', () => {
    expect(wrapIndex(0, 3)).toBe(0);
    expect(wrapIndex(3, 3)).toBe(0);
    expect(wrapIndex(4, 3)).toBe(1);
    expect(wrapIndex(-1, 3)).toBe(2);
    expect(wrapIndex(-4, 3)).toBe(2);
    expect(wrapIndex(2, 0)).toBe(0);
  });
});

describe('image variant grouping and status helpers', () => {
  it('groups root + variants sorted by position and includes missing self', () => {
    const root = makeImage({ id: 'img-root', position: 1 });
    const v1 = makeImage({ id: 'img-v1', position: 3, variant_of: 'img-root' });
    const v2 = makeImage({ id: 'img-v2', position: 2, variant_of: 'img-root' });
    const unrelated = makeImage({ id: 'img-x', position: 0 });
    const group = variantGroupFor(v1, [v1, unrelated, root, v2]);
    expect(group.map((image) => image.id)).toEqual(['img-root', 'img-v2', 'img-v1']);

    const standalone = makeImage({ id: 'solo', position: 9 });
    expect(variantGroupFor(standalone, [v1, root]).map((image) => image.id)).toEqual(['solo']);
  });

  it('labels statuses and aspect ratio without fabricated dimensions', () => {
    expect(imageStatusLabel('queued')).toBe('Queued');
    expect(imageStatusLabel('generating')).toBe('Generating');
    expect(imageStatusLabel('ready')).toBe('Ready');
    expect(imageStatusLabel('error')).toBe('Error');
    expect(imageStatusLabel('cancelled')).toBe('Cancelled');
    expect(imageStatusSeverity('error')).toBe('danger');
    expect(imageStatusSeverity('ready')).toBe('success');
    expect(imageAspectRatio({ width: 512, height: 768 })).toBe('512 / 768');
    expect(imageAspectRatio({ width: 0, height: 768 })).toBe('1 / 1');
    expect(imageAspectRatio({ width: 512, height: 0 })).toBe('1 / 1');
  });
});

describe('media panel turn grouping', () => {
  const turns = [makeTurn(0, 'b0', ['b0', 'r0']), makeTurn(1, 'b1', ['b1', 'r1'])];

  it('anchors images to the turn owning the anchor row or boundary id', () => {
    const images = [
      makeImage({ id: 'i1', position: 1, anchor_turn_id: 'r0' }),
      makeImage({ id: 'i2', position: 2, anchor_turn_id: 'b0' }),
      makeImage({ id: 'i3', position: 3, anchor_turn_id: 'b1' }),
      makeImage({ id: 'i4', position: 4 }),
      makeImage({ id: 'i5', position: 5, anchor_turn_id: 'gone' }),
    ];
    const groups = groupImagesByTurn(images, turns);
    expect(groups.map((group) => group.key)).toEqual([
      'turn:turn-0',
      'turn:turn-1',
      'anchor:gone',
      'unanchored',
    ]);
    expect(groups[0]?.turnOrdinal).toBe(0);
    expect(groups[0]?.images.map((image) => image.id)).toEqual(['i1', 'i2']);
    expect(groups[1]?.images.map((image) => image.id)).toEqual(['i3']);
    expect(groups[2]?.turnKey).toBeNull();
    expect(groups[3]?.anchorTurnId).toBeNull();
    expect(groups[3]?.images.map((image) => image.id)).toEqual(['i4']);
  });

  it('counts statuses for strip summaries', () => {
    expect(
      imageStatusCounts([
        makeImage({ id: 'a', status: 'ready' }),
        makeImage({ id: 'b', status: 'queued' }),
        makeImage({ id: 'c', status: 'generating' }),
        makeImage({ id: 'd', status: 'error' }),
        makeImage({ id: 'e', status: 'cancelled' }),
      ]),
    ).toEqual({ total: 5, ready: 1, pending: 2, failed: 1 });
  });
});
