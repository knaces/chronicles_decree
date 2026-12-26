// Order of a list the person can rearrange.

/** The ids with `id` in front of `beforeId` (null = last); null when that changes nothing. */
export function idsAfterMove(ids: readonly string[], id: string, beforeId: string | null): string[] | null {
  if (!ids.includes(id) || id === beforeId) return null;
  const moved = ids.filter((item) => item !== id);
  const at = beforeId === null ? moved.length : moved.indexOf(beforeId);
  if (at < 0) return null;
  moved.splice(at, 0, id);
  return moved.every((item, index) => item === ids[index]) ? null : moved;
}

/**
 * A stored order brought up to date: an id it does not know goes behind the one
 * it follows in the default order. Stored ids that are missing now keep their
 * place for when they come back.
 */
export function mergeOrder(stored: readonly string[], defaults: readonly string[]): string[] {
  const order = [...new Set(stored)];
  defaults.forEach((id, index) => {
    if (order.includes(id)) return;
    const previous = defaults[index - 1];
    order.splice(previous === undefined ? 0 : order.indexOf(previous) + 1, 0, id);
  });
  return order;
}
