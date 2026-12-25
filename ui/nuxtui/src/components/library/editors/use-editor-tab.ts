// Selected editor tab per entity, kept outside the component so reopening an
// entity returns to the tab it was left on.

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
