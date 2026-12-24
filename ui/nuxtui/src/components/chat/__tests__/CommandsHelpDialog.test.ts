// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { h } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import { detectPlatform, formatKeyCombo, shortcutKeys } from '@/app/hotkeys';
import CommandsHelpDialog from '../CommandsHelpDialog.vue';

enableAutoUnmount(afterEach);

function mountDialog() {
  return mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () => h(CommandsHelpDialog, { open: true }),
    },
    attachTo: document.body,
  });
}

async function settle(): Promise<void> {
  await flushPromises();
}

async function withPlatform(value: string, run: () => Promise<void>): Promise<void> {
  const original = Object.getOwnPropertyDescriptor(window.navigator, 'platform');
  Object.defineProperty(window.navigator, 'platform', { value, configurable: true });
  try {
    await run();
  } finally {
    if (original) Object.defineProperty(window.navigator, 'platform', original);
    else Reflect.deleteProperty(window.navigator, 'platform');
  }
}

function helpRoot(): Element {
  const root = document.body.querySelector('[data-commands-help]');
  expect(root).not.toBeNull();
  return root!;
}

function kbdTexts(): string[] {
  return Array.from(helpRoot().querySelectorAll('kbd')).map(
    (kbd) => kbd.textContent?.trim() ?? '',
  );
}

describe('CommandsHelpDialog', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('renders registry keyboard hints formatted for Windows/Linux', async () => {
    await withPlatform('Win32', async () => {
      const app = mountDialog();
      await settle();
      const platform = detectPlatform();
      expect(platform).toBe('other');
      expect(kbdTexts()).toEqual([
        formatKeyCombo(shortcutKeys('composer.send'), platform),
        formatKeyCombo(shortcutKeys('composer.newline'), platform),
        formatKeyCombo(shortcutKeys('composer.forceSend'), platform),
        formatKeyCombo(shortcutKeys('composer.escape'), platform),
      ]);
      expect(kbdTexts()).toEqual(['Enter', 'Shift+Enter', 'Ctrl+Enter', 'Esc']);
      expect(kbdTexts()).not.toContain('/');
      const text = (helpRoot().textContent ?? '').replace(/\s+/g, ' ');
      expect(text).toContain('Type / at a line start or after whitespace');
      app.unmount();
    });
  });

  it('formats Mod+Enter as Cmd+Enter on macOS', async () => {
    await withPlatform('MacIntel', async () => {
      const app = mountDialog();
      await settle();
      expect(detectPlatform()).toBe('mac');
      expect(kbdTexts()).toEqual(['Enter', 'Shift+Enter', 'Cmd+Enter', 'Esc']);
      expect(kbdTexts()).not.toContain('Ctrl+Enter');
      expect((helpRoot().textContent ?? '')).toContain('/image');
      app.unmount();
    });
  });

  it('closes through update:open', async () => {
    const app = mountDialog();
    await settle();
    const dialog = app.findComponent(CommandsHelpDialog);
    const close = document.body.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="Close"]');
    expect(close).not.toBeNull();
    expect(document.body.querySelectorAll('[role="dialog"] button[aria-label="Close"]')).toHaveLength(1);
    close!.click();
    await settle();
    expect(dialog.emitted('update:open')?.[0]).toEqual([false]);
    app.unmount();
  });
});
