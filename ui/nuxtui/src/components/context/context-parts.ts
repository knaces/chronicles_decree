// The one name, color and icon of each thing that fills a prompt, wherever a split is shown.
import { icons } from '@/design/icons';
import type { IconRef } from '@/design/icons';

export type PromptPart = 'instructions' | 'lore' | 'older' | 'summary' | 'turns' | 'free';

/** `color` goes to a UProgressGroup item, which takes any CSS color. */
export const PROMPT_PARTS: Record<PromptPart, { label: string; color: string; icon: IconRef; help?: string }> = {
  instructions: { label: 'Instructions and cards', color: 'var(--part-instructions)', icon: icons.scrollText },
  lore: { label: 'Lore', color: 'var(--part-lore)', icon: icons.book },
  older: {
    label: 'Compressed',
    color: 'var(--part-older)',
    icon: icons.history,
    help: 'Older turns in a shortened form.',
  },
  summary: {
    label: 'COT',
    color: 'var(--part-summary)',
    icon: icons.list,
    help: 'The oldest turns, each as the short plan (COT) the AI wrote for its reply.',
  },
  turns: {
    label: 'Verbatim',
    color: 'var(--part-turns)',
    icon: icons.messagesSquare,
    help: 'Turns sent word for word.',
  },
  free: { label: 'Free', color: 'neutral', icon: icons.circleDashed },
};

/** Unused room is the track itself, and its icon is as faint. */
export const FREE_UI = { indicator: 'bg-transparent', itemLeadingIcon: 'text-dimmed' };
