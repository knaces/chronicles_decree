import { sync } from '@/sync';
import type { ChatExtensionsResponse } from '@/contracts/wire.generated';
import { toUiError } from './helpers';
import type { UiError } from './types';

/** The starting values and layouts of a storage definition that is not saved. */
export async function previewStorage(
  definition: unknown,
  card: { universe_id?: string; character_id?: string } = {},
): Promise<{ shown: ChatExtensionsResponse } | { error: UiError }> {
  try {
    return { shown: await sync.extensions.preview({ definition, universe_id: card.universe_id ?? '', character_id: card.character_id ?? '' }) };
  } catch (cause) {
    return { error: toUiError(cause) };
  }
}
