// Edits on top of a value that changed somewhere else meanwhile: what was edited
// here stays, everything else follows the other side. Records merge by field and
// lists of records with a `key` by that key; any other list counts as one value.
import { isRecord, jsonEqual } from './json';

type Keyed = { key: string };

function keyed(value: unknown): value is Keyed[] {
  return Array.isArray(value) && value.every((item) => isRecord(item) && typeof item.key === 'string');
}

/** The same text apart from the spaces around it, which the server takes off. */
function sameText(a: unknown, b: unknown): boolean {
  if (typeof a === 'string' && typeof b === 'string') return a.trim() === b.trim();
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => typeof item === 'string' && sameText(item, b[i]));
}

function mergeLists(base: Keyed[], mine: Keyed[], theirs: Keyed[]): Keyed[] {
  const byKey = (list: Keyed[]) => new Map(list.map((item) => [item.key, item]));
  const [before, here, there] = [byKey(base), byKey(mine), byKey(theirs)];
  const kept = (key: string): boolean => {
    if (!before.has(key)) return true;
    return here.has(key) && there.has(key);
  };
  const keys = (list: Keyed[]): string[] => list.map((item) => item.key).filter(kept);
  const moved = !jsonEqual(keys(mine).filter((key) => before.has(key)), keys(base));
  const [first, second] = moved ? [keys(mine), keys(theirs)] : [keys(theirs), keys(mine)];
  const order = [...first];
  // What only the other list has keeps its place behind the one before it.
  second.forEach((key, index) => {
    if (order.includes(key)) return;
    const previous = second.slice(0, index).filter((other) => order.includes(other)).at(-1);
    order.splice(previous === undefined ? 0 : order.indexOf(previous) + 1, 0, key);
  });
  return order.map((key) => {
    const [a, b] = [here.get(key), there.get(key)];
    return a && b ? mergeEdits(before.get(key) ?? b, a, b) : (a ?? b)!;
  });
}

/** `mine` was made from `base`, which is `theirs` by now. */
export function mergeEdits<T>(base: T, mine: T, theirs: T): T {
  if (keyed(base) && keyed(mine) && keyed(theirs)) return mergeLists(base, mine, theirs) as T;
  if (isRecord(base) && isRecord(mine) && isRecord(theirs)) {
    const out: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      const value = mergeEdits(base[key], mine[key], theirs[key]);
      if (value !== undefined) out[key] = value;
    }
    return out as T;
  }
  if (sameText(mine, theirs)) return mine;
  return jsonEqual(mine, base) ? theirs : mine;
}
