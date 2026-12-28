// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { BehaviorSubject } from 'rxjs';
import UApp from '@nuxt/ui/components/App.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import URadioGroup from '@nuxt/ui/components/RadioGroup.vue';

const listed$ = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('@/sync', async () => {
  const module = (await import('./sync-harness')).createSyncModule() as { sync: Record<string, unknown> };
  module.sync.observeRecord = () => listed$.value;
  return module;
});

import StarterDialog from '../StarterDialog.vue';
import { harness, resetSyncHarness } from './sync-harness';

enableAutoUnmount(afterEach);

const catalog = (pending: boolean) => ({
  universes: [
    { name: 'alpha', display_name: 'Alpha', imported: false, description: 'A harbor.', scenarios: 1, lore: 2, picture: true },
    { name: 'beta', display_name: 'Beta', imported: false },
  ],
  characters: [{ name: 'me', display_name: 'Me', imported: false, persona: true }],
  warnings: [],
  choice_pending: pending,
});
const doc = (pending: boolean) => ({ kind: 'templates', id: 'default', data: catalog(pending), updatedAt: pending ? 1 : 2 });
let mirror: BehaviorSubject<unknown>;

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i += 1) {
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};
const find = (selector: string) => document.body.querySelector<HTMLElement>(selector);

async function start(pending = true) {
  mirror.next(doc(pending));
  harness.library.templates.list.mockResolvedValue(catalog(pending));
  const pinia = createPinia();
  setActivePinia(pinia);
  const app = mount(UApp, {
    props: { toaster: null },
    global: { plugins: [pinia] },
    slots: { default: () => h(StarterDialog) },
    attachTo: document.body,
  });
  await settle();
  const choose = async (value: string) => {
    app.findComponent(URadioGroup).vm.$emit('update:modelValue', value);
    await settle();
  };
  return { app, choose };
}

beforeEach(() => {
  resetSyncHarness();
  mirror = new BehaviorSubject<unknown>(undefined);
  listed$.value = mirror.asObservable();
  harness.library.templates.import.mockImplementation(async () => {
    mirror.next(doc(false));
    return { tally: { added: 1, updated: 0, overwritten: 0, renamed: 0, skipped: 0, duplicate: 0 }, unresolved: [], warnings: [] };
  });
});

describe('StarterDialog', () => {
  it('stays away from a profile that has its answer', async () => {
    await start(false);
    expect(find('[data-starter]')).toBeNull();
  });

  it('adds everything that ships with the preselected default set', async () => {
    await start();
    expect(find('[data-starter-choice]')!.textContent).toContain('2 universes and 1 character');
    expect(find('[data-templates-item]')).toBeNull();
    find('[data-starter-submit]')!.click();
    await settle();
    expect(harness.library.templates.import).toHaveBeenCalledWith({ universes: ['alpha', 'beta'], characters: ['me'], mode: 'skip' });
    expect(find('[data-starter]')).toBeNull();
  });

  it('starts with nothing', async () => {
    const { choose } = await start();
    await choose('none');
    expect(find('[data-starter-submit]')!.textContent).toContain('Start with nothing');
    find('[data-starter-submit]')!.click();
    await settle();
    expect(harness.library.templates.import).toHaveBeenCalledWith({ universes: [], characters: [], mode: 'skip' });
  });

  it('takes cards one by one, with what they are and bring along', async () => {
    const { app, choose } = await start();
    await choose('choose');
    const alpha = find('[data-templates-item="universe:alpha"]')!.textContent;
    expect(alpha).toContain('A harbor.');
    expect(alpha).toContain('Includes 1 scenario, 2 lore entries');
    expect(find('[data-templates-item="character:me"]')!.textContent).toContain('for you to play');
    expect([...document.querySelectorAll('[data-templates-item] img')].map((img) => img.getAttribute('src'))).toEqual(['picture/universe/alpha']);
    find('[data-templates-all="universes"]')!.click();
    await settle();
    app.findAllComponents(UCheckbox)[2]!.vm.$emit('update:modelValue', false);
    await settle();
    expect(find('[data-starter-reason]')).not.toBeNull();
    expect(find('[data-starter-submit]')!.hasAttribute('disabled')).toBe(true);
    app.findAllComponents(UCheckbox)[1]!.vm.$emit('update:modelValue', true);
    await settle();
    find('[data-starter-submit]')!.click();
    await settle();
    expect(harness.library.templates.import).toHaveBeenCalledWith({ universes: ['beta'], characters: [], mode: 'skip' });
  });

  it('closes when another window answers, and asks again after a reset', async () => {
    await start();
    mirror.next(doc(false));
    await settle();
    expect(find('[data-starter]')).toBeNull();
    mirror.next({ ...doc(true), updatedAt: 3 });
    await settle();
    expect(find('[data-starter]')).not.toBeNull();
  });

  it('keeps the question open after a failure, and until the next start when closed', async () => {
    await start();
    harness.library.templates.import.mockRejectedValueOnce({ status: 500, code: 'internal', message: 'disk full' });
    find('[data-starter-submit]')!.click();
    await settle();
    expect(find('[data-starter-error]')!.textContent).toContain('disk full');
    document.body.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="Close"]')!.click();
    await settle();
    expect(find('[data-starter]')).toBeNull();
    expect(harness.library.templates.import).toHaveBeenCalledTimes(1);
  });
});
