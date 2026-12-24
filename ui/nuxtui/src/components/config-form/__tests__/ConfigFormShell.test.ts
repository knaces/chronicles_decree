// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { h } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import ConfigFormShell from '../ConfigFormShell.vue';

enableAutoUnmount(afterEach);

function mountShell(props: Record<string, unknown> = {}) {
  const app = mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () =>
        h(
          ConfigFormShell,
          { tab: 'defaults', loading: false, ...props },
          {
            default: () => h('div', { 'data-shell-body': '' }, 'Form body'),
            footer: () => h('footer', { 'data-shell-footer': '' }, 'Form actions'),
          },
        ),
    },
    attachTo: document.body,
  });
  return app.findComponent(ConfigFormShell);
}

describe('ConfigFormShell', () => {
  it('shows the skeleton only on first load and keeps the first-load error/retry semantics', async () => {
    const loading = mountShell({ loading: true });
    await loading.vm.$nextTick();
    expect(loading.find('[data-profile-form="defaults"]').attributes('aria-busy')).toBe('true');
    const skeleton = loading.find('[data-profile-loading]');
    expect(skeleton.exists()).toBe(true);
    expect(skeleton.attributes('aria-busy')).toBe('true');
    expect(loading.find('[data-shell-body]').exists()).toBe(false);
    expect(loading.find('[data-shell-footer]').exists()).toBe(false);
    expect(loading.find('[data-profile-refresh]').exists()).toBe(false);
    expect(loading.find('[data-profile-toolbar]').exists()).toBe(false);

    const errored = mountShell({ loading: false, loadError: 'Config offline' });
    await errored.vm.$nextTick();
    const error = errored.find('[data-profile-load-error]');
    expect(error.exists()).toBe(true);
    expect(error.text()).toContain('Config offline');
    expect(errored.find('[data-shell-body]').exists()).toBe(false);
    expect(errored.find('[data-shell-footer]').exists()).toBe(false);
    expect(errored.find('[data-profile-refresh]').exists()).toBe(false);
    await errored.find('[data-profile-retry]').trigger('click');
    expect(errored.emitted('retry')).toHaveLength(1);
  });

  it('keeps loaded content visible with aria-busy and a subtle indicator while refreshing', async () => {
    const refreshing = mountShell({ refreshing: true });
    await refreshing.vm.$nextTick();
    expect(refreshing.find('[data-profile-form="defaults"]').attributes('aria-busy')).toBe('true');
    expect(refreshing.find('[data-profile-loading]').exists()).toBe(false);
    expect(refreshing.find('[data-shell-body]').text()).toBe('Form body');
    expect(refreshing.find('[data-shell-body] [data-shell-footer]').exists()).toBe(false);
    expect(refreshing.find('[data-shell-footer]').text()).toBe('Form actions');
    const indicator = refreshing.find('[data-profile-refreshing]');
    expect(indicator.exists()).toBe(true);
    expect(indicator.attributes('role')).toBe('status');
    expect(indicator.text()).toContain('Refreshing');

    const idle = mountShell({ refreshing: false });
    await idle.vm.$nextTick();
    expect(idle.find('[data-profile-form="defaults"]').attributes('aria-busy')).toBeUndefined();
    expect(idle.find('[data-profile-refreshing]').exists()).toBe(false);
    expect(idle.find('[data-shell-body]').exists()).toBe(true);
    await idle.find('[data-profile-refresh]').trigger('click');
    expect(idle.emitted('refresh')).toHaveLength(1);
  });

  it('shows the stale banner with Refresh and keeps content mounted on inline refresh errors', async () => {
    const wrapper = mountShell({
      stale: true,
      refreshError: 'Refresh failed (Request ID: req-9)',
    });
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-shell-body]').text()).toBe('Form body');
    expect(wrapper.find('[data-profile-loading]').exists()).toBe(false);
    expect(wrapper.find('[data-profile-load-error]').exists()).toBe(false);
    const stale = wrapper.find('[data-profile-stale]');
    expect(stale.exists()).toBe(true);
    expect(stale.text()).toContain('Settings changed on the server');
    expect(stale.text()).toContain('local edits are kept');
    const refreshError = wrapper.find('[data-profile-refresh-error]');
    expect(refreshError.exists()).toBe(true);
    expect(refreshError.attributes('role')).toBe('alert');
    expect(refreshError.text()).toContain('Refresh failed (Request ID: req-9)');

    await wrapper.find('[data-profile-stale-refresh]').trigger('click');
    await wrapper.find('[data-profile-refresh]').trigger('click');
    expect(wrapper.emitted('refresh')).toHaveLength(2);

    const clean = mountShell();
    await clean.vm.$nextTick();
    expect(clean.find('[data-profile-stale]').exists()).toBe(false);
    expect(clean.find('[data-profile-refresh-error]').exists()).toBe(false);
    expect(clean.find('[data-shell-body]').exists()).toBe(true);
  });

  it('renders the saved status as a polite sr-only status region only when present', async () => {
    const saved = mountShell({ savedMessage: 'Saved' });
    await saved.vm.$nextTick();
    const status = saved.find('[data-profile-saved]');
    expect(status.exists()).toBe(true);
    expect(status.attributes('role')).toBe('status');
    expect(status.attributes('aria-live')).toBe('polite');
    expect(status.attributes('aria-atomic')).toBe('true');
    expect(status.classes()).toContain('sr-only');
    expect(status.text()).toBe('Saved');

    const none = mountShell({ savedMessage: '' });
    await none.vm.$nextTick();
    expect(none.find('[data-profile-saved]').exists()).toBe(false);
  });
});
