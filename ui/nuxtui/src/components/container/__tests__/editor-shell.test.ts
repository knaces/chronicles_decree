// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { defineComponent, h, nextTick, provide, reactive } from 'vue';
import { enableAutoUnmount } from '@vue/test-utils';
import EditorShell from '../EditorShell.vue';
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
    expect(nested.find('[data-container-header] h2').text()).toBe('Nested editor');
    expect(nested.find('[data-container-header] h1').exists()).toBe(false);
  });

  it('composes AppContainer + FormFooter and forwards save/cancel/reload/overwrite/destructive', async () => {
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

    expect(wrapper.find('[data-container-header] h2').text()).toBe('Universe editor');
    expect(wrapper.find('[data-container-header] h1').exists()).toBe(false);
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

  it('announces Saved once on real save completion and never on failure, conflict, dirty, or discard', async () => {
    const state = reactive({
      title: 'Universe editor',
      dirty: true,
      saving: false,
      error: '',
      conflict: null as string | null,
    });
    const wrapper = mountInApp(EditorShell, { props: state });
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-editor-saved]').exists()).toBe(false);

    state.saving = true;
    await nextTick();
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-editor-saved]').exists()).toBe(false);
    state.saving = false;
    state.dirty = false;
    await nextTick();
    await wrapper.vm.$nextTick();
    await nextTick();
    const saved = wrapper.find('[data-editor-saved]');
    expect(saved.exists()).toBe(true);
    expect(saved.attributes('role')).toBe('status');
    expect(saved.attributes('aria-live')).toBe('polite');
    expect(saved.attributes('aria-atomic')).toBe('true');
    expect(saved.classes()).toContain('sr-only');
    expect(saved.text()).toBe('Saved');

    // Error completion: clear at save start and do not announce failure.
    state.dirty = true;
    state.saving = true;
    await nextTick();
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-editor-saved]').exists()).toBe(false);
    state.saving = false;
    state.dirty = true;
    state.error = 'Could not save';
    await nextTick();
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-editor-saved]').exists()).toBe(false);

    // Conflict completion: never announced.
    state.error = '';
    state.saving = true;
    await nextTick();
    state.saving = false;
    state.conflict = 'Server copy changed';
    await nextTick();
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-editor-saved]').exists()).toBe(false);

    // Discard/reset (dirty -> clean) without a save toggle never announces.
    state.conflict = null;
    state.dirty = false;
    await nextTick();
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-editor-saved]').exists()).toBe(false);

    // A second real save re-announces.
    state.dirty = true;
    state.saving = true;
    await nextTick();
    state.saving = false;
    state.dirty = false;
    state.error = '';
    state.conflict = null;
    await nextTick();
    await wrapper.vm.$nextTick();
    await nextTick();
    expect(wrapper.find('[data-editor-saved]').text()).toBe('Saved');
  });
});
