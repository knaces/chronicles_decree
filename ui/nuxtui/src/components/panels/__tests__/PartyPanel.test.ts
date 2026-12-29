// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { defineComponent, h, nextTick, reactive, ref } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import type { VueWrapper } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import UInputNumber from '@nuxt/ui/components/InputNumber.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import TagListInput from '@/components/library/editors/TagListInput.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import type { SurfaceContext } from '@/surfaces/types';

const mocks = vi.hoisted(() => ({
  chat: null as any,
  settings: null as any,
  collections: null as any,
  run: null as any,
  lore: null as any,
  library: { error: null as any, addUniverseCharacters: vi.fn() },
}));

vi.mock('@/stores', async () => {
  const { reactive: makeReactive } = await import('vue');
  mocks.chat = makeReactive({
    activeChatId: 'c1' as string | null,
    party: null as any,
    partyLoading: false,
    partyError: null as any,
    partyLoaded: true,
    settings: null as any,
    error: null as any,
    canGenerateParty: true,
    partyActivity: {} as any,
    stop: vi.fn(async () => ({ ok: true }) as any),
    generateParty: vi.fn(async () => ({ ok: true }) as any),
    loadParty: vi.fn(async () => null as any),
    updateParty: vi.fn(async () => null as any),
    clearPartyError: vi.fn(() => {
      mocks.chat.partyError = null;
    }),
    updateSettings: vi.fn(async () => null as any),
    resyncChat: vi.fn(async () => null as any),
    clearError: vi.fn(() => {
      mocks.chat.error = null;
    }),
  });
  mocks.lore = { load: vi.fn(async () => undefined) };
  mocks.run = makeReactive({ run: null as any });
  mocks.settings = makeReactive({
    loaded: true,
    loading: false,
    error: null as any,
    chatConnections: [] as any[],
    ensureLoaded: vi.fn(async () => undefined),
    refresh: vi.fn(async () => undefined),
  });
  mocks.collections = makeReactive({
    characters: [] as any[],
    universes: [] as any[],
    loaded: { characters: true },
    loading: { characters: false },
    errors: { characters: null as any },
    ensureLoaded: vi.fn(async () => undefined),
    refresh: vi.fn(async () => undefined),
  });
  const { draftKey, useDraftsStore } = await import('@/stores/drafts');
  return {
    draftKey,
    useDraftsStore,
    usePartyRunStore: () => mocks.run,
    useChatStore: () => mocks.chat,
    useSettingsStore: () => mocks.settings,
    useCollectionsStore: () => mocks.collections,
    useLibraryStore: () => mocks.library,
    useChatLoreStore: () => mocks.lore,
    useAvatarsStore: () => ({ urlFor: () => '' }),
  };
});

// Its starred entries have tests of their own (StarredSection).
vi.mock('../MemberNotes.vue', () => ({
  default: { props: ['characterId'], template: '<i data-member-notes>{{ characterId }}</i>' },
}));
vi.mock('@/stores/session', () => ({ useSessionStore: () => ({ account: null }) }));

import PartyPanel from '../PartyPanel.vue';
import { INHERIT_CONNECTION_VALUE } from '../party-helpers';
import { provideOverlayDialogFooter } from '@/composables/overlay-dialog-footer';
import { providePanelSurfaceActive } from '@/composables/panel-surface-active';

enableAutoUnmount(afterEach);
beforeEach(() => setActivePinia(createPinia()));

function makeConnection(id: string, name: string, model = 'model-a') {
  return { id, name, model, type: 'chat', context_size: 8192 };
}

function makeCharacter(id: string, displayName: string, name = displayName.toLowerCase()) {
  return { id, display_name: displayName, name };
}

function makeMember(overrides: Record<string, unknown> = {}) {
  return {
    id: '1',
    name: 'Mira',
    character_id: 'char-1',
    connection_id: '',
    enabled: true,
    present: false,
    trigger_mode: 'normal',
    triggers: ['keyword:hi'],
    toggles: { focus: false },
    toggle_state: { focus: false },
    match_turns: 1, fuzzy: true, word_order: 'any_order', cooldown: 0,
    overrides: {},
    created_at: 1,
    updated_at: 1,
    revision: 1,
    ...overrides,
  };
}

function makeParty(overrides: Record<string, unknown> = {}) {
  return {
    created_at: 1,
    updated_at: 1,
    revision: 7,
    fallback: 'none', order: 'roster',
    response_mode: 'parallel',
    universe_reaction: 'off',
    user: { name: 'Alex', character_id: '' },
    members: [
      makeMember(),
      makeMember({
        id: '2',
        name: 'Nolan',
        character_id: 'char-2',
        triggers: [],
        toggles: {},
        toggle_state: {},
        match_turns: 1, fuzzy: true, word_order: 'any_order', cooldown: 0,
      }),
    ],
    ...overrides,
  };
}

function makeSettings(values: Record<string, unknown> = {}, revision = 11) {
  return { revision, updated_at: 1, values };
}

function echoPartyFromBody(body: any, revision: number) {
  return {
    created_at: 1,
    updated_at: 2,
    revision,
    fallback: body.fallback, order: body.order,
    response_mode: body.response_mode,
    universe_reaction: body.universe_reaction,
    user: { name: body.user.name, character_id: body.user.character_id },
    members: body.members.map((member: any, index: number) => ({
      ...member,
      id: member.id || String(index + 10),
      created_at: 1,
      updated_at: 2,
      revision: 1,
    })),
  };
}

interface ResetOptions {
  party?: any;
  settings?: any;
  partyError?: any;
  partyLoading?: boolean;
  partyLoaded?: boolean;
  activeChatId?: string | null;
  error?: any;
  settingsLoaded?: boolean;
  settingsError?: any;
  connections?: any[];
  characters?: any[];
  charactersLoaded?: boolean;
  charactersLoading?: boolean;
  charactersError?: any;
}

function resetMocks(options: ResetOptions = {}) {
  mocks.chat.activeChatId =
    options.activeChatId === undefined ? 'c1' : options.activeChatId;
  mocks.chat.party = 'party' in options ? options.party : makeParty();
  mocks.chat.partyLoading = options.partyLoading ?? false;
  mocks.chat.partyError = options.partyError ?? null;
  mocks.chat.partyLoaded =
    options.partyLoaded ?? (options.party === null ? false : true);
  mocks.chat.settings =
    'settings' in options
      ? options.settings
      : makeSettings({ 'party.response_connection_id': 'conn-1' }, 11);
  mocks.chat.error = options.error ?? null;

  mocks.chat.canGenerateParty = true;
  mocks.chat.partyActivity = {};
  mocks.chat.generateParty.mockReset();
  mocks.chat.generateParty.mockResolvedValue({ ok: true });
  mocks.chat.loadParty.mockReset();
  mocks.chat.loadParty.mockResolvedValue(mocks.chat.party ?? null);
  mocks.chat.updateParty.mockReset();
  mocks.chat.updateParty.mockResolvedValue(null);
  mocks.chat.clearPartyError.mockReset();
  mocks.chat.clearPartyError.mockImplementation(() => {
    mocks.chat.partyError = null;
  });
  mocks.chat.updateSettings.mockReset();
  mocks.chat.updateSettings.mockResolvedValue(null);
  mocks.chat.resyncChat.mockReset();
  mocks.chat.resyncChat.mockResolvedValue(null);
  mocks.chat.clearError.mockReset();
  mocks.chat.clearError.mockImplementation(() => {
    mocks.chat.error = null;
  });

  mocks.settings.loaded = options.settingsLoaded ?? true;
  mocks.settings.loading = false;
  mocks.settings.error = options.settingsError ?? null;
  mocks.settings.chatConnections = options.connections ?? [
    makeConnection('conn-1', 'Chatty'),
    makeConnection('conn-2', 'Other', 'model-b'),
  ];
  mocks.settings.ensureLoaded.mockClear();
  mocks.settings.ensureLoaded.mockResolvedValue(undefined);
  mocks.settings.refresh.mockClear();

  mocks.collections.characters = options.characters ?? [
    makeCharacter('char-1', 'Mira'),
    makeCharacter('char-2', 'Nolan'),
    makeCharacter('char-3', 'Zel'),
  ];
  mocks.collections.loaded = { characters: options.charactersLoaded ?? true };
  mocks.collections.loading = { characters: options.charactersLoading ?? false };
  mocks.collections.errors = { characters: options.charactersError ?? null };
  mocks.collections.ensureLoaded.mockClear();
  mocks.collections.ensureLoaded.mockResolvedValue(undefined);
  mocks.collections.refresh.mockClear();
}

function mountPanel(context: SurfaceContext = { surfaceId: 'chat.party', chatId: 'c1' }) {
  return mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(PartyPanel, { context }) },
    attachTo: document.body,
  });
}

async function flush(): Promise<void> {
  await nextTick();
  await flushPromises();
}

function componentsByAttr(wrapper: VueWrapper, component: any, attr: string): VueWrapper[] {
  return wrapper.findAllComponents(component).filter((candidate) => {
    const element = candidate.element;
    if (!(element instanceof Element)) return false;
    if (element.matches(`[${attr}]`)) return true;
    return element.querySelector(`[${attr}]`) !== null;
  });
}

function componentByAttr(
  wrapper: VueWrapper,
  component: any,
  attr: string,
  index = 0,
): VueWrapper {
  const matches = componentsByAttr(wrapper, component, attr);
  expect(matches.length, `component ${attr}[${index}]`).toBeGreaterThan(index);
  return matches[index]!;
}

function componentProp(
  wrapper: VueWrapper,
  component: any,
  attr: string,
  prop: string,
  index = 0,
): unknown {
  const props = componentByAttr(wrapper, component, attr, index).props() as Record<
    string,
    unknown
  >;
  return props[prop];
}

/** Lists that grow with the user's content can be searched; fixed ones are plain selects. */
function pickerFor(attr: string): any {
  return /character|connection|override-/.test(attr) ? USelectMenu : USelect;
}

async function chooseSelect(
  wrapper: VueWrapper,
  attr: string,
  value: unknown,
  index = 0,
): Promise<void> {
  const select = componentByAttr(wrapper, pickerFor(attr), attr, index);
  select.vm.$emit('update:modelValue', value);
  await flush();
}

function selectItems(wrapper: VueWrapper, attr: string, index = 0) {
  return componentProp(wrapper, pickerFor(attr), attr, 'items', index) as Array<{
    label: string;
    value: string;
  }>;
}

function switchState(wrapper: VueWrapper, attr: string, index = 0): unknown {
  return componentProp(wrapper, USwitch, attr, 'modelValue', index);
}

async function click(wrapper: VueWrapper, selector: string, index = 0): Promise<void> {
  const target = wrapper.findAll(selector)[index];
  expect(target, selector).toBeDefined();
  await target!.trigger('click');
  await flush();
}

async function setInput(
  wrapper: VueWrapper,
  selector: string,
  value: string,
  index = 0,
): Promise<void> {
  const target = wrapper.findAll(selector)[index];
  expect(target, selector).toBeDefined();
  await target!.setValue(value);
  await flush();
}

function memberCards(wrapper: VueWrapper) {
  return wrapper.findAll('[data-party-member]');
}

function memberIds(wrapper: VueWrapper): Array<string | undefined> {
  return memberCards(wrapper).map((card) => card.attributes('data-member-id'));
}

function menuItems(wrapper: VueWrapper, index: number): any[] {
  // The grip has a menu of its own.
  const menus = wrapper
    .findAllComponents(UDropdownMenu)
    .map((menu) => (menu.props() as { items: any[] }).items.flat())
    .filter((items) => items.some((item) => item.label === 'Remove'));
  return menus[index]!;
}

function menuLabels(wrapper: VueWrapper, index: number): string[] {
  return menuItems(wrapper, index).map((item) => item.label);
}

async function pickMenu(wrapper: VueWrapper, index: number, label: string): Promise<void> {
  menuItems(wrapper, index).find((item) => item.label === label).onSelect();
  await flush();
}

function saveButton(wrapper: VueWrapper) {
  return wrapper.find('[data-footer-save]');
}

async function clickSave(wrapper: VueWrapper): Promise<void> {
  await saveButton(wrapper).trigger('click');
  await flush();
}

describe('PartyPanel', () => {
  it('renders the roster, member cards, and party settings sections with data attrs', async () => {
    resetMocks();
    const wrapper = mountPanel();
    await flush();

    expect(wrapper.find('[data-party-panel]').exists()).toBe(true);
    expect(mocks.chat.loadParty).toHaveBeenCalledWith('c1');
    expect(mocks.settings.ensureLoaded).toHaveBeenCalledTimes(1);
    expect(mocks.collections.ensureLoaded).toHaveBeenCalledWith('characters');

    const headings = wrapper.findAll('h3').map((heading) => heading.text());
    expect(headings).toHaveLength(2);
    expect(headings[0]).toBe('Roster');
    expect(headings[1]).toContain('Party settings');
    expect(wrapper.find('[data-party-user]').exists()).toBe(true);
    expect(wrapper.find('[data-party-user] [data-slot="root"]').exists()).toBe(true);
    expect((wrapper.find('[data-party-user-name]').element as HTMLInputElement).value).toBe('Alex');

    const cards = memberCards(wrapper);
    expect(cards).toHaveLength(2);
    expect(cards[0]!.find('[data-slot="root"]').exists()).toBe(true);
    expect(cards[0]!.find('[data-party-avatar]').text()).toBe('MI');
    // Closed rows: name, when they reply, and what is at hand.
    expect(cards.map((card) => card.attributes('data-open'))).toEqual(['false', 'false']);
    expect(cards[0]!.find('[data-party-member-label]').text()).toBe('Mira');
    expect(wrapper.findAll('[data-party-member-when]').map((line) => line.text())).toEqual([
      'Keywords: hi or while "focus" is on',
      'Every turn',
    ]);
    expect(cards[0]!.find('[data-party-member-actions]').findAll('button').map((button) => button.attributes('aria-label'))).toEqual([
      'Mira replies automatically',
      'Reply now: Mira',
      'More for Mira',
    ]);
    expect(menuLabels(wrapper, 0)).toEqual([
      'Add note', 'When they reply', 'Connection', 'Extra instructions', 'Generate picture', 'Remove',
    ]);
    expect(cards[0]!.findAll('[data-party-trigger][data-on="true"]')).toHaveLength(1);
    expect((cards[0]!.find('[data-party-member-name]').element as HTMLInputElement).value).toBe(
      'Mira',
    );
    expect(switchState(wrapper, 'data-party-member-enabled', 0)).toBe(true);
    expect(componentProp(wrapper, USelect, 'data-party-member-trigger-mode', 'modelValue', 0)).toBe(
      'normal',
    );
    expect(componentProp(wrapper, USelect, 'data-party-order', 'modelValue')).toBe('roster');
    expect(componentProp(wrapper, USelect, 'data-party-fallback', 'modelValue')).toBe('none');
    expect(componentProp(wrapper, USelect, 'data-party-response-mode', 'modelValue')).toBe(
      'parallel',
    );
    expect(componentProp(wrapper, USelect, 'data-party-universe-reaction', 'modelValue')).toBe(
      'off',
    );
    expect(switchState(wrapper, 'data-party-settings-enabled')).toBe(true);

    expect(wrapper.find('[data-party-add]').exists()).toBe(true);
    expect(wrapper.find('[data-party-footer]').exists()).toBe(true);
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('false');
    expect(saveButton(wrapper).attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-footer-cancel]').exists()).toBe(false);

    // Server-unsupported rows (connection-level max_window) and a Party tab
    // inside the panel are absent.
    const text = wrapper.text();
    expect(text).not.toMatch(/max[_\s-]?window/i);
    expect(text).not.toContain('Party tab');
    expect(wrapper.findAll('[role="tab"]')).toHaveLength(0);
  });

  it('asks one member or several for a reply without touching the switches', async () => {
    resetMocks({ party: makeParty({ members: [makeMember({ enabled: false }), makeMember({ id: '2', name: 'Nolan' })] }) });
    const wrapper = mountPanel();
    await flush();
    const one = wrapper.findAll('[data-party-member-ask]');
    await one[0]!.trigger('click');
    await flush();
    expect(mocks.chat.generateParty).toHaveBeenLastCalledWith(['1']);

    // Ticked last to first, they still reply in the panel's order.
    await click(wrapper, '[data-party-ask-open]');
    const together = document.querySelector<HTMLButtonElement>('[data-party-ask-reply]')!;
    expect(together.disabled).toBe(true);
    const boxes = document.querySelectorAll<HTMLElement>('[data-party-ask] [role="checkbox"]');
    boxes[1]!.click();
    await flush();
    boxes[0]!.click();
    await flush();
    together.click();
    await flush();
    expect(mocks.chat.generateParty).toHaveBeenLastCalledWith(['1', '2']);
    expect(mocks.chat.updateParty).not.toHaveBeenCalled();
    expect(saveButton(wrapper).attributes('data-dirty')).not.toBe('true');

    mocks.chat.generateParty.mockResolvedValue({ ok: false, reason: 'A message was not sent' });
    await one[1]!.trigger('click');
    await flush();
    expect(wrapper.find('[data-party-ask-error]').text()).toBe('A message was not sent');

    mocks.chat.canGenerateParty = false;
    await flush();
    expect(wrapper.findAll('[data-party-member-ask]').every((button) => button.attributes('disabled') !== undefined)).toBe(true);
  });

  it('adds a character of the universe through the library, like any other member', async () => {
    resetMocks({ settings: makeSettings({ universe_id: 'u1' }) });
    const person = (key: string, name: string) => ({ key, name, data: {} });
    mocks.collections.universes = [
      { id: 'u1', data: { characters: [person('mira', 'Mira'), person('mara', 'Mara')] } },
    ];
    mocks.library.addUniverseCharacters.mockResolvedValue(['char-9']);
    const wrapper = mountPanel();
    await flush();
    expect(wrapper.find('[data-party-universe-character="mira"]').text()).toContain('In the party');
    await click(wrapper, '[data-party-universe-add="mara"]');
    expect(mocks.library.addUniverseCharacters).toHaveBeenCalledWith('u1', ['mara']);
    expect(memberCards(wrapper)).toHaveLength(3);
    // The library list learns of the new character after the panel does.
    mocks.collections.characters = [...mocks.collections.characters, makeCharacter('char-9', 'Mara')];
    await flush();
    expect(wrapper.find('[data-party-universe-character="mara"]').text()).toContain('In the party');

    mocks.chat.updateParty.mockImplementation(async (body: any) => echoPartyFromBody(body, 8));
    await clickSave(wrapper);
    expect(mocks.chat.updateParty.mock.calls[0]![0].members[2]).toMatchObject({
      name: 'Mara',
      character_id: 'char-9',
    });
    mocks.collections.universes = [];
  });

  it('adds a character from the picker with dedupe and new-member defaults', async () => {
    resetMocks();
    const wrapper = mountPanel();
    await flush();

    expect(selectItems(wrapper, 'data-party-add-character')).toEqual([
      { label: 'Zel', value: 'char-3', description: '' },
    ]);
    await chooseSelect(wrapper, 'data-party-add-character', 'char-3');
    expect(wrapper.find('[data-party-add-member]').attributes('disabled')).toBeUndefined();
    await click(wrapper, '[data-party-add-member]');

    expect(memberCards(wrapper)).toHaveLength(3);
    const added = memberCards(wrapper)[2]!;
    expect(added.attributes('data-member-id')).toBe('');
    expect((added.find('[data-party-member-name]').element as HTMLInputElement).value).toBe('Zel');
    expect(switchState(wrapper, 'data-party-member-enabled', 2)).toBe(true);
    expect(componentProp(wrapper, USelect, 'data-party-member-trigger-mode', 'modelValue', 2)).toBe(
      'normal',
    );
    expect(componentProp(wrapper, USelectMenu, 'data-party-member-connection', 'modelValue', 2)).toBe(
      INHERIT_CONNECTION_VALUE,
    );
    expect(added.findAll('[data-party-trigger][data-on="true"]')).toHaveLength(0);
    expect(added.findAll('[data-party-toggle]')).toHaveLength(0);
    expect(
      (added.find('[data-party-override-instruction]').element as HTMLTextAreaElement).value,
    ).toBe('');

    // The added character is no longer offered for another member.
    expect(selectItems(wrapper, 'data-party-add-character')).toEqual([]);
    expect(wrapper.find('[data-party-add-member]').attributes('disabled')).toBeDefined();
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('true');
  });

  it('reorders and removes members in the draft only and Cancel restores the baseline', async () => {
    resetMocks();
    const wrapper = mountPanel();
    await flush();

    expect(memberIds(wrapper)).toEqual(['1', '2']);
    const press = async (at: number, key: string): Promise<void> => {
      await wrapper.findAll('[data-party-member] [data-drag-grip]')[at]!.trigger('keydown', { key });
      await flush();
    };
    await press(0, 'ArrowUp');
    expect(memberIds(wrapper)).toEqual(['1', '2']);

    await press(0, 'ArrowDown');
    expect(memberIds(wrapper)).toEqual(['2', '1']);
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('true');
    expect(wrapper.find('[data-footer-cancel]').exists()).toBe(true);

    // Moving back restores order; canonical dirty clears.
    await press(1, 'ArrowUp');
    expect(memberIds(wrapper)).toEqual(['1', '2']);
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('false');

    await pickMenu(wrapper, 0, 'Remove');
    expect(memberIds(wrapper)).toEqual(['2']);
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('true');
    expect(mocks.chat.updateParty).not.toHaveBeenCalled();

    await click(wrapper, '[data-footer-cancel]');
    expect(memberIds(wrapper)).toEqual(['1', '2']);
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('false');
    expect(wrapper.find('[data-footer-cancel]').exists()).toBe(false);
    expect(mocks.chat.updateParty).not.toHaveBeenCalled();
  });

  it('edits member fields, triggers, toggles, and overrides and saves the exact PUT body with CAS', async () => {
    resetMocks();
    expect(mocks.settings.ensureLoaded).not.toHaveBeenCalled();
    // Default settings: response connection override conn-1, revision 11.
    mocks.chat.updateParty.mockImplementation(async (body: any) =>
      echoPartyFromBody(body, 8),
    );
    const wrapper = mountPanel();
    await flush();

    await setInput(wrapper, '[data-party-user-name]', 'Alexis');
    await chooseSelect(wrapper, 'data-party-user-character', 'char-3');
    await setInput(wrapper, '[data-party-member-name]', 'Mira Prime', 0);
    // Only a member who stays has a place in the scene to leave.
    expect(wrapper.find('[data-party-member-present]').exists()).toBe(false);
    await chooseSelect(wrapper, 'data-party-member-trigger-mode', 'sticky', 0);
    expect(wrapper.find('[data-party-member-present]').exists()).toBe(true);
    await chooseSelect(wrapper, 'data-party-member-connection', 'conn-2', 0);
    // The one model covers their replies; no second field asks for it.
    expect(wrapper.find('[data-party-override-response]').exists()).toBe(false);
    await chooseSelect(wrapper, 'data-party-override-generation', 'conn-2', 0);
    await setInput(wrapper, '[data-party-override-instruction]', 'Be concise', 0);

    await click(wrapper, '[data-party-trigger="turn"] [data-step-switch]', 0);

    // Toggles: flip existing state, add a declared toggle, name it, toggle on.
    await click(wrapper, '[data-party-toggle-state]', 0);
    await click(wrapper, '[data-party-toggle-add]', 0);
    expect(wrapper.findAll('[data-party-toggle-error]')[0]!.text()).toContain(
      'Give the switch a name.',
    );
    await setInput(wrapper, '[data-party-toggle-name]', 'alert', 1);
    expect(wrapper.findAll('[data-party-toggle-error]')).toHaveLength(0);
    await click(wrapper, '[data-party-toggle-state]', 1);

    expect(saveButton(wrapper).attributes('data-dirty')).toBe('true');
    expect(saveButton(wrapper).attributes('disabled')).toBeUndefined();
    await clickSave(wrapper);

    expect(mocks.chat.updateSettings).not.toHaveBeenCalled();
    expect(mocks.chat.updateParty).toHaveBeenCalledTimes(1);
    expect(mocks.chat.updateParty).toHaveBeenCalledWith({
      expected_revision: 7,
      fallback: 'none', order: 'roster',
      response_mode: 'parallel',
      universe_reaction: 'off',
      user: { name: 'Alexis', character_id: 'char-3' },
      members: [
        {
          id: '1',
          name: 'Mira Prime',
          character_id: 'char-1',
          connection_id: 'conn-2',
          enabled: true,
          present: false,
          trigger_mode: 'sticky',
          triggers: ['keyword:hi', 'turn:universe:3'],
          toggles: { focus: false, alert: false },
          toggle_state: { focus: true, alert: true },
          match_turns: 1, fuzzy: true, word_order: 'any_order', cooldown: 0,
          overrides: {
            generation_connection_id: 'conn-2',
            instruction_append: 'Be concise',
          },
        },
        {
          id: '2',
          name: 'Nolan',
          character_id: 'char-2',
          connection_id: '',
          enabled: true,
          present: false,
          trigger_mode: 'normal',
          triggers: [],
          toggles: {},
          toggle_state: {},
          match_turns: 1, fuzzy: true, word_order: 'any_order', cooldown: 0,
          overrides: {},
        },
      ],
    });

    // Server echo adopted: clean state, Cancel gone, next save uses the new revision.
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('false');
    expect(saveButton(wrapper).attributes('disabled')).toBeDefined();
    expect(wrapper.find('[data-footer-cancel]').exists()).toBe(false);

    await setInput(wrapper, '[data-party-member-name]', 'Mira Prime II', 0);
    await clickSave(wrapper);
    expect(mocks.chat.updateParty).toHaveBeenCalledTimes(2);
    expect(mocks.chat.updateParty).toHaveBeenLastCalledWith(
      expect.objectContaining({ expected_revision: 8 }),
    );
  });

  it('saves only changed party settings with a party.* patch and expectedRevision', async () => {
    resetMocks();
    mocks.chat.updateSettings.mockImplementation(async (patch: any, opts: any) => ({
      revision: 12,
      updated_at: 2,
      values: {
        ...(mocks.chat.settings?.values ?? {}),
        ...(patch ?? {}),
        // cleared keys removed
        ...(opts?.clear ?? []).reduce((acc: Record<string, unknown>, key: string) => {
          if (acc) delete acc[key];
          return acc;
        }, {} as Record<string, unknown>),
      },
    }));
    const wrapper = mountPanel();
    await flush();

    expect(switchState(wrapper, 'data-party-settings-enabled')).toBe(true);
    await click(wrapper, '[data-party-settings-enabled]');
    expect(switchState(wrapper, 'data-party-settings-enabled')).toBe(false);
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('true');
    await clickSave(wrapper);

    expect(mocks.chat.updateParty).not.toHaveBeenCalled();
    expect(mocks.chat.updateSettings).toHaveBeenCalledTimes(1);
    expect(mocks.chat.updateSettings).toHaveBeenCalledWith(
      { 'party.enabled': false },
      { expectedRevision: 11 },
    );
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('false');
  });

  it('saves connection changes as party.* patches, the connection of the chat as an empty one', async () => {
    resetMocks({
      settings: makeSettings(
        {
          'party.response_connection_id': 'conn-1',
          'party.generation_connection_id': 'conn-2',
        },
        11,
      ),
    });
    mocks.chat.updateSettings.mockResolvedValue({
      revision: 12,
      updated_at: 2,
      values: {},
    });
    const wrapper = mountPanel();
    await flush();

    expect(componentProp(wrapper, USelectMenu, 'data-party-response-connection', 'modelValue')).toBe(
      'conn-1',
    );
    expect(componentProp(wrapper, USelectMenu, 'data-party-generation-connection', 'modelValue')).toBe(
      'conn-2',
    );
    expect(selectItems(wrapper, 'data-party-response-connection')[0]).toEqual({
      label: 'Same as the chat',
      value: INHERIT_CONNECTION_VALUE,
    });

    await chooseSelect(wrapper, 'data-party-response-connection', INHERIT_CONNECTION_VALUE);
    await chooseSelect(wrapper, 'data-party-generation-connection', INHERIT_CONNECTION_VALUE);
    await clickSave(wrapper);

    expect(mocks.chat.updateSettings).toHaveBeenCalledWith(
      { 'party.response_connection_id': '', 'party.generation_connection_id': '' },
      { expectedRevision: 11 },
    );
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('false');
  });

  it('keeps the settings closed with a summary and marks unsaved changes in them', async () => {
    resetMocks();
    const wrapper = mountPanel();
    await flush();
    const section = wrapper.find('[data-form-section="party-settings"]');
    expect(section.attributes('data-open')).toBe('false');
    expect(section.find('[data-section-summary]').text()).toBe(
      'Individual (parallel); As listed; World reacts: Off; Own connections',
    );
    expect(section.find('[data-party-settings-enabled]').exists()).toBe(false);

    await click(wrapper, '[data-party-settings-enabled]');
    expect(section.find('[data-section-changed]').exists()).toBe(false);
    await chooseSelect(wrapper, 'data-party-response-mode', 'sequential');
    expect(section.find('[data-section-changed]').text()).toBe('Unsaved');
    expect(section.find('[data-section-summary]').text()).toContain('Individual (sequential)');
  });

  it('patches a chosen party connection while keeping other settings untouched', async () => {
    resetMocks({
      settings: makeSettings({ 'party.response_connection_id': 'conn-1' }, 11),
    });
    mocks.chat.updateSettings.mockResolvedValue({
      revision: 12,
      updated_at: 2,
      values: { 'party.response_connection_id': 'conn-2' },
    });
    const wrapper = mountPanel();
    await flush();

    await chooseSelect(wrapper, 'data-party-response-connection', 'conn-2');
    await clickSave(wrapper);

    expect(mocks.chat.updateSettings).toHaveBeenCalledWith(
      { 'party.response_connection_id': 'conn-2' },
      { expectedRevision: 11 },
    );
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('false');
  });

  it('sets how far a reaction may move the scene, once the world replies to the party', async () => {
    resetMocks({ settings: makeSettings({}, 11) });
    const wrapper = mountPanel();
    await flush();
    const limit = (prop: string) => componentProp(wrapper, USelect, 'data-party-world-advance', prop);
    expect(limit('modelValue')).toBe('none');
    expect(limit('disabled')).toBe(true);

    await chooseSelect(wrapper, 'data-party-universe-reaction', 'grouped');
    expect(limit('disabled')).toBe(false);
    await chooseSelect(wrapper, 'data-party-world-advance', 'half_beat');
    expect(wrapper.text()).toContain('Scene moves: Half-beat');
    await clickSave(wrapper);
    expect(mocks.chat.updateSettings).toHaveBeenCalledWith(
      { 'party.world_advance': 'half_beat' },
      { expectedRevision: 11 },
    );
  });

  it('shows a free-form party its own settings and who is likely next', async () => {
    resetMocks({ settings: makeSettings({ 'party.chat.variety': 0.25 }, 11) });
    mocks.chat.isPartyChat = true;
    const [first] = mocks.chat.party.members;
    mocks.run.run = { next: { line: [{ memberId: first.id, reason: 'named_by_user', waited: 2 }] } };
    const wrapper = mountPanel();
    await flush();
    expect(wrapper.find('[data-party-member-when]').text()).toBe('Next: you named them');
    expect(wrapper.find('[data-party-world-advance]').exists()).toBe(false);
    expect(wrapper.find('[data-party-universe-reaction]').exists()).toBe(false);
    expect(wrapper.text()).toContain('Names count 1; Variety 0.25');

    await wrapper.find('[data-party-world-on]').trigger('click');
    await clickSave(wrapper);
    expect(mocks.chat.updateSettings).toHaveBeenCalledWith({ 'party.chat.world': true }, { expectedRevision: 11 });
    mocks.chat.isPartyChat = false;
    mocks.run.run = null;
  });

  it('submits both party and settings when both are dirty', async () => {
    resetMocks();
    mocks.chat.updateParty.mockImplementation(async (body: any) => echoPartyFromBody(body, 8));
    mocks.chat.updateSettings.mockResolvedValue({
      revision: 12,
      updated_at: 2,
      values: { 'party.response_connection_id': 'conn-1', 'party.enabled': false },
    });
    const wrapper = mountPanel();
    await flush();

    await chooseSelect(wrapper, 'data-party-order', 'random');
    await chooseSelect(wrapper, 'data-party-response-mode', 'grouped');
    await chooseSelect(wrapper, 'data-party-universe-reaction', 'user');
    await click(wrapper, '[data-party-settings-enabled]');
    await clickSave(wrapper);

    expect(mocks.chat.updateParty).toHaveBeenCalledTimes(1);
    expect(mocks.chat.updateParty).toHaveBeenCalledWith({
      expected_revision: 7,
      fallback: 'none', order: 'random',
      response_mode: 'grouped',
      universe_reaction: 'user',
      user: { name: 'Alex', character_id: '' },
      members: [
        {
          id: '1',
          name: 'Mira',
          character_id: 'char-1',
          connection_id: '',
          enabled: true,
          present: false,
          trigger_mode: 'normal',
          triggers: ['keyword:hi'],
          toggles: { focus: false },
          toggle_state: { focus: false },
          match_turns: 1, fuzzy: true, word_order: 'any_order', cooldown: 0,
          overrides: {},
        },
        {
          id: '2',
          name: 'Nolan',
          character_id: 'char-2',
          connection_id: '',
          enabled: true,
          present: false,
          trigger_mode: 'normal',
          triggers: [],
          toggles: {},
          toggle_state: {},
          match_turns: 1, fuzzy: true, word_order: 'any_order', cooldown: 0,
          overrides: {},
        },
      ],
    });
    expect(mocks.chat.updateSettings).toHaveBeenCalledTimes(1);
    expect(mocks.chat.updateSettings).toHaveBeenCalledWith(
      { 'party.enabled': false },
      { expectedRevision: 11 },
    );
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('false');
  });

  it('keeps edits made during a save dirty while adopting the server baseline', async () => {
    resetMocks();
    let resolveSave!: (value: any) => void;
    mocks.chat.updateParty.mockReturnValue(
      new Promise((resolve) => {
        resolveSave = resolve;
      }),
    );
    const wrapper = mountPanel();
    await flush();

    await setInput(wrapper, '[data-party-member-name]', 'First edit', 0);
    await clickSave(wrapper);
    expect(mocks.chat.updateParty).toHaveBeenCalledTimes(1);
    expect(saveButton(wrapper).attributes('disabled')).toBeDefined();

    await setInput(wrapper, '[data-party-member-name]', 'Second edit', 0);
    const body = (mocks.chat.updateParty.mock.calls[0]![0] as any);
    resolveSave(echoPartyFromBody(body, 8));
    await flush();

    expect((memberCards(wrapper)[0]!.find('[data-party-member-name]').element as HTMLInputElement).value).toBe(
      'Second edit',
    );
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('true');
    expect(saveButton(wrapper).attributes('disabled')).toBeUndefined();

    // Cancel reverts to the echoed server baseline (First edit), not the pre-save baseline.
    await click(wrapper, '[data-footer-cancel]');
    expect((memberCards(wrapper)[0]!.find('[data-party-member-name]').element as HTMLInputElement).value).toBe(
      'First edit',
    );
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('false');
  });

  it('gives each kind of trigger a field of its own, without a syntax to type', async () => {
    resetMocks({ party: makeParty({ members: [makeMember({ triggers: ['always', 'toggle:focus'] })] }) });
    mocks.chat.updateParty.mockImplementation(async (body: any) => echoPartyFromBody(body, 8));
    const wrapper = mountPanel();
    await flush();
    expect(wrapper.findAll('[data-party-trigger-text]').map((text) => text.text())).toEqual([
      'every turn',
      'while "focus" is on',
    ]);
    for (const kind of ['keyword', 'turn', 'probability']) await click(wrapper, `[data-party-trigger="${kind}"] [data-step-switch]`);
    // Keywords without a word are not ready, and the closed row opens to say so.
    expect(wrapper.find('[data-party-trigger="keyword"]').text()).toContain('Add at least one keyword.');
    expect(memberCards(wrapper)[0]!.attributes('data-open')).toBe('true');
    expect(saveButton(wrapper).attributes('disabled')).toBeDefined();

    wrapper.findComponent(TagListInput).vm.$emit('update:modelValue', ['iron sword', 'magic']);
    componentByAttr(wrapper, UInputNumber, 'data-party-trigger-every').vm.$emit('update:modelValue', 4);
    await flush();
    await chooseSelect(wrapper, 'data-party-trigger-basis', 'round');
    componentByAttr(wrapper, UInputNumber, 'data-party-trigger-chance').vm.$emit('update:modelValue', 25);
    await flush();
    await click(wrapper, '[data-party-trigger-remove]', 0);
    expect(wrapper.find('[data-party-trigger="keyword"]').text()).not.toContain('Add at least one keyword.');
    // Off and on again brings the keywords back.
    await click(wrapper, '[data-party-trigger="keyword"] [data-step-switch]');
    expect(wrapper.find('[data-party-trigger-keywords]').exists()).toBe(false);
    await click(wrapper, '[data-party-trigger="keyword"] [data-step-switch]');
    await clickSave(wrapper);
    expect(mocks.chat.updateParty.mock.calls[0]![0].members[0].triggers).toEqual([
      'toggle:focus',
      'turn:round:4',
      'probability:0.25',
      'keyword:iron sword, magic',
    ]);
  });

  it('searches and rests like a lore entry, on the newest reply unless told otherwise', async () => {
    resetMocks({ party: makeParty({ members: [makeMember({ triggers: ['probability:0.5'], toggles: {}, toggle_state: {} })] }) });
    mocks.chat.updateParty.mockImplementation(async (body: any) => echoPartyFromBody(body, 8));
    const wrapper = mountPanel();
    await flush();
    // Without keywords there is nothing to search.
    expect(wrapper.find('[data-party-member-match-turns]').exists()).toBe(false);
    await click(wrapper, '[data-party-trigger="keyword"] [data-step-switch]');
    wrapper.findComponent(TagListInput).vm.$emit('update:modelValue', ['magic']);
    expect(componentProp(wrapper, UInputNumber, 'data-party-member-match-turns', 'modelValue')).toBe(1);
    expect(switchState(wrapper, 'data-party-member-fuzzy', 0)).toBe(true);
    componentByAttr(wrapper, UInputNumber, 'data-party-member-match-turns').vm.$emit('update:modelValue', 4);
    await click(wrapper, '[data-party-trigger="cooldown"] [data-step-switch]');
    componentByAttr(wrapper, UInputNumber, 'data-party-member-cooldown').vm.$emit('update:modelValue', 2);
    await click(wrapper, '[data-party-member-fuzzy]');
    componentByAttr(wrapper, USelect, 'data-party-member-word-order').vm.$emit('update:modelValue', 'phrase');
    expect(wrapper.find('[data-party-member-when]').text()).toBe('50% chance or keywords: magic; cooldown 2 turns');
    await clickSave(wrapper);
    expect(mocks.chat.updateParty.mock.calls[0]![0].members[0]).toMatchObject({ match_turns: 4, fuzzy: false, word_order: 'phrase', cooldown: 2 });
  });

  it('mutes at once and leaves other edits unsaved', async () => {
    resetMocks();
    let resolveSave!: (value: any) => void;
    mocks.chat.updateParty.mockReturnValueOnce(new Promise((resolve) => (resolveSave = resolve)));
    const wrapper = mountPanel();
    await flush();
    await setInput(wrapper, '[data-party-member-name]', 'Typed', 1);
    await click(wrapper, '[data-party-member-enabled]', 0);
    const body = mocks.chat.updateParty.mock.calls[0]![0];
    expect(body.members.map((member: any) => [member.name, member.enabled])).toEqual([['Mira', false], ['Nolan', true]]);
    expect(wrapper.findAll('[data-party-member-when]')[0]!.text()).toBe('Muted');

    resolveSave(echoPartyFromBody(body, 8));
    await flush();
    expect((wrapper.findAll('[data-party-member-name]')[1]!.element as HTMLInputElement).value).toBe('Typed');
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('true');
    mocks.chat.updateParty.mockImplementation(async (next: any) => echoPartyFromBody(next, 9));
    await clickSave(wrapper);
    expect(mocks.chat.updateParty).toHaveBeenLastCalledWith(expect.objectContaining({
      expected_revision: 8,
      members: [expect.objectContaining({ enabled: false }), expect.objectContaining({ name: 'Typed' })],
    }));
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('false');

    // A refused change stays visible as unsaved instead of looking done.
    mocks.chat.updateParty.mockImplementation(async () => {
      mocks.chat.partyError = { message: 'No connection', code: 'error' };
      return null;
    });
    await click(wrapper, '[data-party-member-enabled]', 0);
    expect(switchState(wrapper, 'data-party-member-enabled', 0)).toBe(true);
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('true');
    expect(wrapper.text()).toContain('No connection');
  });

  it('sends a member out of the scene from the row', async () => {
    resetMocks({ party: makeParty({ members: [makeMember({ trigger_mode: 'sticky', present: true })] }) });
    mocks.chat.updateParty.mockImplementation(async (body: any) => echoPartyFromBody(body, 8));
    const wrapper = mountPanel();
    await flush();
    await click(wrapper, '[data-party-member-leave]');
    expect(mocks.chat.updateParty.mock.calls[0]![0].members[0]).toMatchObject({ present: false, trigger_mode: 'sticky' });
    expect(wrapper.find('[data-party-member-leave]').exists()).toBe(false);
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('false');
  });

  it('shows on the row what a member is doing and stops one who writes alone', async () => {
    resetMocks();
    mocks.chat.partyActivity = { '1': { state: 'writing', alone: true }, '2': { state: 'waiting' } };
    mocks.chat.canGenerateParty = false;
    const wrapper = mountPanel();
    await flush();
    expect(wrapper.findAll('[data-party-member-status]').map((line) => line.text())).toEqual(['Writing', 'Waiting to write']);
    expect(wrapper.findAll('[data-party-member-stop]')).toHaveLength(1);
    await click(wrapper, '[data-party-member-stop]');
    expect(mocks.chat.stop).toHaveBeenCalledTimes(1);
    mocks.chat.partyActivity = { '1': { state: 'failed', message: 'Rate limited' } };
    await flush();
    expect(wrapper.find('[data-party-member-status]').attributes('title')).toBe('Rate limited');
    expect(wrapper.findAll('[data-party-member-ask]')).toHaveLength(2);
  });

  it('adopts clean external observable updates and holds dirty edits until Cancel', async () => {
    resetMocks();
    const wrapper = mountPanel();
    await flush();
    expect((wrapper.find('[data-party-user-name]').element as HTMLInputElement).value).toBe('Alex');

    // Clean draft adopts an external server update.
    mocks.chat.party = makeParty({
      revision: 8,
      user: { name: 'Server', character_id: '' },
      members: [],
    });
    await flush();
    expect((wrapper.find('[data-party-user-name]').element as HTMLInputElement).value).toBe(
      'Server',
    );
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('false');

    // Dirty edits hold while the server party changes externally (baseline stays).
    await setInput(wrapper, '[data-party-user-name]', 'Local');
    mocks.chat.party = makeParty({
      revision: 9,
      user: { name: 'Server 2', character_id: '' },
      members: [],
    });
    await flush();
    expect((wrapper.find('[data-party-user-name]').element as HTMLInputElement).value).toBe(
      'Local',
    );
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('true');

    // Save sends the baseline revision (8), not the unseen external revision (9).
    mocks.chat.updateParty.mockImplementation(async (body: any) => echoPartyFromBody(body, 10));
    await clickSave(wrapper);
    expect(mocks.chat.updateParty).toHaveBeenCalledWith(
      expect.objectContaining({
        expected_revision: 8,
        user: { name: 'Local', character_id: '' },
      }),
    );
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('false');
    expect(saveButton(wrapper).attributes('disabled')).toBeDefined();
  });

  it('keeps unsaved edits when the panel closes and opens again, and updates a member saved meanwhile', async () => {
    resetMocks();
    let resolveSave!: (value: any) => void;
    mocks.chat.updateParty.mockReturnValueOnce(new Promise((resolve) => (resolveSave = resolve)));
    const first = mountPanel();
    await flush();
    await chooseSelect(first, 'data-party-add-character', 'char-3');
    await click(first, '[data-party-add-member]');
    await clickSave(first);
    await setInput(first, '[data-party-member-name]', 'Typed later', 2);
    resolveSave(echoPartyFromBody(mocks.chat.updateParty.mock.calls[0]![0], 8));
    await flush();
    first.unmount();

    const second = mountPanel();
    await flush();
    expect(saveButton(second).attributes('data-dirty')).toBe('true');
    await clickSave(second);
    const body = mocks.chat.updateParty.mock.calls[1]![0] as any;
    expect(body.expected_revision).toBe(8);
    expect(body.members[2]).toMatchObject({ id: '12', name: 'Typed later' });
  });

  it('saves the other part independently when only one of two parts fails', async () => {
    resetMocks();
    mocks.chat.updateParty.mockImplementation(async (body: any) => echoPartyFromBody(body, 8));
    mocks.chat.updateSettings.mockImplementation(async () => {
      mocks.chat.error = {
        message: 'Party settings rejected',
        code: 'validation',
        status: 400,
        requestId: 'req-settings-only',
      };
      return null;
    });
    const wrapper = mountPanel();
    await flush();

    await setInput(wrapper, '[data-party-member-name]', 'Saved Name', 0);
    await click(wrapper, '[data-party-settings-enabled]');
    await clickSave(wrapper);

    expect(mocks.chat.updateParty).toHaveBeenCalledTimes(1);
    expect(mocks.chat.updateSettings).toHaveBeenCalledTimes(1);
    // Party part adopted and clean; settings part stays dirty with its own alert.
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('true');
    expect(wrapper.find('[data-footer-error]').text()).toContain('Party settings rejected');
    expect(wrapper.find('[data-footer-error]').text()).toContain(
      'Request ID: req-settings-only',
    );

    // Cancel discards the failed settings edit against the adopted party echo.
    await click(wrapper, '[data-footer-cancel]');
    expect(switchState(wrapper, 'data-party-settings-enabled')).toBe(true);
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('false');
    expect(mocks.chat.updateParty).toHaveBeenCalledTimes(1);
  });

  it('blocks Save and shows inline errors for invalid triggers, toggles, and connection overrides', async () => {
    resetMocks({
      party: makeParty({
        members: [
          makeMember({ connection_id: 'ghost', triggers: ['probability:2'], overrides: { response_connection_id: 'ghost2' } }),
        ],
      }),
    });
    const wrapper = mountPanel();
    await flush();

    // Stored dangling connection refs surface inline field errors.
    let text = wrapper.text();
    expect(text).toContain('Connection "ghost" not found.');
    expect(text).toContain('Connection "ghost2" not found.');
    await setInput(wrapper, '[data-party-user-name]', 'Alexis');
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('true');
    expect(saveButton(wrapper).attributes('disabled')).toBeDefined();

    await chooseSelect(wrapper, 'data-party-member-connection', 'conn-1');
    await chooseSelect(wrapper, 'data-party-override-response', INHERIT_CONNECTION_VALUE);
    expect(wrapper.find('[data-party-override-response]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('Connection "ghost" not found.');

    // A stored chance the app cannot read says so in its row.
    text = wrapper.text();
    expect(wrapper.find('[data-party-trigger="probability"]').text()).toContain('Probability must be');
    expect(saveButton(wrapper).attributes('disabled')).toBeDefined();
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('true');
    await clickSave(wrapper);
    expect(mocks.chat.updateParty).not.toHaveBeenCalled();

    await click(wrapper, '[data-party-trigger="probability"] [data-step-switch]');
    expect(saveButton(wrapper).attributes('disabled')).toBeUndefined();

    // Blank and duplicate toggle names; undeclared toggle trigger after removal.
    await click(wrapper, '[data-party-toggle-add]', 0);
    expect(wrapper.findAll('[data-party-toggle-error]')[0]!.text()).toContain(
      'Give the switch a name.',
    );
    expect(saveButton(wrapper).attributes('disabled')).toBeDefined();
    await setInput(wrapper, '[data-party-toggle-name]', 'focus', 1);
    expect(wrapper.findAll('[data-party-toggle-error]')[0]!.text()).toContain(
      'Two switches are called "focus".',
    );
    await setInput(wrapper, '[data-party-toggle-name]', 'alert', 1);
    expect(wrapper.findAll('[data-party-toggle-error]')).toHaveLength(0);

    await click(wrapper, '[data-party-toggle-remove]', 1);
    expect(saveButton(wrapper).attributes('disabled')).toBeUndefined();
  });

  it('shows a store save error with request id/code and reloads/adopts via Reload', async () => {
    resetMocks();
    mocks.chat.updateParty.mockImplementation(async () => {
      mocks.chat.partyError = {
        message: 'Party changed elsewhere',
        code: 'conflict',
        status: 409,
        requestId: 'req-409',
      };
      return null;
    });
    const wrapper = mountPanel();
    await flush();

    await setInput(wrapper, '[data-party-user-name]', 'Alexis');
    await clickSave(wrapper);

    const alert = wrapper.find('[data-footer-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.attributes('role')).toBe('alert');
    expect(alert.text()).toContain('Party changed elsewhere');
    expect(alert.text()).toContain('Request ID: req-409');
    expect(alert.text()).toContain('Code: conflict');
    expect(wrapper.find('[data-party-reload]').exists()).toBe(true);
    // Draft holds while the conflict error is visible.
    expect((wrapper.find('[data-party-user-name]').element as HTMLInputElement).value).toBe(
      'Alexis',
    );
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('true');

    mocks.chat.resyncChat.mockImplementation(async () => {
      mocks.chat.party = makeParty({
        revision: 9,
        user: { name: 'Server Alex', character_id: '' },
        members: [],
      });
      mocks.chat.partyError = null;
      mocks.chat.settings = makeSettings({}, 12);
      return null;
    });
    const reloadButton = wrapper.find('[data-party-reload]');
    await reloadButton.trigger('click');
    await flush();

    expect(mocks.chat.loadParty).toHaveBeenCalledTimes(2);
    expect(mocks.chat.loadParty).toHaveBeenLastCalledWith('c1');
    expect(mocks.chat.resyncChat).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-footer-error]').exists()).toBe(false);
    expect((wrapper.find('[data-party-user-name]').element as HTMLInputElement).value).toBe(
      'Server Alex',
    );
    expect(memberCards(wrapper)).toHaveLength(0);
    expect(wrapper.find('[data-party-empty]').exists()).toBe(true);
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('false');
  });

  it('shows an inline settings save error and reloads settings on Reload', async () => {
    resetMocks();
    mocks.chat.updateSettings.mockImplementation(async () => {
      mocks.chat.error = {
        message: 'Party settings conflict',
        code: 'conflict',
        status: 409,
        requestId: 'req-settings',
      };
      return null;
    });
    const wrapper = mountPanel();
    await flush();

    await click(wrapper, '[data-party-settings-enabled]');
    await clickSave(wrapper);

    expect(mocks.chat.updateParty).not.toHaveBeenCalled();
    expect(mocks.chat.clearError).toHaveBeenCalled();
    const alert = wrapper.find('[data-footer-error]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('Party settings conflict');
    expect(alert.text()).toContain('Request ID: req-settings');
    expect(alert.text()).toContain('Code: conflict');
    const reload = wrapper.find('[data-party-reload]');
    expect(reload.exists()).toBe(true);
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('true');

    mocks.chat.resyncChat.mockImplementation(async () => {
      mocks.chat.settings = makeSettings(
        { 'party.response_connection_id': 'conn-1', 'party.enabled': false },
        12,
      );
      mocks.chat.error = null;
      return null;
    });
    await reload.trigger('click');
    await flush();

    expect(mocks.chat.resyncChat).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-footer-error]').exists()).toBe(false);
    expect(switchState(wrapper, 'data-party-settings-enabled')).toBe(false);
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('false');
  });

  it('renders only one Reload action when both party and settings saves fail', async () => {
    resetMocks();
    mocks.chat.updateParty.mockImplementation(async () => {
      mocks.chat.partyError = {
        message: 'Party rejected',
        code: 'conflict',
        status: 409,
        requestId: 'req-party',
      };
      return null;
    });
    mocks.chat.updateSettings.mockImplementation(async () => {
      mocks.chat.error = {
        message: 'Settings rejected',
        code: 'conflict',
        status: 409,
        requestId: 'req-settings',
      };
      return null;
    });
    const wrapper = mountPanel();
    await flush();

    await setInput(wrapper, '[data-party-member-name]', 'Changed', 0);
    await click(wrapper, '[data-party-settings-enabled]');
    await clickSave(wrapper);

    const alert = wrapper.find('[data-footer-error]');
    expect(alert.text()).toContain('Party rejected');
    expect(alert.text()).toContain('Settings rejected');
    const reloadButtons = wrapper
      .findAll('[data-party-panel] button')
      .filter((button) => button.text().trim() === 'Reload');
    expect(reloadButtons).toHaveLength(1);
  });

  it('shows loading, empty, error, and unavailable states', async () => {
    // Loading skeleton.
    resetMocks({ party: null, partyLoaded: false, partyLoading: true });
    let wrapper = mountPanel();
    await flush();
    expect(wrapper.find('[data-party-loading]').exists()).toBe(true);
    expect(wrapper.find('[data-party-loading]').attributes('aria-busy')).toBe('true');
    expect(wrapper.find('[data-footer-save]').exists()).toBe(false);
    expect(mocks.chat.loadParty).toHaveBeenCalledWith('c1');
    wrapper.unmount();

    // Empty roster still renders the form with an empty hint.
    resetMocks({ party: makeParty({ members: [], user: { name: '', character_id: '' } }) });
    wrapper = mountPanel();
    await flush();
    expect(wrapper.find('[data-party-empty]').exists()).toBe(true);
    expect(wrapper.find('[data-party-empty]').text()).toContain('Nobody has joined yet');
    expect(memberCards(wrapper)).toHaveLength(0);
    expect(wrapper.find('[data-party-user]').exists()).toBe(true);
    expect(wrapper.find('[data-party-settings]').exists()).toBe(true);
    expect(saveButton(wrapper).attributes('disabled')).toBeDefined();
    wrapper.unmount();

    // Load error with retry.
    resetMocks({
      party: null,
      partyLoaded: true,
      partyError: {
        message: 'Load failed',
        code: 'internal',
        status: 500,
        requestId: 'req-1',
      },
    });
    mocks.chat.resyncChat.mockImplementation(async () => {
      mocks.chat.party = makeParty();
      mocks.chat.partyError = null;
      mocks.chat.settings = makeSettings({}, 11);
      return null;
    });
    wrapper = mountPanel();
    await flush();
    const errorAlert = wrapper.find('[data-party-error]');
    expect(errorAlert.exists()).toBe(true);
    expect(errorAlert.text()).toContain('Load failed');
    expect(errorAlert.text()).toContain('Request ID: req-1');
    expect(errorAlert.text()).toContain('Code: internal');
    expect(wrapper.find('[data-footer-save]').exists()).toBe(false);
    const retry = errorAlert.findAll('button').find((button) => button.text() === 'Reload');
    expect(retry).toBeDefined();
    mocks.chat.loadParty.mockResolvedValue(makeParty());
    await retry!.trigger('click');
    await flush();
    expect(mocks.chat.loadParty).toHaveBeenCalledTimes(2);
    expect(mocks.chat.resyncChat).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-party-error]').exists()).toBe(false);
    expect(wrapper.find('[data-footer-save]').exists()).toBe(true);
    wrapper.unmount();

    // No chat context/id.
    resetMocks({ party: null, activeChatId: null });
    wrapper = mountPanel({ surfaceId: 'chat.party' });
    await flush();
    const unavailable = wrapper.find('[data-party-unavailable]');
    expect(unavailable.exists()).toBe(true);
    expect(unavailable.text()).toContain('Party unavailable');
    expect(unavailable.text()).toContain('No chat is selected');
    expect(mocks.chat.loadParty).not.toHaveBeenCalled();
    expect(wrapper.find('[data-footer-save]').exists()).toBe(false);
  });

  it('reloads and resets drafts when context chat changes and when active chat changes', async () => {
    resetMocks();
    const context = reactive<SurfaceContext>({ surfaceId: 'chat.party', chatId: 'c1' });
    const wrapper = mount(UApp, {
      props: { toaster: null },
      slots: { default: () => h(PartyPanel, { context }) },
      attachTo: document.body,
    });
    await flush();
    expect(mocks.chat.loadParty).toHaveBeenCalledWith('c1');
    expect((wrapper.find('[data-party-user-name]').element as HTMLInputElement).value).toBe('Alex');

    await setInput(wrapper, '[data-party-user-name]', 'Edited locally');
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('true');

    mocks.chat.loadParty.mockClear();
    context.chatId = 'c2';
    mocks.chat.activeChatId = 'c2';
    mocks.chat.party = makeParty({
      revision: 3,
      user: { name: 'Casey', character_id: '' },
      members: [],
    });
    mocks.chat.settings = makeSettings({ 'party.enabled': false }, 2);
    await flush();

    expect(mocks.chat.loadParty).toHaveBeenCalledWith('c2');
    expect((wrapper.find('[data-party-user-name]').element as HTMLInputElement).value).toBe(
      'Casey',
    );
    expect(saveButton(wrapper).attributes('data-dirty')).toBe('false');
    expect(switchState(wrapper, 'data-party-settings-enabled')).toBe(false);

    // Settings baseline is the new chat's revision/settings.
    mocks.chat.updateSettings.mockResolvedValue({
      revision: 3,
      updated_at: 2,
      values: { 'party.enabled': true },
    });
    await click(wrapper, '[data-party-settings-enabled]');
    await clickSave(wrapper);
    expect(mocks.chat.updateSettings).toHaveBeenCalledWith(
      { 'party.enabled': true },
      { expectedRevision: 2 },
    );

    // Active chat change also triggers a party load for the selected chat.
    mocks.chat.loadParty.mockClear();
    mocks.chat.activeChatId = 'c3';
    mocks.chat.party = makeParty({
      revision: 4,
      user: { name: 'Casey Two', character_id: '' },
      members: [],
    });
    await flush();
    expect(mocks.chat.loadParty).toHaveBeenCalledWith('c2');
  });

  it('pins the Save footer into the host footer target outside the scrolling body and hides it while inactive', async () => {
    resetMocks();
    const active = ref(true);
    const Host = defineComponent({
      name: 'PartyPanelFooterHost',
      setup() {
        providePanelSurfaceActive(() => active.value);
        const footer = provideOverlayDialogFooter();
        return () =>
          h('div', [
            h('div', { 'data-party-scroll-body': '', class: 'min-h-0 flex-1 overflow-y-auto' }, [
              h(PartyPanel, { context: { surfaceId: 'chat.party', chatId: 'c1' } }),
            ]),
            h('div', {
              'data-panel-footer-target': '',
              ref: (el: unknown) => {
                footer.target.value = el instanceof HTMLElement ? el : null;
              },
            }),
          ]);
      },
    });
    const wrapper = mount(UApp, {
      props: { toaster: null },
      slots: { default: () => h(Host) },
      attachTo: document.body,
    });
    await flush();

    const target = wrapper.find('[data-panel-footer-target]');
    expect(target.find('[data-party-footer]').exists()).toBe(true);
    expect(target.find('[data-footer-save]').exists()).toBe(true);
    expect(wrapper.find('[data-party-scroll-body] [data-party-footer]').exists()).toBe(false);

    await setInput(wrapper, '[data-party-user-name]', 'Teleported');
    expect(target.find('[data-footer-save]').attributes('data-dirty')).toBe('true');
    await target.find('[data-footer-save]').trigger('click');
    await flush();
    expect(mocks.chat.updateParty).toHaveBeenCalledTimes(1);

    active.value = false;
    await flush();
    expect(target.find('[data-party-footer]').exists()).toBe(false);

    active.value = true;
    await flush();
    expect(target.find('[data-footer-save]').exists()).toBe(true);
  });
});
