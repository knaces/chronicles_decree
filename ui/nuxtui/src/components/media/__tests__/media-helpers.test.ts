import { describe, expect, it } from 'vitest';
import type { ImageRow, Row, TurnVM } from '@/stores';
import {
  ANCHOR_DETACHED_VALUE,
  anchorFromSelection,
  anchorLabel,
  anchorSelectionValue,
  aspectRatio,
  buildAnchorOptions,
  buildMoveNeighborOptions,
  buildRegenerateOverrides,
  canMutateImage,
  clampPan,
  clampZoom,
  compareImages,
  groupImagesByTurn,
  groupRootId,
  groupVariantImages,
  imageAriaLabel,
  imageErrorLabel,
  imageUrlWithRetry,
  isImageActive,
  moveNeighborValue,
  nextZoom,
  parseMoveNeighborValue,
  regenDraftFromImage,
  sortImages,
  statusLabel,
  variantGroup,
  variantGroupSize,
  wrapIndex,
  galleryTurnLabel,
  galleryTurns,
  turnLocation,
} from '../media-helpers';

const TIMESTAMP = Date.parse('2026-01-01T00:00:00.000Z');

function makeImage(overrides: Partial<ImageRow> & { id: string }): ImageRow {
  return {
    position: 0,
    anchor_turn_id: null,
    cfg: 0,
    created_at: TIMESTAMP,
    error: '',
    focus: '',
    height: 512,
    mime: 'image/png',
    model: '',
    negative: '',
    origin: 'scene',
    prompt: `Prompt ${overrides.id}`,
    provider: '',
    revision: 1,
    seed: 0,
    status: 'ready',
    steps: 0,
    updated_at: TIMESTAMP,
    variant_of: '',
    width: 512,
    ...overrides,
  } as ImageRow;
}

function makeRow(overrides: Partial<Row> & { id: string; position: number }): Row {
  return {
    parent: '',
    role: 'assistant',
    author: 'Aria',
    member_id: '',
    text: `Text ${overrides.id}`,
    origin: '',
    meta: {},
    turn_ordinal: 1,
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
    revision: 1,
    ...overrides,
  } as Row;
}

function makeTurn(
  key: string,
  turnOrdinal: number,
  rows: Row[],
  boundary: Row | null = null,
): TurnVM {
  return {
    key,
    turnOrdinal,
    boundary,
    rows,
    tailRows: rows.filter((row) => row.id !== boundary?.id),
    isTail: false,
    orphan: false,
    liveStages: [],
    hasLive: false,
  };
}

describe('media sorting, variant groups, and aspect ratio', () => {
  it('sorts by position then id and resolves the variant root', () => {
    const images = [
      makeImage({ id: 'b', position: 2 }),
      makeImage({ id: 'a', position: 2 }),
      makeImage({ id: 'c', position: 1 }),
    ];
    expect(sortImages(images).map((image) => image.id)).toEqual(['c', 'a', 'b']);
    expect(compareImages({ id: 'a', position: 1 }, { id: 'b', position: 1 })).toBeLessThan(0);

    expect(groupRootId(makeImage({ id: 'root' }))).toBe('root');
    expect(groupRootId(makeImage({ id: 'v1', variant_of: 'root' }))).toBe('root');
  });

  it('returns the sorted variant group with index/count and sizes', () => {
    const images = [
      makeImage({ id: 'root', position: 1 }),
      makeImage({ id: 'v2', position: 4, variant_of: 'root' }),
      makeImage({ id: 'v1', position: 2, variant_of: 'root' }),
      makeImage({ id: 'other', position: 3 }),
    ];
    const group = variantGroup(images, 'v2');
    expect(group.rootId).toBe('root');
    expect(group.images.map((image) => image.id)).toEqual(['root', 'v1', 'v2']);
    expect(group.index).toBe(2);
    expect(group.count).toBe(3);
    expect(variantGroupSize(images, 'v1')).toBe(3);
    expect(variantGroupSize(images, 'other')).toBe(1);
    expect(variantGroup(images, 'missing')).toEqual({ rootId: '', images: [], index: 0, count: 0 });

    const grouped = groupVariantImages(images);
    expect(grouped.map((entry) => entry.rootId)).toEqual(['root', 'other']);
    expect(grouped[0]?.images.map((image) => image.id)).toEqual(['root', 'v1', 'v2']);
  });

  it('wraps variant indexes and computes safe aspect ratios', () => {
    expect(wrapIndex(0, 3)).toBe(0);
    expect(wrapIndex(-1, 3)).toBe(2);
    expect(wrapIndex(4, 3)).toBe(1);
    expect(wrapIndex(2, 0)).toBe(0);

    expect(aspectRatio(makeImage({ id: 'a', width: 1024, height: 512 }))).toBe('1024 / 512');
    expect(aspectRatio(makeImage({ id: 'a', width: 0, height: 512 }))).toBe('1 / 1');
    expect(aspectRatio(makeImage({ id: 'a', width: 512, height: -1 }))).toBe('1 / 1');
  });
});

describe('status and URL helpers', () => {
  it('labels every status and detects active rows', () => {
    expect(statusLabel('queued')).toBe('Queued');
    expect(statusLabel('generating')).toBe('Generating');
    expect(statusLabel('ready')).toBe('Ready');
    expect(statusLabel('error')).toBe('Failed');
    expect(statusLabel('cancelled')).toBe('Cancelled');
    expect(statusLabel('custom')).toBe('custom');

    expect(isImageActive(makeImage({ id: 'a', status: 'queued' }))).toBe(true);
    expect(isImageActive(makeImage({ id: 'a', status: 'generating' }))).toBe(true);
    expect(isImageActive(makeImage({ id: 'a', status: 'ready' }))).toBe(false);
    expect(canMutateImage(makeImage({ id: 'a', status: 'ready' }))).toBe(true);
    expect(canMutateImage(makeImage({ id: 'a', status: 'generating' }))).toBe(false);
  });

  it('builds error labels and aria labels with status plus prompt/id', () => {
    expect(imageErrorLabel(makeImage({ id: 'a', error: '' }))).toBe('Generation failed');
    expect(imageErrorLabel(makeImage({ id: 'a', error: '  provider down ' }))).toBe('provider down');
    expect(imageAriaLabel(makeImage({ id: 'a', status: 'ready', prompt: 'Sunset' }))).toBe(
      'Image Ready: Sunset',
    );
    expect(imageAriaLabel(makeImage({ id: 'a', status: 'queued', prompt: '' }))).toBe(
      'Image Queued: a',
    );
  });

  it('appends retry queries without breaking existing query strings', () => {
    expect(imageUrlWithRetry('/chats/c1/images/i1/bytes', 0)).toBe('/chats/c1/images/i1/bytes');
    expect(imageUrlWithRetry('/chats/c1/images/i1/bytes', 2)).toBe(
      '/chats/c1/images/i1/bytes?retry=2',
    );
    expect(imageUrlWithRetry('/x/bytes?token=a', 1)).toBe('/x/bytes?token=a&retry=1');
    expect(imageUrlWithRetry('/x/bytes?', 1)).toBe('/x/bytes?retry=1');
    expect(imageUrlWithRetry(null, 3)).toBe('');
  });
});

describe('turn grouping for chat.media', () => {
  const turn1Boundary = makeRow({ id: 'b1', position: 1, role: 'user' });
  const turn1Row = makeRow({ id: 'r1', position: 2 });
  const turn2Boundary = makeRow({ id: 'b2', position: 5, role: 'user' });
  const turn2Row = makeRow({ id: 'r2', position: 6 });
  const turns = [
    makeTurn('turn-a', 1, [turn1Boundary, turn1Row], turn1Boundary),
    makeTurn('turn-b', 2, [turn2Boundary, turn2Row], turn2Boundary),
  ];

  it('groups by turn (boundary or row anchor), key/label/openTurn, and orders groups', () => {
    const images = [
      makeImage({ id: 'un-b', position: 9, anchor_turn_id: null }),
      makeImage({ id: 'anchor-2', position: 8, anchor_turn_id: 'ghost' }),
      makeImage({ id: 'turn2', position: 7, anchor_turn_id: 'r2' }),
      makeImage({ id: 'turn1', position: 3, anchor_turn_id: 'b1' }),
      makeImage({ id: 'anchor-1', position: 4, anchor_turn_id: 'missing' }),
      makeImage({ id: 'un-a', position: 0, anchor_turn_id: '' }),
    ];
    const groups = groupImagesByTurn(images, turns);
    expect(groups.map((group) => group.key)).toEqual([
      'turn:turn-a',
      'turn:turn-b',
      'anchor:ghost',
      'anchor:missing',
      'unanchored',
    ]);
    expect(groups.map((group) => group.label)).toEqual([
      'Turn 1',
      'Turn 2',
      'Anchored to ghost',
      'Anchored to missing',
      'Unanchored images',
    ]);
    expect(groups.map((group) => group.count)).toEqual([1, 1, 1, 1, 2]);
    expect(groups[0]).toMatchObject({
      turnKey: 'turn-a',
      turnOrdinal: 1,
      anchorTurnId: 'b1',
      openTurn: { rowId: 'b1', turnOrdinal: 1 },
    });
    expect(groups[1]).toMatchObject({
      turnKey: 'turn-b',
      turnOrdinal: 2,
      anchorTurnId: 'r2',
      openTurn: { rowId: 'r2', turnOrdinal: 2 },
    });
    expect(groups[2]?.openTurn).toBeNull();
    expect(groups[2]?.turnOrdinal).toBeNull();
    expect(groups[4]?.openTurn).toBeNull();
    expect(groups[4]?.anchorTurnId).toBeNull();
    // Images within a group sort by position then id.
    expect(groups[4]?.images.map((image) => image.id)).toEqual(['un-a', 'un-b']);
  });

  it('returns an empty list when there are no images', () => {
    expect(groupImagesByTurn([], turns)).toEqual([]);
  });
});

describe('anchor and move neighbor helpers', () => {
  const b1 = makeRow({ id: 'b1', position: 1, text: 'First user message' });
  const r1 = makeRow({ id: 'r1', position: 2, text: 'Reply text' });
  const b2 = makeRow({ id: 'b2', position: 5, text: 'Second user message' });
  const turns = [
    makeTurn('turn-a', 1, [b1, r1], b1),
    makeTurn('turn-b', 2, [b2], b2),
  ];

  it('builds anchor options and labels and converts selections', () => {
    expect(buildAnchorOptions(turns)).toEqual([
      { value: 'b1', label: 'Turn 1 - First user message' },
      { value: 'b2', label: 'Turn 2 - Second user message' },
    ]);
    expect(anchorLabel(turns, null)).toBe('Detached');
    expect(anchorLabel(turns, '')).toBe('Detached');
    expect(anchorLabel(turns, 'b2')).toBe('Turn 2');
    expect(anchorLabel(turns, 'r1')).toBe('Turn 1');
    expect(anchorLabel(turns, 'ghost')).toBe('A message not loaded here');

    expect(anchorSelectionValue(null)).toBe(ANCHOR_DETACHED_VALUE);
    expect(anchorSelectionValue('b1')).toBe('b1');
    expect(anchorFromSelection(ANCHOR_DETACHED_VALUE)).toBeNull();
    expect(anchorFromSelection('')).toBeNull();
    expect(anchorFromSelection('b1')).toBe('b1');
  });

  it('builds move neighbor options excluding self and parses select values', () => {
    const images = [
      makeImage({ id: 'self', position: 3, prompt: 'Self prompt' }),
      makeImage({ id: 'img-b', position: 6, prompt: 'Second image prompt here' }),
      makeImage({ id: 'img-a', position: 2, prompt: 'First image' }),
    ];
    const options = buildMoveNeighborOptions(images, turns, 'self');
    expect(options.map((option) => option.value)).toEqual([
      moveNeighborValue('image', 'img-a'),
      moveNeighborValue('image', 'img-b'),
      'row:b1',
      'row:r1',
      'row:b2',
    ]);
    expect(options.map((option) => option.kind)).toEqual(['image', 'image', 'row', 'row', 'row']);
    expect(options[0]?.label).toBe('Picture 1 - First image');
    expect(options[2]?.label).toBe('Turn 1, reply - First user message');
    expect(options.some((option) => option.id === 'self')).toBe(false);

    expect(parseMoveNeighborValue('row:b1')).toEqual({ kind: 'row', id: 'b1' });
    expect(parseMoveNeighborValue('image:img-a')).toEqual({ kind: 'image', id: 'img-a' });
    expect(parseMoveNeighborValue('image:a:b')).toEqual({ kind: 'image', id: 'a:b' });
    expect(parseMoveNeighborValue('')).toBeNull();
    expect(parseMoveNeighborValue('turn:b1')).toBeNull();
    expect(parseMoveNeighborValue('row:')).toBeNull();
    expect(parseMoveNeighborValue(null)).toBeNull();
  });
});

describe('lightbox zoom and pan helpers', () => {
  it('clamps zoom to 1..8 and steps by 1.25', () => {
    expect(clampZoom(0.25)).toBe(1);
    expect(clampZoom(42)).toBe(8);
    expect(clampZoom(Number.NaN)).toBe(1);
    expect(clampZoom(2)).toBe(2);

    expect(nextZoom(1, 1)).toBe(1.25);
    expect(nextZoom(1.25, -1)).toBe(1);
    expect(nextZoom(1, -1)).toBe(1);
    expect(nextZoom(8, 1)).toBe(8);
    expect(nextZoom(Number.NaN, 1)).toBe(1.25);
  });

  it('clamps pan to zero at zoom 1 and to a zoom-scaled bound above', () => {
    expect(clampPan(50, -50, 1)).toEqual({ x: 0, y: 0 });
    expect(clampPan(50, -50, 2)).toEqual({ x: 50, y: -50 });
    // limit = (2 - 1) * 240 = 240
    expect(clampPan(500, -500, 2)).toEqual({ x: 240, y: -240 });
    expect(clampPan(Number.NaN, 10, 2)).toEqual({ x: 0, y: 10 });
  });
});

describe('regenerate override helpers', () => {
  const image = makeImage({
    id: 'a',
    prompt: 'Base prompt',
    negative: 'blurry',
    focus: 'face',
  });

  it('prefills metadata and leaves numeric overrides empty (inherit)', () => {
    const draft = regenDraftFromImage(image);
    expect(draft).toEqual({
      prompt: 'Base prompt',
      negative: 'blurry',
      focus: 'face',
      width: '',
      height: '',
      seed: '',
      steps: '',
      cfg: '',
    });
    expect(buildRegenerateOverrides(draft)).toEqual({
      ok: true,
      overrides: { prompt: 'Base prompt', negative: 'blurry', focus: 'face' },
      errors: {},
    });
  });

  it('includes valid numeric overrides and accepts zero seed and float cfg', () => {
    const result = buildRegenerateOverrides({
      prompt: 'P',
      negative: '',
      focus: '',
      width: '1024',
      height: '768',
      seed: '0',
      steps: '24',
      cfg: '7.5',
    });
    expect(result.ok).toBe(true);
    expect(result.overrides).toEqual({
      prompt: 'P',
      negative: '',
      focus: '',
      width: 1024,
      height: 768,
      seed: 0,
      steps: 24,
      cfg: 7.5,
    });
    expect(result.errors).toEqual({});
  });

  it('reports per-field errors for invalid numeric inputs', () => {
    const result = buildRegenerateOverrides({
      prompt: 'P',
      negative: '',
      focus: '',
      width: '0',
      height: '1.5',
      seed: '-2',
      steps: 'abc',
      cfg: '0',
    });
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual({
      width: 'Width must be a positive whole number',
      height: 'Height must be a positive whole number',
      seed: 'Seed must be a non-negative whole number',
      steps: 'Steps must be a positive whole number',
      cfg: 'CFG must be a positive number',
    });
    expect(result.overrides).toEqual({ prompt: 'P', negative: '', focus: '' });
  });
});

describe('galleryTurns', () => {
  it('orders turns by their pictures, unloaded ones first and unanchored last', () => {
    const image = (id: string, position: number, anchor: string | null) =>
      ({ id, position, anchor_turn_id: anchor }) as never;
    const turns = [{ key: 't5', turnOrdinal: 5, boundary: { id: 'r5' }, rows: [] }] as never;
    const groups = galleryTurns(
      [image('c', 9, null), image('b', 5, 'r5'), image('a', 1, 'gone')],
      turns,
    );
    expect(groups.map(galleryTurnLabel)).toEqual(['Turn not loaded', 'Turn 5', 'Unanchored images']);
    expect(turnLocation('c 1', { rowId: 'r5', turnOrdinal: 5 })).toEqual({
      path: '/chat/c%201',
      query: { turn: '5', row: 'r5' },
    });
  });
});
