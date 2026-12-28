// The connections as the user arranged them: their order, which chat
// connections stand in the list below the message box, and whether lists keep
// those with one prompt cache together. Set on the Connections page; kept in
// the synced preferences, so every window and device shows the same.
import { computed } from 'vue';
import { idsAfterMove, mergeOrder } from '@/shared/list-order';
import { useSettingsStore, useUiStateStore } from '@/stores';

export function useConnectionList() {
  const settings = useSettingsStore();
  const ui = useUiStateStore();

  const ordered = computed(() => {
    const order = mergeOrder(ui.prefs.connectionOrder, settings.connections.map(({ id }) => id));
    const place = new Map(order.map((id, index) => [id, index]));
    return [...settings.connections].sort((a, b) => place.get(a.id)! - place.get(b.id)!);
  });
  const cacheGroups = computed(() => ui.prefs.connectionCacheGroups);
  const hidden = computed(() => new Set(ui.prefs.quickListHidden));

  function inQuickList(id: string): boolean {
    return !hidden.value.has(id);
  }
  function setInQuickList(id: string, shown: boolean): Promise<boolean> {
    const others = ui.prefs.quickListHidden.filter((item) => item !== id);
    return ui.setPref('quickListHidden', shown ? others : [...others, id]);
  }
  function setCacheGroups(on: boolean): Promise<boolean> {
    return ui.setPref('connectionCacheGroups', on);
  }
  /** Put a connection in front of another, or last, in a list that shows all of them. */
  async function place(shownIds: readonly string[], id: string, beforeId: string | null): Promise<void> {
    const next = idsAfterMove(shownIds, id, beforeId);
    if (next) await ui.setPref('connectionOrder', next);
  }

  return { ordered, cacheGroups, inQuickList, setInQuickList, setCacheGroups, place };
}
