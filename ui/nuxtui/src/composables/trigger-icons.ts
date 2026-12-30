// The one icon of each way a lore entry joins, in lists and in its editor.
import { icons } from '@/design/icons';
import type { IconRef } from '@/design/icons';
import type { EntryTriggerKind } from './entry-form';

export const TRIGGER_ICONS: Record<EntryTriggerKind, IconRef> = {
  always: icons.pin,
  cadence: icons.repeat,
  keywords: icons.key,
  probability: icons.dices,
  relevance: icons.meaning,
  off: icons.circleMinus,
  never: icons.warning,
};
