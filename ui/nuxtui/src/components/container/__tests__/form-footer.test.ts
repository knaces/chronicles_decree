// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { enableAutoUnmount } from '@vue/test-utils';
import FormFooter from '../FormFooter.vue';
import { mountInApp } from './mount';

enableAutoUnmount(afterEach);

describe('FormFooter', () => {
  it('is clean by default: Save visible but muted/disabled, Cancel and dirty indicator absent', () => {
    const wrapper = mountInApp(FormFooter);
    const save = wrapper.find('[data-footer-save]');
    expect(save.exists()).toBe(true);
    expect(save.classes()).toContain('touch-target');
    expect(save.attributes('data-dirty')).toBe('false');
    expect(save.attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-footer-cancel]').exists()).toBe(false);
    expect(wrapper.find('[data-footer-dirty]').exists()).toBe(false);
  });

  it('highlights Save and shows Cancel only while dirty, emitting save/cancel', async () => {
    const wrapper = mountInApp(FormFooter, { props: { dirty: true, saveDisabled: false } });
    const save = wrapper.find('[data-footer-save]');
    expect(save.attributes('data-dirty')).toBe('true');
    expect(save.classes()).toContain('touch-target');
    expect(save.attributes('disabled')).toBeUndefined();
    expect(wrapper.find('[data-footer-dirty]').exists()).toBe(true);

    const cancel = wrapper.find('[data-footer-cancel]');
    expect(cancel.exists()).toBe(true);
    expect(cancel.classes()).toContain('touch-target');
    await save.trigger('click');
    await cancel.trigger('click');
    expect(wrapper.emitted('save')).toHaveLength(1);
    expect(wrapper.emitted('cancel')).toHaveLength(1);
  });

  it('allows a clean closable subdraft to cancel without enabling Save', async () => {
    const wrapper = mountInApp(FormFooter, { props: { cancelWhenClean: true } });
    expect(wrapper.find('[data-footer-save]').attributes('disabled')).toBeDefined();
    await wrapper.find('[data-footer-cancel]').trigger('click');
    expect(wrapper.emitted('cancel')).toHaveLength(1);
  });

  it('renders destructive actions in a separated group and inline errors', async () => {
    const wrapper = mountInApp(FormFooter, {
      props: {
        dirty: true,
        error: 'Could not save',
        destructive: { id: 'delete', label: 'Delete record' },
      },
    });
    const error = wrapper.find('[data-footer-error]');
    expect(error.exists()).toBe(true);
    expect(error.attributes('role')).toBe('alert');
    expect(error.text()).toContain('Could not save');

    const destructiveGroup = wrapper.find('[data-footer-destructive]');
    expect(destructiveGroup.exists()).toBe(true);
    expect(destructiveGroup.find('[data-footer-destructive-action]').text()).toContain('Delete record');
    expect(destructiveGroup.find('[data-footer-save]').exists()).toBe(false);

    await destructiveGroup.find('[data-footer-destructive-action]').trigger('click');
    expect(wrapper.emitted('destructive')?.[0]).toEqual(['delete']);
  });

  it('renders inline conflict state with Reload/Overwrite actions and keeps Save/Cancel rules', async () => {
    const wrapper = mountInApp(FormFooter, {
      props: {
        dirty: true,
        conflict: 'This record changed on the server.',
        destructive: { id: 'delete', label: 'Delete record' },
      },
    });
    expect(wrapper.find('[data-footer-error]').exists()).toBe(false);
    const conflict = wrapper.find('[data-footer-conflict]');
    expect(conflict.exists()).toBe(true);
    expect(conflict.attributes('role')).toBe('alert');
    expect(conflict.text()).toContain('This record changed on the server.');
    expect(wrapper.find('[data-footer-save]').attributes('data-dirty')).toBe('true');
    expect(wrapper.find('[data-footer-cancel]').exists()).toBe(true);

    const reload = wrapper.find('[data-footer-reload]');
    const overwrite = wrapper.find('[data-footer-overwrite]');
    expect(reload.text()).toContain('Reload');
    expect(overwrite.text()).toContain('Overwrite');
    expect(reload.classes()).toContain('touch-target');
    expect(overwrite.classes()).toContain('touch-target');
    await reload.trigger('click');
    await overwrite.trigger('click');
    expect(wrapper.emitted('reload')).toHaveLength(1);
    expect(wrapper.emitted('overwrite')).toHaveLength(1);
    expect(wrapper.emitted('save')).toBeUndefined();
    expect(wrapper.emitted('cancel')).toBeUndefined();
  });

  it('renders conflict objects as messages and disables conflict actions while saving', async () => {
    const wrapper = mountInApp(FormFooter, {
      props: {
        dirty: true,
        saving: true,
        conflict: { message: 'Version mismatch', current: { revision: 4 } },
      },
    });
    expect(wrapper.find('[data-footer-conflict]').text()).toContain('Version mismatch');
    expect(wrapper.find('[data-footer-reload]').attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-footer-overwrite]').attributes('disabled')).toBeDefined();
    await wrapper.find('[data-footer-reload]').trigger('click');
    expect(wrapper.emitted('reload')).toBeUndefined();
  });
});
