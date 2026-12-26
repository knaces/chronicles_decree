// @vitest-environment happy-dom
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, ref } from 'vue';
import type { DragOrder } from '../use-drag-order';
import { placeBefore, useDragOrder } from '../use-drag-order';

const ROW = 40;

function pointer(type: string, x: number, y: number, target: EventTarget = window): void {
  target.dispatchEvent(
    new PointerEvent(type, { clientX: x, clientY: y, pointerId: 1, isPrimary: true, button: 0, bubbles: true }),
  );
}

/** A list of rows 40px high (`side`: cards 40px wide on one line). */
function mountList(side = false) {
  const ids = ref(['a', 'b', 'c']);
  const place = vi.fn((id: string, before: string | null) => {
    ids.value = placeBefore(ids.value, id, before);
  });
  let order!: DragOrder;
  const wrapper = mount(
    defineComponent(() => {
      order = useDragOrder(() => ids.value, place);
      return () =>
        h('ul', ids.value.map((id) =>
          h('li', { key: id, id, ...order.item(id) }, [
            h('button', { 'data-drag-grip': '', onPointerdown: (event: PointerEvent) => order.start(event, id) }),
          ])));
    }),
    { attachTo: document.body },
  );
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const at = ids.value.indexOf(this.id) * ROW;
    return side ? new DOMRect(at, 0, ROW, ROW) : new DOMRect(0, at, 200, ROW);
  });
  const grip = (id: string) => wrapper.find(`#${id} button`).element as HTMLElement;
  return { wrapper, ids, place, grip, order: () => order };
}

describe('useDragOrder', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('drops an item where the line showed', async () => {
    const { wrapper, ids, grip } = mountList();
    pointer('pointerdown', 5, 10, grip('a'));
    pointer('pointermove', 5, 100);
    await nextTick();
    expect(wrapper.find('#a').attributes('data-dragged')).toBe('true');
    pointer('pointerup', 5, 119);
    expect(ids.value).toEqual(['b', 'c', 'a']);
    await nextTick();
    expect(wrapper.find('[data-drop]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('works for cards side by side', async () => {
    const { wrapper, ids, grip } = mountList(true);
    pointer('pointerdown', 90, 10, grip('c'));
    pointer('pointermove', 5, 10);
    await nextTick();
    expect(wrapper.find('#a').attributes('data-drop')).toBe('before-side');
    pointer('pointerup', 5, 10);
    expect(ids.value).toEqual(['c', 'a', 'b']);
    wrapper.unmount();
  });

  it('leaves the order alone for a press, a drop in place, Escape and a cancelled touch', () => {
    const { wrapper, place, grip } = mountList();
    pointer('pointerdown', 5, 10, grip('a'));
    pointer('pointerup', 6, 12);
    pointer('pointerdown', 5, 10, grip('a'));
    pointer('pointermove', 5, 30);
    pointer('pointerup', 5, 45);
    pointer('pointerdown', 5, 10, grip('a'));
    pointer('pointermove', 5, 100);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    pointer('pointerup', 5, 100);
    pointer('pointerdown', 5, 10, grip('a'));
    pointer('pointermove', 5, 100);
    pointer('pointercancel', 5, 100);
    pointer('pointerup', 5, 100);
    expect(place).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('moves by steps and keeps the focus on the moved grip', async () => {
    const { wrapper, ids, grip, order } = mountList();
    grip('b').focus();
    await order().move('b', 'up');
    expect(ids.value).toEqual(['b', 'a', 'c']);
    expect(document.activeElement).toBe(grip('b'));
    await order().move('b', 'last');
    expect(ids.value).toEqual(['a', 'c', 'b']);
    expect(order().canMove('b', 'down')).toBe(false);
    await order().move('b', 'first');
    expect(ids.value).toEqual(['b', 'a', 'c']);
    wrapper.unmount();
  });

  it('never loses an item whose key another one shares', () => {
    const rows = [{ k: 'x', n: 1 }, { k: 'x', n: 2 }, { k: 'y', n: 3 }];
    expect(placeBefore(rows, 'x', null, (row) => row.k).map((row) => row.n)).toEqual([2, 3, 1]);
  });
});
