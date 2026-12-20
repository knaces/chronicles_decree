// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { useHotkeys } from '../hotkeys';
import type { HotkeyHandlers } from '../hotkeys';

enableAutoUnmount(afterEach);

function makeKey(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  return new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
}

function mountHotkeys(
  handlers: HotkeyHandlers,
  enabledRef = ref(true),
  active?: (id: string) => boolean,
) {
  const Comp = defineComponent({
    setup() {
      useHotkeys(handlers, {
        platform: 'other',
        target: window,
        enabled: () => enabledRef.value,
        active,
      });
      return () => h('div');
    },
  });
  return { wrapper: mount(Comp, { attachTo: document.body }), enabledRef };
}

describe('useHotkeys (global shell dispatcher)', () => {
  it('registers one window listener, dispatches matching global shortcuts, and removes it on unmount', () => {
    const palette = vi.fn(() => true);
    const help = vi.fn(() => true);
    const { wrapper } = mountHotkeys({
      'global.spotlight': palette,
      'global.help': help,
    });

    const modK = makeKey('k', { ctrlKey: true });
    window.dispatchEvent(modK);
    expect(palette).toHaveBeenCalledTimes(1);
    expect(modK.defaultPrevented).toBe(true);

    const question = makeKey('?', { shiftKey: true });
    window.dispatchEvent(question);
    expect(help).toHaveBeenCalledTimes(1);
    expect(question.defaultPrevented).toBe(true);

    // Unhandled registry entries (no handler mapped) stay inert.
    const modJ = makeKey('j', { ctrlKey: true });
    window.dispatchEvent(modJ);
    expect(modJ.defaultPrevented).toBe(false);

    wrapper.unmount();
    window.dispatchEvent(makeKey('k', { ctrlKey: true }));
    expect(palette).toHaveBeenCalledTimes(1);
  });

  it('does not hijack typing inside inputs but keeps Mod combos active there', () => {
    const palette = vi.fn(() => true);
    const help = vi.fn(() => true);
    const { wrapper } = mountHotkeys({
      'global.spotlight': palette,
      'global.help': help,
    });

    const input = document.createElement('input');
    document.body.appendChild(input);

    const question = makeKey('?', { shiftKey: true });
    input.dispatchEvent(question);
    expect(help).not.toHaveBeenCalled();
    expect(question.defaultPrevented).toBe(false);

    const modK = makeKey('k', { ctrlKey: true });
    input.dispatchEvent(modK);
    expect(palette).toHaveBeenCalledTimes(1);
    expect(modK.defaultPrevented).toBe(true);

    input.remove();
    wrapper.unmount();
  });

  it('skips dispatch while disabled (auth/minimal layouts) and ignores composition events', () => {
    const palette = vi.fn(() => true);
    const { wrapper, enabledRef } = mountHotkeys({ 'global.spotlight': palette });
    enabledRef.value = false;
    window.dispatchEvent(makeKey('k', { ctrlKey: true }));
    expect(palette).not.toHaveBeenCalled();

    enabledRef.value = true;
    const composing = makeKey('k', { ctrlKey: true, isComposing: true });
    window.dispatchEvent(composing);
    expect(palette).not.toHaveBeenCalled();
    expect(composing.defaultPrevented).toBe(false);

    wrapper.unmount();
  });

  it('skips entries gated by active without preventing default while other entries still dispatch', () => {
    let allowRail = false;
    const palette = vi.fn(() => true);
    const rail = vi.fn(() => true);
    const { wrapper } = mountHotkeys(
      { 'global.spotlight': palette, 'global.toggleLeftRail': rail },
      ref(true),
      (id) => id !== 'global.toggleLeftRail' || allowRail,
    );

    const blocked = makeKey('b', { ctrlKey: true });
    window.dispatchEvent(blocked);
    expect(rail).not.toHaveBeenCalled();
    expect(blocked.defaultPrevented).toBe(false);

    const paletteEvent = makeKey('k', { ctrlKey: true });
    window.dispatchEvent(paletteEvent);
    expect(palette).toHaveBeenCalledTimes(1);
    expect(paletteEvent.defaultPrevented).toBe(true);

    allowRail = true;
    const allowed = makeKey('b', { ctrlKey: true });
    window.dispatchEvent(allowed);
    expect(rail).toHaveBeenCalledTimes(1);
    expect(allowed.defaultPrevented).toBe(true);

    wrapper.unmount();
  });

  it('supports per-binding boolean/getter active gates without firing inactive handlers', () => {
    let railActive = false;
    const palette = vi.fn(() => true);
    const rail = vi.fn(() => true);
    const { wrapper } = mountHotkeys({
      'global.spotlight': { handler: palette, active: true },
      'global.toggleLeftRail': { handler: rail, active: () => railActive },
    });

    const blocked = makeKey('b', { ctrlKey: true });
    window.dispatchEvent(blocked);
    expect(rail).not.toHaveBeenCalled();
    expect(blocked.defaultPrevented).toBe(false);

    const paletteEvent = makeKey('k', { ctrlKey: true });
    window.dispatchEvent(paletteEvent);
    expect(palette).toHaveBeenCalledTimes(1);
    expect(paletteEvent.defaultPrevented).toBe(true);

    railActive = true;
    const allowed = makeKey('b', { ctrlKey: true });
    window.dispatchEvent(allowed);
    expect(rail).toHaveBeenCalledTimes(1);
    expect(allowed.defaultPrevented).toBe(true);

    wrapper.unmount();
  });

  it('prevents default only when an active handler reports handled', () => {
    const ignored = vi.fn(() => false);
    const handled = vi.fn(() => true);
    const { wrapper } = mountHotkeys({
      'global.spotlight': { handler: ignored, active: () => true },
      'global.help': { handler: handled, active: true },
    });

    const modK = makeKey('k', { ctrlKey: true });
    window.dispatchEvent(modK);
    expect(ignored).toHaveBeenCalledTimes(1);
    expect(modK.defaultPrevented).toBe(false);

    const question = makeKey('?', { shiftKey: true });
    window.dispatchEvent(question);
    expect(handled).toHaveBeenCalledTimes(1);
    expect(question.defaultPrevented).toBe(true);

    wrapper.unmount();
  });
});
