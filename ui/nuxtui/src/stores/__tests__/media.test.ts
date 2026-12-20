import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPinia, setActivePinia } from 'pinia';
import { useMediaStore } from '../media';

const DEAD_GUARD_RE = /typeof\s+chat\.[\w$]+\s*(?:===|!==|==|!=)\s*['"]function['"]/;

beforeEach(() => {
  setActivePinia(createPinia());
});

describe('media store dialog state', () => {
  it('opens lightbox and inspector independently and ignores empty ids', () => {
    const media = useMediaStore();
    expect(media.lightbox).toBeNull();
    expect(media.inspector).toBeNull();

    media.openLightbox('', 'img1');
    media.openLightbox('c1', '');
    expect(media.lightbox).toBeNull();

    media.openLightbox('c1', 'img1');
    expect(media.lightbox).toEqual({ chatId: 'c1', imageId: 'img1' });

    // Opening the inspector keeps the lightbox open; both may coexist.
    media.openInspector('c1', 'img2');
    expect(media.inspector).toEqual({ chatId: 'c1', imageId: 'img2' });
    expect(media.lightbox).toEqual({ chatId: 'c1', imageId: 'img1' });

    // Closing one clears only its own dialog.
    media.closeInspector();
    expect(media.inspector).toBeNull();
    expect(media.lightbox).toEqual({ chatId: 'c1', imageId: 'img1' });

    media.openInspector('c1', 'img2');
    media.closeLightbox();
    expect(media.lightbox).toBeNull();
    expect(media.inspector).toEqual({ chatId: 'c1', imageId: 'img2' });

    media.closeInspector();
    expect(media.inspector).toBeNull();

    // Opening again replaces the target (no inspector/lightbox cross-clear).
    media.openLightbox('c2', 'img9');
    media.openInspector('c2', 'img8');
    expect(media.lightbox).toEqual({ chatId: 'c2', imageId: 'img9' });
    expect(media.inspector).toEqual({ chatId: 'c2', imageId: 'img8' });
  });

  it('ignores empty ids for inspector as well', () => {
    const media = useMediaStore();
    media.openInspector('', 'img1');
    media.openInspector('c1', '');
    expect(media.inspector).toBeNull();
  });
});

describe('media store collapsed groups', () => {
  it('keys collapsed groups per chat and toggles independently', () => {
    const media = useMediaStore();
    expect(media.isGroupCollapsed('c1', 'turn:1')).toBe(false);

    media.toggleGroup('c1', 'turn:1');
    expect(media.isGroupCollapsed('c1', 'turn:1')).toBe(true);
    expect(media.isGroupCollapsed('c1', 'turn:2')).toBe(false);
    expect(media.isGroupCollapsed('c2', 'turn:1')).toBe(false);
    expect(media.collapsedGroups).toEqual({ 'c1:turn:1': true });

    media.toggleGroup('c2', 'turn:1');
    expect(Object.keys(media.collapsedGroups).sort()).toEqual(['c1:turn:1', 'c2:turn:1']);

    media.toggleGroup('c1', 'turn:1');
    expect(media.isGroupCollapsed('c1', 'turn:1')).toBe(false);
    expect(media.isGroupCollapsed('c2', 'turn:1')).toBe(true);

    // Empty ids are ignored.
    media.toggleGroup('', 'turn:1');
    media.toggleGroup('c1', '');
    expect(media.isGroupCollapsed('', 'turn:1')).toBe(false);
  });

  it('resets collapsed state for one chat or all chats', () => {
    const media = useMediaStore();
    media.toggleGroup('c1', 'a');
    media.toggleGroup('c1', 'b');
    media.toggleGroup('c2', 'a');
    media.toggleGroup('c10', 'a');

    media.resetCollapsed('c1');
    expect(media.isGroupCollapsed('c1', 'a')).toBe(false);
    expect(media.isGroupCollapsed('c1', 'b')).toBe(false);
    expect(media.isGroupCollapsed('c2', 'a')).toBe(true);
    expect(media.isGroupCollapsed('c10', 'a')).toBe(true);

    media.resetCollapsed();
    expect(media.collapsedGroups).toEqual({});
  });
});

describe('dead store guard removal', () => {
  it('has no dead typeof chat.* function guards in media/party/activity surfaces', () => {
    for (const relativePath of [
      '../../components/panels/MediaPanel.vue',
      '../../components/panels/PartyPanel.vue',
      '../../components/panels/ActivityPanel.vue',
      '../../components/settings/ChatSettingsDialog.vue',
    ]) {
      const filePath = fileURLToPath(new URL(relativePath, import.meta.url));
      const source = readFileSync(filePath, 'utf8');
      expect(DEAD_GUARD_RE.test(source), relativePath).toBe(false);
    }
  });
});
