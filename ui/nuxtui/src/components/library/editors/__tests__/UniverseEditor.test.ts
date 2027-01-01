// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount } from '@vue/test-utils';
import type { Card } from '@/contracts/wire.generated';

const guidedMock = vi.hoisted(() => ({
  store: { landed: null as unknown },
  openGuidedForHost: vi.fn(async (_binding: { hostKind: string; hostId: string }) => {}),
}));

vi.mock('@/sync', async () => (await import('../../__tests__/sync-harness')).createSyncModule());
vi.mock('@/stores', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/stores')>();
  const { reactive } = await import('vue');
  const store = reactive({ landed: null, openGuidedForHost: guidedMock.openGuidedForHost });
  guidedMock.store = store;
  return { ...actual, useGuidedStore: () => store };
});
vi.mock('@/components/panels/EntryEditor.vue', async () => ({
  default: (await import('./entry-editor-stub')).EntryEditorStub,
}));

import ScopeField from '../ScopeField.vue';
import UniverseEditor from '../UniverseEditor.vue';
import {
  clickButton,
  clickOuterFooter,
  clickTab,
  mountEditor,
  pressKey,
  query,
  queryAll,
  queryOuterFooter,
  setInput,
  settle,
} from './editor-test-utils';
import { emitRecords, harness, resetSyncHarness } from '../../__tests__/sync-harness';
import { useDraftsStore } from '@/stores';
import type { DraftState } from '@/stores';
import type { UniverseDraftValue } from '../editor-helpers';

enableAutoUnmount(afterEach);

function cardFixture(overrides: Partial<Card> = {}): Card {
  return {
    id: 'u1',
    name: '20260101_Alpha World',
    display_name: 'Alpha World',
    created_date: '2026-01-01',
    created_by: 'admin',
    version: '1.0',
    tags: ['tavern'],
    data: {
      note: 'World note',
      example: 'Example',
      instructions: [
        { name: 'Core', instructions: 'Be consistent', default_toggle: true, required: true, scope: ['user'] },
      ],
      post_instructions: [{ name: 'Wrap', instructions: 'Wrap up' }],
      scenarios: [{ name: 'Tavern', instruction: 'At the tavern', greetings: ['Hello there'] }],
      characters: [
        {
          key: 'mara',
          name: 'Mara',
          data: { description: { description: 'Mara desc' }, notes: { description: 'Mara notes' } },
        },
      ],
      lorebook: [{ key: 'entry', position: 0, spec: { description: 'Lore text' } }],
    },
    fingerprint: 'fp-u1',
    created_at: 1,
    updated_at: 1,
    revision: 1,
    ...overrides,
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

function context(entityId = 'u1') {
  return { surfaceId: 'library.editor', entityKind: 'universe', entityId };
}

function draftOf(id = 'u1'): DraftState<UniverseDraftValue> | undefined {
  return useDraftsStore().get<UniverseDraftValue>(`universe:${id}`);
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

describe('UniverseEditor', () => {
  it('loads the draft value from display_name and saves the strict body from all tabs', async () => {
    const source = cardFixture();
    harness.library.universes.list.mockResolvedValueOnce([source]);
    const echo = cardFixture({
      name: '20240506_New Name',
      display_name: 'New Name',
      created_date: '2024-05-06',
      tags: ['one', 'two'],
      revision: 2,
    });
    harness.library.universes.update.mockResolvedValueOnce(echo);
    const { app } = mountEditor(UniverseEditor, context());
    await settle();

    expect(query('[data-universe-editor]').getAttribute('data-universe-id')).toBe('u1');
    expect(query<HTMLInputElement>('[data-universe-name]').value).toBe('Alpha World');
    expect(draftOf()).toMatchObject({
      value: {
        name: 'Alpha World',
        created_by: 'admin',
        created_date: '2026-01-01',
        version: '1.0',
        tags: ['tavern'],
        data: {
          instructions: [{ name: 'Core', instructions: 'Be consistent' }],
          lorebook: [{ key: 'entry', position: 0, spec: { description: 'Lore text' } }],
        },
      },
      revision: 1,
    });
    expect(draftOf()?.value).not.toHaveProperty('display_name');
    expect(draftOf()?.value).not.toHaveProperty('id');

    setInput('[data-universe-name]', 'New Name');
    setInput('[data-universe-created-date]', '2024-05-06');
    setInput('[data-universe-tags]', 'one, two\none');
    await settle();

    // One draft spans tabs: switch to Scenarios, edit a scenario, then Save.
    await clickTab('Scenarios');
    setInput('[data-universe-scenario-name="0"]', 'Tavern Renamed');
    await settle();
    // Overview is v-show hidden but still mounted and preserved.
    expect(query('[data-universe-tab="overview"]').style.display).toBe('none');
    expect(query<HTMLInputElement>('[data-universe-name]').value).toBe('New Name');

    clickOuterFooter('[data-footer-save]');
    await settle();

    const expectedData = {
      ...source.data,
      scenarios: [{ name: 'Tavern Renamed', instruction: 'At the tavern', greetings: ['Hello there'] }],
    };
    expect(harness.library.universes.update).toHaveBeenCalledTimes(1);
    expect(harness.library.universes.update).toHaveBeenCalledWith('u1', {
      expected_revision: 1,
      name: 'New Name',
      created_by: 'admin',
      created_date: '2024-05-06',
      version: '1.0',
      tags: ['one', 'two'],
      data: expectedData,
      // Beside the card, so the chats of the scenario follow.
      renamed_scenarios: { Tavern: 'Tavern Renamed' },
    });
    const sent = harness.library.universes.update.mock.calls[0]![1] as { name: string };
    expect(sent.name).toBe('New Name');
    expect(sent.name).not.toContain('_');
    expect(draftOf()).toMatchObject({
      revision: 2,
      baseline: { name: 'New Name', created_date: '2024-05-06', tags: ['one', 'two'] },
      value: { name: 'New Name', created_date: '2024-05-06', tags: ['one', 'two'] },
    });
    expect(useDraftsStore().isDirty('universe:u1')).toBe(false);
    app.unmount();
  });

  it('edits instruction sets, scenarios/greetings, characters, and embedded lorebook EntryEditor values in the draft', async () => {
    harness.library.universes.list.mockResolvedValueOnce([cardFixture()]);
    const { app } = mountEditor(UniverseEditor, context());
    await settle();

    // Instructions: add, edit, reorder, scope toggle.
    await clickTab('Instructions');
    clickButton('[data-universe-instruction-add="instructions"]');
    await settle();
    expect(queryAll('[data-universe-instruction-section="instructions"] [data-universe-instruction-row]').length).toBe(2);
    // New sets are sent by default (the server omits sets with both flags off).
    expect(queryAll('[data-universe-instruction-off="instructions:1"]')).toHaveLength(0);
    expect(draftOf()!.value.data.instructions![1]!.default_toggle).toBe(true);
    setInput('[data-universe-instruction-text="instructions:1"]', 'Keep going');
    await settle();
    pressKey('[data-universe-instruction-row="instructions:1"] [data-drag-grip]', 'ArrowUp');
    await settle();
    expect(draftOf()!.value.data.instructions![0]!).toMatchObject({
      name: 'Instruction',
      instructions: 'Keep going',
    });
    const scope = app.findAllComponents(ScopeField)[0]!;
    scope.vm.$emit('update', ['party', 'free-form']);
    await settle();
    expect(draftOf()!.value.data.instructions![0]!.scope).toEqual(['party', 'free-form']);

    // Scenarios: add scenario, edit fields, add/reorder greetings.
    await clickTab('Scenarios');
    clickButton('[data-universe-scenario-add]');
    await settle();
    setInput('[data-universe-scenario-name="1"]', 'Beach');
    await settle();
    clickButton('[data-universe-greeting-add="1"]');
    await settle();
    setInput('[data-universe-greeting="1:0"]', 'Hello beach');
    await settle();
    clickButton('[data-universe-greeting-add="1"]');
    await settle();
    setInput('[data-universe-greeting="1:1"]', 'Second greeting');
    await settle();
    pressKey('[data-universe-greeting-row="1:1"] [data-drag-grip]', 'ArrowUp');
    await settle();
    expect(draftOf()!.value.data.scenarios![1]!).toMatchObject({
      name: 'Beach',
      greetings: ['Second greeting', 'Hello beach'],
    });
    setInput('[data-universe-scenario-image-style="1"]', 'painterly');
    await settle();
    expect(draftOf()!.value.data.scenarios![1]!.image_style).toBe('painterly');
    setInput('[data-universe-scenario-cover="1"] input', 'beach-1');
    await settle();
    expect(draftOf()!.value.data.scenarios![1]!.cover).toBe('beach-1');

    // Characters: a new one has the form and the data of a library character.
    await clickTab('Characters');
    clickButton('[data-universe-character-add]');
    await settle();
    expect(queryAll('[data-universe-character-row]').length).toBe(2);
    const row = '[data-universe-character-row="1"]';
    expect(document.body.querySelector(`${row} [data-bundled-character-unsaved]`)).not.toBeNull();
    setInput(`${row} [data-character-name]`, 'Mara');
    await settle();
    expect(query('[data-footer-error]').textContent).toContain('a name of its own');
    setInput(`${row} [data-character-name]`, 'Newbie');
    setInput(`${row} [data-character-note]`, 'Deckhand');
    setInput(`${row} [data-character-personality]`, 'Eager');
    setInput(`${row} [data-character-tags]`, 'a\nb');
    await settle();
    clickButton(`${row} [data-embedded-lore-add="character-new-character"]`);
    await settle();
    const entryStub = query(`${row} [data-embedded-lore-row] [data-entry-editor-stub]`);
    entryStub.querySelector<HTMLButtonElement>('[data-stub-edit]')!.click();
    entryStub.querySelector<HTMLButtonElement>('[data-stub-save]')!.click();
    await settle();
    const added = draftOf()!.value.data.characters![1]!;
    expect(added).toMatchObject({
      key: 'new-character',
      name: 'Newbie',
      tags: ['a', 'b'],
      data: { note: 'Deckhand', personality: 'Eager', entries: [{ key: 'Entry', position: 0 }] },
    });
    expect(added).not.toHaveProperty('created_by');
    clickButton('[data-universe-character-duplicate="0"]');
    await settle();
    expect(draftOf()!.value.data.characters!.map((item) => [item.key, item.name])).toEqual([
      ['mara', 'Mara'],
      ['mara-copy', 'Mara copy'],
      ['new-character', 'Newbie'],
    ]);
    expect(queryAll('[data-bundled-character="mara"] [data-bundled-character-pictures]')).toHaveLength(1);
    query('[data-universe-characters-default]').click();
    await settle();
    expect(draftOf()!.value.data.characters_default_on).toBe(true);

    // Lorebook tab: add entry, save through EntryEditor stub; position preserved.
    await clickTab('Lorebook');
    clickButton('[data-embedded-lore-add="universe"]');
    await settle();
    expect(draftOf()?.value.data.lorebook).toHaveLength(2);
    expect(draftOf()!.value.data.lorebook![1]!).toMatchObject({ key: 'Entry 2', position: 1 });
    const loreStubs = queryAll('[data-universe-tab="lorebook"] [data-entry-editor-stub]');
    expect(loreStubs.length).toBe(2);
    expect(loreStubs[1]!.getAttribute('data-stub-variant')).toBe('lorebook');
    loreStubs[1]!.querySelector<HTMLButtonElement>('[data-stub-edit]')!.click();
    loreStubs[1]!.querySelector<HTMLButtonElement>('[data-stub-save]')!.click();
    await settle();
    expect((draftOf()!.value.data.lorebook![1]!.spec as { description?: string }).description).toBe('New entry!');
    app.unmount();
  });

  it('returns to the selected tab when the entity is reopened', async () => {
    harness.library.universes.list.mockResolvedValue([cardFixture({ id: 'u-tab' })]);
    const first = mountEditor(UniverseEditor, context('u-tab'));
    await settle();
    await clickTab('Gallery');
    first.app.unmount();
    mountEditor(UniverseEditor, context('u-tab'));
    await settle();
    expect(query('[data-universe-tab="gallery"]').style.display).not.toBe('none');
    // Tabs nobody opened yet cost nothing.
    expect(queryAll('[data-universe-tab]')).toHaveLength(1);
  });

  it('builds a tab when it is first opened and keeps it with what was typed', async () => {
    harness.library.universes.list.mockResolvedValueOnce([cardFixture({ id: 'u-lazy' })]);
    const { app } = mountEditor(UniverseEditor, context('u-lazy'));
    await settle();
    expect(queryAll('[data-universe-tab]').map((tab) => tab.dataset.universeTab)).toEqual(['overview']);
    expect(harness.media.list).not.toHaveBeenCalled();

    const name = query<HTMLInputElement>('[data-universe-name]');
    setInput('[data-universe-name]', 'Half typed');
    await clickTab('Gallery');
    // Its pictures and its tracks.
    expect(harness.media.list.mock.calls).toEqual([['universes', 'u-lazy'], ['tracks', 'u-lazy']]);
    expect(query('[data-universe-tab="overview"]').style.display).toBe('none');
    await clickTab('Overview');
    expect(query('[data-universe-name]')).toBe(name);
    expect(name.value).toBe('Half typed');
    app.unmount();
  });

  it('names an invalid closed tab in the footer without building it', async () => {
    const source = cardFixture({ id: 'u-rules' });
    source.data!.regex = { response: [{ name: 'Broken', pattern: '(', replacement: '', targets: ['response'] }] };
    harness.library.universes.list.mockResolvedValueOnce([source]);
    const { app } = mountEditor(UniverseEditor, context('u-rules'));
    await settle();
    expect(queryAll('[data-universe-tab="regex"]')).toHaveLength(0);
    expect(queryOuterFooter<HTMLButtonElement>('[data-footer-save]').disabled).toBe(true);
    app.unmount();
  });

  it('marks instruction sets with both flags off as not sent', async () => {
    const source = cardFixture();
    source.data!.instructions = [
      { name: 'Off', instructions: 'a' },
      { name: 'Required', instructions: 'b', required: true },
    ];
    harness.library.universes.list.mockResolvedValueOnce([source]);
    mountEditor(UniverseEditor, context());
    await settle();
    await clickTab('Instructions');
    expect(query('[data-universe-instruction-off="instructions:0"]').textContent).toContain(
      'Off: not sent',
    );
    expect(queryAll('[data-universe-instruction-off="instructions:1"]')).toHaveLength(0);
  });

  it('Advanced JSON validates inline, applies to the draft preserving unknown data, and deletes with CAS', async () => {
    harness.library.universes.list.mockResolvedValueOnce([cardFixture()]);
    const { app } = mountEditor(UniverseEditor, context());
    await settle();
    await clickTab('Advanced');

    setInput('[data-universe-json]', '{ not json');
    await settle();
    expect(query('[data-universe-json-errors]').textContent).toContain('Invalid JSON');
    expect(queryOuterFooter<HTMLButtonElement>('[data-footer-save]').disabled).toBe(true);

    const changed = {
      ...draftOf()!.value,
      name: 'Json Name',
      data: { note: 'json note', unknown_future: { a: 1 } },
    };
    setInput('[data-universe-json]', JSON.stringify(changed));
    await settle();
    expect(document.body.querySelector('[data-universe-json-errors]')).toBeNull();
    expect(draftOf()?.value.name).toBe('Json Name');
    expect(draftOf()?.value.data.unknown_future).toEqual({ a: 1 });
    await clickTab('Overview');
    expect(query<HTMLInputElement>('[data-universe-name]').value).toBe('Json Name');
    expect(queryOuterFooter<HTMLButtonElement>('[data-footer-save]').disabled).toBe(false);

    // Export actions live only in the Library header overflow; Advanced has none.
    expect(document.body.querySelector('[data-universe-export-bundle]')).toBeNull();
    expect(document.body.querySelector('[data-universe-export-archive]')).toBeNull();
    expect(query('[data-universe-tab="advanced"]').textContent).not.toContain('Export JSON bundle');

    // Delete with baseline revision CAS confirm; deleted state is not retryable.
    clickButton('[data-footer-destructive-action]');
    await settle();
    harness.library.universes.delete.mockResolvedValueOnce(true);
    clickButton('[data-confirm-dialog-confirm]');
    await settle();
    expect(harness.library.universes.delete).toHaveBeenCalledWith('u1', {
      expected_revision: 1,
    });
    expect(document.body.querySelector('[data-editor-missing]')?.textContent).toContain(
      'Universe was deleted',
    );
    expect(document.body.querySelector('[data-editor-missing-deleted="true"]')).not.toBeNull();
    expect(document.body.querySelector('[data-editor-missing-retry]')).toBeNull();
    expect(document.body.querySelector('[data-editor-missing]')?.textContent).toContain(
      'Choose another record',
    );
    expect(useDraftsStore().get('universe:u1')).toBeUndefined();
    app.unmount();
  });

  it('keeps the delete confirm open with an inline error on failure', async () => {
    harness.library.universes.list.mockResolvedValueOnce([cardFixture()]);
    const { app } = mountEditor(UniverseEditor, context());
    await settle();
    clickButton('[data-footer-destructive-action]');
    await settle();
    expect(query('[data-confirm-dialog-confirm]')).not.toBeNull();

    harness.library.universes.delete.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'universe delete conflict',
    });
    clickButton('[data-confirm-dialog-confirm]');
    await settle();

    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    const inlineError = document.body.querySelector('[role="dialog"] [role="alert"]');
    expect(inlineError?.textContent).toContain('universe delete conflict');
    expect(document.body.querySelector('[data-editor-missing-deleted="true"]')).toBeNull();
    expect(query('[data-universe-editor]').getAttribute('data-universe-id')).toBe('u1');
    expect(draftOf()).toBeDefined();

    clickButton('[data-confirm-dialog-cancel]');
    await settle();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    app.unmount();
  });

  it('honors Ctrl/Cmd+S save and Esc dirty guard through the shared shell keyboard contract', async () => {
    harness.library.universes.list.mockResolvedValueOnce([cardFixture()]);
    harness.library.universes.update.mockResolvedValueOnce(
      cardFixture({
        name: '20260101_Hot Name',
        display_name: 'Hot Name',
        revision: 2,
      }),
    );
    const { app } = mountEditor(UniverseEditor, context());
    await settle();
    await clickTab('Overview');
    const nameInput = query<HTMLInputElement>('[data-universe-name]');
    setInput('[data-universe-name]', 'Hot Name');
    await settle();

    const saveEvent = new KeyboardEvent('keydown', {
      key: 's',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    nameInput.dispatchEvent(saveEvent);
    await settle();
    expect(saveEvent.defaultPrevented).toBe(true);
    expect(harness.library.universes.update).toHaveBeenCalledTimes(1);
    expect(useDraftsStore().isDirty('universe:u1')).toBe(false);

    setInput('[data-universe-name]', 'Dirty Name');
    await settle();
    const escEvent = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    nameInput.dispatchEvent(escEvent);
    await settle();
    expect(escEvent.defaultPrevented).toBe(true);
    const drafts = useDraftsStore();
    expect(drafts.pendingGuard?.keys).toEqual(['universe:u1']);
    drafts.guardStay();
    await settle();
    expect(query<HTMLInputElement>('[data-universe-name]').value).toBe('Dirty Name');

    // Esc while clean is a no-op.
    clickButton('[data-footer-cancel]');
    await settle();
    drafts.guardDiscard();
    await settle();
    expect(drafts.pendingGuard).toBeNull();
    const cleanEsc = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    nameInput.dispatchEvent(cleanEsc);
    await settle();
    expect(cleanEsc.defaultPrevented).toBe(false);
    expect(drafts.pendingGuard).toBeNull();
    app.unmount();
  });

  it('maps 409 conflicts to footer Reload/Overwrite actions and edits during save stay dirty', async () => {
    harness.library.universes.list.mockResolvedValueOnce([cardFixture()]);
    const { app } = mountEditor(UniverseEditor, context());
    await settle();
    await clickTab('Overview');

    setInput('[data-universe-name]', 'Local Name');
    await settle();
    harness.library.universes.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'universe revision conflict',
      current: cardFixture({
        name: '20260101_Server Name',
        display_name: 'Server Name',
        revision: 3,
      }),
    });
    clickOuterFooter('[data-footer-save]');
    await settle();
    expect(query('[data-footer-conflict]').textContent).toContain('universe revision conflict');
    expect(query<HTMLButtonElement>('[data-footer-reload]').disabled).toBe(false);
    expect(query<HTMLButtonElement>('[data-footer-overwrite]').disabled).toBe(false);
    expect(useDraftsStore().get('universe:u1')?.conflict?.revision).toBe(3);

    // Reload adopts the conflict current into the draft.
    clickButton('[data-footer-reload]');
    await settle();
    expect(document.body.querySelector('[data-footer-conflict]')).toBeNull();
    expect(draftOf()).toMatchObject({
      revision: 3,
      value: { name: 'Server Name' },
      baseline: { name: 'Server Name' },
    });
    expect(query<HTMLInputElement>('[data-universe-name]').value).toBe('Server Name');
    expect(useDraftsStore().isDirty('universe:u1')).toBe(false);

    // Conflict again, then Overwrite resubmits using the conflict revision.
    setInput('[data-universe-name]', 'Overwrite Name');
    await settle();
    harness.library.universes.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'universe revision conflict',
      current: cardFixture({ name: '20260101_Other', display_name: 'Other', revision: 5 }),
    });
    clickOuterFooter('[data-footer-save]');
    await settle();
    harness.library.universes.update.mockResolvedValueOnce(
      cardFixture({
        name: '20260101_Overwrite Name',
        display_name: 'Overwrite Name',
        revision: 6,
      }),
    );
    clickButton('[data-footer-overwrite]');
    await settle();
    expect(harness.library.universes.update).toHaveBeenCalledTimes(3);
    expect(
      (harness.library.universes.update.mock.calls[2] as unknown[])[1],
    ).toMatchObject({ expected_revision: 5, name: 'Overwrite Name' });
    expect(draftOf()?.revision).toBe(6);

    // Edits while a save is in flight stay dirty against the server echo.
    const pending = deferred<Card>();
    harness.library.universes.update.mockReturnValueOnce(pending.promise);
    setInput('[data-universe-name]', 'First');
    await settle();
    clickOuterFooter('[data-footer-save]');
    await nextTick();
    expect(draftOf()?.saving).toBe(true);
    setInput('[data-universe-name]', 'Second');
    await settle();
    pending.resolve(
      cardFixture({
        name: '20260101_First',
        display_name: 'First',
        revision: 7,
      }),
    );
    await settle();
    expect(draftOf()).toMatchObject({
      revision: 7,
      baseline: { name: 'First' },
      value: { name: 'Second' },
      saving: false,
    });
    expect(useDraftsStore().isDirty('universe:u1')).toBe(true);
    expect(query<HTMLInputElement>('[data-universe-name]').value).toBe('Second');
    app.unmount();
  });

  it('maps foreign duplicate-name conflicts to the name field and holds/adopts mirror snapshots', async () => {
    harness.library.universes.list.mockResolvedValueOnce([cardFixture()]);
    const { app } = mountEditor(UniverseEditor, context());
    await settle();
    await clickTab('Overview');

    setInput('[data-universe-name]', 'Taken');
    await settle();
    harness.library.universes.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'universe "20260101_Taken" already exists',
      current: cardFixture({ id: 'u2', name: '20260101_Taken', display_name: 'Taken' }),
    });
    clickOuterFooter('[data-footer-save]');
    await settle();
    expect(document.body.querySelector('[data-footer-conflict]')).toBeNull();
    expect(query('[data-universe-field-error="name"]').textContent).toContain('already exists');
    expect(useDraftsStore().get('universe:u1')?.conflict).toBeNull();
    expect(useDraftsStore().get('universe:u1')?.error?.code).toBe('duplicate_name');

    // Editing clears the duplicate error.
    setInput('[data-universe-name]', 'Still Local');
    await settle();
    expect(useDraftsStore().get('universe:u1')?.error).toBeNull();

    // Dirty draft holds local value and marks stale on an external revision.
    emitRecords('universe', [
      { id: 'u1', data: cardFixture({ name: '20260101_External', display_name: 'External', revision: 2 }) },
    ]);
    await settle();
    expect(query('[data-editor-stale]').textContent).toContain('changed on the server');
    expect(query<HTMLInputElement>('[data-universe-name]').value).toBe('Still Local');
    expect(draftOf()?.revision).toBe(1);

    // Clean draft adopts an external snapshot.
    const app2 = mountEditor(UniverseEditor, context('u2'));
    await settle();
    emitRecords('universe', [
      { id: 'u2', data: cardFixture({ id: 'u2', name: '20260101_Taken', display_name: 'Taken', revision: 1 }) },
    ]);
    await settle();
    emitRecords('universe', [
      { id: 'u2', data: cardFixture({ id: 'u2', name: '20260101_Fresh', display_name: 'Fresh', revision: 3 }) },
    ]);
    await settle();
    expect(query<HTMLInputElement>('[data-universe-name]').value).toBe('Fresh');
    expect(draftOf('u2')).toMatchObject({ revision: 3, value: { name: 'Fresh' } });
    expect(useDraftsStore().isDirty('universe:u2')).toBe(false);
    app2.app.unmount();
    app.unmount();
  });

  it('edits the regex rules of the card and saves the rest of them as written', async () => {
    const hand = { find: 'a', targets: ['to_user_response'], command: '/x', older_than: null, unknown: { kept: true } };
    const off = { id: 'off', name: 'Off', find: '', enabled: false };
    const regex = { response: [hand, off], display: [{ id: 'd', find: 'b', targets: ['shown_reply'], note: 'n' }] };
    const card = cardFixture();
    harness.library.universes.list.mockResolvedValueOnce([{ ...card, data: { ...card.data, regex } }]);
    harness.library.universes.update.mockResolvedValueOnce(card);
    const { app } = mountEditor(UniverseEditor, context());
    await settle();
    await clickTab('Regex');
    expect(queryAll('[data-regex-row]')).toHaveLength(2);
    expect(draftOf()?.value.data.regex).toEqual(regex);

    // Closed, the section says how many rules there are.
    clickButton('[data-form-section="Regex rules"] [data-section-toggle]');
    await settle();
    expect(query('[data-form-section="Regex rules"] [data-section-summary]').textContent).toBe('3 rules, 1 off');
    clickButton('[data-form-section="Regex rules"] [data-section-toggle]');

    pressKey('[data-regex-row] [data-drag-grip]', 'ArrowDown');
    await settle();
    clickButton('[data-regex-add]');
    await settle();
    // The new rule opens and cannot be saved before it looks for something.
    expect(query('[data-footer-error]').textContent).toContain('Fix the regex rules');
    setInput('[data-regex-row-find]', 'c');
    await settle();
    clickOuterFooter('[data-footer-save]');
    await settle();
    const body = harness.library.universes.update.mock.calls[0]![1];
    expect(body.data.regex).toEqual({
      response: [off, hand, expect.objectContaining({ id: expect.stringMatching(/^rule-/), find: 'c' })],
      display: regex.display,
    });
    app.unmount();
  });

  it('edits what the card stores and saves the rest of it as written', async () => {
    const definition = {
      ext_uid: 'demo',
      unknown: { kept: true },
      namespaces: [{ name: 'people', fields: [{ name: 'hp', type: 'integer', max: 9 }], schema: { type: 'object' } }],
      displays: [{ name: 'people', data: 'people', layout: '<p>{{= entry }}</p>' }],
      init: { people: { Mira: { hp: 5 } } },
    };
    const card = cardFixture();
    harness.library.universes.list.mockResolvedValueOnce([{ ...card, data: { ...card.data, extensions: [definition] } }]);
    harness.library.universes.update.mockResolvedValueOnce(card);
    const { app } = mountEditor(UniverseEditor, context());
    await settle();
    await clickTab('Stored data');
    expect(queryAll('[data-storage-field-row]')).toHaveLength(1);
    expect(draftOf()?.value.data.extensions).toEqual([definition]);

    const name = query<HTMLInputElement>('input[data-storage-field-name], [data-storage-field-name] input');
    const finish = async (text: string) => {
      name.value = text;
      name.dispatchEvent(new Event('input', { bubbles: true }));
      name.dispatchEvent(new Event('blur'));
      await settle();
    };
    // A wrong name stays out of the card and says so.
    await finish('');
    expect(query('[data-commit-error]').textContent).toContain('A name is required');
    expect(draftOf()?.value.data.extensions).toEqual([definition]);
    await finish('health');
    clickOuterFooter('[data-footer-save]');
    await settle();
    expect(harness.library.universes.update.mock.calls[0]![1].data.extensions).toEqual([{
      ...definition,
      namespaces: [{ ...definition.namespaces[0], fields: [{ name: 'health', type: 'integer', max: 9 }] }],
      init: { people: { Mira: { health: 5 } } },
    }]);
    app.unmount();
  });

  it('starts a guided add from the list it adds to', async () => {
    harness.library.universes.list.mockResolvedValueOnce([cardFixture()]);
    const { app } = mountEditor(UniverseEditor, context());
    await settle();
    await clickTab('Scenarios');
    const added = (index: number) => guidedMock.openGuidedForHost.mock.calls[index];
    const host = { hostKind: 'universe', hostId: 'u1' };

    clickButton('[data-universe-scenario-guided]');
    expect(added(0)).toEqual([host, { kind: 'scenario', scenario: undefined }]);
    clickButton('[data-universe-greeting-guided]');
    expect(added(1)).toEqual([host, { kind: 'greeting', scenario: 'Tavern' }]);
    clickButton('[data-universe-greeting-rewrite="0:0"]');
    expect(added(2)).toEqual([host, { kind: 'greeting', scenario: 'Tavern', greeting: 0 }]);
    await clickTab('Characters');
    clickButton('[data-universe-character-guided]');
    expect(added(3)).toEqual([host, { kind: 'character', scenario: undefined }]);
    app.unmount();
  });

  it('opens what guided add brought, and only that', async () => {
    const card = cardFixture();
    card.data.scenarios = [
      { name: 'Tavern', greetings: ['A', 'B'] },
      { name: 'Road', greetings: ['C', 'D'] },
    ];
    harness.library.universes.list.mockResolvedValueOnce([card]);
    const { app } = mountEditor(UniverseEditor, context());
    await settle();
    await clickTab('Scenarios');
    const open = (hook: string): string | null => query(`[data-universe-${hook}]`).getAttribute('data-open');
    expect(open('scenario-row="1"')).toBe('false');

    guidedMock.store.landed = {
      host: { hostKind: 'universe', hostId: 'u1' },
      open: ['scenarios/1', 'scenarios/1/greetings/1'],
      scrollTo: 'scenarios/1/greetings/1',
    };
    await settle();
    expect(open('scenario-row="1"')).toBe('true');
    expect(open('greeting-row="1:1"')).toBe('true');
    expect(open('scenario-row="0"')).toBe('false');
    expect(open('greeting-row="1:0"')).toBe('false');
    expect(guidedMock.store.landed).toBeNull();
    app.unmount();
  });

  it('shows explicit missing/error load states with Retry and guards Cancel through drafts.requestLeave', async () => {
    harness.library.universes.list
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([cardFixture()]);
    const { app } = mountEditor(UniverseEditor, context());
    await settle();
    expect(query('[data-editor-missing]').textContent).toContain('was not found');
    clickButton('[data-editor-missing-retry]');
    await settle();
    expect(query('[data-universe-editor]')).not.toBeNull();
    await clickTab('Overview');

    // Dirty cancel opens the shared leave guard; Stay keeps the edit.
    setInput('[data-universe-name]', 'Dirty Name');
    await settle();
    clickButton('[data-footer-cancel]');
    await settle();
    const drafts = useDraftsStore();
    expect(drafts.pendingGuard?.keys).toEqual(['universe:u1']);
    drafts.guardStay();
    await settle();
    expect(query<HTMLInputElement>('[data-universe-name]').value).toBe('Dirty Name');

    // Discard resolves the guard and resets the editor to the clean baseline.
    clickButton('[data-footer-cancel]');
    await settle();
    drafts.guardDiscard();
    await settle();
    expect(drafts.pendingGuard).toBeNull();
    expect(query<HTMLInputElement>('[data-universe-name]').value).toBe('Alpha World');
    expect(drafts.drafts['universe:u1']).toBeDefined();
    expect(drafts.isDirty('universe:u1')).toBe(false);
    app.unmount();
  });
});
