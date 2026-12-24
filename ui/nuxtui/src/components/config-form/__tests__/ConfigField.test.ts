// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { h, reactive } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import ConfigField from '../ConfigField.vue';

enableAutoUnmount(afterEach);

describe('ConfigField', () => {
  it('associates controller errors and effective information with the actual input', async () => {
    const state = reactive({ error: '', stored: true, saving: false });
    const reset = vi.fn(() => { state.stored = false; });
    const form = {
      get saving() { return state.saving; },
      hasStoredLeaf: () => state.stored,
      canResetField: () => state.stored,
      seedFor: () => null,
      effectiveSummary: () => 'Example',
      fieldError: () => state.error,
    };
    const wrapper = mount(UApp, {
      props: { toaster: null },
      slots: { default: () => h(ConfigField, {
        form, path: 'example', label: 'Example value', help: 'Help text', inline: true, onReset: reset,
      }, () => h(UInput)) },
      attachTo: document.body,
    });
    const field = wrapper.find('[data-profile-field="example"]');
    const input = field.find('input');
    expect(field.find('label').attributes('for')).toBe(input.attributes('id'));
    const descriptions = () => (input.attributes('aria-describedby') ?? '').split(' ');
    expect(descriptions()).toContain(field.find('[data-slot="description"]').attributes('id'));
    expect(input.attributes('aria-invalid')).toBe('false');

    state.error = 'Invalid value';
    await wrapper.vm.$nextTick();
    expect(input.attributes('aria-invalid')).toBe('true');
    expect(descriptions()).toContain(field.find('[data-slot="error"]').attributes('id'));
    expect(field.find('[data-profile-error]').text()).toBe('Invalid value');
    expect(field.find('[data-slot="help"]').exists()).toBe(false);

    state.saving = true;
    await wrapper.vm.$nextTick();
    expect(field.find('[data-profile-reset]').attributes('disabled')).toBeDefined();
    state.saving = false;
    await wrapper.vm.$nextTick();
    await field.find('[data-profile-reset]').trigger('click');
    expect(reset).toHaveBeenCalledOnce();
    expect(field.find('[data-profile-reset]').exists()).toBe(false);
    expect(field.find('[data-profile-stored]').text()).toBe('Inherited');
  });
});
