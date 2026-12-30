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
  const library = (await import('@/components/library/__tests__/sync-harness')).createSyncModule() as {
    sync: Record<string, unknown>;
  };
  const module = (await import('@/components/connections/__tests__/connection-test-utils')).createConnectionSyncModule() as {
    sync: Record<string, unknown> & { observeRecord: (kind: string, id: string) => unknown; observeRecords: (kind: string) => unknown };
  };
  const { observeRecord, observeRecords } = module.sync;
  const cards = library.sync.observeRecords as (kind: string) => unknown;
  Object.assign(module.sync, {
    library: library.sync.library,
    media: library.sync.media,
    observeJobs: library.sync.observeJobs,
    observeRecord: (kind: string, id: string) => (kind === 'templates' ? listed$.value : observeRecord(kind, id)),
    observeRecords: (kind: string) => (kind === 'character' ? cards(kind) : observeRecords(kind)),
  });
  return module;
});

import StarterDialog from '../StarterDialog.vue';
import ProviderPicker from '@/components/connections/ProviderPicker.vue';
import ModelPicker from '@/components/connections/ModelPicker.vue';
import { harness, resetSyncHarness } from '@/components/library/__tests__/sync-harness';
import {
  connHarness,
  configResponse,
  resetConnectionHarness,
  uiPrefs,
} from '@/components/connections/__tests__/connection-test-utils';
import { useStarterStore } from '@/stores';

enableAutoUnmount(afterEach);

const catalog = (pending: boolean) => ({
  universes: [
    { name: 'alpha', display_name: 'Alpha', imported: false, description: 'A harbor.', scenarios: 1, lore: 2, picture: true },
    { name: 'beta', display_name: 'Beta', imported: false },
  ],
  characters: [{ name: 'me', display_name: 'Me', imported: false, persona: true }],
  // Listed by the server, and no part of the guided start.
  lorebooks: [{ name: 'sometimes', display_name: 'Sometimes', imported: false }],
  warnings: [],
  choice_pending: pending,
});
const doc = (pending: boolean) => ({ kind: 'templates', id: 'default', data: catalog(pending), updatedAt: pending ? 1 : 2 });
let mirror: BehaviorSubject<unknown>;

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) {
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};
const find = (selector: string) => document.body.querySelector<HTMLElement>(selector);
const click = async (selector: string) => {
  find(selector)!.click();
  await settle();
};
const type = async (selector: string, value: string) => {
  const el = find(selector) as HTMLInputElement;
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
};
const next = async () => {
  find('#starter-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle();
};
const label = () => find('[data-starter-submit]')!.textContent!.trim();
const reason = () => find('[data-starter-reason]')!.textContent!.trim();
const closeButton = '[role="dialog"] button[aria-label="Close"]';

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
  const provider = async (id: string) => {
    app.findComponent(ProviderPicker).vm.$emit('update:modelValue', id);
    await settle();
  };
  const model = async (id: string) => {
    app.findComponent(ModelPicker).vm.$emit('update:modelValue', id);
    await settle();
  };
  return { app, choose, provider, model };
}
/** Past the first two steps. */
async function atLibrary() {
  const started = await start();
  await click('[data-starter-skip]');
  await click('[data-starter-skip]');
  return started;
}

const sheet = (body: Record<string, unknown>, revision: number) => ({ id: 'p1', tags: [], ...body, revision });

beforeEach(() => {
  resetSyncHarness();
  resetConnectionHarness();
  mirror = new BehaviorSubject<unknown>(undefined);
  listed$.value = mirror.asObservable();
  harness.library.templates.import.mockImplementation(async () => {
    mirror.next(doc(false));
    return { tally: { added: 1, updated: 0, overwritten: 0, renamed: 0, skipped: 0, duplicate: 0 }, unresolved: [], warnings: [] };
  });
  harness.library.characters.list.mockResolvedValue({ characters: [] });
  connHarness.profile.configGet.mockResolvedValue(configResponse({}, 4));
  connHarness.profile.configPatch.mockResolvedValue(configResponse({}, 5));
  let revision = 0;
  harness.library.characters.create.mockImplementation(async (body) => sheet(body, (revision += 1)));
  harness.library.characters.update.mockImplementation(async (_id, body) => sheet(body, (revision += 1)));
  connHarness.secrets.put.mockImplementation(async (name) => ({ name, account: '', revision: 1, created_at: 1, updated_at: 1 }));
  connHarness.apis.create.mockImplementation(async (body) => ({ id: 'a1', ...body, created_at: 1, updated_at: 1, revision: 1 }));
  connHarness.apis.update.mockImplementation(async (_id, body) => ({ id: 'a1', ...body, created_at: 1, updated_at: 1, revision: 2 }));
  connHarness.apis.models.mockResolvedValue({ models: [{ id: 'maker/big', context_window: 32000 }], warnings: [] });
  connHarness.connections.create.mockImplementation(async (body) => ({ id: 'c1', ...body, created_at: 1, updated_at: 1, revision: 1 }));
  connHarness.connections.update.mockImplementation(async (_id, body) => ({ id: 'c1', type: 'chat', ...body, created_at: 1, updated_at: 1, revision: 2 }));
  connHarness.connections.test.mockResolvedValue({ ok: true, latency_ms: 5 });
});

describe('guided start', () => {
  it('stays away from a profile that has its answer, until it is opened', async () => {
    await start(false);
    expect(find('[data-starter]')).toBeNull();
    useStarterStore().start();
    await settle();
    expect(find('[data-starter-persona]')).not.toBeNull();
    await click(closeButton);
    expect(find('[data-starter]')).toBeNull();
  });

  it('saves the persona, makes it the default, and changes it after Back', async () => {
    await start();
    expect(reason()).toContain('Give yourself a name');
    await type('[data-starter-persona-name]', 'Mira');
    await type('[data-starter-persona-text] textarea, textarea[data-starter-persona-text]', 'A sailor.');
    await next();
    expect(harness.library.characters.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Mira', persona: true, data: expect.objectContaining({ description: { description: 'A sailor.' } }) }),
    );
    expect(connHarness.profile.configPatch).toHaveBeenCalledWith({ expected_revision: 4, patch: { party: { user_character_id: 'p1' } } });
    expect(find('[data-starter-connection]')).not.toBeNull();
    await click('[data-starter-back]');
    expect((find('[data-starter-persona-name]') as HTMLInputElement).value).toBe('Mira');
    await type('[data-starter-persona-name]', 'Mara');
    await next();
    expect(harness.library.characters.update).toHaveBeenCalledWith('p1', expect.objectContaining({ name: 'Mara', expected_revision: 1 }));
    expect(harness.library.characters.create).toHaveBeenCalledTimes(1);
  });

  it('makes key, API and connection of a hosted service, and tries it', async () => {
    const { provider, model } = await start();
    await click('[data-starter-skip]');
    expect(uiPrefs.set).toHaveBeenCalledWith('starterSkipped', ['persona']);
    await provider('deepseek');
    expect(reason()).toBe('Enter your key.');
    await type('[data-starter-key]', 'abc');
    expect(label()).toBe('Load models');
    await next();
    expect(connHarness.secrets.put).toHaveBeenCalledWith('DeepSeek key', { value: 'abc' });
    expect(connHarness.apis.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'DeepSeek', base_url: 'https://api.deepseek.com', secret_name: 'DeepSeek key' }),
    );
    expect(reason()).toBe('Choose a model.');
    await model('maker/big');
    connHarness.connections.test.mockResolvedValueOnce({ ok: false, latency_ms: 0, error: 'bad key' });
    await next();
    expect(connHarness.connections.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'big', api_id: 'a1', model: 'maker/big', context_size: 32000, type: 'chat' }),
    );
    expect(find('[data-starter-error]')!.textContent).toContain('bad key');
    // The key is corrected, not added a second time.
    await type('[data-starter-key]', 'abd');
    await next();
    expect(connHarness.secrets.put).toHaveBeenLastCalledWith('DeepSeek key', { value: 'abd' });
    expect(label()).toBe('Save and test');
    await next();
    expect(connHarness.connections.create).toHaveBeenCalledTimes(1);
    expect(find('[data-starter-library]')).not.toBeNull();
  });

  it('needs no key for a program on the own computer', async () => {
    const { provider } = await start();
    await click('[data-starter-skip]');
    await provider('ollama');
    expect(find('[data-starter-key]')).toBeNull();
    expect(reason()).toBe('');
    await next();
    expect(connHarness.secrets.put).not.toHaveBeenCalled();
    expect(connHarness.apis.create).toHaveBeenCalledWith(expect.objectContaining({ base_url: 'http://my-computer:11434/v1' }));
  });

  it('does not send a saved key to another provider', async () => {
    const { provider } = await start();
    await click('[data-starter-skip]');
    await provider('deepseek');
    await type('[data-starter-key]', 'abc');
    await next();
    await provider('mistral');
    expect(reason()).toBe('Enter your key.');
    await type('[data-starter-key]', 'xyz');
    await next();
    expect(connHarness.secrets.put).toHaveBeenLastCalledWith('Mistral key', { value: 'xyz' });
    expect(connHarness.apis.update).toHaveBeenCalledWith('a1', expect.objectContaining({ name: 'Mistral', secret_name: 'Mistral key' }));
    expect(connHarness.secrets.delete).toHaveBeenCalledWith('DeepSeek key');
  });

  it('adds everything that ships with the preselected default set', async () => {
    await atLibrary();
    expect(find('[data-starter-choice]')!.textContent).toContain('2 universes and 1 character');
    expect(find('[data-templates-item]')).toBeNull();
    await next();
    expect(harness.library.templates.import).toHaveBeenCalledWith({ universes: ['alpha', 'beta'], characters: ['me'], lorebooks: [], mode: 'skip' });
    expect(find('[data-starter]')).toBeNull();
  });

  it('starts with nothing', async () => {
    const { choose } = await atLibrary();
    await choose('none');
    expect(label()).toBe('Start with nothing');
    await next();
    expect(harness.library.templates.import).toHaveBeenCalledWith({ universes: [], characters: [], lorebooks: [], mode: 'skip' });
  });

  it('takes cards one by one, with what they are and bring along', async () => {
    const { app, choose } = await atLibrary();
    await choose('choose');
    const alpha = find('[data-templates-item="universe:alpha"]')!.textContent;
    expect(alpha).toContain('A harbor.');
    expect(alpha).toContain('Includes 1 scenario, 2 lore entries');
    expect(find('[data-templates-item="character:me"]')!.textContent).toContain('for you to play');
    expect([...document.querySelectorAll('[data-templates-item] img')].map((img) => img.getAttribute('src'))).toEqual(['picture/universe/alpha']);
    await click('[data-templates-all="universes"]');
    app.findAllComponents(UCheckbox)[2]!.vm.$emit('update:modelValue', false);
    await settle();
    expect(reason()).toContain('Tick at least one');
    expect(find('[data-starter-submit]')!.hasAttribute('disabled')).toBe(true);
    app.findAllComponents(UCheckbox)[1]!.vm.$emit('update:modelValue', true);
    await settle();
    await next();
    expect(harness.library.templates.import).toHaveBeenCalledWith({ universes: ['beta'], characters: [], lorebooks: [], mode: 'skip' });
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

  it('keeps what is typed when another window answers, and asks before it is lost', async () => {
    await start();
    await type('[data-starter-persona-name]', 'Mira');
    mirror.next(doc(false));
    await settle();
    expect((find('[data-starter-persona-name]') as HTMLInputElement).value).toBe('Mira');
    await click(closeButton);
    expect(document.body.textContent).toContain('What you entered here is lost.');
  });

  it('keeps the question open after a failure, and until the next start when closed', async () => {
    await atLibrary();
    harness.library.templates.import.mockRejectedValueOnce({ status: 500, code: 'internal', message: 'disk full' });
    await next();
    expect(find('[data-starter-error]')!.textContent).toContain('disk full');
    await click(closeButton);
    expect(find('[data-starter]')).toBeNull();
    expect(harness.library.templates.import).toHaveBeenCalledTimes(1);
  });
});
