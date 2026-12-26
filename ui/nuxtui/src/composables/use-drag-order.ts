// Dragging the items of one vertical list into another order. Each item is an
// `li`; a grip in it starts the drag, and a line shows where it would land.
import { ref } from 'vue';

export function useDragOrder(ids: () => readonly string[], place: (id: string, beforeId: string | null) => unknown) {
  const draggedId = ref<string | null>(null);
  /** Item the dragged one would land before; null is the end of the list. */
  const dropBefore = ref<string | null | undefined>(undefined);

  function startDrag(event: DragEvent, id: string): void {
    draggedId.value = id;
    const item = (event.currentTarget as HTMLElement).closest('li');
    if (!event.dataTransfer) return;
    event.dataTransfer.effectAllowed = 'move';
    // Not as text: a text field would take it.
    event.dataTransfer.setData('application/x-list-item', id);
    if (item) event.dataTransfer.setDragImage(item, 12, 12);
  }

  /** For the list itself, so that the gaps between items take the drop too. */
  function allowDrop(event: DragEvent): void {
    if (draggedId.value !== null) event.preventDefault();
  }

  function onDragOver(event: DragEvent, index: number): void {
    if (draggedId.value === null) return;
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const after = event.clientY > box.top + box.height / 2;
    dropBefore.value = ids()[after ? index + 1 : index] ?? null;
  }

  function endDrag(): void {
    draggedId.value = null;
    dropBefore.value = undefined;
  }

  function drop(): void {
    const [id, before] = [draggedId.value, dropBefore.value];
    endDrag();
    if (id !== null && before !== undefined) place(id, before);
  }

  /** Where the line shows beside this item, if it does. */
  function dropLine(id: string): 'before' | 'after' | null {
    if (draggedId.value === null) return null;
    if (dropBefore.value === id) return 'before';
    return dropBefore.value === null && ids().at(-1) === id ? 'after' : null;
  }

  return { draggedId, startDrag, allowDrop, onDragOver, endDrag, drop, dropLine };
}
