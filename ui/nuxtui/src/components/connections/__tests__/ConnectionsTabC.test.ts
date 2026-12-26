// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount } from '@vue/test-utils';
import { setActivePinia } from 'pinia';
import type { APIDTO, ConnectionDTO, SecretDTO } from '@/contracts/wire.generated';

vi.mock('@/sync', async () => (await import('./connection-test-utils')).createConnectionSyncModule());

vi.mock('@/surfaces/SurfaceHost.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      name: 'SurfaceHostStub',
      props: {
        surfaceId: { type: String, default: '' },
        context: { type: Object, default: undefined },
      },
      setup(props) {
        return () =>
          h('div', {
            'data-surface-stub': props.surfaceId,
            'data-surface-entity-kind':
              (props.context as { entityKind?: string } | undefined)?.entityKind ?? '',
            'data-surface-entity-id':
              (props.context as { entityId?: string } | undefined)?.entityId ?? '',
            'data-surface-extra-create':
              (props.context as { extra?: { create?: string } } | undefined)?.extra?.create ?? '',
          });
      },
    }),
  };
});

import ConnectionsTab from '../ConnectionsTab.vue';
import {
  chooseSelect,
  clickButton,
  connHarness,
  connectionFixture,
  emitSwitch,
  apiFixture,
  mountInApp,
  resetConnectionHarness,
  secretFixture,
  settle,
  setInput,
} from './connection-test-utils';
import { useConnectionsStore, useDraftsStore, useSettingsStore } from '@/stores';

enableAutoUnmount(afterEach);

const secrets: SecretDTO[] = [
  secretFixture('Local Key', { account: '' }),
  secretFixture('OpenAI Key', { account: 'Work' }),
];
const apis: APIDTO[] = [
  apiFixture('a1', { name: 'OpenAI Primary', base_url: 'https://api.openai.com/v1', protocol: 'openai' }),
  apiFixture('a2', {
    name: 'Local API',
    base_url: '',
    endpoint_mode: 'fixed',
    fixed_host: '127.0.0.1',
    fixed_port: 5001,
    protocol: 'koboldcpp',
  }),
];
const connections: ConnectionDTO[] = [
  connectionFixture('c1', {
    name: 'Story Chat',
    model: 'gpt-4o',
    type: 'chat',
    api_id: 'a1',
    cache_identity: 'cache-a',
  }),
  connectionFixture('c2', {
    name: 'Illustrator',
    model: 'flux',
    type: 'image',
    api_id: 'a2',
    cache_identity: 'cache-b',
  }),
  connectionFixture('c3', {
    name: 'Story Alt',
    model: 'gpt-4o-mini',
    type: 'chat',
    api_id: 'a1',
    cache_identity: 'cache-a',
  }),
];

function setupData(): void {
  connHarness.secrets.list.mockResolvedValue(secrets);
  connHarness.apis.list.mockResolvedValue(apis);
  connHarness.connections.list.mockResolvedValue(connections);
  connHarness.profile.effectiveGet.mockResolvedValue({
    values: { chat: { connection_id: 'c1' } },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  document.body.innerHTML = '';
  resetConnectionHarness();
  setupData();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ConnectionsTab panes and selection', () => {
  it('renders split layout with three metadata-only panes, keeps the open record open, and hosts connection.editor context', async () => {
    const { app } = mountInApp(ConnectionsTab, { props: { narrow: false } });
    await settle();

    expect(app.find('[data-connections-workspace]').attributes('data-connections-layout')).toBe(
      'split',
    );
    expect(app.findAll('[data-connections-pane]').map((p) => p.attributes('data-connections-pane'))).toEqual([
      'connections',
      'apis',
      'secrets',
    ]);
    // Nothing selected: the three lists share the width, no empty pane.
    expect(app.find('[data-connections-list-stack]').attributes('data-connections-list-columns')).toBe('true');
    expect(app.find('[data-connections-detail]').exists()).toBe(false);
    expect(app.find('[data-surface-stub]').exists()).toBe(false);

    // Secrets metadata is name/account/updated only; values never appear.
    const secretRows = app.findAll('[data-connections-row="secret"]');
    expect(secretRows.map((row) => row.attributes('data-connections-row-id'))).toEqual([
      'Local Key',
      'OpenAI Key',
    ]);
    expect(secretRows[1]!.text()).toContain('OpenAI Key');
    expect(secretRows[1]!.text()).toContain('Account: Work');
    expect(secretRows[0]!.text()).toContain('No account');
    expect(secretRows[1]!.attributes('aria-label')).toContain('Secret: OpenAI Key');
    expect(secretRows[1]!.attributes('data-connections-selected')).toBe('false');

    const apiRows = app.findAll('[data-connections-row="api"]');
    expect(apiRows.map((row) => row.attributes('data-connections-row-id'))).toEqual(['a1', 'a2']);
    expect(apiRows[0]!.text()).toContain('OpenAI Primary');
    expect(apiRows[0]!.text()).toContain('https://api.openai.com/v1 - OpenAI');
    expect(apiRows[1]!.text()).toContain('127.0.0.1:5001 - KoboldCPP');

    const connectionRows = app.findAll('[data-connections-row="connection"]');
    expect(connectionRows.map((row) => row.attributes('data-connections-row-id'))).toEqual([
      'c1',
      'c2',
      'c3',
    ]);
    expect(connectionRows[0]!.text()).toContain('Story Chat');
    expect(connectionRows[0]!.text()).toContain('gpt-4o');
    expect(connectionRows[0]!.text()).toContain('OpenAI Primary');
    expect(connectionRows[0]!.text()).not.toContain('cache-a');

    // Create buttons expose kind-specific accessible labels.
    expect(app.find('[data-connections-create="secret"]').attributes('aria-label')).toBe('Create secret');
    expect(app.find('[data-connections-create="api"]').attributes('aria-label')).toBe('Create API');
    expect(app.find('[data-connections-create="connection"]').attributes('aria-label')).toBe(
      'Create connection',
    );

    // Selecting an existing row hosts connection.editor with kind/id and no create flag.
    await app.find('[data-connections-row-id="c1"]').trigger('click');
    await settle();
    let stub = app.find('[data-surface-stub]');
    expect(stub.exists()).toBe(true);
    expect(stub.attributes('data-surface-stub')).toBe('connection.editor');
    expect(stub.attributes('data-surface-entity-kind')).toBe('connection');
    expect(stub.attributes('data-surface-entity-id')).toBe('c1');
    expect(stub.attributes('data-surface-extra-create')).toBe('');
    expect(useConnectionsStore().selection).toEqual({ kind: 'connection', id: 'c1', creating: false });
    expect(app.find('[data-connections-row-id="c1"]').attributes('data-connections-selected')).toBe(
      'true',
    );
    expect(app.find('[data-connections-row-id="c1"]').attributes('aria-selected')).toBe('true');

    // Clicking the open row again leaves it open.
    await app.find('[data-connections-row-id="c1"]').trigger('click');
    await settle();
    expect(useConnectionsStore().selection).toEqual({ kind: 'connection', id: 'c1', creating: false });
    expect(app.find('[data-surface-stub]').exists()).toBe(true);

    useConnectionsStore().clearSelection();
    await settle();
    expect(useConnectionsStore().selection).toBeNull();
    expect(app.find('[data-surface-stub]').exists()).toBe(false);
    expect(app.find('[data-connections-detail]').exists()).toBe(false);

    // Create selects the synthetic create draft context.
    await app.find('[data-connections-create="secret"]').trigger('click');
    await settle();
    expect(useConnectionsStore().selection).toEqual({
      kind: 'secret',
      id: 'secret:__new__',
      creating: true,
    });
    stub = app.find('[data-surface-stub]');
    expect(stub.attributes('data-surface-entity-kind')).toBe('secret');
    expect(stub.attributes('data-surface-entity-id')).toBe('');
    expect(stub.attributes('data-surface-extra-create')).toBe('1');
  });

  it('supports pane search/filter/filter-empty/loading/error-retry and preserves selection across filters', async () => {
    const pendingConnections = deferred<ConnectionDTO[]>();
    connHarness.connections.list.mockReturnValueOnce(pendingConnections.promise);
    const { app } = mountInApp(ConnectionsTab, { props: { narrow: false } });
    await nextTick();
    await nextTick();
    expect(app.find('[data-connections-loading="connection"]').exists()).toBe(true);
    pendingConnections.resolve(connections);
    await settle();

    // Secret search + account filter (including the __none__ empty-account sentinel).
    setInput('[data-connections-search="secret"]', 'local');
    await settle();
    expect(app.findAll('[data-connections-row="secret"]').map((r) => r.attributes('data-connections-row-id'))).toEqual([
      'Local Key',
    ]);
    setInput('[data-connections-search="secret"]', '');
    await settle();
    await chooseSelect(app, 'data-connections-filter', '__none__', 'secret');
    expect(useConnectionsStore().filters.secret.filter).toBe('__none__');
    expect(app.findAll('[data-connections-row="secret"]').map((r) => r.attributes('data-connections-row-id'))).toEqual([
      'Local Key',
    ]);
    await chooseSelect(app, 'data-connections-filter', '__all__', 'secret');
    expect(useConnectionsStore().filters.secret.filter).toBe('');

    // API protocol filter.
    await chooseSelect(app, 'data-connections-filter', 'koboldcpp', 'api');
    expect(useConnectionsStore().filters.api.filter).toBe('koboldcpp');
    expect(app.findAll('[data-connections-row="api"]').map((r) => r.attributes('data-connections-row-id'))).toEqual([
      'a2',
    ]);

    // Connection type filter + selection survives filtering.
    await app.find('[data-connections-row-id="c1"]').trigger('click');
    await settle();
    await chooseSelect(app, 'data-connections-filter', 'image', 'connection');
    expect(app.findAll('[data-connections-row="connection"]').map((r) => r.attributes('data-connections-row-id'))).toEqual([
      'c2',
    ]);
    expect(app.find('[data-surface-stub]').attributes('data-surface-entity-id')).toBe('c1');
    setInput('[data-connections-search="connection"]', 'zzz');
    await settle();
    expect(app.find('[data-connections-filter-empty="connection"]').text()).toContain(
      'No connections match',
    );
    setInput('[data-connections-search="connection"]', '');
    await settle();
    await chooseSelect(app, 'data-connections-filter', '__all__', 'connection');
    expect(app.find('[data-connections-row-id="c1"]').attributes('data-connections-selected')).toBe(
      'true',
    );
    // Secrets no-match shows filter-empty rather than the first-load empty state.
    setInput('[data-connections-search="secret"]', 'zzz');
    await settle();
    expect(app.find('[data-connections-filter-empty="secret"]').exists()).toBe(true);
    expect(app.find('[data-connections-empty="secret"]').exists()).toBe(false);

    // Error states with Retry calling the relevant loader.
    app.unmount();
    document.body.innerHTML = '';
    resetConnectionHarness();
    connHarness.secrets.list
      .mockRejectedValueOnce({ status: 503, code: 'unavailable', message: 'secrets offline' })
      .mockResolvedValueOnce([secretFixture('Recovered')]);
    connHarness.apis.list.mockResolvedValueOnce([]);
    connHarness.connections.list.mockResolvedValueOnce(connections);
    const retryApp = mountInApp(ConnectionsTab, { props: { narrow: false } });
    await settle();
    expect(retryApp.app.find('[data-connections-error="secret"]').text()).toContain('secrets offline');
    clickButton('[data-connections-error-retry="secret"]');
    await settle();
    expect(retryApp.app.findAll('[data-connections-row="secret"]').map((r) => r.attributes('data-connections-row-id'))).toEqual([
      'Recovered',
    ]);
  });

  it('shows distinct empty states for empty secrets, APIs, and connections panes', async () => {
    resetConnectionHarness();
    const { app } = mountInApp(ConnectionsTab, { props: { narrow: false } });
    await settle();
    expect(app.find('[data-connections-empty="secret"]').text()).toContain('No secrets yet.');
    expect(app.find('[data-connections-empty="api"]').text()).toContain('No APIs yet.');
    expect(app.find('[data-connections-empty="connection"]').text()).toContain(
      'No connections yet.',
    );
    expect(app.findAll('[data-connections-row]')).toHaveLength(0);
  });

  it('keeps loaded empty panes on their empty states while reloading (no ghost skeletons)', async () => {
    resetConnectionHarness();
    const { app, pinia } = mountInApp(ConnectionsTab, { props: { narrow: false } });
    await settle();
    expect(app.find('[data-connections-empty="secret"]').exists()).toBe(true);
    expect(app.find('[data-connections-empty="api"]').exists()).toBe(true);
    expect(app.find('[data-connections-empty="connection"]').exists()).toBe(true);

    setActivePinia(pinia);
    const settings = useSettingsStore();
    const pendingConnections = deferred<ConnectionDTO[]>();
    const pendingSecrets = deferred<SecretDTO[]>();
    const pendingApis = deferred<APIDTO[]>();
    connHarness.connections.list.mockReturnValueOnce(pendingConnections.promise);
    connHarness.secrets.list.mockReturnValueOnce(pendingSecrets.promise);
    connHarness.apis.list.mockReturnValueOnce(pendingApis.promise);

    const profileRefresh = settings.refresh();
    const providerRefresh = settings.loadProviderLists(true);
    await nextTick();
    await nextTick();
    expect(app.find('[data-connections-empty="secret"]').text()).toContain('No secrets yet.');
    expect(app.find('[data-connections-empty="api"]').text()).toContain('No APIs yet.');
    expect(app.find('[data-connections-empty="connection"]').text()).toContain(
      'No connections yet.',
    );
    expect(app.findAll('[data-connections-loading]')).toHaveLength(0);

    pendingConnections.resolve([]);
    pendingSecrets.resolve([]);
    pendingApis.resolve([]);
    await Promise.all([profileRefresh, providerRefresh]);
    await settle();
    expect(app.findAll('[data-connections-loading]')).toHaveLength(0);
    expect(app.find('[data-connections-empty="secret"]').exists()).toBe(true);
    expect(app.find('[data-connections-empty="api"]').exists()).toBe(true);
    expect(app.find('[data-connections-empty="connection"]').exists()).toBe(true);
  });

  it('guards selection/create switches through requestLeave and blocks dirty drafts', async () => {
    const { app } = mountInApp(ConnectionsTab, { props: { narrow: false } });
    await settle();
    await app.find('[data-connections-row-id="c1"]').trigger('click');
    await settle();

    const drafts = useDraftsStore();
    const key = drafts.open({
      kind: 'connection',
      id: 'c1',
      value: { name: 'dirty' },
      revision: 1,
      save: vi.fn(async (payload: { name: string }, expected: number) => ({
        value: payload,
        revision: expected + 1,
      })),
    });
    drafts.setValue(key, { name: 'local edit' });

    // Selecting another row opens the guard and keeps selection on Stay.
    await app.find('[data-connections-row-id="c2"]').trigger('click');
    await settle();
    expect(drafts.pendingGuard?.keys).toEqual(['connection:c1']);
    expect(useConnectionsStore().selection?.id).toBe('c1');
    drafts.guardStay();
    await settle();
    expect(useConnectionsStore().selection?.id).toBe('c1');
    expect(drafts.isDirty(key)).toBe(true);

    // Create action is guarded too; Discard allows the switch to the synthetic draft.
    await app.find('[data-connections-create="api"]').trigger('click');
    await settle();
    expect(drafts.pendingGuard).not.toBeNull();
    expect(useConnectionsStore().selection?.id).toBe('c1');
    drafts.guardDiscard();
    await settle();
    expect(useConnectionsStore().selection).toEqual({
      kind: 'api',
      id: 'api:__new__',
      creating: true,
    });

    // Clean selections switch without a guard.
    await app.find('[data-connections-row-id="c1"]').trigger('click');
    await settle();
    expect(drafts.pendingGuard).toBeNull();
    expect(useConnectionsStore().selection).toEqual({
      kind: 'connection',
      id: 'c1',
      creating: false,
    });
  });

  it('groups connections by cache identity view-only, falls back on missing identity, and never mutates data', async () => {
    const { app } = mountInApp(ConnectionsTab, { props: { narrow: false } });
    await settle();
    expect(app.find('[data-connections-cache-count]').text()).toBe('2');
    expect(app.find('[data-connections-cache-toggle]').text()).toContain('Group by cache (2)');
    expect(app.findAll('[data-connections-cache-group]')).toHaveLength(0);

    connHarness.connections.create.mockClear();
    connHarness.connections.update.mockClear();
    connHarness.connections.delete.mockClear();
    connHarness.connections.test.mockClear();
    connHarness.apis.create.mockClear();
    connHarness.secrets.put.mockClear();
    connHarness.connections.list.mockClear();

    await emitSwitch(app, true);
    expect(useConnectionsStore().cacheGrouping).toBe(true);
    const groups = app.findAll('[data-connections-cache-group]');
    expect(groups).toHaveLength(2);
    expect(groups[0]!.text()).toContain('Cache 1');
    expect(groups[0]!.text()).toContain('2 connections');
    expect(groups[1]!.text()).toContain('Cache 2');
    expect(groups[1]!.text()).toContain('1 connection');
    const orderedRows = app.findAll('[data-connections-row="connection"]');
    expect(orderedRows.map((row) => row.attributes('data-connections-row-id'))).toEqual([
      'c1',
      'c3',
      'c2',
    ]);
    expect(app.find('[data-connections-cache-error]').exists()).toBe(false);

    await emitSwitch(app, false);
    expect(useConnectionsStore().cacheGrouping).toBe(false);
    expect(app.findAll('[data-connections-cache-group]')).toHaveLength(0);
    expect(app.findAll('[data-connections-row="connection"]').map((row) => row.attributes('data-connections-row-id'))).toEqual([
      'c1',
      'c2',
      'c3',
    ]);

    // Missing cache identity: grouping shows inline alert, count 0, and ungrouped fallback rows.
    connHarness.connections.list.mockResolvedValueOnce([
      ...connections,
      connectionFixture('c4', { name: 'No Identity', cache_identity: undefined }),
    ]);
    const refreshed = mountInApp(ConnectionsTab, { props: { narrow: false } });
    await settle();
    connHarness.connections.list.mockClear();
    await emitSwitch(refreshed.app, true);
    expect(refreshed.app.find('[data-connections-cache-count]').text()).toBe('0');
    const cacheError = refreshed.app.find('[data-connections-cache-error]');
    expect(cacheError.exists()).toBe(true);
    expect(cacheError.text()).toContain('missing cache identity');
    expect(refreshed.app.findAll('[data-connections-cache-group]')).toHaveLength(0);
    expect(
      refreshed.app.findAll('[data-connections-row="connection"]').map((r) => r.attributes('data-connections-row-id')),
    ).toEqual(['c1', 'c2', 'c3', 'c4']);

    // Toggling/grouping never invokes provider data mutations or refetches.
    expect(connHarness.connections.create).not.toHaveBeenCalled();
    expect(connHarness.connections.update).not.toHaveBeenCalled();
    expect(connHarness.connections.delete).not.toHaveBeenCalled();
    expect(connHarness.connections.test).not.toHaveBeenCalled();
    expect(connHarness.apis.create).not.toHaveBeenCalled();
    expect(connHarness.secrets.put).not.toHaveBeenCalled();
    expect(connHarness.connections.list).not.toHaveBeenCalled();
  });

  it('renders narrow list/detail flow keeping the list mounted with preserved filter/scroll state', async () => {
    const { app } = mountInApp(ConnectionsTab, { props: { narrow: true } });
    await settle();
    expect(app.find('[data-connections-workspace]').attributes('data-connections-layout')).toBe(
      'narrow',
    );
    expect(app.findAll('[data-split-pane-layout]')).toHaveLength(0);
    const narrowList = app.find('[data-connections-narrow-list]');
    expect(narrowList.exists()).toBe(true);
    expect(narrowList.attributes('aria-hidden')).toBeUndefined();
    expect(app.find('[data-connections-narrow-detail]').exists()).toBe(false);
    expect(app.find('[data-list-pane-full-width]').attributes('data-list-pane-full-width')).toBe(
      'true',
    );

    setInput('[data-connections-search="secret"]', 'local');
    await settle();
    expect(app.findAll('[data-connections-row="secret"]').map((r) => r.attributes('data-connections-row-id'))).toEqual([
      'Local Key',
    ]);
    const secretRows = app.find('[data-connections-pane="secrets"] [data-list-pane-rows]');
    const secretRowsEl = secretRows.element as HTMLElement;
    secretRowsEl.scrollTop = 88;

    await app.find('[data-connections-row-id="a1"]').trigger('click');
    await settle();
    expect(app.find('[data-connections-narrow-list]').exists()).toBe(true);
    expect(app.find('[data-connections-narrow-list]').element).toBe(narrowList.element);
    expect(app.find('[data-connections-narrow-list]').attributes('aria-hidden')).toBe('true');
    expect(app.find('[data-connections-narrow-list]').attributes('inert')).toBeDefined();
    expect(app.find('[data-connections-narrow-detail]').exists()).toBe(true);
    expect(app.find('[data-surface-stub]').attributes('data-surface-entity-kind')).toBe('api');
    expect(app.find('[data-surface-stub]').attributes('data-surface-entity-id')).toBe('a1');
    expect(useConnectionsStore().selection).toEqual({ kind: 'api', id: 'a1', creating: false });
    expect(app.find('[data-connections-pane="secrets"] [data-list-pane-rows]').element).toBe(secretRowsEl);
    expect(secretRowsEl.scrollTop).toBe(88);
    expect((document.body.querySelector('[data-connections-search="secret"]') as HTMLInputElement).value).toBe('local');
    expect(app.findAll('[data-connections-row="secret"]').map((r) => r.attributes('data-connections-row-id'))).toEqual([
      'Local Key',
    ]);

    // Deselecting (header Back in ConnectionsView clears the selection) reveals the same list instance.
    useConnectionsStore().clearSelection();
    await settle();
    expect(app.find('[data-connections-narrow-detail]').exists()).toBe(false);
    expect(app.find('[data-connections-narrow-list]').exists()).toBe(true);
    expect(app.find('[data-connections-narrow-list]').element).toBe(narrowList.element);
    expect(app.find('[data-connections-narrow-list]').attributes('aria-hidden')).toBeUndefined();
    expect(app.find('[data-connections-pane="secrets"] [data-list-pane-rows]').element).toBe(secretRowsEl);
    expect(secretRowsEl.scrollTop).toBe(88);
    expect((document.body.querySelector('[data-connections-search="secret"]') as HTMLInputElement).value).toBe('local');
  });

  it('hands focus into the narrow detail on row/Create activation and restores on deselect', async () => {
    const { app } = mountInApp(ConnectionsTab, { props: { narrow: true } });
    await settle();
    const row = app.find('[data-connections-row-id="a1"]');
    (row.element as HTMLElement).focus();
    await row.trigger('click');
    await settle();

    let detail = app.find('[data-connections-narrow-detail]');
    expect(detail.attributes('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(detail.element);
    expect(app.find('[data-connections-narrow-list]').attributes('inert')).toBeDefined();
    expect(app.find('[data-connections-narrow-list]').attributes('aria-hidden')).toBe('true');

    useConnectionsStore().clearSelection();
    await settle();
    expect(app.find('[data-connections-narrow-detail]').exists()).toBe(false);
    expect(app.find('[data-connections-narrow-list]').attributes('inert')).toBeUndefined();
    expect(app.find('[data-connections-narrow-list]').attributes('aria-hidden')).toBeUndefined();
    expect(document.activeElement).toBe(app.find('[data-connections-row-id="a1"]').element);

    const create = app.find('[data-connections-create="secret"]');
    (create.element as HTMLElement).focus();
    await create.trigger('click');
    await settle();
    detail = app.find('[data-connections-narrow-detail]');
    expect(detail.exists()).toBe(true);
    expect(document.activeElement).toBe(detail.element);
    expect(useConnectionsStore().selection).toEqual({
      kind: 'secret',
      id: 'secret:__new__',
      creating: true,
    });

    useConnectionsStore().clearSelection();
    await settle();
    expect(document.activeElement).toBe(app.find('[data-connections-create="secret"]').element);
  });

  it('does not steal focus or restore on a programmatically opened narrow detail', async () => {
    const outside = document.createElement('button');
    outside.setAttribute('data-outside', '');
    document.body.appendChild(outside);
    outside.focus();
    const { app, pinia } = mountInApp(ConnectionsTab, { props: { narrow: true } });
    setActivePinia(pinia);
    useConnectionsStore().select('api', 'a1');
    await settle();

    expect(app.find('[data-connections-narrow-detail]').exists()).toBe(true);
    expect(document.activeElement).toBe(outside);

    useConnectionsStore().clearSelection();
    await settle();
    expect(app.find('[data-connections-narrow-detail]').exists()).toBe(false);
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });
});
