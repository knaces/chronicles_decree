import { sync } from '@/sync';
import type { ChatExtensionsResponse } from '@/contracts/wire.generated';
import { toUiError } from './helpers';
import type { UiError } from './types';

/** The starting values and layouts of a storage definition that is not saved. */
export async function previewStorage(
  definition: unknown,
  universeId = '',
): Promise<{ shown: ChatExtensionsResponse } | { error: UiError }> {
  try {
    return { shown: await sync.extensions.preview({ definition, ...(universeId && { universe_id: universeId }) }) };
  } catch (cause) {
    return { error: toUiError(cause) };
  }
}
