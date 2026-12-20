// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, reactive } from 'vue';
import { defineComponent } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import type { ExtensionRecordView } from '@/contracts/wire.generated';

const mocks = vi.hoisted(() => ({
  chat: null as any,
}));

vi.mock('@/stores', async () => {
  const { reactive: vueReactive } = await import('vue');
  mocks.chat = vueReactive({
    activeChatId: 'c1' as string | null,
    extensionRecords: [] as ExtensionRecordView[],
    extensionDefinitions: [] as unknown[],
    extensionsLoading: false,
    extensionsError: null as any,
    extensionsLoaded: false,
    loadExtensions: vi.fn(async () => undefined),
  });
  return { useChatStore: () => mocks.chat };
});

import ExtensionViewer from '../ExtensionViewer.vue';
import { clearExtensionRenderers, registerExtensionRenderer } from '../extension-renderers';

enableAutoUnmount(afterEach);

const RAW_DEFINITION = {
  ext_uid: 'demo.stats',
  name: 'stats',
  title: 'Demo Stats',
  description: 'Tracks party hit points and mood as chat-scoped records.',
  namespaces: [
    {
      name: 'stats',
      label: 'Stats',
      section: 'party',
      fields: [
        { name: 'hp', type: 'number', label: 'HP', default: 10 },
        { name: 'mood', type: 'string', label: 'Mood', default: 'calm' },
      ],
      schema: { type: 'object', properties: { hp: { type: 'number' } } },
    },
  ],
};

function rec(
  overrides: Partial<ExtensionRecordView> & { entry: string },
): ExtensionRecordView {
  return {
    ext_uid: 'demo.stats',
    namespace: 'stats',
    value: { hp: 12, mood: 'wary' },
    revision: 1,
    created_at: 1000,
    updated_at: 2000,
    ...overrides,
  };
}

function resetChat(
  overrides: Partial<{
    activeChatId: string | null;
    extensionRecords: ExtensionRecordView[];
    extensionDefinitions: unknown[];
    extensionsLoading: boolean;
    extensionsError: any;
  }> = {},
) {
  mocks.chat.activeChatId = overrides.activeChatId === undefined ? 'c1' : overrides.activeChatId;
  mocks.chat.extensionRecords = overrides.extensionRecords ?? [];
  mocks.chat.extensionDefinitions = overrides.extensionDefinitions ?? [];
  mocks.chat.extensionsLoading = overrides.extensionsLoading ?? false;
  mocks.chat.extensionsError = overrides.extensionsError ?? null;
  mocks.chat.loadExtensions = vi.fn(async () => undefined);
}

async function flush(): Promise<void> {
  await nextTick();
  await flushPromises();
}

function mountViewer(initialChatId: string | null = 'c1') {
  const props = reactive({ chatId: initialChatId as string | null });
  const app = mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(ExtensionViewer, props as never) },
    attachTo: document.body,
  });
  return { app, props };
}

beforeEach(() => {
  vi.clearAllMocks();
  clearExtensionRenderers();
  resetChat();
});

afterEach(() => {
  clearExtensionRenderers();
});

describe('ExtensionViewer states and loading', () => {
  it('auto-loads once per chat, Refresh reloads, and chat changes reload', async () => {
    const { app, props } = mountViewer('c1');
    await flush();
    expect(mocks.chat.loadExtensions).toHaveBeenCalledTimes(1);
    expect(mocks.chat.loadExtensions).toHaveBeenCalledWith('c1');

    expect(app.find('[data-extension-refresh]').classes()).toContain('touch-target');
    await app.find('[data-extension-refresh]').trigger('click');
    await flush();
    expect(mocks.chat.loadExtensions).toHaveBeenCalledTimes(2);
    expect(mocks.chat.loadExtensions).toHaveBeenLastCalledWith('c1');

    props.chatId = 'c2';
    await flush();
    expect(mocks.chat.loadExtensions).toHaveBeenCalledTimes(3);
    expect(mocks.chat.loadExtensions).toHaveBeenLastCalledWith('c2');

    // Same-chat prop re-render does not trigger another automatic load.
    props.chatId = 'c2';
    await flush();
    expect(mocks.chat.loadExtensions).toHaveBeenCalledTimes(3);
  });

  it('shows the read-only command hint and no edit/delete controls', async () => {
    resetChat({ extensionRecords: [rec({ entry: 'hero' })], extensionDefinitions: [RAW_DEFINITION] });
    const { app } = mountViewer();
    await flush();
    const hint = app.find('[data-extension-readonly]');
    expect(hint.exists()).toBe(true);
    expect(hint.text()).toContain(
      'Extension records are read-only here; changes happen only through commands (e.g. /store <ext_uid> <namespace> <entry> set ...).',
    );
    const buttonTexts = app.findAll('button').map((button) => button.text().trim());
    expect(buttonTexts.some((text) => /edit|delete|save|promote|mute|add/i.test(text))).toBe(false);
    expect(app.find('[data-extension-viewer]').exists()).toBe(true);
  });

  it('renders the empty state when no records exist', async () => {
    const { app } = mountViewer();
    await flush();
    expect(app.find('[data-extension-empty]').text()).toBe(
      'No extension records for this chat yet.',
    );
    expect(app.find('[data-extension-table]').exists()).toBe(false);
    expect(app.find('[data-extension-raw]').exists()).toBe(false);
    expect(app.find('[data-extension-definitions]').exists()).toBe(false);
  });

  it('shows a loading skeleton, then an error alert with code/request id and Retry', async () => {
    resetChat({ extensionsLoading: true });
    const first = mountViewer();
    await flush();
    expect(first.app.find('[data-extension-loading]').exists()).toBe(true);
    expect(first.app.find('[data-extension-empty]').exists()).toBe(false);
    first.app.unmount();

    resetChat({
      extensionsError: { message: 'Extension load failed', code: 'internal', requestId: 'req-e' },
    });
    const { app } = mountViewer();
    await flush();
    const alert = app.find('[data-extension-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.attributes('role')).toBe('alert');
    expect(alert.text()).toContain('Extension load failed');
    expect(alert.text()).toContain('Code: internal');
    expect(alert.text()).toContain('Request ID: req-e');
    expect(app.find('[data-extension-empty]').exists()).toBe(false);

    const retry = alert.find('[data-extension-retry]');
    expect(retry.classes()).toContain('touch-target');
    await retry.trigger('click');
    await flush();
    expect(mocks.chat.loadExtensions).toHaveBeenCalledTimes(2);
    expect(mocks.chat.loadExtensions).toHaveBeenLastCalledWith('c1');
  });

  it('shows the open-chat hint and skips loading when no chat is resolved', async () => {
    resetChat({ activeChatId: null });
    const { app } = mountViewer(null);
    await flush();
    expect(app.find('[data-extension-no-chat]').text()).toContain(
      'Open a chat to view its extension data.',
    );
    expect(mocks.chat.loadExtensions).not.toHaveBeenCalled();
    expect(app.find('[data-extension-refresh]').exists()).toBe(true);
  });
});

describe('ExtensionViewer generic table, trusted renderer, raw fallback and definitions', () => {
  it('renders a generic table from definition fields with safe cells and no raw fallback', async () => {
    resetChat({
      extensionDefinitions: [RAW_DEFINITION],
      extensionRecords: [
        rec({ entry: 'hero', value: { hp: 12, mood: 'wary' } }),
        rec({ entry: 'npc', value: { hp: 1 } }),
      ],
    });
    const { app } = mountViewer();
    await flush();

    const tableWrap = app.find('[data-extension-table]');
    expect(tableWrap.exists()).toBe(true);
    expect(app.find('[data-extension-raw]').exists()).toBe(false);
    const headers = tableWrap.findAll('th').map((cell) => cell.text().trim());
    expect(headers).toEqual(['Entry', 'HP', 'Mood']);
    const cells = tableWrap.findAll('td').map((cell) => cell.text().trim());
    expect(cells).toEqual(['hero', '12', 'wary', 'npc', '1', '-']);
    expect(tableWrap.find('caption').text()).toContain('Extension records for demo.stats / stats');
    expect(app.find('[data-extension-group="demo.stats:stats"]').text()).toContain('Demo Stats');
  });

  it('falls back to raw JSON for missing definitions with the missing-definition notice and copy', async () => {
    resetChat({
      extensionDefinitions: [],
      extensionRecords: [rec({ entry: 'hero', value: { hp: 12, mood: 'wary' } })],
    });
    const writeText = vi.fn(async (_text: string) => undefined);
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const { app } = mountViewer();
    await flush();

    expect(app.find('[data-extension-table]').exists()).toBe(false);
    const raw = app.find('[data-extension-raw]');
    expect(raw.exists()).toBe(true);
    const notice = raw.find('[data-extension-notice]');
    expect(notice.text()).toContain('No definition found for extension "demo.stats".');
    expect(notice.text()).toContain('Records from missing definitions are not injected into prompts.');

    const rawJson = raw.find('[data-extension-raw-json]').text();
    expect(rawJson).toContain('"ext_uid": "demo.stats"');
    expect(rawJson).toContain('"namespace": "stats"');
    expect(rawJson).toContain('"entry": "hero"');
    expect(rawJson).toContain('"value": {');
    expect(rawJson).toContain('"revision": 1');
    expect(rawJson).toContain('"created_at": 1000');
    expect(rawJson).toContain('"updated_at": 2000');
    const valueOnly = raw.find('[data-extension-raw-value]').text();
    expect(valueOnly).toBe('{\n  "hp": 12,\n  "mood": "wary"\n}');

    const copyButton = raw.find('[data-extension-copy]');
    expect(copyButton.classes()).toContain('hit-target');
    await copyButton.trigger('click');
    await flush();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0]?.[0]).toBe(rawJson);
    expect(raw.find('[data-extension-copy]').attributes('aria-label')).toBe('Record JSON copied');

    if (originalClipboard) {
      Object.defineProperty(navigator, 'clipboard', originalClipboard);
    } else {
      delete (navigator as unknown as { clipboard?: unknown }).clipboard;
    }
  });

  it('falls back to raw for unknown namespaces, no-field namespaces and non-object values', async () => {
    resetChat({
      extensionDefinitions: [RAW_DEFINITION],
      extensionRecords: [rec({ entry: 'sword', namespace: 'inventory', value: { qty: 1 } })],
    });
    const unknownNamespace = mountViewer();
    await flush();
    const unknownNotice = unknownNamespace.app.find('[data-extension-notice]');
    expect(unknownNotice.text()).toContain(
      'No definition found for namespace "inventory" in extension "demo.stats".',
    );
    expect(unknownNotice.text()).toContain(
      'Records from missing definitions are not injected into prompts.',
    );
    expect(unknownNamespace.app.find('[data-extension-table]').exists()).toBe(false);
    expect(unknownNamespace.app.find('[data-extension-raw]').exists()).toBe(true);
    unknownNamespace.app.unmount();

    resetChat({
      extensionDefinitions: [RAW_DEFINITION],
      extensionRecords: [rec({ entry: 'flag', value: 'raw-string' })],
    });
    const nonObject = mountViewer();
    await flush();
    expect(nonObject.app.find('[data-extension-notice]').text()).toBe(
      'Records in namespace "stats" are not object values; showing raw JSON.',
    );
    expect(nonObject.app.find('[data-extension-raw-json]').text()).toContain('"raw-string"');
    expect(nonObject.app.find('[data-extension-table]').exists()).toBe(false);
    nonObject.app.unmount();

    resetChat({
      extensionDefinitions: [
        {
          ext_uid: 'demo.stats',
          name: 'stats',
          namespaces: [{ name: 'stats', fields: [] }],
        },
      ],
      extensionRecords: [rec({ entry: 'hero' })],
    });
    const noColumns = mountViewer();
    await flush();
    expect(noColumns.app.find('[data-extension-notice]').text()).toBe(
      'Namespace "stats" declares no fields; showing raw records.',
    );
    expect(noColumns.app.find('[data-extension-table]').exists()).toBe(false);
    expect(noColumns.app.find('[data-extension-raw]').exists()).toBe(true);
  });

  it('uses trusted renderer namespace key over extension key and passes props', async () => {
    const makeStub = (label: string) =>
      defineComponent({
        name: label,
        props: {
          records: { type: Array, default: () => [] },
          definition: { type: Object, default: null },
          namespace: { type: Object, default: null },
          extUid: { type: String, default: '' },
        },
        setup(props) {
          return () =>
            h(
              'div',
              {
                'data-stub-renderer': label,
                'data-stub-ext': props.extUid as string,
                'data-stub-records': String((props.records as unknown[]).length),
                'data-stub-namespace': (props.namespace as { name?: string } | null)?.name ?? '',
                'data-stub-definition':
                  (props.definition as { extUid?: string } | null)?.extUid ?? '',
              },
              `${label}:${props.extUid as string}`,
            );
        },
      });

    const offExt = registerExtensionRenderer('demo.stats', makeStub('ext-renderer'));
    const offNs = registerExtensionRenderer('demo.stats:stats', makeStub('namespace-renderer'));
    resetChat({
      extensionDefinitions: [RAW_DEFINITION],
      extensionRecords: [rec({ entry: 'hero' })],
    });
    const { app } = mountViewer();
    await flush();

    const rendered = app.find('[data-extension-renderer] [data-stub-renderer="namespace-renderer"]');
    expect(rendered.exists()).toBe(true);
    expect(rendered.attributes('data-stub-ext')).toBe('demo.stats');
    expect(rendered.attributes('data-stub-records')).toBe('1');
    expect(rendered.attributes('data-stub-namespace')).toBe('stats');
    expect(rendered.attributes('data-stub-definition')).toBe('demo.stats');
    expect(app.find('[data-stub-renderer="ext-renderer"]').exists()).toBe(false);
    expect(app.find('[data-extension-table]').exists()).toBe(false);
    expect(app.find('[data-extension-raw]').exists()).toBe(false);
    expect(app.find('[data-extension-renderer-label]').text()).toBe('Trusted renderer');
    offNs();
    offExt();
    app.unmount();

    // Extension-level renderer is used when no namespace-specific key exists.
    registerExtensionRenderer('demo.stats', makeStub('ext-only'));
    resetChat({
      extensionDefinitions: [RAW_DEFINITION],
      extensionRecords: [rec({ entry: 'hero' })],
    });
    const extOnly = mountViewer();
    await flush();
    const extRendered = extOnly.app.find('[data-stub-renderer="ext-only"]');
    expect(extRendered.exists()).toBe(true);
    expect(extRendered.attributes('data-stub-ext')).toBe('demo.stats');
  });

  it('shows raw definitions as collapsible JSON', async () => {
    resetChat({
      extensionDefinitions: [RAW_DEFINITION],
      extensionRecords: [rec({ entry: 'hero' })],
    });
    const { app } = mountViewer();
    await flush();
    const definitions = app.find('[data-extension-definitions]');
    expect(definitions.exists()).toBe(true);
    expect(definitions.find('[data-extension-definitions-json]').exists()).toBe(false);
    const definitionsToggle = definitions.find('[data-extension-definitions-toggle]');
    expect(definitionsToggle.classes()).toContain('touch-target');
    await definitionsToggle.trigger('click');
    await flush();
    const json = definitions.find('[data-extension-definitions-json]');
    expect(json.exists()).toBe(true);
    expect(json.text()).toContain('"ext_uid": "demo.stats"');
    expect(json.text()).toContain('"fields"');
  });
});
