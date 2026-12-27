// The displays of the State panel as the person arranged them: their order,
// kept per universe card, and which ones are open in their own browser window.
import { computed } from 'vue';
import { stateSections } from '@/components/context/state-view';
import type { StateSection } from '@/components/context/state-view';
import { chatSettingValue, makeUiKey, UI_NAMESPACE_NAMES, useChatStore, useUiStateStore } from '@/stores';
import { idsAfterMove, mergeOrder } from '@/shared/list-order';
import {
  closeTrackedSurfaceWindow,
  focusOrReopenSurfaceWindow,
  stateDisplayInstanceKey,
  windowOpenFailureNotice,
} from '@/surfaces';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { usePopOut } from '@/surfaces/pop-out';

const SURFACE = 'chat.state';

export function useStateDisplays(chatId: () => string | null) {
  const chat = useChatStore();
  const ui = useUiStateStore();
  const popOutSurface = usePopOut();
  const toasts = useOutcomeToasts();

  const cardSections = computed(() =>
    stateSections(chat.extensionRecords, chat.extensionDefinitions, chat.extensionLayouts, chat.extensionPictures, chat.extensionOwners),
  );

  // --- Order ------------------------------------------------------------------

  const orderKey = computed(() => {
    const card = chatSettingValue(chat.settings, 'universe_id');
    return typeof card === 'string' && card ? makeUiKey('state-order', card) : null;
  });
  const storedOrder = computed<string[]>(() => {
    const value = orderKey.value ? ui.getValue<unknown>(UI_NAMESPACE_NAMES.layout, orderKey.value) : null;
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  });
  const order = computed(() => mergeOrder(storedOrder.value, cardSections.value.map((section) => section.key)));
  const sections = computed<StateSection[]>(() =>
    order.value.flatMap((key) => cardSections.value.filter((section) => section.key === key)),
  );
  /** Whether the person's order differs from the card's. */
  const reordered = computed(() =>
    sections.value.some((section, index) => section.key !== cardSections.value[index]?.key),
  );

  function saveOrder(keys: string[]): void {
    if (orderKey.value) void ui.setValue(UI_NAMESPACE_NAMES.layout, orderKey.value, 'ui', keys);
  }
  /** Put a display in front of another, or last. */
  function place(key: string, before: string | null): void {
    const last = sections.value.at(-1)?.key;
    // Last of those shown, not behind stored ones that show nothing now.
    const target = before ?? (last === undefined ? null : (order.value[order.value.indexOf(last) + 1] ?? null));
    const next = idsAfterMove(order.value, key, target);
    if (next) saveOrder(next);
  }
  function resetOrder(): void {
    saveOrder([]);
  }

  // --- Own windows ------------------------------------------------------------

  const openKeys = computed(
    () =>
      new Set(
        ui.openWindows
          .filter((record) => record.surface === SURFACE && record.host === 'window')
          .map((record) => record.instanceKey),
      ),
  );
  function instanceKey(section: StateSection): string {
    return stateDisplayInstanceKey(chatId() ?? '', section.key);
  }
  function isPopped(section: StateSection): boolean {
    return openKeys.value.has(instanceKey(section));
  }
  function popOut(section: StateSection): void {
    const id = chatId();
    if (!id) return;
    popOutSurface(SURFACE, {
      surfaceId: SURFACE,
      chatId: id,
      extra: { display: section.key, title: section.title },
    });
  }
  function focus(section: StateSection): void {
    const result = focusOrReopenSurfaceWindow(SURFACE, instanceKey(section));
    if (!result.ok) toasts.notice(windowOpenFailureNotice(result, section.title));
  }
  /** Close the display's window, which shows it in the panel again. */
  function dock(section: StateSection): void {
    closeTrackedSurfaceWindow(SURFACE, instanceKey(section));
    void ui.recordWindowClosed(SURFACE, instanceKey(section), 'close');
  }

  return { sections, reordered, place, resetOrder, isPopped, popOut, focus, dock };
}
