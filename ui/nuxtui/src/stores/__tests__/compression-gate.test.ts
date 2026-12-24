import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import type { Pinia } from 'pinia';
import { nextTick, reactive } from 'vue';

const mocks = vi.hoisted(() => ({ claim: vi.fn() }));
const stores = vi.hoisted(() => ({
  session: { authenticated: true },
  settings: {
    effectiveValues: {} as Record<string, unknown>,
    serverCompressionAvailable: null as boolean | null,
    ensureLoaded: async () => undefined,
    refreshEffective: vi.fn(),
  },
  admin: { systemConfig: null as { values: Record<string, unknown>; revision: number } | null },
}));

vi.mock('@/sync', () => ({
  sync: { compression: { claim: mocks.claim, write: vi.fn(), release: vi.fn() } },
}));
vi.mock('../session', () => ({ useSessionStore: () => state.session }));
vi.mock('../settings', () => ({ useSettingsStore: () => state.settings }));
vi.mock('../admin', () => ({ useAdminStore: () => state.admin }));

import { useCompressionStore } from '../compression';

let state: typeof stores;
let pinia: Pinia;

const SERVER_FIRST = [
  { id: 'server', enabled: true },
  { id: 'browser', enabled: true },
];

function profile(compression: Record<string, unknown>): void {
  state.settings.effectiveValues = { compression };
}

function appSwitch(enabled: boolean): void {
  state.settings.serverCompressionAvailable = enabled;
}

beforeEach(() => {
  state = reactive({
    session: { authenticated: true },
    settings: {
      effectiveValues: {},
      serverCompressionAvailable: null,
      ensureLoaded: async () => undefined,
      refreshEffective: vi.fn(),
    },
    admin: { systemConfig: null },
  });
  mocks.claim.mockReset().mockResolvedValue({
    enabled: false,
    settings: { rate: 0.65, model: 'auto', quantize: 'auto', force_tokens: [], drop_consecutive: true },
    claims: [],
  });
  pinia = createPinia();
  setActivePinia(pinia);
});

afterEach(() => disposePinia(pinia));

describe('compression store gate', () => {
  it('lets the claim response decide when the app switch is unknown', async () => {
    profile({ engines: SERVER_FIRST, use_server: true, server_profile: 'balanced' });
    const store = useCompressionStore();
    await vi.waitFor(() => expect(store.enabled).toBe(false));
    expect(mocks.claim).toHaveBeenCalledTimes(1);
    expect(store.running).toBe(false);
  });

  it('keeps polling behind a server engine so it can take over', async () => {
    mocks.claim.mockResolvedValue({
      enabled: true,
      settings: { rate: 0.65, model: 'auto', quantize: 'auto', force_tokens: [], drop_consecutive: true },
      claims: [],
    });
    appSwitch(true);
    profile({ engines: SERVER_FIRST, use_server: true, server_profile: 'balanced' });
    const store = useCompressionStore();
    await vi.waitFor(() => expect(mocks.claim).toHaveBeenCalledTimes(1));
    expect(store.running).toBe(true);
  });

  it('keeps browser first claiming whatever the server switch says', async () => {
    appSwitch(true);
    profile({
      engines: [
        { id: 'browser', enabled: true },
        { id: 'server', enabled: true },
      ],
      use_server: true,
      server_profile: 'balanced',
    });
    useCompressionStore();
    await vi.waitFor(() => expect(mocks.claim).toHaveBeenCalledTimes(1));
  });

  it('reloads availability after an admin save in this tab', async () => {
    useCompressionStore();
    state.admin.systemConfig = { values: {}, revision: 1 };
    await nextTick();
    expect(state.settings.refreshEffective).not.toHaveBeenCalled();
    state.admin.systemConfig = { values: {}, revision: 2 };
    await nextTick();
    expect(state.settings.refreshEffective).toHaveBeenCalledTimes(1);
  });

  it('restarts a stopped loop when the engine list changes', async () => {
    profile({ engines: SERVER_FIRST });
    const store = useCompressionStore();
    await vi.waitFor(() => expect(store.enabled).toBe(false));
    expect(store.running).toBe(false);
    profile({ engines: [...SERVER_FIRST].reverse() });
    await vi.waitFor(() => expect(mocks.claim).toHaveBeenCalledTimes(2));
  });
});
