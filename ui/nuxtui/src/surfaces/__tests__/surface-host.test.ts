// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, onMounted, reactive } from 'vue';
import type { Component } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import { usePanelSurfaceActive } from '@/composables/panel-surface-active';
import SurfaceHost from '../SurfaceHost.vue';
import { clearSurfaceComponentCache } from '../surface-loader';
import type { SurfaceContext, SurfaceDefinition } from '../types';

const registry = vi.hoisted(() => ({ defs: new Map<string, unknown>() }));

vi.mock('../registry', () => ({
  getSurface: (id: string | null | undefined) =>
    (id ? registry.defs.get(id) : undefined) as SurfaceDefinition | undefined,
}));

enableAutoUnmount(afterEach);

function makeDef(
  id: string,
  load: () => Promise<unknown>,
  overrides: Partial<SurfaceDefinition> = {},
): SurfaceDefinition {
  return {
    id,
    title: () => `Title ${id}`,
    contexts: ['profile'],
    hosts: ['overlay'],
    defaultHost: 'overlay',
    instanceKey: () => 'profile',
    load,
    ...overrides,
  };
}

function bodyComponent(label: string, onMount?: () => void): Component {
  return defineComponent({
    name: `TestBody_${label}`,
    props: { context: { type: Object, default: undefined } },
    setup(props) {
      if (onMount) onMounted(onMount);
      return () =>
        h(
          'div',
          {
            'data-surface-body': label,
            'data-chat': (props.context as SurfaceContext | undefined)?.chatId ?? '',
          },
          `Body ${label}`,
        );
    },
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

function mountHost(props: Record<string, unknown>) {
  return mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(SurfaceHost as Component, props as never) },
  });
}

function mountReactiveHost(initial: {
  surfaceId: string;
  context?: SurfaceContext;
  flow?: boolean;
}) {
  const state = reactive({ ...initial });
  const app = mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () =>
        h(SurfaceHost as Component, {
          surfaceId: state.surfaceId,
          context: state.context,
          flow: state.flow,
        } as never),
    },
  });
  return { app, state };
}

beforeEach(() => {
  registry.defs.clear();
  clearSurfaceComponentCache();
});

afterEach(() => {
  clearSurfaceComponentCache();
});

describe('SurfaceHost layout contract', () => {
  it('fills bounded hosts by default and uses content flow when hosted in a panel scroll body', async () => {
    const fill = mountHost({ surfaceId: 'unknown.surface' });
    await flushPromises();
    const fillRoot = fill.find('[data-surface-host]');
    expect(fillRoot.exists()).toBe(true);
    expect(fillRoot.attributes('data-surface-flow')).toBe('fill');
    expect(fillRoot.classes()).toContain('flex-1');
    expect(fillRoot.classes()).toContain('min-h-0');
    expect(fillRoot.classes()).toContain('overflow-hidden');

    const flow = mountHost({ surfaceId: 'unknown.surface', flow: true });
    await flushPromises();
    const flowRoot = flow.find('[data-surface-host]');
    expect(flowRoot.exists()).toBe(true);
    expect(flowRoot.attributes('data-surface-flow')).toBe('content');
    expect(flowRoot.classes()).toContain('flex-none');
    expect(flowRoot.classes()).not.toContain('flex-1');
    expect(flowRoot.classes()).not.toContain('overflow-hidden');
    expect(flow.text()).toContain('Unknown surface');
  });
});

describe('SurfaceHost panel active binding', () => {
  it('provides the panel-host active flag to the surface body and updates reactively', async () => {
    const activeBody = defineComponent({
      name: 'ActiveProbeBody',
      props: { context: { type: Object, default: undefined } },
      setup() {
        const active = usePanelSurfaceActive();
        return () => h('div', { 'data-surface-active': String(active.value) }, 'Active body');
      },
    });
    registry.defs.set('test.active', makeDef('test.active', async () => ({ default: activeBody })));
    const state = reactive({ active: true });
    const app = mount(UApp, {
      props: { toaster: null },
      slots: {
        default: () =>
          h(SurfaceHost as Component, {
            surfaceId: 'test.active',
            active: state.active,
          } as never),
      },
    });
    await flushPromises();
    expect(app.find('[data-surface-active]').attributes('data-surface-active')).toBe('true');
    state.active = false;
    await nextTick();
    expect(app.find('[data-surface-active]').attributes('data-surface-active')).toBe('false');
  });
});

describe('SurfaceHost module-scope body cache', () => {
  it('reuses the resolved component across remounts without a skeleton or loader re-run', async () => {
    const load = vi.fn(async () => ({ default: bodyComponent('cached') }));
    registry.defs.set('test.cached', makeDef('test.cached', load));

    const first = mountHost({ surfaceId: 'test.cached' });
    await flushPromises();
    expect(first.find('[data-surface-body="cached"]').text()).toBe('Body cached');
    expect(load).toHaveBeenCalledTimes(1);
    first.unmount();

    const second = mountHost({ surfaceId: 'test.cached' });
    expect(second.find('[data-surface-body="cached"]').exists()).toBe(true);
    expect(second.find('[aria-busy="true"]').exists()).toBe(false);
    await flushPromises();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('shows a skeleton only while the first load is pending and dedupes concurrent mounts', async () => {
    const pending = deferred<unknown>();
    const load = vi.fn(() => pending.promise);
    registry.defs.set('test.slow', makeDef('test.slow', load));

    const first = mountHost({ surfaceId: 'test.slow' });
    const second = mountHost({ surfaceId: 'test.slow' });
    expect(load).toHaveBeenCalledTimes(1);
    expect(first.find('[aria-busy="true"]').exists()).toBe(true);
    expect(second.find('[aria-busy="true"]').exists()).toBe(true);

    pending.resolve({ default: bodyComponent('slow') });
    await flushPromises();
    expect(first.find('[data-surface-body="slow"]').exists()).toBe(true);
    expect(second.find('[data-surface-body="slow"]').exists()).toBe(true);
    expect(first.find('[aria-busy="true"]').exists()).toBe(false);
    expect(second.find('[aria-busy="true"]').exists()).toBe(false);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('does not cache failed loads and lets Retry re-invoke the loader', async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce({ default: bodyComponent('recovered') });
    registry.defs.set('test.retry', makeDef('test.retry', load));

    const app = mountHost({ surfaceId: 'test.retry' });
    await flushPromises();
    expect(load).toHaveBeenCalledTimes(1);
    expect(app.text()).toContain('Failed to load Title test.retry: network down');
    const retry = app.findAll('button').find((button) => button.text().includes('Retry'));
    expect(retry, 'Retry button').toBeDefined();

    await retry!.trigger('click');
    await flushPromises();
    expect(load).toHaveBeenCalledTimes(2);
    expect(app.find('[data-surface-body="recovered"]').exists()).toBe(true);
    expect(app.find('[aria-busy="true"]').exists()).toBe(false);
  });

  it('does not cache a module without a component export', async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ default: bodyComponent('valid') });
    registry.defs.set('test.invalid', makeDef('test.invalid', load));

    const app = mountHost({ surfaceId: 'test.invalid' });
    await flushPromises();
    expect(app.text()).toContain('did not export a component');
    const retry = app.findAll('button').find((button) => button.text().includes('Retry'));
    await retry!.trigger('click');
    await flushPromises();
    expect(load).toHaveBeenCalledTimes(2);
    expect(app.find('[data-surface-body="valid"]').exists()).toBe(true);
  });

  it('caches each surface id independently', async () => {
    const loadA = vi.fn(async () => ({ default: bodyComponent('A') }));
    const loadB = vi.fn(async () => ({ default: bodyComponent('B') }));
    registry.defs.set('test.a', makeDef('test.a', loadA));
    registry.defs.set('test.b', makeDef('test.b', loadB));

    const a = mountHost({ surfaceId: 'test.a' });
    await flushPromises();
    expect(a.find('[data-surface-body="A"]').exists()).toBe(true);
    a.unmount();

    const b = mountHost({ surfaceId: 'test.b' });
    await flushPromises();
    expect(b.find('[data-surface-body="B"]').exists()).toBe(true);
    expect(loadA).toHaveBeenCalledTimes(1);
    expect(loadB).toHaveBeenCalledTimes(1);

    const again = mountHost({ surfaceId: 'test.a' });
    await flushPromises();
    expect(again.find('[data-surface-body="A"]').exists()).toBe(true);
    expect(loadA).toHaveBeenCalledTimes(1);
    expect(loadB).toHaveBeenCalledTimes(1);
  });

  it('remounts the cached body when context/extra changes without reloading the module', async () => {
    let mounts = 0;
    const load = vi.fn(async () => ({
      default: bodyComponent('ctx', () => {
        mounts += 1;
      }),
    }));
    registry.defs.set(
      'test.ctx',
      makeDef('test.ctx', load, {
        instanceKey: (ctx) =>
          `chat:${ctx?.chatId ?? 'none'}:${JSON.stringify(ctx?.extra ?? {})}`,
      }),
    );

    const { app, state } = mountReactiveHost({
      surfaceId: 'test.ctx',
      context: { surfaceId: 'test.ctx', chatId: 'c1' },
    });
    await flushPromises();
    expect(mounts).toBe(1);
    expect(app.find('[data-chat="c1"]').exists()).toBe(true);

    state.context = { surfaceId: 'test.ctx', chatId: 'c2', extra: { mode: 'grid' } };
    await nextTick();
    await flushPromises();
    expect(mounts).toBe(2);
    expect(app.find('[data-chat="c2"]').exists()).toBe(true);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
