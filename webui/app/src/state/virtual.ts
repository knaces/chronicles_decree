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
