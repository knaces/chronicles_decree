// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount } from '@vue/test-utils';
import USwitch from '@nuxt/ui/components/Switch.vue';
import type { Sheet } from '@/contracts/wire.generated';

const guidedMock = vi.hoisted(() => ({
  openGuidedForHost: vi.fn(async (_binding: { hostKind: string; hostId: string }) => {}),
}));

vi.mock('@/sync', async () => (await import('../../__tests__/sync-harness')).createSyncModule());
vi.mock('@/stores', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/stores')>();
  return { ...actual, useGuidedStore: () => guidedMock };
});
vi.mock('@/components/panels/EntryEditor.vue', async () => ({
  default: (await import('./entry-editor-stub')).EntryEditorStub,
}));

import CharacterEditor from '../CharacterEditor.vue';
import {
  clickButton,
  clickOuterFooter,
  clickTab,
  mountEditor,
  query,
  queryAll,
  queryOuterFooter,
  setInput,
  settle,
} from './editor-test-utils';
import { harness, resetSyncHarness } from '../../__tests__/sync-harness';
import { useDraftsStore } from '@/stores';
import type { DraftState } from '@/stores';
import type { CharacterDraftValue } from '../editor-helpers';

enableAutoUnmount(afterEach);

function sheetFixture(overrides: Partial<Sheet> = {}): Sheet {
  return {
    id: 'ch1',
    name: '20260101_Mara Vell',
    display_name: 'Mara Vell',
    created_date: '2026-01-01',
    created_by: 'admin',
    version: '1.0',
    tags: ['hero'],
    persona: false,
    data: {
      description: { description: 'Mara desc' },
      notes: { description: 'Mara notes' },
      personality: 'Steady',
      example: 'Examples here',
      entries: [{ key: 'E', position: 0, spec: { description: 'Extra lore' } }],
    },
    fingerprint: 'fp',
    created_at: 1,
    updated_at: 1,
    revision: 1,
    ...overrides,
  };
}

function context(entityId = 'ch1') {
  return { surfaceId: 'library.editor', entityKind: 'character', entityId };
}

function draftOf(id = 'ch1'): DraftState<CharacterDraftValue> | undefined {
  return useDraftsStore().get<CharacterDraftValue>(`character:${id}`);
}

beforeEach(() => {
  resetSyncHarness();
  guidedMock.openGuidedForHost.mockClear();
  guidedMock.openGuidedForHost.mockResolvedValue(undefined);
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('CharacterEditor', () => {
  it('loads the CharacterDraftValue contract and saves the full strict Sheet body across tabs', async () => {
    harness.library.characters.list.mockResolvedValueOnce([sheetFixture()]);
    const { app } = mountEditor(CharacterEditor, context());
    await settle();

    expect(query('[data-character-editor]').getAttribute('data-character-id')).toBe('ch1');
    expect(query<HTMLInputElement>('[data-character-name]').value).toBe('Mara Vell');
    expect(draftOf()).toMatchObject({
      revision: 1,
      value: {
        name: 'Mara Vell',
        persona: false,
        created_by: 'admin',
        created_date: '2026-01-01',
        version: '1.0',
        tags: ['hero'],
        data: {
          description: { description: 'Mara desc' },
          notes: { description: 'Mara notes' },
        },
      },
    });
    expect(draftOf()?.value).not.toHaveProperty('display_name');
    expect(draftOf()?.value).not.toHaveProperty('id');

    setInput('[data-character-name]', 'Mara Prime');
    setInput('[data-character-created-date]', '2023-02-03');
    setInput('[data-character-tags]', 'hero, mage');
    setInput('[data-character-note]', 'Innkeeper');
    await settle();
    expect(draftOf()?.value.data.note).toBe('Innkeeper');
    setInput('[data-character-note]', '');
    await settle();
    expect(draftOf()?.value.data).not.toHaveProperty('note');
    setInput('[data-character-note]', 'Ferrywoman');
    app.findComponent(USwitch).vm.$emit('update:modelValue', true);
    await settle();

    // Sheet tab: description/notes blocks use EntryEditor('character-block') with fixed keys.
    await clickTab('Sheet');
    const descriptionWrap = query('[data-character-block="description"]');
    const descriptionStub = descriptionWrap.querySelector<HTMLElement>('[data-entry-editor-stub]')!;
    expect(descriptionStub.getAttribute('data-stub-key')).toBe('description');
    expect(descriptionStub.getAttribute('data-stub-variant')).toBe('character-block');
    const notesWrap = query('[data-character-block="notes"]');
    const notesStub = notesWrap.querySelector<HTMLElement>('[data-entry-editor-stub]')!;
    expect(notesStub.getAttribute('data-stub-key')).toBe('notes');
    expect(notesStub.getAttribute('data-stub-variant')).toBe('character-block');

    descriptionStub.querySelector<HTMLButtonElement>('[data-stub-edit]')!.click();
    descriptionStub.querySelector<HTMLButtonElement>('[data-stub-save]')!.click();
    await settle();
    expect(draftOf()?.value.data.description.description).toBe('Mara desc!');
    notesStub.querySelector<HTMLButtonElement>('[data-stub-edit]')!.click();
    notesStub.querySelector<HTMLButtonElement>('[data-stub-save]')!.click();
    await settle();
    expect(draftOf()?.value.data.notes.description).toBe('Mara notes!');
    // Fixed key: even if the stub emits another key it is ignored for the block.
    expect(draftOf()?.value.data.description).not.toHaveProperty('key');

    setInput('[data-character-personality]', 'Brash');
    setInput('[data-character-example]', 'New example');
    await settle();

    // Extra entries: EntryEditor('character-block') rows, add + save merges into data.entries.
    expect(queryAll('[data-character-entries] [data-entry-editor-stub]').length).toBe(1);
    clickButton('[data-character-entries] [data-embedded-lore-add]');
    await settle();
    expect(draftOf()?.value.data.entries).toHaveLength(2);
    expect(draftOf()?.value.data.entries?.[1]).toMatchObject({ key: 'Entry', position: 1 });
    const entryStubs = queryAll('[data-character-entries] [data-entry-editor-stub]');
    expect(entryStubs[1]!.getAttribute('data-stub-variant')).toBe('character-block');
    entryStubs[1]!.querySelector<HTMLButtonElement>('[data-stub-edit]')!.click();
    entryStubs[1]!.querySelector<HTMLButtonElement>('[data-stub-save]')!.click();
    await settle();
    expect(draftOf()?.value.data.entries?.[1]?.spec).toMatchObject({
      description: 'New entry!',
    });

    const echo = sheetFixture({
      name: '20230203_Mara Prime',
      display_name: 'Mara Prime',
      created_date: '2023-02-03',
      persona: true,
      tags: ['hero', 'mage'],
      revision: 2,
      data: draftOf()!.value.data,
    });
    harness.library.characters.update.mockResolvedValueOnce(echo);
    clickOuterFooter('[data-footer-save]');
    await settle();

    expect(harness.library.characters.update).toHaveBeenCalledWith('ch1', {
      expected_revision: 1,
      name: 'Mara Prime',
      persona: true,
      created_by: 'admin',
      created_date: '2023-02-03',
      version: '1.0',
      tags: ['hero', 'mage'],
      data: draftOf()!.baseline.data,
    });
    const sent = harness.library.characters.update.mock.calls[0]![1] as {
      name: string;
      data: CharacterDraftValue['data'];
    };
    expect(sent.name).toBe('Mara Prime');
    expect(sent.name).not.toContain('_');
    expect(sent.data.description.description).toBe('Mara desc!');
    expect(sent.data.notes.description).toBe('Mara notes!');
    expect(sent.data.note).toBe('Ferrywoman');
    expect(sent.data.personality).toBe('Brash');
    expect(sent.data.example).toBe('New example');
    expect(sent.data.entries).toHaveLength(2);
    expect(draftOf()).toMatchObject({ revision: 2, baseline: { name: 'Mara Prime' } });
    expect(useDraftsStore().isDirty('character:ch1')).toBe(false);
    app.unmount();
  });

  it('Advanced JSON validates inline, preserves unknown data keys, and deletes with CAS', async () => {
    harness.library.characters.list.mockResolvedValueOnce([sheetFixture()]);
    const { app } = mountEditor(CharacterEditor, context());
    await settle();
    await clickTab('Advanced');

    setInput('[data-character-json]', '[1,2,3]');
    await settle();
    expect(query('[data-character-json-errors]').textContent).toContain('Draft value must be a JSON object');
    expect(queryOuterFooter<HTMLButtonElement>('[data-footer-save]').disabled).toBe(true);

    const changed = {
      ...draftOf()!.value,
      name: 'Json Hero',
      data: { ...draftOf()!.value.data, future_key: { keep: true } },
    };
    setInput('[data-character-json]', JSON.stringify(changed));
    await settle();
    expect(document.body.querySelector('[data-character-json-errors]')).toBeNull();
    expect(draftOf()?.value.name).toBe('Json Hero');
    expect((draftOf()?.value.data as unknown as Record<string, unknown>).future_key).toEqual({
      keep: true,
    });
    expect(query<HTMLInputElement>('[data-character-name]').value).toBe('Json Hero');

    // Export actions live only in the Library header overflow; Advanced has none.
    expect(document.body.querySelector('[data-character-export-bundle]')).toBeNull();
    expect(document.body.querySelector('[data-character-export-archive]')).toBeNull();
    expect(query('[data-character-tab="advanced"]').textContent).not.toContain('Export JSON bundle');

    clickButton('[data-footer-destructive-action]');
    await settle();
    harness.library.characters.delete.mockResolvedValueOnce(true);
    clickButton('[data-confirm-dialog-confirm]');
    await settle();
    expect(harness.library.characters.delete).toHaveBeenCalledWith('ch1', {
      expected_revision: 1,
    });
    expect(document.body.querySelector('[data-editor-missing]')?.textContent).toContain(
      'Character was deleted',
    );
    expect(document.body.querySelector('[data-editor-missing-deleted="true"]')).not.toBeNull();
    expect(document.body.querySelector('[data-editor-missing-retry]')).toBeNull();
    expect(useDraftsStore().get('character:ch1')).toBeUndefined();
    app.unmount();
  });

  it('keeps the delete confirm open with an inline error and leaves the draft/editor on failure', async () => {
    harness.library.characters.list.mockResolvedValueOnce([sheetFixture()]);
    const { app } = mountEditor(CharacterEditor, context());
    await settle();
    clickButton('[data-footer-destructive-action]');
    await settle();
    expect(query('[data-confirm-dialog-confirm]')).not.toBeNull();

    harness.library.characters.delete.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'character delete conflict',
    });
    clickButton('[data-confirm-dialog-confirm]');
    await settle();

    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    const inlineError = document.body.querySelector('[role="dialog"] [role="alert"]');
    expect(inlineError?.textContent).toContain('character delete conflict');
    expect(document.body.querySelector('[data-editor-missing-deleted="true"]')).toBeNull();
    expect(query('[data-character-editor]').getAttribute('data-character-id')).toBe('ch1');
    expect(draftOf()).toBeDefined();

    clickButton('[data-confirm-dialog-cancel]');
    await settle();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(draftOf()).toBeDefined();
    app.unmount();
  });

  it('handles 409 reload/overwrite conflicts, duplicate names, and edits during save', async () => {
    harness.library.characters.list.mockResolvedValueOnce([sheetFixture()]);
    const { app } = mountEditor(CharacterEditor, context());
    await settle();

    setInput('[data-character-name]', 'Local Hero');
    await settle();
    harness.library.characters.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'character revision conflict',
      current: sheetFixture({
        name: '20260101_Server Hero',
        display_name: 'Server Hero',
        revision: 3,
      }),
    });
    clickOuterFooter('[data-footer-save]');
    await settle();
    expect(query('[data-footer-conflict]').textContent).toContain('character revision conflict');
    clickButton('[data-footer-reload]');
    await settle();
    expect(draftOf()).toMatchObject({ revision: 3, value: { name: 'Server Hero' } });
    expect(query<HTMLInputElement>('[data-character-name]').value).toBe('Server Hero');

    setInput('[data-character-name]', 'Overwrite Hero');
    await settle();
    harness.library.characters.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'character revision conflict',
      current: sheetFixture({
        name: '20260101_Other',
        display_name: 'Other',
        revision: 5,
      }),
    });
    clickOuterFooter('[data-footer-save]');
    await settle();
    expect(query('[data-footer-conflict]').textContent).toContain('character revision conflict');
    harness.library.characters.update.mockResolvedValueOnce(
      sheetFixture({ name: '20260101_Overwrite Hero', display_name: 'Overwrite Hero', revision: 6 }),
    );
    clickButton('[data-footer-overwrite]');
    await settle();
    const calls = harness.library.characters.update.mock.calls;
    expect(calls[calls.length - 1]![1]).toMatchObject({
      expected_revision: 5,
      name: 'Overwrite Hero',
    });
    expect(draftOf()?.revision).toBe(6);

    // Foreign duplicate-name conflict -> inline field error, no Reload/Overwrite.
    setInput('[data-character-name]', 'Taken');
    await settle();
    harness.library.characters.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'character "20260101_Taken" already exists',
      current: sheetFixture({ id: 'ch2', name: '20260101_Taken', display_name: 'Taken' }),
    });
    clickOuterFooter('[data-footer-save]');
    await settle();
    expect(query('[data-character-field-error="name"]').textContent).toContain('already exists');
    expect(document.body.querySelector('[data-footer-conflict]')).toBeNull();

    // Edit during in-flight save stays dirty.
    let resolveUpdate!: (value: Sheet) => void;
    const pending = new Promise<Sheet>((resolve) => {
      resolveUpdate = resolve;
    });
    harness.library.characters.update.mockReturnValueOnce(pending);
    setInput('[data-character-name]', 'First');
    await settle();
    clickOuterFooter('[data-footer-save]');
    await nextTick();
    expect(draftOf()?.saving).toBe(true);
    setInput('[data-character-name]', 'Second');
    await settle();
    resolveUpdate(
      sheetFixture({ name: '20260101_First', display_name: 'First', revision: 7 }),
    );
    await settle();
    expect(draftOf()).toMatchObject({
      revision: 7,
      baseline: { name: 'First' },
      value: { name: 'Second' },
      saving: false,
    });
    expect(useDraftsStore().isDirty('character:ch1')).toBe(true);
    app.unmount();
  });

  it('launches guided generation from the single header action for the selected character', async () => {
    harness.library.characters.list.mockResolvedValueOnce([sheetFixture()]);
    const { app } = mountEditor(CharacterEditor, context());
    await settle();

    expect(queryAll('[data-character-guided]').length).toBe(1);
    const button = query<HTMLButtonElement>('[data-character-guided]');
    expect(button.textContent).toContain('Guided');
    expect(button.getAttribute('aria-label')).toContain('Guided');
    expect(button.disabled).toBe(false);
    button.click();
    await settle();
    expect(guidedMock.openGuidedForHost).toHaveBeenCalledTimes(1);
    expect(guidedMock.openGuidedForHost).toHaveBeenCalledWith({
      hostKind: 'character',
      hostId: 'ch1',
    });

    setInput('[data-character-name]', 'Dirty Hero');
    await settle();
    expect(useDraftsStore().isDirty('character:ch1')).toBe(true);
    const dirtyButton = query<HTMLButtonElement>('[data-character-guided]');
    expect(dirtyButton.disabled).toBe(false);
    dirtyButton.click();
    await settle();
    expect(guidedMock.openGuidedForHost).toHaveBeenCalledTimes(2);

    let resolveUpdate!: (value: Sheet) => void;
    const pending = new Promise<Sheet>((resolve) => {
      resolveUpdate = resolve;
    });
    harness.library.characters.update.mockReturnValueOnce(pending);
    clickOuterFooter('[data-footer-save]');
    await nextTick();
    const savingButton = query<HTMLButtonElement>('[data-character-guided]');
    expect(savingButton.disabled).toBe(true);
    expect(query('[data-character-guided-reason]').textContent).toContain(
      'Wait for the current save to finish',
    );
    savingButton.click();
    await settle();
    expect(guidedMock.openGuidedForHost).toHaveBeenCalledTimes(2);
    resolveUpdate(
      sheetFixture({ revision: 2, display_name: 'Dirty Hero', name: '20260101_Dirty Hero' }),
    );
    await settle();
    expect(query<HTMLButtonElement>('[data-character-guided]').disabled).toBe(false);
    expect(document.body.querySelector('[data-character-guided-reason]')).toBeNull();
    app.unmount();
  });

  it('shows a clear missing state with Retry (load failure) and no Retry after delete', async () => {
    harness.library.characters.list.mockResolvedValueOnce([]);
    const { app } = mountEditor(CharacterEditor, context());
    await settle();
    expect(query('[data-editor-missing]').textContent).toContain('was not found');
    expect(query('[data-editor-missing-deleted="false"]')).not.toBeNull();
    expect(query('[data-editor-missing-retry]')).not.toBeNull();
    app.unmount();
  });
});
