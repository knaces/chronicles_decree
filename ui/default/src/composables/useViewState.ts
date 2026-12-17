// Reactive per-surface / per-editor view-state persistence over the UI-state
// store (ui.surfaces / ui.editor). Callers get a reactive state object merged
// over defaults; changes are written (debounced for scroll-like values) with
// the context scope (e.g. `chat:<id>` or `ui`). Reads never create rows.
import { ref, watch } from 'vue';
import type { Ref } from 'vue';
import { useUiStateStore } from '@/stores';
import { readViewState, writeViewState } from './view-state';
import type { ViewStateKind } from './view-state';

export interface UseViewStateOptions<T> {
  kind?: ViewStateKind;
  surfaceId: string;
  scope?: () => string;
  defaults: T;
  /** Debounce writes (ms); 0 writes immediately. */
  debounceMs?: number;
}

export function useViewState<T extends Record<string, unknown>>(
  options: UseViewStateOptions<T>,
): { state: Ref<T>; flush: () => Promise<boolean>; reset: () => void } {
  const store = useUiStateStore();
  const kind = options.kind ?? 'surface';
  const scopeOf = () => options.scope?.() ?? 'ui';
  const read = () =>
    readViewState<T>(store, kind, options.surfaceId, scopeOf(), options.defaults);
  const state = ref(read()) as Ref<T>;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let dirty = false;

  function writeNow(): Promise<boolean> {
    dirty = false;
    return writeViewState(store, kind, options.surfaceId, scopeOf(), state.value);
  }

  watch(
    state,
    () => {
      dirty = true;
      if (!options.debounceMs || options.debounceMs <= 0) {
        void writeNow();
        return;
      }
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (dirty) void writeNow();
      }, options.debounceMs);
    },
    { deep: true },
  );

  // External row updates (another window) are adopted only while unchanged.
  watch(
    () => store.rowMap,
    () => {
      if (dirty) return;
      const next = read();
      const current = JSON.stringify(state.value);
      if (JSON.stringify(next) !== current) state.value = next;
    },
  );

  function flush(): Promise<boolean> {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    return writeNow();
  }

  function reset(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    dirty = false;
    state.value = read();
  }

  return { state, flush, reset };
}
