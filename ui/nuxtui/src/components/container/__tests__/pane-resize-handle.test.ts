// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { h } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import PaneResizeHandle from '../PaneResizeHandle.vue';

enableAutoUnmount(afterEach);

function mountHandle(
  options: {
    orientation?: 'vertical' | 'horizontal';
    accept?: boolean;
    onNudge?: (direction: -1 | 1, accept: () => void) => void;
    controls?: string;
    valueNow?: number;
    valueMin?: number;
    valueMax?: number;
  } = {},
) {
  const accept = options.accept ?? true;
  const handler =
    options.onNudge ??
    vi.fn((_direction: -1 | 1, acknowledge: () => void) => {
      if (accept) acknowledge();
    });
  const app = mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () =>
        h(PaneResizeHandle, {
          label: 'Resize pane 1',
          orientation: options.orientation,
          controls: options.controls ?? 'pane-list pane-detail',
          valueNow: options.valueNow ?? 300,
          valueMin: options.valueMin ?? 200,
          valueMax: options.valueMax ?? 400,
          onNudge: handler,
        }),
    },
    attachTo: document.body,
  });
  const handle = app.find('[data-pane-resize]').element as HTMLElement;
  return { app, handle, handler };
}

function press(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

describe('PaneResizeHandle ARIA and hit area', () => {
  it('exposes separator role, controls, and clamped value/range', () => {
    const { handle } = mountHandle({
      controls: 'pane-left pane-right',
      valueNow: 900,
      valueMin: 200,
      valueMax: 400,
    });
    expect(handle.getAttribute('role')).toBe('separator');
    expect(handle.getAttribute('tabindex')).toBe('0');
    expect(handle.getAttribute('aria-controls')).toBe('pane-left pane-right');
    expect(handle.getAttribute('aria-valuemin')).toBe('200');
    expect(handle.getAttribute('aria-valuemax')).toBe('400');
    expect(handle.getAttribute('aria-valuenow')).toBe('400');

    const low = mountHandle({ valueNow: 50, valueMin: 200, valueMax: 400 });
    expect(low.handle.getAttribute('aria-valuenow')).toBe('200');

    const inverted = mountHandle({ valueNow: 300, valueMin: 240, valueMax: 120 });
    expect(inverted.handle.getAttribute('aria-valuemin')).toBe('240');
    expect(inverted.handle.getAttribute('aria-valuemax')).toBe('240');
    expect(inverted.handle.getAttribute('aria-valuenow')).toBe('240');
  });

  it('uses the shared hit-slop-separator recipe for narrow and coarse pointers', () => {
    const vertical = mountHandle().handle;
    for (const token of ['hit-slop-separator', 'cursor-col-resize']) {
      expect(vertical.classList.contains(token), token).toBe(true);
    }
    expect(vertical.className).not.toMatch(/(?:^|\s)w-/);
    expect(vertical.className).not.toContain('before:-inset');

    const horizontal = mountHandle({ orientation: 'horizontal' }).handle;
    for (const token of ['hit-slop-separator', 'cursor-row-resize']) {
      expect(horizontal.classList.contains(token), token).toBe(true);
    }
    expect(horizontal.className).not.toMatch(/(?:^|\s)h-/);
    expect(horizontal.className).not.toContain('before:-inset');
  });
});

describe('PaneResizeHandle keyboard', () => {
  it('handles unmodified vertical arrows and prevents only acknowledged nudges', () => {
    const { handle, handler } = mountHandle();
    expect(handle.getAttribute('aria-orientation')).toBe('vertical');

    const left = press(handle, { key: 'ArrowLeft' });
    expect(left.defaultPrevented).toBe(true);
    expect(handler).toHaveBeenLastCalledWith(-1, expect.any(Function));

    const right = press(handle, { key: 'ArrowRight' });
    expect(right.defaultPrevented).toBe(true);
    expect(handler).toHaveBeenLastCalledWith(1, expect.any(Function));
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('leaves unaccepted nudges (bounds no-op) unprevented', () => {
    const { handle } = mountHandle({ accept: false });
    const event = press(handle, { key: 'ArrowLeft' });
    expect(event.defaultPrevented).toBe(false);
  });

  it('ignores extra modifiers, IME, prevented events, and unrelated keys', () => {
    const { handle, handler } = mountHandle();
    for (const init of [
      { key: 'ArrowLeft', ctrlKey: true },
      { key: 'ArrowRight', metaKey: true },
      { key: 'ArrowLeft', altKey: true },
      { key: 'ArrowRight', shiftKey: true },
      { key: 'ArrowLeft', isComposing: true },
    ]) {
      const event = press(handle, init);
      expect(event.defaultPrevented).toBe(false);
    }
    const legacy = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(legacy, 'keyCode', { value: 229 });
    handle.dispatchEvent(legacy);
    expect(legacy.defaultPrevented).toBe(false);

    const prevented = new KeyboardEvent('keydown', {
      key: 'ArrowLeft',
      bubbles: true,
      cancelable: true,
    });
    prevented.preventDefault();
    handle.dispatchEvent(prevented);
    expect(prevented.defaultPrevented).toBe(true);

    const enter = press(handle, { key: 'Enter' });
    expect(enter.defaultPrevented).toBe(false);
    const up = press(handle, { key: 'ArrowUp' });
    expect(up.defaultPrevented).toBe(false);
    expect(handler).not.toHaveBeenCalled();
  });

  it('ignores bubbled keys from descendants', () => {
    const { handle, handler } = mountHandle();
    const child = document.createElement('span');
    handle.appendChild(child);
    const event = press(child, { key: 'ArrowRight' });
    expect(event.defaultPrevented).toBe(false);
    expect(handler).not.toHaveBeenCalled();
  });

  it('maps arrows per orientation', () => {
    const horizontal = mountHandle({ orientation: 'horizontal' });
    expect(horizontal.handle.getAttribute('aria-orientation')).toBe('horizontal');
    const up = press(horizontal.handle, { key: 'ArrowUp' });
    expect(up.defaultPrevented).toBe(true);
    expect(horizontal.handler).toHaveBeenLastCalledWith(-1, expect.any(Function));
    const down = press(horizontal.handle, { key: 'ArrowDown' });
    expect(down.defaultPrevented).toBe(true);
    expect(horizontal.handler).toHaveBeenLastCalledWith(1, expect.any(Function));
    const left = press(horizontal.handle, { key: 'ArrowLeft' });
    expect(left.defaultPrevented).toBe(false);
    expect(horizontal.handler).toHaveBeenCalledTimes(2);
  });
});
