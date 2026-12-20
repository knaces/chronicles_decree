// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import ConnectionsPage from '@/views/settings/pages/ConnectionsPage.vue';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

const h = vi.hoisted(() => ({
  settings: null as any,
  route: null as any,
  replace: null as any,
}));

vi.mock('vue-router', async () => {
  const { reactive: vueReactive } = await import('vue');
  const route = vueReactive({
    query: {} as Record<string, unknown>,
  });
  const replace = vi.fn(async () => undefined);
  h.route = route;
  h.replace = replace;
  return {
    useRoute: () => route,
    useRouter: () => ({ push: vi.fn(async () => undefined), replace }),
    RouterLink: {
      name: 'RouterLink',
      props: { to: { type: [String, Object], default: '' } },
      template: '<a :href="typeof to === \'string\' ? to : \'\'"><slot /></a>',
    },
  };
});

vi.mock('@/stores', () => ({
  useSessionStore: () => ({ account: { id: 'acc1' } }),
  useSettingsStore: () => h.settings,
}));

vi.mock('@/composables/useConfirmAction', () => ({
  useConfirmAction: () => vi.fn(),
}));

enableAutoUnmount(afterEach);

function makeStore() {
  const store: any = reactive({
    loaded: true,
    loading: false,
    connections: [
      {
        id: 'c1',
        name: 'Chat Fast',
        type: 'chat',
        api_id: 'api1',
        model: 'gpt-4o-mini',
        tokenizer: '',
        context_size: 8192,
        options: { temperature: 0.8 },
        provider_config: {},
        extra_headers: {},
        scroll: {},
        party: {},
        max_concurrency: 2,
        cache_identity: 'id-shared',
        created_at: 1,
        updated_at: 2,
        revision: 1,
      },
      {
        id: 'c2',
        name: 'Image Painter',
        type: 'image',
        api_id: 'api1',
        model: 'img-model',
        tokenizer: '',
        context_size: 4096,
        options: {},
        provider_config: {},
        extra_headers: {},
        scroll: {},
        party: {},
        max_concurrency: 1,
        cache_identity: 'id-image',
        created_at: 1,
        updated_at: 3,
        revision: 1,
      },
    ],
    apis: [
      {
        id: 'api1',
        name: 'OpenAI primary',
        protocol: 'openai',
        base_url: 'https://api.example.test/v1',
        endpoint_mode: 'api',
        fixed_host: '',
        fixed_port: 0,
        auth_mode: 'bearer',
        auth_header: '',
        secret_name: 'sec1',
        extra_headers: { 'X-Test': '1' },
        max_concurrency: 4,
        created_at: 1,
        updated_at: 2,
        revision: 1,
      },
    ],
    secrets: [
      {
        name: 'sec1',
        account: 'acct1',
        created_at: 1,
        updated_at: 2,
        revision: 1,
      },
    ],
    connectionRoles: {
      'chat.connection_id': 'c1',
      'party.role.response_connection_id': null,
      'party.role.generation_connection_id': null,
      'image.connection_id': 'c2',
      'image.text_connection_id': null,
      'guided.connection_id': null,
    },
    apiTests: {},
    connectionTests: {},
    modelLookup: null,
    errors: {},
    ensureLoaded: vi.fn(),
    clearError: vi.fn(),
    refreshConnections: vi.fn(async () => store.connections),
    refreshApis: vi.fn(async () => store.apis),
    refreshSecrets: vi.fn(async () => store.secrets),
    refreshRoles: vi.fn(async () => store.connectionRoles),
    connectionById: (id: string) => store.connections.find((row: any) => row.id === id),
    apiById: (id: string) => store.apis.find((row: any) => row.id === id),
    secretByName: (name: string) => store.secrets.find((row: any) => row.name === name),
    defaultConnectionForRole: (role: string) => store.connectionRoles?.[role] ?? null,
    putSecret: vi.fn(async () => null),
    deleteSecret: vi.fn(async () => true),
    createApi: vi.fn(async () => null),
    updateApi: vi.fn(async () => null),
    deleteApi: vi.fn(async () => true),
    testApi: vi.fn(async () => null),
    createConnection: vi.fn(async () => null),
    updateConnection: vi.fn(async () => null),
    deleteConnection: vi.fn(async () => true),
    testConnection: vi.fn(async () => null),
    listApiModels: vi.fn(async () => ({ models: [], warnings: [] })),
    lookupModel: vi.fn(async () => null),
    saveRoles: vi.fn(async () => store.connectionRoles),
  });
  store.errorFor = (key: string) => store.errors[key] ?? null;
  return store;
}

function mountPage() {
  return mount(ConnectionsPage, {
    global: { plugins: [openVueTestPlugin], stubs: { teleport: true } },
    attachTo: document.body,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.route.query = {};
  h.settings = makeStore();
});

describe('ConnectionsPage tabbed tables and dialogs', () => {
  it('renders counted tabs, contained tables, and a meaningful cache toggle without inline editors', async () => {
    const wrapper = mountPage();
    await flushPromises();

    const text = wrapper.text();
    expect(text).toContain('Connections (2)');
    expect(text).toContain('API endpoints (1)');
    expect(text).toContain('Secrets (1)');
    expect(text).toContain('Default roles (2)');

    expect(wrapper.find('[role="tablist"]').exists()).toBe(true);
    expect(wrapper.findAll('[role="tab"]').length).toBe(4);
    expect(wrapper.findAll('[role="tabpanel"]').length).toBe(4);

    expect(wrapper.find('.conn-actions').exists()).toBe(false);
    expect(wrapper.find('.connections-workspace').exists()).toBe(false);
    expect(wrapper.find('.conn-editor').exists()).toBe(false);

    expect(text).toContain('Chat Fast');
    expect(text).toContain('Image Painter');
    expect(text).toContain('OpenAI primary');
    expect(text).toContain('sec1');
    expect(text).toContain('List (2)');
    expect(text).toContain('Normal chat');
    expect(text).toContain('Image');
    expect(text).toContain('Cache (single connection)');
    expect(wrapper.findAll('table').length).toBe(3);

    const cacheToggle = wrapper.find('button[aria-label="Toggle cache grouping"]');
    expect(cacheToggle.exists()).toBe(true);
    await cacheToggle.trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('Cache (2)');
    expect(wrapper.findAll('button[aria-label="Toggle cache grouping"]').length).toBe(1);
  });

  it('opens the connection edit dialog on row click with test hint and numeric fields', async () => {
    const wrapper = mountPage();
    await flushPromises();

    const row = wrapper.findAll('tbody tr').find((tr) => tr.text().includes('Chat Fast'));
    expect(row).toBeDefined();
    await row?.trigger('click');
    await flushPromises();

    const dialogs = wrapper.findAll('[role="dialog"]');
    expect(dialogs.length).toBeGreaterThan(0);
    const dialogText = dialogs.map((entry) => entry.text()).join(' ');
    expect(dialogText).toContain('Edit connection: Chat Fast');
    expect(dialogText).not.toContain('Save first to test this connection');
    const nameInput = wrapper.find('#conn-dialog-name');
    expect(nameInput.exists()).toBe(true);
    expect((nameInput.element as HTMLInputElement).value).toBe('Chat Fast');
    expect(wrapper.find('#conn-dialog-context-size').exists()).toBe(true);
    expect(wrapper.find('#conn-dialog-max-concurrency').exists()).toBe(true);
    expect(wrapper.find('#conn-dialog-options_json').exists()).toBe(true);

    const testButton = wrapper
      .findAll('[role="dialog"] button')
      .find((button) => button.text().trim() === 'Test connection');
    expect(testButton).toBeDefined();
    expect((testButton?.element as HTMLButtonElement).disabled).toBe(false);
    await testButton?.trigger('click');
    await flushPromises();
    expect(h.settings.testConnection).toHaveBeenCalledWith('c1');

    await nameInput.setValue('Chat Fast renamed');
    await flushPromises();
    const dirtyText = wrapper.findAll('[role="dialog"]').map((entry) => entry.text()).join(' ');
    expect(dirtyText).toContain('Save first to test this connection');
    const dirtyTestButton = wrapper
      .findAll('[role="dialog"] button')
      .find((button) => button.text().trim() === 'Test connection');
    expect((dirtyTestButton?.element as HTMLButtonElement).disabled).toBe(true);
  });

  it('expands a connection row with detail summaries without opening the edit dialog', async () => {
    const wrapper = mountPage();
    await flushPromises();
    const connectionTable = wrapper.findAll('table')[0]!;
    const expander = connectionTable.find('tbody button[aria-expanded]');
    expect(expander.exists()).toBe(true);
    await expander.trigger('click');
    await flushPromises();
    const text = wrapper.text();
    expect(text).toContain('Provider config');
    expect(text).toContain('Cache identity');
    expect(text).toContain('id-shared');
    expect(text).toContain('"temperature":0.8');
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
  });

  it('opens the API edit dialog with the stored name and runs endpoint test when clean', async () => {
    const wrapper = mountPage();
    await flushPromises();
    const apiTable = wrapper.findAll('table')[1]!;
    const row = apiTable.findAll('tbody tr').find((tr) => tr.text().includes('OpenAI primary'));
    expect(row).toBeDefined();
    await row?.trigger('click');
    await flushPromises();
    const dialogText = wrapper.findAll('[role="dialog"]').map((entry) => entry.text()).join(' ');
    expect(dialogText).toContain('Edit API endpoint: OpenAI primary');
    const nameInput = wrapper.find('#api-dialog-name');
    expect((nameInput.element as HTMLInputElement).value).toBe('OpenAI primary');
    const testButton = wrapper
      .findAll('[role="dialog"] button')
      .find((button) => button.text().trim() === 'Test');
    expect(testButton).toBeDefined();
    expect((testButton?.element as HTMLButtonElement).disabled).toBe(false);
    await testButton?.trigger('click');
    await flushPromises();
    expect(h.settings.testApi).toHaveBeenCalledWith('api1');

    await nameInput.setValue('OpenAI renamed');
    await flushPromises();
    expect(wrapper.findAll('[role="dialog"]').map((entry) => entry.text()).join(' ')).toContain(
      'Save first to test this endpoint',
    );
  });

  it('opens create dialogs from the toolbar without floating action bars', async () => {
    const wrapper = mountPage();
    await flushPromises();

    const newSecret = wrapper
      .findAll('button')
      .find((button) => button.text().trim() === 'New secret');
    expect(newSecret).toBeDefined();
    await newSecret?.trigger('click');
    await flushPromises();
    expect(wrapper.find('#secret-dialog-name').exists()).toBe(true);

    const newApi = wrapper
      .findAll('button')
      .find((button) => button.text().trim() === 'New API endpoint');
    expect(newApi).toBeDefined();
    await newApi?.trigger('click');
    await flushPromises();
    expect(wrapper.find('#api-dialog-name').exists()).toBe(true);
    expect(wrapper.find('#api-dialog-max-concurrency').exists()).toBe(true);
    const createApi = wrapper
      .findAll('[role="dialog"] button')
      .find((button) => button.text().trim() === 'Create API endpoint');
    expect(createApi).toBeDefined();
    await createApi?.trigger('click');
    await flushPromises();
    const apiDialogText = wrapper.findAll('[role="dialog"]').map((entry) => entry.text()).join(' ');
    expect(apiDialogText).toContain('Name is required');
    expect(apiDialogText).toContain('Base URL is required for API endpoint mode');
    expect(apiDialogText).toContain('Max concurrency is required');
    expect(h.settings.createApi).not.toHaveBeenCalled();

    const newConnection = wrapper
      .findAll('button')
      .find((button) => button.text().trim() === 'New connection');
    expect(newConnection).toBeDefined();
    await newConnection?.trigger('click');
    await flushPromises();
    expect(wrapper.find('#conn-dialog-name').exists()).toBe(true);
    const connDialogText = wrapper.findAll('[role="dialog"]').map((entry) => entry.text()).join(' ');
    expect(connDialogText).toContain('Save first to test this connection');
    const createConnectionTest = wrapper
      .findAll('[role="dialog"] button')
      .find((button) => button.text().trim() === 'Test connection');
    expect(createConnectionTest).toBeDefined();
    expect((createConnectionTest?.element as HTMLButtonElement).disabled).toBe(true);
  });

  it('hides the cache toggle and explains unavailable grouping (no Cache (0))', async () => {
    h.settings.connections[0].cache_identity = '';
    const wrapper = mountPage();
    await flushPromises();
    const text = wrapper.text();
    expect(text).not.toContain('Cache (0)');
    expect(text).toContain('Cache grouping unavailable');
    expect(text).toContain('Showing the flat list.');
    const toggles = wrapper.findAll('button').filter((button) => button.text().includes('List ('));
    expect(toggles.length).toBe(0);
  });

  it('renders default roles quick assign with resolved defaults and link', async () => {
    const wrapper = mountPage();
    await flushPromises();
    const text = wrapper.text();
    expect(text).toContain('Resolved profile defaults');
    expect(text).toContain('Normal chat');
    expect(text).toContain('Chat Fast');
    expect(text).toContain('Connection roles page');
    expect(wrapper.find('a[href="/settings/roles"]').exists()).toBe(true);
    expect(text).toContain('Quick assign by connection');
    const starButtons = wrapper.findAll('button[aria-label^="Assign"], button[aria-label^="Remove"]');
    expect(starButtons.length).toBeGreaterThan(0);
  });
});
