// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { h } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import { SHORTCUTS, detectPlatform, formatKeyCombo, shortcutHelpGroups } from '@/app/hotkeys';
import { closeOverlay, openOverlay, overlayState } from '@/surfaces/overlay';
import ShortcutsDialog from '../ShortcutsDialog.vue';

enableAutoUnmount(afterEach);

function mountDialog() {
  return mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () =>
        h(ShortcutsDialog, { context: { surfaceId: 'app.shortcuts' } }),
    },
    attachTo: document.body,
  });
}

async function settle(): Promise<void> {
  await flushPromises();
}

describe('ShortcutsDialog', () => {
  beforeEach(() => {
    closeOverlay();
    document.body.innerHTML = '';
  });

  it('renders scope-grouped shortcuts from the hotkey registry with formatted kbd combos', async () => {
    const app = mountDialog();
    await settle();
    const root = app.find('[data-shortcuts-dialog]');
    expect(root.exists()).toBe(true);

    const groups = root.findAll('[data-shortcuts-group]');
    expect(groups.map((group) => group.attributes('data-shortcuts-group'))).toEqual(
      shortcutHelpGroups(detectPlatform()).map((group) => group.scope),
    );
    expect(groups.map((group) => group.attributes('data-shortcuts-group'))).toEqual([
      'global',
      'chat',
      'composer',
      'editor',
    ]);

    // Every registry entry appears once with its platform-formatted combo in a <kbd>.
    const helpGroups = shortcutHelpGroups(detectPlatform());
    const entries = helpGroups.flatMap((group) => group.entries);
    expect(entries).toHaveLength(SHORTCUTS.length);
    expect(root.findAll('kbd')).toHaveLength(SHORTCUTS.length);

    for (const entry of entries) {
      const label = root.find(`[data-shortcut-id="${entry.id}"]`);
      expect(label.exists()).toBe(true);
      expect(label.text()).toBe(entry.label);
      const kbd = label.element.nextElementSibling?.querySelector('kbd');
      expect(kbd?.textContent?.trim()).toBe(entry.keys);
    }

    const spotlight = root.find('[data-shortcut-id="global.spotlight"]');
    const spotlightKbd = spotlight.element.nextElementSibling?.querySelector('kbd');
    expect(spotlightKbd?.textContent?.trim()).toBe(
      formatKeyCombo('Mod+K', detectPlatform()),
    );
    expect(formatKeyCombo('Mod+K', detectPlatform())).toMatch(/^(Ctrl|Cmd)\+K$/);

    // Help renders scope labels from the single label source.
    expect(groups.map((group) => group.find('h3').text())).toEqual(
      shortcutHelpGroups(detectPlatform()).map((group) => group.label),
    );
    // Caret-driven slash and unwired global Escape are not keydown entries.
    expect(root.find('[data-shortcut-id="composer.slash"]').exists()).toBe(false);
    expect(root.find('[data-shortcut-id="global.escape"]').exists()).toBe(false);
  });

  it('renders platform-formatted combos for macOS', async () => {
    const original = Object.getOwnPropertyDescriptor(window.navigator, 'platform');
    Object.defineProperty(window.navigator, 'platform', {
      value: 'MacIntel',
      configurable: true,
    });
    try {
      const app = mountDialog();
      await settle();
      const spotlight = app.find('[data-shortcut-id="global.spotlight"]');
      expect(spotlight.element.nextElementSibling?.querySelector('kbd')?.textContent?.trim()).toBe(
        'Cmd+K',
      );
      const forceSend = app.find('[data-shortcut-id="composer.forceSend"]');
      expect(forceSend.element.nextElementSibling?.querySelector('kbd')?.textContent?.trim()).toBe(
        'Cmd+Enter',
      );
      expect(app.find('[data-shortcut-id="editor.save"]').exists()).toBe(true);
      const saveKbd = app
        .find('[data-shortcut-id="editor.save"]')
        .element.nextElementSibling?.querySelector('kbd');
      expect(saveKbd?.textContent?.trim()).toBe('Cmd+S');
      app.unmount();
    } finally {
      if (original) Object.defineProperty(window.navigator, 'platform', original);
      else Reflect.deleteProperty(window.navigator, 'platform');
    }
  });

  it('closes the flat overlay through the shared overlay state', async () => {
    expect(openOverlay('app.shortcuts', { surfaceId: 'app.shortcuts' })).toBe(true);
    const app = mountDialog();
    await settle();
    const close = app.find('[data-shortcuts-close]');
    expect(close.exists()).toBe(true);
    expect(close.text()).toBe('Close');
    expect(close.classes()).toContain('touch-target');
    await close.trigger('click');
    expect(overlayState.value).toBeNull();
  });
});
