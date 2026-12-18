// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick, reactive } from 'vue';
import GuidedPanel from '../GuidedPanel.vue';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

vi.mock('@/stores', async () => {
  const core = await vi.importActual<typeof import('@/stores/guided-core')>(
    '@/stores/guided-core',
  );
  return {
    guidedHostSnapshot: core.guidedHostSnapshot,
    guidedKindForHost: core.guidedKindForHost,
    isGuidedHostStale: core.isGuidedHostStale,
    summarizeGuidedHostContext: core.summarizeGuidedHostContext,
    useGuidedStore: () =>
      (globalThis as unknown as { __guidedPanelState: { guided: unknown } }).__guidedPanelState.guided,
    useSettingsStore: () =>
      (globalThis as unknown as { __guidedPanelState: { settings: unknown } }).__guidedPanelState
        .settings,
  };
});

import {
  createGuidedRequest,
  freezeGuidedBody,
  guidedRequestReducer,
  summarizeGuidedHostContext,
} from '@/stores/guided-core';
import type { GuidedHostContext, GuidedRequest } from '@/stores/guided-core';

function acceptedRequest(
  kind: string,
  data: Record<string, unknown>,
  hostSnapshot: string,
  id = `r:${kind}`,
): GuidedRequest {
  let req = createGuidedRequest({
    id,
    body: freezeGuidedBody({ kind, brief: 'brief' }),
    hostSnapshot,
  });
  req = guidedRequestReducer(req, { type: 'artifact', artifact: { kind, artifact: data } });
  req = guidedRequestReducer(req, { type: 'done' });
  return guidedRequestReducer(req, { type: 'accept' });
}

interface MakeStateOptions {
  connectionId?: string | null;
  connectionTouched?: boolean;
  guidedRoleDefault?: string | null;
}

function makeState(host: GuidedHostContext | null, options: MakeStateOptions = {}) {
  const roleBox = { value: options.guidedRoleDefault ?? null };
  const guided = reactive({
    activeHost: host,
    activeBindingId: null as string | null,
    inputs: reactive({
      kind: 'universe',
      connectionId: options.connectionId !== undefined ? options.connectionId : 'conn1',
      connectionTouched: options.connectionTouched ?? true,
      brief: 'a city',
      template: '',
      schema: '',
      targetScenario: null as string | null,
      greetingMode: 'replace' as 'append' | 'replace',
    }),
    preview: reactive({ loading: false, data: null as unknown, error: null as unknown }),
    requests: [] as GuidedRequest[],
    requestCount: 0,
    activeRequestCount: 0,
    acceptedCount: 0,
    hostSummary: summarizeGuidedHostContext(host),
    staleHost: false,
    generate: vi.fn(async () => ({ ok: true, value: 'new' })),
    previewRequest: vi.fn(async () => null),
    clearPreview: vi.fn(),
  });
  const settings = reactive({
    loaded: true,
    loading: false,
    connections: [{ id: 'conn1', type: 'chat', name: 'Main', model: 'gpt-test' }],
    connectionRoles: {} as Record<string, string | null>,
    guidedCatalog: {
      scopes: [
        { kind: 'universe', label: 'Universe', description: 'Generate universe', next_kinds: ['scenario'] },
        { kind: 'scenario', label: 'Scenario', description: 'Generate scenario', next_kinds: ['greeting'] },
        { kind: 'greeting', label: 'Greeting', description: 'Generate greeting' },
        { kind: 'character', label: 'Character', description: 'Generate character' },
      ],
    },
    defaultConnectionForRole: (_role: string): string | null => roleBox.value,
    ensureLoaded: vi.fn(async () => true),
  });
  (globalThis as unknown as { __guidedPanelState: { guided: typeof guided; settings: typeof settings } }).__guidedPanelState = {
    guided,
    settings,
  };
  return { guided, settings, roleBox };
}

function syncCounts(guided: ReturnType<typeof makeState>['guided']): void {
  guided.requestCount = guided.requests.length;
  guided.activeRequestCount = guided.requests.filter(
    (req) => req.status === 'queued' || req.status === 'running',
  ).length;
  guided.acceptedCount = guided.requests.filter((req) => req.accepted && !req.dismissed).length;
}

function buttonByText(wrapper: ReturnType<typeof mount>, text: string) {
  const button = wrapper.findAll('button').find((candidate) => candidate.text().trim().includes(text));
  if (!button) throw new Error(`button "${text}" not found`);
  return button;
}

describe('GuidedPanel stepper gating and host lifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('gates Next on accepted results and Finish on an attached host', async () => {
    const host: GuidedHostContext = {
      surface: 'library:universes',
      entityKind: 'universes',
      entityId: 'u1',
      draft: {
        name: 'Old',
        tags: [],
        data: { scenarios: [{ name: 'Base', greetings: ['hi'] }] },
      },
    };
    const { guided } = makeState(host);
    const wrapper = mount(GuidedPanel, { global: { plugins: [openVueTestPlugin] } });
    expect(wrapper.text()).toContain('1. Universe');
    expect(wrapper.text()).toContain('2. Scenario');
    expect(wrapper.text()).toContain('3. Greeting');
    expect(buttonByText(wrapper, 'Next').attributes('disabled')).toBeDefined();
    expect(buttonByText(wrapper, 'Finish and merge').attributes('disabled')).toBeDefined();

    guided.requests.push(
      acceptedRequest(
        'universe',
        {
          name: 'Ember',
          tags: ['a', 'b', 'c'],
          instructions: [{ name: 'core', instructions: 'x' }],
          post_instructions: [{ name: 'post', instructions: 'y' }],
        },
        guided.hostSummary,
      ),
    );
    syncCounts(guided);
    await nextTick();
    expect(buttonByText(wrapper, 'Next').attributes('disabled')).toBeUndefined();
    expect(buttonByText(wrapper, 'Finish and merge').attributes('disabled')).toBeUndefined();

    await buttonByText(wrapper, 'Next').trigger('click');
    expect(guided.inputs.kind).toBe('scenario');
    await nextTick();
    expect(buttonByText(wrapper, 'Back').attributes('disabled')).toBeUndefined();
    expect(buttonByText(wrapper, 'Next').attributes('disabled')).toBeDefined();
    expect(buttonByText(wrapper, 'Finish and merge').attributes('disabled')).toBeUndefined();

    await buttonByText(wrapper, 'Back').trigger('click');
    expect(guided.inputs.kind).toBe('universe');
    wrapper.unmount();
  });

  it('warns with no host, disables Finish, and blocks greeting generation without a target', async () => {
    const host: GuidedHostContext = {
      surface: 'library:universes',
      entityKind: 'universes',
      entityId: 'u1',
      draft: { name: 'Old', tags: [], data: {} },
    };
    const { guided } = makeState(host);
    guided.inputs.kind = 'greeting';
    const wrapper = mount(GuidedPanel, { global: { plugins: [openVueTestPlugin] } });
    expect(wrapper.text()).toContain('No scenarios in the host draft or accepted results');
    expect(buttonByText(wrapper, 'Generate').attributes('disabled')).toBeDefined();
    expect(wrapper.text()).toContain('Add or accept a scenario before generating greetings');
    wrapper.unmount();

    const noHost = makeState(null);
    const wrapperNoHost = mount(GuidedPanel, { global: { plugins: [openVueTestPlugin] } });
    expect(wrapperNoHost.text()).toContain('No host draft attached');
    expect(buttonByText(wrapperNoHost, 'Finish and merge').attributes('disabled')).toBeDefined();
    wrapperNoHost.unmount();
    expect(noHost.guided.activeHost).toBeNull();
  });

  it('shows the stale-host warning and disables Finish when the host changed', async () => {
    const host: GuidedHostContext = {
      surface: 'library:universes',
      entityKind: 'universes',
      entityId: 'u1',
      draft: { name: 'Changed', tags: [], data: {} },
    };
    const { guided } = makeState(host);
    guided.staleHost = true;
    guided.requests.push(
      acceptedRequest('universe', { name: 'Ember', tags: ['a', 'b', 'c'] }, 'host_surface: old'),
    );
    syncCounts(guided);
    const wrapper = mount(GuidedPanel, { global: { plugins: [openVueTestPlugin] } });
    await nextTick();
    expect(wrapper.text()).toContain('Host draft changed');
    expect(buttonByText(wrapper, 'Finish and merge').attributes('disabled')).toBeDefined();
    wrapper.unmount();
  });

  it('leaves the connection unselected with no Guided role, shows the hint, and skips preview', async () => {
    const host: GuidedHostContext = {
      surface: 'library:universes',
      entityKind: 'universes',
      entityId: 'u1',
      draft: { name: 'Old', tags: [], data: {} },
    };
    const { guided } = makeState(host, {
      connectionId: null,
      connectionTouched: false,
      guidedRoleDefault: null,
    });
    const wrapper = mount(GuidedPanel, { global: { plugins: [openVueTestPlugin] } });
    await nextTick();
    expect(guided.inputs.connectionId).toBeNull();
    expect(wrapper.text()).toContain('No Guided default is set');
    expect(wrapper.text()).toContain('Pick a connection for this run or set the Guided role');
    expect(buttonByText(wrapper, 'Generate').attributes('disabled')).toBeDefined();
    expect(wrapper.text()).toContain('Select a connection');
    await vi.advanceTimersByTimeAsync(1000);
    expect(guided.previewRequest).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('selects the Guided role default and clears a stale selection when the role is removed', async () => {
    const host: GuidedHostContext = {
      surface: 'library:universes',
      entityKind: 'universes',
      entityId: 'u1',
      draft: { name: 'Old', tags: [], data: {} },
    };
    const { guided, settings, roleBox } = makeState(host, {
      connectionId: null,
      connectionTouched: false,
      guidedRoleDefault: 'conn1',
    });
    const wrapper = mount(GuidedPanel, { global: { plugins: [openVueTestPlugin] } });
    await nextTick();
    expect(guided.inputs.connectionId).toBe('conn1');
    expect(wrapper.text()).not.toContain('No Guided default is set');

    roleBox.value = null;
    settings.connectionRoles = { 'guided.connection_id': null };
    await nextTick();
    expect(guided.inputs.connectionId).toBeNull();
    expect(wrapper.text()).toContain('No Guided default is set');
    wrapper.unmount();
  });
});
