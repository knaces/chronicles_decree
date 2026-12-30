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
  uiState: null as any,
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
  const stored = makeReactive<Record<string, unknown>>({});
  mocks.uiState = {
    getValue: (_namespace: string, key: string) => stored[key],
    setValue: vi.fn(async (_namespace: string, key: string, _scope: string, value: unknown) => {
      stored[key] = value;
      return true;
    }),
  };
  const { draftKey, useDraftsStore } = await import('@/stores/drafts');
  return {
    draftKey,
    useDraftsStore,
    usePartyRunStore: () => mocks.run,
    UI_NAMESPACE_NAMES: { layout: 'ui.layout' },
    useUiStateStore: () => mocks.uiState,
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

import { CHOICE_PAUSE_MS, TYPING_PAUSE_MS } from '@/composables/use-auto-save';
import PartyPanel from '../PartyPanel.vue';
import { INHERIT_CONNECTION_VALUE } from '../party-helpers';
import { provideOverlayDialogFooter } from '@/composables/overlay-dialog-footer';
import { providePanelSurfaceActive } from '@/composables/panel-surface-active';

enableAutoUnmount(afterEach);
beforeEach(() => {
  setActivePinia(createPinia());
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => vi.useRealTimers());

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

/** An item that opens a dialog waits until the menu gives the focus back. */
async function openedFromMenu(wrapper: VueWrapper): Promise<void> {
  for (const menu of wrapper.findAllComponents(UDropdownMenu)) {
    (menu.props() as any).content?.onCloseAutoFocus?.(new Event('focus', { cancelable: true }));
  }
  await flush();
}

/** The pause after which changes are saved by themselves. */
async function pause(ms = TYPING_PAUSE_MS): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
}

const autoState = (wrapper: VueWrapper): string | undefined => wrapper.find('[data-auto-save]').attributes('data-state');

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
      'Change character', 'Rename in this chat', 'Generate picture', 'Remove',
    ]);
    expect(cards[0]!.findAll('[data-party-trigger][data-on="true"]')).toHaveLength(1);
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
    await pause();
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
    expect(added.find('[data-party-member-label]').text()).toBe('Zel');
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
  });

  it('reorders and removes members at once, and Undo takes it back step by step', async () => {
    resetMocks();
    let revision = 7;
    mocks.chat.updateParty.mockImplementation(async (body: any) => echoPartyFromBody(body, (revision += 1)));
    const wrapper = mountPanel();
    await flush();

    expect(memberIds(wrapper)).toEqual(['1', '2']);
    expect(wrapper.find('[data-auto-save-undo]').exists()).toBe(false);
    // Locked at first: no handles until the lock beside Roster is opened.
    expect(wrapper.find('[data-drag-grip]').exists()).toBe(false);
    await wrapper.find('[data-party-order-lock]').trigger('click');
    expect(mocks.uiState.setValue).toHaveBeenCalledWith('ui.layout', 'party-order-unlocked', 'ui', true);
    const press = async (at: number, key: string): Promise<void> => {
      await wrapper.findAll('[data-party-member] [data-drag-grip]')[at]!.trigger('keydown', { key });
      await flush();
    };
    const sent = (): string[] => mocks.chat.updateParty.mock.lastCall![0].members.map((member: any) => member.id);
    await press(0, 'ArrowUp');
    await pause();
    expect(mocks.chat.updateParty).not.toHaveBeenCalled();

    await press(0, 'ArrowDown');
    await pause(CHOICE_PAUSE_MS);
    expect(sent()).toEqual(['2', '1']);
    expect(autoState(wrapper)).toBe('saved');

    await pickMenu(wrapper, 0, 'Remove');
    await pause(CHOICE_PAUSE_MS);
    expect(sent()).toEqual(['1']);

    // The one removed comes back in its place and under its id.
    await click(wrapper, '[data-auto-save-undo]');
    expect(sent()).toEqual(['2', '1']);
    expect(memberIds(wrapper)).toEqual(['2', '1']);
    await click(wrapper, '[data-auto-save-undo]');
    expect(sent()).toEqual(['1', '2']);
    expect(wrapper.find('[data-auto-save-undo]').exists()).toBe(false);
    expect(mocks.chat.updateParty.mock.lastCall![0].expected_revision).toBe(10);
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
    // Only a member who stays can be on stage or off.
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

    await pause();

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
          name: 'Mira',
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

    await setInput(wrapper, '[data-party-override-instruction]', 'Be brief', 0);
    await pause();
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
    await pause();

    expect(mocks.chat.updateParty).not.toHaveBeenCalled();
    expect(mocks.chat.updateSettings).toHaveBeenCalledTimes(1);
    expect(mocks.chat.updateSettings).toHaveBeenCalledWith(
      { 'party.enabled': false },
      { expectedRevision: 11 },
    );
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
    await pause();

    expect(mocks.chat.updateSettings).toHaveBeenCalledWith(
      { 'party.response_connection_id': '', 'party.generation_connection_id': '' },
      { expectedRevision: 11 },
    );
  });

  it('keeps the settings closed with a summary', async () => {
    resetMocks();
    const wrapper = mountPanel();
    await flush();
    const section = wrapper.find('[data-form-section="party-settings"]');
    expect(section.attributes('data-open')).toBe('false');
    expect(section.find('[data-section-summary]').text()).toBe(
      'Individual (parallel); As listed; World reacts: Off; Own connections',
    );
    expect(section.find('[data-party-settings-enabled]').exists()).toBe(false);

    await chooseSelect(wrapper, 'data-party-response-mode', 'sequential');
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
    await pause();

    expect(mocks.chat.updateSettings).toHaveBeenCalledWith(
      { 'party.response_connection_id': 'conn-2' },
      { expectedRevision: 11 },
    );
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
    await pause();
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
    await pause();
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
    await pause();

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
  });

  it('sends what was typed during a save with the next one, spaces and all', async () => {
    resetMocks();
    let resolveSave!: (value: any) => void;
    mocks.chat.updateParty.mockReturnValueOnce(new Promise((resolve) => (resolveSave = resolve)));
    mocks.chat.updateParty.mockImplementation(async (body: any) => echoPartyFromBody(body, 9));
    const wrapper = mountPanel();
    await flush();
    const typed = (): string => (wrapper.find('[data-party-override-instruction]').element as HTMLTextAreaElement).value;

    await setInput(wrapper, '[data-party-override-instruction]', 'Be ', 0);
    await pause();
    expect(mocks.chat.updateParty.mock.lastCall![0].members[0].overrides).toEqual({ instruction_append: 'Be' });
    await setInput(wrapper, '[data-party-override-instruction]', 'Be concise ', 0);
    resolveSave(echoPartyFromBody(mocks.chat.updateParty.mock.lastCall![0], 8));
    await flush();
    expect(typed()).toBe('Be concise ');
    expect(mocks.chat.updateParty.mock.lastCall![0]).toMatchObject({ expected_revision: 8 });
    expect(mocks.chat.updateParty.mock.lastCall![0].members[0].overrides).toEqual({ instruction_append: 'Be concise' });
    await pause();
    expect(mocks.chat.updateParty).toHaveBeenCalledTimes(2);
    expect(typed()).toBe('Be concise ');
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
    await pause();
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
    await pause();
    expect(mocks.chat.updateParty.mock.calls[0]![0].members[0]).toMatchObject({ match_turns: 4, fuzzy: false, word_order: 'phrase', cooldown: 2 });
  });

  it('mutes at once, and a refused change says so and can be tried again', async () => {
    resetMocks();
    mocks.chat.updateParty.mockImplementation(async () => {
      mocks.chat.partyError = { message: 'No connection', code: 'error' };
      return null;
    });
    const wrapper = mountPanel();
    await flush();
    await click(wrapper, '[data-party-member-enabled]', 0);
    expect(wrapper.findAll('[data-party-member-when]')[0]!.text()).toBe('Muted');
    await pause(CHOICE_PAUSE_MS);
    expect(autoState(wrapper)).toBe('failed');
    expect(wrapper.find('[data-footer-error]').text()).toContain('Not saved: No connection');
    await pause();
    expect(mocks.chat.updateParty).toHaveBeenCalledTimes(1);

    mocks.chat.updateParty.mockImplementation(async (body: any) => echoPartyFromBody(body, 8));
    await click(wrapper, '[data-auto-save-retry]');
    expect(mocks.chat.updateParty.mock.lastCall![0].members.map((member: any) => member.enabled)).toEqual([false, true]);
    expect(autoState(wrapper)).toBe('saved');
  });

  it('sends a member off stage and brings them back from the row', async () => {
    resetMocks({ party: makeParty({ members: [makeMember({ trigger_mode: 'sticky', present: true })] }) });
    mocks.chat.updateParty.mockImplementation(async (body: any) => echoPartyFromBody(body, 8));
    const wrapper = mountPanel();
    await flush();
    const stage = (): string | undefined => wrapper.find('[data-party-member] [data-party-avatar]').attributes('data-stage');
    expect(stage()).toBe('on_stage');
    await click(wrapper, '[data-party-member-present]');
    await pause(CHOICE_PAUSE_MS);
    expect(mocks.chat.updateParty.mock.calls[0]![0].members[0]).toMatchObject({ present: false, trigger_mode: 'sticky' });
    expect(stage()).toBe('off_stage');
    expect(wrapper.find('[data-party-member] [data-party-avatar]').attributes('title')).toContain('Off stage');
    await click(wrapper, '[data-party-member-present]');
    expect(stage()).toBe('on_stage');
  });

  it('mutes the whole party beside the roster and leaves the switches of the members', async () => {
    resetMocks();
    mocks.chat.updateSettings.mockImplementation(async (patch: any) => makeSettings(patch, 12));
    const wrapper = mountPanel();
    await flush();
    await click(wrapper, '[data-party-settings-enabled]');
    await pause(CHOICE_PAUSE_MS);
    expect(mocks.chat.updateSettings.mock.lastCall![0]).toEqual({ 'party.enabled': false });
    expect(mocks.chat.updateParty).not.toHaveBeenCalled();
    expect(wrapper.findAll('[data-party-member] [data-party-avatar]').map((one) => one.attributes('data-stage'))).toEqual(['muted', 'muted']);
    expect(wrapper.findAll('[data-party-member-when]').map((line) => line.text())).toEqual(['Muted', 'Muted']);
    expect(switchState(wrapper, 'data-party-member-enabled', 0)).toBe(true);
  });

  it('renames in this chat, telling the AI unless that is switched off, and says what went wrong', async () => {
    resetMocks();
    mocks.chat.renameMember = vi.fn(async () => null as any);
    const wrapper = mountPanel();
    await flush();
    const dialog = (part: string): HTMLElement => document.body.querySelector<HTMLElement>(part)!;
    const rename = async (name: string): Promise<void> => {
      const input = dialog('[data-member-new-name]') as HTMLInputElement;
      input.value = name;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await flush();
    };
    await pickMenu(wrapper, 0, 'Rename in this chat');
    await openedFromMenu(wrapper);
    await rename('Tomas');
    expect(dialog('[data-member-change-effect]').textContent).toContain('Mira is called Tomas from now on.');
    dialog('[data-confirm-dialog-confirm]').click();
    await flush();
    expect(mocks.chat.renameMember).toHaveBeenLastCalledWith('1', 'Tomas', true);

    mocks.chat.renameMember.mockResolvedValue({ message: 'No connection', code: 'error' });
    await pickMenu(wrapper, 0, 'Rename in this chat');
    await openedFromMenu(wrapper);
    await rename('Tom');
    dialog('[data-member-rename-tell]').click();
    await flush();
    expect(dialog('[data-member-change-effect]').textContent).toContain('corrected everywhere');
    dialog('[data-confirm-dialog-confirm]').click();
    await flush();
    expect(mocks.chat.renameMember).toHaveBeenLastCalledWith('1', 'Tom', false);
    expect(document.body.textContent).toContain('No connection');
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

  it('takes over changes from elsewhere and keeps what is typed here', async () => {
    resetMocks();
    const wrapper = mountPanel();
    await flush();
    const name = (): string => (wrapper.find('[data-party-user-name]').element as HTMLInputElement).value;
    expect(name()).toBe('Alex');

    mocks.chat.party = makeParty({ revision: 8, user: { name: 'Server', character_id: '' } });
    await flush();
    expect(name()).toBe('Server');

    await setInput(wrapper, '[data-party-user-name]', 'Local');
    mocks.chat.party = makeParty({ revision: 9, user: { name: 'Server 2', character_id: '' }, members: [makeMember({ enabled: false })] });
    await flush();
    expect(name()).toBe('Local');
    expect(memberIds(wrapper)).toEqual(['1']);

    // One more change the server knows first: the save joins it and goes again.
    mocks.chat.updateParty.mockImplementationOnce(async () => {
      mocks.chat.partyError = {
        message: 'party revision conflict', code: 'conflict', status: 409,
        current: makeParty({ revision: 10, order: 'random', members: [makeMember({ enabled: false })] }),
      };
      return null;
    });
    mocks.chat.updateParty.mockImplementation(async (body: any) => {
      mocks.chat.partyError = null;
      return echoPartyFromBody(body, 11);
    });
    await pause();
    expect(mocks.chat.updateParty).toHaveBeenCalledTimes(2);
    expect(mocks.chat.updateParty.mock.lastCall![0]).toMatchObject({
      expected_revision: 10, order: 'random', user: { name: 'Local' }, members: [{ id: '1', enabled: false }],
    });
    expect(autoState(wrapper)).toBe('saved');
  });

  it('saves what is typed when the panel closes, and keeps the row of a member just added', async () => {
    resetMocks();
    mocks.chat.updateParty.mockImplementation(async (body: any) => echoPartyFromBody(body, 8));
    const wrapper = mountPanel();
    await flush();
    await chooseSelect(wrapper, 'data-party-add-character', 'char-3');
    await click(wrapper, '[data-party-add-member]');
    const key = memberCards(wrapper)[2]!.attributes('data-member-key');
    await pause(CHOICE_PAUSE_MS);
    mocks.chat.party = echoPartyFromBody(mocks.chat.updateParty.mock.lastCall![0], 8);
    await flush();
    expect(memberIds(wrapper)).toEqual(['1', '2', '12']);
    expect(memberCards(wrapper)[2]!.attributes('data-member-key')).toBe(key);

    await setInput(wrapper, '[data-party-override-instruction]', 'Typed last', 2);
    wrapper.unmount();
    await flush();
    const body = mocks.chat.updateParty.mock.lastCall![0];
    expect(body.expected_revision).toBe(8);
    expect(body.members[2]).toMatchObject({ id: '12', overrides: { instruction_append: 'Typed last' } });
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

    await setInput(wrapper, '[data-party-override-instruction]', 'Saved text', 0);
    await click(wrapper, '[data-party-settings-enabled]');
    await pause();

    expect(mocks.chat.updateParty).toHaveBeenCalledTimes(1);
    expect(mocks.chat.updateSettings).toHaveBeenCalledTimes(1);
    // Party part adopted and clean; settings part stays dirty with its own alert.
    expect(wrapper.find('[data-footer-error]').text()).toContain('Party settings rejected');
    expect(wrapper.find('[data-footer-error]').text()).toContain(
      'Request ID: req-settings-only',
    );

    // Only what failed goes again.
    await click(wrapper, '[data-auto-save-retry]');
    expect(mocks.chat.updateParty).toHaveBeenCalledTimes(1);
    expect(mocks.chat.updateSettings).toHaveBeenCalledTimes(2);
  });

  it('saves the rest while a trigger is not complete yet', async () => {
    resetMocks({ party: makeParty({ members: [makeMember({ connection_id: 'ghost' })] }) });
    mocks.chat.updateParty.mockImplementation(async (body: any) => echoPartyFromBody(body, 8));
    const wrapper = mountPanel();
    await flush();
    expect(wrapper.text()).toContain('Connection "ghost" not found.');

    await click(wrapper, '[data-party-toggle-add]', 0);
    expect(wrapper.findAll('[data-party-toggle-error]')[0]!.text()).toContain('Give the switch a name.');
    await pause();
    expect(mocks.chat.updateParty).not.toHaveBeenCalled();
    await chooseSelect(wrapper, 'data-party-member-connection', 'conn-1');
    await pause();
    expect(mocks.chat.updateParty.mock.lastCall![0].members[0]).toMatchObject({ connection_id: 'conn-1', toggles: { focus: false } });
    // What is not complete stays to be finished.
    expect(wrapper.findAll('[data-party-toggle-name]')).toHaveLength(2);
    await setInput(wrapper, '[data-party-toggle-name]', 'alert', 1);
    await pause();
    expect(mocks.chat.updateParty.mock.lastCall![0].members[0].toggles).toEqual({ focus: false, alert: false });
  });

  it('shows loading, empty, error, and unavailable states', async () => {
    // Loading skeleton.
    resetMocks({ party: null, partyLoaded: false, partyLoading: true });
    let wrapper = mountPanel();
    await flush();
    expect(wrapper.find('[data-party-loading]').exists()).toBe(true);
    expect(wrapper.find('[data-party-loading]').attributes('aria-busy')).toBe('true');
    expect(wrapper.find('[data-auto-save]').exists()).toBe(false);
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
    expect(wrapper.find('[data-auto-save]').exists()).toBe(false);
    const retry = errorAlert.findAll('button').find((button) => button.text() === 'Reload');
    expect(retry).toBeDefined();
    mocks.chat.loadParty.mockResolvedValue(makeParty());
    await retry!.trigger('click');
    await flush();
    expect(mocks.chat.loadParty).toHaveBeenCalledTimes(2);
    expect(mocks.chat.resyncChat).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-party-error]').exists()).toBe(false);
    expect(wrapper.find('[data-auto-save]').exists()).toBe(true);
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
    expect(wrapper.find('[data-auto-save]').exists()).toBe(false);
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

    mocks.chat.loadParty.mockClear();
    context.chatId = 'c2';
    mocks.chat.activeChatId = 'c2';
    mocks.chat.party = makeParty({
      revision: 3,
      user: { name: 'Casey', character_id: '' },
      members: [makeMember()],
    });
    mocks.chat.settings = makeSettings({ 'party.enabled': false }, 2);
    await flush();

    expect(mocks.chat.loadParty).toHaveBeenCalledWith('c2');
    expect((wrapper.find('[data-party-user-name]').element as HTMLInputElement).value).toBe(
      'Casey',
    );
    expect(switchState(wrapper, 'data-party-settings-enabled')).toBe(false);

    // Settings baseline is the new chat's revision/settings.
    mocks.chat.updateSettings.mockResolvedValue({
      revision: 3,
      updated_at: 2,
      values: { 'party.enabled': true },
    });
    await click(wrapper, '[data-party-settings-enabled]');
    await pause();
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

  it('pins the footer into the host footer target outside the scrolling body and hides it while inactive', async () => {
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
    expect(target.find('[data-auto-save]').exists()).toBe(true);
    expect(wrapper.find('[data-party-scroll-body] [data-party-footer]').exists()).toBe(false);

    await setInput(wrapper, '[data-party-user-name]', 'Teleported');
    await pause();
    expect(mocks.chat.updateParty).toHaveBeenCalledTimes(1);

    active.value = false;
    await flush();
    expect(target.find('[data-party-footer]').exists()).toBe(false);

    active.value = true;
    await flush();
    expect(target.find('[data-auto-save]').exists()).toBe(true);
  });
});
