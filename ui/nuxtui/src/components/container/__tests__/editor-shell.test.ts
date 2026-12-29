// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { defineComponent, h, provide, reactive } from 'vue';
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import { useToast } from '@nuxt/ui/composables/useToast';
import EditorShell from '../EditorShell.vue';
import FormSection from '../FormSection.vue';
import { WINDOW_CHROME_KEY } from '../window-chrome';
import { mountInApp } from './mount';

enableAutoUnmount(afterEach);

describe('EditorShell', () => {
  it('renders an h1 when window-hosted and keeps the nested page-detail header at h2', async () => {
    const Host = defineComponent({
      name: 'WindowedEditorHost',
      setup() {
        provide(WINDOW_CHROME_KEY, {
          closable: true,
          close: () => {},
          dock: null,
        });
        return () =>
          h(EditorShell, {
            title: 'Window editor',
            tabs: [{ id: 'one', label: 'One' }, { id: 'two', label: 'Two' }],
            activeTab: 'one',
          });
      },
    });
    const windowed = mountInApp(Host);
    await windowed.vm.$nextTick();
    expect(windowed.find('[data-window-page] h1').text()).toBe('Window editor');
    expect(windowed.find('[data-window-page]').exists()).toBe(true);
    expect(windowed.find('[data-window-page] h2').exists()).toBe(false);
    expect(windowed.findAll('[role="tab"]').map((tab) => tab.text())).toEqual(['One', 'Two']);
    expect(windowed.find('[data-footer-save]').exists()).toBe(true);

    const nested = mountInApp(EditorShell, { props: { title: 'Nested editor' } });
    await nested.vm.$nextTick();
    expect(nested.find('[data-editor-bar] h2').text()).toBe('Nested editor');
    expect(nested.find('h1').exists()).toBe(false);
  });

  it('composes the bar and footer and forwards save/cancel/reload/overwrite/destructive', async () => {
    const wrapper = mountInApp(EditorShell, {
      props: {
        title: 'Universe editor',
        dirty: true,
        conflict: 'Server copy is newer.',
        destructive: { id: 'delete', label: 'Delete universe' },
      },
      slots: {
        body: () => h('div', { 'data-test-body': '' }, 'Editor body'),
      },
    });
    await wrapper.vm.$nextTick();

    expect(wrapper.find('[data-editor-bar] h2').text()).toBe('Universe editor');
    expect(wrapper.find('h1').exists()).toBe(false);
    expect(wrapper.find('[data-test-body]').text()).toBe('Editor body');
    expect(wrapper.find('[data-footer-conflict]').text()).toContain('Server copy is newer.');
    expect(wrapper.find('[data-footer-save]').attributes('data-dirty')).toBe('true');

    await wrapper.find('[data-footer-save]').trigger('click');
    await wrapper.find('[data-footer-cancel]').trigger('click');
    await wrapper.find('[data-footer-reload]').trigger('click');
    await wrapper.find('[data-footer-overwrite]').trigger('click');
    await wrapper.find('[data-footer-destructive-action]').trigger('click');
    expect(wrapper.emitted('save')).toHaveLength(1);
    expect(wrapper.emitted('cancel')).toHaveLength(1);
    expect(wrapper.emitted('reload')).toHaveLength(1);
    expect(wrapper.emitted('overwrite')).toHaveLength(1);
    expect(wrapper.emitted('destructive')?.[0]).toEqual(['delete']);
  });

  it('accepts conflict objects, renders inline errors, and omits conflict UI when clean', async () => {
    const wrapper = mountInApp(EditorShell, {
      props: {
        title: 'Character editor',
        error: 'Could not save',
        conflict: { message: 'Revision changed', current: { revision: 2 } },
      },
    });
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-footer-conflict]').text()).toContain('Revision changed');
    expect(wrapper.find('[data-footer-error]').text()).toContain('Could not save');

    const clean = mountInApp(EditorShell, { props: { title: 'Clean editor' } });
    await clean.vm.$nextTick();
    expect(clean.find('[data-footer-conflict]').exists()).toBe(false);
    expect(clean.find('[data-footer-save]').attributes('disabled')).toBeDefined();
  });

  it('forwards the footer-actions slot into the footer action group before Cancel', async () => {
    const wrapper = mountInApp(EditorShell, {
      props: { title: 'Connection editor', dirty: true },
      slots: {
        body: () => h('div', { 'data-test-body': '' }, 'Editor body'),
        'footer-actions': () =>
          h('button', { type: 'button', 'data-test-footer-action': '' }, 'Test connection'),
      },
    });
    await wrapper.vm.$nextTick();

    const action = wrapper.find('[data-container-footer] [data-test-footer-action]');
    const cancel = wrapper.find('[data-footer-cancel]');
    const save = wrapper.find('[data-footer-save]');
    expect(action.exists()).toBe(true);
    expect(action.text()).toBe('Test connection');
    expect(cancel.exists()).toBe(true);
    expect(save.exists()).toBe(true);

    const siblings = Array.from(action.element.parentElement?.children ?? []);
    expect(siblings.indexOf(action.element)).toBeGreaterThanOrEqual(0);
    expect(siblings.indexOf(action.element)).toBeLessThan(siblings.indexOf(cancel.element));
    expect(siblings.indexOf(action.element)).toBeLessThan(siblings.indexOf(save.element));

    await action.trigger('click');
    expect(wrapper.emitted('save')).toBeUndefined();
  });

  it('says how each save ended, once, and stays silent on a discard', async () => {
    const { toasts } = useToast();
    const titles = () => toasts.value.map((toast) => toast.title);
    toasts.value = [];
    const state = reactive({
      title: 'Universe editor',
      dirty: true,
      saving: false,
      error: '',
      conflict: null as string | null,
    });
    mountInApp(EditorShell, { props: state });
    const save = async (outcome: Partial<typeof state>) => {
      toasts.value = [];
      Object.assign(state, { dirty: true, error: '', conflict: null, saving: true });
      await flushPromises();
      Object.assign(state, { saving: false, ...outcome });
      await flushPromises();
      return titles();
    };

    expect(await save({ dirty: false })).toEqual(['Saved']);
    expect(await save({ error: 'Could not save' })).toEqual(['Could not save']);
    // The errors of a row share one notice.
    expect(await save({ conflict: 'Server copy changed' })).toEqual(['2 errors']);
    expect(await save({ dirty: false })).toEqual(['Saved']);

    toasts.value = [];
    state.dirty = true;
    await flushPromises();
    state.dirty = false;
    await flushPromises();
    expect(titles()).toEqual([]);
  });

});

describe('Sections of an editor', () => {
  it('open and close together from the bar, beside pop out', async () => {
    const sections = () => ['One', 'Two'].map((title) => h(FormSection, { title }, () => title));
    const wrapper = mountInApp(EditorShell, {
      props: { title: 'Form', group: 'toggle-test' },
      slots: { body: sections },
    });
    await wrapper.vm.$nextTick();
    const open = () => wrapper.findAll('[data-form-section]').map((each) => each.attributes('data-open'));
    await wrapper.find('[data-editor-bar] [data-section-toggles="collapse"]').trigger('click');
    expect(open()).toEqual(['false', 'false']);
    await wrapper.find('[data-editor-bar] [data-section-toggles="expand"]').trigger('click');
    expect(open()).toEqual(['true', 'true']);
  });
});
