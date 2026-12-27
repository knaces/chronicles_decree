// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount } from '@vue/test-utils';
import type { VueWrapper } from '@vue/test-utils';
import UInputMenu from '@nuxt/ui/components/InputMenu.vue';

vi.mock('@/sync', async () => (await import('./connection-test-utils')).createConnectionSyncModule());

import ConnectionEditor from '../ConnectionEditor.vue';
import { readWorkflow } from '../workflow-file';
import {
  apiFixture,
  chooseSelect,
  clickButton,
  connHarness,
  connectionFixture,
  mountInApp,
  query,
  queryAll,
  resetConnectionHarness,
  setInput,
  settle,
} from './connection-test-utils';
import { draftKey, useDraftsStore } from '@/stores';
import type { ConnectionDraftValue } from '@/stores';

enableAutoUnmount(afterEach);

beforeEach(() => {
  resetConnectionHarness();
  document.body.innerHTML = '';
});

const draft = () => useDraftsStore().get<ConnectionDraftValue>(draftKey('connection', 'conn1'))!.value;

async function open(protocol: string, over: Record<string, unknown> = {}) {
  connHarness.apis.list.mockResolvedValue([apiFixture('api1', { protocol }), apiFixture('api2')]);
  connHarness.connections.list.mockResolvedValue([connectionFixture('conn1', { type: 'image', model: 'm', options: {}, ...over })]);
  connHarness.apis.models.mockResolvedValue({
    models: [{ id: 'castle' }, { id: 'flux', owned_by: 'diffusion_model' }, { id: 'kontext', owned_by: 'edit_model', reference_images: 1 }],
    warnings: [],
  });
  connHarness.apis.imageChoices.mockResolvedValue({
    samplers: [{ id: 'euler', name: 'Euler' }],
    schedulers: protocol === 'a1111' ? [] : [{ id: 'karras' }],
    ...(protocol === 'swarmui' ? { width: 1152, height: 896 } : {}),
  });
  const { app } = mountInApp(ConnectionEditor, {
    context: { surfaceId: 'connection.editor', entityKind: 'connection', entityId: 'conn1' },
  });
  await settle();
  return app;
}

function menu(app: VueWrapper, selector: string): VueWrapper {
  return app.findAllComponents(UInputMenu).find((item) => item.find(selector).exists()) as unknown as VueWrapper;
}

describe('pictures from a program of the user', () => {
  it('shows only for such a program, without a context size', async () => {
    await open('openai');
    expect(queryAll('[data-connection-picture-size]')).toHaveLength(0);
    expect(queryAll('[data-connection-context]')).toHaveLength(1);
  });

  it('fills lists from the program and stores typed settings', async () => {
    const app = await open('swarmui');
    expect(queryAll('[data-connection-context]')).toHaveLength(0);
    expect(queryAll('[data-connection-workflow]')).toHaveLength(0);
    menu(app, '[data-connection-picture-list="sampler"]').vm.$emit('focus');
    await settle();
    expect(connHarness.apis.imageChoices).toHaveBeenCalledWith('api1', 'm');
    expect(menu(app, '[data-connection-picture-list="sampler"]').props('items' as never)).toMatchObject([{ value: 'euler' }]);
    menu(app, '[data-connection-picture-list="sampler"]').vm.$emit('update:modelValue', 'euler');
    await settle();
    // The size the program states for the model comes first.
    expect(queryAll('[data-connection-size-pick]')[0]!.textContent).toContain('1152 x 896');
    clickButton('[data-connection-size-pick]');
    await settle();
    expect(draft().options).toEqual({ sampler: 'euler', width: 1152, height: 896 });
    menu(app, '[data-connection-picture-list="sampler"]').vm.$emit('update:modelValue', '');
    await settle();
    expect(draft().options).toEqual({ width: 1152, height: 896 });
  });

  it('hides the scheduler where the program has none to choose', async () => {
    const app = await open('a1111');
    expect(queryAll('[data-connection-picture-list]')).toHaveLength(2);
    menu(app, '[data-connection-picture-list="sampler"]').vm.$emit('focus');
    await settle();
    expect(queryAll('[data-connection-picture-list]')).toHaveLength(1);
  });

  it('takes a workflow, offers its own models, and goes back to the built-in one', async () => {
    const app = await open('comfyui', { model: '' });
    const models = async () => {
      clickButton('[data-connection-fetch-models]');
      await settle();
      return (menu(app, '[data-connection-model]').props('items' as never) as Array<{ value: string }>).map((item) => item.value);
    };
    // The built-in workflow cannot load a bare diffusion model.
    expect(await models()).toEqual(['castle', 'kontext']);
    query('[data-connection-workflow] button').click();
    await settle();
    setInput('[data-connection-workflow-text]', '{"nodes": []}');
    await settle();
    clickButton('[data-connection-workflow-use]');
    await settle();
    expect(query('[data-connection-workflow]').textContent).toContain('Export (API)');
    setInput('[data-connection-workflow-text]', '{"1": {"class_type": "KSampler", "inputs": {}}}');
    await settle();
    clickButton('[data-connection-workflow-use]');
    await settle();
    expect(draft()).toMatchObject({ model: 'workflow', options: { workflow: { 1: { class_type: 'KSampler' } } } });
    expect(await models()).toEqual(['workflow', 'castle', 'flux', 'kontext']);
    clickButton('[data-connection-workflow-remove]');
    await settle();
    expect(draft()).toMatchObject({ model: '', options: {} });
  });

  it('makes a connection to such a program an image connection', async () => {
    const app = await open('openai', { type: 'chat' });
    connHarness.apis.list.mockResolvedValue([apiFixture('api1'), apiFixture('api2', { protocol: 'a1111' })]);
    const { useSettingsStore } = await import('@/stores');
    await useSettingsStore().loadApis(true);
    await settle();
    await chooseSelect(app, 'data-connection-api-id', 'api2');
    expect(draft()).toMatchObject({ api_id: 'api2', type: 'image' });
  });
});

describe('readWorkflow', () => {
  it('says what is wrong with a file', () => {
    expect(readWorkflow('nope').error).toContain('not a JSON file');
    expect(readWorkflow('{}').error).toContain('no workflow');
    expect(readWorkflow('{"1": {}}')).toEqual({ workflow: { 1: {} }, error: '' });
  });

  it.each([
    ['openai', {}, 1], ['swarmui', {}, 1], ['koboldcpp', {}, 1], ['a1111', {}, 0], ['comfyui', {}, 1],
    ['comfyui', { workflow: { 1: { class_type: 'LoadImage', inputs: {} } } }, 1],
  ])('offers avatars as references where the program paints from them: %s %j', async (protocol, options, shown) => {
    await open(protocol, { options });
    expect(queryAll('[data-connection-send-avatars]')).toHaveLength(shown);
  });
});
