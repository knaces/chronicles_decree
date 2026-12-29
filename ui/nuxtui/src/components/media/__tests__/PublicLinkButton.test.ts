// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import PublicLinkButton from '../PublicLinkButton.vue';

const mocks = vi.hoisted(() => ({ create: vi.fn(), copy: vi.fn(async () => true) }));
vi.mock('@/components/context/context-helpers', () => ({ copyToClipboard: mocks.copy }));
vi.mock('@/stores/publicLinks', () => ({
  usePublicLinksStore: () => ({ allowed: true, load: vi.fn(), create: mocks.create }),
}));

function form() {
  return mount(PublicLinkButton, {
    props: { kind: 'chat', ownerId: 'chat', mediaId: 'a' },
    global: { stubs: { UPopover: { template: '<div><slot name="content" /></div>' } } },
  });
}

it('clears old copy feedback on expiry edits and rechecks a date after midnight', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 0, 1, 12));
  const wrapper = form();
  try {
    mocks.create.mockResolvedValue({ path: '/picture/new' });
    const create = wrapper.get('[data-public-link-create]');
    await create.trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('Copied.');
    await wrapper.get('input[type=date]').setValue('2026-01-02');
    expect(wrapper.text()).not.toContain('Copied.');
    expect(wrapper.text()).toContain('Settings > Shared');
    vi.setSystemTime(new Date(2026, 0, 3));
    await create.trigger('click');
    expect(mocks.create).toHaveBeenCalledOnce();
    expect(wrapper.text()).toContain('Choose a date ahead');
  } finally {
    wrapper.unmount();
    vi.useRealTimers();
    vi.clearAllMocks();
  }
});

it('ignores late links after leaving the picture', async () => {
  let finish!: (result: { path: string }) => void;
  mocks.create.mockReturnValueOnce(new Promise<{ path: string }>((resolve) => { finish = resolve; }));
  const wrapper = form();
  await wrapper.get('[data-public-link-create]').trigger('click');
  expect(mocks.create).toHaveBeenCalledOnce();
  await wrapper.setProps({ mediaId: 'b' });
  finish({ path: '/picture/a' });
  await flushPromises();
  expect(mocks.copy).not.toHaveBeenCalled();
  expect(wrapper.find('[data-public-link-address]').exists()).toBe(false);
  expect(wrapper.text()).not.toContain('Copied.');
  wrapper.unmount();
});
