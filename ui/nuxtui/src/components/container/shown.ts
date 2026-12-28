// Whether a part of the page that stays built, such as a tab, is on show.
import { computed, inject, provide } from 'vue';
import type { ComputedRef, InjectionKey, Ref } from 'vue';

const SHOWN: InjectionKey<Readonly<Ref<boolean>>> = Symbol('shown');

export function provideShown(shown: () => boolean): void {
  provide(SHOWN, computed(shown));
}

/** True where nothing above can be hidden. */
export function useShown(): ComputedRef<boolean> {
  const shown = inject(SHOWN, null);
  return computed(() => shown?.value ?? true);
}
