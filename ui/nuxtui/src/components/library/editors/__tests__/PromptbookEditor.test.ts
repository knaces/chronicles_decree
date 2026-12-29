// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount } from '@vue/test-utils';
import USelect from '@nuxt/ui/components/Select.vue';
import type { PromptbookEntry } from '@/contracts/wire.generated';

vi.mock('@/sync', async () => (await import('../../__tests__/sync-harness')).createSyncModule());

import PromptbookEditor from '../PromptbookEditor.vue';
import ScopeField from '../ScopeField.vue';
import {
  clickButton,
  mountEditor,
  query,
  setInput,
  settle,
} from './editor-test-utils';
import { harness, resetSyncHarness } from '../../__tests__/sync-harness';
import { useDraftsStore } from '@/stores';

enableAutoUnmount(afterEach);

function entryFixture(overrides: Partial<PromptbookEntry> = {}): PromptbookEntry {
  return {
    id: 'pb1',
    name: 'director',
    display_name: 'Director',
    placement: 'instruction',
    text: 'Direct the scene.',
    scope: ['user', 'party'],
    created_by: 'admin',
    version: '1.0',
    tags: ['core'],
    note: 'Keeps scenes moving',
    fingerprint: 'fp',
    created_at: 1,
    updated_at: 1,
    revision: 1,
    ...overrides,
  };
}

function context(entityId = 'pb1') {
  return { surfaceId: 'library.editor', entityKind: 'promptbook', entityId };
}

beforeEach(() => {
  resetSyncHarness();
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PromptbookEditor', () => {
  it('validates fields inline (duplicate names) and saves the strict PromptbookUpdateRequestStrict', async () => {
    harness.library.promptbook.list.mockResolvedValueOnce([
      entryFixture(),
      entryFixture({ id: 'pb2', name: 'other', display_name: 'Other' }),
    ]);
    const { app } = mountEditor(PromptbookEditor, context());
    await settle();

    expect(query('[data-promptbook-editor]').getAttribute('data-promptbook-id')).toBe('pb1');
    expect(query<HTMLInputElement>('[data-promptbook-name]').value).toBe('Director');
    expect(
      useDraftsStore().get('promptbook:pb1')?.value,
    ).toEqual({
      name: 'Director',
      placement: 'instruction',
      text: 'Direct the scene.',
      scope: ['user', 'party'],
      tags: ['core'],
      note: 'Keeps scenes moving',
      created_by: 'admin',
      version: '1.0',
    });

    setInput('[data-promptbook-name]', 'other');
    await settle();
    expect(query('[data-promptbook-field-error="name"]').textContent).toContain(
      'already uses this name',
    );
    expect(query<HTMLButtonElement>('[data-footer-save]').disabled).toBe(true);
    expect(harness.library.promptbook.update).not.toHaveBeenCalled();

    setInput('[data-promptbook-name]', 'director-next');
    app.findComponent(USelect).vm.$emit('update:modelValue', 'post');
    app.findComponent(ScopeField).vm.$emit('update', ['user', 'universe']);
    setInput('[data-promptbook-text]', '  Updated text  ');
    setInput('[data-promptbook-tags]', 'a, b\na');
    setInput('[data-promptbook-note]', ' For slow scenes ');
    setInput('[data-promptbook-created-by]', 'editor');
    setInput('[data-promptbook-version]', '2.0');
    await settle();

    harness.library.promptbook.update.mockResolvedValueOnce(
      entryFixture({
        name: 'director-next',
        display_name: 'Director Next',
        placement: 'post',
        text: 'Updated text',
        scope: ['user', 'universe'],
        tags: ['a', 'b'],
        note: 'For slow scenes',
        created_by: 'editor',
        version: '2.0',
        revision: 2,
      }),
    );
    clickButton('[data-footer-save]');
    await settle();
    expect(harness.library.promptbook.update).toHaveBeenCalledWith('pb1', {
      expected_revision: 1,
      name: 'director-next',
      placement: 'post',
      text: 'Updated text',
      scope: ['user', 'universe'],
      created_by: 'editor',
      version: '2.0',
      tags: ['a', 'b'],
      note: 'For slow scenes',
    });
    expect(useDraftsStore().get('promptbook:pb1')).toMatchObject({ revision: 2 });
    expect(useDraftsStore().isDirty('promptbook:pb1')).toBe(false);
    app.unmount();
  });

  it('maps duplicate-name conflicts to the name field and 409 CAS conflicts to Reload/Overwrite', async () => {
    // Collection does not contain the conflicting entry yet -> local validation allows save.
    harness.library.promptbook.list.mockResolvedValueOnce([entryFixture()]);
    const { app } = mountEditor(PromptbookEditor, context());
    await settle();

    setInput('[data-promptbook-name]', 'taken');
    await settle();
    harness.library.promptbook.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'promptbook entry "taken" already exists',
      current: entryFixture({ id: 'pb2', name: 'taken', display_name: 'Taken' }),
    });
    clickButton('[data-footer-save]');
    await settle();
    expect(query('[data-promptbook-field-error="name"]').textContent).toContain(
      'promptbook entry "taken" already exists',
    );
    expect(document.body.querySelector('[data-footer-conflict]')).toBeNull();
    expect(useDraftsStore().get('promptbook:pb1')?.error?.code).toBe('duplicate_name');
    expect(useDraftsStore().get('promptbook:pb1')?.conflict).toBeNull();

    // Editing clears the duplicate error; a real CAS conflict shows Reload/Overwrite.
    setInput('[data-promptbook-text]', 'Local text');
    await settle();
    harness.library.promptbook.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'promptbook revision conflict',
      current: entryFixture({
        name: 'director',
        text: 'Server text',
        revision: 4,
      }),
    });
    clickButton('[data-footer-save]');
    await settle();
    expect(query('[data-footer-conflict]').textContent).toContain('promptbook revision conflict');

    clickButton('[data-footer-reload]');
    await settle();
    expect(document.body.querySelector('[data-footer-conflict]')).toBeNull();
    expect(useDraftsStore().get('promptbook:pb1')).toMatchObject({
      revision: 4,
      value: { text: 'Server text' },
      baseline: { text: 'Server text' },
    });
    expect(query<HTMLTextAreaElement>('[data-promptbook-text]').value).toBe('Server text');

    setInput('[data-promptbook-text]', 'Overwrite text');
    await settle();
    harness.library.promptbook.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'promptbook revision conflict',
      current: entryFixture({ text: 'Another', revision: 6 }),
    });
    clickButton('[data-footer-save]');
    await settle();
    harness.library.promptbook.update.mockResolvedValueOnce(
      entryFixture({ text: 'Overwrite text', revision: 7 }),
    );
    clickButton('[data-footer-overwrite]');
    await settle();
    const calls = harness.library.promptbook.update.mock.calls;
    expect(calls[calls.length - 1]![1]).toMatchObject({
      expected_revision: 6,
      text: 'Overwrite text',
    });
    expect(useDraftsStore().get('promptbook:pb1')?.revision).toBe(7);
    app.unmount();
  });

  it('deletes after confirm using the baseline revision and handles load error/missing states', async () => {
    harness.library.promptbook.list
      .mockRejectedValueOnce({ status: 503, code: 'unavailable', message: 'promptbook offline' })
      .mockResolvedValueOnce([entryFixture()]);
    const { app } = mountEditor(PromptbookEditor, context());
    await settle();
    expect(query('[data-editor-load-error]').textContent).toContain('promptbook offline');
    clickButton('[data-editor-load-retry]');
    await settle();
    expect(query('[data-promptbook-editor]')).not.toBeNull();

    clickButton('[data-footer-destructive-action]');
    await settle();
    expect(query('[data-confirm-dialog-confirm]')).not.toBeNull();
    harness.library.promptbook.delete.mockResolvedValueOnce(true);
    clickButton('[data-confirm-dialog-confirm]');
    await settle();
    expect(harness.library.promptbook.delete).toHaveBeenCalledWith('pb1', {
      expected_revision: 1,
    });
    expect(document.body.querySelector('[data-editor-missing]')?.textContent).toContain(
      'Promptbook entry was deleted',
    );
    expect(document.body.querySelector('[data-editor-missing-deleted="true"]')).not.toBeNull();
    expect(document.body.querySelector('[data-editor-missing-retry]')).toBeNull();
    expect(useDraftsStore().get('promptbook:pb1')).toBeUndefined();
    app.unmount();

    document.body.innerHTML = '';
    resetSyncHarness();
    harness.library.promptbook.list.mockResolvedValueOnce([entryFixture({ id: 'pb2' })]);
    const missing = mountEditor(PromptbookEditor, context('missing'));
    await settle();
    expect(query('[data-editor-missing]').textContent).toContain('was not found');
    missing.app.unmount();
  });

  it('keeps the delete confirm open with an inline error on failure', async () => {
    harness.library.promptbook.list.mockResolvedValueOnce([entryFixture()]);
    const { app } = mountEditor(PromptbookEditor, context());
    await settle();
    clickButton('[data-footer-destructive-action]');
    await settle();
    expect(query('[data-confirm-dialog-confirm]')).not.toBeNull();

    harness.library.promptbook.delete.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'promptbook delete conflict',
    });
    clickButton('[data-confirm-dialog-confirm]');
    await settle();

    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    const inlineError = document.body.querySelector('[role="dialog"] [role="alert"]');
    expect(inlineError?.textContent).toContain('promptbook delete conflict');
    expect(document.body.querySelector('[data-editor-missing-deleted="true"]')).toBeNull();
    expect(query('[data-promptbook-editor]').getAttribute('data-promptbook-id')).toBe('pb1');
    expect(useDraftsStore().get('promptbook:pb1')).toBeDefined();

    clickButton('[data-confirm-dialog-cancel]');
    await settle();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    app.unmount();
  });
});
