import { ref } from 'vue';

/** The panel tab being dragged in this window; its id is what a drop places. */
export const draggedTab = ref<string | null>(null);

export function startTabDrag(event: DragEvent, id: string): void {
  if (!event.dataTransfer) return;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', id);
  // Browsers cancel a drag whose page changes while it starts.
  setTimeout(() => {
    draggedTab.value = id;
  });
}

export function endTabDrag(): void {
  setTimeout(() => {
    draggedTab.value = null;
  });
}

/** Gap between tabs in PanelRegion's strip (`gap-1`). */
const TAB_GAP = 4;

/**
 * True when every tab fits the strip with its label. Before the first layout
 * the widths are 0 and the labels show.
 */
export function tabLabelsFit(tabWidths: readonly number[], available: number): boolean {
  if (available <= 0 || tabWidths.some((width) => width <= 0)) return true;
  const total = tabWidths.reduce((sum, width) => sum + width, TAB_GAP * (tabWidths.length - 1));
  return total <= available + 0.5;
}
