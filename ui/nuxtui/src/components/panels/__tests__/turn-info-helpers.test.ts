import { describe, expect, it } from 'vitest';
import type { Row, TurnVM } from '@/stores';
import type { Block, PromptContextResponse } from '@/contracts/wire.generated';
import {
  turnBlockSummary,
  turnContextBlocks,
  turnGroupingLabel,
  turnMainBlocks,
  turnOverviewRows,
  turnRowMetaRows,
  turnRowViewModels,
} from '../turn-info-helpers';

const TIMESTAMP = Date.parse('2026-01-01T12:00:00.000Z');

function row(overrides: Partial<Row> & { id: string; position: number }): Row {
  return {
    parent: '',
    role: 'assistant',
    author: 'Aria',
    member_id: '',
    text: `Message ${overrides.id}`,
    origin: '',
    meta: { phase: 'reply' },
    turn_ordinal: 2,
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP + 1000,
    revision: 3,
    variants: [],
    variant_index: 0,
    ...overrides,
  } as Row;
}

function turn(overrides: Partial<TurnVM> = {}): TurnVM {
  const boundary = row({ id: 'b1', position: 1, role: 'user', author: 'Reader' });
  const reply = row({ id: 'a2', position: 2, variants: ['one', 'two', 'three'], variant_index: 1 });
  return {
    key: 'boundary:b1',
    turnOrdinal: 2,
    boundary,
    rows: [boundary, reply],
    tailRows: [reply],
    isTail: false,
    orphan: false,
    liveStages: [],
    hasLive: false,
    ...overrides,
  };
}

function block(overrides: Partial<Block> = {}): Block {
  return {
    section: 'scroll',
    source: 'chat-turn',
    name: 'Turn block',
    role: 'assistant',
    scope: ['user'],
    member: 'm1',
    turn_id: 'a2',
    tokens: 42,
    compressed: false,
    text: 'Body',
    ...overrides,
  };
}

function preview(overrides: Partial<PromptContextResponse> = {}): PromptContextResponse {
  return {
    chat_id: 'c1',
    blocks: [],
    main: [],
    party_prompts: {},
    prefix_hash: '',
    previous_response_id: '',
    prompt_cache_key: '',
    token_estimate: 0,
    warnings: [],
    ...overrides,
  };
}

describe('turn info overview and row helpers', () => {
  it('labels grouping variants for greeting, boundary, orphan, and missing boundaries', () => {
    expect(turnGroupingLabel(turn())).toBe('Boundary + tail');
    expect(
      turnGroupingLabel(
        turn({
          boundary: row({ id: 'g1', position: 0, origin: 'greeting' }),
        }),
      ),
    ).toBe('Greeting');
    expect(turnGroupingLabel(turn({ boundary: null, orphan: true }))).toBe('Ungrouped tail');
    expect(turnGroupingLabel(turn({ boundary: null, orphan: false }))).toBe('No boundary');
  });

  it('builds overview rows with counts, positions, variants, live stages, and a valid anchor', () => {
    const rows = turnOverviewRows(
      turn({
        turnOrdinal: 4,
        isTail: true,
        liveStages: [{ id: 's1' } as never],
      }),
      'c1',
      'a2',
    );
    const byKey = Object.fromEntries(rows.map((entry) => [entry.key, entry]));
    expect(byKey.chat?.value).toBe('Untitled chat');
    expect(byKey.ordinal?.value).toBe('4');
    expect(byKey.key?.value).toBe('boundary:b1');
    expect(byKey.grouping?.value).toBe('Boundary + tail');
    expect(byKey.boundary?.value).toBe('Reader, position 1');
    expect(byKey.tail?.value).toBe('Current tail');
    expect(byKey.rows?.value).toBe('2 total (1 tail)');
    expect(byKey.positions?.value).toBe('1 to 2');
    expect(byKey.variants?.value).toBe('1');
    expect(byKey.live?.value).toBe('1');
    expect(byKey.anchored?.value).toBe('Aria, position 2');

    // Anchors not in the turn and absent chat ids are omitted.
    const plain = turnOverviewRows(turn(), null, 'missing-row');
    expect(plain.some((entry) => entry.key === 'chat')).toBe(false);
    expect(plain.some((entry) => entry.key === 'anchored')).toBe(false);
    expect(plain.some((entry) => entry.key === 'live')).toBe(false);
    const empty = turnOverviewRows(turn({ rows: [], tailRows: [] }));
    expect(empty.find((entry) => entry.key === 'positions')).toBeUndefined();
  });

  it('builds row metadata with optional member/parent/job fields and safe fallbacks', () => {
    const full = Object.fromEntries(
      turnRowMetaRows(
        row({
          id: 'a2',
          position: 5,
          author: 'Aria',
          role: 'assistant',
          origin: 'party',
          member_id: 'm1',
          parent: 'b1',
          meta: { phase: 'party', job_id: 'job-7' },
          revision: 6,
        }),
      ).map((entry) => [entry.key, entry]),
    );
    expect(full.id?.value).toBe('a2');
    expect(full.author?.value).toBe('Aria');
    expect(full.role?.value).toBe('assistant');
    expect(full.origin?.value).toBe('party');
    expect(full.member?.value).toBe('m1');
    expect(full.parent?.value).toBe('b1');
    expect(full.position?.value).toBe('5');
    expect(full.revision?.value).toBe('6');
    expect(full.job_id?.value).toBe('job-7');
    expect(full.job_id?.mono).toBe(true);
    expect(full.phase?.value).toBe('party');

    const minimal = Object.fromEntries(
      turnRowMetaRows(
        row({
          id: 'a3',
          position: 1,
          author: '',
          role: '',
          origin: '',
          meta: {},
          created_at: 0,
          updated_at: 0,
        }),
      ).map((entry) => [entry.key, entry]),
    );
    expect(minimal.member).toBeUndefined();
    expect(minimal.parent).toBeUndefined();
    expect(minimal.author?.value).toBe('none');
    expect(minimal.role?.value).toBe('none');
    expect(minimal.origin?.value).toBe('none');
    expect(minimal.job_id?.value).toBe('none');
    expect(minimal.job_id?.mono).toBe(false);
    expect(minimal.phase?.value).toBe('none');
    expect(minimal.created_at?.value).toBe('unknown');
    expect(minimal.updated_at?.value).toBe('unknown');
  });

  it('builds row views with boundary, anchor, badges, and variant selection', () => {
    const views = turnRowViewModels(turn(), 'a2');
    expect(views.map((view) => view.row.id)).toEqual(['b1', 'a2']);
    expect(views[0]).toMatchObject({
      speaker: 'Reader',
      boundary: true,
      anchored: false,
      variant: null,
    });
    expect(views[0]!.badges.map((badge) => badge.label)).toContain('User');
    expect(views[1]).toMatchObject({
      speaker: 'Aria',
      boundary: false,
      anchored: true,
    });
    expect(views[1]!.variant).toEqual({ selected: 2, total: 3 });

    // A row without alternatives reports no variant.
    const plain = turnRowViewModels(turn({ rows: [row({ id: 'b1', position: 1 }), row({ id: 'a2', position: 2 })] }), '');
    expect(plain[1]!.variant).toBeNull();
    expect(plain[1]!.anchored).toBe(false);
  });
});

describe('turn info context helpers', () => {
  it('filters blocks and main blocks by turn row ids', () => {
    const p = preview({
      blocks: [
        block({ name: 'Boundary', turn_id: 'b1' }),
        block({ name: 'Reply', turn_id: 'a2' }),
        block({ name: 'Other', turn_id: 'other' }),
        block({ name: 'Untagged', turn_id: undefined }),
      ],
      main: [
        block({ name: 'Main reply', turn_id: 'a2' }),
        block({ name: 'Main other', turn_id: 'other' }),
      ],
    });
    const t = turn();
    expect(turnContextBlocks(p, t).map((entry) => entry.name)).toEqual(['Boundary', 'Reply']);
    expect(turnMainBlocks(p, t).map((entry) => entry.name)).toEqual(['Main reply']);
    expect(turnContextBlocks(null, t)).toEqual([]);
    expect(turnContextBlocks(p, null)).toEqual([]);
    expect(turnContextBlocks(p, turn({ rows: [], tailRows: [] }))).toEqual([]);
    expect(turnMainBlocks(null, t)).toEqual([]);
    expect(turnMainBlocks(p, turn({ rows: [] }))).toEqual([]);
  });

  it('summarizes count, token sum, compressed flags, and status text', () => {
    expect(turnBlockSummary([])).toEqual({
      blockCount: 0,
      tokenCount: 0,
      compressedCount: 0,
      status: 'No prompt blocks for this turn.',
    });
    expect(
      turnBlockSummary([
        block({ tokens: 10, compressed: false }),
        block({ tokens: 32, compressed: true }),
      ]),
    ).toEqual({
      blockCount: 2,
      tokenCount: 42,
      compressedCount: 1,
      status: '1 of 2 turn prompt blocks compressed.',
    });
    expect(turnBlockSummary([block({ tokens: 5, compressed: true })])).toEqual({
      blockCount: 1,
      tokenCount: 5,
      compressedCount: 1,
      status: '1 of 1 turn prompt block compressed.',
    });
    // Only explicit compressed=true flags count; missing flags stay uncompressed.
    expect(turnBlockSummary([block({ compressed: undefined, tokens: 7 })]).compressedCount).toBe(0);
  });
});
