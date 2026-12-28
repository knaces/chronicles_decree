// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toastText } from '@/composables/__tests__/toast-text';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import ShippedDefaultsCard from '../account/ShippedDefaultsCard.vue';
import { seedLabel } from '../account/account-helpers';

const mocks = vi.hoisted(() => ({ settings: null as any }));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  mocks.settings = reactive({
    defaults: null as any,
    defaultsError: null,
    loadDefaults: vi.fn(),
    reimportDefaults: vi.fn(),
  });
  return { useSettingsStore: () => mocks.settings };
});

vi.mock('@/composables/profile-form-helpers', () => ({ profileFieldDef: () => undefined }));

enableAutoUnmount(afterEach);

const entry = (path: string, status: string) => ({ path, status, unit: path.split('.')[0] });

beforeEach(() => {
  mocks.settings.defaults = {
    configs: [],
    provenance: [
      entry('promptbook.user_agency', 'missing'),
      entry('templates.universe.template', 'edited'),
      entry('speech.read', 'seeded'),
    ],
  };
  mocks.settings.reimportDefaults.mockReset();
  mocks.settings.reimportDefaults.mockResolvedValue({ ok: true, value: {} });
});

async function settle(): Promise<void> {
  await nextTick();
  await flushPromises();
  await nextTick();
}

async function press(selector: string): Promise<void> {
  document.body.querySelector<HTMLElement>(selector)!.click();
  await settle();
}

const mountCard = () =>
  mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(ShippedDefaultsCard) },
    attachTo: document.body,
  });

describe('ShippedDefaultsCard', () => {
  it('lists only what differs and restores what is ticked after a confirm', async () => {
    const app = mountCard();
    await settle();
    expect(mocks.settings.loadDefaults).toHaveBeenCalledWith(true);
    expect(app.findAll('[data-shipped-entry]').map((node) => node.text())).toEqual([
      'Promptbook: user agency (missing)',
      'Template: universe, template (changed)',
    ]);
    const restore = document.body.querySelector<HTMLButtonElement>('[data-shipped-restore]')!;
    expect(restore.disabled).toBe(true);

    await press('[data-shipped-entry="promptbook.user_agency"] button');
    await press('[data-shipped-restore]');
    expect(mocks.settings.reimportDefaults).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('These are added: Promptbook: user agency.');
    expect(document.body.textContent).not.toContain('Your versions');
    await press('[data-confirm-dialog-confirm]');
    expect(mocks.settings.reimportDefaults).toHaveBeenCalledWith(['promptbook.user_agency']);
    expect(toastText()).toContain('Restored 1 shipped default.');
  });

  it('offers a shipped regex rule by its own name', async () => {
    const rules = [{ id: 'reword_replies', name: 'Reword every reply' }];
    const path = 'prompting.regex.response.reword_replies';
    mocks.settings.defaults = {
      provenance: [entry(path, 'missing')],
      configs: [{ id: 'profile', values: { prompting: { regex: { response: rules } } } }],
    };
    const app = mountCard();
    await settle();
    expect(app.find(`[data-shipped-entry="${path}"]`).text()).toBe('Regex rule: Reword every reply (missing)');
  });

  it('says so when nothing differs', async () => {
    mocks.settings.defaults = { configs: [], provenance: [entry('speech.read', 'seeded')] };
    const app = mountCard();
    await settle();
    expect(app.find('[data-shipped-none]').exists()).toBe(true);
    expect(app.find('[data-shipped-restore]').exists()).toBe(false);
  });

  it('names a known setting by its form label', () => {
    expect(seedLabel('speech.read', { section: 'Reading aloud', label: 'What to read' })).toBe(
      'Reading aloud: What to read',
    );
  });
});
