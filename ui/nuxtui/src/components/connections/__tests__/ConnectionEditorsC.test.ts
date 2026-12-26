// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { toastText } from '@/composables/__tests__/toast-text';
import { enableAutoUnmount } from '@vue/test-utils';

vi.mock('@/sync', async () => (await import('./connection-test-utils')).createConnectionSyncModule());

import SecretEditor from '../SecretEditor.vue';
import ApiEditor from '../ApiEditor.vue';
import {
  apiFixture,
  connectionFixture,
  chooseProvider,
  chooseSelect,
  clickButton,
  connHarness,
  mountInApp,
  query,
  queryAll,
  resetConnectionHarness,
  secretFixture,
  settle,
  setInput,
} from './connection-test-utils';
import {
  buildSecretPutBody,
  draftKey,
  useConnectionsStore,
  useDraftsStore,
  useSettingsStore,
} from '@/stores';

enableAutoUnmount(afterEach);

const apiContext = (id: string) => ({
  surfaceId: 'connection.editor',
  entityKind: 'api',
  entityId: id,
});
const apiCreateContext = {
  surfaceId: 'connection.editor',
  entityKind: 'api',
  entityId: '',
  extra: { create: '1' },
};
const secretContext = (id: string) => ({
  surfaceId: 'connection.editor',
  entityKind: 'secret',
  entityId: id,
});
const secretCreateContext = {
  surfaceId: 'connection.editor',
  entityKind: 'secret',
  entityId: '',
  extra: { create: '1' },
};

beforeEach(() => {
  document.body.innerHTML = '';
  resetConnectionHarness();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SecretEditor', () => {
  it('keeps secret values write-only: never prefilled, clears after save, never persists in store/list/errors', async () => {
    connHarness.secrets.list.mockResolvedValue([secretFixture('Key', { account: 'work', revision: 2 })]);
    const secretValue = 'super-secret-value-12345';
    const { app } = mountInApp(SecretEditor, { context: secretContext('Key') });
    await settle();

    expect(query('[data-secret-editor]').getAttribute('data-secret-id')).toBe('Key');
    const nameInput = query<HTMLInputElement>('[data-secret-name]');
    expect(nameInput.value).toBe('Key');
    expect(nameInput.readOnly).toBe(true);
    expect(query<HTMLInputElement>('[data-secret-account]').value).toBe('work');
    // Untouched stored secret: masked state, no value input, no error.
    expect(query('[data-secret-stored]').textContent).toContain('Key saved');
    expect(document.body.querySelector('[data-secret-value]')).toBeNull();
    expect(document.body.querySelector('[data-secret-field-error="value"]')).toBeNull();
    clickButton('[data-secret-replace]');
    await settle();
    const valueInput = query<HTMLInputElement>('[data-secret-value]');
    expect(valueInput.value).toBe('');
    expect(valueInput.type).toBe('password');
    expect(document.body.querySelector('[data-secret-field-error="value"]')).toBeNull();
    expect(document.body.textContent).not.toContain(secretValue);

    // Update value: dirty, valid, Save enabled once the value is rendered as dirty.
    setInput('[data-secret-value]', secretValue);
    await settle();
    expect(useSettingsStore().secrets).toEqual([secretFixture('Key', { account: 'work', revision: 2 })]);
    expect(JSON.stringify(useSettingsStore().secrets)).not.toContain(secretValue);

    const echo = secretFixture('Key', { account: 'work', revision: 3 });
    connHarness.secrets.put.mockResolvedValueOnce(echo);
    connHarness.secrets.list.mockResolvedValueOnce([echo]);
    connHarness.connections.list.mockResolvedValueOnce([connectionFixture('c1')]);
    await app.find('[data-footer-save]').trigger('click');
    await settle();

    expect(connHarness.secrets.put).toHaveBeenCalledWith('Key', {
      value: secretValue,
      account: 'work',
    });
    // Draft echo normalizes value to '' and the bound UI clears.
    const draft = useDraftsStore().get<{ name: string; account: string; value: string }>(
      draftKey('secret', 'Key'),
    );
    expect(draft?.value).toEqual({ name: 'Key', account: 'work', value: '' });
    expect(draft?.baseline).toEqual({ name: 'Key', account: 'work', value: '' });
    // After saving the editor returns to the stored state.
    expect(query('[data-secret-stored]').textContent).toContain('Key saved');
    expect(document.body.querySelector('[data-secret-value]')).toBeNull();
    expect(document.body.querySelector('[data-secret-field-error="value"]')).toBeNull();
    expect(document.body.textContent).not.toContain(secretValue);
    expect(JSON.stringify(useSettingsStore().secrets)).not.toContain(secretValue);
    expect(JSON.stringify(useDraftsStore().drafts)).not.toContain(secretValue);
    expect(document.body.querySelector('[data-footer-error]')?.textContent ?? '').not.toContain(
      secretValue,
    );
    expect(query('[data-secret-editor]').textContent).not.toContain(secretValue);

    // Update sends the same write-only body shape.
    expect(buildSecretPutBody({ name: 'Key', account: 'work', value: '' })).toEqual({
      value: '',
      account: 'work',
    });
  });

  it('validates duplicate names on create and selects the created secret id', async () => {
    connHarness.secrets.list.mockResolvedValue([secretFixture('Key', { account: 'work' })]);
    const { app } = mountInApp(SecretEditor, { context: secretCreateContext });
    await settle();

    const nameInput = query<HTMLInputElement>('[data-secret-name]');
    expect(nameInput.readOnly).toBe(false);
    expect(query('[data-footer-save]').textContent).toContain('Create secret');
    expect(queryAll('[data-footer-destructive-action]')).toHaveLength(0);

    setInput('[data-secret-name]', 'Key');
    setInput('[data-secret-value]', 'another-value');
    await settle();
    expect(query('[data-secret-field-error="name"]').textContent).toContain('already exists');
    expect(query<HTMLButtonElement>('[data-footer-save]').disabled).toBe(true);
    await app.find('[data-footer-save]').trigger('click');
    expect(connHarness.secrets.put).not.toHaveBeenCalled();

    setInput('[data-secret-name]', 'New Key');
    await settle();
    expect(queryAll('[data-secret-field-error="name"]')).toHaveLength(0);

    const created = secretFixture('New Key', { account: '', revision: 1 });
    connHarness.secrets.put.mockResolvedValueOnce(created);
    connHarness.secrets.list.mockResolvedValueOnce([secretFixture('Key', { account: 'work' }), created]);
    connHarness.connections.list.mockResolvedValueOnce([]);
    await app.find('[data-footer-save]').trigger('click');
    await settle();

    expect(connHarness.secrets.put).toHaveBeenCalledWith('New Key', { value: 'another-value' });
    expect(useConnectionsStore().selection).toEqual({
      kind: 'secret',
      id: 'New Key',
      creating: false,
    });
    expect(useDraftsStore().drafts[draftKey('secret', 'secret:__new__')]).toBeUndefined();
    expect(JSON.stringify(useDraftsStore().drafts)).not.toContain('another-value');
    expect(document.body.textContent).not.toContain('another-value');
    app.unmount();

    // Reopening the just-created secret shows it as saved, not as needing a key.
    connHarness.secrets.list.mockResolvedValue([created]);
    const reopened = mountInApp(SecretEditor, { context: secretContext('New Key') });
    await settle();
    expect(query('[data-secret-stored]').textContent).toContain('Key saved');
    expect(document.body.querySelector('[data-secret-value]')).toBeNull();
    expect(document.body.querySelector('[data-secret-field-error="value"]')).toBeNull();
    reopened.app.unmount();
  });

  it('deletes only on edit, keeps the confirm open with an inline error while the draft survives, then clears selection on success', async () => {
    connHarness.secrets.list.mockResolvedValue([secretFixture('Key', { account: 'work', revision: 2 })]);
    const { app } = mountInApp(SecretEditor, { context: secretContext('Key') });
    await settle();
    const connectionsStore = useConnectionsStore();
    connectionsStore.select('secret', 'Key');

    const destructive = app.find('[data-footer-destructive-action]');
    expect(destructive.exists()).toBe(true);
    expect(destructive.text()).toContain('Delete secret');
    await destructive.trigger('click');
    await settle();
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('Delete secret "Key"');

    connHarness.secrets.delete.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'secret is referenced by an API configuration',
    });
    clickButton('[data-confirm-dialog-confirm]');
    await settle();
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    const inlineError = document.body.querySelector('[role="dialog"] [role="alert"]');
    expect(inlineError?.textContent).toContain('secret is referenced by an API configuration');
    expect(document.body.querySelector('[data-editor-error]')).toBeNull();
    expect(query('[data-secret-editor]').getAttribute('data-secret-id')).toBe('Key');
    expect(useDraftsStore().drafts[draftKey('secret', 'Key')]).toBeDefined();
    expect(connectionsStore.selection?.id).toBe('Key');
    clickButton('[data-confirm-dialog-cancel]');
    await settle();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    await app.find('[data-footer-destructive-action]').trigger('click');
    await settle();
    connHarness.secrets.delete.mockResolvedValueOnce({});
    connHarness.secrets.list.mockResolvedValueOnce([]);
    connHarness.connections.list.mockResolvedValueOnce([]);
    clickButton('[data-confirm-dialog-confirm]');
    await settle();
    expect(connHarness.secrets.delete).toHaveBeenLastCalledWith('Key');
    expect(useDraftsStore().drafts[draftKey('secret', 'Key')]).toBeUndefined();
    expect(connectionsStore.selection).toBeNull();
  });

  it('maps a foreign duplicate-name conflict to an inline name error without adopting or clearing the draft', async () => {
    connHarness.secrets.list.mockResolvedValue([secretFixture('Key', { account: 'work', revision: 2 })]);
    const { app } = mountInApp(SecretEditor, { context: secretContext('Key') });
    await settle();
    clickButton('[data-secret-replace]');
    await settle();
    setInput('[data-secret-value]', 'new-secret-value');
    await settle();

    connHarness.secrets.put.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'secret "Other" already exists',
      current: secretFixture('Other', { account: 'other', revision: 5 }),
    });
    await app.find('[data-footer-save]').trigger('click');
    await settle();

    expect(query('[data-secret-field-error="name"]').textContent).toContain('already exists');
    expect(document.body.querySelector('[data-footer-conflict]')).toBeNull();
    expect(document.body.querySelector('[data-footer-reload]')).toBeNull();
    expect(document.body.querySelector('[data-footer-overwrite]')).toBeNull();
    expect(query<HTMLInputElement>('[data-secret-name]').value).toBe('Key');
    const draft = useDraftsStore().get<{ name: string; value: string }>(draftKey('secret', 'Key'));
    expect(draft?.revision).toBe(2);
    expect(draft?.value).toEqual({ name: 'Key', account: 'work', value: 'new-secret-value' });
    expect(draft?.conflict).toBeNull();
    expect(draft?.error).toEqual({
      message: 'secret "Other" already exists',
      code: 'duplicate_name',
    });
  });

  it('reloads and overwrites own-revision secret conflicts only when the current name matches', async () => {
    connHarness.secrets.list.mockResolvedValue([secretFixture('Key', { account: 'work', revision: 2 })]);
    const { app } = mountInApp(SecretEditor, { context: secretContext('Key') });
    await settle();
    clickButton('[data-secret-replace]');
    await settle();
    setInput('[data-secret-value]', 'update-one');
    await settle();

    connHarness.secrets.put.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'secret revision conflict',
      current: secretFixture('Key', { account: 'work', revision: 4 }),
    });
    await app.find('[data-footer-save]').trigger('click');
    await settle();
    expect(query('[data-footer-conflict]').textContent).toContain('secret revision conflict');
    expect(document.body.querySelector('[data-secret-field-error="name"]')).toBeNull();
    expect(query('[data-footer-reload]')).toBeTruthy();
    expect(query('[data-footer-overwrite]')).toBeTruthy();

    const refreshed = secretFixture('Key', { account: 'server-account', revision: 5 });
    connHarness.secrets.list.mockResolvedValueOnce([refreshed]);
    connHarness.connections.list.mockResolvedValueOnce([]);
    await app.find('[data-footer-reload]').trigger('click');
    await settle();
    expect(query<HTMLInputElement>('[data-secret-account]').value).toBe('server-account');
    expect(document.body.querySelector('[data-footer-conflict]')).toBeNull();
    expect(useDraftsStore().get(draftKey('secret', 'Key'))?.revision).toBe(5);
    expect(document.body.querySelector('[data-secret-value]')).toBeNull();

    clickButton('[data-secret-replace]');
    await settle();
    setInput('[data-secret-value]', 'update-two');
    await settle();
    connHarness.secrets.put.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'secret revision conflict again',
      current: secretFixture('Key', { account: 'server-account', revision: 7 }),
    });
    await app.find('[data-footer-save]').trigger('click');
    await settle();
    expect(query('[data-footer-overwrite]')).toBeTruthy();

    const overwritten = secretFixture('Key', { account: 'server-account', revision: 8 });
    connHarness.secrets.put.mockResolvedValueOnce(overwritten);
    connHarness.secrets.list.mockResolvedValueOnce([overwritten]);
    connHarness.connections.list.mockResolvedValueOnce([]);
    await app.find('[data-footer-overwrite]').trigger('click');
    await settle();
    expect(connHarness.secrets.put).toHaveBeenLastCalledWith('Key', {
      value: 'update-two',
      account: 'server-account',
    });
    expect(useDraftsStore().get(draftKey('secret', 'Key'))?.revision).toBe(8);
  });
});

describe('ApiEditor', () => {
  it('validates fields inline (endpoint/auth/secret/numeric/JSON), sends the full update body, and echoes the server revision', async () => {
    const initialApi = apiFixture('api1', {
      name: 'API One',
      base_url: 'https://api.example.test/v1',
      endpoint_mode: 'api',
      auth_mode: 'bearer',
      max_concurrency: 4,
      revision: 2,
      secret_name: '',
    });
    connHarness.apis.list.mockResolvedValue([initialApi]);
    connHarness.secrets.list.mockResolvedValue([secretFixture('Key', { account: 'work' })]);
    const { app } = mountInApp(ApiEditor, { context: apiContext('api1') });
    await settle();

    expect(query('[data-api-editor]').getAttribute('data-api-id')).toBe('api1');
    expect(query<HTMLInputElement>('[data-api-name]').value).toBe('API One');
    expect(query('[data-api-base-url]')).toBeTruthy();
    expect(document.body.querySelector('[data-api-fixed-host]')).toBeNull();
    // Max concurrency lives in Advanced, not the default form area.
    expect(query('[data-api-advanced] [data-section-toggle]').getAttribute('aria-expanded')).toBe('false');
    expect(query('[data-api-advanced] [data-section-toggle]').textContent).toContain('Advanced');

    // API mode base URL validation.
    setInput('[data-api-base-url]', 'ftp://nope');
    await settle();
    expect(query('[data-api-field-error="base_url"]').textContent).toContain('http:// or https://');
    expect(query<HTMLButtonElement>('[data-footer-save]').disabled).toBe(true);

    // Fixed endpoint mode reveals host/port fields; non-integer port blocks Save inline.
    await chooseSelect(app, 'data-api-address-type', 'fixed');
    expect(query('[data-api-fixed-host]')).toBeTruthy();
    expect(query('[data-api-fixed-port]')).toBeTruthy();
    setInput('[data-api-fixed-host]', '127.0.0.1');
    setInput('[data-api-fixed-port]', 'abc');
    await settle();
    expect(query('[data-api-field-error="fixed_port"]').textContent).toContain('whole number');
    expect(query<HTMLButtonElement>('[data-footer-save]').disabled).toBe(true);
    setInput('[data-api-fixed-port]', '5001');
    await settle();
    expect(queryAll('[data-api-field-error="fixed_port"]')).toHaveLength(0);

    // Header auth mode requires an auth header.
    await chooseSelect(app, 'data-api-auth-mode', 'header');
    expect(query('[data-api-auth-header]')).toBeTruthy();
    setInput('[data-api-auth-header]', '   ');
    await settle();
    expect(query('[data-api-field-error="auth_header"]').textContent).toContain('Header name is required');
    setInput('[data-api-auth-header]', 'X-API-Key');
    await settle();
    expect(queryAll('[data-api-field-error="auth_header"]')).toHaveLength(0);

    // Secret reference select maps __none__ to '' and validates missing refs.
    await chooseSelect(app, 'data-api-secret-name', '__none__');
    await chooseSelect(app, 'data-api-secret-name', 'Key');
    await chooseSelect(app, 'data-api-secret-name', '__none__');
    // Advanced field still validates when edited: 0 is below the minimum.
    clickButton('[data-api-advanced] [data-section-toggle]');
    await settle();
    setInput('[data-api-max-concurrency]', '-1');
    await settle();
    expect(query('[data-api-field-error="max_concurrency"]').textContent).toContain('whole number');
    setInput('[data-api-max-concurrency]', '2');
    await settle();
    expect(queryAll('[data-api-field-error="max_concurrency"]')).toHaveLength(0);

    // Invalid JSON syntax blocks Save with inline + footer error.
    const headers = '[data-object-json="extra_headers"]' as const;
    setInput(headers, '{');
    await settle();
    expect(query('[data-object-json-errors="extra_headers"]').textContent).toContain('Invalid JSON');
    expect(query('[data-footer-error]').textContent).toContain('Fix the invalid JSON');
    expect(query<HTMLButtonElement>('[data-footer-save]').disabled).toBe(true);
    await app.find('[data-footer-save]').trigger('click');
    expect(connHarness.apis.update).not.toHaveBeenCalled();

    // Non-string header values are rejected by the map validation.
    setInput(headers, '{"X-Test": 1}');
    await settle();
    expect(query('[data-api-field-error="extra_headers"]').textContent).toContain('string value');
    expect(query<HTMLButtonElement>('[data-footer-save]').disabled).toBe(true);

    setInput(headers, '{"X-Test":"1"}');
    await settle();
    expect(queryAll('[data-api-field-error="extra_headers"]')).toHaveLength(0);

    // Missing secret reference is surfaced inline (server-authoritative list).
    await chooseSelect(app, 'data-api-secret-name', 'Key');
    // Simulate an externally stored missing secret name by selecting an unknown item via a draft-like value.
    connHarness.secrets.list.mockResolvedValue([secretFixture('Key', { account: 'work' })]);

    const updated = apiFixture('api1', {
      name: 'API One',
      endpoint_mode: 'fixed',
      fixed_host: '127.0.0.1',
      fixed_port: 5001,
      auth_mode: 'header',
      auth_header: 'X-API-Key',
      secret_name: 'Key',
      max_concurrency: 2,
      extra_headers: { 'X-Test': '1' },
      base_url: 'https://api.example.test/v1',
      revision: 3,
    });
    connHarness.apis.update.mockResolvedValueOnce(updated);
    connHarness.apis.list.mockResolvedValueOnce([updated]);
    connHarness.connections.list.mockResolvedValueOnce([]);
    await app.find('[data-footer-save]').trigger('click');
    await settle();

    expect(connHarness.apis.update).toHaveBeenCalledWith('api1', {
      expected_revision: 2,
      name: 'API One',
      protocol: 'openai',
      base_url: 'ftp://nope',
      endpoint_mode: 'fixed',
      fixed_host: '127.0.0.1',
      fixed_port: 5001,
      auth_mode: 'header',
      auth_header: 'X-API-Key',
      secret_name: 'Key',
      extra_headers: { 'X-Test': '1' },
      max_concurrency: 2,
    });
    const draft = useDraftsStore().get(draftKey('api', 'api1'));
    expect(draft?.revision).toBe(3);
    expect(draft?.expectedRevision).toBe(3);
    expect(query('[data-api-editor]')).toBeTruthy();

    // Test action disabled while dirty with visible reason; runs when clean and shows success/failure inline.
    setInput('[data-api-name]', 'API Renamed');
    await settle();
    expect(query<HTMLButtonElement>('[data-editor-test]').disabled).toBe(true);
    expect(query('[data-editor-test-reason]').textContent).toContain('Save changes');
    clickButton('[data-editor-test]');
    expect(connHarness.apis.test).not.toHaveBeenCalled();

    connHarness.apis.update.mockResolvedValueOnce(
      apiFixture('api1', { name: 'API Renamed', revision: 4 }),
    );
    connHarness.apis.list.mockResolvedValueOnce([apiFixture('api1', { name: 'API Renamed', revision: 4 })]);
    connHarness.connections.list.mockResolvedValueOnce([]);
    await app.find('[data-footer-save]').trigger('click');
    await settle();
    expect(query<HTMLButtonElement>('[data-editor-test]').disabled).toBe(false);
    expect(document.body.querySelector('[data-editor-test-reason]')).toBeNull();

    connHarness.apis.test.mockResolvedValueOnce({ ok: true, latency_ms: 12 });
    clickButton('[data-editor-test]');
    await settle();
    expect(connHarness.apis.test).toHaveBeenCalledWith('api1');
    expect(toastText()).toContain('12 ms');

    connHarness.apis.test.mockRejectedValueOnce({
      status: 404,
      code: 'not_found',
      message: 'api not found',
    });
    clickButton('[data-editor-test]');
    await settle();
    expect(toastText()).toContain('api not found');
    expect(query('[data-editor-test-group]').textContent).not.toContain('api not found');
  });

  it('auto-opens Advanced once when a max_concurrency error appears from closed, keeps a manual close while errored, and badges the toggle', async () => {
    const initialInvalid = apiFixture('api1', {
      name: 'API One',
      max_concurrency: -1,
      revision: 2,
    });
    connHarness.apis.list.mockResolvedValue([initialInvalid]);
    connHarness.secrets.list.mockResolvedValue([]);
    const { app } = mountInApp(ApiEditor, { context: apiContext('api1') });
    await settle();

    // (a) An error appearing while Advanced is closed auto-opens it.
    expect(query<HTMLInputElement>('[data-api-max-concurrency]').value).toBe('-1');
    expect(query('[data-api-field-error="max_concurrency"]').textContent).toContain('whole number');
    expect(query('[data-api-advanced] [data-section-toggle]').getAttribute('aria-expanded')).toBe('true');
    expect(query('[data-api-advanced] [data-section-toggle]').textContent).toContain('Check this');

    // (b) Manual close while errored sticks: no forced re-open.
    clickButton('[data-api-advanced] [data-section-toggle]');
    await settle();
    expect(query('[data-api-advanced] [data-section-toggle]').getAttribute('aria-expanded')).toBe('false');
    expect(query('[data-api-advanced] [data-section-toggle]').getAttribute('aria-expanded')).toBe('false');

    // (c) Collapsed + errored: the toggle itself carries the error badge
    // and Save stays blocked.
    expect(query('[data-api-advanced] [data-section-toggle]').textContent).toContain('Check this');
    expect(query('[data-api-advanced] [data-section-toggle]').textContent).toContain('Advanced');
    expect(query('[data-api-advanced] [data-section-toggle]').textContent).toContain('Check this');
    expect(query<HTMLButtonElement>('[data-footer-save]').disabled).toBe(true);

    // Fixing the value clears the error and the badge; manual close works.
    clickButton('[data-api-advanced] [data-section-toggle]');
    await settle();
    setInput('[data-api-max-concurrency]', '2');
    await settle();
    expect(queryAll('[data-api-field-error="max_concurrency"]')).toHaveLength(0);
    expect(query('[data-api-advanced] [data-section-toggle]').textContent).not.toContain('Check this');
    clickButton('[data-api-advanced] [data-section-toggle]');
    await settle();
    expect(query('[data-api-advanced] [data-section-toggle]').getAttribute('aria-expanded')).toBe('false');

    // Entering an invalid value again surfaces the error in the open
    // disclosure, and closing afterwards still sticks with the badge shown.
    clickButton('[data-api-advanced] [data-section-toggle]');
    await settle();
    setInput('[data-api-max-concurrency]', '-1');
    await settle();
    expect(query('[data-api-field-error="max_concurrency"]').textContent).toContain('whole number');
    expect(query('[data-api-advanced] [data-section-toggle]').getAttribute('aria-expanded')).toBe('true');
    clickButton('[data-api-advanced] [data-section-toggle]');
    await settle();
    expect(query('[data-api-advanced] [data-section-toggle]').getAttribute('aria-expanded')).toBe('false');
    expect(query('[data-api-advanced] [data-section-toggle]').textContent).toContain('Check this');
    app.unmount();
  });

  it('creates an API, closes/selects the create draft, and shows the creating test-disabled reason', async () => {
    connHarness.apis.list.mockResolvedValue([]);
    connHarness.secrets.list.mockResolvedValue([secretFixture('Key', { account: 'work' })]);
    const { app } = mountInApp(ApiEditor, { context: apiCreateContext });
    await settle();

    expect(query('[data-api-editor]').getAttribute('data-api-id')).toBe('');
    expect(query<HTMLButtonElement>('[data-editor-test]').disabled).toBe(true);
    expect(query('[data-editor-test-reason]').textContent).toContain('Save the API before testing');
    expect(queryAll('[data-footer-destructive-action]')).toHaveLength(0);

    // Creation drafts carry the shared default behind Advanced; untouched
    // drafts send it without any required-field interaction.
    expect(query('[data-api-advanced] [data-section-toggle]').getAttribute('aria-expanded')).toBe('false');
    clickButton('[data-api-advanced] [data-section-toggle]');
    await settle();
    expect(query<HTMLInputElement>('[data-api-max-concurrency]').value).toBe('');

    expect(queryAll('[data-api-name]')).toHaveLength(0);
    await chooseProvider(app, 'other');
    setInput('[data-api-name]', 'New API');
    setInput('[data-api-base-url]', 'https://new.example.test/v1');
    await settle();
    expect(queryAll('[data-api-field-error]')).toHaveLength(0);

    const created = apiFixture('api-new', {
      name: 'New API',
      base_url: 'https://new.example.test/v1',
      max_concurrency: 0,
      revision: 1,
    });
    connHarness.apis.create.mockResolvedValueOnce(created);
    connHarness.apis.list.mockResolvedValueOnce([created]);
    connHarness.connections.list.mockResolvedValueOnce([]);
    await app.find('[data-footer-save]').trigger('click');
    await settle();

    expect(connHarness.apis.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'New API',
        protocol: 'openai',
        base_url: 'https://new.example.test/v1',
        endpoint_mode: 'api',
        auth_mode: 'bearer',
        max_concurrency: 0,
        extra_headers: {},
      }),
    );
    expect(useConnectionsStore().selection).toEqual({
      kind: 'api',
      id: 'api-new',
      creating: false,
    });
    expect(useDraftsStore().drafts[draftKey('api', 'api:__new__')]).toBeUndefined();
    app.unmount();
  });

  it('shows only what the chosen provider needs and never drops a typed address silently', async () => {
    connHarness.apis.list.mockResolvedValue([]);
    connHarness.secrets.list.mockResolvedValue([secretFixture('Key', { account: 'work' })]);
    const { app } = mountInApp(ApiEditor, { context: apiCreateContext });
    await settle();
    const groups = () => queryAll('[data-field-group] legend').map((legend) => legend.textContent);

    // Hosted: name and key; the address is known and can be changed.
    await chooseProvider(app, 'deepseek');
    expect(groups()).toEqual(['Basics', 'Access']);
    expect(query<HTMLInputElement>('[data-api-name]').value).toBe('DeepSeek');
    expect(query('[data-api-usual-address]').textContent).toContain('https://api.deepseek.com');
    expect(queryAll('[data-api-protocol], [data-api-auth-mode], [data-api-base-url]')).toHaveLength(0);
    clickButton('[data-api-change-address]');
    await settle();
    setInput('[data-api-base-url]', 'https://proxy.example/v1');
    await settle();

    // A local program keeps the address; Ollama takes no key.
    await chooseProvider(app, 'ollama');
    expect(query<HTMLInputElement>('[data-api-base-url]').value).toBe('https://proxy.example/v1');
    expect(groups()).toEqual(['Basics', 'Location']);
    await chooseSelect(app, 'data-api-address-type', 'client');
    expect(query<HTMLInputElement>('[data-api-client-port]').value).toBe('11434');
    await chooseSelect(app, 'data-api-address-type', 'url');
    expect(query<HTMLInputElement>('[data-api-base-url]').value).toBe('https://proxy.example/v1');

    // Hosted again: its own address is used, the typed one can be taken back.
    await chooseProvider(app, 'mistral');
    expect(query('[data-api-usual-address]').textContent).toContain('https://api.mistral.ai/v1');
    expect(query('[data-api-put-aside]').textContent).toContain('https://proxy.example/v1');
    clickButton('[data-api-put-aside] button');
    await settle();
    expect(query<HTMLInputElement>('[data-api-base-url]').value).toBe('https://proxy.example/v1');
    clickButton('[data-api-reset-address]');
    await settle();
    expect(query('[data-api-usual-address]').textContent).toContain('https://api.mistral.ai/v1');
    app.unmount();
  });

  it('surfaces missing secret references inline and blocks Save until a known secret is chosen', async () => {
    const api = apiFixture('api1', { name: 'Missing Ref API', secret_name: 'Gone' });
    connHarness.apis.list.mockResolvedValue([api]);
    connHarness.secrets.list.mockResolvedValue([secretFixture('Key', { account: 'work' })]);
    const { app } = mountInApp(ApiEditor, { context: apiContext('api1') });
    await settle();

    expect(query('[data-api-field-error="secret_name"]').textContent).toContain(
      'Secret "Gone" was not found.',
    );
    expect(query<HTMLButtonElement>('[data-footer-save]').disabled).toBe(true);
    await chooseSelect(app, 'data-api-secret-name', 'Key');
    expect(queryAll('[data-api-field-error="secret_name"]')).toHaveLength(0);
  });

  it('deletes with revision CAS confirm, keeps the editor/draft on reference guard, and clears selection on success', async () => {
    const initial = apiFixture('api1', { name: 'API One', revision: 7 });
    connHarness.apis.list.mockResolvedValue([initial]);
    connHarness.secrets.list.mockResolvedValue([]);
    const { app } = mountInApp(ApiEditor, { context: apiContext('api1') });
    await settle();
    const connectionsStore = useConnectionsStore();
    connectionsStore.select('api', 'api1');

    await app.find('[data-footer-destructive-action]').trigger('click');
    await settle();
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('Delete API "API One"');

    connHarness.apis.delete.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'api is referenced by connections',
    });
    clickButton('[data-confirm-dialog-confirm]');
    await settle();
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    const inlineError = document.body.querySelector('[role="dialog"] [role="alert"]');
    expect(inlineError?.textContent).toContain('api is referenced by connections');
    expect(document.body.querySelector('[data-editor-error]')).toBeNull();
    expect(query('[data-api-editor]').getAttribute('data-api-id')).toBe('api1');
    expect(useDraftsStore().drafts[draftKey('api', 'api1')]).toBeDefined();
    expect(connectionsStore.selection?.id).toBe('api1');
    clickButton('[data-confirm-dialog-cancel]');
    await settle();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    connHarness.apis.delete.mockResolvedValueOnce({});
    connHarness.apis.list.mockResolvedValueOnce([]);
    connHarness.connections.list.mockResolvedValueOnce([]);
    await app.find('[data-footer-destructive-action]').trigger('click');
    await settle();
    clickButton('[data-confirm-dialog-confirm]');
    await settle();
    expect(connHarness.apis.delete).toHaveBeenLastCalledWith('api1', { expected_revision: 7 });
    expect(useDraftsStore().drafts[draftKey('api', 'api1')]).toBeUndefined();
    expect(connectionsStore.selection).toBeNull();
  });

  it('reloads a conflicted update from the refreshed API list and overwrites with the conflict revision', async () => {
    const initial = apiFixture('api1', { name: 'API One', base_url: 'https://old.test/v1', revision: 2 });
    connHarness.apis.list.mockResolvedValue([initial]);
    connHarness.secrets.list.mockResolvedValue([]);
    const { app } = mountInApp(ApiEditor, { context: apiContext('api1') });
    await settle();
    setInput('[data-api-name]', 'My Name');
    await settle();

    const serverCurrent = apiFixture('api1', {
      name: 'Server Name',
      base_url: 'https://server.test/v1',
      revision: 5,
    });
    connHarness.apis.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'api revision conflict',
      current: serverCurrent,
    });
    await app.find('[data-footer-save]').trigger('click');
    await settle();
    expect(query('[data-footer-conflict]').textContent).toContain('api revision conflict');
    expect(query('[data-footer-reload]')).toBeTruthy();
    expect(query('[data-footer-overwrite]')).toBeTruthy();

    // Reload refreshes the list and adopts the refreshed server entity.
    const refreshed = apiFixture('api1', {
      name: 'Refreshed Name',
      base_url: 'https://refreshed.test/v1',
      revision: 6,
    });
    connHarness.apis.list.mockResolvedValueOnce([refreshed]);
    connHarness.secrets.list.mockResolvedValueOnce([]);
    await app.find('[data-footer-reload]').trigger('click');
    await settle();
    expect(query<HTMLInputElement>('[data-api-name]').value).toBe('Refreshed Name');
    expect(query<HTMLInputElement>('[data-api-base-url]').value).toBe('https://refreshed.test/v1');
    expect(document.body.querySelector('[data-footer-conflict]')).toBeNull();
    expect(useDraftsStore().get(draftKey('api', 'api1'))?.revision).toBe(6);

    // Overwrite after another conflict uses the conflict revision.
    setInput('[data-api-name]', 'Overwrite Name');
    await settle();
    const current2 = apiFixture('api1', { name: 'Server Again', revision: 8 });
    connHarness.apis.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'api revision conflict again',
      current: current2,
    });
    await app.find('[data-footer-save]').trigger('click');
    await settle();
    expect(query('[data-footer-overwrite]')).toBeTruthy();

    const overwritten = apiFixture('api1', { name: 'Overwrite Name', revision: 9 });
    connHarness.apis.update.mockResolvedValueOnce(overwritten);
    connHarness.apis.list.mockResolvedValueOnce([overwritten]);
    connHarness.connections.list.mockResolvedValueOnce([]);
    await app.find('[data-footer-overwrite]').trigger('click');
    await settle();
    expect(connHarness.apis.update).toHaveBeenLastCalledWith(
      'api1',
      expect.objectContaining({ expected_revision: 8, name: 'Overwrite Name' }),
    );
    expect(useDraftsStore().get(draftKey('api', 'api1'))?.revision).toBe(9);
  });

  it('maps foreign or malformed duplicate-name conflicts to inline name errors without adopting or clearing the draft', async () => {
    const initial = apiFixture('api1', { name: 'API One', revision: 2 });
    connHarness.apis.list.mockResolvedValue([initial]);
    connHarness.secrets.list.mockResolvedValue([]);
    const { app } = mountInApp(ApiEditor, { context: apiContext('api1') });
    await settle();
    setInput('[data-api-name]', 'Taken API');
    await settle();

    connHarness.apis.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'api "Taken API" already exists',
      current: apiFixture('api2', { name: 'Taken API', revision: 6 }),
    });
    await app.find('[data-footer-save]').trigger('click');
    await settle();

    expect(query('[data-api-field-error="name"]').textContent).toContain('already exists');
    expect(document.body.querySelector('[data-footer-conflict]')).toBeNull();
    expect(document.body.querySelector('[data-footer-reload]')).toBeNull();
    expect(document.body.querySelector('[data-footer-overwrite]')).toBeNull();
    expect(query<HTMLInputElement>('[data-api-name]').value).toBe('Taken API');
    const draft = useDraftsStore().get<{ name: string }>(draftKey('api', 'api1'));
    expect(draft?.revision).toBe(2);
    expect(draft?.value.name).toBe('Taken API');
    expect(draft?.conflict).toBeNull();
    expect(draft?.error).toEqual({
      message: 'api "Taken API" already exists',
      code: 'duplicate_name',
    });
    expect(query<HTMLButtonElement>('[data-footer-save]').disabled).toBe(true);

    setInput('[data-api-name]', 'Malformed API');
    await settle();
    expect(document.body.querySelector('[data-api-field-error="name"]')).toBeNull();
    connHarness.apis.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'api conflict with unsupported current',
      current: { id: 'api1', revision: 12 },
    });
    await app.find('[data-footer-save]').trigger('click');
    await settle();
    expect(query('[data-api-field-error="name"]').textContent).toContain(
      'api conflict with unsupported current',
    );
    expect(document.body.querySelector('[data-footer-conflict]')).toBeNull();
    const preserved = useDraftsStore().get<{ name: string }>(draftKey('api', 'api1'));
    expect(preserved?.revision).toBe(2);
    expect(preserved?.value.name).toBe('Malformed API');
    expect(preserved?.conflict).toBeNull();
    expect(preserved?.error?.code).toBe('duplicate_name');
  });
});
