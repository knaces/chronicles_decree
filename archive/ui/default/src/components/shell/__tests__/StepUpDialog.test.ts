// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

const h = vi.hoisted(() => ({
  session: null as any,
}));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const session = reactive({
    stepUpOpen: true,
    stepUpBusy: false,
    stepUpError: null as { message: string; code: string } | null,
    stepUpPasswordRequired: true,
    submitStepUp: vi.fn(async () => true),
    cancelStepUp: vi.fn(),
  });
  h.session = session;
  return { useSessionStore: () => session };
});

import StepUpDialog from '../StepUpDialog.vue';

const DialogStub = {
  name: 'DialogStub',
  inheritAttrs: false,
  props: ['visible'],
  emits: ['update:visible'],
  template: '<div v-if="visible" class="dialog-stub"><slot /></div>',
};

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 4; i++) await Promise.resolve();
}

function mountDialog() {
  return mount(StepUpDialog, {
    attachTo: document.body,
    global: {
      plugins: [openVueTestPlugin],
      stubs: { Dialog: DialogStub },
    },
  });
}

function buttonByText(wrapper: ReturnType<typeof mountDialog>, text: string) {
  const button = wrapper.findAll('button').find((entry) => entry.text().includes(text));
  expect(button).toBeTruthy();
  return button!;
}

enableAutoUnmount(afterEach);

beforeEach(() => {
  h.session.stepUpOpen = true;
  h.session.stepUpBusy = false;
  h.session.stepUpError = null;
  h.session.stepUpPasswordRequired = true;
  h.session.submitStepUp = vi.fn(async () => true);
  h.session.cancelStepUp = vi.fn();
});

describe('StepUpDialog', () => {
  it('renders explanation, focused password input, and disables blank required submit', async () => {
    const wrapper = mountDialog();
    await nextTick();
    await nextTick();
    expect(wrapper.text()).toContain('Verify your session to continue.');
    const input = wrapper.find('#step-up-password');
    expect(input.exists()).toBe(true);
    expect(input.attributes('type')).toBe('password');
    expect(document.activeElement?.id).toBe('step-up-password');
    expect(buttonByText(wrapper, 'Verify').attributes('disabled')).toBeDefined();
  });

  it('submits through Enter and the Verify button and allows passwordless empty submit', async () => {
    const wrapper = mountDialog();
    await nextTick();
    const input = wrapper.find('#step-up-password');
    await input.setValue('secret');
    await nextTick();
    expect(buttonByText(wrapper, 'Verify').attributes('disabled')).toBeUndefined();
    await wrapper.find('form').trigger('submit');
    await flushMicrotasks();
    expect(h.session.submitStepUp).toHaveBeenCalledWith('secret');

    h.session.stepUpPasswordRequired = false;
    await input.setValue('');
    await nextTick();
    expect(wrapper.text()).toContain('no password set');
    expect(buttonByText(wrapper, 'Verify').attributes('disabled')).toBeUndefined();
    await buttonByText(wrapper, 'Verify').trigger('click');
    await flushMicrotasks();
    expect(h.session.submitStepUp).toHaveBeenLastCalledWith('');
  });

  it('shows inline stepUpError and disables controls while busy', async () => {
    h.session.stepUpError = { message: 'Wrong password', code: 'forbidden' };
    const wrapper = mountDialog();
    await nextTick();
    expect(wrapper.find('[role="alert"]').text()).toContain('Wrong password');

    h.session.stepUpBusy = true;
    await nextTick();
    expect(buttonByText(wrapper, 'Verify').attributes('disabled')).toBeDefined();
    expect(buttonByText(wrapper, 'Cancel').attributes('disabled')).toBeDefined();
    const dialog = wrapper.findComponent(DialogStub);
    dialog.vm.$emit('update:visible', false);
    await nextTick();
    expect(h.session.cancelStepUp).not.toHaveBeenCalled();
  });

  it('cancels on button or dialog close and clears the input on close', async () => {
    const wrapper = mountDialog();
    await nextTick();
    await buttonByText(wrapper, 'Cancel').trigger('click');
    expect(h.session.cancelStepUp).toHaveBeenCalledTimes(1);

    await wrapper.find('#step-up-password').setValue('typed');
    h.session.stepUpOpen = false;
    await nextTick();
    h.session.stepUpOpen = true;
    await nextTick();
    expect((wrapper.find('#step-up-password').element as HTMLInputElement).value).toBe('');
    const dialog = wrapper.findComponent(DialogStub);
    dialog.vm.$emit('update:visible', false);
    await nextTick();
    expect(h.session.cancelStepUp).toHaveBeenCalledTimes(2);
  });
});
