// Selected editor tab per entity. The library remounts the editor when the
// window crosses the narrow-layout width, so the tab outlives the component.

import { computed, reactive } from 'vue';
import type { Ref } from 'vue';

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
  return { activeTab, onTab };
}
