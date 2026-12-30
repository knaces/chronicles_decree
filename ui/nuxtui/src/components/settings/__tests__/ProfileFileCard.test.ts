// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import UFileUpload from '@nuxt/ui/components/FileUpload.vue';
import { toastText } from '@/composables/__tests__/toast-text';
import ProfileFileCard from '../account/ProfileFileCard.vue';
import { effectiveParts, missingNotes } from '../account/profile-file';

const mocks = vi.hoisted(() => ({ account: null as any, download: vi.fn(() => true) }));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  mocks.account = reactive({
    account: { has_password: true },
    exportProfile: vi.fn(),
    previewProfileFile: vi.fn(),
    importProfile: vi.fn(),
  });
  return { useAccountStore: () => mocks.account };
});
vi.mock('@/components/library/editors/download', () => ({ downloadBlob: mocks.download }));

enableAutoUnmount(afterEach);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.account.account = { has_password: true };
  mocks.account.exportProfile.mockResolvedValue({
    ok: true,
    value: { blob: new Blob(['x']), name: 'profile.zip', leftOut: null },
  });
});

async function settle(): Promise<void> {
  await nextTick();
  await flushPromises();
  await nextTick();
}
const find = <T extends HTMLElement>(selector: string) => document.body.querySelector<T>(selector)!;
async function press(selector: string): Promise<void> {
  find(selector).click();
  await settle();
}
const tick = (part: string) => press(`[data-profile-part="${part}"] [role="checkbox"]`);
const mountCard = () =>
  mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(ProfileFileCard) },
    attachTo: document.body,
  });

describe('ProfileFileCard', () => {
  it('exports everything but the keys unless they are ticked', async () => {
    mountCard();
    await press('[data-profile-export-open]');
    expect(find('[data-profile-keys-warning]')).toBeNull();
    await press('[data-profile-export-submit]');
    expect(mocks.account.exportProfile).toHaveBeenCalledWith(
      ['settings', 'connections', 'library', 'chats', 'pictures', 'music'],
      '',
    );
    expect(mocks.download).toHaveBeenCalled();
  });

  it('names the chats that could not go into the file, and why', async () => {
    mocks.account.exportProfile.mockResolvedValue({
      ok: true,
      value: {
        blob: new Blob(['x']),
        name: 'profile.zip',
        leftOut: { count: 3, chats: [{ name: 'Harbor', reason: 'older' }, { name: 'Pier', reason: 'damaged' }] },
      },
    });
    mountCard();
    await press('[data-profile-export-open]');
    await press('[data-profile-export-submit]');
    expect(mocks.download).toHaveBeenCalled();
    const lines = [...find('[data-profile-left-out]').querySelectorAll('li')].map((line) => line.textContent);
    expect(lines).toEqual(['Harbor: made with an older version', 'Pier: damaged', 'and 1 more']);
    expect(find('[data-profile-export-submit]')).toBeNull();
  });

  it('warns about keys and asks for the password first', async () => {
    mountCard();
    await press('[data-profile-export-open]');
    await tick('chats');
    await tick('keys');
    expect(find('[data-profile-keys-warning]').textContent).toContain('can be read');
    expect(find<HTMLButtonElement>('[data-profile-export-submit]').disabled).toBe(true);
    const input = find<HTMLElement>('[data-profile-export-password]');
    const field = (input.matches('input') ? input : input.querySelector('input')) as HTMLInputElement;
    field.value = 'secret';
    field.dispatchEvent(new Event('input'));
    await settle();
    mocks.account.exportProfile.mockResolvedValue({ ok: false, error: { message: 'Not right.' } });
    await press('[data-profile-export-submit]');
    expect(mocks.account.exportProfile.mock.calls[0]![0]).toContain('keys');
    expect(mocks.account.exportProfile.mock.calls[0]![0]).not.toContain('chats');
    expect(mocks.account.exportProfile.mock.calls[0]![1]).toBe('secret');
    expect(find('[data-profile-export-error]').textContent).toContain('Not right.');
  });

  it('imports the ticked parts of what the file holds and says what came of it', async () => {
    mocks.account.previewProfileFile.mockResolvedValue({
      ok: true,
      value: {
        exported_at: '2026-12-27T10:00:00Z',
        app_version: '1',
        parts: [
          { part: 'settings', count: 1 },
          { part: 'chats', count: 4 },
        ],
      },
    });
    const tally = { added: 3, updated: 0, overwritten: 0, renamed: 0, skipped: 1, duplicate: 0 };
    mocks.account.importProfile.mockResolvedValue({
      ok: true,
      value: {
        parts: [{ part: 'chats', tally }],
        failures: [{ part: 'chats', name: 'Old one', error: 'broken' }],
        unresolved: ['universe "Harbor"'],
      },
    });
    const app = mountCard();
    await press('[data-profile-import-open]');
    const file = new File(['x'], 'profile.zip');
    app.getComponent(UFileUpload).vm.$emit('update:modelValue', file);
    await settle();
    expect(document.querySelectorAll('[data-profile-part]').length).toBe(2);
    expect(find('[data-profile-part="chats"]').textContent).toContain('Chats (4)');
    await tick('settings');
    expect(find('[data-profile-settings-note]')).toBeNull();
    await press('[data-profile-import-submit]');
    expect(mocks.account.importProfile).toHaveBeenCalledWith(file, ['chats'], 'skip');
    expect(find('[data-profile-result]').textContent).toContain('3 added, 1 skipped');
    expect(document.body.textContent).toContain('Chats, Old one: broken');
    expect(document.body.textContent).toContain('universe "Harbor"');
    expect(toastText()).toContain('Some entries did not come in.');
  });

  it('drops a part without the one it needs and says what a choice leaves out', () => {
    expect(effectiveParts(['settings', 'keys', 'pictures'])).toEqual(['settings']);
    expect(missingNotes(['chats'])).toHaveLength(3);
    expect(missingNotes(['settings', 'connections', 'keys', 'library', 'chats', 'pictures'])).toEqual([]);
  });
});
