// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';

const mocks = vi.hoisted(() => ({ uis: null as any }));
vi.mock('@/composables/use-outcome-toasts', () => ({ useOutcomeToasts: vi.fn() }));
vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  mocks.uis = reactive({ state: null, usable: [], load: vi.fn(), choose: vi.fn(async () => ({ ok: true, value: true })) });
  return { useInstalledUisStore: () => mocks.uis };
});

import USelect from '@nuxt/ui/components/Select.vue';
import InterfaceChoice from '../InterfaceChoice.vue';

enableAutoUnmount(afterEach);

const ui = (id: string, problem = '') => ({ id, shipped: id === 'nuxtui', hidden: false, problem });
function installed(...uis: ReturnType<typeof ui>[]): void {
  mocks.uis.state = { uis, chosen: '', landing: 'nuxtui', start: 'nuxtui', start_fixed: false, only_account: true };
  mocks.uis.usable = uis.filter(({ problem }) => problem === '');
}
const stubs = { FormSection: { template: '<section><slot /></section>' }, FormField: { template: '<div><slot /></div>' } };
const show = async () => {
  const wrapper = mount(InterfaceChoice, { global: { stubs } });
  await flushPromises();
  return wrapper;
};

beforeEach(() => vi.clearAllMocks());

describe('InterfaceChoice', () => {
  it('is not there with only the shipped interface', async () => {
    installed(ui('nuxtui'));
    expect((await show()).find('section').exists()).toBe(false);
  });

  it('offers a copied one and saves the choice', async () => {
    installed(ui('my-ui'), ui('nuxtui'));
    const wrapper = await show();
    wrapper.findComponent(USelect).vm.$emit('update:modelValue', 'my-ui');
    await flushPromises();
    expect(mocks.uis.choose).toHaveBeenCalledWith('my-ui');
  });

  it('says why a copied folder cannot be used', async () => {
    installed(ui('nuxtui'), ui('renamed', 'address'));
    const wrapper = await show();
    expect(wrapper.findComponent(USelect).exists()).toBe(false);
    expect(wrapper.get('[data-interface-problem]').text()).toContain('"renamed" cannot be used');
  });
});
