/** Visible slice for a fixed-row-height virtual list. */
export function visibleRange(
  scrollTop: number,
  viewport: number,
  rowHeight: number,
  count: number,
  overscan = 6,
): { start: number; end: number } {
  if (rowHeight <= 0 || count <= 0) return { start: 0, end: 0 };
  const visible = Math.ceil(viewport / rowHeight) + overscan * 2;
  const rawStart = Math.floor(scrollTop / rowHeight) - overscan;
  const start = Math.max(0, Math.min(rawStart, Math.max(0, count - visible)));
  return { start, end: Math.min(count, start + visible) };
}

/** Prefix offsets for variable-height rows (offsets[i] = row i top). */
export function rowOffsets(sizes: number[]): { offsets: number[]; total: number } {
  const offsets = new Array<number>(sizes.length);
  let top = 0;
  for (let i = 0; i < sizes.length; i++) {
    offsets[i] = top;
    top += Math.max(0, sizes[i]);
  }
  return { offsets, total: top };
}

/** First index whose bottom is below `y` (binary search). */
export function indexAtOffset(offsets: number[], sizes: number[], y: number): number {
  let lo = 0;
  let hi = offsets.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid] + Math.max(0, sizes[mid]) <= y) lo = mid + 1;
    else hi = mid;
  }
  return Math.min(lo, offsets.length);
}

/** Visible range for variable-height rows with overscan rows. */
export function rowRange(
  offsets: number[],
  sizes: number[],
  total: number,
  scrollTop: number,
  viewport: number,
  overscan = 4,
): { start: number; end: number } {
  const count = offsets.length;
  if (count === 0 || viewport <= 0) return { start: 0, end: 0 };
  const top = Math.max(0, Math.min(scrollTop, Math.max(0, total)));
  const bottom = top + viewport;
  const first = indexAtOffset(offsets, sizes, top);
  let last = indexAtOffset(offsets, sizes, bottom);
  if (last < count) last += 1; // include the row crossing the bottom edge
  const start = Math.max(0, first - overscan);
  const end = Math.min(count, last + overscan);
  return { start, end };
}
