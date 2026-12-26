// The one color and icon of each thing that fills a prompt, wherever a split is shown.
import { icons } from '@/design/icons';
import type { IconRef } from '@/design/icons';

export type PromptPart = 'instructions' | 'lore' | 'older' | 'summary' | 'turns' | 'free';

/** `color` goes to a UProgressGroup item, which takes any CSS color. */
export const PROMPT_PARTS: Record<PromptPart, { color: string; icon: IconRef }> = {
  instructions: { color: 'var(--part-instructions)', icon: icons.scrollText },
  lore: { color: 'var(--part-lore)', icon: icons.book },
  older: { color: 'var(--part-older)', icon: icons.history },
  summary: { color: 'var(--part-summary)', icon: icons.list },
  turns: { color: 'var(--part-turns)', icon: icons.messagesSquare },
  free: { color: 'neutral', icon: icons.circleDashed },
};

/** Unused room is the track itself, and its icon is as faint. */
export const FREE_UI = { indicator: 'bg-transparent', itemLeadingIcon: 'text-dimmed' };
