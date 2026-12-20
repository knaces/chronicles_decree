// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import UApp from '@nuxt/ui/components/App.vue';

vi.mock('@/stores', async () => {
  const { useDraftsStore } = await import('@/stores/drafts');
  return { useDraftsStore };
});

import DraftGuardHost from '../DraftGuardHost.vue';
import { useDraftsStore } from '@/stores/drafts';
import type { DraftEcho } from '@/stores/drafts';

enableAutoUnmount(afterEach);

interface Value {
  name: string;
}

function value(name: string): Value {
  return { name };
}

let pinia: ReturnType<typeof createPinia>;

function mountHost() {
  pinia = createPinia();
  setActivePinia(pinia);
  const wrapper = mount(UApp, {
    props: { toaster: null },
    global: { plugins: [pinia] },
    slots: { default: () => h(DraftGuardHost) },
    attachTo: document.body,
  });
  return wrapper;
}

async function settle(): Promise<void> {
  await nextTick();
  await nextTick();
  await flushPromises();
}

function bodyButton(selector: string): HTMLButtonElement {
  const button = document.body.querySelector<HTMLButtonElement>(selector);
  expect(button, selector).not.toBeNull();
  return button!;
}

describe('DraftGuardHost', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = '';
  });

  it('renders nothing while no guard is pending', async () => {
    mountHost();
    await settle();
    expect(document.body.querySelector('[data-draft-guard]')).toBeNull();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  it('single dirty: renders Save/Discard/Stay with hooks and accessible names; Stay resolves false', async () => {
    mountHost();
    const drafts = useDraftsStore();
    const key = drafts.open<Value>({
      kind: 'universe',
      id: 'u1',
      value: value('a'),
      revision: 1,
      save: vi.fn(async (payload: Value, expected: number): Promise<DraftEcho<Value>> => ({
        value: payload,
        revision: expected + 1,
      })),
    });
    drafts.setValue<Value>(key, value('local'));

    const decision = drafts.requestLeave();
    await settle();

    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(document.body.querySelector('[data-container-header] [data-container-title]')?.textContent).toContain(
      'Unsaved changes',
    );
    const guard = document.body.querySelector('[data-draft-guard]');
    expect(guard).not.toBeNull();
    expect(guard?.getAttribute('data-draft-guard-mode')).toBe('single');
    expect(document.body.querySelector('[data-draft-guard-message]')?.textContent).toContain(
      'You have unsaved changes',
    );
    expect(document.body.querySelector('[data-draft-guard-error]')).toBeNull();
    expect(bodyButton('[data-draft-guard-save]').textContent?.trim()).toBe('Save');
    expect(bodyButton('[data-draft-guard-discard]').textContent?.trim()).toBe('Discard');
    expect(bodyButton('[data-draft-guard-stay]').textContent?.trim()).toBe('Stay');

    bodyButton('[data-draft-guard-stay]').click();
    await settle();
    await expect(decision).resolves.toBe(false);
    expect(drafts.pendingGuard).toBeNull();
    expect(drafts.isDirty(key)).toBe(true);
    expect(document.body.querySelector('[data-draft-guard]')).toBeNull();
  });

  it('multiple dirty: labels use Save all/Discard all and a save failure keeps the guard open with inline error', async () => {
    mountHost();
    const drafts = useDraftsStore();
    const saveA = vi
      .fn()
      .mockRejectedValue({ status: 500, code: 'internal', message: 'Save offline' });
    const saveB = vi.fn(async (payload: Value, expected: number): Promise<DraftEcho<Value>> => ({
      value: payload,
      revision: expected + 1,
    }));
    const keyA = drafts.open<Value>({
      kind: 'universe',
      id: 'a',
      value: value('a'),
      revision: 1,
      save: saveA,
    });
    const keyB = drafts.open<Value>({
      kind: 'character',
      id: 'b',
      value: value('b'),
      revision: 1,
      save: saveB,
    });
    drafts.setValue<Value>(keyA, value('local-a'));
    drafts.setValue<Value>(keyB, value('local-b'));

    let settled: boolean | null = null;
    const decision = drafts.requestLeave().then((result) => {
      settled = result;
      return result;
    });
    await settle();

    const guard = document.body.querySelector('[data-draft-guard]');
    expect(guard?.getAttribute('data-draft-guard-mode')).toBe('multiple');
    expect(document.body.querySelector('[data-draft-guard-message]')?.textContent).toContain(
      '2 drafts',
    );
    expect(bodyButton('[data-draft-guard-save]').textContent?.trim()).toBe('Save all');
    expect(bodyButton('[data-draft-guard-discard]').textContent?.trim()).toBe('Discard all');
    expect(bodyButton('[data-draft-guard-stay]').textContent?.trim()).toBe('Stay');

    bodyButton('[data-draft-guard-save]').click();
    await settle();
    expect(saveA).toHaveBeenCalledTimes(1);
    expect(saveB).not.toHaveBeenCalled();
    expect(drafts.pendingGuard?.busy).toBe(false);
    expect(settled).toBeNull();
    const alert = document.body.querySelector('[data-draft-guard-error]');
    expect(alert).not.toBeNull();
    expect(alert?.getAttribute('role')).toBe('alert');
    expect(alert?.textContent).toContain('Save offline');
    expect(document.body.querySelector('[data-draft-guard]')).not.toBeNull();

    bodyButton('[data-draft-guard-discard]').click();
    await settle();
    await expect(decision).resolves.toBe(true);
    expect(settled).toBe(true);
    expect(drafts.pendingGuard).toBeNull();
    expect(drafts.drafts).toEqual({});
    expect(document.body.querySelector('[data-draft-guard]')).toBeNull();
  });

  it('Save all succeeds sequentially and resolves the leave request', async () => {
    mountHost();
    const drafts = useDraftsStore();
    const calls: string[] = [];
    const save = (id: string) =>
      vi.fn(async (payload: Value, expected: number): Promise<DraftEcho<Value>> => {
        calls.push(id);
        return { value: payload, revision: expected + 1 };
      });
    const keyA = drafts.open<Value>({
      kind: 'universe',
      id: 'a',
      value: value('a'),
      revision: 1,
      save: save('a'),
    });
    const keyB = drafts.open<Value>({
      kind: 'universe',
      id: 'b',
      value: value('b'),
      revision: 1,
      save: save('b'),
    });
    drafts.setValue<Value>(keyA, value('local-a'));
    drafts.setValue<Value>(keyB, value('local-b'));
    const decision = drafts.requestLeave();
    await settle();

    bodyButton('[data-draft-guard-save]').click();
    await settle();
    await expect(decision).resolves.toBe(true);
    expect(calls).toEqual(['a', 'b']);
    expect(drafts.pendingGuard).toBeNull();
    expect(drafts.isDirty(keyA)).toBe(false);
    expect(drafts.isDirty(keyB)).toBe(false);
    expect(document.body.querySelector('[data-draft-guard]')).toBeNull();
  });
});
