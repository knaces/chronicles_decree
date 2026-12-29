// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount } from '@vue/test-utils';
import type { EntitySource, PromptbookEntry } from '@/contracts/wire.generated';

vi.mock('@/sync', async () => (await import('../../__tests__/sync-harness')).createSyncModule());

import PromptbookEditor from '../PromptbookEditor.vue';
import { clickButton, mountEditor, query, queryAll, setInput, settle } from './editor-test-utils';
import { harness, resetSyncHarness } from '../../__tests__/sync-harness';
import { useDraftsStore } from '@/stores';

enableAutoUnmount(afterEach);

function entry(overrides: Partial<PromptbookEntry> = {}): PromptbookEntry {
  return {
    id: 'pb1',
    name: 'director',
    display_name: 'Director',
    placement: 'instruction',
    text: 'My own wording.',
    scope: [],
    created_by: 'admin',
    version: '1.0',
    tags: [],
    note: '',
    fingerprint: 'fp',
    created_at: 1,
    updated_at: 1,
    revision: 4,
    ...overrides,
  };
}

function source(overrides: Partial<EntitySource> = {}): EntitySource {
  return {
    origin: 'file',
    name: 'director.json',
    brought_at: 1,
    edited: false,
    newer: false,
    resettable: true,
    ...overrides,
  };
}

async function open(from: EntitySource): Promise<void> {
  harness.library.promptbook.list.mockResolvedValueOnce([entry()]);
  harness.library.sources.get.mockResolvedValue(from);
  mountEditor(PromptbookEditor, {
    surfaceId: 'library.editor',
    entityKind: 'promptbook',
    entityId: 'pb1',
  });
  await settle();
}

beforeEach(() => {
  resetSyncHarness();
  document.body.innerHTML = '';
});

describe('EntitySource', () => {
  it.each([
    [source({ origin: '', name: '', resettable: false }), 'Made here'],
    [source({ origin: 'shipped', name: 'Director' }), 'Came with the app'],
    [source(), 'Imported from the file director.json'],
  ])('names the source and offers no reset while nothing differs', async (from, text) => {
    await open(from);
    expect(query('[data-entity-source-text]').textContent).toContain(text);
    expect(queryAll('[data-entity-source-reset]')).toHaveLength(0);
  });

  it('offers the newer version of a shipped card', async () => {
    await open(source({ origin: 'shipped', name: 'Director', newer: true }));
    expect(query('[data-entity-source-reset]').textContent).toContain('Update to the new version');
  });

  it('checks a link when asked and updates after a confirmation', async () => {
    const link = 'https://cards.example/director.json';
    await open(source({ origin: 'link', name: link }));
    expect(query('[data-entity-source-link]').getAttribute('href')).toBe(link);
    expect(harness.library.sources.check).not.toHaveBeenCalled();

    harness.library.sources.check.mockResolvedValueOnce(source({ origin: 'link', name: link }));
    clickButton('[data-entity-source-check]');
    await settle();
    expect(queryAll('[data-entity-source-update]')).toHaveLength(0);

    harness.library.sources.check.mockResolvedValueOnce(
      source({ origin: 'link', name: link, newer: true }),
    );
    clickButton('[data-entity-source-check]');
    await settle();
    clickButton('[data-entity-source-update]');
    await settle();
    expect(harness.library.sources.update).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('as the link has it now');

    harness.library.sources.update.mockResolvedValueOnce(source({ origin: 'link', name: link }));
    harness.library.promptbook.list.mockResolvedValueOnce([entry({ text: 'New.', revision: 5 })]);
    clickButton('[data-confirm-dialog-confirm]');
    await settle();
    await settle();
    expect(harness.library.sources.update).toHaveBeenCalledExactlyOnceWith('promptbook', 'pb1', {
      expected_revision: 4,
    });
    expect(useDraftsStore().get('promptbook:pb1')).toMatchObject({ value: { text: 'New.' } });
    expect(queryAll('[data-entity-source-check]')).toHaveLength(1);
  });

  it('resets after a confirmation and drops unsaved changes', async () => {
    await open(source({ edited: true }));
    setInput('[data-promptbook-text]', 'Not saved yet.');
    await settle();
    clickButton('[data-entity-source-reset]');
    await settle();
    expect(harness.library.sources.reset).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('anything not saved yet');

    harness.library.sources.reset.mockResolvedValueOnce(source());
    harness.library.promptbook.list.mockResolvedValueOnce([
      entry({ text: 'As it came.', revision: 5 }),
    ]);
    clickButton('[data-confirm-dialog-confirm]');
    await settle();
    await settle();
    expect(harness.library.sources.reset).toHaveBeenCalledExactlyOnceWith('promptbook', 'pb1', {
      expected_revision: 4,
    });
    expect(useDraftsStore().get('promptbook:pb1')).toMatchObject({
      revision: 5,
      value: { text: 'As it came.' },
    });
    expect(useDraftsStore().isDirty('promptbook:pb1')).toBe(false);
    expect(queryAll('[data-entity-source-reset]')).toHaveLength(0);
  });
});
