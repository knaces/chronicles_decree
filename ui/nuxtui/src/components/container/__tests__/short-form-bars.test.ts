// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import ConfigFormShell from '@/components/config-form/ConfigFormShell.vue';
import SettingsTabPanel from '@/components/settings/SettingsTabPanel.vue';
import ContainerBody from '../ContainerBody.vue';
import { SHORT_FORM_MEDIA_QUERY } from '../short-form';

enableAutoUnmount(afterEach);
afterEach(() => vi.unstubAllGlobals());

/** A window that can become short and tall again. */
function stubWindow(): (short: boolean) => Promise<void> {
  const query = Object.assign(new EventTarget(), { matches: false, media: SHORT_FORM_MEDIA_QUERY });
  const other = Object.assign(new EventTarget(), { matches: false, media: '' });
  vi.stubGlobal('matchMedia', (media: string) => (media === SHORT_FORM_MEDIA_QUERY ? query : other));
  return async (short) => {
    query.matches = short;
    query.dispatchEvent(Object.assign(new Event('change'), { matches: short }));
    await nextTick();
    await nextTick();
  };
}

describe('ShortFormBars', () => {
  it('moves the bars into the scrolling body and back; Save stays outside', async () => {
    const setShort = stubWindow();
    mount(UApp, {
      props: { toaster: null },
      slots: {
        default: () =>
          h(ConfigFormShell, { tab: 'scroll', loading: false, stale: true }, {
            // A body inside the form's body does not take the bars.
            default: () => h(SettingsTabPanel, { 'data-profile-body': '' }, () => h(ContainerBody, null, () => 'Fields')),
            footer: () => h('footer', { 'data-footer': '' }, 'Save'),
          }),
      },
      attachTo: document.body,
    });
    await nextTick();
    const body = document.querySelector('[data-profile-body]')!;
    const bar = document.querySelector('[data-profile-notices]')!;
    expect(body.contains(bar)).toBe(false);

    await setShort(true);
    expect(document.querySelector('[data-profile-notices]')).toBe(bar);
    expect(bar.parentElement!.parentElement).toBe(body);
    expect(body.firstElementChild).toBe(bar.parentElement);
    expect(body.contains(document.querySelector('[data-footer]'))).toBe(false);

    await setShort(false);
    expect(bar.isConnected).toBe(true);
    expect(body.contains(bar)).toBe(false);
    expect(bar.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
