// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import { formatTimestamp } from '@/components/chat/helpers';

const mocks = vi.hoisted(() => ({ shared: null as any }));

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
  });
  mocks.shared = shared;
  return { useSharedStore: () => shared };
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
  it('renders a read-only list for the public scope with same-origin download links and no write controls', async () => {
    const wrapper = mountTab();
    await settle();

    expect(mocks.shared.loadFiles).toHaveBeenCalledWith('public');
    expect(wrapper.find('[data-settings-shared]').exists()).toBe(true);

    const readonly = wrapper.find('[data-shared-readonly]');
    expect(readonly.exists()).toBe(true);
    expect(readonly.text()).toContain('read-only');
    expect(readonly.text()).toContain('download');

    const select = wrapper.findComponent(USelect) as any;
    expect(select.exists()).toBe(true);
    expect(wrapper.find('[data-shared-scope]').exists()).toBe(true);
    expect(select.props('modelValue')).toBe('public');
    expect(
      (select.props('items') as Array<{ value: string }>).map((item) => item.value),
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

    // Read-only surface: only the scope selector trigger and Refresh are buttons.
    const buttonLabels = wrapper.findAll('button').map((button) => button.text().trim());
    expect(buttonLabels).toEqual(['Public', 'Refresh']);
    expect(wrapper.find('form').exists()).toBe(false);
    expect(wrapper.find('input').exists()).toBe(false);
    expect(wrapper.find('textarea').exists()).toBe(false);
    expect(wrapper.find('input[type="file"]').exists()).toBe(false);
    expect(wrapper.find('[data-footer-save]').exists()).toBe(false);
    expect(wrapper.find('[data-container-footer]').exists()).toBe(false);
  });

  it('loads on scope change, renders profile-scope rows with encoded download URLs, and forces refresh', async () => {
    const wrapper = mountTab();
    await settle();
    mocks.shared.loadFiles.mockClear();

    const select = wrapper.findComponent(USelect) as any;
    await select.vm.$emit('update:modelValue', 'profile');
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
    const emptySelect = errorWrapper.findComponent(USelect) as any;
    await emptySelect.vm.$emit('update:modelValue', 'profile');
    await settle();
    expect(errorWrapper.find('[data-shared-empty]').text()).toBe(
      'No shared files in the profile folder yet.',
    );
  });
});
