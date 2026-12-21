import { computed } from 'vue';
import type { ComputedRef } from 'vue';

// Shared list load-state owner for list panes (library collections and
// connection provider lists). One place decides when a skeleton represents a
// genuinely empty first load, when cached rows are being refreshed in the
// background, and when a settled empty list stays on its empty state. Once a
// list has loaded (even empty), skeletons never return; a refresh keeps the
// current empty state/content visible and only surfaces the subtle refreshing
// indicator when there is already content to keep visible.

export interface ListLoadStateInput {
  /** True once the owning loader has completed a successful load. */
  loaded: () => boolean;
  /** True while a load/refresh request is in flight. */
  loading: () => boolean;
  /** Current load error message, or null when clear. */
  error: () => string | null;
  /** Number of rows currently available from the list owner/mirror. */
  count: () => number;
}

export interface ListLoadState {
  /** First-load skeleton: loading, never loaded, no error, nothing cached. */
  readonly initialLoading: ComputedRef<boolean>;
  /** Background refresh indicator over already visible rows. */
  readonly refreshing: ComputedRef<boolean>;
}

export function useListLoadState(input: ListLoadStateInput): ListLoadState {
  const initialLoading = computed(
    () =>
      input.loading() &&
      !input.loaded() &&
      input.error() === null &&
      input.count() === 0,
  );
  const refreshing = computed(
    () => input.loading() && input.error() === null && input.count() > 0,
  );
  return { initialLoading, refreshing };
}
