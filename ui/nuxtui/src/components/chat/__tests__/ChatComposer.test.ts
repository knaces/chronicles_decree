// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import UApp from '@nuxt/ui/components/App.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import UChatPrompt from '@nuxt/ui/components/ChatPrompt.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';

const mocks = vi.hoisted(() => ({
  chat: null as any,
  settings: null as any,
  collections: null as any,
  uiState: null as any,
  draft: null as any,
  narrow: false,
  composerWidth: 0,
}));

vi.mock('@vueuse/core', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { ref } = await import('vue');
  return { ...actual, useMediaQuery: () => ref(mocks.narrow), useElementSize: () => ({ width: ref(mocks.composerWidth), height: ref(0) }) };
});

function connection(overrides: Record<string, unknown> = {}) {
  return {
    id: 'chat-1',
    name: 'Chatty',
    api_id: 'api',
    type: 'chat',
    model: 'gpt-x',
    tokenizer: '',
    context_size: 8192,
    max_concurrency: 1,
    options: {},
    provider_config: {},
    extra_headers: {},
    scroll: {},
    party: {},
    created_at: 1,
    updated_at: 2,
    revision: 1,
    ...overrides,
  };
}

vi.mock('@/stores', async () => {
  const { reactive: reactiveImpl } = await import('vue');
  const chat: any = reactiveImpl({
    activeChatId: 'c1',
    draftText: '',
    attemptRestore: null,
    error: null,
    commandError: null,
    connectionOverrideId: null,
    normalChatDefaultConnectionId: 'chat-1',
    selectedConnectionId: 'chat-1',
    connectionValidity: 'ok',
    textJobs: [],
    isGenerating: false,
    sendState: 'empty',
    composerPhase: 'idle',
    canSend: false,
    canStop: false,
    sendDisabledReason: null,
    tokenCount: null,
    tokenCounting: false,
    tokenError: null,
    setDraft: vi.fn(),
    send: vi.fn(),
    stop: vi.fn(),
    stopAndSend: vi.fn(),
    acceptRestore: vi.fn(),
    dismissRestore: vi.fn(),
    clearError: vi.fn(),
    resyncChat: vi.fn(),
    generateImage: vi.fn(),
    generateParty: vi.fn(),
    runCommand: vi.fn(),
    setConnection: vi.fn(),
  });

  const settings: any = reactiveImpl({
    loaded: true,
    loading: false,
    error: null,
    apis: [],
    connections: [connection()],
    chatConnections: [connection()],
    connectionById: vi.fn((id: string) =>
      settings.connections.find((item: any) => item.id === id),
    ),
    defaultConnectionForRole: vi.fn(() => ''),
    ensureLoaded: vi.fn(async () => undefined),
    refresh: vi.fn(async () => undefined),
    clearError: vi.fn(),
  });

  const collections: any = reactiveImpl({
    quickReplies: [],
    loaded: { universes: false, promptbook: false, lorebooks: false, quickReplies: false },
    loading: { universes: false, promptbook: false, lorebooks: false, quickReplies: false },
    errors: { universes: null, promptbook: null, lorebooks: null, quickReplies: null },
    ensureLoaded: vi.fn(async () => undefined),
    refresh: vi.fn(async () => undefined),
    loadUniverse: vi.fn(async () => null),
    clearError: vi.fn(),
  });

  const uiState: any = reactiveImpl({
    prefs: {
      confirmStop: true,
      quickReplySend: 'send',
      appearance: { backgrounds: false },
      connectionOrder: [],
      quickListHidden: [],
      connectionCacheGroups: true,
    },
    setPref: vi.fn(),
  });

  mocks.chat = chat;
  mocks.settings = settings;
  mocks.collections = collections;
  mocks.uiState = uiState;
  const draft = reactive({
    writing: false,
    error: '',
    other: null,
    blockedReason: null,
    start: vi.fn(),
    stop: vi.fn(),
    swap: vi.fn(),
    dropOther: vi.fn(),
    clearError: vi.fn(),
  });
  mocks.draft = draft;
  return {
    apiDisplayName: () => '',
    chatSettingValue: () => undefined,
    useChatStore: () => chat,
    useLibraryStore: () => ({ pictureAvatars: vi.fn(async () => []) }),
    useAvatarsStore: () => ({ urlFor: () => '' }),
    useSettingsStore: () => settings,
    useCollectionsStore: () => collections,
    useUiStateStore: () => uiState,
    useMessageDraftStore: () => draft,
    useAutoReadStore: () => ({}),
    useMusicStore: () => ({ mode: 'off', open: false, status: 'silent', current: null }),
    useSpeechStore: () => ({ current: null, available: false, play: vi.fn(), resume: vi.fn(), stop: vi.fn() }),
  };
});

import { useToast } from '@nuxt/ui/composables/useToast';
import { toastText } from '@/composables/__tests__/toast-text';
import ChatComposer from '../ChatComposer.vue';
import ChatComposerSkeleton from '../ChatComposerSkeleton.vue';
import { buildSlashItems, type SlashQuickReply } from '../commands';

enableAutoUnmount(afterEach);

/** Stands in for the browser's recognition; the test says what it understood. */
class FakeRecognition {
  static last: FakeRecognition;
  lang = '';
  continuous = false;
  onresult?: (event: unknown) => void;
  onerror?: (event: { error: string }) => void;
  onend?: () => void;
  start = vi.fn();
  stop = vi.fn(() => this.onend?.());
  abort = vi.fn();
  constructor() {
    FakeRecognition.last = this;
  }
  hear(...phrases: Array<[string, boolean]>): void {
    const results = phrases.map(([transcript, isFinal]) => ({ isFinal, 0: { transcript } }));
    this.onresult?.({ resultIndex: 0, results });
  }
}

function resetMocks(): void {
  Object.assign(mocks.chat, {
    activeChatId: 'c1',
    draftText: '',
    attemptRestore: null,
    error: null,
    commandError: null,
    connectionOverrideId: null,
    normalChatDefaultConnectionId: 'chat-1',
    selectedConnectionId: 'chat-1',
    connectionValidity: 'ok',
    textJobs: [],
    isGenerating: false,
    sendState: 'empty',
    composerPhase: 'idle',
    canSend: false,
    canStop: false,
    sendDisabledReason: null,
    tokenCount: null,
    tokenCounting: false,
    tokenError: null,
  });
  mocks.chat.setDraft.mockReset();
  mocks.chat.setDraft.mockImplementation((text: string) => {
    mocks.chat.draftText = text;
  });
  mocks.chat.send.mockReset();
  mocks.chat.send.mockResolvedValue({ ok: true });
  mocks.chat.stop.mockReset();
  mocks.chat.stop.mockResolvedValue({ ok: true });
  mocks.chat.stopAndSend.mockReset();
  mocks.chat.stopAndSend.mockResolvedValue({ ok: true });
  mocks.chat.acceptRestore.mockReset();
  mocks.chat.acceptRestore.mockImplementation(() => {
    const restore = mocks.chat.attemptRestore;
    mocks.chat.attemptRestore = null;
    if (restore) mocks.chat.draftText = restore.text;
  });
  mocks.chat.dismissRestore.mockReset();
  mocks.chat.dismissRestore.mockImplementation(() => {
    mocks.chat.attemptRestore = null;
  });
  mocks.chat.clearError.mockReset();
  mocks.chat.clearError.mockImplementation(() => {
    mocks.chat.error = null;
  });
  mocks.chat.resyncChat.mockReset();
  mocks.chat.resyncChat.mockResolvedValue(null);
  mocks.chat.generateImage.mockReset();
  mocks.chat.generateImage.mockResolvedValue({ ok: true });
  mocks.chat.generateParty.mockReset();
  mocks.chat.generateParty.mockResolvedValue({ ok: true });
  mocks.chat.runCommand.mockReset();
  mocks.chat.runCommand.mockResolvedValue({ kind: 'toast', message: 'done' });
  mocks.chat.setConnection.mockReset();
  mocks.chat.setConnection.mockResolvedValue(true);

  mocks.settings.loaded = true;
  mocks.settings.loading = false;
  mocks.settings.error = null;
  mocks.settings.connections = [connection()];
  mocks.settings.chatConnections = [connection()];
  mocks.settings.ensureLoaded.mockClear();

  mocks.collections.quickReplies = [];
  mocks.collections.ensureLoaded.mockClear();

  mocks.uiState.prefs.confirmStop = true;
  mocks.uiState.prefs.quickReplySend = 'send';
  mocks.uiState.setPref.mockReset();
  mocks.uiState.setPref.mockImplementation(async (key: string, value: unknown) => {
    (mocks.uiState.prefs as Record<string, unknown>)[key] = value;
    return true;
  });
  mocks.narrow = false;
  mocks.composerWidth = 0;
}

function mountComposer(props: Record<string, unknown> = {}) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { render: () => h('div') } },
      { path: '/chat/:id', component: { render: () => h('div') } },
      { path: '/connections/:tab?', component: { render: () => h('div') } },
      { path: '/library/:kind?/:id?', component: { render: () => h('div') } },
    ],
  });
  const app = mount(UApp, {
    props: { toaster: null },
    global: { plugins: [router] },
    slots: { default: () => h(ChatComposer, props) },
    attachTo: document.body,
  });
  return { app, router, composer: app.findComponent(ChatComposer) };
}

async function settle(rounds = 2): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await nextTick();
  }
  await flushPromises();
  for (let i = 0; i < rounds; i++) {
    await nextTick();
  }
}

function query<T extends Element = HTMLElement>(selector: string): T | null {
  return document.body.querySelector<T>(selector);
}

function primaryButton(): HTMLButtonElement {
  const button = query<HTMLButtonElement>('[data-composer-primary]');
  if (!button) throw new Error('composer primary button missing');
  return button;
}

function plainStopButton(): HTMLButtonElement | null {
  return query<HTMLButtonElement>('[data-composer-stop]');
}

function mountSkeleton() {
  const app = mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(ChatComposerSkeleton) },
    attachTo: document.body,
  });
  return { app, skeleton: app.find('[data-chat-loading-composer]') };
}

function textarea(): HTMLTextAreaElement {
  const el = query<HTMLTextAreaElement>('textarea[data-composer-textarea]');
  if (!el) throw new Error('composer textarea missing');
  return el;
}

async function typeDraft(value: string, caretAt = value.length): Promise<void> {
  const ta = textarea();
  ta.value = value;
  ta.setSelectionRange(caretAt, caretAt);
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
}

function pressKey(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  textarea().dispatchEvent(event);
  return event;
}

function setTextareaSelection(start: number, end = start): void {
  const ta = textarea();
  ta.setSelectionRange(start, end);
  ta.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowLeft', bubbles: true }));
}

const nodReply: SlashQuickReply = {
  id: 'qr1',
  name: 'Nod',
  shortcut: 'nod',
  text: 'You nod slowly.',
  category: 'actions',
  position: 0,
};

beforeEach(() => {
  resetMocks();
});

describe('ChatComposer send states', () => {
  it('disables Send while empty, enables with text, and sends on click/Enter', async () => {
    const { app } = mountComposer();
    await settle();

    expect(primaryButton().textContent).toContain('Send');
    expect(primaryButton().disabled).toBe(true);

    mocks.chat.draftText = 'Hello there';
    mocks.chat.sendState = 'text';
    mocks.chat.canSend = true;
    await settle();
    expect(primaryButton().disabled).toBe(false);

    primaryButton().click();
    await settle();
    expect(mocks.chat.send).toHaveBeenCalledTimes(1);

    mocks.chat.send.mockClear();
    const event = pressKey('Enter');
    await settle();
    expect(event.defaultPrevented).toBe(true);
    expect(mocks.chat.send).toHaveBeenCalledTimes(1);
    expect(app.text()).toContain('Enter sends, Shift+Enter adds a line, Ctrl+Enter forces send');
  });

  it('shows Stop while running empty and never sends or stops on plain Enter', async () => {
    mocks.chat.isGenerating = true;
    mocks.chat.sendState = 'running';
    mocks.chat.canStop = true;
    mocks.chat.composerPhase = 'running';
    const { app } = mountComposer();
    await settle();

    expect(primaryButton().textContent).toContain('Stop');
    expect(primaryButton().disabled).toBe(false);
    // The primary is the only Stop here; the plain Stop joins it with a draft.
    expect(plainStopButton()).toBeNull();

    const enter = pressKey('Enter');
    await settle();
    expect(enter.defaultPrevented).toBe(false);
    expect(mocks.chat.send).not.toHaveBeenCalled();
    expect(mocks.chat.stopAndSend).not.toHaveBeenCalled();
    expect(mocks.chat.stop).not.toHaveBeenCalled();

    const ctrlEnter = pressKey('Enter', { ctrlKey: true });
    await settle();
    expect(ctrlEnter.defaultPrevented).toBe(true);
    expect(mocks.chat.stopAndSend).not.toHaveBeenCalled();
    expect(mocks.chat.send).not.toHaveBeenCalled();
    expect(app.find('[aria-label="Message composer"]').exists()).toBe(true);

    // The primary Stop button is the only active stop control while running
    // with an empty draft; clicking it must request cancellation.
    primaryButton().click();
    await settle();
    expect(mocks.chat.stop).toHaveBeenCalledTimes(1);
  });

  it('shows Stop & Send plus plain Stop while running with text; confirm preference gates stopAndSend', async () => {
    mocks.chat.isGenerating = true;
    mocks.chat.sendState = 'running_with_text';
    mocks.chat.canStop = true;
    mocks.chat.composerPhase = 'running';
    mocks.chat.draftText = 'Follow up';
    const { app } = mountComposer();
    await settle();

    expect(primaryButton().textContent).toContain('Stop & Send');
    const plainStop = query<HTMLButtonElement>('[data-composer-stop]');
    expect(plainStop).not.toBeNull();
    expect(plainStop?.textContent).toContain('Stop');
    expect(plainStop?.disabled).toBe(false);

    primaryButton().click();
    await settle();
    expect(mocks.chat.stopAndSend).not.toHaveBeenCalled();
    const dialog = query('[role="dialog"]');
    expect(dialog?.textContent).toContain(
      'Stop the current generation and send this message once it settles? The draft stays until the send is accepted.',
    );
    query<HTMLButtonElement>('[data-confirm-dialog-confirm]')?.click();
    await settle();
    expect(mocks.chat.stopAndSend).toHaveBeenCalledTimes(1);

    mocks.chat.stopAndSend.mockClear();
    const ctrlEnter = pressKey('Enter', { ctrlKey: true });
    await settle();
    expect(ctrlEnter.defaultPrevented).toBe(true);
    expect(mocks.chat.stopAndSend).toHaveBeenCalledTimes(1);

    plainStop?.click();
    await settle();
    expect(mocks.chat.stop).toHaveBeenCalledTimes(1);
    expect(app.text()).toContain('Generation in progress. Enter adds a new line');
  });

  it('runs a command typed during a reply, and never sends it as a message', async () => {
    Object.assign(mocks.chat, {
      isGenerating: true, sendState: 'running_with_text', canSend: false, canStop: true,
      composerPhase: 'running', draftText: '/music none',
    });
    mountComposer();
    await settle();
    expect(primaryButton().textContent).not.toContain('Stop');
    expect(primaryButton().disabled).toBe(false);
    pressKey('Enter', { ctrlKey: true });
    await settle();
    expect(mocks.chat.runCommand).toHaveBeenLastCalledWith('/music none');
    mocks.chat.draftText = '/music calm';
    await settle();
    primaryButton().click();
    await settle();
    expect(mocks.chat.runCommand).toHaveBeenLastCalledWith('/music calm');
    expect(mocks.chat.stopAndSend).not.toHaveBeenCalled();
    expect(mocks.chat.stop).not.toHaveBeenCalled();
  });

  it('calls stopAndSend directly when confirmStop is off', async () => {
    mocks.uiState.prefs.confirmStop = false;
    mocks.chat.isGenerating = true;
    mocks.chat.sendState = 'running_with_text';
    mocks.chat.canStop = true;
    mocks.chat.composerPhase = 'running';
    mocks.chat.draftText = 'Follow up';
    mountComposer();
    await settle();

    primaryButton().click();
    await settle();
    expect(mocks.chat.stopAndSend).toHaveBeenCalledTimes(1);
    expect(query('[role="dialog"]')).toBeNull();
  });

  it('handles queued and offline states with reasons, Send disabled + Stop allowed, and draft intact', async () => {
    mocks.chat.isGenerating = true;
    mocks.chat.sendState = 'queued';
    mocks.chat.canStop = true;
    mocks.chat.sendDisabledReason = 'Message queued. You can stop it while waiting.';
    mocks.chat.composerPhase = 'sending';
    mocks.chat.draftText = 'queued text';
    mountComposer();
    await settle();

    expect(query('[data-composer-status]')?.textContent).toContain('Message queued');
    expect(primaryButton().textContent).toContain('Send');
    expect(primaryButton().disabled).toBe(true);
    const queuedStop = plainStopButton()!;
    expect(queuedStop.textContent).toContain('Stop');
    expect(queuedStop.disabled).toBe(false);
    queuedStop.click();
    await settle();
    expect(mocks.chat.stop).toHaveBeenCalledTimes(1);

    mocks.chat.stop.mockClear();
    mocks.chat.sendState = 'offline';
    mocks.chat.canStop = true;
    mocks.chat.isGenerating = true;
    mocks.chat.sendDisabledReason = 'You are offline. Sending is disabled until the connection returns.';
    await settle();
    expect(query('[data-composer-status]')?.textContent).toContain('You are offline');
    expect(primaryButton().textContent).toContain('Send');
    expect(primaryButton().disabled).toBe(true);
    const offlineStop = plainStopButton()!;
    expect(offlineStop.disabled).toBe(false);
    offlineStop.click();
    await settle();
    expect(mocks.chat.stop).toHaveBeenCalledTimes(1);
    expect(textarea().value).toBe('queued text');

    mocks.chat.isGenerating = false;
    mocks.chat.canStop = false;
    await settle();
    expect(primaryButton().textContent).toContain('Send');
    expect(primaryButton().disabled).toBe(true);
    expect(plainStopButton()).toBeNull();
    expect(query('[data-composer-status]')?.textContent).toContain('You are offline');
    expect(textarea().value).toBe('queued text');
  });

  it('ignores Enter during IME composition and sends after composition ends', async () => {
    mocks.chat.draftText = 'Hello';
    mocks.chat.sendState = 'text';
    mocks.chat.canSend = true;
    mountComposer();
    await settle();

    const ta = textarea();
    ta.dispatchEvent(new Event('compositionstart', { bubbles: true }));
    const during = pressKey('Enter', { isComposing: true });
    await settle();
    expect(during.defaultPrevented).toBe(false);
    expect(mocks.chat.send).not.toHaveBeenCalled();

    ta.dispatchEvent(new Event('compositionend', { bubbles: true }));
    pressKey('Enter');
    await settle();
    expect(mocks.chat.send).toHaveBeenCalledTimes(1);
  });

  it('ignores already-prevented and legacy keyCode 229 composition Enter events', async () => {
    mocks.chat.draftText = 'Hello';
    mocks.chat.sendState = 'text';
    mocks.chat.canSend = true;
    mountComposer();
    await settle();

    const prevented = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    prevented.preventDefault();
    textarea().dispatchEvent(prevented);
    await settle();
    expect(mocks.chat.send).not.toHaveBeenCalled();

    const legacyIme = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(legacyIme, 'keyCode', { value: 229 });
    textarea().dispatchEvent(legacyIme);
    await settle();
    expect(legacyIme.defaultPrevented).toBe(false);
    expect(mocks.chat.send).not.toHaveBeenCalled();

    const enter = pressKey('Enter');
    await settle();
    expect(enter.defaultPrevented).toBe(true);
    expect(mocks.chat.send).toHaveBeenCalledTimes(1);
  });

  it('keeps Shift+Enter native and applies platform-aware Mod+Enter force send', async () => {
    mocks.chat.draftText = 'Hello';
    mocks.chat.sendState = 'text';
    mocks.chat.canSend = true;
    mountComposer();
    await settle();

    const shiftEnter = pressKey('Enter', { shiftKey: true });
    await settle();
    expect(shiftEnter.defaultPrevented).toBe(false);
    expect(mocks.chat.send).not.toHaveBeenCalled();

    // Non-mac Mod is Ctrl only; Meta stays inert.
    const metaEnter = pressKey('Enter', { metaKey: true });
    await settle();
    expect(metaEnter.defaultPrevented).toBe(false);
    expect(mocks.chat.send).not.toHaveBeenCalled();

    const ctrlEnter = pressKey('Enter', { ctrlKey: true });
    await settle();
    expect(ctrlEnter.defaultPrevented).toBe(true);
    expect(mocks.chat.send).toHaveBeenCalledTimes(1);
  });

  it('treats Mod+Enter as Meta+Enter on macOS', async () => {
    const original = Object.getOwnPropertyDescriptor(window.navigator, 'platform');
    Object.defineProperty(window.navigator, 'platform', {
      value: 'MacIntel',
      configurable: true,
    });
    try {
      mocks.chat.draftText = 'Hello';
      mocks.chat.sendState = 'text';
      mocks.chat.canSend = true;
      const { app } = mountComposer();
      await settle();

      expect(app.text()).toContain('Cmd+Enter forces send');

      const ctrlEnter = pressKey('Enter', { ctrlKey: true });
      await settle();
      expect(ctrlEnter.defaultPrevented).toBe(false);
      expect(mocks.chat.send).not.toHaveBeenCalled();

      const metaEnter = pressKey('Enter', { metaKey: true });
      await settle();
      expect(metaEnter.defaultPrevented).toBe(true);
      expect(mocks.chat.send).toHaveBeenCalledTimes(1);
    } finally {
      if (original) Object.defineProperty(window.navigator, 'platform', original);
      else Reflect.deleteProperty(window.navigator, 'platform');
    }
  });

  it('disables Stop & Send and no-ops forceSend while stopping or stop_and_send_pending', async () => {
    mocks.uiState.prefs.confirmStop = false;
    mocks.chat.isGenerating = true;
    mocks.chat.sendState = 'running_with_text';
    mocks.chat.canStop = true;
    mocks.chat.draftText = 'Follow up';
    mocks.chat.composerPhase = 'stopping';
    mountComposer();
    await settle();

    expect(primaryButton().textContent).toContain('Stopping...');
    expect(primaryButton().disabled).toBe(true);
    expect(plainStopButton()).toBeNull();
    primaryButton().click();
    await settle();
    expect(mocks.chat.stopAndSend).not.toHaveBeenCalled();

    const ctrlStopping = pressKey('Enter', { ctrlKey: true });
    await settle();
    expect(ctrlStopping.defaultPrevented).toBe(true);
    expect(mocks.chat.stopAndSend).not.toHaveBeenCalled();
    expect(mocks.chat.send).not.toHaveBeenCalled();

    mocks.chat.composerPhase = 'stop_and_send_pending';
    await settle();
    expect(primaryButton().textContent).toContain('Queued...');
    expect(primaryButton().disabled).toBe(true);
    expect(plainStopButton()).toBeNull();
    primaryButton().click();
    await settle();
    const ctrlQueued = pressKey('Enter', { ctrlKey: true });
    await settle();
    expect(ctrlQueued.defaultPrevented).toBe(true);
    expect(mocks.chat.stopAndSend).not.toHaveBeenCalled();
    expect(mocks.chat.send).not.toHaveBeenCalled();
  });

  it('does not send or stop on forceSend while queued, and prevents duplicate cancel clicks', async () => {
    mocks.uiState.prefs.confirmStop = false;
    mocks.chat.isGenerating = true;
    mocks.chat.sendState = 'queued';
    mocks.chat.canStop = true;
    mocks.chat.composerPhase = 'sending';
    mocks.chat.draftText = 'queued text';
    mountComposer();
    await settle();

    const ctrlQueued = pressKey('Enter', { ctrlKey: true });
    await settle();
    expect(ctrlQueued.defaultPrevented).toBe(true);
    expect(mocks.chat.stopAndSend).not.toHaveBeenCalled();
    expect(mocks.chat.send).not.toHaveBeenCalled();
    expect(mocks.chat.stop).not.toHaveBeenCalled();

    // Duplicate plain Stop clicks while the first cancel request is in flight.
    let resolveStop!: (value: { ok: boolean }) => void;
    mocks.chat.stop.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveStop = resolve;
      }),
    );
    mocks.chat.sendState = 'running_with_text';
    mocks.chat.composerPhase = 'running';
    await settle();
    const plainStop = query<HTMLButtonElement>('[data-composer-stop]');
    expect(plainStop).not.toBeNull();
    plainStop!.click();
    plainStop!.click();
    await settle();
    expect(mocks.chat.stop).toHaveBeenCalledTimes(1);
    resolveStop({ ok: true });
    await settle();
  });

  it('shows and dismisses only composer-local errors without rendering or clearing chat.error', async () => {
    mocks.chat.error = {
      message: 'Shared store error',
      code: 'internal',
      requestId: 'req-store',
    };
    mocks.chat.draftText = 'Hello';
    mocks.chat.sendState = 'text';
    mocks.chat.canSend = true;
    mocks.chat.send.mockResolvedValueOnce({
      ok: false,
      reason: 'Send failed locally',
      error: {
        message: 'Send failed locally',
        code: 'validation',
        requestId: 'req-local',
      },
    });
    mountComposer();
    await settle();

    expect(query('[data-composer-error]')).toBeNull();

    primaryButton().click();
    await settle();
    const alert = query('[data-composer-error]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain('Send failed locally');
    expect(alert?.textContent).toContain('Request ID: req-local');
    expect(alert?.textContent).not.toContain('Shared store error');

    query<HTMLButtonElement>('[data-composer-error-dismiss]')?.click();
    await settle();
    expect(query('[data-composer-error]')).toBeNull();
    expect(mocks.chat.clearError).not.toHaveBeenCalled();
    expect(mocks.chat.error).not.toBeNull();

    // Escape dismisses local error/info only, never the shared store error.
    mocks.chat.send.mockResolvedValueOnce({
      ok: false,
      reason: 'Second failure',
      error: { message: 'Second failure', code: 'validation' },
    });
    primaryButton().click();
    await settle();
    expect(query('[data-composer-error]')?.textContent).toContain('Second failure');
    pressKey('Escape');
    await settle();
    expect(query('[data-composer-error]')).toBeNull();
    expect(mocks.chat.clearError).not.toHaveBeenCalled();
  });
});

describe('ChatComposer connection guidance', () => {
  it('warns with the right link for missing/default and invalid override and blocks send inline', async () => {
    mocks.chat.normalChatDefaultConnectionId = null;
    mocks.chat.connectionValidity = 'missing';
    mocks.chat.sendState = 'no_connection';
    mocks.chat.sendDisabledReason = 'No connection selected. Pick a chat connection in chat settings.';
    mocks.chat.draftText = 'Hello';
    const { app } = mountComposer();
    await settle();

    expect(app.text()).toContain('No normal chat connection is configured.');
    const defaultsLink = app.find('a[href="/connections/defaults"]');
    expect(defaultsLink.exists()).toBe(true);
    expect(defaultsLink.text()).toContain('Configure Normal chat role');
    expect(primaryButton().disabled).toBe(true);

    mocks.chat.connectionOverrideId = 'gone';
    mocks.chat.connectionValidity = 'invalid';
    await settle();
    expect(app.text()).toContain('no longer exists');
    const listLink = app.find('a[href="/connections/connections"]');
    expect(listLink.exists()).toBe(true);
    expect(listLink.text()).toContain('Configure connections');

    // Stop & Send precheck blocks inline with the human message.
    mocks.chat.normalChatDefaultConnectionId = null;
    mocks.chat.connectionOverrideId = null;
    mocks.chat.connectionValidity = 'missing';
    mocks.chat.isGenerating = true;
    mocks.chat.sendState = 'running_with_text';
    mocks.chat.canStop = true;
    mocks.chat.composerPhase = 'running';
    await settle();
    expect(primaryButton().textContent).toContain('Stop & Send');
    primaryButton().click();
    await settle();
    expect(mocks.chat.stopAndSend).not.toHaveBeenCalled();
    expect(query('[data-composer-error]')?.textContent).toContain(
      'No valid chat connection is selected. Pick a connection or configure the Normal chat role.',
    );
    expect(query('[data-confirm-dialog-confirm]')).toBeNull();
  });
});

describe('ChatComposer slash + quick reply palette', () => {
  it.each([
    ['/party', 'generateParty', { ok: true }],
    ['/image mountain', 'generateImage', { ok: true }],
    ['/db list', 'runCommand', { kind: 'error', message: 'refused' }],
  ] as const)('ignores late %s after changing chats', async (text, method, result) => {
    mountComposer();
    let finish!: (value: unknown) => void;
    mocks.chat[method].mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    Object.assign(mocks.chat, { draftText: text, canSend: true, sendState: 'text' });
    await settle();
    primaryButton().click();
    await settle();
    expect(mocks.chat[method]).toHaveBeenCalled();
    mocks.chat.activeChatId = 'c2';
    await settle();
    finish(result);
    await settle();
    expect(mocks.chat.draftText).toBe(text);
    expect(query('[data-composer-info]')).toBeNull();
    expect(document.body.textContent).not.toContain('refused');
  });
  it.each([
    ['/party', 'generateParty', { ok: false, reason: 'no room' }],
    ['/image mountain', 'generateImage', { ok: false, reason: 'no room' }],
    ['/db list', 'runCommand', { kind: 'error', message: 'no room' }],
  ] as const)('tells that %s was refused after changing chats, and in which chat', async (text, method, result) => {
    mountComposer();
    let finish!: (value: unknown) => void;
    mocks.chat[method].mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    Object.assign(mocks.chat, { chat: { name: 'The Long Archive' }, draftText: text, canSend: true, sendState: 'text' });
    await settle();
    primaryButton().click();
    await settle();
    mocks.chat.activeChatId = 'c2';
    mocks.chat.chat = { name: 'Docking Bay' };
    await settle();
    finish(result);
    await settle();
    expect(mocks.chat.draftText).toBe(text);
    expect(toastText()).toContain('The Long Archive: no room');
  });
  it('uses the same buildSlashItems source for the caret menu and commands trigger and inserts commands', async () => {
    mocks.collections.quickReplies = [nodReply];
    mocks.chat.sendState = 'text';
    mocks.chat.canSend = true;
    mountComposer();
    await settle();

    const expectedLabels = buildSlashItems('', [nodReply]).map((item) => item.label);

    await typeDraft('/', 1);
    await settle(4);
    const caretMenu = query('#composer-slash-menu');
    expect(caretMenu).not.toBeNull();
    const caretButtons = Array.from(caretMenu!.querySelectorAll('button'));
    expect(caretButtons).toHaveLength(expectedLabels.length);
    expectedLabels.forEach((label, index) => {
      expect(caretButtons[index]?.textContent).toContain(label);
    });

    await typeDraft('', 0);
    await settle(4);
    expect(query('#composer-slash-menu')).toBeNull();

    query<HTMLButtonElement>('[data-composer-commands]')?.click();
    await settle(4);
    const palette = query('#composer-commands-palette');
    expect(palette).not.toBeNull();
    const paletteButtons = Array.from(palette!.querySelectorAll('button'));
    expect(paletteButtons).toHaveLength(expectedLabels.length);
    expectedLabels.forEach((label, index) => {
      expect(paletteButtons[index]?.textContent).toContain(label);
    });

    query<HTMLButtonElement>('[data-composer-commands]')?.click();
    await settle(2);

    // Caret menu Enter selects the active command into the draft.
    mocks.chat.setDraft.mockClear();
    await typeDraft('/im', 3);
    await settle(4);
    const enter = pressKey('Enter');
    await settle();
    expect(enter.defaultPrevented).toBe(true);
    expect(mocks.chat.setDraft).toHaveBeenCalledWith('/image ');
    expect(mocks.chat.draftText).toBe('/image ');
  });

  it('quick reply chips send or insert according to the preference', async () => {
    mocks.collections.quickReplies = [nodReply];
    mocks.chat.sendState = 'text';
    mocks.chat.canSend = true;
    const { app } = mountComposer();
    await settle();

    const chip = query<HTMLButtonElement>('[data-quick-reply="qr1"]');
    expect(chip).not.toBeNull();
    expect(chip?.getAttribute('aria-label')).toBe('Quick reply Nod (/nod)');
    expect(chip?.textContent).toContain('Nod');
    const tooltipTexts = () =>
      app.findAllComponents(UTooltip).map((wrapper) => String(wrapper.props('text')));
    expect(tooltipTexts().some((text) => text === 'Sends (/nod): You nod slowly.')).toBe(true);

    chip!.click();
    await settle();
    expect(mocks.chat.send).toHaveBeenCalledWith('You nod slowly.');
    expect(mocks.chat.send).toHaveBeenCalledTimes(1);

    mocks.chat.draftText = 'Hello';
    mocks.uiState.prefs.quickReplySend = 'insert';
    await settle();
    setTextareaSelection(5);
    chip!.click();
    await settle();
    expect(mocks.chat.send).toHaveBeenCalledTimes(1);
    expect(mocks.chat.draftText).toBe('Hello You nod slowly.');
    expect(tooltipTexts().some((text) => text === 'Adds (/nod): You nod slowly.')).toBe(true);
  });

  it('sends a quick reply after what is typed, but keeps commands apart', async () => {
    mocks.collections.quickReplies = [nodReply, { ...nodReply, id: 'qr2', name: 'Dice', shortcut: '', text: '/roll 1d6' }];
    mocks.chat.sendState = 'text';
    mocks.chat.canSend = true;
    mocks.chat.draftText = 'I open the door. ';
    mountComposer();
    await settle();

    query<HTMLButtonElement>('[data-quick-reply="qr2"]')!.click();
    await settle();
    expect(mocks.chat.send).toHaveBeenLastCalledWith('/roll 1d6');
    expect(mocks.chat.draftText).toBe('I open the door. ');

    query<HTMLButtonElement>('[data-quick-reply="qr1"]')!.click();
    await settle();
    expect(mocks.chat.setDraft).toHaveBeenCalledWith('I open the door. You nod slowly.');
    expect(mocks.chat.send).toHaveBeenCalledTimes(2);

    mocks.chat.draftText = '/image a lantern';
    query<HTMLButtonElement>('[data-quick-reply="qr1"]')!.click();
    await settle();
    expect(mocks.chat.send).toHaveBeenLastCalledWith('You nod slowly.');
  });

  it('offers a quick reply only in chats of its style', async () => {
    mocks.collections.quickReplies = [
      nodReply,
      { ...nodReply, id: 'story', scope: ['narrative'] },
      { ...nodReply, id: 'party', scope: ['free-form'] },
    ];
    mountComposer();
    await settle();
    expect(query('[data-quick-reply="qr1"]')).not.toBeNull();
    expect(query('[data-quick-reply="story"]')).not.toBeNull();
    expect(query('[data-quick-reply="party"]')).toBeNull();
  });

  it('slash quick-reply selection sends or inserts according to the preference', async () => {
    mocks.collections.quickReplies = [nodReply];
    mocks.chat.sendState = 'text';
    mocks.chat.canSend = true;
    mountComposer();
    await settle();

    mocks.uiState.prefs.quickReplySend = 'send';
    await typeDraft('/no', 3);
    await settle(4);
    pressKey('Enter');
    await settle();
    expect(mocks.chat.send).toHaveBeenCalledTimes(1);
    expect(mocks.chat.send).toHaveBeenCalledWith('You nod slowly.');

    mocks.chat.send.mockClear();
    mocks.chat.setDraft.mockClear();
    mocks.uiState.prefs.quickReplySend = 'insert';
    mocks.chat.draftText = 'Prefix ';
    await typeDraft('/no', 3);
    await settle(4);
    // Re-type the slash token after the prefix so the context is at the end.
    await typeDraft('Prefix /no', 10);
    await settle(4);
    pressKey('Enter');
    await settle();
    expect(mocks.chat.send).not.toHaveBeenCalled();
    expect(mocks.chat.draftText).toBe('Prefix You nod slowly.');
  });

  it('ignores modified and IME slash-menu keys while preserving exact navigation and Tab selection', async () => {
    mocks.collections.quickReplies = [nodReply];
    mocks.chat.sendState = 'text';
    mocks.chat.canSend = true;
    mountComposer();
    await settle();

    await typeDraft('/', 1);
    await settle(4);
    const menu = query('#composer-slash-menu');
    expect(menu).not.toBeNull();
    const activeBefore = menu!.getAttribute('data-slash-menu-active');
    mocks.chat.setDraft.mockClear();

    for (const init of [
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
      { shiftKey: true },
    ]) {
      const arrow = pressKey('ArrowDown', init);
      await settle();
      expect(arrow.defaultPrevented).toBe(false);
    }
    expect(query('#composer-slash-menu')?.getAttribute('data-slash-menu-active')).toBe(activeBefore);

    const imeArrow = pressKey('ArrowDown', { isComposing: true });
    await settle();
    expect(imeArrow.defaultPrevented).toBe(false);

    const legacyTag = new KeyboardEvent('keydown', {
      key: 'Tab',
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(legacyTag, 'keyCode', { value: 229 });
    textarea().dispatchEvent(legacyTag);
    await settle();
    expect(legacyTag.defaultPrevented).toBe(false);

    const ctrlTab = pressKey('Tab', { ctrlKey: true });
    await settle();
    expect(ctrlTab.defaultPrevented).toBe(false);

    const altEnter = pressKey('Enter', { altKey: true });
    await settle();
    expect(altEnter.defaultPrevented).toBe(false);

    const shiftEnter = pressKey('Enter', { shiftKey: true });
    await settle();
    expect(shiftEnter.defaultPrevented).toBe(false);
    expect(mocks.chat.setDraft).not.toHaveBeenCalled();
    expect(query('#composer-slash-menu')?.getAttribute('data-slash-menu-active')).toBe(activeBefore);

    const down = pressKey('ArrowDown');
    await settle();
    expect(down.defaultPrevented).toBe(true);
    expect(query('#composer-slash-menu')?.getAttribute('data-slash-menu-active')).not.toBe(activeBefore);

    const enter = pressKey('Enter');
    await settle();
    expect(enter.defaultPrevented).toBe(true);
    expect(mocks.chat.setDraft).toHaveBeenCalled();

    await typeDraft('/im', 3);
    await settle(4);
    mocks.chat.setDraft.mockClear();
    const tab = pressKey('Tab');
    await settle();
    expect(tab.defaultPrevented).toBe(true);
    expect(mocks.chat.setDraft).toHaveBeenCalledWith('/image ');

    // Escape modifiers stay native; exact Escape dismisses the caret menu.
    await typeDraft('/', 1);
    await settle(4);
    const ctrlEscape = pressKey('Escape', { ctrlKey: true });
    await settle();
    expect(ctrlEscape.defaultPrevented).toBe(false);
    expect(query('#composer-slash-menu')).not.toBeNull();
    const imeEscape = pressKey('Escape', { isComposing: true });
    await settle();
    expect(imeEscape.defaultPrevented).toBe(false);
    expect(query('#composer-slash-menu')).not.toBeNull();
    const escape = pressKey('Escape');
    await settle();
    expect(escape.defaultPrevented).toBe(true);
    expect(query('#composer-slash-menu')).toBeNull();
  });
});

describe('ChatComposer restore chip + slash submission', () => {
  it('offers Restore/Replace/Insert/Dismiss with caret-aware insertion', async () => {
    mocks.chat.draftText = '';
    mocks.chat.attemptRestore = { text: 'Unsent message' };
    mountComposer();
    await settle();

    const chip = query('[data-restore-chip]');
    expect(chip).not.toBeNull();
    expect(chip?.textContent).toContain('Unsent message');
    expect(query('[data-restore-insert]')).toBeNull();
    const replace = query<HTMLButtonElement>('[data-restore-replace]');
    expect(replace?.textContent).toContain('Restore');
    replace!.click();
    await settle();
    expect(mocks.chat.acceptRestore).toHaveBeenCalledTimes(1);
    expect(mocks.chat.draftText).toBe('Unsent message');
    expect(query('[data-restore-chip]')).toBeNull();

    mocks.chat.draftText = 'Hello';
    mocks.chat.attemptRestore = { text: 'Unsent message' };
    await settle();
    expect(query('[data-restore-replace]')?.textContent).toContain('Replace');
    const insert = query<HTMLButtonElement>('[data-restore-insert]');
    expect(insert).not.toBeNull();
    setTextareaSelection(5);
    insert!.click();
    await settle();
    expect(mocks.chat.dismissRestore).toHaveBeenCalledTimes(1);
    expect(mocks.chat.draftText).toBe('HelloUnsent message');
    expect(query('[data-restore-chip]')).toBeNull();

    mocks.chat.attemptRestore = { text: 'Another attempt' };
    await settle();
    query<HTMLButtonElement>('[data-restore-dismiss]')?.click();
    await settle();
    expect(mocks.chat.dismissRestore).toHaveBeenCalledTimes(2);
    expect(query('[data-restore-chip]')).toBeNull();
  });

  it('has a background made from the menu and keeps the typed text', async () => {
    mocks.uiState.prefs.appearance.backgrounds = true;
    mocks.chat.runCommand = vi.fn(async () => ({ kind: 'job_start', message: 'The background is being made' }));
    mountComposer();
    mocks.chat.draftText = 'half a sentence';
    await settle();
    query<HTMLButtonElement>('[data-composer-overflow]')!.click();
    await settle(4);
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
      el.textContent?.includes('New background of this scene'),
    );
    item!.click();
    await settle(4);
    expect(mocks.chat.runCommand).toHaveBeenCalledWith('/scene new');
    expect(mocks.chat.draftText).toBe('half a sentence');
    expect(toastText()).toContain('being made');
    expect(query('[data-composer-info]')).toBeNull();
    mocks.uiState.prefs.appearance.backgrounds = false;
  });

  it('handles /lastreply, /roll, /search, and /image dialog submission inline', async () => {
    mocks.chat.draftText = '/lastreply';
    mocks.chat.sendState = 'text';
    mocks.chat.canSend = true;
    const { composer } = mountComposer();
    await settle();

    primaryButton().click();
    await settle();
    expect(toastText()).toContain('/lastreply is a server/rule-only command');
    expect(query('[data-composer-error]')).toBeNull();

    // A command the server refuses: one toast, and the text stays to correct.
    mocks.chat.runCommand.mockResolvedValueOnce({ kind: 'error', message: 'no picture named harbour' });
    mocks.chat.draftText = '/background harbour';
    await settle();
    primaryButton().click();
    await settle();
    expect(toastText()).toContain('no picture named harbour');
    // The first toast leaves after its animation, and the second stays.
    await vi.waitFor(() => expect(toastText()).not.toContain('/lastreply'));
    expect(toastText()).toContain('no picture named harbour');
    const notice = useToast().toasts.value.find((toast) => String(toast.id).startsWith('errors:'));
    expect(notice?.duration).toBe(0); // until it is closed
    expect(query('[data-composer-error]')).toBeNull();
    expect(mocks.chat.draftText).toBe('/background harbour');
    expect(mocks.chat.send).not.toHaveBeenCalled();

    await typeDraft('/roll 2d6+3', 11);
    primaryButton().click();
    await settle();
    expect(mocks.chat.draftText).toMatch(/^\[roll 2d6\+3: \d+\]/);
    expect(query('[data-composer-info]')?.textContent).toContain('Roll resolved to');

    mocks.chat.draftText = '/search tavern';
    mocks.chat.canSend = true;
    mocks.chat.sendState = 'text';
    await settle();
    primaryButton().click();
    await settle();
    expect(composer.emitted('open-search')?.[0]).toEqual(['tavern']);
    expect(mocks.chat.draftText).toBe('');
    expect(mocks.chat.send).not.toHaveBeenCalled();

    // `/image` with no prompt opens the dialog and submits mode + prompt.
    mocks.chat.draftText = '/image';
    mocks.chat.canSend = true;
    mocks.chat.sendState = 'text';
    await settle();
    primaryButton().click();
    await settle(4);
    const dialogBody = query('[data-image-job-dialog]');
    expect(dialogBody).not.toBeNull();
    const generate = query<HTMLButtonElement>('[data-image-job-generate]');
    expect(generate?.disabled).toBe(true);
    const promptArea = dialogBody!.querySelector<HTMLTextAreaElement>('textarea');
    expect(promptArea).not.toBeNull();
    promptArea!.value = 'A castle on a cliff';
    promptArea!.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(generate?.disabled).toBe(false);
    generate!.click();
    await settle(4);
    expect(mocks.chat.generateImage).toHaveBeenCalledWith({
      mode: 'scene',
      prompt: 'A castle on a cliff',
    });
    expect(mocks.chat.draftText).toBe('');
    expect(toastText()).toContain('Image generation queued');
  });
});

function precedes(first: Element | null, second: Element | null): boolean {
  if (!first || !second) return false;
  return Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
}

describe('ChatComposer layout', () => {
  it('keeps the primary button node and shows a plain Stop only when it adds a choice', async () => {
    mountComposer();
    await settle();
    const primaryEl = primaryButton();
    const chat = mocks.chat;
    const cases: Array<[Record<string, unknown>, string, boolean, boolean]> = [
      [{}, 'Send', true, false],
      [{ draftText: 'hello', sendState: 'text', canSend: true }, 'Send', false, false],
      [
        {
          draftText: '',
          sendState: 'running',
          canSend: false,
          isGenerating: true,
          canStop: true,
          composerPhase: 'running',
        },
        'Stop',
        false,
        false,
      ],
      [{ draftText: 'typed', sendState: 'running_with_text' }, 'Stop & Send', false, true],
      [{ composerPhase: 'stopping' }, 'Stopping...', true, false],
      [{ composerPhase: 'stop_and_send_pending' }, 'Queued...', true, false],
      [{ composerPhase: 'sending', sendState: 'queued' }, 'Send', true, true],
      [{ sendState: 'offline' }, 'Send', true, true],
      [{ isGenerating: false, canStop: false }, 'Send', true, false],
    ];
    for (const [change, label, disabled, plainStop] of cases) {
      Object.assign(chat, change);
      await settle();
      expect(primaryEl.textContent, JSON.stringify(change)).toContain(label);
      expect(primaryEl.disabled, JSON.stringify(change)).toBe(disabled);
      expect(plainStopButton() !== null, JSON.stringify(change)).toBe(plainStop);
    }
    expect(primaryButton()).toBe(primaryEl);
  });

  it('orders quick replies, the full-width textarea, then one control row ending in the primary', async () => {
    mocks.collections.quickReplies = [nodReply];
    mocks.chat.draftText = 'Hello there';
    mocks.chat.sendState = 'text';
    mocks.chat.canSend = true;
    const mounted = mountComposer();
    await settle();

    expect(mounted.app.findComponent(UChatPrompt).props('submitOnEnter')).toBe(false);
    expect(textarea().getAttribute('placeholder')).toBe('Write a message... (/ for commands)');
    const order = [
      '[data-quick-replies]',
      '[data-composer-prompt-row] [data-composer-textarea]',
      '[data-composer-footer-row] [data-composer-overflow]',
      '[data-composer-footer-row] [data-composer-commands]',
      '[data-composer-footer-row] [data-connection-picker]',
      '[data-composer-footer-row] [data-composer-token]',
      '[data-composer-footer-row] [data-composer-primary]',
    ].map((selector) => query(selector));
    for (const [index, element] of order.entries()) {
      expect(element, `item ${index}`).not.toBeNull();
      if (index > 0) expect(precedes(order[index - 1]!, element), `item ${index}`).toBe(true);
    }
    expect(query('[data-composer-hint]')?.textContent).toContain('Enter sends');
    expect(textarea().getAttribute('aria-describedby')).toBe(query('[data-composer-hint]')?.id);
  });

  it('uses compact controls between rails even on a wide viewport', async () => {
    mocks.composerWidth = 320;
    mountComposer();
    await settle();
    expect(textarea().getAttribute('placeholder')).toBe('Write a message...');
    expect(query('[data-composer-draft]')).toBeNull();
  });

  it('uses the short placeholder and folds quick replies into the menu when narrow', async () => {
    mocks.narrow = true;
    mocks.collections.quickReplies = [nodReply];
    mountComposer();
    await settle();
    expect(textarea().getAttribute('rows')).toBe('1');
    expect(textarea().getAttribute('placeholder')).toBe('Write a message...');
    expect(query('[data-quick-replies]')).toBeNull();
    expect(query('[data-quick-reply="qr1"]')).toBeNull();
  });

  it('overflows programmable quick actions into the overflow menu when narrow', async () => {
    mocks.narrow = true;
    mocks.collections.quickReplies = [nodReply];
    mocks.chat.sendState = 'text';
    mocks.chat.canSend = true;
    const { app } = mountComposer();
    await settle();

    const menus = app.findAllComponents(UDropdownMenu as never) as any[];
    const menu = menus.find((component) =>
      (component.props('items') as Array<{ label?: string }>).some(
        (item) => item.label === 'Manage quick replies',
      ),
    );
    expect(menu).toBeTruthy();
    const items = menu!.props('items') as Array<{
      label?: string;
      type?: string;
      onSelect?: (event: Event) => void;
    }>;
    expect(items.some((item) => item.type === 'label' && item.label === 'Quick replies')).toBe(true);
    const quickItem = items.find((item) => item.label === 'Nod');
    expect(quickItem).toBeTruthy();
    quickItem!.onSelect?.(new Event('click'));
    await settle();
    expect(mocks.chat.send).toHaveBeenCalledWith('You nod slowly.');
    expect(mocks.chat.send).toHaveBeenCalledTimes(1);
  });
});

describe('ChatComposer skeleton', () => {
  it('mirrors the composer: textarea row then one control row', async () => {
    const { skeleton } = mountSkeleton();
    await settle();
    const shell = skeleton.find('[data-chat-loading-composer-shell]');
    expect(shell.element.children).toHaveLength(2);
    expect(shell.element.children[0]?.hasAttribute('data-chat-loading-composer-textarea')).toBe(true);
    expect(shell.element.children[1]?.hasAttribute('data-chat-loading-composer-footer')).toBe(true);
  });
});

describe('ChatComposer copy request id timer safety', () => {
  it('does not claim a copy where the browser has no clipboard', async () => {
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    try {
      mocks.chat.draftText = 'Hello';
      mocks.chat.sendState = 'text';
      mocks.chat.canSend = true;
      mocks.chat.send.mockResolvedValueOnce({
        ok: false,
        reason: 'Send failed',
        error: { message: 'Send failed', code: 'internal', requestId: 'req-copy' },
      });
      mountComposer();
      await settle();
      primaryButton().click();
      await settle();
      query<HTMLButtonElement>('[data-composer-error] button[aria-label="Copy request ID"]')!.click();
      await settle();
      expect(query('[data-composer-error] button[aria-label="Request ID copied"]')).toBeNull();
    } finally {
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
      else delete (navigator as unknown as { clipboard?: unknown }).clipboard;
    }
  });

  it('toggles copied state with a tracked timer that clears on unmount', async () => {
    mocks.chat.draftText = 'Hello';
    mocks.chat.sendState = 'text';
    mocks.chat.canSend = true;
    mocks.chat.send.mockResolvedValueOnce({
      ok: false,
      reason: 'Send failed with id',
      error: { message: 'Send failed with id', code: 'internal', requestId: 'req-copy' },
    });
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn(async () => undefined) },
    });
    const { app } = mountComposer();
    await settle();
    primaryButton().click();
    await settle();
    const copyButton = query<HTMLButtonElement>(
      '[data-composer-error] button[aria-label="Copy request ID"]',
    );
    expect(copyButton).not.toBeNull();

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      copyButton!.click();
      await Promise.resolve();
      await nextTick();
      await nextTick();
      const copiedButton = query<HTMLButtonElement>(
        '[data-composer-error] button[aria-label="Request ID copied"]',
      );
      expect(copiedButton).not.toBeNull();
      expect(vi.getTimerCount()).toBe(1);
      app.unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
      else delete (navigator as unknown as { clipboard?: unknown }).clipboard;
    }
  });
});

describe('ChatComposer message draft', () => {
  const button = () => query<HTMLButtonElement>('[data-composer-draft]');
  beforeEach(() => {
    Object.assign(mocks.draft, { writing: false, error: '', other: null, blockedReason: null });
  });

  it('asks for a draft, stops it, and waits for a reply', async () => {
    mountComposer();
    await settle();
    button()!.click();
    expect(mocks.draft.start).toHaveBeenCalledTimes(1);
    mocks.draft.writing = true;
    await settle();
    expect(button()!.getAttribute('aria-label')).toBe('Stop drafting');
    expect(query('[data-draft-writing]')).not.toBeNull();
    button()!.click();
    expect(mocks.draft.stop).toHaveBeenCalled();
    mocks.draft.writing = false;
    mocks.draft.blockedReason = 'Wait for the reply to finish.';
    await settle();
    expect(button()!.disabled).toBe(true);
    expect(mocks.chat.send).not.toHaveBeenCalled();
  });

  it('offers the way back to the typed text', async () => {
    mountComposer();
    mocks.draft.other = { text: 'my own words', of: 'user' };
    await settle();
    expect(query('[data-draft-notice]')!.textContent).toContain('my own words');
    query<HTMLButtonElement>('[data-draft-swap]')!.click();
    expect(mocks.draft.swap).toHaveBeenCalled();
    query<HTMLButtonElement>('[data-draft-dismiss]')!.click();
    expect(mocks.draft.dropOther).toHaveBeenCalled();
  });

  it('moves to the menu when narrow', async () => {
    mocks.narrow = true;
    mountComposer();
    await settle();
    expect(button()).toBeNull();
    mocks.draft.writing = true;
    await settle();
    expect(button()).not.toBeNull();
  });
});

describe('ChatComposer dictation', () => {
  beforeEach(() => {
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    mocks.chat.setDraft.mockImplementation((text: string) => {
      mocks.chat.draftText = text;
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const mic = () => query<HTMLButtonElement>('[data-composer-dictate]');
  const note = () => query('[data-composer-dictation]')?.textContent ?? '';

  it('is offered only on a secure page of a browser that recognizes speech', async () => {
    const offered = async () => {
      const { app } = mountComposer();
      await settle();
      const shown = mic() !== null;
      app.unmount();
      return shown;
    };
    expect(await offered()).toBe(true);
    vi.stubGlobal('isSecureContext', false);
    expect(await offered()).toBe(false);
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('webkitSpeechRecognition', undefined);
    expect(await offered()).toBe(false);
  });

  it('adds finished phrases at the caret, keeps the text, and never sends', async () => {
    mountComposer();
    await settle();
    await typeDraft('I say to her.', 5);
    mic()!.click();
    await settle();
    expect(note()).toContain('online service');
    FakeRecognition.last.hear(['good', false]);
    expect(mocks.chat.draftText).toBe('I say to her.');
    FakeRecognition.last.hear([' good evening ', true]);
    await settle();
    FakeRecognition.last.hear(['quietly', true]);
    await settle();
    expect(mocks.chat.draftText).toBe('I say good evening quietly to her.');
    mic()!.click();
    await settle();
    expect(FakeRecognition.last.stop).toHaveBeenCalled();
    expect(note()).toBe('');
    expect(mocks.chat.send).not.toHaveBeenCalled();
  });

  it('drops what comes after sending or leaving the chat', async () => {
    mountComposer();
    await settle();
    mocks.chat.sendState = 'text';
    mocks.chat.canSend = true;
    await typeDraft('Hello');
    mic()!.click();
    primaryButton().click();
    await settle();
    expect(FakeRecognition.last.abort).toHaveBeenCalled();
    FakeRecognition.last.hear(['too late', true]);
    expect(mocks.chat.draftText).not.toContain('late');

    mic()!.click();
    mocks.chat.activeChatId = 'c2';
    await settle();
    expect(FakeRecognition.last.abort).toHaveBeenCalled();
  });

  it('says why it does not work, and is quiet about silence', async () => {
    mountComposer();
    await settle();
    const failWith = async (error: string) => {
      mic()!.click();
      FakeRecognition.last.onerror?.({ error });
      FakeRecognition.last.onend?.();
      await settle();
      return note();
    };
    expect(await failWith('not-allowed')).toContain('does not let this page use the microphone');
    expect(await failWith('no-speech')).toBe('');
    expect(await failWith('network')).toContain('not available');
  });
});

describe('ChatComposer quick reply after typed text', () => {
  it('adds the reply although the text ends in the same words, and once after a failed send', async () => {
    mocks.collections.quickReplies = [{ ...nodReply, text: 'Go.' }];
    Object.assign(mocks.chat, { sendState: 'text', canSend: true, draftText: 'I say: Go.' });
    mountComposer();
    await settle();
    mocks.chat.send.mockResolvedValue({ ok: false, reason: 'refused' });
    const chip = query<HTMLButtonElement>('[data-quick-reply="qr1"]')!;
    chip.click();
    await settle();
    expect(mocks.chat.draftText).toBe('I say: Go. Go.');
    chip.click();
    await settle();
    expect(mocks.chat.draftText).toBe('I say: Go. Go.');
  });
});
