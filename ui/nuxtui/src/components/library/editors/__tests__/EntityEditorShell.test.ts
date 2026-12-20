// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, provide } from 'vue';
import type { VNode } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import EntityEditorShell from '../EntityEditorShell.vue';
import { WINDOW_CHROME_KEY } from '@/components/container/window-chrome';
import type { WindowChrome } from '@/components/container/window-chrome';

enableAutoUnmount(afterEach);

function mountShell(
  options: {
    props?: Record<string, unknown>;
    chrome?: WindowChrome;
    slot?: () => VNode;
  } = {},
) {
  const Host = defineComponent({
    name: 'EntityEditorShellHost',
    setup() {
      if (options.chrome) provide(WINDOW_CHROME_KEY, options.chrome);
      return () =>
        h(
          EntityEditorShell,
          { kind: 'universe', title: 'Universe: Alpha', ...(options.props ?? {}) },
          {
            default: () =>
              options.slot
                ? options.slot()
                : h('input', { 'data-test-input': '', type: 'text' }),
            actions: () =>
              h('button', { 'data-test-action': '', type: 'button' }, 'Guided'),
          },
        );
    },
  });
  const wrapper = mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(Host) },
    attachTo: document.body,
  });
  return { wrapper, shell: wrapper.findComponent(EntityEditorShell) };
}

function dispatchKey(target: Element, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

describe('EntityEditorShell keyboard contract', () => {
  it('triggers Save on Ctrl+S (Mod on non-mac) only when dirty and enabled', async () => {
    const { wrapper, shell } = mountShell({ props: { dirty: true } });
    await nextTick();
    const input = wrapper.find('[data-test-input]').element;
    const ctrlEvent = dispatchKey(input, { key: 's', ctrlKey: true });
    await nextTick();
    expect(ctrlEvent.defaultPrevented).toBe(true);
    expect(shell.emitted('save')).toHaveLength(1);

    // Meta is not the Mod key on non-mac platforms.
    const metaEvent = dispatchKey(input, { key: 'S', metaKey: true });
    await nextTick();
    expect(metaEvent.defaultPrevented).toBe(false);
    expect(shell.emitted('save')).toHaveLength(1);

    const disabled = mountShell({ props: { dirty: true, saveDisabled: true } });
    await nextTick();
    dispatchKey(disabled.wrapper.find('[data-test-input]').element, { key: 's', ctrlKey: true });
    await nextTick();
    expect(disabled.shell.emitted('save')).toBeUndefined();

    const saving = mountShell({ props: { dirty: true, saving: true } });
    await nextTick();
    dispatchKey(saving.wrapper.find('[data-test-input]').element, { key: 's', ctrlKey: true });
    await nextTick();
    expect(saving.shell.emitted('save')).toBeUndefined();

    const clean = mountShell({ props: { dirty: false } });
    await nextTick();
    dispatchKey(clean.wrapper.find('[data-test-input]').element, { key: 's', ctrlKey: true });
    await nextTick();
    expect(clean.shell.emitted('save')).toBeUndefined();
  });

  it('treats Mod+S as Meta+S on macOS and ignores IME composition events', async () => {
    const original = Object.getOwnPropertyDescriptor(window.navigator, 'platform');
    Object.defineProperty(window.navigator, 'platform', {
      value: 'MacIntel',
      configurable: true,
    });
    try {
      const { wrapper, shell } = mountShell({ props: { dirty: true } });
      await nextTick();
      const input = wrapper.find('[data-test-input]').element;

      const ctrlEvent = dispatchKey(input, { key: 's', ctrlKey: true });
      await nextTick();
      expect(ctrlEvent.defaultPrevented).toBe(false);
      expect(shell.emitted('save')).toBeUndefined();

      const imeEvent = dispatchKey(input, { key: 's', metaKey: true, isComposing: true });
      await nextTick();
      expect(imeEvent.defaultPrevented).toBe(false);
      expect(shell.emitted('save')).toBeUndefined();

      const metaEvent = dispatchKey(input, { key: 'S', metaKey: true });
      await nextTick();
      expect(metaEvent.defaultPrevented).toBe(true);
      expect(shell.emitted('save')).toHaveLength(1);
    } finally {
      if (original) Object.defineProperty(window.navigator, 'platform', original);
      else Reflect.deleteProperty(window.navigator, 'platform');
    }
  });

  it('opens the dirty cancel guard on Esc and is a no-op when clean', async () => {
    const { wrapper, shell } = mountShell({ props: { dirty: true } });
    await nextTick();
    const input = wrapper.find('[data-test-input]').element;

    const composingEsc = dispatchKey(input, { key: 'Escape', isComposing: true });
    await nextTick();
    expect(composingEsc.defaultPrevented).toBe(false);
    expect(shell.emitted('cancel')).toBeUndefined();

    const escEvent = dispatchKey(input, { key: 'Escape' });
    await nextTick();
    expect(escEvent.defaultPrevented).toBe(true);
    expect(shell.emitted('cancel')).toHaveLength(1);

    const clean = mountShell({ props: { dirty: false } });
    await nextTick();
    const cleanEvent = dispatchKey(clean.wrapper.find('[data-test-input]').element, {
      key: 'Escape',
    });
    await nextTick();
    expect(cleanEvent.defaultPrevented).toBe(false);
    expect(clean.shell.emitted('cancel')).toBeUndefined();
  });

  it('handles parent save and cancel from an unhandled nested EntryEditor', async () => {
    const nested = mountShell({
      props: { dirty: true },
      slot: () =>
        h('div', { 'data-entry-editor': '' }, [
          h('input', { 'data-test-nested-input': '', type: 'text' }),
        ]),
    });
    await nextTick();
    const nestedInput = nested.wrapper.find('[data-test-nested-input]').element;

    const save = dispatchKey(nestedInput, { key: 's', ctrlKey: true });
    await nextTick();
    expect(save.defaultPrevented).toBe(true);
    expect(nested.shell.emitted('save')).toHaveLength(1);

    const esc = dispatchKey(nestedInput, { key: 'Escape' });
    await nextTick();
    expect(esc.defaultPrevented).toBe(true);
    expect(nested.shell.emitted('cancel')).toHaveLength(1);
  });

  it('skips events a nested editor already prevented or stopped', async () => {
    const prevented = mountShell({ props: { dirty: true } });
    await nextTick();
    const input = prevented.wrapper.find('[data-test-input]').element;
    input.addEventListener('keydown', (event) => event.preventDefault());
    dispatchKey(input, { key: 's', ctrlKey: true });
    dispatchKey(input, { key: 'Escape' });
    await nextTick();
    expect(prevented.shell.emitted('save')).toBeUndefined();
    expect(prevented.shell.emitted('cancel')).toBeUndefined();

    const stopped = mountShell({
      props: { dirty: true },
      slot: () =>
        h('div', { 'data-entry-editor': '' }, [
          h('input', { 'data-test-nested-input': '', type: 'text' }),
        ]),
    });
    await nextTick();
    const container = stopped.wrapper.find('[data-entry-editor]').element;
    container.addEventListener('keydown', (event) => event.stopPropagation());
    const nestedInput = stopped.wrapper.find('[data-test-nested-input]').element;
    const save = dispatchKey(nestedInput, { key: 's', ctrlKey: true });
    const esc = dispatchKey(nestedInput, { key: 'Escape' });
    await nextTick();
    expect(save.defaultPrevented).toBe(false);
    expect(esc.defaultPrevented).toBe(false);
    expect(stopped.shell.emitted('save')).toBeUndefined();
    expect(stopped.shell.emitted('cancel')).toBeUndefined();
  });

  it('rejects extra modifiers and legacy IME keyCode 229', async () => {
    const { wrapper, shell } = mountShell({ props: { dirty: true } });
    await nextTick();
    const input = wrapper.find('[data-test-input]').element;

    const extraModifiers: KeyboardEventInit[] = [
      { key: 's', ctrlKey: true, shiftKey: true },
      { key: 's', ctrlKey: true, altKey: true },
      { key: 's', ctrlKey: true, metaKey: true },
      { key: 'S', metaKey: true },
      { key: 'Escape', ctrlKey: true },
      { key: 'Escape', altKey: true },
    ];
    for (const init of extraModifiers) {
      const event = dispatchKey(input, init);
      await nextTick();
      expect(event.defaultPrevented).toBe(false);
    }
    expect(shell.emitted('save')).toBeUndefined();
    expect(shell.emitted('cancel')).toBeUndefined();

    const legacyIme = new KeyboardEvent('keydown', {
      key: 's',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(legacyIme, 'keyCode', { value: 229 });
    input.dispatchEvent(legacyIme);
    await nextTick();
    expect(legacyIme.defaultPrevented).toBe(false);
    expect(shell.emitted('save')).toBeUndefined();
  });
});

describe('EntityEditorShell window chrome and state alerts', () => {
  it('renders injected window chrome inside one AppContainer with Close and Dock actions', async () => {
    const close = vi.fn();
    const dock = vi.fn();
    const { wrapper } = mountShell({
      props: { dirty: true },
      chrome: {
        closable: true,
        close,
        dock: {
          label: 'Dock',
          ariaLabel: 'Dock Editor back into the app',
          onClick: dock,
        },
      },
    });
    await nextTick();
    const containers = wrapper.findAll('[data-app-container]');
    expect(containers).toHaveLength(1);
    expect(containers[0]!.attributes('data-variant')).toBe('window');
    expect(wrapper.find('[data-window-chrome="true"]').exists()).toBe(true);
    expect(wrapper.find('[data-test-action]').exists()).toBe(true);

    const closeButton = wrapper.find('[data-container-header] button[aria-label="Close"]');
    expect(closeButton.exists()).toBe(true);
    await closeButton.trigger('click');
    expect(close).toHaveBeenCalledTimes(1);

    const dockButton = wrapper.find('[data-window-dock]');
    expect(dockButton.exists()).toBe(true);
    expect(dockButton.attributes('aria-label')).toBe('Dock Editor back into the app');
    await dockButton.trigger('click');
    expect(dock).toHaveBeenCalledTimes(1);
  });

  it('suppresses Retry for deleted missing records and keeps Retry for load failures', async () => {
    const deleted = mountShell({
      props: {
        loadState: 'missing',
        missingText: 'Universe was deleted.',
        missingDeleted: true,
      },
    });
    await nextTick();
    expect(deleted.wrapper.find('[data-editor-missing-deleted="true"]').exists()).toBe(true);
    expect(deleted.wrapper.find('[data-editor-missing-retry]').exists()).toBe(false);
    expect(deleted.wrapper.find('[data-editor-missing]').text()).toContain(
      'Choose another record',
    );

    const failed = mountShell({
      props: {
        loadState: 'missing',
        missingText: 'Universe "u1" was not found.',
      },
    });
    await nextTick();
    expect(failed.wrapper.find('[data-editor-missing-deleted="false"]').exists()).toBe(true);
    const retry = failed.wrapper.find('[data-editor-missing-retry]');
    expect(retry.exists()).toBe(true);
    await retry.trigger('click');
    expect(failed.shell.emitted('retryLoad')).toHaveLength(1);
  });
});
