// Pure scroll math for ChatTimeline (DOM-free, structural metrics only).
// Mirrors the default ChatHistory.vue mechanics extracted for Node tests.

export const PIN_THRESHOLD_PX = 48;
export const LOAD_OLDER_THRESHOLD_PX = 120;

export interface ScrollMetrics {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
}

/** True while the viewport is pinned to the bottom (within the pin threshold). */
export function isPinnedAtBottom(metrics: ScrollMetrics): boolean {
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight <= PIN_THRESHOLD_PX;
}

/** True when the viewport is near the top (older-history load trigger). */
export function isNearTop(metrics: ScrollMetrics): boolean {
  return metrics.scrollTop <= LOAD_OLDER_THRESHOLD_PX;
}

/**
 * New scrollTop that keeps the anchored content visually fixed after the
 * scroll height changes by `nextHeight - prevHeight` (prepend preservation).
 */
export function preserveAnchor(prevTop: number, prevHeight: number, nextHeight: number): number {
  return prevTop + (nextHeight - prevHeight);
}

// --- Tail-only content key ---------------------------------------------------

export interface TailRowLike {
  id: string;
  position: number;
  text: string;
  updated_at: number;
}

export interface TailStageLike {
  text?: string;
}

export interface TailTurnLike {
  key: string;
  rows: readonly TailRowLike[];
  liveStages: readonly TailStageLike[];
}

export interface TailContentKeyInput {
  /** Newest (tail) turn; null/undefined when the chat has no turns yet. */
  turn: TailTurnLike | null | undefined;
  /** Tail image count/key (excludes older-history image prepends). */
  imageCount: number;
}

/** Summed live stage text length of the tail turn (0 when no tail turn). */
export function tailLiveLength(turn: TailTurnLike | null | undefined): number {
  if (!turn) return 0;
  return turn.liveStages.reduce((sum, stage) => sum + (stage.text?.length ?? 0), 0);
}

/**
 * Tail-only content key: prepending older history never changes the key
 * (no "new content below" pill or auto-follow): last turn key, last row
 * id/text length/updated_at (position order), summed live stage text length,
 * and tail image count (excludes prepended older history images).
 */
export function tailContentKey(input: TailContentKeyInput): string {
  const turn = input.turn;
  let lastRowKey = '';
  if (turn) {
    const sorted = [...turn.rows].sort((a, b) => a.position - b.position);
    const lastRow = sorted[sorted.length - 1];
    if (lastRow) lastRowKey = `${lastRow.id}:${lastRow.text.length}:${lastRow.updated_at}`;
  }
  const liveLen = tailLiveLength(turn);
  const imageCount = Number.isFinite(input.imageCount) ? Math.max(0, input.imageCount) : 0;
  return `${turn?.key ?? ''}:${lastRowKey}:${liveLen}:${imageCount}`;
}

// --- Older-history image prepend classification -----------------------------

export interface ImageOrderLike {
  id: string;
  position: number;
}

export interface AddedImageSplit<T extends ImageOrderLike = ImageOrderLike> {
  /** Older page rows (`position` below the previous oldest image). */
  prepended: T[];
  /** Newly appended/tail image rows (`position` above the previous oldest). */
  tail: T[];
  /**
   * Added rows with an equal-to-oldest or non-finite `position`: neutral
   * no-op (never classified as prepend or tail, never scrolls or advances
   * the tail image key).
   */
  neutral: T[];
}

/**
 * Split images added since `previous` into older-history prepends (older than
 * the previous page's minimum position), new tail content, and neutral rows.
 * Existing ids are ignored; replacing the whole window (previous empty) treats
 * all finite-position rows as tail. Equal-to-oldest and non-finite positions
 * are neutral no-ops (never tail).
 */
export function classifyAddedImages<T extends ImageOrderLike>(
  previous: readonly ImageOrderLike[],
  next: readonly T[],
): AddedImageSplit<T> {
  const previousIds = new Set<string>();
  let previousMin: number | null = null;
  for (const image of previous) {
    previousIds.add(image.id);
    if (Number.isFinite(image.position)) {
      previousMin =
        previousMin === null ? image.position : Math.min(previousMin, image.position);
    }
  }
  const prepended: T[] = [];
  const tail: T[] = [];
  const neutral: T[] = [];
  for (const image of next) {
    if (previousIds.has(image.id)) continue;
    if (!Number.isFinite(image.position)) {
      neutral.push(image);
      continue;
    }
    if (previousMin === null) {
      tail.push(image);
      continue;
    }
    if (image.position < previousMin) {
      prepended.push(image);
    } else if (image.position > previousMin) {
      tail.push(image);
    } else {
      neutral.push(image);
    }
  }
  return { prepended, tail, neutral };
}

// --- New-below tracker -------------------------------------------------------

/** A count or a list whose length is the count (e.g. rows/images arrays). */
export type CountLike = number | readonly unknown[];

function countOf(value: CountLike): number {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.max(0, value) : 0;
  return value.length;
}

export interface BelowTracker {
  seenRows: number;
  seenImages: number;
  seenLiveLength: number;
  liveCounted: boolean;
  /**
   * True when committed rows/images were counted while a live provisional
   * stage was still present. A later live shrink/removal is that commit's
   * deferred retreat (the rows and live projections can update in separate
   * ticks), so it preserves the counted committed content instead of
   * resetting the pill.
   */
  liveMerged: boolean;
  count: number;
}

export interface BelowTrackerInput {
  rows: CountLike;
  images: CountLike;
  liveLength: number;
}

function liveLengthOf(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

/**
 * Baseline tracker at the current content counts with a zeroed new-below
 * count (used on scroll-to-bottom, unpin, chat switch, and initial mount).
 */
export function snapshotBelowTracker(
  rows: CountLike,
  images: CountLike,
  liveLength: number,
): BelowTracker {
  return {
    seenRows: countOf(rows),
    seenImages: countOf(images),
    seenLiveLength: liveLengthOf(liveLength),
    liveCounted: false,
    liveMerged: false,
    count: 0,
  };
}

/**
 * Advance the new-below tracker for one content change while unpinned:
 * - row/image removal (count below seen) rebaselines seen counters to current
 *   and resets the pill count to 0 (never negative); re-growth counts fresh;
 * - live tail shrink/removal rebaselines seen live length and clears
 *   `liveCounted` (notify 0), so stale live items never stick at 1;
 * - live retreating while committed rows/images grow is the commit merge:
 *   subtract the one counted live item, count the committed delta, and
 *   rebaseline seen live length to the new (smaller) length;
 * - appended rows/images add their delta to the count;
 * - live text growth adds one item once per uncommitted growth (`liveCounted`);
 * - when rows/images arrive while live growth was counted, subtract that one
 *   live item and clear `liveCounted` so live growth merges into the committed
 *   item(s); when the live stage is still present, the committed growth marks
 *   `liveMerged` so its shrink/removal in a later projection update is the
 *   commit's deferred retreat and keeps the committed count (only a still
 *   counted live item is removed);
 * - seen counters advance; no changes leave the count unchanged.
 */
export function trackNewBelow(prev: BelowTracker, input: BelowTrackerInput): BelowTracker {
  const rows = countOf(input.rows);
  const images = countOf(input.images);
  const liveLength = liveLengthOf(input.liveLength);

  // Explicit decrease detection: rows/images removal rebaselines to current.
  if (rows < prev.seenRows || images < prev.seenImages) {
    return {
      seenRows: rows,
      seenImages: images,
      seenLiveLength: liveLength,
      liveCounted: false,
      liveMerged: false,
      count: 0,
    };
  }

  let count = Math.max(0, prev.count);
  let liveCounted = prev.liveCounted;
  let liveMerged = prev.liveMerged;
  let seenRows = prev.seenRows;
  let seenImages = prev.seenImages;
  let seenLiveLength = prev.seenLiveLength;

  const rowDelta = Math.max(0, rows - seenRows);
  const imageDelta = Math.max(0, images - seenImages);
  const committedGrowth = rowDelta > 0 || imageDelta > 0;
  const liveShrank = liveLength < seenLiveLength;
  const liveGrew = liveLength > seenLiveLength;

  if (liveShrank) {
    if (committedGrowth) {
      if (liveCounted) {
        count = Math.max(0, count - 1);
        liveCounted = false;
      }
      count += rowDelta + imageDelta;
      return {
        seenRows: rows,
        seenImages: images,
        seenLiveLength: liveLength,
        liveCounted: false,
        liveMerged: liveLength > 0,
        count: Math.max(0, count),
      };
    }
    if (liveMerged) {
      // Deferred live retreat for committed content already counted in an
      // earlier update (split rows/live projection emissions): remove only a
      // still-counted live item, keep the committed count, and rebaseline.
      if (liveCounted) count = Math.max(0, count - 1);
      return {
        seenRows,
        seenImages,
        seenLiveLength: liveLength,
        liveCounted: false,
        liveMerged: false,
        count,
      };
    }
    // Pure live shrink/removal (stop, regenerate, cleared stage): rebaseline
    // and reset the pill; re-growth counts fresh from the new length.
    return {
      seenRows,
      seenImages,
      seenLiveLength: liveLength,
      liveCounted: false,
      liveMerged: false,
      count: 0,
    };
  }

  if (committedGrowth) {
    if (liveCounted) {
      count = Math.max(0, count - 1);
      liveCounted = false;
    }
    count += rowDelta + imageDelta;
    seenRows = rows;
    seenImages = images;
    liveMerged = liveLength > 0;
  }
  if (liveGrew) {
    if (!liveCounted) {
      liveCounted = true;
      count += 1;
    }
    seenLiveLength = liveLength;
  }
  return { seenRows, seenImages, seenLiveLength, liveCounted, liveMerged, count };
}

/** Jump-to-latest pill visibility: unpinned with at least one new item below. */
export function showJumpToLatest(pinned: boolean, count: number): boolean {
  return !pinned && count > 0;
}

// --- Concurrent prepend operations -------------------------------------------

export interface PrependGateState {
  /** Next token to issue; tokens are strictly monotonic (never reused). */
  nextToken: number;
  /** Tokens of in-flight prepend operations in start order. */
  pendingTokens: readonly number[];
}

export function createPrependGate(): PrependGateState {
  return { nextToken: 1, pendingTokens: [] };
}

/** True while any prepend operation is in flight (gates delta counting). */
export function isPrependPending(gate: PrependGateState): boolean {
  return gate.pendingTokens.length > 0;
}

/** Refcount of in-flight prepend operations. */
export function pendingPrependCount(gate: PrependGateState): number {
  return gate.pendingTokens.length;
}

export interface PrependOperation {
  gate: PrependGateState;
  token: number;
}

/** Begin a prepend operation; returns a fresh gate with this token in flight. */
export function beginPrepend(gate: PrependGateState): PrependOperation {
  const token = gate.nextToken;
  return {
    token,
    gate: { nextToken: token + 1, pendingTokens: [...gate.pendingTokens, token] },
  };
}

export interface PrependEnd {
  gate: PrependGateState;
  /** True only when this removal emptied the gate (refcount reached zero). */
  settled: boolean;
}

/**
 * End the prepend operation for `token`. Idempotent: unknown or already-ended
 * tokens leave the gate unchanged and never report `settled`. Out-of-order
 * completions keep the gate pending until the last in-flight token ends.
 */
export function endPrepend(gate: PrependGateState, token: number): PrependEnd {
  if (!gate.pendingTokens.includes(token)) {
    return { gate, settled: false };
  }
  const pendingTokens = gate.pendingTokens.filter((pending) => pending !== token);
  return {
    gate: { nextToken: gate.nextToken, pendingTokens },
    settled: pendingTokens.length === 0,
  };
}

/**
 * New-below tracking gated on prepend operations. While any prepend is
 * pending, rows/images growth is absorbed into the seen baseline without
 * counting and live state stays frozen (contentKey/rows delta counting is
 * gated); a shrink still rebaselines through `trackNewBelow`. Once the gate
 * is idle this is exactly `trackNewBelow`.
 */
export function trackNewBelowGated(
  prev: BelowTracker,
  input: BelowTrackerInput,
  gate: PrependGateState,
): BelowTracker {
  if (!isPrependPending(gate)) return trackNewBelow(prev, input);
  const rows = countOf(input.rows);
  const images = countOf(input.images);
  if (rows < prev.seenRows || images < prev.seenImages) {
    return trackNewBelow(prev, input);
  }
  return {
    ...prev,
    seenRows: Math.max(prev.seenRows, rows),
    seenImages: Math.max(prev.seenImages, images),
  };
}

export interface PrependSettleInput extends BelowTrackerInput {
  /** Rows identity-classified as appended (after the retained anchor). */
  appendedRows?: number;
  /** Tail images classified as appended during the prepend. */
  appendedImages?: number;
}

/**
 * Rebaseline the tracker once the last concurrent prepend settles
 * (`endPrepend(...).settled === true`): absorbed prepends never count, while
 * rows/images identity-classified as appended during the prepend are added
 * (merging any counted live item like committed growth). A shrink still
 * rebaselines through `trackNewBelow`.
 */
export function settlePrependBaseline(
  prev: BelowTracker,
  input: PrependSettleInput,
): BelowTracker {
  const rows = countOf(input.rows);
  const images = countOf(input.images);
  if (rows < prev.seenRows || images < prev.seenImages) {
    return trackNewBelow(prev, input);
  }
  const appendedRows = Math.max(0, Math.floor(input.appendedRows ?? 0));
  const appendedImages = Math.max(0, Math.floor(input.appendedImages ?? 0));
  const appended = appendedRows + appendedImages;
  let count = Math.max(0, prev.count);
  let liveCounted = prev.liveCounted;
  if (appended > 0) {
    if (liveCounted) {
      count = Math.max(0, count - 1);
      liveCounted = false;
    }
    count += appended;
  }
  const liveLength = liveLengthOf(input.liveLength);
  return {
    seenRows: rows,
    seenImages: images,
    seenLiveLength: prev.seenLiveLength,
    liveCounted,
    liveMerged: appended > 0 ? liveLength > 0 : prev.liveMerged,
    count,
  };
}

// --- Row identity classification (prepend vs append) --------------------------

export interface RowIdentityLike {
  id: string;
}

export interface RowIdentitySplit<T extends RowIdentityLike = RowIdentityLike> {
  /** Added rows before the first retained (previously known) row. */
  prepended: T[];
  /** Added rows after the retained anchor; all added when no anchor exists. */
  appended: T[];
  /** Previous ids missing from `next`. */
  removedIds: string[];
  /** Previous ids still present in `next` (in previous order). */
  retainedIds: string[];
}

/** Copy row ids at prepend begin to classify rows by identity on settle. */
export function snapshotRowIds(rows: readonly RowIdentityLike[]): string[] {
  return rows.map((row) => row.id);
}

/**
 * Classify rows by identity: added rows before the first retained row are
 * prepended older history; added rows after it are appended tail rows. With
 * no retained anchor (fresh window or full replacement) all added rows are
 * appended so new content is never hidden as a prepend.
 */
export function classifyRowIdentity<T extends RowIdentityLike>(
  previousIds: readonly string[],
  next: readonly T[],
): RowIdentitySplit<T> {
  const previousSet = new Set(previousIds);
  const nextIds = new Set<string>();
  for (const row of next) nextIds.add(row.id);
  const anchorIndex = next.findIndex((row) => previousSet.has(row.id));
  const prepended: T[] = [];
  const appended: T[] = [];
  let index = 0;
  for (const row of next) {
    if (!previousSet.has(row.id)) {
      if (anchorIndex >= 0 && index < anchorIndex) prepended.push(row);
      else appended.push(row);
    }
    index += 1;
  }
  const retainedIds: string[] = [];
  const retainedSeen = new Set<string>();
  for (const id of previousIds) {
    if (nextIds.has(id) && !retainedSeen.has(id)) {
      retainedSeen.add(id);
      retainedIds.push(id);
    }
  }
  const removedIds: string[] = [];
  const removedSeen = new Set<string>();
  for (const id of previousIds) {
    if (!nextIds.has(id) && !removedSeen.has(id)) {
      removedSeen.add(id);
      removedIds.push(id);
    }
  }
  return { prepended, appended, removedIds, retainedIds };
}

// --- Prepend anchor capture/restore (pure; DOM application in timeline) ------

export interface PrependAnchor {
  /** Identity key of the anchored row/turn element (e.g. `data-row-id`). */
  key: string;
  /** Anchor offset from the scroller viewport top at capture (px). */
  offsetTop: number;
  /** Scroller scrollTop at capture (px). */
  scrollTop: number;
  /** Scroller scrollHeight at capture (px); baseline for the height fallback. */
  scrollHeight: number;
}

export interface PrependAnchorInput {
  key: string;
  offsetTop: number;
  scrollTop: number;
  scrollHeight: number;
}

/** Capture the anchor identity/offset before prepended content is inserted. */
export function capturePrependAnchor(input: PrependAnchorInput): PrependAnchor {
  return {
    key: input.key,
    offsetTop: Number.isFinite(input.offsetTop) ? input.offsetTop : 0,
    scrollTop: Number.isFinite(input.scrollTop) ? Math.max(0, input.scrollTop) : 0,
    scrollHeight: Number.isFinite(input.scrollHeight) ? Math.max(0, input.scrollHeight) : 0,
  };
}

export interface PrependLayoutSample {
  /** Anchor offset from the scroller viewport top after layout; null if gone. */
  anchorOffsetTop: number | null;
  /** Scroller scrollHeight after layout (px). */
  scrollHeight: number;
}

/**
 * New scrollTop keeping the captured anchor visually fixed after prepended
 * content lays out (re-applied after the measured layout flush by the DOM
 * owner). Prefers the measured anchor delta when the anchor still exists and
 * falls back to the height-delta preserve; never returns a negative scrollTop.
 */
export function resolvePrependScrollTop(
  anchor: PrependAnchor,
  layout: PrependLayoutSample,
): number {
  if (layout.anchorOffsetTop !== null && Number.isFinite(layout.anchorOffsetTop)) {
    return Math.max(0, anchor.scrollTop + (layout.anchorOffsetTop - anchor.offsetTop));
  }
  if (Number.isFinite(layout.scrollHeight)) {
    return Math.max(
      0,
      preserveAnchor(anchor.scrollTop, anchor.scrollHeight, Math.max(0, layout.scrollHeight)),
    );
  }
  return anchor.scrollTop;
}

// --- Long-history virtualization ----------------------------------------------

/** Long histories above this committed-turn count virtualize (strictly `>`). */
export const VIRTUALIZE_THRESHOLD = 60;

/** Virtual turn gap in px; matches Tailwind `gap-3` (0.75rem = 12px). */
export const VIRTUAL_TURN_GAP_PX = 12;

/** True when the timeline should render through the virtualizer. */
export function shouldVirtualizeTurns(
  count: number,
  threshold: number = VIRTUALIZE_THRESHOLD,
): boolean {
  if (!Number.isFinite(count)) return false;
  return count > threshold;
}

export interface TurnTargetLike {
  key: string;
  turnOrdinal: number;
  boundary?: { id?: string | null } | null;
  rows: readonly { id: string }[];
  tailRows?: readonly { id: string }[];
}

export interface TurnTargetLookup {
  turn?: string;
  row?: string;
}

function turnHasRow(turn: TurnTargetLike, rowId: string): boolean {
  if (turn.rows.some((row) => row.id === rowId)) return true;
  return (turn.tailRows ?? []).some((row) => row.id === rowId);
}

/**
 * Loaded-turn index for a route target, mirroring the DOM lookup precedence:
 * row id first, then turn ordinal / boundary id / turn key / row id. Returns
 * -1 when the target is not present in the loaded turns.
 */
export function findTurnIndexByTarget(
  turns: readonly TurnTargetLike[],
  lookup: TurnTargetLookup,
): number {
  const row = lookup.row ?? '';
  if (row) {
    const rowIndex = turns.findIndex((turn) => turnHasRow(turn, row));
    if (rowIndex >= 0) return rowIndex;
  }
  const turn = lookup.turn ?? '';
  if (!turn) return -1;
  const ordinalIndex = turns.findIndex((candidate) => String(candidate.turnOrdinal) === turn);
  if (ordinalIndex >= 0) return ordinalIndex;
  const boundaryIndex = turns.findIndex((candidate) => (candidate.boundary?.id ?? '') === turn);
  if (boundaryIndex >= 0) return boundaryIndex;
  const keyIndex = turns.findIndex((candidate) => candidate.key === turn);
  if (keyIndex >= 0) return keyIndex;
  return turns.findIndex((candidate) => turnHasRow(candidate, turn));
}
