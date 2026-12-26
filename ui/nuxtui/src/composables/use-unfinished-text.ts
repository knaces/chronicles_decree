// Text a field shows but cannot put into its draft yet, such as half-typed JSON.
// The field reports it to the drafts store under the draft it belongs to, so the
// leave guard asks before it is lost. Fields outside a draft report nothing.

import { inject, onBeforeUnmount, provide, useId, watch } from 'vue';
import type { InjectionKey, Ref } from 'vue';
import { useDraftsStore } from '@/stores/drafts';

const DRAFT_KEY: InjectionKey<Readonly<Ref<string | null>>> = Symbol('draft-key');

/** Names the draft that the fields below this component edit. */
export function provideDraftKey(key: Readonly<Ref<string | null>>): void {
  provide(DRAFT_KEY, key);
}

/**
 * `problem` is empty while the draft holds all of the text. A form that collects
 * the errors of its fields passes its own draft key and reports for all of them.
 */
export function useUnfinishedText(
  problem: () => string,
  key: Readonly<Ref<string | null>> | null = inject(DRAFT_KEY, null),
): void {
  if (!key) return;
  const drafts = useDraftsStore();
  const field = useId();
  watch(
    [key, problem],
    ([draft, message]) => drafts.setUnfinished(field, draft ?? '', draft ? message : ''),
    { immediate: true, flush: 'sync' },
  );
  onBeforeUnmount(() => drafts.setUnfinished(field, '', ''));
}
