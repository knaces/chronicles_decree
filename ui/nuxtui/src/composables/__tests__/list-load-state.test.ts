import { describe, expect, it } from 'vitest';
import { nextTick, ref } from 'vue';
import { useListLoadState } from '../list-load-state';

function makeInputs() {
  const loaded = ref(false);
  const loading = ref(false);
  const error = ref<string | null>(null);
  const count = ref(0);
  const state = useListLoadState({
    loaded: () => loaded.value,
    loading: () => loading.value,
    error: () => error.value,
    count: () => count.value,
  });
  return { loaded, loading, error, count, state };
}

describe('useListLoadState', () => {
  it('shows the first-load skeleton only while an empty list is genuinely loading', async () => {
    const { loading, state } = makeInputs();
    expect(state.initialLoading.value).toBe(false);

    loading.value = true;
    await nextTick();
    expect(state.initialLoading.value).toBe(true);
    expect(state.refreshing.value).toBe(false);
  });

  it('keeps a loaded empty list on its empty state through a refresh (no skeleton/ghost rows)', () => {
    const { loaded, loading, state } = makeInputs();
    loaded.value = true;
    expect(state.initialLoading.value).toBe(false);
    expect(state.refreshing.value).toBe(false);

    // Post-load refresh of an empty list: the empty state stays; no skeleton
    // and no refreshing strip over nothing.
    loading.value = true;
    expect(state.initialLoading.value).toBe(false);
    expect(state.refreshing.value).toBe(false);

    loading.value = false;
    expect(state.initialLoading.value).toBe(false);
    expect(state.refreshing.value).toBe(false);
  });

  it('keeps cached rows visible during initial load/refresh and gates skeletons on no cached rows', () => {
    const { loaded, loading, count, state } = makeInputs();
    // Stale mirror rows render immediately while a first load is in flight.
    count.value = 2;
    loading.value = true;
    expect(state.initialLoading.value).toBe(false);
    expect(state.refreshing.value).toBe(true);

    // Once loaded, a background refresh keeps rows with the refreshing strip.
    loaded.value = true;
    loading.value = false;
    expect(state.refreshing.value).toBe(false);
    loading.value = true;
    expect(state.initialLoading.value).toBe(false);
    expect(state.refreshing.value).toBe(true);

    // Losing the cached rows only shows a skeleton if the list never loaded.
    loaded.value = false;
    loading.value = true;
    expect(state.initialLoading.value).toBe(false);
    count.value = 0;
    expect(state.initialLoading.value).toBe(true);
  });

  it('suspends both indicators while a load error is present', () => {
    const { loading, error, count, loaded, state } = makeInputs();
    loading.value = true;
    error.value = 'offline';
    expect(state.initialLoading.value).toBe(false);
    expect(state.refreshing.value).toBe(false);

    count.value = 3;
    loaded.value = true;
    expect(state.refreshing.value).toBe(false);

    error.value = null;
    expect(state.refreshing.value).toBe(true);
  });
});
