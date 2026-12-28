// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import UFileUpload from '@nuxt/ui/components/FileUpload.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import { formatTimestamp } from '@/components/chat/helpers';

const mocks = vi.hoisted(() => ({ shared: null as any, session: null as any }));

vi.mock('@/stores/publicLinks', () => ({
  usePublicLinksStore: () => ({ allowed: false, links: [], error: null, load: async () => {} }),
}));
vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const shared = reactive({
    files: { public: [] as any[], profile: [] as any[] },
    loaded: { public: false, profile: false },
    loading: { public: false, profile: false },
    errors: { public: null as any, profile: null as any },
    loadFiles: vi.fn(async () => undefined),
    clearError: vi.fn(),
    downloadUrl: vi.fn(),
    writing: false,
    writeError: null as any,
    importResult: null as any,
    clearWrite: vi.fn(),
    upload: vi.fn(async (): Promise<File[]> => []),
    exportEntity: vi.fn(async () => 'done'),
    removeFile: vi.fn(async () => true),
    importFile: vi.fn(async () => true),
  });
  const session = reactive({ isAdmin: false });
  const collections = reactive({
    universes: [{ id: 'u1', name: 'Harbor' }],
    ensureLoaded: vi.fn(async () => undefined),
  });
  const settings = reactive({ connections: [], ensureLoaded: vi.fn(async () => undefined) });
  mocks.shared = shared;
  mocks.session = session;
  return {
    useSharedStore: () => shared,
    useSessionStore: () => session,
    useCollectionsStore: () => collections,
    useSettingsStore: () => settings,
  };
});

import SettingsSharedTab from '../SettingsSharedTab.vue';

enableAutoUnmount(afterEach);

const MODIFIED_PUBLIC = 1_760_000_000_000;
const MODIFIED_PROFILE = 1_760_000_100_000;

function resetMocks(): void {
  mocks.shared.files = {
    public: [{ name: 'starter.json', size: 2048, modified_at: MODIFIED_PUBLIC }],
    profile: [{ name: 'my file.txt', size: 512, modified_at: MODIFIED_PROFILE }],
  };
  mocks.shared.loaded = { public: true, profile: true };
  mocks.shared.loading = { public: false, profile: false };
  mocks.shared.errors = { public: null, profile: null };
  mocks.shared.loadFiles.mockReset();
  mocks.shared.loadFiles.mockResolvedValue(undefined);
  mocks.shared.clearError.mockReset();
  mocks.shared.downloadUrl.mockReset();
  mocks.shared.downloadUrl.mockImplementation(
    (scope: string, name: string) =>
      `/shared-files/${encodeURIComponent(name)}?root=${scope}`,
  );
}

/** One of the toolbar's selects, by the value of its first choice. */
function select(wrapper: ReturnType<typeof mountTab>, first: string): any {
  return wrapper
    .findAllComponents(USelect as any)
    .find((item) => (item.props('items') as Array<{ value: string }>)[0]?.value === first);
}

function names(wrapper: ReturnType<typeof mountTab>): string[] {
  return wrapper.findAll('[data-shared-row]').map((row) => row.attributes('data-shared-name')!);
}

/** The folder scope select, among the tab's selects. */
function scopeSelect(wrapper: ReturnType<typeof mountTab>): any {
  return select(wrapper, 'public');
}

function mountTab() {
  return mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(SettingsSharedTab) },
    attachTo: document.body,
  });
}

async function settle(): Promise<void> {
  await nextTick();
  await flushPromises();
  await nextTick();
}

beforeEach(() => {
  document.body.innerHTML = '';
  resetMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SettingsSharedTab', () => {
  it('lists the public scope with download links; only an administrator may delete there', async () => {
    const wrapper = mountTab();
    await settle();

    expect(mocks.shared.loadFiles).toHaveBeenCalledWith('public');
    expect(wrapper.find('[data-settings-shared]').exists()).toBe(true);

    const folder = scopeSelect(wrapper);
    expect(folder.exists()).toBe(true);
    expect(wrapper.find('[data-shared-scope]').exists()).toBe(true);
    expect(folder.props('modelValue')).toBe('public');
    expect(
      (folder.props('items') as Array<{ value: string }>).map((item) => item.value),
    ).toEqual(['public', 'profile']);

    const rows = wrapper.findAll('[data-shared-row]');
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.attributes('data-shared-name')).toBe('starter.json');
    expect(row.text()).toContain('starter.json');
    expect(row.text()).toContain('2.00 KiB');
    expect(row.text()).toContain(formatTimestamp(MODIFIED_PUBLIC));

    const link = row.find('[data-shared-download]');
    expect(link.exists()).toBe(true);
    expect(link.element.tagName).toBe('A');
    expect(link.attributes('href')).toBe('/shared-files/starter.json?root=public');
    expect(link.attributes('download')).toBeDefined();
    expect(link.attributes('aria-label')).toBe('Download starter.json');
    expect(mocks.shared.downloadUrl).toHaveBeenCalledWith('public', 'starter.json');

    expect(wrapper.find('[data-shared-delete]').exists()).toBe(false);
    mocks.session.isAdmin = true;
    await settle();
    expect(wrapper.find('[data-shared-delete]').exists()).toBe(true);
    mocks.session.isAdmin = false;
  });

  it('deletes after a confirmation and imports with the chosen mode', async () => {
    const wrapper = mountTab();
    await settle();
    await scopeSelect(wrapper).vm.$emit('update:modelValue', 'profile');
    await settle();

    await wrapper.find('[data-shared-delete]').trigger('click');
    await settle();
    expect(mocks.shared.removeFile).not.toHaveBeenCalled();
    const confirm = [...document.body.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Delete',
    );
    confirm!.click();
    await settle();
    expect(mocks.shared.removeFile).toHaveBeenCalledWith('profile', 'my file.txt');

    // A text file cannot be imported; a bundle can.
    expect(wrapper.find('[data-shared-import]').exists()).toBe(false);
    await scopeSelect(wrapper).vm.$emit('update:modelValue', 'public');
    await settle();
    await wrapper.find('[data-shared-import]').trigger('click');
    expect(mocks.shared.importFile).toHaveBeenCalledWith('public', 'starter.json', 'skip');
  });

  it('searches, filters by type and sorts; clearing shows everything again', async () => {
    mocks.shared.files.public = [
      { name: 'universe_b10.json', size: 10, modified_at: 3 },
      { name: 'universe_b9.json', size: 30, modified_at: 1 },
      { name: 'character_a.zip', size: 20, modified_at: 2 },
      { name: 'readme.md', size: 5, modified_at: 4 },
    ];
    const wrapper = mountTab();
    await settle();
    expect(names(wrapper)).toEqual(['character_a.zip', 'readme.md', 'universe_b9.json', 'universe_b10.json']);
    expect(wrapper.find('[data-shared-summary]').text()).toBe('4 files');

    await select(wrapper, 'name').vm.$emit('update:modelValue', 'largest');
    await settle();
    expect(names(wrapper)[0]).toBe('universe_b9.json');
    await select(wrapper, 'name').vm.$emit('update:modelValue', 'newest');
    await settle();
    expect(names(wrapper)[0]).toBe('readme.md');

    await select(wrapper, 'all').vm.$emit('update:modelValue', 'json');
    await settle();
    expect(names(wrapper)).toEqual(['universe_b10.json', 'universe_b9.json']);
    expect(wrapper.find('[data-shared-summary]').text()).toBe('Showing 2 of 4');

    await wrapper.find('input[type="search"]').setValue('JSON b9');
    await settle();
    expect(names(wrapper)).toEqual(['universe_b9.json']);
    await wrapper.find('input[type="search"]').setValue('nothing');
    await settle();
    await wrapper.find('[data-shared-clear-filters]').trigger('click');
    await settle();
    expect(names(wrapper)).toHaveLength(4);
  });

  it('uploads what was chosen, and asks before it replaces a file; others may not replace in the public folder', async () => {
    const wrapper = mountTab();
    await settle();
    const added = new File(['a'], 'new.json');
    const same = new File(['b'], 'starter.json');
    const choose = async () => {
      await (wrapper.findComponent(UFileUpload as any) as any).vm.$emit('update:modelValue', [added, same]);
      await settle();
    };
    mocks.shared.upload.mockResolvedValue([same]);
    await choose();
    expect(mocks.shared.upload).toHaveBeenLastCalledWith('public', [added, same]);
    expect(wrapper.find('[data-shared-taken]').text()).toContain('starter.json');

    mocks.session.isAdmin = true;
    await choose();
    expect(wrapper.find('[data-shared-taken]').exists()).toBe(false);
    const replace = [...document.body.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Replace',
    );
    mocks.shared.upload.mockResolvedValue([]);
    replace!.click();
    await settle();
    expect(mocks.shared.upload).toHaveBeenLastCalledWith('public', [same], true);
    mocks.session.isAdmin = false;
  });

  it('loads on scope change, renders profile-scope rows with encoded download URLs, and forces refresh', async () => {
    const wrapper = mountTab();
    await settle();
    mocks.shared.loadFiles.mockClear();

    const folder = scopeSelect(wrapper);
    await folder.vm.$emit('update:modelValue', 'profile');
    await settle();

    expect(mocks.shared.loadFiles).toHaveBeenCalledTimes(1);
    expect(mocks.shared.loadFiles).toHaveBeenCalledWith('profile');
    const row = wrapper.find('[data-shared-row]');
    expect(row.exists()).toBe(true);
    expect(row.attributes('data-shared-name')).toBe('my file.txt');
    expect(row.text()).toContain('512 B');
    expect(row.text()).toContain(formatTimestamp(MODIFIED_PROFILE));
    const link = row.find('[data-shared-download]');
    expect(link.attributes('href')).toBe('/shared-files/my%20file.txt?root=profile');
    expect(link.attributes('aria-label')).toBe('Download my file.txt');
    expect(mocks.shared.downloadUrl).toHaveBeenCalledWith('profile', 'my file.txt');

    mocks.shared.loadFiles.mockClear();
    await wrapper.find('[data-shared-refresh]').trigger('click');
    await settle();
    expect(mocks.shared.loadFiles).toHaveBeenCalledWith('profile', true);
  });

  it('shows the scope-specific empty text, loading skeleton, and an error alert with Retry', async () => {
    mocks.shared.files = { public: [], profile: [] };
    const wrapper = mountTab();
    await settle();

    const empty = wrapper.find('[data-shared-empty]');
    expect(empty.exists()).toBe(true);
    expect(empty.text()).toBe('No shared files in the public folder yet.');
    expect(wrapper.find('[data-shared-loading]').exists()).toBe(false);
    expect(wrapper.findAll('[data-shared-row]')).toHaveLength(0);
    wrapper.unmount();

    mocks.shared.files = { public: [], profile: [] };
    mocks.shared.loaded = { public: false, profile: true };
    mocks.shared.loading = { public: true, profile: false };
    const loadingWrapper = mountTab();
    await settle();
    const loading = loadingWrapper.find('[data-shared-loading]');
    expect(loading.exists()).toBe(true);
    expect(loading.attributes('aria-busy')).toBe('true');
    expect(loadingWrapper.find('[data-shared-empty]').exists()).toBe(false);
    loadingWrapper.unmount();

    mocks.shared.loading = { public: false, profile: false };
    mocks.shared.files = { public: [], profile: [] };
    mocks.shared.errors = {
      public: {
        message: 'Shared list failed',
        code: 'internal',
        requestId: 'req-shared',
      },
      profile: null,
    };
    const errorWrapper = mountTab();
    await settle();
    const alert = errorWrapper.find('[data-shared-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.attributes('role')).toBe('alert');
    expect(alert.text()).toContain('Shared list failed');
    expect(alert.text()).toContain('Request ID: req-shared');
    expect(errorWrapper.find('[data-shared-empty]').exists()).toBe(false);

    mocks.shared.loadFiles.mockClear();
    mocks.shared.clearError.mockClear();
    await errorWrapper.find('[data-shared-retry]').trigger('click');
    await settle();
    expect(mocks.shared.clearError).toHaveBeenCalledWith('public');
    expect(mocks.shared.loadFiles).toHaveBeenCalledWith('public', true);

    mocks.shared.errors = { public: null, profile: null };
    mocks.shared.files = { public: [], profile: [] };
    const emptySelect = scopeSelect(errorWrapper);
    await emptySelect.vm.$emit('update:modelValue', 'profile');
    await settle();
    expect(errorWrapper.find('[data-shared-empty]').text()).toBe(
      'No shared files in the profile folder yet.',
    );
  });
});
