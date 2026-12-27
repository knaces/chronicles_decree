// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';

const mocks = vi.hoisted(() => ({ session: null as any }));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const session = reactive({ capabilities: null as any });
  mocks.session = session;
  return { useSessionStore: () => session };
});

import SettingsAboutTab from '../SettingsAboutTab.vue';

enableAutoUnmount(afterEach);

function mountTab() {
  return mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(SettingsAboutTab) },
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
  mocks.session.capabilities = {
    api_version: 'v1',
    build_version: '1.2.3',
    features: { streaming: true, ui_state: true, backups: false, companion: true },
  };
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SettingsAboutTab', () => {
  it('shows the app name, versions, and labeled feature tags with on/off states, and links to source and license', async () => {
    const wrapper = mountTab();
    await settle();

    expect(wrapper.find('[data-settings-about]').exists()).toBe(true);
    expect(wrapper.find('[data-about-app-name]').text()).toBe('Chronicles Decree');
    expect(wrapper.find('[data-about-build-version]').text()).toBe('1.2.3');
    expect(wrapper.find('[data-about-api-version]').text()).toBe('v1');

    const features = wrapper.findAll('[data-about-feature]');
    expect(features.map((row) => row.attributes('data-about-feature'))).toEqual([
      'streaming',
      'ui_state',
      'backups',
      'companion',
    ]);
    expect(wrapper.find('[data-about-feature="streaming"]').text()).toContain(
      'Streaming generation',
    );
    expect(wrapper.find('[data-about-feature="streaming"]').text()).toContain('enabled');
    expect(wrapper.find('[data-about-feature="ui_state"]').text()).toContain('UI state sync');
    expect(wrapper.find('[data-about-feature="ui_state"]').text()).toContain('enabled');
    expect(wrapper.find('[data-about-feature="backups"]').text()).toContain('Backups');
    expect(wrapper.find('[data-about-feature="backups"]').text()).toContain('disabled');
    expect(wrapper.find('[data-about-feature="companion"]').text()).toContain(
      'Compression companion',
    );
    expect(wrapper.find('[data-about-feature="companion"]').text()).toContain('enabled');

    expect(wrapper.find('[data-about-unavailable]').exists()).toBe(false);
    expect(wrapper.findAll('a').map((link) => link.attributes('href'))).toEqual([
      'https://github.com/knaces/chronicles_decree',
      'https://github.com/knaces/chronicles_decree/blob/main/LICENSE',
    ]);
    expect(wrapper.find('[data-footer-save]').exists()).toBe(false);
  });

  it('treats missing feature keys as disabled', async () => {
    mocks.session.capabilities = {
      api_version: 'v2',
      build_version: '2.0.0',
      features: { companion: true },
    };
    const wrapper = mountTab();
    await settle();

    expect(wrapper.find('[data-about-feature="streaming"]').text()).toContain('disabled');
    expect(wrapper.find('[data-about-feature="ui_state"]').text()).toContain('disabled');
    expect(wrapper.find('[data-about-feature="backups"]').text()).toContain('disabled');
    expect(wrapper.find('[data-about-feature="companion"]').text()).toContain('enabled');
    expect(wrapper.find('[data-about-api-version]').text()).toBe('v2');
  });

  it('shows the absent state and n/a versions when capabilities are null', async () => {
    mocks.session.capabilities = null;
    const wrapper = mountTab();
    await settle();

    expect(wrapper.find('[data-about-unavailable]').text()).toContain(
      'Waiting for the server.',
    );
    expect(wrapper.find('[data-about-build-version]').text()).toBe('n/a');
    expect(wrapper.find('[data-about-api-version]').text()).toBe('n/a');
    expect(wrapper.find('[data-about-features]').exists()).toBe(false);
    expect(wrapper.findAll('[data-about-feature]')).toHaveLength(0);
    expect(wrapper.findAll('a').map((link) => link.attributes('href'))).toEqual([
      'https://github.com/knaces/chronicles_decree',
      'https://github.com/knaces/chronicles_decree/blob/main/LICENSE',
    ]);
  });
});
