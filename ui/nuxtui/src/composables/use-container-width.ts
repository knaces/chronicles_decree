// Container-width breakpoint used by master/detail surfaces (Library lists,
// Lorebook 3-level editor). Width 0 means the ResizeObserver has not measured
// yet; treat that first paint as wide so desktop split panes do not flash.
import { computed, ref } from 'vue';
import type { ComputedRef, Ref } from 'vue';
import { useElementSize } from '@vueuse/core';

export const NARROW_CONTAINER_BREAKPOINT = 768;

export interface ContainerWidthState {
  target: Ref<HTMLElement | null>;
  width: ComputedRef<number>;
  narrow: ComputedRef<boolean>;
}

export function useContainerWidth(
  threshold: number = NARROW_CONTAINER_BREAKPOINT,
): ContainerWidthState {
  const target = ref<HTMLElement | null>(null);
  const { width } = useElementSize(target);
  const rounded = computed(() => Math.round(width.value));
  const narrow = computed(() => rounded.value > 0 && rounded.value < threshold);
  return { target, width: rounded, narrow };
}
