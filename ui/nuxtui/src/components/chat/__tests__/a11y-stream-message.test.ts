// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, reactive } from 'vue';
import type { Component } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import type { DOMWrapper } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import UApp from '@nuxt/ui/components/App.vue';
import UChatMessage from '@nuxt/ui/components/ChatMessage.vue';
import { useSpeechStore } from '@/stores';
import type { LiveStageVM, Row, TurnVM } from '@/stores';
import { closeOverlay, overlayState } from '@/surfaces/overlay';
import { EMPTY_MESSAGE_PARTS, formatTimestamp } from '../helpers';
import LiveStageRow from '../LiveStageRow.vue';
import LiveTurn from '../LiveTurn.vue';
import TurnCard from '../TurnCard.vue';
import TurnMessage from '../TurnMessage.vue';

const h_mocks = vi.hoisted(() => ({
  chat: null as any,
  push: vi.fn(),
}));

vi.mock('vue-router', () => ({
  useRouter: () => ({ currentRoute: { value: { query: {} } }, push: h_mocks.push }),
  useRoute: () => ({ query: {} }),
}));

// Deterministic icon stub: the vendor icon component would otherwise query the
// remote Iconify API in happy-dom and schedule retry timers that pollute the
// fake-timer assertions below.
vi.mock('@nuxt/ui/components/Icon.vue', () => ({
  default: { name: 'Icon', template: '<span aria-hidden="true" />' },
}));

vi.mock('@/stores', async () => {
  const { reactive: makeReactive } = await import('vue');
  const chat = makeReactive({
    imageUrl: () => '/picture',
    party: null as { members: { id: string; name: string }[] } | null,
    saving: {} as Record<string, boolean>,
    isGenerating: false,
    loading: false,
    rowErrors: {} as Record<string, string>,
    actionError: null as { message: string; code?: string } | null,
    error: null as { message: string } | null,
    rows: [] as Row[],
    turns: [] as TurnVM[],
    canContinue: false,
    canGenerateReply: false,
    greetingVariants: [] as string[],
    greetingIndex: 0,
    activeChatId: 'c1' as string | null,
    updateRow: vi.fn(async () => null),
    deleteRow: vi.fn(async () => true),
    moveRow: vi.fn(async () => null),
    branchFrom: vi.fn(async () => null),
    nextVariantIndex: vi.fn(() => null as number | null),
    selectVariant: vi.fn(async () => true),
    removeVariant: vi.fn(async () => true),
    setRowHidden: vi.fn(async () => true),
    setGreetingIndex: vi.fn(async () => true),
    resyncChat: vi.fn(async () => null),
  });
  h_mocks.chat = chat;
  const { useChatRowUiStore } = await import('@/stores/chatRowUi');
  const speech = makeReactive({ current: null, available: false, play: vi.fn(), resume: vi.fn(), stop: vi.fn() });
  const ui = makeReactive({ prefs: { appearance: { pictureSide: 'under', pictureSize: 24 } } });
  return { useChatStore: () => chat, useChatRowUiStore, useSpeechStore: () => speech, useUiStateStore: () => ui, useMediaStore: () => ({}), useJobsStore: () => ({ jobs: [] }) };
});

enableAutoUnmount(afterEach);

afterEach(() => {
  closeOverlay();
});

const TIMESTAMP = Date.parse('2026-01-01T00:00:00.000Z');

function makeRow(overrides: Partial<Row> & { id: string }): Row {
  return {
    parent: '',
    role: 'assistant',
    author: 'Aria',
    member_id: '',
    text: `Message ${overrides.id}`,
    origin: '',
    meta: { phase: 'reply' },
    turn_ordinal: 1,
    variants: [],
    variant_index: 0,
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
    revision: 1,
    position: 1,
    ...overrides,
  } as Row;
}

function makeStage(overrides: Partial<LiveStageVM> & { id: string }): LiveStageVM {
  return {
    jobId: 'job-1',
    state: 'streaming',
    memberId: null,
    position: 0,
    text: '',
    reasoning: '',
    error: null,
    code: null,
    provisional: true,
    author: 'Aria',
    origin: '',
    phase: 'reply',
    index: 0,
    ...overrides,
  };
}

function makeTurn(overrides: Partial<TurnVM> & { key: string }): TurnVM {
  return {
    turnOrdinal: 1,
    boundary: null,
    rows: [],
    tailRows: [],
    isTail: true,
    orphan: false,
    liveStages: [],
    hasLive: false,
    ...overrides,
  };
}

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

function stubClipboard(writeText: (text: string) => Promise<void>): () => void {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  return () => {
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
    else delete (navigator as unknown as { clipboard?: unknown }).clipboard;
  };
}

function mountInAppReactive<T extends Component>(
  component: T,
  initialProps: Record<string, unknown>,
) {
  const props = reactive({ ...initialProps });
  setActivePinia(createPinia());
  const app = mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(component, props as never) },
    attachTo: document.body,
  });
  const child = app.findComponent(component);
  return { app, child, props };
}

function reasoningTrigger(container: {
  find: (selector: string) => DOMWrapper<Element>;
}): DOMWrapper<Element> | null {
  const trigger = container.find('button[data-slot="trigger"]');
  return trigger.exists() ? trigger : null;
}

function reasoningContentElement(
  container: { element: Element },
  trigger: DOMWrapper<Element>,
): HTMLElement | null {
  const id = trigger.attributes('aria-controls');
  if (id) {
    const byId = document.getElementById(id);
    if (byId) return byId;
  }
  const root = trigger.element.closest('[data-slot="root"]');
  return (
    root?.querySelector<HTMLElement>('[data-slot="content"]') ??
    container.element.querySelector<HTMLElement>('[data-slot="content"]')
  );
}

function menuItems(): HTMLElement[] {
  return Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'));
}

function menuItem(labelPart: string): HTMLElement {
  const item = menuItems().find((entry) => (entry.textContent ?? '').includes(labelPart));
  expect(item, `menu item ${labelPart}`).toBeDefined();
  return item as HTMLElement;
}

async function openMessageOverflow(
  child: ReturnType<typeof mountInAppReactive>['child'],
): Promise<void> {
  await child.find('button[aria-label="More message actions"]').trigger('click');
  await flushPromises();
}

async function clickMessageAction(
  child: ReturnType<typeof mountInAppReactive>['child'],
  labelPart: string,
): Promise<void> {
  await openMessageOverflow(child);
  menuItem(labelPart).click();
  await flushPromises();
}

beforeEach(() => {
  vi.clearAllMocks();
  h_mocks.chat.party = null;
  h_mocks.chat.saving = {};
  h_mocks.chat.isGenerating = false;
  h_mocks.chat.loading = false;
  h_mocks.chat.rowErrors = {};
  h_mocks.chat.actionError = null;
  h_mocks.chat.error = null;
  h_mocks.chat.rows = [];
  h_mocks.chat.turns = [];
  h_mocks.chat.canContinue = false;
  h_mocks.chat.canGenerateReply = false;
  h_mocks.chat.greetingVariants = [];
  h_mocks.chat.greetingIndex = 0;
  h_mocks.chat.activeChatId = 'c1';
  h_mocks.chat.branchFrom = vi.fn(async () => null);
  h_mocks.chat.setGreetingIndex = vi.fn(async () => true);
  h_mocks.chat.resyncChat = vi.fn(async () => null);
});

describe('LiveTurn and LiveStageRow accessibility', () => {
  it('marks a pending live turn busy in a named group (no section landmark) and exposes a waiting placeholder', async () => {
    const { child } = mountInAppReactive(LiveTurn, { stages: [], pending: true });
    await flushPromises();

    const group = child.find('[role="group"][aria-label="Live generation"]');
    expect(group.exists()).toBe(true);
    expect(group.element.tagName).not.toBe('SECTION');
    expect(child.find('section').exists()).toBe(false);
    expect(group.attributes('aria-busy')).toBe('true');
    const waiting = group.find('[aria-label="Waiting for generation"]');
    expect(waiting.exists()).toBe(true);
    expect(waiting.text()).toContain('Starting generation...');
  });

  it('reflects streaming and terminal stage state on the live turn group and stage row', async () => {
    const streaming = mountInAppReactive(LiveTurn, {
      stages: [makeStage({ id: 's1', state: 'streaming', text: 'Hello there' })],
    });
    await flushPromises();
    const streamingGroup = streaming.child.find('[role="group"][aria-label="Live generation"]');
    expect(streamingGroup.attributes('aria-busy')).toBe('true');
    const streamingRow = streamingGroup.find('article[data-stage-id="s1"]');
    expect(streamingRow.exists()).toBe(true);
    expect(streamingRow.attributes('aria-busy')).toBe('true');
    expect(streamingRow.text()).toContain('Aria');
    expect(streamingRow.text()).toContain('Hello there');
    expect(streamingRow.text()).toContain('streaming · not saved yet');

    const done = mountInAppReactive(LiveTurn, {
      stages: [makeStage({ id: 's2', state: 'done', text: 'Finished reply' })],
    });
    await flushPromises();
    expect(done.child.find('[role="group"][aria-label="Live generation"]').attributes('aria-busy')).toBe(
      'false',
    );
    const doneRow = done.child.find('article[data-stage-id="s2"]');
    expect(doneRow.attributes('aria-busy')).toBe('false');
    expect(doneRow.text()).toContain('Finished reply');
    expect(doneRow.text()).toContain('not saved yet');
    expect(doneRow.text()).not.toContain('streaming');
  });

  it('shows an accessible waiting placeholder on a started or streaming stage without text', async () => {
    const started = mountInAppReactive(LiveStageRow, {
      stage: makeStage({ id: 's-wait', state: 'start', text: '' }),
    });
    await flushPromises();
    const row = started.child.find('article[data-stage-id="s-wait"]');
    expect(row.attributes('aria-busy')).toBe('true');
    const placeholder = row.find('[aria-label="Waiting for text"]');
    expect(placeholder.exists()).toBe(true);
    expect(placeholder.text()).toContain('Waiting to start...');

    const streaming = mountInAppReactive(LiveStageRow, {
      stage: makeStage({ id: 's-stream', state: 'streaming', text: '' }),
    });
    await flushPromises();
    expect(
      streaming.child.find('article[data-stage-id="s-stream"] [aria-label="Waiting for text"]').text(),
    ).toContain('Generating...');
  });

  it('renders stage errors as an alert with the code and clears busy state', async () => {
    const { child } = mountInAppReactive(LiveStageRow, {
      stage: makeStage({
        id: 's-error',
        state: 'error',
        error: 'Connection lost',
        code: 'network',
      }),
    });
    await flushPromises();
    const row = child.find('article[data-stage-id="s-error"]');
    expect(row.attributes('aria-busy')).toBe('false');
    const alert = row.find('[role="alert"]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('Connection lost');
    expect(alert.text()).toContain('network');
    expect(row.text()).toContain('failed · not saved');
    expect(row.text()).not.toContain('streaming · not saved yet');
  });
});

describe('Live reasoning lane', () => {
  it('is precollapsed, opens on user toggle while live, is plain text, and hides when cleared', async () => {
    const { child, props } = mountInAppReactive(LiveStageRow, {
      stage: makeStage({
        id: 's-reason',
        state: 'streaming',
        text: 'Answer body',
        reasoning: '# heading **plain**',
      }),
    });
    await flushPromises();

    const trigger = reasoningTrigger(child);
    expect(trigger).not.toBeNull();
    expect(trigger!.attributes('aria-expanded')).toBe('false');

    const closedContent = reasoningContentElement(child, trigger!);
    expect(closedContent).not.toBeNull();
    expect(closedContent!.hasAttribute('hidden')).toBe(true);
    expect(child.find('h1').exists()).toBe(false);
    expect(child.find('strong').exists()).toBe(false);

    await trigger!.trigger('click');
    await flushPromises();
    const openedTrigger = reasoningTrigger(child)!;
    expect(openedTrigger.attributes('aria-expanded')).toBe('true');
    const openedContent = reasoningContentElement(child, openedTrigger)!;
    expect(openedContent.hasAttribute('hidden')).toBe(false);
    expect(openedContent.textContent).toContain('# heading **plain**');
    expect(child.find('h1').exists()).toBe(false);
    expect(child.find('strong').exists()).toBe(false);

    // The user toggle wins across live reasoning/text updates.
    props.stage = makeStage({
      id: 's-reason',
      state: 'streaming',
      text: 'Answer body more',
      reasoning: '# heading **plain** more',
    });
    await flushPromises();
    const updatedTrigger = reasoningTrigger(child)!;
    expect(updatedTrigger.attributes('aria-expanded')).toBe('true');
    expect(reasoningContentElement(child, updatedTrigger)!.textContent).toContain('more');

    // Cleared reasoning (stage terminal/commit clears it) hides the lane.
    props.stage = makeStage({
      id: 's-reason',
      state: 'streaming',
      text: 'Answer body more',
      reasoning: '',
    });
    await flushPromises();
    expect(reasoningTrigger(child)).toBeNull();
    expect(child.find('[data-reasoning-state]').exists()).toBe(false);
  });

  it('never renders reasoning on committed TurnMessage rows', async () => {
    const { child } = mountInAppReactive(TurnMessage, {
      row: makeRow({ id: 'row-reasoning', position: 1, text: 'Committed reply' }),
    });
    await flushPromises();
    expect(reasoningTrigger(child)).toBeNull();
    expect(child.find('[data-reasoning-state]').exists()).toBe(false);
  });
});

describe('TurnMessage accessibility', () => {
  it('labels the message article and selection checkbox by speaker', async () => {
    const row = makeRow({ id: 'row-1', position: 1, author: 'Aria' });
    const { child } = mountInAppReactive(TurnMessage, {
      row,
      selectionMode: true,
      selected: false,
    });
    await flushPromises();

    const article = child.find('article');
    expect(article.attributes('aria-label')).toBe('Message from Aria');
    expect(article.attributes('data-row-id')).toBe('row-1');
    const checkbox = article.find('[role="checkbox"]');
    expect(checkbox.exists()).toBe(true);
    expect(checkbox.attributes('aria-label')).toBe('Select message from Aria');
    expect(checkbox.attributes('aria-checked')).toBe('false');
    await checkbox.trigger('click');
    expect(child.emitted('toggle-select')).toEqual([['row-1']]);

    const selected = mountInAppReactive(TurnMessage, {
      row,
      selectionMode: true,
      selected: true,
    });
    await flushPromises();
    const selectedBox = selected.child.find('article [role="checkbox"]');
    expect(selectedBox.attributes('aria-checked')).toBe('true');

    const readOnly = mountInAppReactive(TurnMessage, { row });
    await flushPromises();
    expect(readOnly.child.find('article [role="checkbox"]').exists()).toBe(false);
  });

  it('shows real origin, role, and phase badges', async () => {
    const row = makeRow({
      id: 'row-badges',
      position: 1,
      author: 'Aria',
      origin: 'universe',
      role: 'user',
      meta: { phase: 'continue' },
    });
    const { child } = mountInAppReactive(TurnMessage, { row });
    await flushPromises();

    const article = child.find('article');
    expect(article.text()).toContain('Universe');
    expect(article.text()).toContain('User');
    expect(article.text()).toContain('Follow-up');
    expect(article.find('button[aria-label^="Show "]').exists()).toBe(false);
  });

  it('shows branch actionError inline when branching fails without navigating', async () => {
    h_mocks.chat.branchFrom = vi.fn(async () => {
      h_mocks.chat.actionError = { message: 'Could not branch right now', code: 'internal' };
      return null;
    });
    const row = makeRow({ id: 'row-branch', position: 1, author: 'Aria' });
    const { child } = mountInAppReactive(TurnMessage, { row });
    await flushPromises();

    await clickMessageAction(child, 'Branch chat from this message');
    expect(child.text()).toContain('Could not branch right now');
    expect(h_mocks.push).not.toHaveBeenCalled();
  });

  it('reads a message aloud from the header once a speech connection is set', async () => {
    const speech = useSpeechStore() as any;
    const row = makeRow({ id: 'row-read', position: 1 });
    const { child } = mountInAppReactive(TurnMessage, { row });
    await flushPromises();
    const button = (label: string) => child.find(`button[aria-label="${label}"]`);
    expect(button('Read aloud').exists()).toBe(false);

    speech.available = true;
    await flushPromises();
    await button('Read aloud').trigger('click');
    expect(speech.play).toHaveBeenCalledWith('row-read');

    speech.current = { chatId: 'c1', rowId: 'row-read', status: 'playing' };
    await flushPromises();
    await button('Stop reading').trigger('click');
    expect(speech.stop).toHaveBeenCalled();

    speech.current = { chatId: 'c1', rowId: 'row-read', status: 'blocked' };
    await flushPromises();
    await button('Start reading').trigger('click');
    expect(speech.resume).toHaveBeenCalled();
    Object.assign(speech, { available: false, current: null });
  });

  it('promotes Edit as a direct icon button and condenses secondary actions into overflow', async () => {
    const row = makeRow({ id: 'row-actions', position: 1, author: 'Aria' });
    const { child } = mountInAppReactive(TurnMessage, { row });
    await flushPromises();

    const edit = child.find('button[aria-label="Edit message"]');
    expect(edit.exists()).toBe(true);
    expect(edit.text().trim()).toBe('');
    for (const label of [
      'Copy message text',
      'Branch chat from this message',
      'Move message',
      'Delete message',
    ]) {
      expect(child.find(`button[aria-label="${label}"]`).exists()).toBe(false);
    }

    await openMessageOverflow(child);
    const labels = menuItems().map((item) => (item.textContent ?? '').trim());
    for (const label of [
      'Message info',
      'Copy message text',
      'Copy row id',
      'Copy details',
      'Branch chat from this message',
      'Move message',
      'Delete message',
    ]) {
      expect(labels.some((text) => text.includes(label))).toBe(true);
    }
  });

  it('hides a message from the prompt, marks it, and shows it to the model again', async () => {
    const row = makeRow({ id: 'row-hide', position: 1, author: 'Aria' });
    const open = mountInAppReactive(TurnMessage, { row });
    await flushPromises();
    expect(open.child.text()).not.toContain('Hidden from prompt');
    await clickMessageAction(open.child, 'Hide from prompt');
    expect(h_mocks.chat.setRowHidden).toHaveBeenLastCalledWith('row-hide', true);

    const hidden = mountInAppReactive(TurnMessage, { row: { ...row, meta: { hidden: true } } });
    await flushPromises();
    expect(hidden.child.text()).toContain('Hidden from prompt');
    expect(hidden.child.find('[data-hidden-from-prompt]').exists()).toBe(true);
    await clickMessageAction(hidden.child, 'Show to the model again');
    expect(h_mocks.chat.setRowHidden).toHaveBeenLastCalledWith('row-hide', false);
  });

  it('offers a rewording where one is possible, and says while it runs', async () => {
    const row = makeRow({ id: 'row-reword', position: 1, author: 'Aria' });
    Object.assign(h_mocks.chat, { canReword: () => true, hasRewordingModel: false, rewordingRows: new Set() });
    const { child } = mountInAppReactive(TurnMessage, { row });
    await openMessageOverflow(child);
    const entry = menuItems().find((item) => item.textContent?.includes('Reword this reply'));
    expect(entry?.textContent).toContain('Pick a model for Rewording');
    expect(entry?.hasAttribute('data-disabled')).toBe(true);
    expect(child.find('[data-rewording]').exists()).toBe(false);

    h_mocks.chat.rewordingRows = new Set(['row-reword']);
    const running = mountInAppReactive(TurnMessage, { row });
    await flushPromises();
    expect(running.child.find('[data-rewording]').exists()).toBe(true);
    expect(running.child.text()).toContain(row.text);
    Object.assign(h_mocks.chat, { canReword: undefined, hasRewordingModel: undefined, rewordingRows: undefined });
  });

  it('opens the turn info surface anchored to the row from Message info', async () => {
    const row = makeRow({ id: 'row-info', position: 2, author: 'Aria', turn_ordinal: 2 });
    const { child } = mountInAppReactive(TurnMessage, { row });
    await flushPromises();

    await clickMessageAction(child, 'Message info');
    expect(overlayState.value).toEqual({
      surfaceId: 'chat.turn-info',
      context: {
        surfaceId: 'chat.turn-info',
        chatId: 'c1',
        turn: 2,
        extra: { row: 'row-info' },
      },
    });
  });

  it('renders the same header structure and controls across user and assistant rows', async () => {
    const userRow = makeRow({ id: 'row-user', position: 1, author: 'Reader', role: 'user', origin: '' });
    const assistantRow = makeRow({ id: 'row-assistant', position: 2, author: 'Aria' });
    const user = mountInAppReactive(TurnMessage, { row: userRow });
    const assistant = mountInAppReactive(TurnMessage, { row: assistantRow });
    await flushPromises();

    const timestamp = formatTimestamp(TIMESTAMP);
    expect(timestamp).not.toBe('');
    for (const [mounted, speaker] of [
      [user, 'Reader'],
      [assistant, 'Aria'],
    ] as const) {
      const article = mounted.child.find('article');
      expect(article.text()).toContain(speaker);
      expect(article.find('img').exists()).toBe(false);
      expect(article.text()).toContain(timestamp);
      expect(article.find('button[aria-label="More message actions"]').exists()).toBe(true);
      expect(article.find('button[aria-label="Edit message"]').exists()).toBe(true);
    }
  });

  it('gives live stage rows the same badges, Info, and overflow header affordances', async () => {
    const stage = mountInAppReactive(LiveStageRow, {
      stage: makeStage({
        id: 's-header',
        state: 'error',
        error: 'Boom',
        code: 'net',
        origin: 'party',
        phase: 'reply',
      }),
    });
    await flushPromises();
    const article = stage.child.find('article');
    expect(article.text()).toContain('Aria');
    expect(article.text()).toContain('Party');
    expect(article.find('button[aria-label="Stage details"]').exists()).toBe(true);
    expect(article.find('button[aria-label="More stage actions"]').exists()).toBe(true);
  });

  it('keeps greeting rows on the same header presentation as committed rows', async () => {
    const boundary = makeRow({ id: 'greet-row', position: 1, origin: 'greeting', author: 'Narrator' });
    const { child } = mountInAppReactive(TurnCard, {
      turn: makeTurn({
        key: 'turn-greet-row',
        turnOrdinal: 0,
        boundary,
        rows: [boundary],
        tailRows: [],
        isTail: false,
      }),
    });
    await flushPromises();
    const row = child.find('[data-row-id="greet-row"]');
    expect(row.exists()).toBe(true);
    expect(row.find('button[aria-label="More message actions"]').exists()).toBe(true);
    expect(row.find('button[aria-label="Edit message"]').exists()).toBe(true);
  });
});

describe('TurnMessage inline edit keyboard', () => {
  async function openEditor(
    child: ReturnType<typeof mountInAppReactive>['child'],
  ) {
    await child.find('button[aria-label="Edit message"]').trigger('click');
    await flushPromises();
    const textarea = child.find('textarea[aria-label="Edit message text"]');
    expect(textarea.exists()).toBe(true);
    return textarea;
  }

  it('saves on exact Ctrl+Enter or Meta+Enter and rejects extra modifiers', async () => {
    const row = makeRow({ id: 'row-edit', position: 1, author: 'Aria' });
    const { child } = mountInAppReactive(TurnMessage, { row });
    await flushPromises();

    const textarea = await openEditor(child);
    expect(child.text()).toContain('Ctrl+Enter saves, Esc cancels');

    for (const init of [
      { key: 'Enter', ctrlKey: true, shiftKey: true },
      { key: 'Enter', ctrlKey: true, altKey: true },
      { key: 'Enter', metaKey: true, shiftKey: true },
      { key: 'Enter', ctrlKey: true, metaKey: true },
    ]) {
      const event = new KeyboardEvent('keydown', {
        ...init,
        bubbles: true,
        cancelable: true,
      });
      textarea.element.dispatchEvent(event);
      await flushPromises();
      expect(event.defaultPrevented).toBe(false);
      expect(child.find('textarea[aria-label="Edit message text"]').exists()).toBe(true);
    }

    const ctrlSave = new KeyboardEvent('keydown', {
      key: 'Enter',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    textarea.element.dispatchEvent(ctrlSave);
    await flushPromises();
    expect(ctrlSave.defaultPrevented).toBe(true);
    expect(child.find('textarea[aria-label="Edit message text"]').exists()).toBe(false);

    const second = await openEditor(child);
    const metaSave = new KeyboardEvent('keydown', {
      key: 'Enter',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    second.element.dispatchEvent(metaSave);
    await flushPromises();
    expect(metaSave.defaultPrevented).toBe(true);
    expect(child.find('textarea[aria-label="Edit message text"]').exists()).toBe(false);
  });

  it('formats the inline edit hint for the platform', async () => {
    const original = Object.getOwnPropertyDescriptor(window.navigator, 'platform');
    Object.defineProperty(window.navigator, 'platform', {
      value: 'MacIntel',
      configurable: true,
    });
    try {
      const row = makeRow({ id: 'row-edit-mac', position: 1, author: 'Aria' });
      const { child } = mountInAppReactive(TurnMessage, { row });
      await flushPromises();
      await openEditor(child);
      expect(child.text()).toContain('Cmd+Enter saves, Esc cancels');
    } finally {
      if (original) Object.defineProperty(window.navigator, 'platform', original);
      else Reflect.deleteProperty(window.navigator, 'platform');
    }
  });

  it('handles exact Escape/Esc only and stops propagation only when cancelling', async () => {
    const row = makeRow({ id: 'row-edit-escape', position: 1, author: 'Aria' });
    const { child } = mountInAppReactive(TurnMessage, { row });
    await flushPromises();
    const textarea = await openEditor(child);
    const bubbled = vi.fn();
    document.body.addEventListener('keydown', bubbled);
    try {
      for (const init of [
        { key: 'Escape', ctrlKey: true },
        { key: 'Escape', metaKey: true },
        { key: 'Escape', altKey: true },
        { key: 'Escape', shiftKey: true },
        { key: 'Escape', isComposing: true },
      ]) {
        const event = new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          ...init,
        });
        textarea.element.dispatchEvent(event);
        await flushPromises();
        expect(event.defaultPrevented).toBe(false);
        expect(bubbled).toHaveBeenCalledTimes(1);
        expect(child.find('textarea[aria-label="Edit message text"]').exists()).toBe(true);
        bubbled.mockClear();
      }

      const legacy = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(legacy, 'keyCode', { value: 229 });
      textarea.element.dispatchEvent(legacy);
      await flushPromises();
      expect(legacy.defaultPrevented).toBe(false);
      expect(bubbled).toHaveBeenCalledTimes(1);
      expect(child.find('textarea[aria-label="Edit message text"]').exists()).toBe(true);
      bubbled.mockClear();

      const prevented = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      prevented.preventDefault();
      textarea.element.dispatchEvent(prevented);
      await flushPromises();
      expect(prevented.defaultPrevented).toBe(true);
      expect(bubbled).toHaveBeenCalledTimes(1);
      expect(child.find('textarea[aria-label="Edit message text"]').exists()).toBe(true);
      bubbled.mockClear();

      const unrelated = new KeyboardEvent('keydown', {
        key: 'a',
        bubbles: true,
        cancelable: true,
      });
      textarea.element.dispatchEvent(unrelated);
      await flushPromises();
      expect(unrelated.defaultPrevented).toBe(false);
      expect(bubbled).toHaveBeenCalledTimes(1);
      expect(child.find('textarea[aria-label="Edit message text"]').exists()).toBe(true);
      bubbled.mockClear();

      const escAlias = new KeyboardEvent('keydown', {
        key: 'Esc',
        bubbles: true,
        cancelable: true,
      });
      textarea.element.dispatchEvent(escAlias);
      await flushPromises();
      expect(escAlias.defaultPrevented).toBe(true);
      expect(bubbled).not.toHaveBeenCalled();
      expect(child.find('textarea[aria-label="Edit message text"]').exists()).toBe(false);

      const second = await openEditor(child);
      const escape = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      second.element.dispatchEvent(escape);
      await flushPromises();
      expect(escape.defaultPrevented).toBe(true);
      expect(bubbled).not.toHaveBeenCalled();
      expect(child.find('textarea[aria-label="Edit message text"]').exists()).toBe(false);

      // Escape dispatched on an unrelated target does not cancel the edit.
      const third = await openEditor(child);
      const offTarget = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      child.element.dispatchEvent(offTarget);
      await flushPromises();
      expect(offTarget.defaultPrevented).toBe(false);
      expect(child.find('textarea[aria-label="Edit message text"]').exists()).toBe(true);
      third.element.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      await flushPromises();
    } finally {
      document.body.removeEventListener('keydown', bubbled);
    }
  });
});

describe('TurnCard wrapper landmarks', () => {
  it('renders a labelled group wrapper (no section landmark) and preserves turn labels', async () => {
    const boundary = makeRow({ id: 'turn-user', position: 1, role: 'user', author: 'Reader' });
    const reply = makeRow({ id: 'turn-reply', position: 2, author: 'Aria', text: 'Reply body' });
    const { child } = mountInAppReactive(TurnCard, {
      turn: makeTurn({
        key: 'turn-3',
        turnOrdinal: 3,
        boundary,
        rows: [boundary, reply],
        tailRows: [reply],
        isTail: false,
      }),
    });
    await flushPromises();

    const group = child.find('[role="group"][aria-label="Turn 3"]');
    expect(group.exists()).toBe(true);
    expect(group.element.tagName).not.toBe('SECTION');
    expect(group.attributes('data-turn-key')).toBe('turn-3');
    expect(group.attributes('data-turn-ordinal')).toBe('3');
    expect(group.attributes('data-boundary-id')).toBe('turn-user');
    expect(child.find('section').exists()).toBe(false);
    expect(group.find('[data-row-id="turn-user"]').exists()).toBe(true);
    expect(group.find('[data-row-id="turn-reply"]').exists()).toBe(true);

    const greetingBoundary = makeRow({ id: 'greet-0', position: 1, origin: 'greeting' });
    const greeting = mountInAppReactive(TurnCard, {
      turn: makeTurn({
        key: 'turn-0',
        turnOrdinal: 0,
        boundary: greetingBoundary,
        rows: [greetingBoundary],
        tailRows: [],
        isTail: false,
      }),
    });
    await flushPromises();
    expect(greeting.child.find('[role="group"][aria-label="Greeting (turn 0)"]').exists()).toBe(true);

    const orphanRow = makeRow({ id: 'orphan-row', position: 1 });
    const orphan = mountInAppReactive(TurnCard, {
      turn: makeTurn({
        key: 'orphan-1',
        turnOrdinal: 1,
        rows: [orphanRow],
        tailRows: [orphanRow],
        orphan: true,
        isTail: false,
      }),
    });
    await flushPromises();
    expect(orphan.child.find('[role="group"][aria-label="Ungrouped messages"]').exists()).toBe(true);
  });

  it('shows greeting switch errors inline while mounted', async () => {
    h_mocks.chat.greetingVariants = ['g1', 'g2'];
    h_mocks.chat.setGreetingIndex = vi.fn(async () => false);
    h_mocks.chat.error = { message: 'Greeting not found' };
    const greetingBoundary = makeRow({ id: 'greet-error', position: 1, origin: 'greeting' });
    const { child } = mountInAppReactive(TurnCard, {
      turn: makeTurn({
        key: 'turn-greet-error',
        turnOrdinal: 0,
        boundary: greetingBoundary,
        rows: [greetingBoundary],
        tailRows: [],
        isTail: true,
      }),
    });
    await flushPromises();
    await child.find('button[aria-label="Next greeting"]').trigger('click');
    await flushPromises();
    expect(child.find('[role="alert"]').text()).toContain('Greeting not found');
  });
});

describe('TurnMessage variant swipe', () => {
  const group = { stage: 'main', rowIds: ['row-swipe'], candidates: ['a', 'b'], selectedIndex: 1 };
  const info = { group, rowIds: group.rowIds, candidates: group.candidates, index: 1, total: 2 };
  const row = makeRow({ id: 'row-swipe', position: 2, variants: ['a', 'b'], variant_index: 1 });

  afterEach(() => {
    delete h_mocks.chat.canSwipeVariant;
    delete h_mocks.chat.swipeVariant;
  });

  it('generates a new variant from the last one and reports a failure inline', async () => {
    h_mocks.chat.canSwipeVariant = () => true;
    h_mocks.chat.swipeVariant = vi.fn(async () => ({ ok: false, reason: 'Server busy' }));
    const { child } = mountInAppReactive(TurnMessage, { row, variantInfo: info });
    await flushPromises();
    await child.find('button[aria-label^="Write another version of this reply"]').trigger('click');
    await flushPromises();
    expect(h_mocks.chat.swipeVariant).toHaveBeenCalledWith('row-swipe');
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(child.text()).toContain('Server busy');
  });

  it('deletes the swipe shown from the message menu', async () => {
    h_mocks.chat.removeVariant = vi.fn(async () => true);
    const { child } = mountInAppReactive(TurnMessage, { row, variantInfo: info });
    await flushPromises();
    await child.find('button[aria-label="More message actions"]').trigger('click');
    await flushPromises();
    const item = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((entry) =>
      entry.textContent?.includes('Delete this swipe'),
    );
    item!.click();
    await flushPromises();
    expect(h_mocks.chat.removeVariant).toHaveBeenCalledWith('row-swipe', 1);
    delete h_mocks.chat.removeVariant;
  });

  it('keeps Next disabled at the last variant when a swipe is not allowed', async () => {
    h_mocks.chat.canSwipeVariant = () => false;
    const { child } = mountInAppReactive(TurnMessage, { row, variantInfo: info });
    await flushPromises();
    const next = child.find('button[aria-label="Next swipe"]');
    expect(next.attributes('disabled')).toBeDefined();
  });
});

describe('live replies of a turn with party rows', () => {
  const boundary = makeRow({ id: 'u', position: 1, role: 'user' });
  const reply = makeRow({ id: 'a', position: 2, text: 'Old reply' });
  const asked = makeRow({
    id: 'p', position: 3, text: 'Old words', origin: 'party', member_id: 'm1',
    meta: { phase: 'party', asked: true },
  });
  const mountTurn = (tailRows: typeof asked[], stage: Partial<LiveStageVM>) =>
    mountInAppReactive(TurnCard, {
      turn: makeTurn({
        key: 'live-party', boundary, rows: [boundary, ...tailRows], tailRows, isTail: true,
        liveStages: [makeStage({ id: 'live', state: 'start', ...stage })], hasLive: true,
      }),
    }).child;

  it('shows a new version inside the reply it is for', async () => {
    const child = mountTurn([reply, asked], { text: 'New words', origin: 'party', rewriteRowId: 'p' });
    await flushPromises();
    const row = child.find('[data-row-id="p"]');
    await vi.waitFor(() => expect(row.text()).toContain('New words'));
    expect(row.text()).toContain('Writing another swipe');
    expect(row.text()).not.toContain('Old words');
    expect(child.findAll('article')).toHaveLength(3);
  });

  it('puts pictures beside the reply when that is set, else between the messages', async () => {
    const image = { id: 'i1', variant_of: '', status: 'ready', prompt: 'P', width: 2, height: 1, position: 4, anchor_turn_id: 'u' };
    const { useUiStateStore } = (await import('@/stores')) as any;
    const look = useUiStateStore().prefs.appearance;
    const wrapper = mountInAppReactive(TurnCard, {
      turn: makeTurn({ key: 'u', boundary, rows: [boundary, reply, asked], tailRows: [reply, asked], isTail: false }),
      images: [image],
    }).child;
    const holder = () => wrapper.find('[data-turn-images]').element.closest('[data-row-id]')?.getAttribute('data-row-id');
    expect(holder()).toBeUndefined();
    look.pictureSide = 'left';
    await nextTick();
    expect(holder()).toBe('a');
    expect(wrapper.findAll('[data-turn-images]')).toHaveLength(1);
    look.pictureSide = 'under';
  });

  it('keeps asked replies after the reply that is written before them', async () => {
    const child = mountTurn([asked], { text: 'New reply', beforeAsked: true });
    await flushPromises();
    await vi.waitFor(() => expect(child.text()).toContain('New reply'));
    expect(child.text().indexOf('New reply')).toBeLessThan(child.text().indexOf('Old words'));
  });
});

describe('Vendor ChatMessage prop contract and stable parts', () => {
  it('keeps required id/role presentation-only on TurnMessage and binds real row anchors', async () => {
    const row = makeRow({
      id: 'row-vendor',
      position: 1,
      author: 'Aria',
      role: 'user',
      text: 'Initial text',
    });
    const { child, props } = mountInAppReactive(TurnMessage, { row });
    await flushPromises();
    const vendor = child.findComponent(UChatMessage) as unknown as {
      props: () => Record<string, unknown>;
    };
    expect(vendor.props().id).toBe('row-vendor');
    expect(vendor.props().role).toBe('user');
    expect(vendor.props().parts).toBe(EMPTY_MESSAGE_PARTS);
    const article = child.find('article');
    expect(article.attributes('id')).toBeUndefined();
    expect(article.attributes('role')).toBeUndefined();
    expect(article.attributes('data-row-id')).toBe('row-vendor');
    expect(article.attributes('aria-label')).toBe('Message from Aria');
    expect(article.attributes('data-role')).toBe('user');

    props.row = makeRow({
      id: 'row-vendor',
      position: 1,
      author: 'Aria',
      role: 'user',
      text: 'Updated text',
    });
    await flushPromises();
    const updated = child.findComponent(UChatMessage) as unknown as {
      props: () => Record<string, unknown>;
    };
    expect(updated.props().parts).toBe(EMPTY_MESSAGE_PARTS);
    expect(updated.props().id).toBe('row-vendor');
    expect(child.find('article').text()).toContain('Updated text');
  });

  it('shares the module-level empty parts array with LiveStageRow and keeps stage anchors', async () => {
    const { child, props } = mountInAppReactive(LiveStageRow, {
      stage: makeStage({
        id: 'stage-vendor',
        state: 'streaming',
        text: 'Live text',
        role: 'user',
      }),
    });
    await flushPromises();
    const vendor = child.findComponent(UChatMessage) as unknown as {
      props: () => Record<string, unknown>;
    };
    expect(vendor.props().id).toBe('stage-vendor');
    expect(vendor.props().role).toBe('user');
    expect(vendor.props().parts).toBe(EMPTY_MESSAGE_PARTS);
    const article = child.find('article');
    expect(article.attributes('id')).toBeUndefined();
    expect(article.attributes('role')).toBeUndefined();
    expect(article.attributes('data-stage-id')).toBe('stage-vendor');
    expect(article.attributes('aria-label')).toBe('Live stage from Aria');
    expect(article.attributes('aria-busy')).toBe('true');

    props.stage = makeStage({
      id: 'stage-vendor',
      state: 'streaming',
      text: 'Live text updated',
      role: 'user',
    });
    await flushPromises();
    const updated = child.findComponent(UChatMessage) as unknown as {
      props: () => Record<string, unknown>;
    };
    expect(updated.props().parts).toBe(EMPTY_MESSAGE_PARTS);
    expect(updated.props().id).toBe('stage-vendor');
    expect(child.find('article').text()).toContain('Live text updated');
  });
});

describe('copy feedback timers and disposal', () => {
  it('ignores a clipboard resolution after TurnMessage unmount (no late write or timer)', async () => {
    const { app, child } = mountInAppReactive(TurnMessage, {
      row: makeRow({ id: 'row-copy-late', position: 1, text: 'Late text' }),
    });
    await flushPromises();
    let resolveWrite!: () => void;
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveWrite = resolve;
        }),
    );
    const restoreClipboard = stubClipboard(writeText);
    await openMessageOverflow(child);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      menuItem('Copy message text').click();
      expect(writeText).toHaveBeenCalledWith('Late text');
      app.unmount();
      resolveWrite();
      await Promise.resolve();
      await nextTick();
      await nextTick();
      // Advance past dropdown close timers; a late store feedback timer (2s)
      // would still be pending here.
      await vi.advanceTimersByTimeAsync(1000);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
      restoreClipboard();
    }
  });

  it('resets TurnMessage copy feedback after 2s and clears the timer on unmount', async () => {
    const { app, child } = mountInAppReactive(TurnMessage, {
      row: makeRow({ id: 'row-copy-timer', position: 1 }),
    });
    await flushPromises();
    const restoreClipboard = stubClipboard(vi.fn(async () => undefined));
    await openMessageOverflow(child);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      menuItem('Copy message text').click();
      await Promise.resolve();
      await nextTick();
      await nextTick();
      expect(child.text()).toContain('Copied message text');
      expect(vi.getTimerCount()).toBeGreaterThanOrEqual(1);

      await vi.advanceTimersByTimeAsync(1999);
      await nextTick();
      expect(child.text()).toContain('Copied message text');
      await vi.advanceTimersByTimeAsync(1);
      await nextTick();
      expect(child.text()).not.toContain('Copied message text');
      expect(vi.getTimerCount()).toBe(0);

      vi.useRealTimers();
      await openMessageOverflow(child);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      menuItem('Copy message text').click();
      await Promise.resolve();
      await nextTick();
      await nextTick();
      expect(child.text()).toContain('Copied message text');
      expect(vi.getTimerCount()).toBeGreaterThanOrEqual(1);
      app.unmount();
      await vi.advanceTimersByTimeAsync(1000);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
      restoreClipboard();
    }
  });

  it('ignores a rejected clipboard write after LiveStageRow unmount', async () => {
    const { app, child } = mountInAppReactive(LiveStageRow, {
      stage: makeStage({ id: 's-copy-late', state: 'error', error: 'Boom', code: 'net' }),
    });
    await flushPromises();
    let rejectWrite!: (error: Error) => void;
    const writeText = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectWrite = reject;
        }),
    );
    const restoreClipboard = stubClipboard(writeText);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const copyButton = child
        .findAll('button')
        .find((button) => button.text().includes('Copy code'));
      expect(copyButton).toBeDefined();
      await copyButton!.trigger('click');
      expect(writeText).toHaveBeenCalledWith('net');
      app.unmount();
      rejectWrite(new Error('late failure'));
      await Promise.resolve();
      await nextTick();
      await nextTick();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
      restoreClipboard();
    }
  });
});
