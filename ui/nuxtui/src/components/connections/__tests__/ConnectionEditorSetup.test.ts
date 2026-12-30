// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import type { VueWrapper } from '@vue/test-utils';
import USelect from '@nuxt/ui/components/Select.vue';
import UInputMenu from '@nuxt/ui/components/InputMenu.vue';
import PickedList from '@/components/container/PickedList.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';

vi.mock('@/sync', async () => (await import('./connection-test-utils')).createConnectionSyncModule());

import ApiEditor from '../ApiEditor.vue';
import GenerationNumber from '../GenerationNumber.vue';
import ConnectionEditor from '../ConnectionEditor.vue';
import {
  apiFixture,
  chooseSelect,
  chooseProvider,
  clickButton,
  configResponse,
  connHarness,
  connectionFixture,
  effectiveResponse,
  mirror,
  mountInApp,
  query,
  queryAll,
  resetConnectionHarness,
  settle,
  setInput,
} from './connection-test-utils';
import { connectionNewEntityId, draftKey, useConnectionsStore, useDraftsStore } from '@/stores';
import type { ConnectionDraftValue } from '@/stores';

enableAutoUnmount(afterEach);

const context = (entityKind: string, id: string) => ({
  surfaceId: 'connection.editor',
  entityKind,
  entityId: id,
  ...(id ? {} : { extra: { create: '1' } }),
});

beforeEach(() => {
  resetConnectionHarness();
  document.body.innerHTML = '';
  connHarness.apis.list.mockResolvedValue([
    apiFixture('api1'),
    apiFixture('api2', { name: 'API Two' }),
  ]);
  connHarness.connections.list.mockResolvedValue([connectionFixture('conn1')]);
});

interface ModelItem {
  value: string;
}

function modelMenu(app: VueWrapper): VueWrapper {
  // The generic component type resolves to a DOM wrapper; it is a component.
  return app.findComponent(UInputMenu) as unknown as VueWrapper;
}

function draftValue(): ConnectionDraftValue {
  return useDraftsStore().get<ConnectionDraftValue>(draftKey('connection', 'conn1'))!.value;
}

describe('ConnectionEditor upstream provider', () => {
  const serving = [{ id: 'deepinfra/fp4', name: 'DeepInfra', description: 'fp4', input_cost_per_million: 0.26 }];

  async function open(protocol: string, providerConfig: Record<string, unknown> = {}) {
    connHarness.apis.list.mockResolvedValue([
      apiFixture('api1', { protocol }),
      apiFixture('api2', { name: 'API Two' }),
    ]);
    connHarness.connections.list.mockResolvedValue([
      connectionFixture('conn1', { model: 'a/b', provider_config: providerConfig }),
    ]);
    connHarness.apis.providers.mockResolvedValue({ providers: serving });
    connHarness.apis.models.mockResolvedValue({ models: [], warnings: [] });
    const { app } = mountInApp(ConnectionEditor, { context: context('connection', 'conn1') });
    await settle();
    const menu = () =>
      app.findAllComponents(USelectMenu).find((item) => item.find('[data-upstream-provider]').exists()) as
        unknown as VueWrapper;
    return { app, menu };
  }

  it('is there for routers only', async () => {
    await open('openai');
    expect(queryAll('[data-upstream-provider]')).toHaveLength(0);
  });

  it('pins one of the providers that serve the model, or prefers it', async () => {
    const { app, menu } = await open('openrouter');
    expect(query('[data-upstream-sticky]').getAttribute('aria-checked')).toBe('true');
    menu().vm.$emit('update:open', true);
    await settle();
    expect(connHarness.apis.providers).toHaveBeenCalledWith('api1', 'a/b');
    expect((menu().props('items' as never) as Array<{ label: string }>).map((item) => item.label)).toEqual([
      'Automatic', 'DeepInfra (fp4)',
    ]);
    menu().vm.$emit('update:modelValue', ['__automatic__', 'deepinfra/fp4']);
    await settle();
    expect(draftValue().provider_config).toEqual({ allow: ['deepinfra/fp4'] });
    expect(queryAll('[data-upstream-sticky]')).toHaveLength(0);
    await chooseSelect(app, 'data-upstream-failure', 'other');
    expect(draftValue().provider_config).toEqual({ order: ['deepinfra/fp4'] });
    // The names of one router mean nothing to another service.
    await chooseSelect(app, 'data-connection-api-id', 'api2');
    expect(draftValue().provider_config).toEqual({});
  });

  it('takes several in order and a name that is not listed, also when the list cannot be read', async () => {
    const { app, menu } = await open('openrouter', { allow: ['deepinfra/fp4'] });
    connHarness.apis.providers.mockRejectedValue({ message: 'Unreachable', code: 'upstream' });
    menu().vm.$emit('create', ' novita ');
    await settle();
    expect(draftValue().provider_config).toEqual({ order: ['deepinfra/fp4', 'novita'], allow_fallbacks: false });
    app.findComponent(PickedList).vm.$emit('update:modelValue', ['novita', 'deepinfra/fp4']);
    await settle();
    await chooseSelect(app, 'data-upstream-failure', 'other');
    expect(draftValue().provider_config).toEqual({ order: ['novita', 'deepinfra/fp4'] });
    menu().vm.$emit('update:modelValue', ['novita', 'deepinfra/fp4', '__automatic__']);
    await settle();
    expect(draftValue().provider_config).toEqual({});
  });

  it('says when the chosen provider does not serve the model', async () => {
    vi.useFakeTimers();
    try {
      connHarness.apis.providers.mockResolvedValue({ providers: serving });
      await open('nanogpt', { allow: ['novita'] });
      await vi.advanceTimersByTimeAsync(500);
    } finally {
      vi.useRealTimers();
    }
    await settle();
    expect(query('[data-upstream-missing]').textContent).toContain('novita is not listed for this model');
  });
});

describe('ConnectionEditor model discovery', () => {
  it('lists fetched models, leaves a saved context size alone, and keeps free text', async () => {
    connHarness.apis.models.mockResolvedValue({
      models: [{ id: 'big-model', context_window: 128000 }, { id: 'plain' }],
      warnings: ['Catalog is stale.'],
    });
    const { app } = mountInApp(ConnectionEditor, { context: context('connection', 'conn1') });
    await settle();
    clickButton('[data-connection-fetch-models]');
    await settle();
    expect(connHarness.apis.models).toHaveBeenCalledWith('api1', 'chat');
    expect(query('[data-connection-models-status]').textContent).toContain('2 models available.');
    expect(query('[data-connection-models-status]').textContent).toContain('Catalog is stale.');

    const items = modelMenu(app).props('items' as never) as ModelItem[];
    expect(items.map((item) => item.value)).toEqual(['big-model', 'plain']);
    modelMenu(app).vm.$emit('update:modelValue', 'big-model');
    await settle();
    expect(draftValue()).toMatchObject({ model: 'big-model', context_size: 8192 });
    clickButton('[data-connection-context-max]');
    await settle();
    expect(draftValue().context_size).toBe(128000);

    setInput('[data-connection-model]', 'my-custom-model');
    await settle();
    expect(draftValue()).toMatchObject({ model: 'my-custom-model', context_size: 128000 });
  });

  it('sets the billing mode with a model the subscription pays for, and takes it back', async () => {
    connHarness.apis.models.mockResolvedValue({
      models: [
        { id: 'b-plan', subscription_included: true },
        { id: 'c-plan', subscription_included: true },
        { id: 'a-paid', subscription_included: false },
      ],
      warnings: [],
      plan_pays: true,
    });
    const { app } = mountInApp(ConnectionEditor, { context: context('connection', 'conn1') });
    await settle();
    clickButton('[data-connection-fetch-models]');
    await settle();
    const pick = async (id: string) => {
      modelMenu(app).vm.$emit('update:modelValue', id);
      await settle();
      return (draftValue().scroll as { cache?: Record<string, unknown> }).cache?.billing_mode;
    };
    expect(await pick('b-plan')).toBe('subscription');
    expect(document.body.textContent).toContain('your subscription includes b-plan');
    expect(await pick('c-plan')).toBe('subscription');
    expect(await pick('a-paid')).toBeUndefined();
    // A choice made by hand stays.
    await chooseSelect(app, 'data-connection-billing-mode', 'payg');
    expect(await pick('b-plan')).toBe('payg');
  });

  it('shows what models cost and orders and filters by it, only where the list says', async () => {
    connHarness.apis.models.mockResolvedValue({
      models: [
        { id: 'a-paid', input_cost_per_million: 3, output_cost_per_million: 15, subscription_included: false },
        { id: 'b-plan', input_cost_per_million: 0.15, output_cost_per_million: 0.6, subscription_included: true },
      ],
      warnings: [],
    });
    const { app } = mountInApp(ConnectionEditor, { context: context('connection', 'conn1') });
    await settle();
    expect(queryAll('[data-model-list-controls]')).toHaveLength(0);
    clickButton('[data-connection-fetch-models]');
    await settle();
    const ids = () => (modelMenu(app).props('items' as never) as ModelItem[]).map((item) => item.value);
    await chooseSelect(app, 'data-model-sort', 'price');
    expect(ids()).toEqual(['b-plan', 'a-paid']);
    query<HTMLButtonElement>('[data-model-included]').click();
    await settle();
    expect(ids()).toEqual(['b-plan']);
    modelMenu(app).vm.$emit('update:modelValue', 'b-plan');
    await settle();
    expect(query('[data-connection-model-cost]').textContent).toContain(
      '$0.15 in, $0.60 out per million tokens · In the subscription',
    );

    connHarness.apis.models.mockResolvedValue({ models: [{ id: 'plain' }], warnings: [] });
    clickButton('[data-connection-fetch-models]');
    await settle();
    expect(queryAll('[data-model-list-controls]')).toHaveLength(0);
  });

  it('starts a new connection at 64k, less for a smaller model, 32k when unknown', async () => {
    connHarness.apis.models.mockResolvedValue({
      models: [{ id: 'big-model', context_window: 128000 }, { id: 'small', context_window: 40000 }, { id: 'plain' }],
      warnings: [],
    });
    const { app } = mountInApp(ConnectionEditor, { context: context('connection', '') });
    await settle();
    const size = () =>
      useDraftsStore().get<ConnectionDraftValue>(
        draftKey('connection', connectionNewEntityId('connection')),
      )!.value.context_size;
    expect(size()).toBe(32768);
    const max = () => query<HTMLButtonElement>('[data-connection-context-max]');
    expect(max().textContent).toContain('Model max');
    expect(max().disabled).toBe(true);

    await chooseSelect(app, 'data-connection-api-id', 'api1');
    await settle();
    const advice = () => query('[data-connection-context-advice]').textContent;
    const picks = () => queryAll('[data-connection-context] [data-number-pick]').map((el) => el.textContent?.trim());
    modelMenu(app).vm.$emit('update:modelValue', 'small');
    await settle();
    expect(size()).toBe(40000);
    expect(picks()).toEqual(['2k', '4k', '8k', '16k', '32k']);
    modelMenu(app).vm.$emit('update:modelValue', 'big-model');
    await settle();
    expect(size()).toBe(65536);
    expect(advice()).toContain('32k to 64k is ideal');
    // Model max is a choice for the next model too.
    max().click();
    await settle();
    expect(size()).toBe(128000);
    expect(advice()).toContain('More than 64k is fine');
    modelMenu(app).vm.$emit('update:modelValue', 'small');
    modelMenu(app).vm.$emit('update:modelValue', 'big-model');
    await settle();
    expect(size()).toBe(128000);
    modelMenu(app).vm.$emit('update:modelValue', 'plain');
    await settle();
    expect(size()).toBe(32768);
    expect(max().disabled).toBe(true);
    expect(query('[data-connection-context]').textContent).toContain(
      "This model doesn't report its maximum. Enter the size you loaded it with.",
    );

    // Below 8k is allowed, with a note.
    setInput('[data-connection-context-size]', '4096');
    await settle();
    expect(size()).toBe(4096);
    expect(advice()).toContain('Below 8k is not supported');
    setInput('[data-connection-context-size]', '8192');
    await settle();
    expect(advice()).not.toContain('not supported');

    // A size set by hand stays when the list is read again or a model is picked.
    setInput('[data-connection-context-size]', '16384');
    clickButton('[data-connection-fetch-models]');
    await settle();
    expect(size()).toBe(16384);
    modelMenu(app).vm.$emit('update:modelValue', 'big-model');
    await settle();
    expect(size()).toBe(16384);
  });

  it('replaces a size above a known maximum with it and says so', async () => {
    connHarness.connections.list.mockResolvedValue([
      connectionFixture('conn1', { model_context_window: 128000 }),
    ]);
    connHarness.apis.models.mockResolvedValue({
      models: [{ id: 'small', context_window: 4096 }, { id: 'plain' }],
      warnings: [],
    });
    const { app } = mountInApp(ConnectionEditor, { context: context('connection', 'conn1') });
    await settle();
    const input = () => query<HTMLInputElement>('[data-connection-context-size]');
    const errors = () => queryAll('[data-connection-field-error="context_size"]');
    for (const typed of ['2000000', '1280000']) {
      setInput('[data-connection-context-size]', typed);
      await settle();
      expect(draftValue().context_size).toBe(128000);
      expect(errors()[0]?.textContent).toContain('takes at most 128,000 tokens');
      input().dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
      expect(input().value).toBe('128000');
      expect(errors()).toHaveLength(1);
    }
    setInput('[data-connection-context-size]', '64000');
    await settle();
    expect(draftValue().context_size).toBe(64000);
    expect(errors()).toHaveLength(0);

    // A smaller model lowers the size; one without a known maximum takes any.
    clickButton('[data-connection-fetch-models]');
    await settle();
    modelMenu(app).vm.$emit('update:modelValue', 'small');
    await settle();
    expect(draftValue().context_size).toBe(4096);
    expect(input().value).toBe('4096');
    expect(errors()[0]?.textContent).toContain('small takes at most 4,096 tokens');
    modelMenu(app).vm.$emit('update:modelValue', 'plain');
    setInput('[data-connection-context-size]', '9000000');
    await settle();
    expect(draftValue().context_size).toBe(9000000);
    expect(errors()).toHaveLength(0);
  });

  it('offers only the reasoning levels the provider lists for the model', async () => {
    connHarness.connections.list.mockResolvedValue([
      connectionFixture('conn1', {
        model: 'thinker',
        options: { reasoning_effort: 'max' },
        reasoning_efforts: ['low', 'high'],
      }),
    ]);
    connHarness.apis.models.mockResolvedValue({ models: [{ id: 'plain' }], warnings: [] });
    const { app } = mountInApp(ConnectionEditor, { context: context('connection', 'conn1') });
    await settle();
    const select = () =>
      app
        .findAllComponents(USelect)
        .find((found) => found.find('[data-connection-reasoning-effort]').exists()) as unknown as
        | VueWrapper
        | undefined;
    const offered = () =>
      (select()?.props() as { items: { value: string }[] }).items.map((item) => item.value);
    // The saved level is not one of the model's: it stays, so it can be changed.
    expect(offered()).toEqual(['default', 'low', 'high', 'max']);
    select()?.vm.$emit('update:modelValue', 'high');
    await settle();
    expect(draftValue().options).toMatchObject({ reasoning_effort: 'high' });
    // A model the provider says nothing about gets every level.
    modelMenu(app).vm.$emit('update:modelValue', 'plain');
    await settle();
    expect(offered()).toEqual(['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
  });

  it('shows the settings the model takes, and keeps a set one it does not take', async () => {
    connHarness.connections.list.mockResolvedValue([
      connectionFixture('conn1', {
        model: 'saved',
        options: { temperature: 0.8, top_a: 0.1 },
        model_settings: ['temperature', 'top_p', 'min_p'],
      }),
    ]);
    connHarness.apis.models.mockResolvedValue({
      models: [{ id: 'plain' }, { id: 'thinker', settings: ['reasoning_effort'] }],
      warnings: [],
    });
    const { app } = mountInApp(ConnectionEditor, { context: context('connection', 'conn1') });
    await settle();
    const shown = () =>
      queryAll('[data-connection-generation] [data-connection-setting]').map((el) =>
        el.getAttribute('data-connection-setting'),
      );
    const section = () => query('[data-connection-generation]').textContent ?? '';
    expect(shown()).toEqual(['temperature', 'top_p', 'min_p', 'top_a']);
    expect(section()).toContain('Kept, but not sent: saved does not take it.');
    // Always there, with the reason why it would do nothing.
    expect(query('[data-connection-include-reasoning]')).toBeTruthy();
    expect(section()).toContain("Not in the provider's list for this model");

    clickButton('[data-connection-fetch-models]');
    await settle();
    modelMenu(app).vm.$emit('update:modelValue', 'thinker');
    await settle();
    expect(shown()).toEqual(['temperature', 'top_a']);
    expect(draftValue().options).toEqual({ temperature: 0.8, top_a: 0.1 });

    // Nothing known: everything, in the order of the form.
    modelMenu(app).vm.$emit('update:modelValue', 'plain');
    await settle();
    expect(shown()).toEqual([
      'temperature', 'top_p', 'min_p', 'top_k', 'top_a',
      'frequency_penalty', 'presence_penalty', 'repetition_penalty',
    ]);
    expect(section()).not.toContain('not sent:');
    expect(section()).not.toContain("Not in the provider's list");
  });

  it('starts with what matters most and keeps rarely used fields under Advanced', async () => {
    connHarness.connections.list.mockResolvedValue([connectionFixture('conn1', { options: { seed: 7 } })]);
    mountInApp(ConnectionEditor, { context: context('connection', 'conn1') });
    await settle();
    const sections = queryAll('[data-connection-editor] [data-form-section]').map((el) => el.getAttribute('data-form-section'));
    expect(sections.slice(0, 4)).toEqual(['Basics', 'Context', 'Generation settings', 'Advanced']);
    const groups = queryAll('[data-connection-generation] legend').map((el) => el.textContent);
    expect(groups).toEqual(['Reasoning', 'Sampling', 'Penalties']);
    for (const field of ['[data-connection-setting="seed"]', '[data-connection-stop]', '[data-connection-pdf-input]']) {
      expect(query(`[data-connection-advanced] ${field}`)).toBeTruthy();
    }
    // Closed, it says that something in it is set.
    expect(query('[data-connection-advanced] [data-section-changed]')).toBeTruthy();
  });

  it('takes an emptied setting out of the options', async () => {
    connHarness.connections.list.mockResolvedValue([
      connectionFixture('conn1', { options: { temperature: 0.8, top_p: 0.9 } }),
    ]);
    const { app } = mountInApp(ConnectionEditor, { context: context('connection', 'conn1') });
    await settle();
    const field = (key: string) =>
      app.findAllComponents(GenerationNumber).find((each) => each.props('setting').key === key)!;
    field('temperature').vm.$emit('update:modelValue', null);
    field('min_p').vm.$emit('update:modelValue', 0.05);
    await settle();
    expect(draftValue().options).toEqual({ top_p: 0.9, min_p: 0.05 });
  });

  it('holds the size to what the provider lists, and sends that with the model', async () => {
    connHarness.connections.list.mockResolvedValue([
      connectionFixture('conn1', { listed_context: 200000, model_context_window: 200000 }),
    ]);
    // The provider's number is above the catalog's for one model, below for the other.
    connHarness.apis.models.mockResolvedValue({
      models: [
        { id: 'large', context_window: 400000, listed_context: 400000 },
        { id: 'small', context_window: 64000, listed_context: 64000 },
        { id: 'unlisted', context_window: 128000 },
      ],
      warnings: [],
    });
    connHarness.modelLookup.mockResolvedValue({
      found: true, source: 'litellm', warnings: [], entry: { context_window: 128000 },
    });
    const { app } = mountInApp(ConnectionEditor, { context: context('connection', 'conn1') });
    await settle();
    const errors = () =>
      queryAll('[data-connection-field-error="context_size"]').map((el) => el.textContent);
    const pick = async (id: string) => {
      modelMenu(app).vm.$emit('update:modelValue', id);
      await settle();
    };
    const type = async (size: string) => {
      setInput('[data-connection-context-size]', size);
      await settle();
    };

    // List not loaded, same model: the saved maximum holds and is not sent again.
    await type('190000');
    expect(errors()).toEqual([]);
    expect(draftValue()).not.toHaveProperty('listed_context');

    // An id typed without a list: the catalog the server will use decides.
    await pick('typed');
    expect(draftValue().listed_context).toBe(0);
    await vi.waitFor(() => expect(errors()[0]).toContain('typed takes at most 128,000 tokens'));
    expect(connHarness.modelLookup).toHaveBeenCalledWith({ provider: 'openai', model: 'typed' });
    expect(draftValue().context_size).toBe(128000);
    await pick('gpt-4o-mini');
    expect(draftValue()).not.toHaveProperty('listed_context');

    clickButton('[data-connection-fetch-models]');
    await settle();
    await pick('unlisted');
    expect(draftValue().listed_context).toBe(0);
    await pick('large');
    await type('300000');
    expect(errors()).toEqual([]);
    expect(draftValue()).toMatchObject({ context_size: 300000, listed_context: 400000 });
    await pick('small');
    expect(errors()[0]).toContain('small takes at most 64,000 tokens');
    expect(draftValue()).toMatchObject({ context_size: 64000, listed_context: 64000 });

    // Another API lists its own numbers.
    connHarness.apis.models.mockResolvedValue({ models: [], warnings: [] });
    await chooseSelect(app, 'data-connection-api-id', 'api2');
    await settle();
    expect(draftValue().listed_context).toBe(0);
  });

  it('opening the model list changes nothing until the connection is edited', async () => {
    connHarness.apis.models.mockResolvedValue({
      models: [{ id: 'gpt-4o-mini', context_window: 400000, listed_context: 400000 }],
      warnings: [],
    });
    mountInApp(ConnectionEditor, { context: context('connection', 'conn1') });
    await settle();
    clickButton('[data-connection-fetch-models]');
    await settle();
    expect(useDraftsStore().isDirty(draftKey('connection', 'conn1'))).toBe(false);
    setInput('[data-connection-context-size]', '300000');
    await settle();
    expect(draftValue()).toMatchObject({ context_size: 300000, listed_context: 400000 });
  });

  it('shows a fetch failure inline and reads the list again when the API or type changes', async () => {
    const { app } = mountInApp(ConnectionEditor, { context: context('connection', 'conn1') });
    await settle();
    connHarness.apis.models.mockRejectedValueOnce({ message: 'Upstream refused', code: 'upstream' });
    clickButton('[data-connection-fetch-models]');
    await settle();
    expect(query('[data-connection-models-error]').textContent).toContain('Upstream refused');

    connHarness.apis.models.mockResolvedValue({ models: [{ id: 'm1' }], warnings: [] });
    clickButton('[data-connection-fetch-models]');
    await settle();
    expect(modelMenu(app).props('items' as never)).toHaveLength(1);
    await chooseSelect(app, 'data-connection-api-id', 'api2');
    expect(connHarness.apis.models).toHaveBeenLastCalledWith('api2', 'chat');
    await chooseSelect(app, 'data-connection-type', 'tts');
    await settle();
    expect(connHarness.apis.models).toHaveBeenLastCalledWith('api2', 'tts');
    expect(modelMenu(app).props('items' as never)).toHaveLength(1);
  });
});

describe('Connection setup shortcuts', () => {
  it('saves the chat default and hides the button for the current default', async () => {
    connHarness.profile.configGet.mockResolvedValue(configResponse({}, 7));
    connHarness.profile.configPatch.mockImplementation(async () => {
      const values = { chat: { connection_id: 'conn1' } };
      // The worker re-reads the effective profile before the patch resolves.
      mirror.put('profile_effective', 'default', effectiveResponse(values));
      return configResponse(values, 8);
    });
    mountInApp(ConnectionEditor, { context: context('connection', 'conn1') });
    await settle();
    clickButton('[data-connection-set-default]');
    await settle();
    await settle();
    expect(connHarness.profile.configPatch).toHaveBeenCalledWith({
      expected_revision: 7,
      patch: { chat: { connection_id: 'conn1' } },
    });
    expect(queryAll('[data-connection-set-default]')).toHaveLength(0);
  });

  it('opens the API and secret create drafts from the editors that need them', async () => {
    const first = mountInApp(ConnectionEditor, { context: context('connection', '') });
    await settle();
    clickButton('[data-connection-create-api]');
    await settle();
    expect(useConnectionsStore().selection).toMatchObject({ kind: 'api', creating: true });
    first.app.unmount();

    const second = mountInApp(ApiEditor, { context: context('api', '') });
    await settle();
    await chooseProvider(second.app, 'openrouter');
    clickButton('[data-api-create-secret]');
    await settle();
    expect(useConnectionsStore().selection).toMatchObject({ kind: 'secret', creating: true });
  });

  it('returns to the unfinished draft with the new record chosen', async () => {
    // The host shows the connection editor only while a connection is selected.
    const host = defineComponent({
      setup() {
        const connections = useConnectionsStore();
        return () =>
          connections.selection?.kind === 'connection'
            ? h(ConnectionEditor, { context: context('connection', '') })
            : null;
      },
    });
    mountInApp(host);
    const connections = useConnectionsStore();
    const drafts = useDraftsStore();
    connections.selectCreated('connection');
    await settle();
    const key = draftKey('connection', connectionNewEntityId('connection'));
    drafts.setValue(key, (prev: Record<string, unknown>) => ({ ...prev, name: 'Half done' }));
    await settle();
    clickButton('[data-connection-create-api]');
    await settle();
    expect(connections.selection).toMatchObject({ kind: 'api', creating: true });
    expect(drafts.pendingGuard).toBeNull();

    connections.created('api', 'api2');
    await settle();
    expect(connections.selection).toMatchObject({ kind: 'connection', creating: true });
    expect(drafts.get(key)?.value).toMatchObject({ name: 'Half done', api_id: 'api2' });
    expect(connections.prefill).toBeNull();
  });

  it('forgets the detour once something else is selected', () => {
    const connections = useConnectionsStore();
    connections.select('api', 'api1');
    connections.detour('secret');
    connections.select('api', 'api2');
    expect(connections.detourKeys()).toEqual([]);
    connections.created('secret', 'key');
    expect(connections.selection).toMatchObject({ kind: 'secret', id: 'key' });
  });

  it('lists the accepted option keys', async () => {
    mountInApp(ConnectionEditor, { context: context('connection', 'conn1') });
    await settle();
    const text = document.body.textContent ?? '';
    expect(text).toContain('Accepted here: max_completion_tokens, reasoning, thinking, extra_params');
  });
});
