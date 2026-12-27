// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount } from '@vue/test-utils';

vi.mock('@/sync', async () => (await import('./connection-test-utils')).createConnectionSyncModule());

import ApiEditor from '../ApiEditor.vue';
import {
  apiFixture,
  chooseProvider,
  clickButton,
  connHarness,
  mountInApp,
  query,
  queryAll,
  resetConnectionHarness,
  secretFixture,
  setInput,
  settle,
} from './connection-test-utils';

enableAutoUnmount(afterEach);

const NAME = 'chatgpt:one';
const account = (over = {}) => ({
  secret_name: NAME, email: 'someone@example.test', signed_in: true, plan_allowed: true, ...over,
});
const attempt = (over = {}) => ({
  id: 'a1', url: 'https://auth.example.test/authorize', state: 'waiting', error: '', secret_name: '', same_computer: true, ...over,
});
const create = { surfaceId: 'connection.editor', entityKind: 'api', entityId: '', extra: { create: '1' } };
const edit = { surfaceId: 'connection.editor', entityKind: 'api', entityId: 'api1' };
const page = { opener: {} as unknown, location: { href: '' }, close: vi.fn() };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  document.body.innerHTML = '';
  resetConnectionHarness();
  page.location.href = '';
  page.close.mockReset();
  vi.spyOn(window, 'open').mockReturnValue(page as unknown as Window);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function look(): Promise<void> {
  await vi.advanceTimersByTimeAsync(1500);
  await settle();
}

describe('ChatGPT plan sign-in', () => {
  it('signs in on the page of OpenAI and pays the API with that account', async () => {
    connHarness.secrets.list.mockResolvedValue([secretFixture('Key')]);
    const { app } = mountInApp(ApiEditor, { context: create });
    await settle();
    await chooseProvider(app, 'chatgpt');
    expect(queryAll('[data-api-secret-name], [data-api-usual-address], [data-api-base-url]')).toHaveLength(0);

    connHarness.chatgpt.start.mockResolvedValue(attempt());
    clickButton('[data-chatgpt-start]');
    await settle();
    expect(connHarness.chatgpt.start).toHaveBeenCalledWith({});
    expect(page.location.href).toBe('https://auth.example.test/authorize');
    expect(page.opener).toBeNull();
    expect(queryAll('[data-chatgpt-address]')).toHaveLength(0);

    connHarness.chatgpt.status.mockResolvedValueOnce(attempt());
    await look();
    connHarness.chatgpt.status.mockResolvedValueOnce(attempt({ state: 'done', secret_name: NAME }));
    connHarness.chatgpt.list.mockResolvedValue({ sign_ins: [account()] });
    await look();
    expect(query('[data-chatgpt-ready]').textContent).toContain('Using ChatGPT plan');
    expect(queryAll('[data-api-field-error]')).toHaveLength(0);

    const saved = apiFixture('api-new', { protocol: 'chatgpt', secret_name: NAME });
    connHarness.apis.create.mockResolvedValueOnce(saved);
    await app.find('[data-footer-save]').trigger('click');
    await settle();
    expect(connHarness.apis.create).toHaveBeenCalledWith(expect.objectContaining({ protocol: 'chatgpt', secret_name: NAME }));
  });

  it('asks for the address of the last page on another device and says what is wrong with it', async () => {
    const { app } = mountInApp(ApiEditor, { context: create });
    await settle();
    await chooseProvider(app, 'chatgpt');
    connHarness.chatgpt.start.mockResolvedValue(attempt({ same_computer: false }));
    clickButton('[data-chatgpt-start]');
    await settle();

    connHarness.chatgpt.finish.mockRejectedValueOnce({ code: 'validation', message: 'Not that address' });
    setInput('[data-chatgpt-address]', 'https://example.test');
    await settle();
    clickButton('[data-chatgpt-finish]');
    await settle();
    expect(query('[data-api-editor]').textContent).toContain('Not that address');

    connHarness.chatgpt.finish.mockResolvedValueOnce(attempt({ state: 'done', secret_name: NAME }));
    connHarness.chatgpt.list.mockResolvedValue({ sign_ins: [account()] });
    setInput('[data-chatgpt-address]', 'http://127.0.0.1:5/auth/callback?code=c');
    await settle();
    clickButton('[data-chatgpt-finish]');
    await settle();
    expect(connHarness.chatgpt.finish).toHaveBeenLastCalledWith('a1', 'http://127.0.0.1:5/auth/callback?code=c');
    expect(queryAll('[data-chatgpt-ready]')).toHaveLength(1);
  });

  it('shows why a sign-in failed and lets the user start again', async () => {
    const { app } = mountInApp(ApiEditor, { context: create });
    await settle();
    await chooseProvider(app, 'chatgpt');
    connHarness.chatgpt.start.mockResolvedValue(attempt());
    clickButton('[data-chatgpt-start]');
    await settle();
    connHarness.chatgpt.status.mockResolvedValueOnce(attempt({ state: 'failed', error: 'The sign-in was declined at ChatGPT' }));
    await look();
    expect(query('[data-api-editor]').textContent).toContain('The sign-in was declined at ChatGPT');
    expect(queryAll('[data-chatgpt-start]')).toHaveLength(1);
  });

  it('signs out of a saved API and renews the same account', async () => {
    connHarness.apis.list.mockResolvedValue([apiFixture('api1', { protocol: 'chatgpt', secret_name: NAME })]);
    connHarness.chatgpt.list.mockResolvedValue({ sign_ins: [account()] });
    mountInApp(ApiEditor, { context: edit });
    await settle();
    connHarness.chatgpt.list.mockResolvedValue({ sign_ins: [account({ signed_in: false, plan_allowed: false })] });
    connHarness.chatgpt.signOut.mockResolvedValue({ confirmed: true });
    clickButton('[data-chatgpt-sign-out]');
    await settle();
    expect(connHarness.chatgpt.signOut).toHaveBeenCalledWith(NAME);

    connHarness.chatgpt.start.mockResolvedValue(attempt());
    clickButton('[data-chatgpt-start]');
    await settle();
    expect(connHarness.chatgpt.start).toHaveBeenCalledWith({ secret_name: NAME });
  });
});
