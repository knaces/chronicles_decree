import { inject, provide } from 'vue';
import type { InjectionKey } from 'vue';
import type { Guide } from '@/guide/content';
import type { GuideJump } from '@/guide/links';

export interface GuideContext {
  guide: () => Guide | null;
  open: (topic: string, part?: string) => void;
  jump: (jump: GuideJump) => void;
}

const KEY: InjectionKey<GuideContext> = Symbol('guide');

export const provideGuide = (context: GuideContext): void => provide(KEY, context);

export function useGuide(): GuideContext {
  const context = inject(KEY);
  if (!context) throw new Error('A link of the guide outside the guide');
  return context;
}
