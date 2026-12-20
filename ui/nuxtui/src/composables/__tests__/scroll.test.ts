import { describe, expect, it } from 'vitest';
import {
  LOAD_OLDER_THRESHOLD_PX,
  PIN_THRESHOLD_PX,
  VIRTUALIZE_THRESHOLD,
  VIRTUAL_TURN_GAP_PX,
  beginPrepend,
  capturePrependAnchor,
  classifyAddedImages,
  classifyRowIdentity,
  createPrependGate,
  endPrepend,
  findTurnIndexByTarget,
  isNearTop,
  isPinnedAtBottom,
  isPrependPending,
  pendingPrependCount,
  preserveAnchor,
  resolvePrependScrollTop,
  settlePrependBaseline,
  shouldVirtualizeTurns,
  showJumpToLatest,
  snapshotBelowTracker,
  snapshotRowIds,
  tailContentKey,
  tailLiveLength,
  trackNewBelow,
  trackNewBelowGated,
} from '../scroll';
import type { ScrollMetrics, TailRowLike, TailTurnLike, TurnTargetLike } from '../scroll';

function metrics(scrollHeight: number, scrollTop: number, clientHeight: number): ScrollMetrics {
  return { scrollHeight, scrollTop, clientHeight };
}

function row(id: string, position: number, text: string, updatedAt = 1000): TailRowLike {
  return { id, position, text, updated_at: updatedAt };
}

function turn(
  key: string,
  rows: TailRowLike[],
  liveStages: TailTurnLike['liveStages'] = [],
): TailTurnLike {
  return { key, rows, liveStages };
}

describe('scroll thresholds', () => {
  it('exposes the default pin and older-load thresholds', () => {
    expect(PIN_THRESHOLD_PX).toBe(48);
    expect(LOAD_OLDER_THRESHOLD_PX).toBe(120);
  });

  it('is pinned at bottom within 48px of the end', () => {
    expect(isPinnedAtBottom(metrics(1000, 500, 500))).toBe(true);
    expect(isPinnedAtBottom(metrics(1000, 452, 500))).toBe(true);
    expect(isPinnedAtBottom(metrics(1000, 451, 500))).toBe(false);
    expect(isPinnedAtBottom(metrics(1000, 0, 500))).toBe(false);
  });

  it('is near the top at or above scrollTop 120', () => {
    expect(isNearTop(metrics(1000, 0, 500))).toBe(true);
    expect(isNearTop(metrics(1000, 120, 500))).toBe(true);
    expect(isNearTop(metrics(1000, 121, 500))).toBe(false);
  });
});

describe('anchor preservation', () => {
  it('shifts scrollTop by the height delta', () => {
    expect(preserveAnchor(120, 600, 900)).toBe(420);
    expect(preserveAnchor(200, 900, 600)).toBe(-100);
    expect(preserveAnchor(0, 500, 500)).toBe(0);
  });
});

describe('tail-only content key', () => {
  const baseTurn = turn(
    'boundary:u1',
    [row('u1', 1, 'hello'), row('a1', 2, 'reply', 2000)],
    [{ text: 'hmm' }],
  );
  const base = tailContentKey({ turn: baseTurn, imageCount: 1 });

  it('keys on the last turn key, last row, live length, and image count', () => {
    expect(base).toBe('boundary:u1:a1:5:2000:3:1');
  });

  it('is unchanged by prepended/non-tail rows and row array order', () => {
    const prepended = turn(
      'boundary:u1',
      [row('older', 0, 'ancient'), row('u1', 1, 'hello'), row('a1', 2, 'reply', 2000)],
      [{ text: 'hmm' }],
    );
    expect(tailContentKey({ turn: prepended, imageCount: 1 })).toBe(base);
    const reversed = turn(
      'boundary:u1',
      [row('a1', 2, 'reply', 2000), row('u1', 1, 'hello')],
      [{ text: 'hmm' }],
    );
    expect(tailContentKey({ turn: reversed, imageCount: 1 })).toBe(base);
  });

  it('changes on last-row edits, live text growth, and images', () => {
    const editedText = turn(
      'boundary:u1',
      [row('u1', 1, 'hello'), row('a1', 2, 'reply!', 2000)],
      [{ text: 'hmm' }],
    );
    expect(tailContentKey({ turn: editedText, imageCount: 1 })).not.toBe(base);
    const editedAt = turn(
      'boundary:u1',
      [row('u1', 1, 'hello'), row('a1', 2, 'reply', 2001)],
      [{ text: 'hmm' }],
    );
    expect(tailContentKey({ turn: editedAt, imageCount: 1 })).not.toBe(base);
    const renamedRow = turn(
      'boundary:u1',
      [row('u1', 1, 'hello'), row('a2', 2, 'reply', 2000)],
      [{ text: 'hmm' }],
    );
    expect(tailContentKey({ turn: renamedRow, imageCount: 1 })).not.toBe(base);
    const liveGrown = turn(
      'boundary:u1',
      [row('u1', 1, 'hello'), row('a1', 2, 'reply', 2000)],
      [{ text: 'hmm' }, { text: 'more' }],
    );
    expect(tailContentKey({ turn: liveGrown, imageCount: 1 })).not.toBe(base);
    expect(tailContentKey({ turn: baseTurn, imageCount: 2 })).not.toBe(base);
    expect(tailContentKey({ turn: { ...baseTurn, key: 'boundary:u2' }, imageCount: 1 })).not.toBe(base);
  });

  it('handles empty chats', () => {
    expect(tailContentKey({ turn: null, imageCount: 0 })).toBe('::0:0');
    expect(tailContentKey({ turn: undefined, imageCount: 2 })).toBe('::0:2');
  });

  it('tailLiveLength is the single live-length owner used by the content key', () => {
    expect(tailLiveLength(null)).toBe(0);
    expect(tailLiveLength(undefined)).toBe(0);
    expect(tailLiveLength(turn('t1', []))).toBe(0);
    expect(tailLiveLength(turn('t1', [], [{ text: 'abc' }, { text: 'de' }]))).toBe(5);
    expect(tailLiveLength(turn('t1', [], [{ text: undefined }, { text: 'xy' }]))).toBe(2);
    const tailTurn = turn('t1', [row('a1', 1, 'hi')], [{ text: 'abc' }, { text: 'de' }]);
    expect(tailContentKey({ turn: tailTurn, imageCount: 0 })).toBe(
      `t1:a1:2:1000:${tailLiveLength(tailTurn)}:0`,
    );
    expect(tailContentKey({ turn: tailTurn, imageCount: -3 })).toBe(
      `t1:a1:2:1000:${tailLiveLength(tailTurn)}:0`,
    );
    expect(tailContentKey({ turn: tailTurn, imageCount: Number.NaN })).toBe(
      `t1:a1:2:1000:${tailLiveLength(tailTurn)}:0`,
    );
  });
});

describe('older-history image prepend classification', () => {
  const older = { id: 'img-old', position: 2 };
  const tail = { id: 'img-tail', position: 10 };

  it('classifies images below the previous oldest position as prepends and above as tail', () => {
    const added = classifyAddedImages(
      [tail],
      [older, tail, { id: 'img-new', position: 20 }, { id: 'img-equal', position: 10 }],
    );
    expect(added.prepended.map((image) => image.id)).toEqual(['img-old']);
    expect(added.tail.map((image) => image.id)).toEqual(['img-new']);
    expect(added.neutral.map((image) => image.id)).toEqual(['img-equal']);
  });

  it('treats an empty previous page as new tail content and ignores existing ids', () => {
    const fresh = classifyAddedImages([], [tail]);
    expect(fresh.prepended).toEqual([]);
    expect(fresh.tail.map((image) => image.id)).toEqual(['img-tail']);
    expect(fresh.neutral).toEqual([]);
    const unchanged = classifyAddedImages([tail], [tail]);
    expect(unchanged.prepended).toEqual([]);
    expect(unchanged.tail).toEqual([]);
    expect(unchanged.neutral).toEqual([]);
  });

  it('treats equal-to-oldest and non-finite positions as neutral no-ops (never tail or prepend)', () => {
    const added = classifyAddedImages(
      [tail],
      [
        { id: 'img-equal', position: 10 },
        { id: 'img-bad', position: Number.NaN },
        { id: 'img-inf', position: Number.POSITIVE_INFINITY },
      ],
    );
    expect(added.prepended).toEqual([]);
    expect(added.tail).toEqual([]);
    expect(added.neutral.map((image) => image.id)).toEqual(['img-equal', 'img-bad', 'img-inf']);
  });

  it('treats non-finite positions as neutral even on an empty previous page', () => {
    const fresh = classifyAddedImages(
      [],
      [
        { id: 'img-finite', position: 5 },
        { id: 'img-bad', position: Number.NaN },
      ],
    );
    expect(fresh.prepended).toEqual([]);
    expect(fresh.tail.map((image) => image.id)).toEqual(['img-finite']);
    expect(fresh.neutral.map((image) => image.id)).toEqual(['img-bad']);
  });

  it('handles negative finite positions and non-finite previous positions safely', () => {
    const added = classifyAddedImages(
      [
        { id: 'old-a', position: Number.NaN },
        { id: 'old-b', position: 0 },
      ],
      [
        { id: 'img-old', position: -5 },
        { id: 'img-tail', position: 1 },
      ],
    );
    expect(added.prepended.map((image) => image.id)).toEqual(['img-old']);
    expect(added.tail.map((image) => image.id)).toEqual(['img-tail']);
    expect(added.neutral).toEqual([]);
  });
});

describe('new-below tracker', () => {
  it('snapshots seen counters with a zeroed count', () => {
    expect(snapshotBelowTracker(2, 1, 0)).toEqual({
      seenRows: 2,
      seenImages: 1,
      seenLiveLength: 0,
      liveCounted: false,
      liveMerged: false,
      count: 0,
    });
    expect(snapshotBelowTracker(['a', 'b'], ['i1'], 10)).toEqual({
      seenRows: 2,
      seenImages: 1,
      seenLiveLength: 10,
      liveCounted: false,
      liveMerged: false,
      count: 0,
    });
  });

  it('adds appended rows and images to the count', () => {
    const start = snapshotBelowTracker(2, 1, 0);
    const rowsAdded = trackNewBelow(start, { rows: 4, images: 1, liveLength: 0 });
    expect(rowsAdded).toEqual({
      seenRows: 4,
      seenImages: 1,
      seenLiveLength: 0,
      liveCounted: false,
      liveMerged: false,
      count: 2,
    });
    const imagesAdded = trackNewBelow(start, { rows: 2, images: 3, liveLength: 0 });
    expect(imagesAdded.count).toBe(2);
    expect(imagesAdded.seenImages).toBe(3);
    const both = trackNewBelow(start, { rows: 4, images: 3, liveLength: 0 });
    expect(both.count).toBe(4);
    const fromArrays = trackNewBelow(snapshotBelowTracker(['a'], ['i'], 0), {
      rows: ['a', 'b'],
      images: ['i'],
      liveLength: 0,
    });
    expect(fromArrays.count).toBe(1);
  });

  it('counts live text growth as one item until commit', () => {
    const start = snapshotBelowTracker(0, 0, 0);
    const firstDelta = trackNewBelow(start, { rows: 0, images: 0, liveLength: 10 });
    expect(firstDelta).toEqual({
      seenRows: 0,
      seenImages: 0,
      seenLiveLength: 10,
      liveCounted: true,
      liveMerged: false,
      count: 1,
    });
    const moreDelta = trackNewBelow(firstDelta, { rows: 0, images: 0, liveLength: 25 });
    expect(moreDelta).toEqual({
      seenRows: 0,
      seenImages: 0,
      seenLiveLength: 25,
      liveCounted: true,
      liveMerged: false,
      count: 1,
    });
  });

  it('merges live growth into committed rows/images by subtracting the live item', () => {
    const live = trackNewBelow(snapshotBelowTracker(0, 0, 0), {
      rows: 0,
      images: 0,
      liveLength: 10,
    });
    const committed = trackNewBelow(live, { rows: 2, images: 1, liveLength: 0 });
    expect(committed).toEqual({
      seenRows: 2,
      seenImages: 1,
      seenLiveLength: 0,
      liveCounted: false,
      liveMerged: false,
      count: 3,
    });
    const singleCommit = trackNewBelow(live, { rows: 1, images: 0, liveLength: 0 });
    expect(singleCommit.count).toBe(1);
    expect(singleCommit.liveCounted).toBe(false);
  });

  it('counts new live growth again after a committed row and while rows arrive', () => {
    const live = trackNewBelow(snapshotBelowTracker(0, 0, 0), {
      rows: 0,
      images: 0,
      liveLength: 10,
    });
    const rowWhileLiveGrows = trackNewBelow(live, { rows: 1, images: 0, liveLength: 25 });
    expect(rowWhileLiveGrows).toEqual({
      seenRows: 1,
      seenImages: 0,
      seenLiveLength: 25,
      liveCounted: true,
      liveMerged: true,
      count: 2,
    });
    const committed = trackNewBelow(live, { rows: 1, images: 0, liveLength: 0 });
    const liveAfterCommit = trackNewBelow(committed, { rows: 1, images: 0, liveLength: 12 });
    expect(liveAfterCommit.count).toBe(2);
    expect(liveAfterCommit.liveCounted).toBe(true);
  });

  it('keeps the committed count when the live retreat arrives after the committed rows (split commit)', () => {
    const live = trackNewBelow(snapshotBelowTracker(2, 0, 4), {
      rows: 2,
      images: 0,
      liveLength: 12,
    });
    expect(live.count).toBe(1);
    expect(live.liveCounted).toBe(true);

    // Rows projection commits first while the live stage is still projected.
    const rowsFirst = trackNewBelow(live, { rows: 3, images: 0, liveLength: 12 });
    expect(rowsFirst).toEqual({
      seenRows: 3,
      seenImages: 0,
      seenLiveLength: 12,
      liveCounted: false,
      liveMerged: true,
      count: 1,
    });
    // Deferred live removal in the next projection update keeps the pill.
    const retreated = trackNewBelow(rowsFirst, { rows: 3, images: 0, liveLength: 0 });
    expect(retreated).toEqual({
      seenRows: 3,
      seenImages: 0,
      seenLiveLength: 0,
      liveCounted: false,
      liveMerged: false,
      count: 1,
    });
    expect(showJumpToLatest(false, retreated.count)).toBe(true);

    // Same split when live growth was never observed before the rows update.
    const unobserved = trackNewBelow(snapshotBelowTracker(2, 0, 4), {
      rows: 3,
      images: 0,
      liveLength: 4,
    });
    expect(unobserved.liveCounted).toBe(false);
    expect(unobserved.liveMerged).toBe(true);
    expect(unobserved.count).toBe(1);
    const unobservedRetreat = trackNewBelow(unobserved, {
      rows: 3,
      images: 0,
      liveLength: 0,
    });
    expect(unobservedRetreat.count).toBe(1);
    expect(showJumpToLatest(false, unobservedRetreat.count)).toBe(true);

    // Live-first ordering transiently resets, then the rows update restores 1.
    const liveFirst = trackNewBelow(live, { rows: 2, images: 0, liveLength: 0 });
    expect(liveFirst.count).toBe(0);
    const rowsAfter = trackNewBelow(liveFirst, { rows: 3, images: 0, liveLength: 0 });
    expect(rowsAfter.count).toBe(1);

    // Regrowth after a merged row counts as a new provisional item; its
    // removal removes only that provisional item and keeps the committed row.
    const regrown = trackNewBelow(rowsFirst, { rows: 3, images: 0, liveLength: 20 });
    expect(regrown.count).toBe(2);
    expect(regrown.liveCounted).toBe(true);
    const reRemoved = trackNewBelow(regrown, { rows: 3, images: 0, liveLength: 0 });
    expect(reRemoved.count).toBe(1);
    expect(reRemoved.liveCounted).toBe(false);
    expect(reRemoved.liveMerged).toBe(false);
  });

  it('leaves the count unchanged when nothing changed', () => {
    const start = snapshotBelowTracker(1, 1, 0);
    expect(trackNewBelow(start, { rows: 1, images: 1, liveLength: 0 })).toEqual(start);
    const changed = trackNewBelow(start, { rows: 3, images: 1, liveLength: 0 });
    expect(trackNewBelow(changed, { rows: 3, images: 1, liveLength: 0 })).toEqual(changed);
  });

  it('rebaselines rows/images to current on shrink/removal and resets the pill to 0', () => {
    const grown = trackNewBelow(snapshotBelowTracker(2, 0, 0), {
      rows: 4,
      images: 0,
      liveLength: 0,
    });
    expect(grown.count).toBe(2);
    const shrunk = trackNewBelow(grown, { rows: 1, images: 0, liveLength: 0 });
    expect(shrunk).toEqual({
      seenRows: 1,
      seenImages: 0,
      seenLiveLength: 0,
      liveCounted: false,
      liveMerged: false,
      count: 0,
    });
    const imagesGrown = trackNewBelow(snapshotBelowTracker(0, 1, 0), {
      rows: 0,
      images: 3,
      liveLength: 0,
    });
    expect(imagesGrown.count).toBe(2);
    const imagesTrimmed = trackNewBelow(imagesGrown, { rows: 1, images: 1, liveLength: 0 });
    expect(imagesTrimmed).toEqual({
      seenRows: 1,
      seenImages: 1,
      seenLiveLength: 0,
      liveCounted: false,
      liveMerged: false,
      count: 0,
    });
  });

  it('rebaselines on live shrink/removal, clearing liveCounted and recounting re-growth', () => {
    const live = trackNewBelow(snapshotBelowTracker(0, 0, 0), {
      rows: 0,
      images: 0,
      liveLength: 10,
    });
    expect(live.count).toBe(1);
    expect(live.liveCounted).toBe(true);
    const removed = trackNewBelow(live, { rows: 0, images: 0, liveLength: 0 });
    expect(removed).toEqual({
      seenRows: 0,
      seenImages: 0,
      seenLiveLength: 0,
      liveCounted: false,
      liveMerged: false,
      count: 0,
    });
    const partial = trackNewBelow(live, { rows: 0, images: 0, liveLength: 4 });
    expect(partial).toEqual({
      seenRows: 0,
      seenImages: 0,
      seenLiveLength: 4,
      liveCounted: false,
      liveMerged: false,
      count: 0,
    });
    const regrown = trackNewBelow(removed, { rows: 0, images: 0, liveLength: 12 });
    expect(regrown.count).toBe(1);
    expect(regrown.liveCounted).toBe(true);
    expect(regrown.seenLiveLength).toBe(12);
    const regrownSmall = trackNewBelow(partial, { rows: 0, images: 0, liveLength: 7 });
    expect(regrownSmall.count).toBe(1);
    expect(regrownSmall.liveCounted).toBe(true);
    expect(regrownSmall.seenLiveLength).toBe(7);
  });

  it('counts only fresh content after deletion then append/regrow', () => {
    const deleted = trackNewBelow(snapshotBelowTracker(3, 0, 0), {
      rows: 1,
      images: 0,
      liveLength: 0,
    });
    expect(deleted.count).toBe(0);
    expect(deleted.seenRows).toBe(1);
    const appended = trackNewBelow(deleted, { rows: 2, images: 0, liveLength: 0 });
    expect(appended.count).toBe(1);
    expect(appended.seenRows).toBe(2);
    const appendedAgain = trackNewBelow(appended, { rows: 4, images: 0, liveLength: 0 });
    expect(appendedAgain.count).toBe(3);
    // Shrink while the pill is raised clears it, then re-growth counts fresh.
    const pill = trackNewBelow(snapshotBelowTracker(2, 0, 0), {
      rows: 4,
      images: 0,
      liveLength: 0,
    });
    expect(pill.count).toBe(2);
    const afterDelete = trackNewBelow(pill, { rows: 3, images: 0, liveLength: 0 });
    expect(afterDelete.count).toBe(0);
    const regrown = trackNewBelow(afterDelete, { rows: 5, images: 0, liveLength: 0 });
    expect(regrown.count).toBe(2);
  });

  it('handles multiple consecutive shrinks without stale counters', () => {
    let state = snapshotBelowTracker(5, 3, 0);
    state = trackNewBelow(state, { rows: 3, images: 2, liveLength: 0 });
    expect(state).toEqual({
      seenRows: 3,
      seenImages: 2,
      seenLiveLength: 0,
      liveCounted: false,
      liveMerged: false,
      count: 0,
    });
    state = trackNewBelow(state, { rows: 1, images: 0, liveLength: 0 });
    expect(state.seenRows).toBe(1);
    expect(state.seenImages).toBe(0);
    expect(state.count).toBe(0);
    state = trackNewBelow(state, { rows: 2, images: 0, liveLength: 0 });
    expect(state.count).toBe(1);
    expect(state.seenRows).toBe(2);
  });

  it('clamps counts to zero and never goes negative on shrink or live removal', () => {
    const live = trackNewBelow(snapshotBelowTracker(0, 0, 0), {
      rows: 0,
      images: 0,
      liveLength: 10,
    });
    const committed = trackNewBelow(live, { rows: 1, images: 1, liveLength: 0 });
    expect(committed.count).toBe(2);
    const removed = trackNewBelow(committed, { rows: 1, images: 1, liveLength: 0 });
    expect(removed.count).toBe(2);
    const liveRemovedWithRow = trackNewBelow(live, { rows: 1, images: 0, liveLength: 0 });
    expect(liveRemovedWithRow.count).toBe(1);
    expect(liveRemovedWithRow.count).toBeGreaterThanOrEqual(0);
  });

  it('shows jump-to-latest only when unpinned with new content', () => {
    expect(showJumpToLatest(true, 3)).toBe(false);
    expect(showJumpToLatest(false, 0)).toBe(false);
    expect(showJumpToLatest(false, 2)).toBe(true);
  });
});

describe('prepend operation gate', () => {
  it('creates an idle gate and issues monotonic expiring tokens', () => {
    const gate0 = createPrependGate();
    expect(gate0).toEqual({ nextToken: 1, pendingTokens: [] });
    expect(isPrependPending(gate0)).toBe(false);
    expect(pendingPrependCount(gate0)).toBe(0);
    const op1 = beginPrepend(gate0);
    expect(op1.token).toBe(1);
    expect(isPrependPending(op1.gate)).toBe(true);
    expect(pendingPrependCount(op1.gate)).toBe(1);
    const op2 = beginPrepend(op1.gate);
    expect(op2.token).toBe(2);
    expect(op2.gate.pendingTokens).toEqual([1, 2]);
    expect(op1.gate.pendingTokens).toEqual([1]);
    const firstEnd = endPrepend(op2.gate, 1);
    expect(firstEnd.settled).toBe(false);
    expect(pendingPrependCount(firstEnd.gate)).toBe(1);
    const lastEnd = endPrepend(firstEnd.gate, 2);
    expect(lastEnd.settled).toBe(true);
    expect(isPrependPending(lastEnd.gate)).toBe(false);
    const op3 = beginPrepend(lastEnd.gate);
    expect(op3.token).toBe(3);
  });

  it('settles only when the refcount reaches zero and ignores unknown/duplicate ends', () => {
    const op1 = beginPrepend(createPrependGate());
    const op2 = beginPrepend(op1.gate);
    const op3 = beginPrepend(op2.gate);
    const unknown = endPrepend(op3.gate, 99);
    expect(unknown.settled).toBe(false);
    expect(unknown.gate).toBe(op3.gate);
    const outOfOrder = endPrepend(op3.gate, 2);
    expect(outOfOrder.settled).toBe(false);
    expect(outOfOrder.gate.pendingTokens).toEqual([1, 3]);
    const duplicate = endPrepend(outOfOrder.gate, 2);
    expect(duplicate.settled).toBe(false);
    expect(duplicate.gate.pendingTokens).toEqual([1, 3]);
    const stillPending = trackNewBelowGated(
      snapshotBelowTracker(1, 0, 0),
      { rows: 3, images: 0, liveLength: 0 },
      outOfOrder.gate,
    );
    expect(stillPending.count).toBe(0);
    expect(stillPending.seenRows).toBe(3);
    const end3 = endPrepend(outOfOrder.gate, 3);
    expect(end3.settled).toBe(false);
    const end1 = endPrepend(end3.gate, 1);
    expect(end1.settled).toBe(true);
    const replay = endPrepend(end1.gate, 1);
    expect(replay.settled).toBe(false);
    expect(replay.gate).toBe(end1.gate);
  });
});

describe('gated new-below tracking during prepends', () => {
  it('matches trackNewBelow when idle', () => {
    const gate = createPrependGate();
    const start = snapshotBelowTracker(1, 0, 0);
    const input = { rows: 3, images: 1, liveLength: 5 };
    expect(trackNewBelowGated(start, input, gate)).toEqual(trackNewBelow(start, input));
  });

  it('absorbs prepended row/image growth while pending and counts only post-settle growth', () => {
    const op = beginPrepend(createPrependGate());
    const start = snapshotBelowTracker(2, 1, 0);
    const pending = trackNewBelowGated(start, { rows: 5, images: 2, liveLength: 0 }, op.gate);
    expect(pending).toEqual({
      seenRows: 5,
      seenImages: 2,
      seenLiveLength: 0,
      liveCounted: false,
      liveMerged: false,
      count: 0,
    });
    const ended = endPrepend(op.gate, op.token);
    expect(ended.settled).toBe(true);
    const settled = settlePrependBaseline(pending, { rows: 5, images: 2, liveLength: 0 });
    expect(settled).toEqual({
      seenRows: 5,
      seenImages: 2,
      seenLiveLength: 0,
      liveCounted: false,
      liveMerged: false,
      count: 0,
    });
    const appended = trackNewBelowGated(settled, { rows: 7, images: 2, liveLength: 0 }, ended.gate);
    expect(appended.count).toBe(2);
    expect(appended.seenRows).toBe(7);
  });

  it('freezes live growth while pending and counts it after settle', () => {
    const op = beginPrepend(createPrependGate());
    const start = snapshotBelowTracker(2, 0, 0);
    const pending = trackNewBelowGated(start, { rows: 4, images: 0, liveLength: 10 }, op.gate);
    expect(pending).toEqual({
      seenRows: 4,
      seenImages: 0,
      seenLiveLength: 0,
      liveCounted: false,
      liveMerged: false,
      count: 0,
    });
    const ended = endPrepend(op.gate, op.token);
    const settled = settlePrependBaseline(pending, { rows: 4, images: 0, liveLength: 10 });
    expect(settled.liveCounted).toBe(false);
    expect(settled.seenLiveLength).toBe(0);
    const after = trackNewBelowGated(settled, { rows: 4, images: 0, liveLength: 14 }, ended.gate);
    expect(after.liveCounted).toBe(true);
    expect(after.count).toBe(1);
  });

  it('still rebaselines on shrink while pending', () => {
    const op = beginPrepend(createPrependGate());
    const counted = trackNewBelow(snapshotBelowTracker(1, 0, 0), {
      rows: 3,
      images: 0,
      liveLength: 0,
    });
    expect(counted.count).toBe(2);
    const pendingShrink = trackNewBelowGated(counted, { rows: 1, images: 0, liveLength: 0 }, op.gate);
    expect(pendingShrink).toEqual({
      seenRows: 1,
      seenImages: 0,
      seenLiveLength: 0,
      liveCounted: false,
      liveMerged: false,
      count: 0,
    });
  });

  it('stays pending across concurrent ops and counts appended rows identified by identity on final settle', () => {
    const op1 = beginPrepend(createPrependGate());
    const op2 = beginPrepend(op1.gate);
    const previousRows = [{ id: 'a' }, { id: 'b' }];
    const ids = snapshotRowIds(previousRows);
    const nextRows = [{ id: 'old' }, { id: 'a' }, { id: 'b' }, { id: 'tail' }];
    const end1 = endPrepend(op2.gate, op1.token);
    expect(end1.settled).toBe(false);
    const split = classifyRowIdentity(ids, nextRows);
    expect(split.prepended.map((r) => r.id)).toEqual(['old']);
    expect(split.appended.map((r) => r.id)).toEqual(['tail']);
    const pending = trackNewBelowGated(
      snapshotBelowTracker(2, 0, 0),
      { rows: 4, images: 0, liveLength: 0 },
      end1.gate,
    );
    expect(pending.count).toBe(0);
    expect(pending.seenRows).toBe(4);
    const end2 = endPrepend(end1.gate, op2.token);
    expect(end2.settled).toBe(true);
    const settled = settlePrependBaseline(pending, {
      rows: nextRows.length,
      images: 0,
      liveLength: 0,
      appendedRows: split.appended.length,
    });
    expect(settled).toEqual({
      seenRows: 4,
      seenImages: 0,
      seenLiveLength: 0,
      liveCounted: false,
      liveMerged: false,
      count: 1,
    });
  });

  it('merges appended rows with a counted live item on settle and rebaselines shrink', () => {
    const start = trackNewBelow(snapshotBelowTracker(0, 0, 0), {
      rows: 0,
      images: 0,
      liveLength: 10,
    });
    const appendedTail = settlePrependBaseline(start, {
      rows: 2,
      images: 0,
      liveLength: 0,
      appendedRows: 2,
    });
    expect(appendedTail.count).toBe(2);
    expect(appendedTail.liveCounted).toBe(false);
    expect(appendedTail.seenRows).toBe(2);
    const shrunk = settlePrependBaseline(appendedTail, { rows: 1, images: 0, liveLength: 0 });
    expect(shrunk.count).toBe(0);
    expect(shrunk.seenRows).toBe(1);
    const images = settlePrependBaseline(snapshotBelowTracker(0, 0, 0), {
      rows: 0,
      images: 1,
      liveLength: 0,
      appendedImages: 2,
    });
    expect(images.count).toBe(2);
    expect(images.seenImages).toBe(1);
    const clamped = settlePrependBaseline(snapshotBelowTracker(0, 0, 0), {
      rows: 0,
      images: 0,
      liveLength: 0,
      appendedRows: Number.NaN,
      appendedImages: -4,
    });
    expect(clamped.count).toBe(0);
  });
});

describe('row identity classification', () => {
  it('snapshots row ids without aliasing', () => {
    const rows = [{ id: 'a' }, { id: 'b' }];
    const ids = snapshotRowIds(rows);
    expect(ids).toEqual(['a', 'b']);
    rows[0].id = 'z';
    expect(ids).toEqual(['a', 'b']);
  });

  it('classifies added rows before the first retained row as prepended and after as appended', () => {
    const prev = snapshotRowIds([{ id: 'b' }, { id: 'c' }]);
    const both = classifyRowIdentity(prev, [{ id: 'old' }, { id: 'b' }, { id: 'c' }, { id: 'new' }]);
    expect(both.prepended.map((r) => r.id)).toEqual(['old']);
    expect(both.appended.map((r) => r.id)).toEqual(['new']);
    expect(both.retainedIds).toEqual(['b', 'c']);
    expect(both.removedIds).toEqual([]);
    const prependOnly = classifyRowIdentity(prev, [{ id: 'old' }, { id: 'b' }, { id: 'c' }]);
    expect(prependOnly.prepended.map((r) => r.id)).toEqual(['old']);
    expect(prependOnly.appended).toEqual([]);
    const appendOnly = classifyRowIdentity(prev, [{ id: 'b' }, { id: 'c' }, { id: 'new' }]);
    expect(appendOnly.prepended).toEqual([]);
    expect(appendOnly.appended.map((r) => r.id)).toEqual(['new']);
  });

  it('reports removals and retains previous order', () => {
    const split = classifyRowIdentity(['a', 'b', 'c'], [{ id: 'c' }, { id: 'a' }]);
    expect(split.retainedIds).toEqual(['a', 'c']);
    expect(split.removedIds).toEqual(['b']);
    expect(split.prepended).toEqual([]);
    expect(split.appended).toEqual([]);
  });

  it('treats fresh and full-replacement windows as appended (never hides new rows as prepends)', () => {
    const fresh = classifyRowIdentity([], [{ id: 'a' }, { id: 'b' }]);
    expect(fresh.prepended).toEqual([]);
    expect(fresh.appended.map((r) => r.id)).toEqual(['a', 'b']);
    const replaced = classifyRowIdentity(['a', 'b'], [{ id: 'c' }, { id: 'd' }]);
    expect(replaced.prepended).toEqual([]);
    expect(replaced.appended.map((r) => r.id)).toEqual(['c', 'd']);
    expect(replaced.retainedIds).toEqual([]);
    expect(replaced.removedIds).toEqual(['a', 'b']);
  });
});

describe('prepend anchor capture and restore', () => {
  const anchor = capturePrependAnchor({ key: 'row-3', offsetTop: 120, scrollTop: 300, scrollHeight: 1000 });

  it('captures key/offset/scroll state and sanitizes non-finite inputs', () => {
    expect(anchor).toEqual({ key: 'row-3', offsetTop: 120, scrollTop: 300, scrollHeight: 1000 });
    const bad = capturePrependAnchor({
      key: 'x',
      offsetTop: Number.NaN,
      scrollTop: -5,
      scrollHeight: Number.POSITIVE_INFINITY,
    });
    expect(bad).toEqual({ key: 'x', offsetTop: 0, scrollTop: 0, scrollHeight: 0 });
  });

  it('keeps the anchor at its viewport offset using measured layout delta', () => {
    expect(resolvePrependScrollTop(anchor, { anchorOffsetTop: 420, scrollHeight: 1600 })).toBe(600);
    expect(resolvePrependScrollTop(anchor, { anchorOffsetTop: 20, scrollHeight: 1600 })).toBe(200);
    expect(resolvePrependScrollTop(anchor, { anchorOffsetTop: 120, scrollHeight: 1600 })).toBe(300);
  });

  it('falls back to the scrollHeight delta when the anchor is gone or unmeasurable', () => {
    expect(resolvePrependScrollTop(anchor, { anchorOffsetTop: null, scrollHeight: 1600 })).toBe(900);
    expect(resolvePrependScrollTop(anchor, { anchorOffsetTop: Number.NaN, scrollHeight: 1600 })).toBe(900);
    expect(resolvePrependScrollTop(anchor, { anchorOffsetTop: null, scrollHeight: Number.NaN })).toBe(300);
  });

  it('never returns a negative scrollTop', () => {
    const topAnchor = capturePrependAnchor({ key: 'first', offsetTop: 0, scrollTop: 10, scrollHeight: 1000 });
    expect(resolvePrependScrollTop(topAnchor, { anchorOffsetTop: null, scrollHeight: 900 })).toBe(0);
    expect(resolvePrependScrollTop(topAnchor, { anchorOffsetTop: -500, scrollHeight: 900 })).toBe(0);
  });
});

describe('long-history virtualization helpers', () => {
  it('exposes the shared virtual turn gap matching Tailwind gap-3 (12px)', () => {
    expect(VIRTUAL_TURN_GAP_PX).toBe(12);
  });

  it('virtualizes strictly above the 60-turn threshold', () => {
    expect(VIRTUALIZE_THRESHOLD).toBe(60);
    expect(shouldVirtualizeTurns(0)).toBe(false);
    expect(shouldVirtualizeTurns(60)).toBe(false);
    expect(shouldVirtualizeTurns(61)).toBe(true);
    expect(shouldVirtualizeTurns(100)).toBe(true);
    expect(shouldVirtualizeTurns(11, 10)).toBe(true);
    expect(shouldVirtualizeTurns(10, 10)).toBe(false);
    expect(shouldVirtualizeTurns(Number.NaN)).toBe(false);
    expect(shouldVirtualizeTurns(Number.POSITIVE_INFINITY)).toBe(false);
  });

  const targetTurns: TurnTargetLike[] = [
    {
      key: 'turn-1',
      turnOrdinal: 1,
      boundary: { id: 'boundary-1' },
      rows: [{ id: 'row-1' }],
      tailRows: [{ id: 'row-1' }],
    },
    {
      key: 'turn-2',
      turnOrdinal: 2,
      boundary: { id: 'boundary-2' },
      rows: [{ id: 'row-2' }, { id: 'row-3' }],
      tailRows: [{ id: 'row-2' }],
    },
    {
      key: 'turn-key-3',
      turnOrdinal: 3,
      boundary: null,
      rows: [{ id: 'row-4' }],
      tailRows: [{ id: 'row-4' }],
    },
  ];

  it('maps row/turn lookups to loaded turn indexes in DOM lookup order', () => {
    expect(findTurnIndexByTarget(targetTurns, { row: 'row-3' })).toBe(1);
    expect(findTurnIndexByTarget(targetTurns, { row: 'row-4' })).toBe(2);
    expect(findTurnIndexByTarget(targetTurns, { turn: '3' })).toBe(2);
    expect(findTurnIndexByTarget(targetTurns, { turn: 'boundary-1' })).toBe(0);
    expect(findTurnIndexByTarget(targetTurns, { turn: 'turn-key-3' })).toBe(2);
    expect(findTurnIndexByTarget(targetTurns, { turn: 'row-2' })).toBe(1);
    expect(findTurnIndexByTarget(targetTurns, { row: 'row-3', turn: '1' })).toBe(1);
    expect(findTurnIndexByTarget(targetTurns, { row: 'missing', turn: '2' })).toBe(1);
  });

  it('returns -1 when the target is not in the loaded turns', () => {
    expect(findTurnIndexByTarget(targetTurns, { turn: '99' })).toBe(-1);
    expect(findTurnIndexByTarget(targetTurns, { turn: 'missing-key' })).toBe(-1);
    expect(findTurnIndexByTarget(targetTurns, { row: 'missing-row' })).toBe(-1);
    expect(findTurnIndexByTarget(targetTurns, {})).toBe(-1);
    expect(findTurnIndexByTarget([], { turn: '1' })).toBe(-1);
  });
});
