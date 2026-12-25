// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';

const h = vi.hoisted(() => {
  type FakeRecord = {
    id: symbol;
    component: unknown;
    isOpen: boolean;
    isMounted: boolean;
    destroyOnClose: boolean;
    props: Record<string, unknown>;
  };
  const records: FakeRecord[] = [];
  const creates: Array<{ component: unknown; destroyOnClose: boolean }> = [];
  function getRecord(id: symbol): FakeRecord {
    const record = records.find((entry) => entry.id === id);
    if (!record) throw new Error('Overlay not found');
    return record;
  }
  function close(id: symbol): void {
    getRecord(id).isOpen = false;
  }
  function unmount(id: symbol): void {
    const record = getRecord(id);
    record.isMounted = false;
    if (record.destroyOnClose) {
      const index = records.findIndex((entry) => entry.id === id);
      if (index >= 0) records.splice(index, 1);
    }
  }
  function afterLeave(id: symbol): void {
    close(id);
    unmount(id);
  }
  function patch(id: symbol, props: Record<string, unknown>): void {
    const record = getRecord(id);
    record.props = { ...record.props, ...props };
  }
  function open(id: symbol, props?: Record<string, unknown>): void {
    const record = getRecord(id);
    record.props = { ...(props ?? {}) };
    record.isOpen = true;
    record.isMounted = true;
  }
  const api = {
    overlays: records,
    create(component: unknown, options?: { destroyOnClose?: boolean }) {
      const record: FakeRecord = {
        id: Symbol('useOverlay'),
        component,
        isOpen: false,
        isMounted: false,
        destroyOnClose: options?.destroyOnClose === true,
        props: {},
      };
      records.push(record);
      creates.push({ component, destroyOnClose: record.destroyOnClose });
      return {
        id: record.id,
        open: (props?: Record<string, unknown>) => open(record.id, props),
        close: () => close(record.id),
        patch: (props: Record<string, unknown>) => patch(record.id, props),
      };
    },
    open,
    close,
    patch,
    closeAll: () => {
      for (const record of records) record.isOpen = false;
    },
    unmount,
    isOpen: (id: symbol) => getRecord(id).isOpen,
  };
  return {
    route: null as any,
    session: null as any,
    records,
    creates,
    api,
    afterLeave,
  };
});

// Mirrors the vendor `useOverlay` stack contract: per-instance records with
// isOpen/isMounted/destroyOnClose and provider after:leave -> close + unmount.
vi.mock('@nuxt/ui/composables/useOverlay', () => ({
  useOverlay: () => h.api,
}));

vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>();
  const { reactive } = await import('vue');
  const route = reactive({ path: '/chat/c1', fullPath: '/chat/c1' });
  h.route = route;
  return { ...actual, useRoute: () => route,
  useRouter: () => ({ currentRoute: { get value() { return route; } } }) };
});

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const session = reactive({ stepUpOpen: false });
  h.session = session;
  return { useSessionStore: () => session };
});

import OverlayHost from '../OverlayHost.vue';
import OverlaySurfaceDialog from '../OverlaySurfaceDialog.vue';
import StepUpDialog from '../StepUpDialog.vue';
import { closeOverlay, openOverlay, overlayState } from '@/surfaces/overlay';

enableAutoUnmount(afterEach);

beforeEach(() => {
  closeOverlay();
  h.records.splice(0, h.records.length);
  h.creates.splice(0, h.creates.length);
  h.session.stepUpOpen = false;
  h.route.path = '/chat/c1';
  h.route.fullPath = '/chat/c1';
});

describe('OverlayHost flat overlay lifecycle', () => {
  it('opens a fresh destroyOnClose instance per open and closes it on state clear', async () => {
    mount(OverlayHost);
    expect(h.creates).toHaveLength(0);

    expect(openOverlay('app.shortcuts', { surfaceId: 'app.shortcuts' })).toBe(true);
    await nextTick();
    expect(h.creates).toHaveLength(1);
    expect(h.creates[0]!.component).toBe(OverlaySurfaceDialog);
    expect(h.creates[0]!.destroyOnClose).toBe(true);
    expect(h.records).toHaveLength(1);
    const record = h.records[0]!;
    expect(record.id).toBeTypeOf('symbol');
    expect(record.isOpen).toBe(true);
    expect(record.isMounted).toBe(true);
    expect(record.props.surfaceId).toBe('app.shortcuts');
    expect(record.props.context).toEqual({ surfaceId: 'app.shortcuts' });
    expect(record.props.openedState).toBe(overlayState.value);

    closeOverlay();
    await nextTick();
    expect(overlayState.value).toBeNull();
    expect(record.isOpen).toBe(false);
    // destroyOnClose removes the instance only when after:leave lands.
    expect(record.isMounted).toBe(true);
    h.afterLeave(record.id);
    expect(h.records).toHaveLength(0);
  });

  it('never creates a generic overlay instance for declared-only auth.step-up', async () => {
    mount(OverlayHost);
    expect(openOverlay('auth.step-up')).toBe(false);
    await nextTick();
    expect(h.creates).toHaveLength(0);
    expect(h.records).toHaveLength(0);
    expect(overlayState.value).toBeNull();
  });

  it('dismisses flat overlays on query-only route changes (fullPath)', async () => {
    mount(OverlayHost);
    expect(openOverlay('chat.activity', { surfaceId: 'chat.activity', chatId: 'c1' })).toBe(true);
    await nextTick();
    const record = h.records[0]!;
    expect(record.isOpen).toBe(true);
    expect(overlayState.value?.surfaceId).toBe('chat.activity');

    // Same path, different query: fullPath changes and dismisses the overlay.
    h.route.fullPath = '/chat/c1?row=r9&turn=r9';
    await nextTick();
    expect(overlayState.value).toBeNull();
    expect(record.isOpen).toBe(false);
    h.afterLeave(record.id);

    // Opening an overlay does not itself dismiss it. Path-only changes are
    // ignored: dismissal tracks fullPath.
    expect(openOverlay('app.shortcuts')).toBe(true);
    await nextTick();
    expect(overlayState.value?.surfaceId).toBe('app.shortcuts');
    h.route.path = '/elsewhere';
    await nextTick();
    expect(overlayState.value?.surfaceId).toBe('app.shortcuts');
    h.route.path = '/chat/c1';
    h.route.fullPath = '/chat/c1?row=r1';
    await nextTick();
    expect(overlayState.value).toBeNull();
  });

  it('does not dismiss an overlay that was open before mount (no immediate route watch)', async () => {
    expect(openOverlay('app.shortcuts')).toBe(true);
    const opened = overlayState.value;
    mount(OverlayHost);
    await nextTick();
    expect(overlayState.value).toBe(opened);
    expect(h.records).toHaveLength(1);
    expect(h.records[0]!.isOpen).toBe(true);
  });

  it('keeps a reopened overlay mounted when the previous close after:leave lands late', async () => {
    mount(OverlayHost);
    expect(openOverlay('app.shortcuts')).toBe(true);
    await nextTick();
    const first = h.records[0]!;

    closeOverlay();
    await nextTick();
    expect(first.isOpen).toBe(false);
    expect(first.isMounted).toBe(true);

    // Reopen before the previous close's after:leave lands.
    expect(openOverlay('chat.party', { surfaceId: 'chat.party', chatId: 'c1' })).toBe(true);
    await nextTick();
    expect(h.records).toHaveLength(2);
    const second = h.records[1]!;
    expect(second.id).not.toBe(first.id);
    expect(second.isOpen).toBe(true);
    expect(second.props.surfaceId).toBe('chat.party');
    expect(h.creates.every((entry) => entry.destroyOnClose)).toBe(true);

    // Vendor after:leave for the old instance removes only that instance.
    h.afterLeave(first.id);
    expect(h.records).toEqual([second]);
    expect(second.isOpen).toBe(true);
    expect(second.isMounted).toBe(true);
    expect(overlayState.value?.surfaceId).toBe('chat.party');

    closeOverlay();
    await nextTick();
    expect(second.isOpen).toBe(false);
    h.afterLeave(second.id);
    expect(h.records).toHaveLength(0);
  });

  it('survives repeated open/close cycles and out-of-order stale leaves', async () => {
    mount(OverlayHost);
    const pending: symbol[] = [];
    for (let index = 0; index < 4; index += 1) {
      expect(openOverlay('app.shortcuts')).toBe(true);
      await nextTick();
      const record = h.records[h.records.length - 1]!;
      expect(record.isOpen).toBe(true);
      expect(pending).not.toContain(record.id);
      closeOverlay();
      await nextTick();
      expect(record.isOpen).toBe(false);
      pending.push(record.id);
    }
    expect(h.records).toHaveLength(4);

    expect(openOverlay('chat.party', { surfaceId: 'chat.party', chatId: 'c1' })).toBe(true);
    await nextTick();
    const active = h.records[h.records.length - 1]!;
    expect(active.isOpen).toBe(true);

    // Stale leaves for every earlier close remove only their own instances.
    for (const id of pending) h.afterLeave(id);
    expect(h.records).toEqual([active]);
    expect(active.isOpen).toBe(true);
    expect(active.isMounted).toBe(true);
    expect(overlayState.value?.surfaceId).toBe('chat.party');

    closeOverlay();
    await nextTick();
    expect(active.isOpen).toBe(false);
    h.afterLeave(active.id);
    expect(h.records).toHaveLength(0);
  });

  it('ignores a leave unmount that lands before the queued state watcher closes the instance', async () => {
    mount(OverlayHost);
    expect(openOverlay('app.shortcuts')).toBe(true);
    await nextTick();
    const record = h.records[0]!;

    closeOverlay();
    // Provider removes the instance before the watcher microtask flushes; the
    // watcher must not call vendor close(), which throws for removed ids.
    h.afterLeave(record.id);
    await nextTick();
    expect(h.records).toHaveLength(0);
    expect(overlayState.value).toBeNull();
  });
});

describe('OverlayHost step-up instance lifecycle', () => {
  it('opens and closes the session-bound StepUpDialog per open instance', async () => {
    mount(OverlayHost);
    expect(h.creates).toHaveLength(0);

    h.session.stepUpOpen = true;
    await nextTick();
    expect(h.creates).toHaveLength(1);
    expect(h.creates[0]!.component).toBe(StepUpDialog);
    expect(h.creates[0]!.destroyOnClose).toBe(true);
    const first = h.records[0]!;
    expect(first.isOpen).toBe(true);
    expect(first.isMounted).toBe(true);

    h.session.stepUpOpen = false;
    await nextTick();
    expect(first.isOpen).toBe(false);
    expect(first.isMounted).toBe(true);

    // A new step-up request before the previous leave completes gets a new instance.
    h.session.stepUpOpen = true;
    await nextTick();
    expect(h.records).toHaveLength(2);
    const second = h.records[1]!;
    expect(second.id).not.toBe(first.id);
    expect(second.component).toBe(StepUpDialog);
    expect(second.isOpen).toBe(true);

    h.afterLeave(first.id);
    expect(h.records).toEqual([second]);
    expect(second.isOpen).toBe(true);
    expect(second.isMounted).toBe(true);

    h.session.stepUpOpen = false;
    await nextTick();
    expect(second.isOpen).toBe(false);
    h.afterLeave(second.id);
    expect(h.records).toHaveLength(0);
  });
});
