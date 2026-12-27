// Shared Vitest harness for SettingsRegexTab: mocked sync facade exposing only
// `profile.regex.get/put` (plus status$/auth.stepUp for the session store's
// step-up wrapper) and a UApp + Pinia mount helper. Use through
// `vi.mock('@/sync', async () => (await import('./regex-test-utils')).createRegexSyncModule())`.
import { vi } from 'vitest';
import { createMirrorMock } from '@/stores/__tests__/mirror-mock';
import { BOOTING_SYNC_STATUS } from '@/sync/worker-rpc';
import { h, nextTick } from 'vue';
import type { Component } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createPinia, setActivePinia } from 'pinia';
import { of } from 'rxjs';
import UApp from '@nuxt/ui/components/App.vue';
import type { ProfileRegexResponse, RuleSet } from '@/contracts/wire.generated';

function regexTestStatus() {
  return {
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
}

export const regexHarness = {
  get: vi.fn(),
  put: vi.fn(),
};

const mirror = createMirrorMock();

export const regexTestStatus$ = of(regexTestStatus());

export function createRegexSyncModule() {
  return {
    BOOTING_SYNC_STATUS,
    sync: {
      status$: regexTestStatus$,
      auth: { stepUp: vi.fn(async () => ({ step_up: true })) },
      observeRecords: mirror.observeRecords,
      observeRecord: mirror.observeRecord,
      observeJobs: () => of([]),
      profile: mirror.profile({ regex: { get: regexHarness.get, put: regexHarness.put } }),
    },
  };
}

/** Rules arriving in the mirror without a call from this window. */
export function emitProfileRegex(response: ProfileRegexResponse): void {
  mirror.put('profile_regex', 'default', response);
}

export function resetRegexHarness(response?: ProfileRegexResponse): void {
  mirror.reset();
  regexHarness.get.mockReset();
  regexHarness.put.mockReset();
  regexHarness.get.mockResolvedValue({
    rules: response?.rules ?? { request: [], response: [] },
    revision: response?.revision ?? 1,
  });
  regexHarness.put.mockImplementation(
    async (body: { expected_revision: number; rules: RuleSet }) => ({
      rules: body.rules,
      revision: body.expected_revision + 1,
    }),
  );
}

export function mountRegexComponent(component: Component, props: Record<string, unknown> = {}) {
  const pinia = createPinia();
  // Links in the tab need a router; every address leads nowhere.
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:any(.*)*', component: { render: () => null } }],
  });
  setActivePinia(pinia);
  const app = mount(UApp, {
    props: { toaster: null },
    global: { plugins: [pinia, router] },
    slots: { default: () => h(component, props) },
    attachTo: document.body,
  });
  return { app, pinia };
}

export async function settleRegex(): Promise<void> {
  await nextTick();
  await nextTick();
  await flushPromises();
  await nextTick();
  await flushPromises();
}
