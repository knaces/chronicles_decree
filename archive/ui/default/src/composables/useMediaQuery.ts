// Reactive media query wrapper over @vueuse/core (single source for the
// narrow-rail breakpoint; returns false during SSR/no-DOM).
import { useMediaQuery as useVueUseMediaQuery } from '@vueuse/core';
import type { ComputedRef } from 'vue';

export function useMediaQuery(query: string): ComputedRef<boolean> {
  return useVueUseMediaQuery(query);
}
