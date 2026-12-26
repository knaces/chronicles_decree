// The one way to put a list into another order: a `DragGrip` in every item
// drags it with mouse, pen or finger, and moves it with the arrow keys. Items
// carry `item(id)`; theme.css draws the line where the dragged one would land.
// Plain lists, lists inside lists, cards side by side and virtualized rows all
// work, because only the items on screen are looked at.
import { nextTick, onScopeDispose, ref, useId, watch } from 'vue';

/** A press that moves less than this is a click. */
const DRAG_START_PX = 5;
/** This close to the edge of the scrolling area, the list scrolls along. */
const EDGE_PX = 48;
const MAX_SCROLL_STEP = 14;

export type OrderStep = 'up' | 'down' | 'first' | 'last';

export interface DragOrder {
  ids: () => readonly string[];
  item: (id: string) => Record<string, string | undefined>;
  start: (event: PointerEvent, id: string) => void;
  canMove: (id: string, step: OrderStep) => boolean;
  move: (id: string, step: OrderStep) => Promise<void>;
}

/** The list with one item taken out and put before another (null: at the end). */
export function placeBefore<T>(
  items: readonly T[],
  id: string,
  beforeId: string | null,
  keyOf: (item: T) => string = String,
): T[] {
  const next = [...items];
  const from = next.findIndex((item) => keyOf(item) === id);
  if (from < 0) return next;
  const moved = next.splice(from, 1);
  const at = beforeId === null ? -1 : next.findIndex((item) => keyOf(item) === beforeId);
  next.splice(at < 0 ? next.length : at, 0, ...moved);
  return next;
}

function scrollParent(element: Element): Element | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY)) return node;
  }
  return null;
}

/**
 * `place` puts an item before another one, or at the end for null. Ids are
 * unique within the list and stay with their item.
 */
export function useDragOrder(
  ids: () => readonly string[],
  place: (id: string, beforeId: string | null) => unknown,
): DragOrder {
  const scope = `${useId()}|`;
  const draggedId = ref<string | null>(null);
  /** Item the dragged one would land before; null is the end, undefined is where it is. */
  const dropBefore = ref<string | null | undefined>(undefined);
  /** Cards side by side: the line stands beside an item, not above it. */
  const sideways = ref(false);
  /** Item last moved by a key, which keeps the focus wherever it lands. */
  let steppedId: string | null = null;
  let stop: (() => void) | null = null;

  function elements(): Map<string, HTMLElement> {
    const found = new Map<string, HTMLElement>();
    for (const element of document.querySelectorAll<HTMLElement>('[data-drag-item]')) {
      const key = element.dataset.dragItem ?? '';
      if (key.startsWith(scope)) found.set(key.slice(scope.length), element);
    }
    return found;
  }

  function aim(id: string, x: number, y: number): void {
    const list = ids();
    const onScreen = elements();
    const boxes = list.flatMap((key) => {
      const element = onScreen.get(key);
      return element ? [{ key, box: element.getBoundingClientRect() }] : [];
    });
    sideways.value = boxes.some(({ box }, at) => at > 0 && box.top < boxes[at - 1]!.box.bottom - 1);
    const under = boxes.find(({ box }) =>
      sideways.value
        ? y < box.top || (y < box.bottom && x < box.left + box.width / 2)
        : y < box.top + box.height / 2,
    );
    const last = boxes.at(-1);
    const before = under?.key ?? (last ? (list[list.indexOf(last.key) + 1] ?? null) : undefined);
    const next = list[list.indexOf(id) + 1] ?? null;
    dropBefore.value = before === id || before === next ? undefined : before;
  }

  function start(event: PointerEvent, id: string): void {
    if (event.button !== 0 || !event.isPrimary) return;
    stop?.();
    const [startX, startY] = [event.clientX, event.clientY];
    let [x, y] = [startX, startY];
    const scroller = event.currentTarget instanceof Element ? scrollParent(event.currentTarget) : null;
    let frame = 0;

    const follow = (): void => {
      frame = requestAnimationFrame(follow);
      if (scroller) {
        const box = scroller.getBoundingClientRect();
        const over = y < box.top + EDGE_PX ? y - box.top - EDGE_PX : Math.max(0, y - box.bottom + EDGE_PX);
        if (over !== 0) scroller.scrollTop += Math.max(-1, Math.min(1, over / EDGE_PX)) * MAX_SCROLL_STEP;
      }
      if (ids().includes(id)) aim(id, x, y);
      else finish();
    };
    const onMove = (move: PointerEvent): void => {
      if (move.pointerId !== event.pointerId) return;
      [x, y] = [move.clientX, move.clientY];
      if (draggedId.value !== null) return;
      if (Math.hypot(x - startX, y - startY) < DRAG_START_PX) return;
      draggedId.value = id;
      aim(id, x, y);
      frame = requestAnimationFrame(follow);
    };
    const finish = (): void => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      draggedId.value = null;
      dropBefore.value = undefined;
      stop = null;
    };
    const onUp = (up: PointerEvent): void => {
      if (up.pointerId !== event.pointerId) return;
      const dragged = draggedId.value !== null;
      if (dragged && ids().includes(id)) aim(id, up.clientX, up.clientY);
      const before = dropBefore.value;
      finish();
      if (!dragged) return;
      // The release is not a press on whatever lies under it.
      const swallow = (click: Event): void => {
        click.preventDefault();
        click.stopPropagation();
      };
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallow, true));
      if (before !== undefined) void place(id, before);
    };
    const onCancel = (cancel: PointerEvent): void => {
      if (cancel.pointerId === event.pointerId) finish();
    };
    const onKey = (key: KeyboardEvent): void => {
      if (key.key !== 'Escape' || draggedId.value === null) return;
      key.preventDefault();
      key.stopPropagation();
      finish();
    };
    // On the window: a virtualized row may leave the page while it is dragged.
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
    stop = finish;
  }
  onScopeDispose(() => stop?.());

  function canMove(id: string, step: OrderStep): boolean {
    const at = ids().indexOf(id);
    return at >= 0 && (step === 'up' || step === 'first' ? at > 0 : at < ids().length - 1);
  }

  async function move(id: string, step: OrderStep): Promise<void> {
    if (!canMove(id, step)) return;
    const list = ids();
    const at = list.indexOf(id);
    const before = { up: list[at - 1], down: list[at + 2], first: list[0], last: null }[step] ?? null;
    steppedId = id;
    await place(id, before);
    await keepFocus();
  }

  /** An item that changes places in the page drops the focus it had. */
  async function keepFocus(): Promise<void> {
    if (steppedId === null) return;
    await nextTick();
    if (document.activeElement && document.activeElement !== document.body) return;
    elements().get(steppedId)?.querySelector<HTMLElement>('[data-drag-grip]')?.focus();
  }
  watch(() => ids().join('\n'), keepFocus, { flush: 'post' });

  function item(id: string): Record<string, string | undefined> {
    const at = dropBefore.value;
    const drop = at === id ? 'before' : at === null && ids().at(-1) === id ? 'after' : undefined;
    return {
      'data-drag-item': `${scope}${id}`,
      'data-dragged': draggedId.value === id ? 'true' : undefined,
      'data-drop': drop && (sideways.value ? `${drop}-side` : drop),
    };
  }

  return { ids, item, start, canMove, move };
}
