// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import UApp from '@nuxt/ui/components/App.vue';

const mocks = vi.hoisted(() => ({ session: null as any }));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const session = reactive({
    stepUpBusy: false,
    stepUpPasswordRequired: true,
    stepUpError: null as {
      message: string;
      code?: string;
      status?: number;
      retryAfter?: number;
    } | null,
    loading: false,
    error: null as { message: string } | null,
    submitStepUp: vi.fn(async () => true),
    cancelStepUp: vi.fn(),
    clearStepUpError: vi.fn(() => {
      session.stepUpError = null;
    }),
    logout: vi.fn(async () => true),
  });
  mocks.session = session;
  return { useSessionStore: () => session, useLogoutStore: () => ({ logOut: () => session.logout() }) };
});

import StepUpDialog from '../StepUpDialog.vue';

enableAutoUnmount(afterEach);

beforeEach(() => {
  mocks.session.stepUpBusy = false;
  mocks.session.stepUpPasswordRequired = true;
  mocks.session.stepUpError = null;
  mocks.session.loading = false;
  mocks.session.error = null;
  mocks.session.submitStepUp.mockReset();
  mocks.session.submitStepUp.mockResolvedValue(true);
  mocks.session.cancelStepUp.mockReset();
  mocks.session.clearStepUpError.mockReset();
  mocks.session.clearStepUpError.mockImplementation(() => {
    mocks.session.stepUpError = null;
  });
  mocks.session.logout.mockReset();
  mocks.session.logout.mockResolvedValue(true);
  document.body.innerHTML = '';
});

async function flush(): Promise<void> {
  await nextTick();
  await flushPromises();
}

function mountDialog() {
  const app = mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(StepUpDialog, { open: true }) },
    attachTo: document.body,
  });
  return { app, dialog: app.findComponent(StepUpDialog) };
}

async function mountDialogWithRouter(path = '/step-up') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/login', component: { template: '<div />' } },
      { path: '/step-up', component: { template: '<div />' } },
    ],
  });
  await router.push(path);
  await router.isReady();
  const app = mount(UApp, {
    props: { toaster: null },
    global: { plugins: [router] },
    slots: { default: () => h(StepUpDialog, { open: true }) },
    attachTo: document.body,
  });
  await flush();
  return { app, router };
}

function button(text: string): HTMLButtonElement {
  const match = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
    (entry) => entry.textContent?.trim() === text,
  );
  if (!match) throw new Error(`missing button: ${text}`);
  return match;
}

function press(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

describe('StepUpDialog inline Enter', () => {
  it('submits on the intended password input only', async () => {
    mountDialog();
    await flush();
    const input = document.body.querySelector<HTMLInputElement>(
      'input[name="step-up-password"]',
    );
    expect(input).not.toBeNull();
    input!.value = 'secret';
    input!.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    const enter = press(input!, { key: 'Enter' });
    await flush();
    expect(enter.defaultPrevented).toBe(true);
    expect(mocks.session.submitStepUp).toHaveBeenCalledWith('secret');
  });

  it('ignores IME, modified, already-prevented, and unrelated Enter keys', async () => {
    mountDialog();
    await flush();
    const input = document.body.querySelector<HTMLInputElement>(
      'input[name="step-up-password"]',
    )!;
    input.value = 'secret';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    const composing = press(input, { key: 'Enter', isComposing: true });
    await flush();
    expect(composing.defaultPrevented).toBe(false);
    expect(mocks.session.submitStepUp).not.toHaveBeenCalled();

    const legacy = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(legacy, 'keyCode', { value: 229 });
    input.dispatchEvent(legacy);
    await flush();
    expect(legacy.defaultPrevented).toBe(false);
    expect(mocks.session.submitStepUp).not.toHaveBeenCalled();

    for (const init of [
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
      { shiftKey: true },
    ]) {
      const modified = press(input, { key: 'Enter', ...init });
      await flush();
      expect(modified.defaultPrevented).toBe(false);
      expect(mocks.session.submitStepUp).not.toHaveBeenCalled();
    }

    const prevented = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    prevented.preventDefault();
    input.dispatchEvent(prevented);
    await flush();
    expect(prevented.defaultPrevented).toBe(true);
    expect(mocks.session.submitStepUp).not.toHaveBeenCalled();

    const escape = press(input, { key: 'Escape' });
    await flush();
    expect(escape.defaultPrevented).toBe(false);
    expect(mocks.session.submitStepUp).not.toHaveBeenCalled();
  });

  it('ignores bubbled Enter from interactive controls or contenteditable inside the form', async () => {
    mountDialog();
    await flush();
    const form = document.body.querySelector<HTMLFormElement>('form');
    expect(form).not.toBeNull();

    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Inline action';
    form!.appendChild(button);
    const buttonEnter = press(button, { key: 'Enter' });
    await flush();
    expect(buttonEnter.defaultPrevented).toBe(false);
    expect(mocks.session.submitStepUp).not.toHaveBeenCalled();

    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    editable.tabIndex = 0;
    form!.appendChild(editable);
    const editableEnter = press(editable, { key: 'Enter' });
    await flush();
    expect(editableEnter.defaultPrevented).toBe(false);
    expect(mocks.session.submitStepUp).not.toHaveBeenCalled();

    const input = document.body.querySelector<HTMLInputElement>(
      'input[name="step-up-password"]',
    )!;
    input.value = 'secret';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    const allowed = press(input, { key: 'Enter' });
    await flush();
    expect(allowed.defaultPrevented).toBe(true);
    expect(mocks.session.submitStepUp).toHaveBeenCalledTimes(1);
  });
});

describe('StepUpDialog session store delegation and parity', () => {
  it('delegates empty-password validation to submitStepUp and renders the store error', async () => {
    mountDialog();
    await flush();
    const verify = button('Verify');
    expect(verify.disabled).toBe(false);
    verify.click();
    await flush();
    expect(mocks.session.submitStepUp).toHaveBeenCalledWith('');
    expect(mocks.session.submitStepUp).toHaveBeenCalledTimes(1);

    mocks.session.stepUpError = { message: 'Enter a password.' };
    await flush();
    expect(document.body.querySelector('[data-step-up-error]')?.textContent).toContain(
      'Enter a password.',
    );
    const input = document.body.querySelector<HTMLInputElement>(
      'input[name="step-up-password"]',
    )!;
    input.value = 'secret';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    expect(mocks.session.clearStepUpError).toHaveBeenCalledTimes(1);
    expect(mocks.session.stepUpError).toBeNull();
  });

  it('renders the retry_after wait hint for a throttled step-up error and falls back without it', async () => {
    mocks.session.stepUpError = {
      message: 'too many attempts; try again later',
      code: 'throttled',
      status: 429,
      retryAfter: 45,
    };
    mountDialog();
    await flush();
    const alert = document.body.querySelector('[data-step-up-error]');
    expect(alert?.textContent).toContain('Too many attempts. Try again in 45 seconds.');
    expect(alert?.textContent).not.toContain('too many attempts; try again later');

    mocks.session.stepUpError = {
      message: 'too many attempts; try again later',
      code: 'throttled',
      status: 429,
    };
    await flush();
    expect(document.body.querySelector('[data-step-up-error]')?.textContent).toContain(
      'too many attempts; try again later',
    );
  });

  it('shows the passwordless hint and allows blank submit when no password is known', async () => {
    mocks.session.stepUpPasswordRequired = false;
    mountDialog();
    await flush();
    expect(document.body.querySelector('[data-step-up-passwordless]')?.textContent).toContain(
      'This account has no password set',
    );
    const verify = button('Verify');
    expect(verify.disabled).toBe(false);
    verify.click();
    await flush();
    expect(mocks.session.submitStepUp).toHaveBeenCalledWith('');
  });

  it('disables verify, cancel, and different-account actions only while busy', async () => {
    mountDialog();
    await flush();
    expect(button('Verify').disabled).toBe(false);
    expect(button('Cancel').disabled).toBe(false);
    expect(button('Use a different account').disabled).toBe(false);

    mocks.session.stepUpBusy = true;
    await flush();
    expect(button('Verify').disabled).toBe(true);
    expect(button('Cancel').disabled).toBe(true);
    expect(button('Use a different account').disabled).toBe(true);
    const input = document.body.querySelector<HTMLInputElement>(
      'input[name="step-up-password"]',
    )!;
    expect(input.disabled).toBe(true);
    button('Use a different account').click();
    await flush();
    expect(mocks.session.logout).not.toHaveBeenCalled();
  });

  it('uses the shared different-account logout flow and replaces to /login', async () => {
    const { router } = await mountDialogWithRouter();
    const switchButton = document.body.querySelector<HTMLButtonElement>(
      '[data-step-up-different-account]',
    )!;
    expect(switchButton).not.toBeNull();
    switchButton.click();
    await flush();
    expect(mocks.session.logout).toHaveBeenCalledTimes(1);
    expect(router.currentRoute.value.path).toBe('/login');
  });

  it('reports a different-account logout failure inline', async () => {
    mocks.session.logout.mockImplementation(async () => {
      mocks.session.error = { message: 'Network down' };
      return false;
    });
    mountDialog();
    await flush();
    document.body.querySelector<HTMLButtonElement>('[data-step-up-different-account]')!.click();
    await flush();
    expect(mocks.session.logout).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector('[data-step-up-error]')?.textContent).toContain(
      'Network down',
    );
  });
});
