// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import UApp from '@nuxt/ui/components/App.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import UFileUpload from '@nuxt/ui/components/FileUpload.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import type { Book, Card, PromptbookEntry, Sheet } from '@/contracts/wire.generated';

vi.mock('@/sync', async () => (await import('./sync-harness')).createSyncModule());

import OverlaySurfaceDialog from '@/components/shell/OverlaySurfaceDialog.vue';
import { harness, resetSyncHarness } from './sync-harness';
import { closeOverlay, overlayState } from '@/surfaces/overlay';
import { getSurface } from '@/surfaces/registry';
import type { SurfaceContext } from '@/surfaces/types';

enableAutoUnmount(afterEach);

function card(id: string, label: string): Card {
  return {
    id,
    name: `20260101_${label}`,
    display_name: label,
    created_date: '2026-01-01',
    created_by: 'admin',
    version: '1.0',
    tags: [],
    data: {},
    fingerprint: `fp-${id}`,
    created_at: 1,
    updated_at: 1,
    revision: 1,
  };
}

function sheet(id: string, label: string): Sheet {
  return {
    id,
    name: `20260101_${label}`,
    display_name: label,
    created_date: '2026-01-01',
    created_by: 'admin',
    version: '1.0',
    tags: [],
    persona: false,
    data: { description: { description: '' }, notes: { description: '' } },
    fingerprint: `fp-${id}`,
    created_at: 1,
    updated_at: 1,
    revision: 1,
  };
}

function book(id: string, label: string): Book {
  return {
    id,
    name: `20260101_${label}`,
    display_name: label,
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

function promptbookEntry(id: string, label: string): PromptbookEntry {
  return {
    id,
    name: label,
    display_name: label,
    created_by: 'admin',
    version: '1.0',
    tags: [],
    note: '',
    placement: 'instruction',
    scope: [],
    text: 'text',
    fingerprint: `fp-${id}`,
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

function tallyFixture(overrides: Partial<Record<string, number>> = {}) {
  return {
    added: 0,
    updated: 0,
    overwritten: 0,
    renamed: 0,
    skipped: 0,
    duplicate: 0,
    ...overrides,
  };
}

function mountDialog(
  context: Pick<SurfaceContext, 'entityKind' | 'entityId' | 'extra'> = { extra: { flow: 'import' } },
) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const full: SurfaceContext = { surfaceId: 'library.import', ...context };
  overlayState.value = { surfaceId: 'library.import', context: full };
  return mount(UApp, {
    props: { toaster: null },
    global: { plugins: [pinia] },
    slots: {
      default: () =>
        h(OverlaySurfaceDialog, {
          open: true,
          surfaceId: 'library.import',
          context: full,
        }),
    },
    attachTo: document.body,
  });
}

async function settle(): Promise<void> {
  await nextTick();
  await nextTick();
  await flushPromises();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await flushPromises();
  await nextTick();
}

function q<T extends Element = HTMLElement>(selector: string): T {
  const element = document.body.querySelector<T>(selector);
  expect(element, selector).not.toBeNull();
  return element as T;
}

function maybe<T extends Element = HTMLElement>(selector: string): T | null {
  return document.body.querySelector<T>(selector);
}

function setInput(selector: string, value: string): void {
  const element = q<HTMLInputElement | HTMLTextAreaElement>(selector);
  element.value = value;
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

function clickButton(selector: string): void {
  q<HTMLButtonElement>(selector).click();
}

function headerCloseButton(): HTMLButtonElement | null {
  return document.body.querySelector<HTMLButtonElement>(
    '[role="dialog"] button[aria-label="Close"]',
  );
}

function clickHeaderClose(): void {
  const button = headerCloseButton();
  expect(button, 'header close button').not.toBeNull();
  button!.click();
}

function expectFooterOutsideBody(footerSelector: string): void {
  const footer = q(footerSelector);
  expect(footer.closest('[data-container-body]'), footerSelector).toBeNull();
  expect(footer.closest('[role="dialog"]'), footerSelector).not.toBeNull();
  const target = q('[data-overlay-dialog-footer]');
  expect(target.contains(footer), footerSelector).toBe(true);
}

function uploadFile(app: ReturnType<typeof mountDialog>, file: unknown): void {
  const upload = app.findComponent(UFileUpload);
  expect(upload.exists()).toBe(true);
  upload.vm.$emit('update:modelValue', file);
}

function rejectUpload(app: ReturnType<typeof mountDialog>, files: File[]): void {
  const upload = app.findComponent(UFileUpload);
  upload.vm.$emit('reject', files);
}

function selects(app: ReturnType<typeof mountDialog>): Array<{ vm: { $emit: (event: string, ...args: unknown[]) => void }; props: (name: string) => unknown }> {
  return [...app.findAllComponents(USelect), ...app.findAllComponents(USelectMenu)] as unknown as Array<{
    vm: { $emit: (event: string, ...args: unknown[]) => void };
    props: (name: string) => unknown;
  }>;
}

function checkboxes(app: ReturnType<typeof mountDialog>): Array<{
  vm: { $emit: (event: string, ...args: unknown[]) => void };
  props: (name: string) => unknown;
}> {
  return app.findAllComponents(UCheckbox) as unknown as Array<{
    vm: { $emit: (event: string, ...args: unknown[]) => void };
    props: (name: string) => unknown;
  }>;
}

beforeEach(() => {
  resetSyncHarness();
  closeOverlay();
  document.body.innerHTML = '';
  harness.library.universes.list.mockResolvedValue([]);
  harness.library.characters.list.mockResolvedValue([]);
  harness.library.promptbook.list.mockResolvedValue([]);
  harness.library.lorebooks.list.mockResolvedValue([]);
  harness.library.quickReplies.list.mockResolvedValue([]);
  harness.library.templates.list.mockResolvedValue({
    universes: [],
    characters: [],
    lorebooks: [],
    warnings: [],
  });
});

afterEach(() => {
  closeOverlay();
  vi.restoreAllMocks();
});

describe('LibraryImportDialog surface wrapping and overlay close', () => {
  it('selects the flow from context.extra, varies registry title per flow, and closes via closeOverlay', async () => {
    const definition = getSurface('library.import');
    expect(definition).toBeDefined();
    expect(definition!.title()).toBe('Import');
    expect(definition!.title({ surfaceId: 'library.import', extra: { flow: 'export' } })).toBe(
      'Export',
    );
    expect(definition!.title({ surfaceId: 'library.import', extra: { flow: 'templates' } })).toBe(
      'Templates',
    );
    expect(
      definition!.title({ surfaceId: 'library.import', extra: { flow: 'sillytavern' } }),
    ).toBe('SillyTavern import');
    const loaded = (await definition!.load()) as { default?: unknown };
    expect(loaded.default).toBeDefined();

    const context = {
      surfaceId: 'library.import',
      extra: { flow: 'templates' as const },
    };
    overlayState.value = { surfaceId: 'library.import', context };
    const app = mountDialog({ extra: { flow: 'templates' } });
    await settle();
    expect(q('[data-library-import]').getAttribute('data-library-import-flow')).toBe('templates');
    expect(q('[data-templates-flow]')).not.toBeNull();
    expectFooterOutsideBody('[data-templates-footer]');
    expect(headerCloseButton()).not.toBeNull();
    expect(document.body.querySelector('[data-templates-close]')).toBeNull();
    clickHeaderClose();
    await settle();
    expect(overlayState.value).toBeNull();
    app.unmount();

    // Missing/unknown flow falls back to the import flow.
    const fallback = mountDialog({ extra: { flow: 'unknown' } });
    await settle();
    expect(q('[data-library-import]').getAttribute('data-library-import-flow')).toBe('import');
    expect(q('[data-import-flow]')).not.toBeNull();
    fallback.unmount();
  });
});

describe('LibraryImportDialog import flow', () => {
  const bundle = {
    format: 'chronicles-decree',
    version: 1,
    kind: 'universe',
    items: [{ name: '20260101_New World', data: {} }],
  };

  it('imports a JSON bundle with selected mode, renders tally/results/unresolved, and refreshes collections', async () => {
    const app = mountDialog({ extra: { flow: 'import' } });
    await settle();
    expect(q('[data-import-flow]')).not.toBeNull();
    expectFooterOutsideBody('[data-import-footer]');
    expect(headerCloseButton()).not.toBeNull();
    expect(document.body.querySelector('[data-import-close]')).toBeNull();
    expect(q<HTMLButtonElement>('[data-import-submit]').disabled).toBe(true);
    expect(q('[data-import-disabled-reason]').textContent).toContain('Choose a file or paste a link');
    expect(harness.library.bundles.importBundle).not.toHaveBeenCalled();

    uploadFile(
      app,
      new File([JSON.stringify(bundle)], 'world.json', { type: 'application/json' }),
    );
    await settle();
    expect(q('[data-import-file-selected]').textContent).toContain('world.json');
    expect(q('[data-import-file-selected]').textContent).toContain('JSON bundle');
    expect(q<HTMLButtonElement>('[data-import-submit]').disabled).toBe(false);

    // Default mode is skip; switch to copy via the mode select.
    const modeSelect = selects(app)[0]!;
    expect(modeSelect.props('modelValue')).toBe('skip');
    modeSelect.vm.$emit('update:modelValue', 'copy');
    await settle();

    harness.library.universes.list.mockResolvedValue([card('u1', 'Alpha')]);
    harness.library.characters.list.mockResolvedValue([sheet('ch1', 'Mara')]);
    const response = {
      tally: tallyFixture({ added: 1, skipped: 1 }),
      results: [
        { index: 0, action: 'added', name: '20260101_New World', id: 'u9' },
        { index: 1, action: 'skipped', name: '20260101_Old World', error: 'invalid item payload' },
      ],
      unresolved: ['future extension block'],
    };
    harness.library.bundles.importBundle.mockResolvedValueOnce(response);
    clickButton('[data-import-submit]');
    await settle();

    expect(harness.library.bundles.importBundle).toHaveBeenCalledWith({
      bundle: { format: 'chronicles-decree', version: 1, kind: 'universe', items: bundle.items },
      mode: 'copy',
      file: 'world.json',
    });
    expect(q('[data-import-tally-added]').getAttribute('data-import-tally-added')).toBe('1');
    expect(q('[data-import-tally-skipped]').textContent).toContain('Skipped: 1');
    const results = document.body.querySelectorAll('[data-import-result]');
    expect(results).toHaveLength(2);
    // What failed stands first.
    expect(results[1]!.getAttribute('data-import-result-action')).toBe('added');
    expect(results[1]!.getAttribute('data-import-result-id')).toBe('u9');
    expect(results[1]!.textContent).toContain('20260101_New World');
    expect(results[0]!.getAttribute('data-import-result-action')).toBe('skipped');
    expect(results[0]!.getAttribute('data-import-result-error')).toBe('invalid item payload');
    expect(results[0]!.textContent).toContain('invalid item payload');
    expect(q('[data-import-unresolved-item]').textContent).toContain('future extension block');
    expect(harness.library.universes.list).toHaveBeenCalledTimes(1);
    expect(harness.library.characters.list).toHaveBeenCalledTimes(1);
    expect(harness.library.promptbook.list).toHaveBeenCalledTimes(1);
    expect(harness.library.lorebooks.list).toHaveBeenCalledTimes(1);
    expect(harness.library.quickReplies.list).toHaveBeenCalledTimes(1);
    app.unmount();
  });

  it('imports from a link, with its warnings', async () => {
    const app = mountDialog({ extra: { flow: 'import' } });
    await settle();
    setInput('[data-import-link]', ' https://cards.example/mira.png ');
    await settle();
    harness.library.importLink.mockResolvedValueOnce({
      tally: tallyFixture({ added: 1 }),
      results: [{ index: 0, action: 'added', name: 'Mira', id: 'u9' }],
      warnings: ['a field was left out'],
      unresolved: [],
    });
    clickButton('[data-import-submit]');
    await settle();
    expect(harness.library.importLink).toHaveBeenCalledExactlyOnceWith({
      url: 'https://cards.example/mira.png',
      mode: 'skip',
    });
    expect(q('[data-import-outcome]').textContent).toContain('a field was left out');

    uploadFile(app, new File(['{}'], 'world.json', { type: 'application/json' }));
    await settle();
    expect(q<HTMLInputElement>('[data-import-link]').value).toBe('');
  });

  it('imports archives via importArchive with bytes/busy, and validates JSON shape and server errors inline', async () => {
    const app = mountDialog({ extra: { flow: 'import' } });
    await settle();

    uploadFile(
      app,
      new File(['archive-bytes'], 'world.zip', { type: 'application/zip' }),
    );
    await settle();
    expect(q('[data-import-file-selected]').textContent).toContain('Archive');

    selects(app)[0]!.vm.$emit('update:modelValue', 'overwrite');
    await settle();

    const pendingImport = deferred<unknown>();
    harness.library.bundles.importArchive.mockReturnValueOnce(pendingImport.promise);
    clickButton('[data-import-submit]');
    await settle();

    expect(harness.library.bundles.importArchive).toHaveBeenCalledTimes(1);
    const archiveCall = harness.library.bundles.importArchive.mock.calls[0]!;
    expect(archiveCall[0]).toBeInstanceOf(ArrayBuffer);
    expect(new TextDecoder().decode(archiveCall[0] as ArrayBuffer)).toBe('archive-bytes');
    expect(archiveCall[1]).toBe('overwrite');
    expect(archiveCall[2]).toBe('application/zip');
    expect(archiveCall[3]).toBe('world.zip');
    expect(harness.library.bundles.importBundle).not.toHaveBeenCalled();
    expect(q<HTMLButtonElement>('[data-import-submit]').disabled).toBe(true);
    expect(q('[data-import-submit]').getAttribute('aria-busy')).toBe('true');
    expect(headerCloseButton()).toBeNull();

    pendingImport.resolve({
      tally: tallyFixture({ renamed: 1 }),
      results: [{ index: 0, action: 'renamed', name: '20260101_New World', id: 'u9' }],
      unresolved: [],
    });
    await settle();
    expect(q('[data-import-tally-renamed]').textContent).toContain('Renamed: 1');
    expect(headerCloseButton()).not.toBeNull();

    // Unsupported file type keeps submit disabled with an inline error.
    uploadFile(app, new File(['text'], 'notes.txt', { type: 'text/plain' }));
    await settle();
    expect(q('[data-import-file-error]').textContent).toContain('Choose a card file');
    expect(q<HTMLButtonElement>('[data-import-submit]').disabled).toBe(true);
    rejectUpload(app, [new File(['x'], 'bad.bmp', { type: 'image/bmp' })]);
    await settle();
    expect(q('[data-import-file-error]').textContent).toContain('Unsupported file: bad.bmp');

    // A file that is not plain JSON goes to the server, which reads comments
    // and <<< >>> text blocks and names the line of a mistake.
    harness.library.bundles.importBundle.mockResolvedValueOnce({
      tally: tallyFixture({ added: 1 }),
      results: [],
      unresolved: [],
    });
    const written = '// my card\n{"kind": "universe"}';
    uploadFile(app, new File([written], 'mine.jsonc'));
    await settle();
    clickButton('[data-import-submit]');
    await settle();
    expect(harness.library.bundles.importBundle).toHaveBeenCalledExactlyOnceWith({ text: written, mode: 'overwrite', file: 'mine.jsonc' });
    harness.library.bundles.importBundle.mockClear();

    // Wrong shape / extra keys are rejected client-side.

    uploadFile(
      app,
      new File([JSON.stringify({ ...bundle, format: 'other-format' })], 'wrong.json'),
    );
    await settle();
    clickButton('[data-import-submit]');
    await settle();
    expect(q('[data-import-file-error]').textContent).toContain('format must be');

    uploadFile(
      app,
      new File([JSON.stringify({ ...bundle, extra: true })], 'extra.json'),
    );
    await settle();
    clickButton('[data-import-submit]');
    await settle();
    expect(q('[data-import-file-error]').textContent).toContain('unsupported fields: extra');

    // Server validation error is shown inline with Retry and clears on a new attempt.
    uploadFile(app, new File([JSON.stringify(bundle)], 'world.json'));
    await settle();
    harness.library.bundles.importBundle.mockRejectedValueOnce({
      status: 422,
      code: 'validation',
      message: 'items[0]: universe data is invalid',
    });
    clickButton('[data-import-submit]');
    await settle();
    expect(q('[data-import-error]').textContent).toContain('items[0]: universe data is invalid');
    expect(q('[data-import-error]').getAttribute('role')).toBe('alert');
    expect(q<HTMLButtonElement>('[data-import-submit]').disabled).toBe(false);
    expect(maybe('[data-import-outcome]')).toBeNull();

    harness.library.bundles.importBundle.mockResolvedValueOnce({
      tally: tallyFixture({ duplicate: 1 }),
      results: [],
      unresolved: [],
    });
    clickButton('[data-import-retry]');
    await settle();
    expect(maybe('[data-import-error]')).toBeNull();
    expect(q('[data-import-tally-duplicate]').textContent).toContain('Duplicate: 1');
    app.unmount();
  });
});

describe('LibraryImportDialog export flow', () => {
  function setupExportCollections(): void {
    harness.library.universes.list.mockResolvedValue([card('u1', 'Alpha')]);
    harness.library.characters.list.mockResolvedValue([sheet('ch1', 'Mara')]);
    harness.library.lorebooks.list.mockResolvedValue([book('lb1', 'Lore')]);
    harness.library.promptbook.list.mockResolvedValue([promptbookEntry('pb1', 'Director')]);
  }

  it('preselects context kind/entity, downloads JSON bundles, gates archives to universe/character, and surfaces inline errors', async () => {
    setupExportCollections();
    const downloads: string[] = [];
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        downloads.push(this.download);
      });
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    (URL as unknown as { createObjectURL: (blob: Blob) => string }).createObjectURL = vi.fn(
      () => 'blob:mock',
    );
    (URL as unknown as { revokeObjectURL: (url: string) => void }).revokeObjectURL = vi.fn();
    try {
      const app = mountDialog({
        entityKind: 'universe',
        entityId: 'u1',
        extra: { flow: 'export' },
      });
      await settle();
      expect(q('[data-export-flow]')).not.toBeNull();
      expectFooterOutsideBody('[data-export-footer]');
      expect(document.body.querySelector('[data-export-close]')).toBeNull();
      const [kindSelect, entitySelect] = selects(app);
      expect(kindSelect!.props('modelValue')).toBe('universe');
      expect(entitySelect!.props('modelValue')).toBe('u1');
      expect(harness.library.universes.list).toHaveBeenCalledTimes(1);
      expect(q<HTMLButtonElement>('[data-export-bundle]').disabled).toBe(false);
      expect(q<HTMLButtonElement>('[data-export-archive]').disabled).toBe(false);

      const bundle = {
        format: 'chronicles-decree',
        version: 1,
        kind: 'universe',
        items: [{ name: '20260101_Alpha' }],
      };
      harness.library.bundles.exportBundle.mockResolvedValueOnce(bundle);
      clickButton('[data-export-bundle]');
      await settle();
      expect(harness.library.bundles.exportBundle).toHaveBeenCalledWith('universe', 'u1');
      expect(downloads).toEqual(['Alpha.json']);

      const archiveBlob = new Blob(['archive'], { type: 'application/zip' });
      harness.library.bundles.exportArchive.mockResolvedValueOnce(archiveBlob);
      clickButton('[data-export-archive]');
      await settle();
      expect(harness.library.bundles.exportArchive).toHaveBeenCalledWith('universe', 'u1', false);
      expect(downloads).toEqual(['Alpha.json', 'Alpha.zip']);

      // Lorebook: archive gated with explicit reason; entity selection resets on kind change.
      kindSelect!.vm.$emit('update:modelValue', 'lorebook');
      await settle();
      expect(harness.library.lorebooks.list).toHaveBeenCalledTimes(1);
      const afterLorebook = selects(app);
      expect(afterLorebook[1]!.props('modelValue')).toBe('');
      expect(q<HTMLButtonElement>('[data-export-bundle]').disabled).toBe(true);
      expect(maybe('[data-export-archive]')).toBeNull();
      afterLorebook[1]!.vm.$emit('update:modelValue', 'lb1');
      await settle();
      expect(q<HTMLButtonElement>('[data-export-bundle]').disabled).toBe(false);
      expect(maybe('[data-export-archive]')).toBeNull();

      harness.library.bundles.exportBundle.mockResolvedValueOnce({ ...bundle, kind: 'lorebook' });
      clickButton('[data-export-bundle]');
      await settle();
      expect(harness.library.bundles.exportBundle).toHaveBeenCalledWith('lorebook', 'lb1');
      expect(downloads).toEqual(['Alpha.json', 'Alpha.zip', 'Lore.json']);

      // Character: archive becomes available again.
      selects(app)[0]!.vm.$emit('update:modelValue', 'character');
      await settle();
      expect(harness.library.characters.list).toHaveBeenCalledTimes(1);
      selects(app)[1]!.vm.$emit('update:modelValue', 'ch1');
      await settle();
      expect(q<HTMLButtonElement>('[data-export-archive]').disabled).toBe(false);
      harness.library.bundles.exportArchive.mockResolvedValueOnce(archiveBlob);
      clickButton('[data-export-archive]');
      await settle();
      expect(harness.library.bundles.exportArchive).toHaveBeenCalledWith('character', 'ch1', false);
      expect(downloads).toEqual(['Alpha.json', 'Alpha.zip', 'Lore.json', 'Mara.zip']);

      // Promptbook: bundle only.
      selects(app)[0]!.vm.$emit('update:modelValue', 'promptbook');
      await settle();
      expect(harness.library.promptbook.list).toHaveBeenCalledTimes(1);
      expect(selects(app)[1]!.props('modelValue')).toBe('');

      // Bundle error inline + Retry.
      selects(app)[1]!.vm.$emit('update:modelValue', 'pb1');
      await settle();
      harness.library.bundles.exportBundle.mockRejectedValueOnce({
        status: 404,
        code: 'not_found',
        message: 'promptbook entry not found',
      });
      clickButton('[data-export-bundle]');
      await settle();
      expect(q('[data-export-error]').textContent).toContain('promptbook entry not found');
      expect(q('[data-export-error]').getAttribute('role')).toBe('alert');
      harness.library.bundles.exportBundle.mockResolvedValueOnce({ ...bundle, kind: 'promptbook' });
      clickButton('[data-export-retry]');
      await settle();
      expect(maybe('[data-export-error]')).toBeNull();
      expect(downloads).toContain('Director.json');
      expect(clickSpy.mock.calls.length).toBeGreaterThanOrEqual(5);
      app.unmount();
    } finally {
      (URL as unknown as { createObjectURL: unknown }).createObjectURL = originalCreate;
      (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = originalRevoke;
    }
  });

  it('renders an explicit unavailable reason for non-exportable or missing context (no universe fallback)', async () => {
    setupExportCollections();
    const quick = mountDialog({
      entityKind: 'lorebook_entry',
      entityId: 'q1',
      extra: { flow: 'export' },
    });
    await settle();
    expect(q('[data-export-unavailable]').textContent).toContain(
      'Export is available only from a library collection',
    );
    expect(maybe('[data-export-bundle]')).toBeNull();
    expect(maybe('[data-export-archive]')).toBeNull();
    expect(maybe('[data-export-kind]')).toBeNull();
    expect(q('[data-export-disabled-reason]').textContent).toContain('Export is available only');
    expect(harness.library.universes.list).not.toHaveBeenCalled();
    quick.unmount();

    document.body.innerHTML = '';
    const missing = mountDialog({ extra: { flow: 'export' } });
    await settle();
    expect(q('[data-export-unavailable]').textContent).toContain('Export is available only');
    expect(maybe('[data-export-bundle]')).toBeNull();
    expect(harness.library.universes.list).not.toHaveBeenCalled();
    missing.unmount();
  });

  it('resolves entity context only from canonical fields and ignores canonical extras', async () => {
    setupExportCollections();
    const app = mountDialog({
      entityKind: 'universe',
      entityId: 'u1',
      extra: {
        flow: 'export',
        kind: 'universes',
        entity_kind: 'lorebook',
        entity_id: 'b1',
      },
    });
    await settle();
    const [kindSelect, entitySelect] = selects(app);
    expect(kindSelect!.props('modelValue')).toBe('universe');
    expect(entitySelect!.props('modelValue')).toBe('u1');
    expect(harness.library.universes.list).toHaveBeenCalledTimes(1);
    expect(harness.library.lorebooks.list).not.toHaveBeenCalled();
    app.unmount();

    document.body.innerHTML = '';
    const legacy = mountDialog({
      extra: { flow: 'export', kind: 'universes', entity_kind: 'universe', entity_id: 'u1' },
    });
    await settle();
    expect(q('[data-export-unavailable]').textContent).toContain('Export is available only');
    expect(maybe('[data-export-kind]')).toBeNull();
    expect(harness.library.universes.list).toHaveBeenCalledTimes(1);
    legacy.unmount();
  });
});

describe('LibraryImportDialog templates flow', () => {
  it('loads the catalog with imported badges, imports selected templates with mode, refreshes, and shows results', async () => {
    const catalog = {
      universes: [
        { name: 'alpha', display_name: 'Alpha', imported: false },
        { name: 'beta', display_name: 'Beta', imported: true },
      ],
      characters: [{ name: 'mara', display_name: 'Mara', imported: false }],
      lorebooks: [
        {
          name: 'sometimes',
          display_name: 'Sometimes',
          imported: false,
          lore: 2,
          entries: [{ name: 'Rain', note: 'Change the chance.' }, { name: 'Snow' }],
        },
      ],
      warnings: ['Catalog warning one'],
    };
    const afterCatalog = {
      universes: [
        { name: 'alpha', display_name: 'Alpha', imported: true },
        { name: 'beta', display_name: 'Beta', imported: true },
      ],
      characters: [{ name: 'mara', display_name: 'Mara', imported: true }],
      lorebooks: [],
      warnings: [],
    };
    harness.library.templates.list.mockResolvedValueOnce(catalog);
    const app = mountDialog({ extra: { flow: 'templates' } });
    await settle();

    expect(harness.library.templates.list).toHaveBeenCalledWith();
    expectFooterOutsideBody('[data-templates-footer]');
    expect(maybe('[data-templates-loading]')).toBeNull();
    expect(q('[data-templates-section="universes"]').textContent).toContain('Universes (2)');
    expect(q('[data-templates-section="characters"]').textContent).toContain('Characters (1)');
    const lorebook = q('[data-templates-item="lorebook:sometimes"]');
    expect(lorebook.textContent).toContain('Includes 2 lore entries');
    expect(lorebook.querySelector('[data-templates-entries]')?.textContent).toMatch(/Rain.*Snow/s);
    // Only an entry with a note has something to explain.
    expect(lorebook.querySelectorAll('[data-field-help]')).toHaveLength(1);
    expect(q('[data-templates-item="universe:alpha"]').getAttribute('data-templates-imported')).toBe(
      'false',
    );
    expect(
      q('[data-templates-item="universe:alpha"]').querySelector('[data-templates-imported-badge]'),
    ).toBeNull();
    expect(q('[data-templates-item="universe:beta"]').getAttribute('data-templates-imported')).toBe(
      'true',
    );
    expect(
      q('[data-templates-item="universe:beta"]').querySelector('[data-templates-imported-badge]')
        ?.textContent,
    ).toContain('Imported');
    expect(q('[data-templates-catalog-warning]').textContent).toContain('Catalog warning one');

    expect(q<HTMLButtonElement>('[data-templates-import-submit]').disabled).toBe(true);
    expect(q('[data-templates-disabled-reason]').textContent).toContain('Select at least one template');

    // Imported templates remain selectable.
    const boxes = checkboxes(app);
    expect(boxes).toHaveLength(4);
    expect(boxes[1]!.props('modelValue')).toBe(false);
    for (const box of boxes) {
      box.vm.$emit('update:modelValue', true);
      await settle();
    }
    expect(q<HTMLButtonElement>('[data-templates-import-submit]').disabled).toBe(false);
    expect(maybe('[data-templates-disabled-reason]')).toBeNull();

    selects(app)[0]!.vm.$emit('update:modelValue', 'overwrite');
    await settle();

    const response = {
      tally: tallyFixture({ added: 2, updated: 1 }),
      unresolved: ['missing-template'],
      warnings: ['partial mapping'],
    };
    harness.library.templates.import.mockResolvedValueOnce(response);
    harness.library.templates.list.mockResolvedValueOnce(afterCatalog);
    harness.library.universes.list.mockResolvedValue([card('u1', 'Alpha')]);
    clickButton('[data-templates-import-submit]');
    await settle();

    expect(harness.library.templates.import).toHaveBeenCalledWith({
      universes: ['alpha', 'beta'],
      characters: ['mara'],
      lorebooks: ['sometimes'],
      mode: 'overwrite',
    });
    expect(q('[data-templates-tally-added]').textContent).toContain('Added: 2');
    expect(q('[data-templates-tally-updated]').textContent).toContain('Updated: 1');
    expect(q('[data-templates-warning]').textContent).toContain('partial mapping');
    expect(q('[data-templates-unresolved-item]').textContent).toContain('missing-template');
    expect(harness.library.universes.list).toHaveBeenCalledTimes(1);
    expect(harness.library.characters.list).toHaveBeenCalledTimes(1);
    expect(harness.library.templates.list).toHaveBeenCalledTimes(2);
    // Reloaded catalog reflects imported state; selections reset.
    expect(q('[data-templates-item="universe:alpha"]').getAttribute('data-templates-imported')).toBe(
      'true',
    );
    expect(q('[data-templates-item="character:mara"]').getAttribute('data-templates-imported')).toBe(
      'true',
    );
    expect(q<HTMLButtonElement>('[data-templates-import-submit]').disabled).toBe(true);

    // Import error inline with Retry (selection preserved).
    checkboxes(app)[0]!.vm.$emit('update:modelValue', true);
    await settle();
    harness.library.templates.import.mockRejectedValueOnce({
      status: 400,
      code: 'validation',
      message: 'unknown universe template',
    });
    clickButton('[data-templates-import-submit]');
    await settle();
    expect(q('[data-templates-import-error]').textContent).toContain('unknown universe template');
    expect(q<HTMLButtonElement>('[data-templates-import-submit]').disabled).toBe(false);
    harness.library.templates.import.mockResolvedValueOnce({
      tally: tallyFixture({ skipped: 1 }),
      unresolved: [],
      warnings: [],
    });
    harness.library.templates.list.mockResolvedValueOnce(afterCatalog);
    clickButton('[data-templates-import-retry]');
    await settle();
    expect(maybe('[data-templates-import-error]')).toBeNull();
    expect(q('[data-templates-tally-skipped]').textContent).toContain('Skipped: 1');
    app.unmount();
  });

  it('shows catalog error with Retry and the empty catalog state', async () => {
    harness.library.templates.list.mockRejectedValueOnce({
      status: 500,
      code: 'internal',
      message: 'catalog unavailable',
    });
    const app = mountDialog({ extra: { flow: 'templates' } });
    await settle();
    expect(q('[data-templates-catalog-error]').textContent).toContain('catalog unavailable');
    expect(q('[data-templates-catalog-error]').getAttribute('role')).toBe('alert');
    expect(maybe('[data-templates-item]')).toBeNull();

    harness.library.templates.list.mockResolvedValueOnce({
      universes: [{ name: 'alpha', display_name: 'Alpha', imported: false }],
      characters: [],
      lorebooks: [],
      warnings: [],
    });
    clickButton('[data-templates-retry]');
    await settle();
    expect(maybe('[data-templates-catalog-error]')).toBeNull();
    expect(q('[data-templates-item="universe:alpha"]')).not.toBeNull();
    expect(q('[data-templates-section-empty="characters"]').textContent).toContain(
      'No character templates',
    );
    app.unmount();

    harness.library.templates.list.mockResolvedValueOnce({
      universes: [],
      characters: [],
      lorebooks: [],
      warnings: [],
    });
    const emptyApp = mountDialog({ extra: { flow: 'templates' } });
    await settle();
    expect(q('[data-templates-empty]').textContent).toContain('No templates are available');
    emptyApp.unmount();
  });
});

describe('LibraryImportDialog SillyTavern flow', () => {
  function stPreviewFixture(overrides: Record<string, unknown> = {}) {
    return {
      source: { format: 'png', spec: 'v2', kind: 'character_card' },
      display_name: 'Mara the Bold',
      canonical_name: '20260101_Mara the Bold',
      universe: {
        name: '20260101_Mara the Bold',
        created_by: 'creator1',
        version: '1.2',
        tags: ['fantasy'],
        data: {
          note: 'A wandering mage',
          example: 'Hello traveler',
          instructions: [{ name: 'persona', instructions: 'Speak like a bold mage.' }],
          post_instructions: [{ name: 'post', instructions: 'Keep replies short.' }],
          scenarios: [
            {
              name: 'default',
              instruction: 'At the tavern',
              greetings: ['Greetings traveler!', 'Welcome back!'],
            },
          ],
          lorebook: [{ key: 'tavern', position: 0, spec: {} }],
        },
      },
      lorebook: {
        name: '20260101_Mara lore',
        version: '1.0',
        tags: ['lore'],
        entries: [
          { key: 'tavern', position: 0, spec: { description: 'A cozy tavern.' } },
          { key: 'mage', position: 1, spec: { description: 'A bold mage.' } },
        ],
      },
      existing: [
        {
          action: 'skipped',
          id: 'u1',
          kind: 'universe',
          name: '20260101_Mara the Bold',
          revision: 3,
        },
      ],
      warnings: ['unsupported field: assets'],
      unresolved: ['extension block'],
      ...overrides,
    };
  }

  function pngFile(): File {
    return new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'mara.png', {
      type: 'image/png',
    });
  }

  it('previews PNG bytes read-only (source/names/counts/text/warnings/collisions/raw JSON), invalidates on option changes, and imports with refresh', async () => {
    const preview = stPreviewFixture();
    harness.library.sillyTavern.preview.mockResolvedValueOnce(preview);

    const app = mountDialog({ extra: { flow: 'sillytavern' } });
    await settle();
    expect(q('[data-st-flow]')).not.toBeNull();
    expectFooterOutsideBody('[data-st-footer]');
    expect(document.body.querySelector('[data-st-close]')).toBeNull();
    const [modeSelect, targetSelect] = selects(app);
    expect(modeSelect!.props('modelValue')).toBe('skip');
    expect(targetSelect!.props('modelValue')).toBe('embedded');
    expect(q('[data-st-lorebook-note]').textContent).toContain(
      'World-info files always import as a user lorebook',
    );
    expect(maybe('[data-st-preview-panel]')).toBeNull();
    expect(q<HTMLButtonElement>('[data-st-import-submit]').disabled).toBe(true);
    expect(q<HTMLButtonElement>('[data-st-preview]').disabled).toBe(true);
    expect(q('[data-st-disabled-reason]').textContent).toContain('Choose a PNG or JSON file');

    uploadFile(app, pngFile());
    await settle();
    expect(q('[data-st-file-selected]').textContent).toContain('mara.png');
    expect(q('[data-st-file-selected]').textContent).toContain('PNG');
    expect(q<HTMLButtonElement>('[data-st-preview]').disabled).toBe(false);
    expect(q<HTMLButtonElement>('[data-st-import-submit]').disabled).toBe(true);
    expect(q('[data-st-disabled-reason]').textContent).toContain('Preview the file before importing');

    clickButton('[data-st-preview]');
    await settle();
    expect(harness.library.sillyTavern.preview).toHaveBeenCalledTimes(1);
    const previewCall = harness.library.sillyTavern.preview.mock.calls[0]!;
    expect(previewCall[0]).toBeInstanceOf(ArrayBuffer);
    expect(Array.from(new Uint8Array(previewCall[0] as ArrayBuffer))).toEqual([
      0x89, 0x50, 0x4e, 0x47,
    ]);
    expect(previewCall[1]).toBe('image/png');
    expect(previewCall[2]).toEqual({ mode: 'skip', lorebook: 'embedded', file: 'mara.png' });

    expect(q('[data-st-preview-panel]')).not.toBeNull();
    expect(q('[data-st-source-format]').textContent).toBe('png');
    expect(q('[data-st-source-spec]').textContent).toBe('v2');
    expect(q('[data-st-source-kind]').textContent).toBe('character_card');
    expect(q('[data-st-display-name]').textContent).toContain('Mara the Bold');
    expect(q('[data-st-canonical-name]').textContent).toContain('20260101_Mara the Bold');
    expect(q('[data-st-universe-name]').textContent).toContain('20260101_Mara the Bold');
    expect(q('[data-st-count="instructions"]').textContent).toContain('Instructions: 1');
    expect(q('[data-st-count="post_instructions"]').textContent).toContain('Post instructions: 1');
    expect(q('[data-st-count="scenarios"]').textContent).toContain('Scenarios: 1');
    expect(q('[data-st-count="greetings"]').textContent).toContain('Greetings: 2');
    expect(q('[data-st-count="embedded_lore"]').textContent).toContain('Embedded lore entries: 1');
    expect(q('[data-st-instruction-name]').textContent).toContain('persona');
    expect(q('[data-st-instruction-text]').textContent).toContain('Speak like a bold mage.');
    expect(q('[data-st-post-instruction-text]').textContent).toContain('Keep replies short.');
    expect(q('[data-st-scenario-name]').textContent).toContain('default');
    expect(q('[data-st-scenario-instruction]').textContent).toContain('At the tavern');
    expect(q('[data-st-scenario-greeting-count]').textContent).toContain('2 greetings');
    expect(document.body.querySelectorAll('[data-st-greeting]')).toHaveLength(2);
    expect(document.body.querySelectorAll('[data-st-greeting]')[0]!.textContent).toContain(
      'Greetings traveler!',
    );
    expect(q('[data-st-lorebook-name]').textContent).toContain('20260101_Mara lore');
    expect(q('[data-st-lorebook-count]').textContent).toContain('Entries: 2');
    expect(
      Array.from(document.body.querySelectorAll('[data-st-lorebook-key]')).map((node) =>
        node.textContent?.trim(),
      ),
    ).toEqual(['tavern', 'mage']);
    expect(document.body.querySelectorAll('[data-st-lorebook-entry-text]')[0]!.textContent).toContain(
      'A cozy tavern.',
    );
    expect(q('[data-st-preview-warning]').textContent).toContain('unsupported field: assets');
    expect(q('[data-st-preview-unresolved-item]').textContent).toContain('extension block');
    const collision = q('[data-st-existing-item]');
    expect(collision.getAttribute('data-st-existing-action')).toBe('skipped');
    expect(collision.getAttribute('data-st-existing-kind')).toBe('universe');
    expect(collision.getAttribute('data-st-existing-name')).toBe('20260101_Mara the Bold');
    expect(collision.getAttribute('data-st-existing-id')).toBe('u1');
    expect(collision.getAttribute('data-st-existing-revision')).toBe('3');
    expect(collision.textContent).toContain('Skipped');
    expect(collision.textContent).toContain('u1');

    // Raw preview JSON stays behind the collapsible until opened.
    clickButton('[data-st-preview-raw-toggle]');
    await settle();
    expect(q('[data-st-preview-raw-json]').textContent).toContain('Speak like a bold mage.');

    // Changing options invalidates the preview and blocks import until re-preview.
    expect(q<HTMLButtonElement>('[data-st-import-submit]').disabled).toBe(false);
    modeSelect!.vm.$emit('update:modelValue', 'copy');
    await settle();
    expect(maybe('[data-st-preview-panel]')).toBeNull();
    expect(q('[data-st-preview-stale]').textContent).toContain('Preview again before importing');
    expect(q<HTMLButtonElement>('[data-st-import-submit]').disabled).toBe(true);
    expect(q('[data-st-disabled-reason]').textContent).toContain('Options changed');

    targetSelect!.vm.$emit('update:modelValue', 'user');
    await settle();
    setInput('[data-st-name]', 'Hint Name');
    await settle();

    harness.library.sillyTavern.preview.mockResolvedValueOnce(preview);
    clickButton('[data-st-preview]');
    await settle();
    expect(harness.library.sillyTavern.preview).toHaveBeenCalledTimes(2);
    expect(harness.library.sillyTavern.preview).toHaveBeenLastCalledWith(
      expect.any(ArrayBuffer),
      'image/png',
      { mode: 'copy', lorebook: 'user', name: 'Hint Name', file: 'mara.png' },
    );
    expect(q('[data-st-preview-panel]')).not.toBeNull();
    expect(maybe('[data-st-preview-stale]')).toBeNull();
    expect(q<HTMLButtonElement>('[data-st-import-submit]').disabled).toBe(false);

    // Import uses the same previewed bytes + current options, with busy state and results.
    const pendingImport = deferred<unknown>();
    harness.library.sillyTavern.import.mockReturnValueOnce(pendingImport.promise);
    clickButton('[data-st-import-submit]');
    await settle();
    expect(harness.library.sillyTavern.import).toHaveBeenCalledTimes(1);
    const importCall = harness.library.sillyTavern.import.mock.calls[0]!;
    expect(importCall[0]).toBeInstanceOf(ArrayBuffer);
    expect(Array.from(new Uint8Array(importCall[0] as ArrayBuffer))).toEqual([
      0x89, 0x50, 0x4e, 0x47,
    ]);
    expect(importCall[1]).toBe('image/png');
    expect(importCall[2]).toEqual({ mode: 'copy', lorebook: 'user', name: 'Hint Name', file: 'mara.png' });
    expect(q<HTMLButtonElement>('[data-st-import-submit]').disabled).toBe(true);
    expect(q('[data-st-import-submit]').getAttribute('aria-busy')).toBe('true');
    expect(headerCloseButton()).toBeNull();
    pendingImport.resolve({
      tally: tallyFixture({ added: 2 }),
      results: [
        { index: 0, action: 'added', name: '20260101_Mara the Bold', id: 'u9' },
        { index: 1, action: 'renamed', name: '20260101_Mara lore', id: 'lb9' },
      ],
      warnings: ['import warning'],
      unresolved: ['import unresolved'],
    });
    await settle();

    expect(q('[data-st-import-tally-added]').textContent).toContain('Added: 2');
    expect(document.body.querySelectorAll('[data-st-import-result]')).toHaveLength(2);
    expect(q('[data-st-import-result]').getAttribute('data-st-import-result-action')).toBe('added');
    expect(q('[data-st-import-warning]').textContent).toContain('import warning');
    expect(q('[data-st-import-unresolved-item]').textContent).toContain('import unresolved');
    expect(harness.library.universes.list).toHaveBeenCalledTimes(1);
    expect(harness.library.characters.list).toHaveBeenCalledTimes(1);
    expect(harness.library.promptbook.list).toHaveBeenCalledTimes(1);
    expect(harness.library.lorebooks.list).toHaveBeenCalledTimes(1);
    expect(harness.library.quickReplies.list).toHaveBeenCalledTimes(1);
    expect(harness.library.templates.list).toHaveBeenCalledTimes(1);
    app.unmount();
  });

  it('validates ST files inline, supports JSON/world-info preview, and handles preview/import errors with Retry', async () => {
    const app = mountDialog({ extra: { flow: 'sillytavern' } });
    await settle();

    // Unsupported / oversized files are rejected client-side.
    uploadFile(app, new File(['text'], 'notes.txt', { type: 'text/plain' }));
    await settle();
    expect(q('[data-st-file-error]').textContent).toContain('Unsupported file type');
    expect(q<HTMLButtonElement>('[data-st-preview]').disabled).toBe(true);
    expect(q<HTMLButtonElement>('[data-st-import-submit]').disabled).toBe(true);
    expect(q('[data-st-disabled-reason]').textContent).toContain('Fix the file error');

    uploadFile(app, new File([''], 'empty.png', { type: 'image/png' }));
    await settle();
    expect(q('[data-st-file-error]').textContent).toContain('File is empty');

    uploadFile(app, { name: 'huge.png', size: 17 * 1024 * 1024, type: 'image/png' });
    await settle();
    expect(q('[data-st-file-error]').textContent).toContain('Maximum size is 16 MiB');

    rejectUpload(app, [new File(['x'], 'card.bmp', { type: 'image/bmp' })]);
    await settle();
    expect(q('[data-st-file-error]').textContent).toContain('Unsupported file: card.bmp');

    // JSON world-info preview: application/json content type derived, universe null, lorebook only.
    const worldPreview = {
      source: { format: 'json', spec: 'world_info', kind: 'world_info' },
      display_name: 'Imported Lorebook',
      canonical_name: '20260101_Imported Lorebook',
      universe: null,
      lorebook: {
        name: '20260101_Imported Lorebook',
        version: '1.0',
        entries: [{ key: 'gate', position: 0, spec: { description: 'A gate.' } }],
      },
      existing: [],
      warnings: [],
      unresolved: [],
    };
    harness.library.sillyTavern.preview.mockResolvedValueOnce(worldPreview);
    uploadFile(app, new File(['{"entries":[]}'], 'world.json', { type: 'application/json' }));
    await settle();
    expect(q('[data-st-file-selected]').textContent).toContain('JSON');
    clickButton('[data-st-preview]');
    await settle();
    expect(harness.library.sillyTavern.preview).toHaveBeenLastCalledWith(
      expect.any(ArrayBuffer),
      'application/json',
      { mode: 'skip', lorebook: 'embedded', file: 'world.json' },
    );
    expect(q('[data-st-source-format]').textContent).toBe('json');
    expect(q('[data-st-source-spec]').textContent).toBe('world_info');
    expect(q('[data-st-source-kind]').textContent).toBe('world_info');
    expect(q('[data-st-no-universe]').textContent).toContain('No universe card');
    expect(q('[data-st-lorebook-key]').textContent).toContain('gate');
    expect(q('[data-st-existing-empty]').textContent).toContain('No existing entities collide');
    expect(maybe('[data-st-preview-warnings]')).toBeNull();
    expect(maybe('[data-st-preview-unresolved]')).toBeNull();

    // Preview error inline with Retry.
    harness.library.sillyTavern.preview.mockRejectedValueOnce({
      status: 400,
      code: 'validation',
      message: 'card could not be parsed',
    });
    clickButton('[data-st-preview]');
    await settle();
    expect(q('[data-st-preview-error]').textContent).toContain('card could not be parsed');
    expect(maybe('[data-st-preview-panel]')).toBeNull();
    harness.library.sillyTavern.preview.mockResolvedValueOnce(worldPreview);
    clickButton('[data-st-preview-retry]');
    await settle();
    expect(maybe('[data-st-preview-error]')).toBeNull();
    expect(q('[data-st-preview-panel]')).not.toBeNull();

    // Import error inline (preview stays valid) with Retry.
    harness.library.sillyTavern.import.mockRejectedValueOnce({
      status: 500,
      code: 'internal',
      message: 'import failed',
    });
    clickButton('[data-st-import-submit]');
    await settle();
    expect(q('[data-st-import-error]').textContent).toContain('import failed');
    expect(q<HTMLButtonElement>('[data-st-import-submit]').disabled).toBe(false);
    harness.library.sillyTavern.import.mockResolvedValueOnce({
      tally: tallyFixture({ added: 1 }),
      results: [{ index: 0, action: 'added', name: '20260101_Imported Lorebook', id: 'lb9' }],
      warnings: [],
      unresolved: [],
    });
    clickButton('[data-st-import-retry]');
    await settle();
    expect(maybe('[data-st-import-error]')).toBeNull();
    expect(q('[data-st-import-tally-added]').textContent).toContain('Added: 1');
    app.unmount();
  });
});
