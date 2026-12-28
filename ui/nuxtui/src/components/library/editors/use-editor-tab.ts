// Selected editor tab per entity, kept outside the component so reopening an
// entity returns to the tab it was left on. A tab is built when it is first
// opened and stays built, so opening a big card costs only the tab on show and
// a tab once opened keeps its state.

import { computed, inject, provide, reactive, watch } from 'vue';
import type { InjectionKey, Ref } from 'vue';
import { useDraftsStore } from '@/stores';

interface EditorTabState {
  activeTab: Readonly<Ref<string>>;
  built: (id: string) => boolean;
}
const STATE: InjectionKey<EditorTabState> = Symbol('editor-tab');

/** For EditorTab.vue, inside an editor that called `useEditorTab`. */
export function useEditorTabState(): EditorTabState {
  const state = inject(STATE);
  if (!state) throw new Error('EditorTab needs useEditorTab in its editor');
  return state;
}

const selected = reactive(new Map<string, string>());

export function useEditorTab<T extends string>(
  kind: string,
  entityId: Ref<string | null | undefined>,
  ids: readonly T[],
): { activeTab: Ref<T>; onTab: (id: string) => void } {
  const key = (): string => `${kind}:${entityId.value ?? ''}`;
  const activeTab = computed<T>({
    get: () => ids.find((id) => id === selected.get(key())) ?? ids[0]!,
    set: (id) => selected.set(key(), id),
  });
  function onTab(id: string): void {
    const next = ids.find((known) => known === id);
    if (next !== undefined) activeTab.value = next;
  }

  // Edits kept over a reload are taken up by the tab they were made in, so all
  // tabs are built then: the card shows as unsaved without opening that tab.
  const tabs = reactive(new Set<string>(useDraftsStore().hasKeptEdits(entityId.value ?? '') ? ids : []));
  watch(activeTab, (id) => tabs.add(id), { immediate: true, flush: 'sync' });
  provide(STATE, { activeTab, built: (id) => tabs.has(id) });
  return { activeTab, onTab };
}
