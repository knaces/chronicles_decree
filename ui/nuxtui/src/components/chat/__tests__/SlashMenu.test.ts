// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import SlashMenu from '../SlashMenu.vue';
import type { SlashMenuItem } from '../commands';

enableAutoUnmount(afterEach);

const items: SlashMenuItem[] = [
  { id: 'cmd:image', kind: 'command', label: '/image', detail: 'Generate an image', target: 'image' },
  { id: 'cmd:roll', kind: 'command', label: '/roll', detail: 'Roll dice', target: 'roll' },
  { id: 'qr:1', kind: 'quickReply', label: '/hello', detail: 'Hello there', target: '1' },
];

const anchors: HTMLElement[] = [];

afterEach(() => {
  while (anchors.length > 0) anchors.pop()?.remove();
});

function mountMenu(
  initial: { activeIndex?: number; open?: boolean; items?: SlashMenuItem[] } = {},
) {
  const anchor = document.createElement('div');
  document.body.appendChild(anchor);
  anchors.push(anchor);
  const state = reactive({
    open: initial.open ?? true,
    activeIndex: initial.activeIndex ?? 0,
    items: initial.items ?? items,
  });
  const app = mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () =>
        h(SlashMenu, {
          open: state.open,
          items: state.items,
          activeIndex: state.activeIndex,
          listId: 'slash-menu-test',
          reference: anchor,
        }),
    },
    attachTo: document.body,
  });
  return { app, state, menu: app.findComponent(SlashMenu) };
}

async function settle(): Promise<void> {
  await nextTick();
  await flushPromises();
  await nextTick();
  await nextTick();
}

function itemButtons(): HTMLButtonElement[] {
  return Array.from(
    document.body.querySelectorAll<HTMLButtonElement>('[data-slash-menu] button'),
  );
}

describe('SlashMenu vendor popover + buttons palette', () => {
  it('renders all items in the popover with accessible names and active state', async () => {
    const { state } = mountMenu({ activeIndex: 0 });
    await settle();

    expect(document.body.querySelector('[data-slash-menu]')?.getAttribute('role')).toBe('group');
    const buttons = itemButtons();
    expect(buttons).toHaveLength(3);
    for (const button of buttons) expect(button.classList.contains('touch-target')).toBe(true);
    expect(buttons[0]?.getAttribute('aria-label')).toContain('/image');
    expect(buttons[0]?.getAttribute('aria-label')).toContain('command');
    expect(buttons[0]?.getAttribute('aria-label')).toContain('Generate an image');
    expect(buttons[0]?.textContent).toContain('/image');
    expect(buttons[2]?.getAttribute('aria-label')).toContain('quick reply');
    expect(buttons[0]?.getAttribute('aria-current')).toBe('true');
    expect(buttons[1]?.getAttribute('aria-current')).toBeNull();

    const reveal = vi.spyOn(buttons[1]!, 'scrollIntoView');
    state.activeIndex = 1;
    await settle();
    expect(reveal).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
    expect(document.querySelector('[role="status"]')?.textContent).toContain('/roll');
    await settle();
    const updated = itemButtons();
    expect(updated[0]?.getAttribute('aria-current')).toBeNull();
    expect(updated[1]?.getAttribute('aria-current')).toBe('true');
  });

  it('emits hover on item mouseenter and select on item click', async () => {
    const { menu } = mountMenu({ activeIndex: 0 });
    await settle();

    const buttons = itemButtons();
    buttons[1]!.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
    await nextTick();
    expect(menu.emitted('hover')?.[0]).toEqual([1]);

    buttons[2]!.click();
    await nextTick();
    expect(menu.emitted('select')?.[0]).toEqual([items[2]]);
  });

  it('closes for empty items or open=false and emits update:open on Escape', async () => {
    const empty = mountMenu({ items: [] });
    await settle();
    expect(document.body.querySelector('[data-slash-menu]')).toBeNull();
    empty.app.unmount();

    const { app, state, menu } = mountMenu();
    await settle();
    expect(itemButtons()).toHaveLength(3);

    const content = document.body.querySelector<HTMLElement>('[data-slash-menu]');
    const bubbled = vi.fn();
    document.body.addEventListener('keydown', bubbled);
    try {
      const handled = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      content?.dispatchEvent(handled);
      await nextTick();
      expect(handled.defaultPrevented).toBe(true);
      expect(bubbled).not.toHaveBeenCalled();
      expect(menu.emitted('update:open')?.[0]).toEqual([false]);

      const alias = new KeyboardEvent('keydown', {
        key: 'Esc',
        bubbles: true,
        cancelable: true,
      });
      content?.dispatchEvent(alias);
      await nextTick();
      expect(alias.defaultPrevented).toBe(true);
      expect(menu.emitted('update:open')?.[1]).toEqual([false]);

      // Modified Escape is inert (vendor popover shielded) and unprevented.
      for (const init of [
        { key: 'Escape', ctrlKey: true },
        { key: 'Escape', metaKey: true },
        { key: 'Escape', altKey: true },
        { key: 'Escape', shiftKey: true },
      ]) {
        const modified = new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          ...init,
        });
        content?.dispatchEvent(modified);
        await nextTick();
        expect(modified.defaultPrevented).toBe(false);
      }

      // An already-prevented Escape is not handled again and still bubbles.
      const prevented = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      prevented.preventDefault();
      content?.dispatchEvent(prevented);
      await nextTick();
      expect(prevented.defaultPrevented).toBe(true);
      expect(bubbled).toHaveBeenCalledTimes(1);
      expect(menu.emitted('update:open')).toHaveLength(2);

      // Unrelated keys pass through untouched.
      const unrelated = new KeyboardEvent('keydown', {
        key: 'a',
        bubbles: true,
        cancelable: true,
      });
      content?.dispatchEvent(unrelated);
      await nextTick();
      expect(unrelated.defaultPrevented).toBe(false);
      expect(bubbled).toHaveBeenCalledTimes(2);

      // IME composition Escape stays inert and unprevented.
      const before = menu.emitted('update:open')?.length ?? 0;
      const composing = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
        isComposing: true,
      });
      content?.dispatchEvent(composing);
      const legacy = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(legacy, 'keyCode', { value: 229 });
      content?.dispatchEvent(legacy);
      await nextTick();
      expect(composing.defaultPrevented).toBe(false);
      expect(legacy.defaultPrevented).toBe(false);
      expect(menu.emitted('update:open')?.length ?? 0).toBe(before);
    } finally {
      document.body.removeEventListener('keydown', bubbled);
    }

    state.open = false;
    await settle();
    expect(document.body.querySelector('[data-slash-menu]')).toBeNull();
    app.unmount();
  });
});
