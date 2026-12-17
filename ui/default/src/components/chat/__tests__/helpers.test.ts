import { describe, expect, it } from 'vitest';
import type { ImageRow, Row, TurnVM } from '@/stores';
import { parseGroupedPartyText } from '@/stores/chat-core';
import {
  compareConfirmCounts,
  countImagesInRange,
  extendContiguousSelection,
  groupImagesByTurn,
  initials,
  rangeBetween,
  rowBadges,
  selectionInfo,
  splitBadges,
  stageDisplayName,
  turnDeleteCounts,
  turnTailCounts,
} from '../chatHelpers';

const TIMESTAMP = Date.parse('2026-01-01T00:00:00.000Z');

function row(overrides: Partial<Row> & { id: string; position: number }): Row {
  return {
    parent: '',
    role: 'assistant',
    author: 'Assistant',
    member_id: '',
    text: `text ${overrides.id}`,
    origin: '',
    meta: { phase: 'reply' },
    turn_ordinal: 1,
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
    revision: 1,
    ...overrides,
  } as Row;
}

function image(overrides: Partial<ImageRow> & { id: string; position: number }): ImageRow {
  return {
    status: 'ready',
    origin: 'scene',
    prompt: `prompt ${overrides.id}`,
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
    updated_at: TIMESTAMP,
    variant_of: '',
    width: 512,
    created_at: TIMESTAMP,
    ...overrides,
  } as ImageRow;
}

function makeTurn(partial: Partial<TurnVM> & { key: string }): TurnVM {
  return {
    turnOrdinal: 1,
    boundary: null,
    rows: [],
    tailRows: [],
    isTail: false,
    orphan: false,
    liveStages: [],
    variantGroups: [],
    hasLive: false,
    ...partial,
  };
}

describe('badges and display helpers', () => {
  it('orders real badges and splits overflow', () => {
    const badges = rowBadges(
      row({
        id: 'r1',
        position: 1,
        origin: 'party',
        role: 'user',
        meta: { phase: 'continue' },
      }),
    );
    expect(badges.map((b) => b.label)).toEqual(['Party', 'User', 'Follow-up']);
    const split = splitBadges(badges, 2);
    expect(split.visible).toHaveLength(2);
    expect(split.hidden.map((b) => b.label)).toEqual(['Follow-up']);
  });

  it('derives speaker initials with fallbacks', () => {
    expect(initials('Ada Lovelace')).toBe('AL');
    expect(initials('Narrator')).toBe('NA');
    expect(initials('   ')).toBe('?');
  });

  it('uses roster member names for party stages', () => {
    const stage = {
      id: 's1',
      jobId: 'j1',
      kind: 'party' as const,
      state: 'streaming' as const,
      memberId: 'm1',
      position: 2,
      text: 'hi',
      error: null,
      code: null,
      provisional: true as const,
      author: 'm1',
      origin: 'party' as const,
      phase: 'party' as const,
      index: 0,
    };
    expect(stageDisplayName(stage, { m1: 'Mira' })).toBe('Mira');
    expect(stageDisplayName(stage)).toBe('m1');
    expect(stageDisplayName({ ...stage, kind: 'party_group' })).toBe('Party');
  });
});

describe('images grouped by turn', () => {
  const turns = [
    makeTurn({
      key: 'boundary:r1',
      boundary: row({ id: 'r1', position: 1, role: 'user', origin: '' }),
      rows: [row({ id: 'r1', position: 1, role: 'user' }), row({ id: 'r2', position: 2 })],
    }),
    makeTurn({
      key: 'boundary:r3',
      boundary: row({ id: 'r3', position: 3, role: 'user' }),
      rows: [row({ id: 'r3', position: 3, role: 'user' })],
    }),
  ];

  it('prefers anchor_turn_id and falls back to position interleaving', () => {
    const grouped = groupImagesByTurn(
      [
        image({ id: 'i1', position: 10, anchor_turn_id: 'r1' }),
        image({ id: 'i2', position: 2 }),
        image({ id: 'i3', position: 50 }),
        image({ id: 'i4', position: 1 }),
      ],
      turns,
    );
    expect(grouped['boundary:r1']?.map((img) => img.id)).toEqual(['i4', 'i2', 'i1']);
    expect(grouped['boundary:r3']?.map((img) => img.id)).toEqual(['i3']);
  });

  it('returns empty buckets for no images/turns', () => {
    expect(groupImagesByTurn([], turns)).toEqual({ 'boundary:r1': [], 'boundary:r3': [] });
    expect(groupImagesByTurn([image({ id: 'i1', position: 1 })], [])).toEqual({});
  });
});

describe('selection ranges and image counts', () => {
  const rows = [
    row({ id: 'a', position: 1 }),
    row({ id: 'b', position: 2 }),
    row({ id: 'c', position: 3 }),
    row({ id: 'd', position: 4 }),
  ];
  const images = [
    image({ id: 'img1', position: 2, anchor_turn_id: 'b' }),
    image({ id: 'img2', position: 9, anchor_turn_id: null }),
    image({ id: 'img3', position: 3, anchor_turn_id: 'a' }),
  ];

  it('computes the inclusive row id range', () => {
    expect(rangeBetween(rows, 'a', 'c')).toEqual(['a', 'b', 'c']);
    expect(rangeBetween(rows, 'c', 'a')).toEqual(['a', 'b', 'c']);
    expect(rangeBetween(rows, 'a', 'missing')).toEqual([]);
  });

  it('keeps selection contiguous when extending', () => {
    expect(extendContiguousSelection(rows, [], 'b')).toEqual(['b']);
    expect(extendContiguousSelection(rows, ['b'], 'd')).toEqual(['b', 'c', 'd']);
    expect(extendContiguousSelection(rows, ['b', 'c'], 'a')).toEqual(['a', 'b', 'c']);
    expect(extendContiguousSelection(rows, ['a', 'b'], 'b')).toEqual(['a']);
  });

  it('counts images by anchor or position within the range', () => {
    expect(countImagesInRange(images, 2, 3, ['b', 'c'])).toBe(2); // img1 anchored, img3 anchored to a (outside) but position 3
    expect(countImagesInRange(images, 1, 1, ['a'])).toBe(1); // img3 anchored to a
    expect(countImagesInRange(images, 4, 8, ['d'])).toBe(0);
  });

  it('resolves selection info for delete-range confirmation', () => {
    const info = selectionInfo(rows, ['b', 'c'], images);
    expect(info.selectedCount).toBe(2);
    expect(info.startPosition).toBe(2);
    expect(info.endPosition).toBe(3);
    expect(info.rangeRowIds).toEqual(['b', 'c']);
    expect(info.imageCount).toBe(2);
    expect(selectionInfo(rows, [], images).selectedCount).toBe(0);
  });
});

describe('confirm count snapshots', () => {
  const boundary = row({ id: 'u1', position: 1, role: 'user' });
  const primary = row({ id: 'a1', position: 2 });
  const party = row({ id: 'p1', position: 3, origin: 'party' });
  const turn = makeTurn({
    key: 'boundary:u1',
    boundary,
    rows: [boundary, primary, party],
    tailRows: [primary, party],
  });
  const turnImages = [
    image({ id: 'i1', position: 2, anchor_turn_id: 'u1' }),
    image({ id: 'i2', position: 7, anchor_turn_id: null }),
  ];

  it('snapshots tail counts by origin', () => {
    expect(turnTailCounts(turn, turnImages)).toEqual({
      rows: 2,
      primary: 1,
      party: 1,
      images: 1,
    });
    expect(turnDeleteCounts(turn, turnImages)).toEqual({ rows: 3, images: 1 });
  });

  it('compares counts and reports changes', () => {
    const shown = { rows: 2, images: 1 };
    expect(compareConfirmCounts(shown, { rows: 2, images: 1 })).toBeNull();
    const message = compareConfirmCounts(shown, { rows: 3, images: 1 });
    expect(message).toMatch(/rows 2 -> 3/);
    expect(compareConfirmCounts({ rows: 2 }, { rows: 2 }, ['rows'])).toBeNull();
  });
});

describe('grouped party text parser', () => {
  it('parses <turn character> sections and keeps unclosed tails streaming', () => {
    const complete = parseGroupedPartyText(
      '<turn character="Mira">Hello there.</turn><turn character="Orrin">Well met.</turn>',
    );
    expect(complete).toEqual([
      { character: 'Mira', text: 'Hello there.', complete: true },
      { character: 'Orrin', text: 'Well met.', complete: true },
    ]);
    const streaming = parseGroupedPartyText(
      '<turn character="Mira">Done.</turn><turn character="Orrin">Half a sen',
    );
    expect(streaming).toHaveLength(2);
    expect(streaming[0]?.complete).toBe(true);
    expect(streaming[1]).toEqual({
      character: 'Orrin',
      text: 'Half a sen',
      complete: false,
    });
  });

  it('returns plain text as one anonymous section and empty for empty text', () => {
    expect(parseGroupedPartyText('no tags here')).toEqual([
      { character: '', text: 'no tags here', complete: true },
    ]);
    expect(parseGroupedPartyText('')).toEqual([]);
  });
});
