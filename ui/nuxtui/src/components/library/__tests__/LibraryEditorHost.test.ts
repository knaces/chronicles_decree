// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, provide } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import UApp from '@nuxt/ui/components/App.vue';
import type { Book, Card, PromptbookEntry, QuickReply, Sheet } from '@/contracts/wire.generated';

vi.mock('@/sync', async () => (await import('./sync-harness')).createSyncModule());

vi.mock('@/components/library/editors/UniverseEditor.vue', async () => {
  const { defineComponent, h: createElement } = await import('vue');
  return {
    default: defineComponent({
      name: 'UniverseEditorStub',
      props: { context: { type: Object, default: undefined } },
      setup(props) {
        return () =>
          createElement('div', {
            'data-editor-stub': 'universe',
            'data-context-kind': (props.context as { entityKind?: string })?.entityKind ?? '',
            'data-context-id': (props.context as { entityId?: string })?.entityId ?? '',
            'data-context-surface': (props.context as { surfaceId?: string })?.surfaceId ?? '',
          });
      },
    }),
  };
});

vi.mock('@/components/library/editors/CharacterEditor.vue', async () => {
  const { defineComponent, h: createElement } = await import('vue');
  return {
    default: defineComponent({
      name: 'CharacterEditorStub',
      props: { context: { type: Object, default: undefined } },
      setup(props) {
        return () =>
          createElement('div', {
            'data-editor-stub': 'character',
            'data-context-kind': (props.context as { entityKind?: string })?.entityKind ?? '',
            'data-context-id': (props.context as { entityId?: string })?.entityId ?? '',
            'data-context-surface': (props.context as { surfaceId?: string })?.surfaceId ?? '',
          });
      },
    }),
  };
});

vi.mock('@/components/library/editors/PromptbookEditor.vue', async () => {
  const { defineComponent, h: createElement } = await import('vue');
  return {
    default: defineComponent({
      name: 'PromptbookEditorStub',
      props: { context: { type: Object, default: undefined } },
      setup(props) {
        return () =>
          createElement('div', {
            'data-editor-stub': 'promptbook',
            'data-context-kind': (props.context as { entityKind?: string })?.entityKind ?? '',
            'data-context-id': (props.context as { entityId?: string })?.entityId ?? '',
            'data-context-surface': (props.context as { surfaceId?: string })?.surfaceId ?? '',
          });
      },
    }),
  };
});

vi.mock('@/components/library/editors/QuickRepliesEditor.vue', async () => {
  const { defineComponent, h: createElement } = await import('vue');
  return {
    default: defineComponent({
      name: 'QuickRepliesEditorStub',
      props: { context: { type: Object, default: undefined } },
      setup(props) {
        return () =>
          createElement('div', {
            'data-editor-stub': 'quick_reply',
            'data-context-kind': (props.context as { entityKind?: string })?.entityKind ?? '',
            'data-context-id': (props.context as { entityId?: string })?.entityId ?? '',
            'data-context-surface': (props.context as { surfaceId?: string })?.surfaceId ?? '',
          });
      },
    }),
  };
});

vi.mock('@/components/library/lorebook/LorebookEditor.vue', async () => {
  const { defineComponent, h: createElement } = await import('vue');
  return {
    default: defineComponent({
      name: 'LorebookEditorStub',
      props: { context: { type: Object, default: undefined } },
      setup(props) {
        return () =>
          createElement('div', {
            'data-lorebook-editor-stub': '',
            'data-context-kind': (props.context as { entityKind?: string })?.entityKind ?? '',
            'data-context-id': (props.context as { entityId?: string })?.entityId ?? '',
            'data-context-surface': (props.context as { surfaceId?: string })?.surfaceId ?? '',
          });
      },
    }),
  };
});

import LibraryEditorHost from '../LibraryEditorHost.vue';
import SurfaceHost from '@/surfaces/SurfaceHost.vue';
import { libraryEditorContext } from '../library-helpers';
import { harness, resetSyncHarness } from './sync-harness';
import { WINDOW_CHROME_KEY } from '@/components/container/window-chrome';

enableAutoUnmount(afterEach);

function card(id: string, label: string): Card {
  return {
    id,
    name: `20260101_${id}`,
    display_name: label,
    created_date: '2026-01-01',
    created_by: 'admin',
    version: '1.0',
    tags: [],
    data: {},
    fingerprint: 'fp',
    created_at: 1,
    updated_at: 1,
    revision: 1,
  };
}

function sheet(id: string, label: string): Sheet {
  return {
    id,
    name: `20260101_${id}`,
    display_name: label,
    created_date: '2026-01-01',
    created_by: 'admin',
    version: '1.0',
    tags: [],
    persona: false,
    data: { description: { description: '' }, notes: { description: '' } },
    fingerprint: 'fp',
    created_at: 1,
    updated_at: 1,
    revision: 1,
  };
}

function book(id: string, label: string): Book {
  return {
    id,
    name: `20260101_${id}`,
    display_name: label,
    created_date: '2026-01-01',
    created_by: 'admin',
    version: '1.0',
    tags: [],
    home: 'user',
    created_at: 1,
    updated_at: 1,
    revision: 1,
  };
}

function promptbook(id: string, label: string): PromptbookEntry {
  return {
    id,
    name: id,
    display_name: label,
    created_by: 'admin',
    version: '1.0',
    tags: [],
    placement: 'instruction',
    scope: [],
    text: 'text',
    fingerprint: 'fp',
    created_at: 1,
    updated_at: 1,
    revision: 1,
  };
}

function quickReply(id: string, label: string): QuickReply {
  return {
    id,
    name: id,
    display_name: label,
    shortcut: '',
    text: 'text',
    category: '',
    position: 0,
    created_by: 'admin',
    version: '1.0',
    tags: [],
    created_at: 1,
    updated_at: 1,
    revision: 1,
  };
}

function mountHostWithChrome(context: object | undefined, chrome: object) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const Host = defineComponent({
    name: 'LibraryEditorHostChromeHost',
    setup() {
      provide(WINDOW_CHROME_KEY, chrome as never);
      return () => h(LibraryEditorHost, { context: context as never });
    },
  });
  return mount(UApp, {
    props: { toaster: null },
    global: { plugins: [pinia] },
    slots: { default: () => h(Host) },
    attachTo: document.body,
  });
}

function mountHost(context?: object) {
  const pinia = createPinia();
  setActivePinia(pinia);
  return mount(UApp, {
    props: { toaster: null },
    global: { plugins: [pinia] },
    slots: {
      default: () => h(LibraryEditorHost, { context: context as never }),
    },
    attachTo: document.body,
  });
}

beforeEach(() => {
  resetSyncHarness();
  harness.library.universes.list.mockResolvedValue([card('u1', 'Universe One')]);
  harness.library.characters.list.mockResolvedValue([sheet('c1', 'Character One')]);
  harness.library.promptbook.list.mockResolvedValue([promptbook('p1', 'Prompt One')]);
  harness.library.quickReplies.list.mockResolvedValue([quickReply('q1', 'Reply One')]);
  harness.library.lorebooks.list.mockResolvedValue([book('b1', 'Lore One')]);
});

describe('LibraryEditorHost', () => {
  it('dispatches lorebook to LorebookEditor with normalized context', async () => {
    const app = mountHost({ surfaceId: 'library.editor', entityKind: 'lorebook', entityId: 'b1' });
    await nextTick();
    const stub = app.find('[data-lorebook-editor-stub]');
    expect(stub.exists()).toBe(true);
    expect(stub.attributes('data-context-kind')).toBe('lorebook');
    expect(stub.attributes('data-context-id')).toBe('b1');
    expect(stub.attributes('data-context-surface')).toBe('library.editor');
  });

  it('dispatches every entity kind to its editor with normalized context', async () => {
    const cases: Array<[string, string, string]> = [
      ['universe', 'u1', 'Universe One'],
      ['character', 'c1', 'Character One'],
      ['promptbook', 'p1', 'Prompt One'],
      ['quick_reply', 'q1', 'Reply One'],
    ];
    for (const [kind, id, label] of cases) {
      const app = mountHost(libraryEditorContext(kind as never, id));
      await nextTick();
      const stub = app.find(`[data-editor-stub="${kind}"]`);
      expect(stub.exists(), `${kind} -> ${label}`).toBe(true);
      expect(stub.attributes('data-context-kind')).toBe(kind);
      expect(stub.attributes('data-context-id')).toBe(id);
      expect(stub.attributes('data-context-surface')).toBe('library.editor');
      expect(app.find('[data-library-editor-placeholder]').exists()).toBe(false);
      expect(app.find('[data-container-header]').exists()).toBe(false);
      app.unmount();
    }
  });

  it('renders DetailEmpty for missing or unknown entity context', async () => {
    const missing = mountHost({ surfaceId: 'library.editor', entityKind: 'universe' });
    await nextTick();
    expect(missing.find('[data-detail-empty]').exists()).toBe(true);
    expect(missing.find('[data-editor-stub]').exists()).toBe(false);
    missing.unmount();

    const unknown = mountHost({ surfaceId: 'library.editor', entityKind: 'mystery', entityId: 'x1' });
    await nextTick();
    expect(unknown.find('[data-detail-empty]').exists()).toBe(true);
    unknown.unmount();
  });

  it('renders a single window chrome shell for invalid context when window chrome is injected', async () => {
    const close = vi.fn();
    const dock = vi.fn();
    const app = mountHostWithChrome(undefined, {
      closable: true,
      close,
      dock: { label: 'Dock', ariaLabel: 'Dock Editor back into the app', onClick: dock },
    });
    await nextTick();
    expect(app.findAll('[data-app-container]')).toHaveLength(1);
    expect(app.find('[data-app-container]').attributes('data-variant')).toBe('window');
    expect(app.find('[data-library-editor-empty-shell]').exists()).toBe(true);
    expect(app.find('[data-detail-empty]').exists()).toBe(true);
    await app.find('[data-container-header] button[aria-label="Close"]').trigger('click');
    expect(close).toHaveBeenCalledTimes(1);
    await app.find('[data-window-dock]').trigger('click');
    expect(dock).toHaveBeenCalledTimes(1);
    app.unmount();
  });

  it('resolves library.editor through SurfaceHost/registry (popout/page body)', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const app = mount(UApp, {
      props: { toaster: null },
      global: { plugins: [pinia] },
      slots: {
        default: () =>
          h(SurfaceHost, {
            surfaceId: 'library.editor',
            context: {
              surfaceId: 'library.editor',
              entityKind: 'universe',
              entityId: 'u1',
            },
          }),
      },
      attachTo: document.body,
    });
    await vi.waitFor(() => {
      expect(app.find('[data-editor-stub="universe"]').exists()).toBe(true);
    });
    await flushPromises();
    const stub = app.find('[data-editor-stub="universe"]');
    expect(stub.attributes('data-context-kind')).toBe('universe');
    expect(stub.attributes('data-context-id')).toBe('u1');
    expect(stub.attributes('data-context-surface')).toBe('library.editor');
  });
});
