// The displays a card's extension definition lists for its stored values.
import { isPlainJsonObject } from './json';
import type { JsonObject } from '@/contracts/common';

/** The listed displays of one raw definition, or null when it lists none. */
export function displaysOf(definition: unknown): JsonObject[] | null {
  if (!isPlainJsonObject(definition) || !Array.isArray(definition.displays)) return null;
  return definition.displays.filter(isPlainJsonObject);
}

/** Whether a card has a display that is open by default. */
export function showsState(definitions: readonly unknown[] | null | undefined): boolean {
  return (definitions ?? []).some((definition) =>
    displaysOf(definition)?.some((display) => display.show !== false),
  );
}
