// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { FileUpload, Select } from 'openvue';
import type {
  SillyTavernImportResponse,
  SillyTavernPreviewResponse,
} from '@/contracts/wire.generated';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

const h = vi.hoisted(() => ({
  collections: null as any,
}));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const collections = reactive({
    libraryError: null as { message: string; code?: string } | null,
    workspace: vi.fn(() => ({ loaded: true })),
    refresh: vi.fn(async () => []),
    clearLibraryError: vi.fn(() => {
      collections.libraryError = null;
    }),
    previewSillyTavern: vi.fn(),
    importSillyTavern: vi.fn(),
  });
  h.collections = collections;
  return { useCollectionsStore: () => collections };
});

import SillyTavernImportDialog from '../SillyTavernImportDialog.vue';

const DialogStub = {
  name: 'DialogStub',
  inheritAttrs: false,
  props: ['visible', 'header'],
  emits: ['update:visible'],
  template:
    '<div v-if="visible" class="dialog-stub"><h2>{{ header }}</h2><slot /><slot name="footer" /></div>',
};

function makePreview(overrides: Partial<SillyTavernPreviewResponse> = {}): SillyTavernPreviewResponse {
  return {
    source: { format: 'png', spec: 'v2', kind: 'character_card' },
    display_name: 'Mira',
    canonical_name: '7L7_Mira',
    universe: {
      name: '7L7_Mira',
      version: '1.2',
      created_by: 'Alice',
      tags: ['scout'],
      data: {
        instructions: [{ name: 'character', instructions: 'A steady scout.' }],
        post_instructions: [{ name: 'post_history', instructions: 'Keep replies short.' }],
        scenarios: [{ name: 'default', greetings: ['Hello there.'] }],
        lorebook: [{ key: 'Sword', position: 0, spec: { description: 'Sword lore' } }],
        note: 'Card note.',
        example: '<START> example',
      },
    },
    lorebook: {
      name: '7L7_Mira Lore',
      version: '1.0',
      entries: [{ key: 'Camp', position: 0, spec: { description: 'Camp lore' } }],
    },
    existing: [
      { kind: 'universe', id: 'u1', name: '7L7_Mira', revision: 2, action: 'overwritten' },
    ],
    warnings: ['ignored lore entry field "position"'],
    unresolved: [],
    ...overrides,
  };
}

function makeImport(overrides: Partial<SillyTavernImportResponse> = {}): SillyTavernImportResponse {
  return {
    tally: { added: 2, updated: 0, overwritten: 0, renamed: 0, skipped: 0, duplicate: 0 },
    results: [
      { index: 0, action: 'added', name: '7L7_Mira', id: 'u9' },
      { index: 1, action: 'added', name: '7L7_Mira Lore', id: 'lb9' },
    ],
    warnings: ['kept warning'],
    unresolved: [],
    ...overrides,
  };
}

function makeFile(name: string, type: string, bytes: number[] = [1, 2, 3]): File {
  const data = new Uint8Array(bytes);
  return {
    name,
    type,
    size: data.length,
    arrayBuffer: vi.fn(async () => data.buffer.slice(0)),
  } as unknown as File;
}

function mountDialog() {
  return mount(SillyTavernImportDialog, {
    props: { visible: true, title: 'Import SillyTavern' },
    attachTo: document.body,
    global: {
      plugins: [openVueTestPlugin],
      stubs: { Dialog: DialogStub },
    },
  });
}

function buttonByText(wrapper: ReturnType<typeof mountDialog>, text: string) {
  const matches = wrapper.findAll('button').filter((button) => button.text().trim() === text);
  expect(matches.length).toBeGreaterThan(0);
  return matches[matches.length - 1]!;
}

async function selectFile(wrapper: ReturnType<typeof mountDialog>, file: File): Promise<void> {
  const upload = wrapper.findComponent(FileUpload);
  upload.vm.$emit('select', { files: [file] });
  await nextTick();
}

async function emitSelectValue(
  wrapper: ReturnType<typeof mountDialog>,
  index: number,
  value: string,
): Promise<void> {
  const selects = wrapper.findAllComponents(Select);
  expect(selects.length).toBeGreaterThan(index);
  selects[index]!.vm.$emit('update:modelValue', value);
  await nextTick();
}

enableAutoUnmount(afterEach);

beforeEach(() => {
  vi.clearAllMocks();
  h.collections.libraryError = null;
  h.collections.workspace.mockImplementation(() => ({ loaded: true }));
  h.collections.refresh.mockImplementation(async () => []);
  h.collections.clearLibraryError.mockImplementation(() => {
    h.collections.libraryError = null;
  });
  h.collections.previewSillyTavern.mockReset();
  h.collections.importSillyTavern.mockReset();
});

describe('SillyTavernImportDialog', () => {
  it('disables preview and import until a supported file is selected', async () => {
    const wrapper = mountDialog();
    await nextTick();
    expect(wrapper.findComponent(FileUpload).exists()).toBe(true);
    expect(wrapper.findComponent(FileUpload).props('auto')).toBe(false);
    expect(wrapper.findComponent(FileUpload).props('mode')).toBe('basic');
    expect(buttonByText(wrapper, 'Preview').attributes('disabled')).toBeDefined();
    expect(buttonByText(wrapper, 'Confirm Import').attributes('disabled')).toBeDefined();

    await selectFile(wrapper, makeFile('notes.txt', 'text/plain'));
    expect(wrapper.find('[role="alert"]').text()).toContain('png or .json');
    expect(buttonByText(wrapper, 'Preview').attributes('disabled')).toBeDefined();

    await selectFile(wrapper, makeFile('card.png', 'image/png'));
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    expect(buttonByText(wrapper, 'Preview').attributes('disabled')).toBeUndefined();
    expect(buttonByText(wrapper, 'Confirm Import').attributes('disabled')).toBeDefined();
  });

  it('previews read-only review details and imports with refresh and result display', async () => {
    h.collections.previewSillyTavern.mockResolvedValue(makePreview());
    h.collections.importSillyTavern.mockResolvedValue(makeImport());
    const wrapper = mountDialog();
    await nextTick();

    await selectFile(wrapper, makeFile('card.png', 'image/png'));
    await emitSelectValue(wrapper, 1, 'user');
    await buttonByText(wrapper, 'Preview').trigger('click');
    await flushPromises();
    await nextTick();

    expect(h.collections.previewSillyTavern).toHaveBeenCalledWith(
      expect.any(ArrayBuffer),
      'image/png',
      { mode: 'skip', lorebook: 'user' },
    );
    const text = wrapper.text();
    expect(text).toContain('PNG character card (v2)');
    expect(text).toContain('Mira');
    expect(text).toContain('7L7_Mira');
    expect(text).toContain('Instruction sets: 1');
    expect(text).toContain('Post instructions: 1');
    expect(text).toContain('Scenarios: 1');
    expect(text).toContain('Greetings: 1');
    expect(text).toContain('Embedded lore entries: 1');
    expect(text).toContain('User lorebook entries: 1');
    expect(text).toContain('Card note.');
    expect(text).toContain('<START> example');
    expect(text).toContain('ignored lore entry field "position"');
    expect(text).toContain('Existing items');
    expect(text).toContain('Universe');
    expect(text).toContain('Overwritten');
    expect(text).toContain('Revision 2');
    expect(buttonByText(wrapper, 'Confirm Import').attributes('disabled')).toBeUndefined();

    await buttonByText(wrapper, 'Confirm Import').trigger('click');
    await flushPromises();
    await nextTick();

    expect(h.collections.importSillyTavern).toHaveBeenCalledWith(
      expect.any(ArrayBuffer),
      'image/png',
      { mode: 'skip', lorebook: 'user' },
    );
    const resultText = wrapper.text();
    expect(resultText).toContain('Import result: Total 2: added 2');
    expect(resultText).toContain('7L7_Mira');
    expect(resultText).toContain('7L7_Mira Lore');
    expect(resultText).toContain('kept warning');
    expect(h.collections.refresh).toHaveBeenCalledWith('universes');
    expect(h.collections.refresh).toHaveBeenCalledWith('lorebooks');
    expect(buttonByText(wrapper, 'Confirm Import').attributes('disabled')).toBeDefined();

    await buttonByText(wrapper, 'Preview').trigger('click');
    await flushPromises();
    await nextTick();
    expect(buttonByText(wrapper, 'Confirm Import').attributes('disabled')).toBeUndefined();
  });

  it('invalidates the preview when mode or lorebook target changes', async () => {
    h.collections.previewSillyTavern.mockResolvedValue(makePreview());
    const wrapper = mountDialog();
    await nextTick();
    await selectFile(wrapper, makeFile('card.png', 'image/png'));

    await buttonByText(wrapper, 'Preview').trigger('click');
    await flushPromises();
    await nextTick();
    expect(wrapper.text()).toContain('Existing items');

    await emitSelectValue(wrapper, 0, 'copy');
    expect(wrapper.text()).not.toContain('Existing items');
    expect(buttonByText(wrapper, 'Confirm Import').attributes('disabled')).toBeDefined();
    expect(buttonByText(wrapper, 'Preview').attributes('disabled')).toBeUndefined();

    await buttonByText(wrapper, 'Preview').trigger('click');
    await flushPromises();
    await nextTick();
    expect(h.collections.previewSillyTavern).toHaveBeenLastCalledWith(
      expect.any(ArrayBuffer),
      'image/png',
      { mode: 'copy', lorebook: 'embedded' },
    );
    expect(wrapper.text()).toContain('Existing items');

    await emitSelectValue(wrapper, 1, 'none');
    expect(wrapper.text()).not.toContain('Existing items');
    await buttonByText(wrapper, 'Preview').trigger('click');
    await flushPromises();
    await nextTick();
    expect(h.collections.previewSillyTavern).toHaveBeenLastCalledWith(
      expect.any(ArrayBuffer),
      'image/png',
      { mode: 'copy', lorebook: 'none' },
    );

    await selectFile(wrapper, makeFile('other.json', 'application/json'));
    expect(wrapper.text()).not.toContain('Existing items');
    expect(buttonByText(wrapper, 'Confirm Import').attributes('disabled')).toBeDefined();
  });

  it('locks world-info previews to a user lorebook and refreshes only lorebooks', async () => {
    h.collections.previewSillyTavern.mockResolvedValue(
      makePreview({
        source: { format: 'json', spec: 'world_info', kind: 'world_info' },
        display_name: 'WInfo',
        canonical_name: '7L7_WInfo',
        universe: null,
        lorebook: {
          name: '7L7_WInfo',
          version: '1.0',
          entries: [{ key: 'Gate', position: 0, spec: { description: 'Gate lore' } }],
        },
        existing: [],
        warnings: [],
      }),
    );
    h.collections.importSillyTavern.mockResolvedValue(
      makeImport({
        tally: { added: 1, updated: 0, overwritten: 0, renamed: 0, skipped: 0, duplicate: 0 },
        results: [{ index: 0, action: 'added', name: '7L7_WInfo', id: 'lb9' }],
        warnings: [],
      }),
    );
    const wrapper = mountDialog();
    await nextTick();
    await selectFile(wrapper, makeFile('world.json', 'application/json'));
    await buttonByText(wrapper, 'Preview').trigger('click');
    await flushPromises();
    await nextTick();

    const selects = wrapper.findAllComponents(Select);
    expect(selects[1]!.props('disabled')).toBe(true);
    expect(wrapper.text()).toContain('World-info files always import as a user lorebook.');
    expect(wrapper.text()).toContain('User lorebook entries: 1');
    expect(wrapper.text()).toContain('No existing name collisions.');

    await buttonByText(wrapper, 'Confirm Import').trigger('click');
    await flushPromises();
    await nextTick();
    expect(h.collections.importSillyTavern).toHaveBeenCalledWith(
      expect.any(ArrayBuffer),
      'application/json',
      { mode: 'skip', lorebook: 'user' },
    );
    expect(h.collections.refresh).toHaveBeenCalledWith('lorebooks');
    expect(h.collections.refresh).not.toHaveBeenCalledWith('universes');
  });

  it('shows preview and import errors inline with retry actions', async () => {
    h.collections.previewSillyTavern.mockImplementation(async () => {
      h.collections.libraryError = { message: 'Invalid PNG', code: 'validation' };
      return null;
    });
    const wrapper = mountDialog();
    await nextTick();
    await selectFile(wrapper, makeFile('broken.png', 'image/png'));
    await buttonByText(wrapper, 'Preview').trigger('click');
    await flushPromises();
    await nextTick();

    expect(wrapper.find('[role="alert"]').text()).toContain('Invalid PNG');
    expect(buttonByText(wrapper, 'Preview').attributes('disabled')).toBeUndefined();
    expect(buttonByText(wrapper, 'Retry preview').attributes('disabled')).toBeUndefined();

    h.collections.previewSillyTavern.mockResolvedValue(makePreview());
    await buttonByText(wrapper, 'Retry preview').trigger('click');
    await flushPromises();
    await nextTick();
    expect(wrapper.text()).toContain('Existing items');

    h.collections.importSillyTavern.mockImplementation(async () => {
      h.collections.libraryError = { message: 'Import failed', code: 'conflict' };
      return null;
    });
    await buttonByText(wrapper, 'Confirm Import').trigger('click');
    await flushPromises();
    await nextTick();
    const alerts = wrapper.findAll('[role="alert"]').map((alert) => alert.text());
    expect(alerts.some((entry) => entry.includes('Import failed'))).toBe(true);
    expect(buttonByText(wrapper, 'Retry import').attributes('disabled')).toBeUndefined();

    h.collections.importSillyTavern.mockResolvedValue(makeImport({ warnings: [] }));
    await buttonByText(wrapper, 'Retry import').trigger('click');
    await flushPromises();
    await nextTick();
    expect(wrapper.text()).toContain('Import result: Total 2: added 2');
  });

  it('emits update:visible false from Close and Dialog close', async () => {
    const wrapper = mountDialog();
    await nextTick();
    await buttonByText(wrapper, 'Close').trigger('click');
    expect(wrapper.emitted('update:visible')?.[0]).toEqual([false]);
    const dialog = wrapper.findComponent(DialogStub);
    dialog.vm.$emit('update:visible', false);
    await nextTick();
    expect(wrapper.emitted('update:visible')?.[1]).toEqual([false]);
  });
});
