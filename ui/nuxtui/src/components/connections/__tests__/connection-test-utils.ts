// Shared Vitest harness for Connections component tests: one mocked sync
// facade with provider/profile/defaults RPC mocks, fixtures, app mounting,
// settle/input helpers, and USelect/USwitch lookup helpers. Tests mock
// `@/sync` with `createConnectionSyncModule()`.

import { expect, vi } from 'vitest';
import { createMirrorMock } from '@/stores/__tests__/mirror-mock';
import { BOOTING_SYNC_STATUS } from '@/sync/worker-rpc';
import { h, nextTick } from 'vue';
import type { Component } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import type { VueWrapper } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import UApp from '@nuxt/ui/components/App.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import { BehaviorSubject, of } from 'rxjs';
import type { UiStateDoc } from '@/sync';
import type {
  APIDTO,
  ConnectionDTO,
  DefaultsResponse,
  ProfileConfigResponse,
  ProfileEffectiveResponse,
  SecretDTO,
  TestConnectionResponse,
} from '@/contracts/wire.generated';

const status = {
  state: 'authenticated',
  capabilities: null,
  authStatus: null,
  account: null,
  authMode: 'single',
  hasAccounts: true,
  setupAllowed: false,
  needsSetup: false,
  error: null,
  online: true,
  updatedAt: 1,
};

export const connHarness = {
  connections: {
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    test: vi.fn(),
    uses: vi.fn(),
    imagesToday: vi.fn(),
    replace: vi.fn(),
  },
  apis: {
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    test: vi.fn(),
    models: vi.fn(),
    voices: vi.fn(),
    imageChoices: vi.fn(),
    providers: vi.fn(),
  },
  secrets: {
    list: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
  chatgpt: {
    list: vi.fn(),
    start: vi.fn(),
    status: vi.fn(),
    finish: vi.fn(),
    cancel: vi.fn(),
    signOut: vi.fn(),
  },
  modelLookup: vi.fn(),
  profile: {
    effectiveGet: vi.fn(),
    configGet: vi.fn(),
    configPatch: vi.fn(),
    regexGet: vi.fn(),
  },
  defaultsGet: vi.fn(),
};

export const mirror = createMirrorMock();

const uiRows = new BehaviorSubject<UiStateDoc[]>([]);
/** The synced preferences: `set` is called with each key and value written. */
export const uiPrefs = {
  set: vi.fn((key: string, value: unknown) => {
    const doc = { namespace: 'ui.prefs', key, scope: 'ui', value } as unknown as UiStateDoc;
    uiRows.next([...uiRows.value.filter((row) => row.key !== key), doc]);
  }),
};

let authMock = { stepUp: vi.fn(async () => ({ step_up: true })) };

export function createConnectionSyncModule() {
  return {
    BOOTING_SYNC_STATUS,
    sync: {
      status$: of(status),
      auth: authMock,
      observeUiState: () => uiRows,
      observeUiStateHydrated: () => of(true),
      observeOutbox: () => of([]),
      writeUiStateValue: async (address: { key: string }, value: unknown) => uiPrefs.set(address.key, value),
      observeRecords: mirror.observeRecords,
      observeRecord: mirror.observeRecord,
      providers: { ...mirror.providers(connHarness), models: { lookup: connHarness.modelLookup }, chatgpt: connHarness.chatgpt },
      profile: mirror.profile({
        effective: { get: connHarness.profile.effectiveGet },
        config: { get: connHarness.profile.configGet, patch: connHarness.profile.configPatch },
        regex: { get: connHarness.profile.regexGet },
      }),
      defaults: mirror.defaults({ get: connHarness.defaultsGet }),
    },
  };
}

export function emptyDefaults(): DefaultsResponse {
  return { catalog_hash: '', configs: [], defines: [], provenance: [], skipped: false };
}

export function effectiveResponse(values: Record<string, unknown> = {}): ProfileEffectiveResponse {
  return { values, server_compression_available: true, server_compression_ready: true, server_compression_block: '' };
}

export function configResponse(
  values: Record<string, unknown> = {},
  revision = 1,
): ProfileConfigResponse {
  return { values, revision };
}

/** Reset RPC mocks and install simple empty defaults so mounts stay quiet. */
export function resetConnectionHarness(): void {
  for (const tree of [connHarness.connections, connHarness.apis, connHarness.secrets, connHarness.chatgpt, connHarness.profile]) {
    for (const fn of Object.values(tree)) fn.mockReset();
  }
  connHarness.defaultsGet.mockReset();
  connHarness.modelLookup.mockReset();
  connHarness.modelLookup.mockResolvedValue({ found: false, source: 'default', warnings: [] });
  mirror.reset();
  uiRows.next([]);
  uiPrefs.set.mockClear();
  authMock = { stepUp: vi.fn(async () => ({ step_up: true })) };
  connHarness.connections.list.mockResolvedValue([]);
  connHarness.connections.uses.mockResolvedValue({ defaults: [], chats: [] });
  connHarness.connections.imagesToday.mockResolvedValue({ count: 3 });
  connHarness.apis.list.mockResolvedValue([]);
  connHarness.secrets.list.mockResolvedValue([]);
  connHarness.chatgpt.list.mockResolvedValue({ sign_ins: [] });
  connHarness.profile.effectiveGet.mockResolvedValue(effectiveResponse({}));
  connHarness.profile.configGet.mockResolvedValue(configResponse({}, 1));
  connHarness.profile.regexGet.mockResolvedValue({ rules: [], revision: 1 });
  connHarness.defaultsGet.mockResolvedValue(emptyDefaults());
}

export function yesTest(latency = 12): TestConnectionResponse {
  return { ok: true, latency_ms: latency };
}

export function apiFixture(id = 'api1', overrides: Partial<APIDTO> = {}): APIDTO {
  return {
    auth_header: '',
    auth_mode: 'bearer',
    base_url: 'https://api.example.test/v1',
    created_at: 1,
    endpoint_mode: 'api',
    extra_headers: {},
    fixed_host: '',
    fixed_port: 0,
    id,
    max_concurrency: 4,
    name: 'API One',
    protocol: 'openai',
    revision: 1,
    secret_name: '',
    updated_at: 1,
    ...overrides,
  };
}

export function connectionFixture(
  id = 'conn1',
  overrides: Partial<ConnectionDTO> = {},
): ConnectionDTO {
  return {
    api_id: 'api1',
    cache_identity: 'cache-a',
    context_size: 8192,
    created_at: 1,
    extra_headers: {},
    id,
    max_concurrency: 2,
    model: 'gpt-4o-mini',
    name: 'Chat One',
    options: { temperature: 0.7 },
    party: {},
    provider_config: {},
    revision: 1,
    scroll: {},
    tokenizer: '',
    type: 'chat',
    updated_at: 1,
    ...overrides,
  };
}

export function secretFixture(name = 'Key', overrides: Partial<SecretDTO> = {}): SecretDTO {
  return {
    account: 'work',
    created_at: 1,
    name,
    revision: 1,
    updated_at: 1700000000000,
    ...overrides,
  };
}

export interface MountedApp {
  app: VueWrapper;
  pinia: ReturnType<typeof createPinia>;
}

export function mountInApp(
  component: Component,
  options: {
    props?: Record<string, unknown>;
    context?: unknown;
  } = {},
): MountedApp {
  const pinia = createPinia();
  setActivePinia(pinia);
  const app = mount(UApp, {
    props: { toaster: null },
    global: { plugins: [pinia] },
    slots: {
      default: () =>
        h(component, {
          ...(options.props ?? {}),
          ...(options.context !== undefined ? { context: options.context as never } : {}),
        }),
    },
    attachTo: document.body,
  });
  return { app, pinia };
}

export async function settle(): Promise<void> {
  await nextTick();
  await nextTick();
  await flushPromises();
  await nextTick();
}

export function query<T extends Element = HTMLElement>(selector: string): T {
  const element = document.body.querySelector<T>(selector);
  expect(element, `missing ${selector}`).not.toBeNull();
  return element as T;
}

export function queryAll<T extends Element = HTMLElement>(selector: string): T[] {
  return Array.from(document.body.querySelectorAll<T>(selector));
}

export function setInput(selector: string, value: string): void {
  const element = query<HTMLInputElement | HTMLTextAreaElement>(selector);
  element.value = value;
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

export function clickButton(selector: string): void {
  query<HTMLButtonElement>(selector).click();
}

export function selectByAttribute(app: VueWrapper, attr: string, attrValue: string) {
  const selects = app.findAllComponents(USelect);
  const found = selects.find((wrapper) => {
    if (wrapper.attributes()[attr] === attrValue) return true;
    try {
      return wrapper.find(`[${attr}="${attrValue}"]`).exists();
    } catch {
      return false;
    }
  });
  expect(found, `USelect ${attr}=${attrValue}`).toBeTruthy();
  return found!;
}

export async function chooseSelect(
  app: VueWrapper,
  hook: string,
  value: unknown,
  attrValue?: string,
): Promise<void> {
  const select =
    attrValue !== undefined
      ? selectByAttribute(app, hook, attrValue)
      : selectByHookValue(app, hook);
  select.vm.$emit('update:modelValue', value);
  await settle();
}

/** Choose a provider in the API editor. */
export async function chooseProvider(app: VueWrapper, id: string): Promise<void> {
  selectByHookValue(app, 'data-api-provider').vm.$emit('update:modelValue', id);
  await settle();
}

function selectByHookValue(app: VueWrapper, hook: string) {
  const selects = [
    ...app.findAllComponents(USelect),
    ...(app.findAllComponents(USelectMenu) as unknown as VueWrapper[]),
  ] as VueWrapper[];
  const found = selects.find((wrapper) => {
    const attrs = wrapper.attributes();
    return attrs[hook] !== undefined || wrapper.find(`[${hook}]`).exists();
  });
  expect(found, `select ${hook}`).toBeTruthy();
  return found!;
}

export function firstSwitch(app: VueWrapper) {
  const switches = app.findAllComponents(USwitch);
  expect(switches.length, 'USwitch').toBeGreaterThan(0);
  return switches[0]!;
}

export async function emitSwitch(app: VueWrapper, value: boolean): Promise<void> {
  firstSwitch(app).vm.$emit('update:modelValue', value);
  await settle();
}
