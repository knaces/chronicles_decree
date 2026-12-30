import { computed, watch } from 'vue';
import type { CollectionKind } from '@/shared/entity-kinds';
import { tagKey } from '@/shared/tag-menu';
import { useCollectionsStore } from './collections';
import { useUiStateStore } from './uiState';
import { UI_NAMESPACE_NAMES } from './uistate-core';

/** Tags picked to filter the records of one kind. */
export interface TagSelection {
  kind: CollectionKind;
  tags: () => readonly string[];
  set: (tags: string[]) => void;
}

/**
 * Takes the name of a tag group that was undone or renamed, here or in another
 * window, out of what is picked: no record has it, so the list would stay
 * empty. A name that records carry as a tag of their own stays.
 */
export function useRetiredTagGroups(selections: readonly TagSelection[]): void {
  const collections = useCollectionsStore();
  const uiState = useUiStateStore();
  // No row means the preferences are not read yet, not that all groups are gone.
  const names = computed(() =>
    uiState.getRow(UI_NAMESPACE_NAMES.prefs, 'tagMenu')
      ? uiState.prefs.tagMenu.groups.map(({ name }) => tagKey(name))
      : null,
  );
  let before: string[] = [];
  const retired = new Set<string>();

  function carried(kind: CollectionKind): Set<string> {
    const records: readonly { tags?: string[] | null }[] =
      kind === 'promptbook' ? collections.promptbookEntries : collections[kind];
    return new Set(records.flatMap(({ tags }) => (tags ?? []).map(tagKey)));
  }

  watch(
    // A kind that is not loaded yet is looked at once it is.
    [names, () => collections.loaded],
    ([now]) => {
      if (!now) return;
      for (const name of before) retired.add(name);
      for (const name of now) retired.delete(name);
      before = now;
      for (const { kind, tags, set } of selections) {
        if (!collections.loaded[kind] || !tags().some((tag) => retired.has(tagKey(tag)))) continue;
        const real = carried(kind);
        const kept = tags().filter((tag) => !retired.has(tagKey(tag)) || real.has(tagKey(tag)));
        if (kept.length < tags().length) set(kept);
      }
    },
    { immediate: true },
  );
}
