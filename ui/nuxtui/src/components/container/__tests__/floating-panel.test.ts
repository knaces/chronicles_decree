// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { enableAutoUnmount } from '@vue/test-utils';
import FloatingPanel from '../FloatingPanel.vue';
import { clampPosition } from '../dialog-drag';
import { mountInApp } from './mount';

enableAutoUnmount(afterEach);

const box = { x: 700, y: 500, width: 300, height: 200 };

function open(bounds: { width: number; height: number }) {
  const wrapper = mountInApp(FloatingPanel, { props: { title: 'Lore', box, bounds } });
  const style = wrapper.find<HTMLElement>('[data-floating-panel]').element.style;
  return { wrapper, style };
}

describe('FloatingPanel', () => {
  it('shows where it was left when there is room, else at the nearest place and size that fits', () => {
    const wide = open({ width: 1200, height: 800 }).style;
    expect([wide.left, wide.top, wide.width, wide.height]).toEqual(['700px', '500px', '300px', '200px']);
    const small = open({ width: 800, height: 600 }).style;
    expect([small.left, small.top]).toEqual(['500px', '400px']);
    const tiny = open({ width: 250, height: 150 }).style;
    expect([tiny.left, tiny.top, tiny.width, tiny.height]).toEqual(['0px', '0px', '250px', '150px']);
  });

  it('moves with the arrow keys, not past the edge', async () => {
    const { wrapper } = open({ width: 1010, height: 800 });
    const grip = wrapper.find('[data-drag-handle]');
    await grip.trigger('keydown', { key: 'ArrowUp' });
    await grip.trigger('keydown', { key: 'ArrowRight' });
    expect(wrapper.emitted('change')).toEqual([[{ ...box, y: 476 }], [{ ...box, x: 710 }]]);
  });

  it('keeps a box inside its bounds and starts one that is too large at 0', () => {
    const bounds = { width: 1000, height: 700 };
    expect(clampPosition({ x: -40, y: 900 }, box, bounds)).toEqual({ x: 0, y: 500 });
    expect(clampPosition({ x: 50, y: 50 }, { width: 1200, height: 900 }, bounds)).toEqual({ x: 0, y: 0 });
  });
});
