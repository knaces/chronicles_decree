// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { computed, defineComponent, h, provide } from 'vue';
import { mount } from '@vue/test-utils';
import { WINDOW_CHROME_KEY } from '@/components/container/window-chrome';
import type { WindowChrome } from '@/components/container/window-chrome';
import { useMediaDialogFrame } from '../use-media-dialog-frame';

function harness(options: {
  storeManaged: boolean;
  chrome?: WindowChrome;
  closeStore: () => void;
}) {
  const Harness = defineComponent({
    setup() {
      const storeManaged = computed(() => options.storeManaged);
      const frame = useMediaDialogFrame({
        storeManaged,
        closeStoreDialog: options.closeStore,
      });
      return {
        open: frame.open,
        windowHost: frame.windowHost,
        closeSurface: frame.closeSurface,
        onOpenChange: frame.onOpenChange,
      };
    },
    template: `
      <div>
        <button data-test-close @click="closeSurface()">Close</button>
        <button data-test-dismiss @click="onOpenChange(false)">Dismiss</button>
        <button data-test-open @click="onOpenChange(true)">Open</button>
        <span data-test-open-state>{{ open }}</span>
        <span data-test-window-host>{{ windowHost }}</span>
      </div>
    `,
  });
  // provide() targets descendants, so wrap the harness consumer in a parent.
  const Provider = defineComponent({
    setup() {
      if (options.chrome) provide(WINDOW_CHROME_KEY, options.chrome);
      return () => h(Harness);
    },
  });
  return mount(Provider);
}

function source(relativePath: string): string {
  return readFileSync(
    fileURLToPath(new URL(relativePath, import.meta.url)),
    'utf8',
  );
}

describe('useMediaDialogFrame', () => {
  it('closes the store-managed dialog while retaining overlay ownership', async () => {
    const closeStore = vi.fn();
    const closeChrome = vi.fn();
    const wrapper = harness({
      storeManaged: true,
      closeStore,
      chrome: {
        closable: true,
        close: closeChrome,
        dock: { label: 'Dock', ariaLabel: 'Dock Image back', onClick: vi.fn() },
      },
    });
    expect(wrapper.find('[data-test-open-state]').text()).toBe('true');
    expect(wrapper.find('[data-test-window-host]').text()).toBe('true');

    await wrapper.find('[data-test-close]').trigger('click');
    expect(closeStore).toHaveBeenCalledTimes(1);
    expect(closeChrome).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test-open-state]').text()).toBe('false');

    // Further close requests while already closed are no-ops.
    await wrapper.find('[data-test-close]').trigger('click');
    expect(closeStore).toHaveBeenCalledTimes(1);
  });

  it('routes non-store-managed close/dismiss through injected chrome and reopens on true', async () => {
    const closeStore = vi.fn();
    const closeChrome = vi.fn();
    const wrapper = harness({
      storeManaged: false,
      closeStore,
      chrome: { close: closeChrome },
    });

    await wrapper.find('[data-test-dismiss]').trigger('click');
    expect(closeChrome).toHaveBeenCalledTimes(1);
    expect(closeStore).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test-open-state]').text()).toBe('true');

    await wrapper.find('[data-test-open]').trigger('click');
    expect(wrapper.find('[data-test-open-state]').text()).toBe('true');
    expect(wrapper.find('[data-test-window-host]').text()).toBe('true');
  });

  it('closes open state locally when no store or injected chrome owns the popout', async () => {
    const wrapper = harness({ storeManaged: false, closeStore: vi.fn() });
    await wrapper.find('[data-test-close]').trigger('click');
    expect(wrapper.find('[data-test-open-state]').text()).toBe('false');
  });
});

describe('shared media frame and dock reuse', () => {
  it('both media dialogs use useMediaDialogFrame and WindowDockButton without duplicate close chains', () => {
    for (const path of [
      '../../components/media/MediaLightbox.vue',
      '../../components/media/MediaInspector.vue',
    ]) {
      const text = source(path);
      expect(text, path).toContain('useMediaDialogFrame');
      expect(text, path).toContain('MediaSurfaceFrame');
      expect(text, path).not.toContain('data-window-dock');
      expect(text, path).not.toContain('function closePopoutWindow');
      expect(text, path).not.toContain('window.opener');
    }
  });

  it('window chrome and popout ActionContainer reuse WindowDockButton', () => {
    for (const path of [
      '../../components/container/WindowChromeFrame.vue',
      '../../views/PopoutView.vue',
    ]) {
      const text = source(path);
      expect(text, path).toContain('WindowDockButton');
      expect(text, path).not.toContain('data-window-dock');
    }
  });
});
