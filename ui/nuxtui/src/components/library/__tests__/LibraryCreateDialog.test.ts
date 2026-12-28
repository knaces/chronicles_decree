// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import UApp from '@nuxt/ui/components/App.vue';
import type { Card, QuickReply, Sheet, Book, PromptbookEntry } from '@/contracts/wire.generated';

vi.mock('@/sync', async () => (await import('./sync-harness')).createSyncModule());

import LibraryCreateDialog from '../LibraryCreateDialog.vue';
import { resetSyncHarness, harness } from './sync-harness';

enableAutoUnmount(afterEach);

function card(): Card {
  return {
    id: 'u-new',
    name: '20260101_New World',
    display_name: 'New World',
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

function sheet(): Sheet {
  return {
    id: 'ch-new',
    name: '20260101_New Hero',
    display_name: 'New Hero',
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

function book(): Book {
  return {
    id: 'lb-new',
    name: '20260101_New Lore',
    display_name: 'New Lore',
    created_date: '2026-01-01',
    created_by: 'admin',
    version: '1.0',
    tags: [],
    note: '',
    home: 'user',
    created_at: 1,
    updated_at: 1,
    revision: 1,
  };
}

function promptbook(): PromptbookEntry {
  return {
    id: 'pb-new',
    name: 'New Prompt',
    display_name: 'New Prompt',
    created_by: 'admin',
    version: '1.0',
    tags: [],
    note: '',
    placement: 'instruction',
    scope: [],
    text: 'Text',
    fingerprint: 'fp',
    created_at: 1,
    updated_at: 1,
    revision: 1,
  };
}

function quickReply(): QuickReply {
  return {
    id: 'qr-new',
    name: 'New Reply',
    display_name: 'New Reply',
    shortcut: '',
    text: 'Text',
    category: '',
    scope: [],
    position: 0,
    created_by: 'admin',
    version: '1.0',
    tags: [],
    created_at: 1,
    updated_at: 1,
    revision: 1,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let pinia: ReturnType<typeof createPinia>;

function mountDialog(kind: 'universes' | 'characters' | 'lorebooks' | 'promptbook' | 'quick-replies') {
  pinia = createPinia();
  setActivePinia(pinia);
  return mount(UApp, {
    props: { toaster: null },
    global: { plugins: [pinia] },
    slots: {
      default: () => h(LibraryCreateDialog, { kind, open: true }),
    },
    attachTo: document.body,
  });
}

async function settle(): Promise<void> {
  await nextTick();
  await nextTick();
  await flushPromises();
}

function setInput(selector: string, value: string): void {
  const element = document.body.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
  expect(element, selector).not.toBeNull();
  element!.value = value;
  element!.dispatchEvent(new Event('input', { bubbles: true }));
}

function bodyButton(selector: string): HTMLButtonElement {
  const button = document.body.querySelector<HTMLButtonElement>(selector);
  expect(button, selector).not.toBeNull();
  return button!;
}

function resetBetween() {
  resetSyncHarness();
}

afterEach(() => {
  resetBetween();
});

describe('LibraryCreateDialog', () => {
  it('renders only minimal required fields for each kind', async () => {
    const universe = mountDialog('universes');
    await settle();
    expect(document.body.querySelector('[data-library-create-kind="universes"]')).not.toBeNull();
    expect(document.body.querySelector('[data-library-create-name]')).not.toBeNull();
    expect(document.body.querySelector('[data-library-create-placement]')).toBeNull();
    expect(document.body.querySelector('[data-library-create-text]')).toBeNull();
    expect(document.body.querySelector('[role="dialog"] [data-slot="title"]')?.textContent).toContain(
      'New universe',
    );
    universe.unmount();

    const prompt = mountDialog('promptbook');
    await settle();
    expect(document.body.querySelector('[data-library-create-kind="promptbook"]')).not.toBeNull();
    expect(document.body.querySelector('[data-library-create-placement]')).not.toBeNull();
    expect(document.body.querySelector('[data-library-create-text]')).not.toBeNull();
    prompt.unmount();

    const reply = mountDialog('quick-replies');
    await settle();
    expect(document.body.querySelector('[data-library-create-kind="quick-replies"]')).not.toBeNull();
    expect(document.body.querySelector('[data-library-create-placement]')).toBeNull();
    expect(document.body.querySelector('[data-library-create-text]')).not.toBeNull();
    reply.unmount();
  });

  it('validates inline before calling the store and keeps the dialog open on field errors', async () => {
    mountDialog('universes');
    await settle();
    bodyButton('[data-library-create-submit]').click();
    await settle();
    expect(harness.library.universes.create).not.toHaveBeenCalled();
    const error = document.body.querySelector('[data-library-create-field-error="name"]');
    expect(error?.textContent).toContain('Name is required');
    expect(document.body.querySelector('[data-library-create-dialog]')).not.toBeNull();

    setInput('[data-library-create-name]', '  The Ember Tavern  ');
    await settle();
    harness.library.universes.create.mockResolvedValueOnce(card());
    bodyButton('[data-library-create-submit]').click();
    await settle();
    expect(harness.library.universes.create).toHaveBeenCalledWith({
      name: 'The Ember Tavern',
      data: {},
    });
  });

  it('submits strict create bodies for all five kinds, emits created, and closes', async () => {
    const cases: Array<{
      kind: 'universes' | 'characters' | 'lorebooks' | 'promptbook' | 'quick-replies';
      mock: ReturnType<typeof vi.fn>;
      result: ReturnType<typeof card> | ReturnType<typeof sheet> | ReturnType<typeof book> | ReturnType<typeof promptbook> | ReturnType<typeof quickReply>;
      fill: [string, string][];
      expected: Record<string, unknown>;
    }> = [
      {
        kind: 'universes',
        mock: harness.library.universes.create,
        result: card(),
        fill: [['[data-library-create-name]', 'My World']],
        expected: { name: 'My World', data: {} },
      },
      {
        kind: 'characters',
        mock: harness.library.characters.create,
        result: sheet(),
        fill: [['[data-library-create-name]', 'My Hero']],
        expected: {
          name: 'My Hero',
          data: { description: { description: '' }, notes: { description: '' } },
        },
      },
      {
        kind: 'lorebooks',
        mock: harness.library.lorebooks.create,
        result: book(),
        fill: [['[data-library-create-name]', 'My Lore']],
        expected: { name: 'My Lore' },
      },
      {
        kind: 'promptbook',
        mock: harness.library.promptbook.create,
        result: promptbook(),
        fill: [
          ['[data-library-create-name]', 'My Prompt'],
          ['[data-library-create-text]', 'Keep it steady.'],
        ],
        expected: {
          name: 'My Prompt',
          placement: 'instruction',
          text: 'Keep it steady.',
          scope: [],
        },
      },
      {
        kind: 'quick-replies',
        mock: harness.library.quickReplies.create,
        result: quickReply(),
        fill: [
          ['[data-library-create-name]', 'My Reply'],
          ['[data-library-create-text]', 'Hello there.'],
        ],
        expected: { name: 'My Reply', text: 'Hello there.' },
      },
    ];

    for (const testCase of cases) {
      resetSyncHarness();
      const app = mountDialog(testCase.kind);
      await settle();
      for (const [selector, value] of testCase.fill) {
        setInput(selector, value);
        await nextTick();
      }
      testCase.mock.mockResolvedValueOnce(testCase.result);
      bodyButton('[data-library-create-submit]').click();
      await settle();
      expect(testCase.mock).toHaveBeenCalledWith(testCase.expected);
      const dialog = app.findComponent(LibraryCreateDialog);
      expect(dialog.emitted('created')?.[0]?.[0]).toEqual(testCase.result);
      expect(dialog.emitted('update:open')?.[0]).toEqual([false]);
      app.unmount();
    }
  });

  it('shows busy state while creating and keeps the dialog open with an inline server error', async () => {
    const app = mountDialog('lorebooks');
    await settle();
    const pending = deferred<ReturnType<typeof book>>();
    harness.library.lorebooks.create.mockReturnValueOnce(pending.promise);
    setInput('[data-library-create-name]', 'Pending Lore');
    await nextTick();
    bodyButton('[data-library-create-submit]').click();
    await settle();
    const submit = bodyButton('[data-library-create-submit]');
    expect(submit.disabled).toBe(true);
    expect(submit.getAttribute('aria-busy')).toBe('true');
    expect(bodyButton('[data-library-create-cancel]').disabled).toBe(true);
    pending.resolve(book());
    await settle();
    expect(app.findComponent(LibraryCreateDialog).emitted('created')).toHaveLength(1);
    app.unmount();

    resetSyncHarness();
    mountDialog('universes');
    await settle();
    setInput('[data-library-create-name]', 'Duplicate');
    await nextTick();
    harness.library.universes.create.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'universe "Duplicate" already exists',
      current: card(),
    });
    bodyButton('[data-library-create-submit]').click();
    await settle();
    const alert = document.body.querySelector('[data-library-create-form-error]');
    expect(alert?.getAttribute('role')).toBe('alert');
    expect(alert?.textContent).toContain('already exists');
    expect(document.body.querySelector('[data-library-create-dialog]')).not.toBeNull();
    expect(bodyButton('[data-library-create-submit]').disabled).toBe(false);
  });
});
