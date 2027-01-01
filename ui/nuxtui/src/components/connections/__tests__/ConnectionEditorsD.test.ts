// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toastText } from '@/composables/__tests__/toast-text';
import { enableAutoUnmount } from '@vue/test-utils';
import type { APIDTO, ConnectionDTO } from '@/contracts/wire.generated';

vi.mock('@/sync', async () => (await import('./connection-test-utils')).createConnectionSyncModule());

import ConnectionEditor from '../ConnectionEditor.vue';
import UInputNumber from '@nuxt/ui/components/InputNumber.vue';
import ConnectionUsesFields from '../ConnectionUsesFields.vue';
import ScrollBudgetFields from '@/components/settings/ScrollBudgetFields.vue';
import ConnectionsPane from '../ConnectionsPane.vue';
import {
  apiFixture,
  chooseSelect,
  clickButton,
  connHarness,
  connectionFixture,
  effectiveResponse,
  mountInApp,
  query,
  queryAll,
  resetConnectionHarness,
  settle,
  setInput,
} from './connection-test-utils';
import {
  connectionSummary,
  draftKey,
  useConnectionsStore,
  useDraftsStore,
  useSettingsStore,
} from '@/stores';
import type { ConnectionDraftValue } from '@/stores';

enableAutoUnmount(afterEach);

const connectionContext = (id: string) => ({
  surfaceId: 'connection.editor',
  entityKind: 'connection',
  entityId: id,
});
const connectionCreateContext = {
  surfaceId: 'connection.editor',
  entityKind: 'connection',
  entityId: '',
  extra: { create: '1' },
};

const api1 = apiFixture('api1', { name: 'API One', max_concurrency: 4 });
const api2 = apiFixture('api2', { name: 'API Two', max_concurrency: 8 });

function initialConnection(overrides: Partial<ConnectionDTO> = {}): ConnectionDTO {
  return connectionFixture('conn1', {
    name: 'Chat One',
    api_id: 'api1',
    type: 'chat',
    model: 'gpt-4o-mini',
    tokenizer: '',
    context_size: 8192,
    max_concurrency: 2,
    options: { temperature: 0.7, extra_params: { nested: 1, keep: 'yes' } },
    scroll: { budget: { reserved: 100 } },
    party: { specialize: true },
    provider_config: { allow: ['openai'], sticky: true },
    extra_headers: {},
    cache_identity: 'cache-xyz-123',
    revision: 3,
    ...overrides,
  });
}

function defaultEffective(): void {
  connHarness.profile.effectiveGet.mockResolvedValue(
    effectiveResponse({
      chat: { connection_id: 'conn1' },
      party: {
        role: {
          response_connection_id: 'conn1',
          generation_connection_id: 'conn1',
        },
      },
    }),
  );
}

async function openConnectionAdvanced(): Promise<void> {
  clickButton('[data-connection-advanced] [data-section-toggle]');
  await settle();
}

beforeEach(() => {
  document.body.innerHTML = '';
  resetConnectionHarness();
  connHarness.apis.list.mockResolvedValue([api1, api2]);
  connHarness.apis.models.mockResolvedValue({ models: [], warnings: [] });
  defaultEffective();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ConnectionEditor', () => {
  it('derives effective concurrency live, shows read-only cache identity/role stars, validates JSON, and sends the full payload', async () => {
    const initial = initialConnection();
    connHarness.connections.list.mockResolvedValue([initial]);
    const { app } = mountInApp(ConnectionEditor, { context: connectionContext('conn1') });
    await settle();

    expect(query('[data-connection-editor]').getAttribute('data-connection-id')).toBe('conn1');
    expect(query<HTMLInputElement>('[data-connection-name]').value).toBe('Chat One');
    expect(query<HTMLInputElement>('[data-connection-model]').value).toBe('gpt-4o-mini');
    expect(query<HTMLInputElement>('[data-connection-context-size]').value).toBe('8192');
    // Max concurrency (and its effective display) live in Advanced, not Basics.
    expect(query('[data-connection-advanced] [data-section-toggle]').getAttribute('aria-expanded')).toBe('false');
    expect(query('[data-connection-advanced] [data-section-toggle]').textContent).toContain('Advanced');
    await openConnectionAdvanced();
    expect(query<HTMLInputElement>('[data-connection-max-concurrency]').value).toBe('2');

    // Generation settings belong to chat connections; for another type the
    // stored value shows among the other options.
    const otherOptions = () => query<HTMLTextAreaElement>('[data-object-json="options"]').value;
    expect(query('[data-connection-generation]')).toBeTruthy();
    expect(otherOptions()).not.toContain('temperature');
    await chooseSelect(app, 'data-connection-type', 'image');
    expect(queryAll('[data-connection-generation]')).toHaveLength(0);
    expect(otherOptions()).toContain('temperature');
    await chooseSelect(app, 'data-connection-type', 'chat');

    // Read-only derived displays: cache identity and assigned role labels (no pickers).
    const cacheEl = query('[data-connection-cache-identity]');
    expect(cacheEl.textContent).toContain('cache-xyz-123');
    expect(cacheEl.querySelector('input, select, textarea')).toBeNull();
    const rolesEl = query('[data-connection-role-stars]');
    expect(rolesEl.textContent).toContain('Chat');
    expect(rolesEl.textContent).toContain('Party');
    expect(rolesEl.querySelector('select, input, button')).toBeNull();

    // Effective concurrency = min(API max, live draft connection max).
    let effectiveEl = query('[data-connection-effective-concurrency]');
    expect(effectiveEl.getAttribute('data-value')).toBe('2');
    expect(effectiveEl.getAttribute('data-source')).toBe('both');
    expect(effectiveEl.textContent).toContain('min of API 4 and connection 2');

    setInput('[data-connection-max-concurrency]', '6');
    await settle();
    effectiveEl = query('[data-connection-effective-concurrency]');
    expect(effectiveEl.getAttribute('data-value')).toBe('4');
    expect(effectiveEl.textContent).toContain('min of API 4 and connection 6');

    await chooseSelect(app, 'data-connection-api-id', 'api2');
    expect(query('[data-connection-effective-concurrency]').getAttribute('data-value')).toBe('6');

    setInput('[data-connection-max-concurrency]', '');
    await settle();
    // An empty field means the connection has no cap of its own.
    expect(document.body.querySelector('[data-connection-field-error="max_concurrency"]')).toBeNull();
    effectiveEl = query('[data-connection-effective-concurrency]');
    expect(effectiveEl.getAttribute('data-value')).toBe('8');
    expect(effectiveEl.getAttribute('data-source')).toBe('api');
    expect(effectiveEl.textContent).toContain('from API');

    setInput('[data-connection-max-concurrency]', '2');
    await chooseSelect(app, 'data-connection-api-id', 'api1');
    await settle();
    expect(query('[data-connection-effective-concurrency]').getAttribute('data-value')).toBe('2');

    // Invalid JSON in any object field blocks Save with inline + footer errors.
    setInput('[data-object-json="options"]', '{"extra_params":');
    await settle();
    expect(query('[data-object-json-errors="options"]').textContent).toContain('Invalid JSON');
    expect(query('[data-footer-error]').textContent).toContain('Fix Options');
    expect(query<HTMLButtonElement>('[data-footer-save]').disabled).toBe(true);
    await app.find('[data-footer-save]').trigger('click');
    expect(connHarness.connections.update).not.toHaveBeenCalled();

    // A setting with a field is not taken a second time.
    setInput('[data-object-json="options"]', '{"temperature":0.5}');
    await settle();
    expect(query('[data-object-json-errors="options"]').textContent).toContain('field of its own');
    setInput('[data-object-json="options"]', '{"extra_params":{"nested":1,"keep":"yes","unknown":true}}');
    await settle();
    expect(queryAll('[data-object-json-errors="options"]')).toHaveLength(0);

    // A header without a name blocks Save inline.
    clickButton('[data-header-add]');
    await settle();
    setInput('[data-header-value]', '1');
    await settle();
    expect(query('[data-header-errors]').textContent).toContain('needs a name');
    expect(query<HTMLButtonElement>('[data-footer-save]').disabled).toBe(true);
    setInput('[data-header-name]', 'X-Test');
    await settle();
    expect(queryAll('[data-header-errors]')).toHaveLength(0);

    // Tokenizer regex hint/validation.
    setInput('[data-connection-tokenizer]', 'bad token!');
    await settle();
    expect(query('[data-connection-field-error="tokenizer"]').textContent).toContain(
      'only contain letters',
    );
    setInput('[data-connection-tokenizer]', 'cl100k_base');
    await settle();
    expect(queryAll('[data-connection-field-error="tokenizer"]')).toHaveLength(0);

    // Numeric field non-integer blocks Save inline.
    setInput('[data-connection-context-size]', '12.5');
    await settle();
    expect(query('[data-connection-field-error="context_size"]').textContent).toContain(
      'whole number',
    );
    expect(query<HTMLButtonElement>('[data-footer-save]').disabled).toBe(true);
    setInput('[data-connection-context-size]', '8192');
    await settle();

    await chooseSelect(app, 'data-connection-type', 'image');
    setInput('[data-connection-name]', 'Renamed Conn');
    await settle();

    const updated = initialConnection({
      name: 'Renamed Conn',
      type: 'image',
      tokenizer: 'cl100k_base',
      max_concurrency: 2,
      options: { temperature: 0.7, extra_params: { nested: 1, keep: 'yes', unknown: true } },
      extra_headers: { 'X-Test': '1' },
      revision: 4,
    });
    connHarness.connections.update.mockResolvedValueOnce(updated);
    connHarness.connections.list.mockResolvedValueOnce([updated]);
    await app.find('[data-footer-save]').trigger('click');
    await settle();

    expect(connHarness.connections.update).toHaveBeenCalledTimes(1);
    const [idArg, bodyArg] = connHarness.connections.update.mock.calls[0]!;
    expect(idArg).toBe('conn1');
    expect(bodyArg).toEqual({
      expected_revision: 3,
      name: 'Renamed Conn',
      api_id: 'api1',
      type: 'image',
      model: 'gpt-4o-mini',
      tokenizer: 'cl100k_base',
      context_size: 8192,
      max_concurrency: 2,
      options: { temperature: 0.7, extra_params: { nested: 1, keep: 'yes', unknown: true } },
      provider_config: { allow: ['openai'], sticky: true },
      scroll: { budget: { reserved: 100 } },
      party: { specialize: true },
      extra_headers: { 'X-Test': '1' },
    });
    expect('cache_identity' in bodyArg).toBe(false);
    // Echo stays in the editor with preserved unknown nested keys and new revision.
    expect(query('[data-connection-editor]')).toBeTruthy();
    expect(useDraftsStore().get(draftKey('connection', 'conn1'))?.revision).toBe(4);
    expect(useDraftsStore().get<{ options: Record<string, unknown> }>(draftKey('connection', 'conn1'))?.value.options).toEqual({
      temperature: 0.7,
      extra_params: { nested: 1, keep: 'yes', unknown: true },
    });

    // Connection test action: disabled while dirty with reason; calls testConnection when clean.
    setInput('[data-connection-name]', 'Dirty Name');
    await settle();
    expect(query<HTMLButtonElement>('[data-editor-test]').disabled).toBe(true);
    expect(query('[data-editor-test-reason]').textContent).toContain('Save changes');
    clickButton('[data-editor-test]');
    expect(connHarness.connections.test).not.toHaveBeenCalled();

    connHarness.connections.update.mockResolvedValueOnce(
      initialConnection({ name: 'Dirty Name', revision: 5 }),
    );
    connHarness.connections.list.mockResolvedValueOnce([
      initialConnection({ name: 'Dirty Name', revision: 5 }),
    ]);
    await app.find('[data-footer-save]').trigger('click');
    await settle();
    expect(query<HTMLButtonElement>('[data-editor-test]').disabled).toBe(false);

    connHarness.connections.test.mockResolvedValueOnce({ ok: true, latency_ms: 9 });
    clickButton('[data-editor-test]');
    await settle();
    expect(connHarness.connections.test).toHaveBeenCalledWith('conn1');
    expect(toastText()).toContain('9 ms');
  });

  it('keeps unfinished JSON while another field changes, and drops it on Cancel', async () => {
    connHarness.connections.list.mockResolvedValue([initialConnection()]);
    mountInApp(ConnectionEditor, { context: connectionContext('conn1') });
    await settle();
    await openConnectionAdvanced();
    const text = () => query<HTMLTextAreaElement>('[data-object-json="options"]').value;
    const stored = text();

    setInput('[data-object-json="options"]', '{"extra_params":');
    setInput('[data-connection-name]', 'Renamed');
    await settle();
    expect(text()).toBe('{"extra_params":');
    expect(query('[data-object-json-errors="options"]').textContent).toContain('Invalid JSON');

    clickButton('[data-footer-cancel]');
    await settle();
    useDraftsStore().guardDiscard();
    await settle();
    expect(text()).toBe(stored);
    expect(queryAll('[data-object-json-errors="options"]')).toHaveLength(0);
  });

  it('auto-opens Advanced once when a max_concurrency error appears from closed, keeps a manual close while errored, and badges the toggle', async () => {
    connHarness.connections.list.mockResolvedValue([initialConnection({ max_concurrency: -1 })]);
    const { app } = mountInApp(ConnectionEditor, { context: connectionContext('conn1') });
    await settle();

    // (a) An error appearing while Advanced is closed auto-opens it.
    expect(query<HTMLInputElement>('[data-connection-max-concurrency]').value).toBe('-1');
    expect(query('[data-connection-field-error="max_concurrency"]').textContent).toContain(
      'whole number',
    );
    expect(query('[data-connection-advanced] [data-section-toggle]').getAttribute('aria-expanded')).toBe('true');
    expect(query('[data-connection-advanced] [data-section-toggle]').textContent).toContain('Check this');

    // (b) Manual close while errored sticks: no forced re-open.
    clickButton('[data-connection-advanced] [data-section-toggle]');
    await settle();
    expect(query('[data-connection-advanced] [data-section-toggle]').getAttribute('aria-expanded')).toBe('false');
    expect(query('[data-connection-advanced] [data-section-toggle]').getAttribute('aria-expanded')).toBe(
      'false',
    );

    // (c) Collapsed + errored: the toggle itself carries the error badge
    // and Save stays blocked.
    expect(query('[data-connection-advanced] [data-section-toggle]').textContent).toContain('Check this');
    expect(query('[data-connection-advanced] [data-section-toggle]').textContent).toContain('Advanced');
    expect(query('[data-connection-advanced] [data-section-toggle]').textContent).toContain('Check this');
    expect(query<HTMLButtonElement>('[data-footer-save]').disabled).toBe(true);

    // Fixing the value clears the error and the badge; effective display
    // follows the corrected draft value.
    clickButton('[data-connection-advanced] [data-section-toggle]');
    await settle();
    setInput('[data-connection-max-concurrency]', '3');
    await settle();
    expect(queryAll('[data-connection-field-error="max_concurrency"]')).toHaveLength(0);
    expect(query('[data-connection-advanced] [data-section-toggle]').textContent).not.toContain('Check this');
    expect(query('[data-connection-effective-concurrency]').getAttribute('data-value')).toBe('3');
    clickButton('[data-connection-advanced] [data-section-toggle]');
    await settle();
    expect(query('[data-connection-advanced] [data-section-toggle]').getAttribute('aria-expanded')).toBe('false');

    // Entering an invalid value again surfaces the error in the open
    // disclosure, and closing afterwards still sticks with the badge shown.
    clickButton('[data-connection-advanced] [data-section-toggle]');
    await settle();
    setInput('[data-connection-max-concurrency]', '-1');
    await settle();
    expect(query('[data-connection-field-error="max_concurrency"]').textContent).toContain(
      'whole number',
    );
    expect(query('[data-connection-advanced] [data-section-toggle]').getAttribute('aria-expanded')).toBe('true');
    clickButton('[data-connection-advanced] [data-section-toggle]');
    await settle();
    expect(query('[data-connection-advanced] [data-section-toggle]').getAttribute('aria-expanded')).toBe('false');
    expect(query('[data-connection-advanced] [data-section-toggle]').textContent).toContain('Check this');
    app.unmount();
  });

  it('reports effective concurrency in connectionSummary and ConnectionsPane rows', async () => {
    // Summary owner: min(API cap, connection cap); omitted with no cap.
    expect(
      connectionSummary({ ...initialConnection({ max_concurrency: 2 }), api_max_concurrency: 4 }),
    ).toContain('effective concurrency 2');
    expect(
      connectionSummary({ ...initialConnection({ max_concurrency: 10 }), api_max_concurrency: 4 }),
    ).toContain('effective concurrency 4');
    expect(
      connectionSummary({ name: 'No cap', max_concurrency: 0, api_max_concurrency: 0 }),
    ).not.toContain('concurrency');

    const rows = [
      initialConnection({ id: 'conn1', name: 'Low Cap', max_concurrency: 2, api_id: 'api1' }),
      initialConnection({ id: 'conn2', name: 'High Cap', max_concurrency: 10, api_id: 'api1' }),
    ];
    connHarness.connections.list.mockResolvedValue(rows);
    const { app } = mountInApp(ConnectionsPane, {});
    await useSettingsStore().refresh();
    await useSettingsStore().loadApis(true);
    await settle();

    // (d) Row meta (and its accessible label) reports the effective value:
    // connection cap 2 wins for conn1, API cap 4 wins for conn2.
    const connectionRows = app.findAll('[data-connections-row="connection"]');
    expect(connectionRows.map((row) => row.attributes('data-connections-row-id'))).toEqual([
      'conn1',
      'conn2',
    ]);
    expect(connectionRows[0]!.find('[data-connections-at-once]').text()).toBe('2');
    expect(connectionRows[0]!.attributes('aria-label')).toContain('At most 2 calls at once');
    expect(connectionRows[1]!.find('[data-connections-at-once]').text()).toBe('4');
    expect(connectionRows[1]!.attributes('aria-label')).toContain('At most 4 calls at once');
    app.unmount();
  });

  it('edits typed billing_mode/keepalive inside scroll.cache and surfaces raw invalid enums', async () => {
    const initial = initialConnection({
      scroll: {
        budget: { reserved: 100 },
        cache: {
          billing_mode: 'subscription',
          keepalive: 'off',
          override: { profile: 'deepseek-disk' },
        },
      },
    });
    connHarness.connections.list.mockResolvedValue([initial]);
    const { app } = mountInApp(ConnectionEditor, { context: connectionContext('conn1') });
    await settle();

    expect(query('[data-connection-billing-mode]')).toBeTruthy();
    expect(query('[data-connection-keepalive]')).toBeTruthy();

    // A bad saved value blocks Save inline.
    const drafts = useDraftsStore();
    const key = draftKey('connection', 'conn1');
    const draft = drafts.get<ConnectionDraftValue>(key)!;
    drafts.setValue(key, {
      ...draft.value,
      scroll: {
        budget: { reserved: 100 },
        cache: { billing_mode: 'nope', keepalive: 'off', override: { profile: 'deepseek-disk' } },
      },
    });
    await settle();
    expect(
      query('[data-connection-field-error="scroll.cache.billing_mode"]').textContent,
    ).toContain('Billing mode must be one of: payg, subscription.');
    expect(query<HTMLButtonElement>('[data-footer-save]').disabled).toBe(true);

    // Typed controls overwrite the raw values; unsetting keepalive omits its key.
    await chooseSelect(app, 'data-connection-billing-mode', 'payg');
    await chooseSelect(app, 'data-connection-keepalive', '__unset__');
    await settle();
    expect(queryAll('[data-connection-field-error="scroll.cache.billing_mode"]')).toHaveLength(0);
    expect(query<HTMLButtonElement>('[data-footer-save]').disabled).toBe(false);

    const updated = initialConnection({
      scroll: {
        budget: { reserved: 100 },
        cache: { billing_mode: 'payg', override: { profile: 'deepseek-disk' } },
      },
      revision: 4,
    });
    connHarness.connections.update.mockResolvedValueOnce(updated);
    connHarness.connections.list.mockResolvedValueOnce([updated]);
    await app.find('[data-footer-save]').trigger('click');
    await settle();

    expect(connHarness.connections.update).toHaveBeenCalledTimes(1);
    const body = connHarness.connections.update.mock.calls[0]![1] as {
      scroll: Record<string, unknown>;
    };
    expect(body.scroll).toEqual(updated.scroll);
    expect(body.scroll).not.toEqual(expect.objectContaining({ cache: expect.objectContaining({ keepalive: expect.anything() }) }));
  });

  it('prefills the Advanced split, keeps only changed values, and hides it on Simple', async () => {
    connHarness.connections.list.mockResolvedValue([
      initialConnection({ context_size: 8192, scroll: { cache: { override: { profile: 'x' } } } }),
    ]);
    const { app } = mountInApp(ConnectionEditor, { context: connectionContext('conn1') });
    await settle();
    const scroll = () =>
      useDraftsStore().get<ConnectionDraftValue>(draftKey('connection', 'conn1'))!.value.scroll;
    const pick = async (tab: string) => {
      const trigger = app
        .findAll('[role="tab"]')
        .find((el) => el.find(`[data-budget-tab="${tab}"]`).exists())!;
      await trigger.trigger('mousedown', { button: 0 });
      await trigger.trigger('click');
      await settle();
    };
    const share = (name: string) =>
      query<HTMLInputElement>(
        `[data-budget-share="${name}"] input, input[data-budget-share="${name}"]`,
      );
    expect(queryAll('[data-budget-share]')).toHaveLength(0);
    expect(queryAll('[data-object-json="scroll"]')).toHaveLength(0);

    await pick('advanced');
    expect([share('reserved').value, share('verbatim').value, share('compression').value]).toEqual([
      '15', '55', '20',
    ]);
    const compressed = () => query('[data-profile-input="scroll.connection.budget.compression"]');
    expect(compressed().getAttribute('aria-checked')).toBe('true');
    expect([share('summary').value, share('summary').disabled]).toEqual(['10, auto', true]);
    expect(scroll()).toEqual({ budget: { mode: 'advanced' }, cache: { override: { profile: 'x' } } });

    const input = share('reserved');
    input.value = '25';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(scroll().budget).toEqual({
      mode: 'advanced',
      shares: { reserved: 25, verbatim: 55, compression: 20 },
    });
    // The others leave nothing, so no COT is used.
    expect(share('summary').value).toBe('0, auto');
    expect(query('[data-budget-fields]').textContent).toContain('No COT is used');
    compressed().click();
    await settle();
    expect([share('compression').value, share('verbatim').value]).toEqual(['Off', '75']);
    compressed().click();
    await settle();
    expect([share('compression').value, share('verbatim').value]).toEqual(['20', '55']);

    await pick('simple');
    expect(queryAll('[data-budget-share]')).toHaveLength(0);
    await pick('advanced');
    expect(share('reserved').value).toBe('25');
    clickButton('[data-profile-field="scroll.connection.budget.shares.reserved"] [data-profile-reset]');
    await settle();
    expect(share('reserved').value).toBe('15');
    expect(scroll().budget).toEqual({ mode: 'advanced' });
  });

  it('holds the whole split of Settings from the first change on, and can take the current one again', async () => {
    connHarness.profile.effectiveGet.mockResolvedValue(
      effectiveResponse({
        scroll: { connection: { budget: { mode: 'advanced', preset: 'balanced', recent_rounds: 6 } } },
      }),
    );
    connHarness.connections.list.mockResolvedValue([initialConnection({ scroll: {} })]);
    const { app } = mountInApp(ConnectionEditor, { context: connectionContext('conn1') });
    await settle();
    const budget = () =>
      useDraftsStore().get<ConnectionDraftValue>(draftKey('connection', 'conn1'))!.value.scroll.budget;
    expect(query('[data-connection-budget-source]').textContent).toContain('Same as the default');
    expect(document.body.querySelector('[data-connection-budget-clear]')).toBeNull();

    const fields = app.findComponent(ScrollBudgetFields);
    fields.props('form').setField('scroll.connection.budget.rebuild_turns', 9);
    await settle();
    expect(budget()).toEqual({ mode: 'advanced', preset: 'balanced', recent_rounds: 6, rebuild_turns: 9 });
    expect(query('[data-connection-budget-source]').textContent).toContain('Differs from the default');

    fields.props('form').setField('scroll.connection.budget.recent_rounds', 2);
    await settle();
    clickButton('[data-connection-budget-clear]');
    await settle();
    expect(budget()).toEqual({ mode: 'advanced', preset: 'balanced', recent_rounds: 6 });
  });

  it('creates a connection, selects the returned id with the create draft closed, and shows derived defaults', async () => {
    connHarness.connections.list.mockResolvedValue([]);
    const { app } = mountInApp(ConnectionEditor, { context: connectionCreateContext });
    await settle();

    expect(query('[data-connection-cache-identity]').textContent).toContain(
      'Assigned after save',
    );
    expect(query('[data-connection-role-stars]').textContent).toContain('No default roles');
    expect(query<HTMLButtonElement>('[data-editor-test]').disabled).toBe(true);
    expect(query('[data-editor-test-reason]').textContent).toContain(
      'Save the connection before testing',
    );
    expect(queryAll('[data-footer-destructive-action]')).toHaveLength(0);
    await openConnectionAdvanced();
    expect(query<HTMLInputElement>('[data-connection-max-concurrency]').value).toBe('');
    expect(query('[data-connection-effective-concurrency]').getAttribute('data-value')).toBe('');
    expect(query('[data-connection-effective-concurrency]').getAttribute('data-source')).toBe(
      'none',
    );

    setInput('[data-connection-name]', 'New Conn');
    await chooseSelect(app, 'data-connection-api-id', 'api1');
    setInput('[data-connection-model]', 'gpt-4o');
    setInput('[data-connection-context-size]', '4096');
    // Leave max_concurrency untouched: the default is sent on creation.
    await settle();
    expect(queryAll('[data-connection-field-error]')).toHaveLength(0);
    // The chosen API carries its own cap.
    expect(query('[data-connection-effective-concurrency]').getAttribute('data-value')).toBe('4');

    const created = connectionFixture('conn-new', {
      name: 'New Conn',
      api_id: 'api1',
      model: 'gpt-4o',
      type: 'chat',
      context_size: 4096,
      max_concurrency: 0,
      options: {},
      scroll: {},
      party: {},
      provider_config: {},
      extra_headers: {},
      cache_identity: 'cache-new',
      revision: 1,
    });
    connHarness.connections.create.mockResolvedValueOnce(created);
    connHarness.connections.list.mockResolvedValueOnce([created]);
    await app.find('[data-footer-save]').trigger('click');
    await settle();

    expect(connHarness.connections.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'New Conn',
        api_id: 'api1',
        type: 'chat',
        model: 'gpt-4o',
        tokenizer: '',
        context_size: 4096,
        max_concurrency: 0,
        options: {},
        scroll: {},
        party: {},
        provider_config: {},
        extra_headers: {},
      }),
    );
    expect(useConnectionsStore().selection).toEqual({
      kind: 'connection',
      id: 'conn-new',
      creating: false,
    });
    expect(useDraftsStore().drafts[draftKey('connection', 'connection:__new__')]).toBeUndefined();
    app.unmount();
  });

  it('deletes with revision CAS confirm, keeps the editor/draft on reference guard, and clears selection on success', async () => {
    const initial = initialConnection({ revision: 6 });
    connHarness.connections.list.mockResolvedValue([initial]);
    const { app } = mountInApp(ConnectionEditor, { context: connectionContext('conn1') });
    await settle();
    const connectionsStore = useConnectionsStore();
    connectionsStore.select('connection', 'conn1');

    await app.find('[data-footer-destructive-action]').trigger('click');
    await settle();
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain(
      'Delete connection "Chat One"',
    );

    connHarness.connections.delete.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'connection is referenced',
    });
    clickButton('[data-confirm-dialog-confirm]');
    await settle();
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    const inlineError = document.body.querySelector('[role="dialog"] [role="alert"]');
    expect(inlineError?.textContent).toContain('connection is referenced');
    expect(document.body.querySelector('[data-editor-error]')).toBeNull();
    expect(query('[data-connection-editor]').getAttribute('data-connection-id')).toBe('conn1');
    expect(useDraftsStore().drafts[draftKey('connection', 'conn1')]).toBeDefined();
    expect(connectionsStore.selection?.id).toBe('conn1');
    clickButton('[data-confirm-dialog-cancel]');
    await settle();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    connHarness.connections.delete.mockResolvedValueOnce({});
    connHarness.connections.list.mockResolvedValueOnce([]);
    await app.find('[data-footer-destructive-action]').trigger('click');
    await settle();
    clickButton('[data-confirm-dialog-confirm]');
    await settle();
    expect(connHarness.connections.delete).toHaveBeenLastCalledWith('conn1', {
      expected_revision: 6,
    });
    expect(useDraftsStore().drafts[draftKey('connection', 'conn1')]).toBeUndefined();
    expect(connectionsStore.selection).toBeNull();
  });

  it('sets the daily maximum of an image connection and shows how many it made today', async () => {
    connHarness.connections.list.mockResolvedValue([
      initialConnection({ id: 'pics', name: 'Pictures', type: 'image', options: { steps: 20 } }),
    ]);
    const { app } = mountInApp(ConnectionEditor, { context: connectionContext('pics') });
    await settle();
    expect(connHarness.connections.madeToday).toHaveBeenCalledWith('pics');
    expect(query('[data-connection-made-today]').textContent).toContain('Made today: 3');
    type NumberInput = { props(): { placeholder?: string }; vm: { $emit(event: string, value: unknown): void } };
    const field = (app.findAllComponents(UInputNumber) as unknown as NumberInput[]).find(
      (input) => input.props().placeholder === 'No limit',
    )!;
    const options = (): unknown =>
      (useDraftsStore().drafts[draftKey('connection', 'pics')]?.value as { options: unknown }).options;
    field.vm.$emit('update:modelValue', 20);
    await settle();
    expect(options()).toMatchObject({ steps: 20, daily_max: 20 });
    field.vm.$emit('update:modelValue', null);
    await settle();
    expect(options()).not.toHaveProperty('daily_max');
  });

  it('sends avatars along only once it is switched on', async () => {
    connHarness.connections.list.mockResolvedValue([
      initialConnection({ id: 'pics', name: 'Pictures', type: 'image', options: { steps: 20 } }),
    ]);
    mountInApp(ConnectionEditor, { context: connectionContext('pics') });
    await settle();
    const toggle = query<HTMLButtonElement>('[data-connection-send-avatars]');
    const sends = (): unknown =>
      (useDraftsStore().drafts[draftKey('connection', 'pics')]?.value as { options: Record<string, unknown> }).options
        .send_avatars;
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    toggle.click();
    await settle();
    expect(sends()).toBe(true);
    toggle.click();
    await settle();
    expect(sends()).toBeUndefined();
  });

  it('names what uses a connection and moves it to another one before deleting', async () => {
    connHarness.connections.list.mockResolvedValue([
      initialConnection({ revision: 6 }),
      initialConnection({ id: 'conn2', name: 'Chat Two' }),
      initialConnection({ id: 'pics', name: 'Pictures', type: 'image' }),
    ]);
    connHarness.connections.uses.mockResolvedValue({
      defaults: ['chat.connection_id'],
      chats: [{ id: 'c1', name: 'Harbor' }],
    });
    const { app } = mountInApp(ConnectionEditor, { context: connectionContext('conn1') });
    await settle();
    await app.find('[data-footer-destructive-action]').trigger('click');
    await settle();
    expect(query('[data-connection-uses-defaults]').textContent).toContain('Chat');
    expect(query('[data-connection-uses-chats]').textContent).toContain('Harbor');
    const confirm = query<HTMLButtonElement>('[data-confirm-dialog-confirm]');
    expect(confirm.textContent).toContain('Move and delete');
    expect(confirm.disabled).toBe(true);

    const fields = app.findComponent(ConnectionUsesFields);
    expect(fields.props('items')).toEqual([{ label: 'Chat Two', value: 'conn2' }]);
    fields.vm.$emit('update:modelValue', 'conn2');
    await settle();
    connHarness.connections.replace.mockResolvedValueOnce({ defaults: [], chats: [] });
    connHarness.connections.delete.mockResolvedValueOnce({});
    clickButton('[data-confirm-dialog-confirm]');
    await settle();
    expect(connHarness.connections.replace).toHaveBeenCalledWith('conn1', { with: 'conn2' });
    expect(connHarness.connections.delete).toHaveBeenCalledWith('conn1', { expected_revision: 6 });
  });

  it('reloads conflicted connection updates from the refreshed connections/APIs lists and overwrites with the conflict revision', async () => {
    const initial = initialConnection({ name: 'Old Conn', api_id: 'api1', revision: 3 });
    connHarness.connections.list.mockResolvedValue([initial]);
    const { app } = mountInApp(ConnectionEditor, { context: connectionContext('conn1') });
    await settle();
    setInput('[data-connection-name]', 'My Conn');
    await settle();

    connHarness.connections.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'connection revision conflict',
      current: initialConnection({ name: 'Server Conn', revision: 7 }),
    });
    await app.find('[data-footer-save]').trigger('click');
    await settle();
    expect(query('[data-footer-conflict]').textContent).toContain('connection revision conflict');

    const refreshed = initialConnection({ name: 'Refreshed Conn', max_concurrency: 5, revision: 8 });
    connHarness.connections.list.mockResolvedValueOnce([refreshed]);
    connHarness.profile.effectiveGet.mockResolvedValueOnce(
      effectiveResponse({ chat: { connection_id: 'conn1' } }),
    );
    connHarness.apis.list.mockResolvedValueOnce([api1, api2]);
    await app.find('[data-footer-reload]').trigger('click');
    await settle();
    expect(connHarness.connections.list).toHaveBeenCalled();
    expect(connHarness.apis.list).toHaveBeenCalled();
    expect(query<HTMLInputElement>('[data-connection-name]').value).toBe('Refreshed Conn');
    await openConnectionAdvanced();
    expect(query<HTMLInputElement>('[data-connection-max-concurrency]').value).toBe('5');
    expect(document.body.querySelector('[data-footer-conflict]')).toBeNull();
    expect(useDraftsStore().get(draftKey('connection', 'conn1'))?.revision).toBe(8);

    setInput('[data-connection-name]', 'Overwrite Conn');
    await settle();
    connHarness.connections.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'connection revision conflict again',
      current: initialConnection({ name: 'Server Again', revision: 10 }),
    });
    await app.find('[data-footer-save]').trigger('click');
    await settle();
    expect(query('[data-footer-overwrite]')).toBeTruthy();

    const overwritten = initialConnection({ name: 'Overwrite Conn', revision: 11 });
    connHarness.connections.update.mockResolvedValueOnce(overwritten);
    connHarness.connections.list.mockResolvedValueOnce([overwritten]);
    await app.find('[data-footer-overwrite]').trigger('click');
    await settle();
    expect(connHarness.connections.update).toHaveBeenLastCalledWith(
      'conn1',
      expect.objectContaining({ expected_revision: 10, name: 'Overwrite Conn' }),
    );
    expect(useDraftsStore().get(draftKey('connection', 'conn1'))?.revision).toBe(11);
    expect(useSettingsStore().connections[0]?.name).toBe('Overwrite Conn');
  });

  it('maps foreign or malformed duplicate-name conflicts to inline name errors without adopting or clearing the draft', async () => {
    const initial = initialConnection({ name: 'Old Conn', revision: 3 });
    connHarness.connections.list.mockResolvedValue([initial]);
    const { app } = mountInApp(ConnectionEditor, { context: connectionContext('conn1') });
    await settle();
    setInput('[data-connection-name]', 'Taken Conn');
    await settle();

    connHarness.connections.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'connection "Taken Conn" already exists',
      current: initialConnection({ id: 'conn2', name: 'Taken Conn', revision: 9 }),
    });
    await app.find('[data-footer-save]').trigger('click');
    await settle();

    expect(query('[data-connection-field-error="name"]').textContent).toContain('already exists');
    expect(document.body.querySelector('[data-footer-conflict]')).toBeNull();
    expect(document.body.querySelector('[data-footer-reload]')).toBeNull();
    expect(document.body.querySelector('[data-footer-overwrite]')).toBeNull();
    expect(query<HTMLInputElement>('[data-connection-name]').value).toBe('Taken Conn');
    const draft = useDraftsStore().get<{ name: string }>(draftKey('connection', 'conn1'));
    expect(draft?.revision).toBe(3);
    expect(draft?.value.name).toBe('Taken Conn');
    expect(draft?.conflict).toBeNull();
    expect(draft?.error).toEqual({
      message: 'connection "Taken Conn" already exists',
      code: 'duplicate_name',
    });
    expect(query<HTMLButtonElement>('[data-footer-save]').disabled).toBe(true);

    // Editing the name clears the inline duplicate-name error.
    setInput('[data-connection-name]', 'Malformed Conn');
    await settle();
    expect(document.body.querySelector('[data-connection-field-error="name"]')).toBeNull();
    expect(query<HTMLButtonElement>('[data-footer-save]').disabled).toBe(false);

    // A malformed conflict current is also rejected instead of offered for reload/overwrite.
    connHarness.connections.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'connection conflict with unsupported current',
      current: { id: 'conn1', revision: 12 },
    });
    await app.find('[data-footer-save]').trigger('click');
    await settle();
    expect(query('[data-connection-field-error="name"]').textContent).toContain(
      'connection conflict with unsupported current',
    );
    expect(document.body.querySelector('[data-footer-conflict]')).toBeNull();
    const preserved = useDraftsStore().get<{ name: string }>(draftKey('connection', 'conn1'));
    expect(preserved?.revision).toBe(3);
    expect(preserved?.value.name).toBe('Malformed Conn');
    expect(preserved?.conflict).toBeNull();
    expect(preserved?.error?.code).toBe('duplicate_name');
  });
});
