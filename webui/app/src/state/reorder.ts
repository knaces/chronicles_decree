// Shared list reordering for the move up/down buttons (starred lore, quick
// replies). Pointer drag is intentionally not built; see ui-system U9.

/** True when `index + delta` is a valid position. */
export function canMove(index: number, length: number, delta: number): boolean {
  const target = index + delta;
  return index >= 0 && index < length && target >= 0 && target < length;
}

/** Returns a moved copy, or the same order (as a copy) when out of bounds. */
export function moveItem<T>(list: readonly T[], index: number, delta: number): T[] {
  const next = [...list];
  if (!canMove(index, next.length, delta)) return next;
  const [item] = next.splice(index, 1);
  next.splice(index + delta, 0, item);
  return next;
}
