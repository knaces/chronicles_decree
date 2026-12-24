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
  narrow: false,
}));

vi.mock('@vueuse/core', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { ref } = await import('vue');
  return { ...actual, useMediaQuery: () => ref(mocks.narrow) };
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
    countTokens: vi.fn(),
    clearTokenMeter: vi.fn(),
  });

  const settings: any = reactiveImpl({
    loaded: true,
    loading: false,
    error: null,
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
    prefs: { confirmStop: true, quickReplySend: 'send' },
    setPref: vi.fn(),
  });

  mocks.chat = chat;
  mocks.settings = settings;
  mocks.collections = collections;
  mocks.uiState = uiState;
  return {
    useChatStore: () => chat,
    useSettingsStore: () => settings,
    useCollectionsStore: () => collections,
    useUiStateStore: () => uiState,
  };
});

import ChatComposer from '../ChatComposer.vue';
import ChatComposerSkeleton from '../ChatComposerSkeleton.vue';
import { buildSlashItems, type SlashQuickReply } from '../commands';

enableAutoUnmount(afterEach);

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
  mocks.chat.countTokens.mockReset();
  mocks.chat.clearTokenMeter.mockReset();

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

function plainStopButton(): HTMLButtonElement {
  const button = query<HTMLButtonElement>('[data-composer-stop]');
  if (!button) throw new Error('composer stop slot button missing');
  return button;
}

function stopSlotHidden(button: HTMLButtonElement): boolean {
  return (
    button.classList.contains('invisible') &&
    button.classList.contains('pointer-events-none') &&
    button.hasAttribute('inert') &&
    button.getAttribute('aria-hidden') === 'true' &&
    button.getAttribute('tabindex') === '-1' &&
    button.disabled
  );
}

function stopSlotVisible(button: HTMLButtonElement): boolean {
  return (
    !button.classList.contains('invisible') &&
    !button.hasAttribute('inert') &&
    !button.hasAttribute('aria-hidden') &&
    button.getAttribute('tabindex') === null
  );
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
    // The plain Stop slot is always rendered and reserved; here it is hidden,
    // inert, disabled, not focusable, and hidden from assistive tech.
    const reservedStop = plainStopButton();
    expect(stopSlotHidden(reservedStop)).toBe(true);
    reservedStop.click();
    await settle();
    expect(mocks.chat.stop).not.toHaveBeenCalled();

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
    expect(stopSlotVisible(plainStop!)).toBe(true);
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
    const queuedStop = plainStopButton();
    expect(queuedStop.textContent).toContain('Stop');
    expect(stopSlotVisible(queuedStop)).toBe(true);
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
    const offlineStop = plainStopButton();
    expect(stopSlotVisible(offlineStop)).toBe(true);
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
    expect(stopSlotHidden(plainStopButton())).toBe(true);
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
    expect(stopSlotHidden(plainStopButton())).toBe(true);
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
    expect(stopSlotHidden(plainStopButton())).toBe(true);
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
    expect(tooltipTexts().some((text) => text === '/nod: send')).toBe(true);

    chip!.click();
    await settle();
    expect(mocks.chat.setDraft).toHaveBeenCalledWith('You nod slowly.');
    expect(mocks.chat.send).toHaveBeenCalledTimes(1);

    mocks.chat.draftText = 'Hello';
    mocks.uiState.prefs.quickReplySend = 'insert';
    await settle();
    setTextareaSelection(5);
    chip!.click();
    await settle();
    expect(mocks.chat.send).toHaveBeenCalledTimes(1);
    expect(mocks.chat.draftText).toBe('HelloYou nod slowly.');
    expect(tooltipTexts().some((text) => text === '/nod: insert')).toBe(true);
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
    expect(mocks.chat.setDraft).toHaveBeenCalledWith('You nod slowly.');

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

  it('handles /lastreply, /roll, /search, and /image dialog submission inline', async () => {
    mocks.chat.draftText = '/lastreply';
    mocks.chat.sendState = 'text';
    mocks.chat.canSend = true;
    const { composer } = mountComposer();
    await settle();

    primaryButton().click();
    await settle();
    expect(query('[data-composer-error]')?.textContent).toContain(
      '/lastreply is a server/rule-only command',
    );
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
    expect(query('[data-composer-info]')?.textContent).toContain('Image generation queued');
  });
});

function precedes(first: Element | null, second: Element | null): boolean {
  if (!first || !second) return false;
  return Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
}

describe('ChatComposer zero-shift geometry and canonical layout', () => {
  it('keeps the action cluster, sizer labels, and reserved Stop slot stable across states and phases', async () => {
    mountComposer();
    await settle();

    const cluster = query('[data-composer-actions]');
    const stopSlot = query('[data-composer-stop-slot]');
    const stopEl = plainStopButton();
    const primarySlot = query('[data-composer-primary-slot]');
    const primaryEl = primaryButton();
    expect(cluster).not.toBeNull();
    expect(stopSlot).not.toBeNull();
    expect(primarySlot).not.toBeNull();

    // Longest-label sizer covers every primary label so width never jumps.
    const sizerLabels = Array.from(
      cluster!.querySelectorAll('[data-composer-primary-sizer]'),
    ).map((el) => el.getAttribute('data-sizer-label'));
    expect(sizerLabels).toEqual(
      expect.arrayContaining(['Stop & Send', 'Stopping...', 'Queued...', 'Stop', 'Send']),
    );
    for (const sizer of Array.from(cluster!.querySelectorAll('[data-composer-primary-sizer]'))) {
      expect(sizer.getAttribute('aria-hidden')).toBe('true');
      expect(sizer.getAttribute('tabindex')).toBe('-1');
      expect((sizer as HTMLButtonElement).disabled).toBe(true);
      expect(sizer.hasAttribute('inert')).toBe(true);
      expect(sizer.classList.contains('invisible')).toBe(true);
    }

    // idle/empty: Send disabled, reserved Stop hidden/inert.
    expect(primaryEl.textContent).toContain('Send');
    expect(primaryEl.disabled).toBe(true);
    expect(stopSlotHidden(stopEl)).toBe(true);

    // idle/text: Send enabled.
    mocks.chat.draftText = 'hello';
    mocks.chat.sendState = 'text';
    mocks.chat.canSend = true;
    await settle();
    expect(primaryEl.textContent).toContain('Send');
    expect(primaryEl.disabled).toBe(false);
    expect(stopSlotHidden(stopEl)).toBe(true);

    // running/empty: Stop primary; plain Stop slot remains reserved and hidden.
    mocks.chat.draftText = '';
    mocks.chat.sendState = 'running';
    mocks.chat.canSend = false;
    mocks.chat.isGenerating = true;
    mocks.chat.canStop = true;
    mocks.chat.composerPhase = 'running';
    await settle();
    expect(primaryEl.textContent).toContain('Stop');
    expect(primaryEl.disabled).toBe(false);
    expect(stopSlotHidden(stopEl)).toBe(true);

    // typing while running: Stop & Send + visible plain Stop, no node replacement.
    mocks.chat.draftText = 'typed';
    mocks.chat.sendState = 'running_with_text';
    await settle();
    expect(primaryEl.textContent).toContain('Stop & Send');
    expect(stopSlotVisible(stopEl)).toBe(true);
    expect(stopEl.disabled).toBe(false);
    expect(query('[data-composer-prompt-row] [data-token-meter]')).not.toBeNull();

    // stopping / queued stop-and-send phases switch labels in the same slot.
    mocks.chat.composerPhase = 'stopping';
    await settle();
    expect(primaryEl.textContent).toContain('Stopping...');
    expect(primaryEl.disabled).toBe(true);
    expect(stopSlotHidden(stopEl)).toBe(true);

    mocks.chat.composerPhase = 'stop_and_send_pending';
    await settle();
    expect(primaryEl.textContent).toContain('Queued...');
    expect(primaryEl.disabled).toBe(true);
    expect(stopSlotHidden(stopEl)).toBe(true);

    // queued state: Send disabled + Stop slot allowed.
    mocks.chat.composerPhase = 'sending';
    mocks.chat.sendState = 'queued';
    mocks.chat.isGenerating = true;
    mocks.chat.canStop = true;
    await settle();
    expect(primaryEl.textContent).toContain('Send');
    expect(primaryEl.disabled).toBe(true);
    expect(stopSlotVisible(stopEl)).toBe(true);

    // offline while busy: Send disabled + Stop slot allowed.
    mocks.chat.sendState = 'offline';
    await settle();
    expect(primaryEl.textContent).toContain('Send');
    expect(primaryEl.disabled).toBe(true);
    expect(stopSlotVisible(stopEl)).toBe(true);

    // offline idle: Send disabled, reserved Stop hidden/inert again.
    mocks.chat.isGenerating = false;
    mocks.chat.canStop = false;
    await settle();
    expect(primaryEl.textContent).toContain('Send');
    expect(primaryEl.disabled).toBe(true);
    expect(stopSlotHidden(stopEl)).toBe(true);

    // Every transition mutated props only; the cluster DOM stayed identical.
    expect(query('[data-composer-actions]')).toBe(cluster);
    expect(query('[data-composer-stop-slot]')).toBe(stopSlot);
    expect(plainStopButton()).toBe(stopEl);
    expect(query('[data-composer-primary-slot]')).toBe(primarySlot);
    expect(primaryButton()).toBe(primaryEl);
  });

  it('renders canonical prompt row and footer row order with tokens near submit', async () => {
    mocks.collections.quickReplies = [nodReply];
    mocks.chat.draftText = 'Hello there';
    mocks.chat.sendState = 'text';
    mocks.chat.canSend = true;
    const mounted = mountComposer();
    await settle();

    expect(mounted.app.findComponent(UChatPrompt).props('submitOnEnter')).toBe(false);

    const promptRow = query('[data-composer-prompt-row]');
    const footerRow = query('[data-composer-footer-row]');
    expect(promptRow).not.toBeNull();
    expect(footerRow).not.toBeNull();
    expect(precedes(promptRow, footerRow)).toBe(true);

    const textareaEl = promptRow!.querySelector('[data-composer-textarea]');
    const tokenWrap = promptRow!.querySelector('[data-composer-token]');
    const actions = promptRow!.querySelector('[data-composer-actions]');
    expect(textareaEl).not.toBeNull();
    expect(tokenWrap).not.toBeNull();
    expect(actions).not.toBeNull();
    expect(tokenWrap!.querySelector('[data-token-meter]')).not.toBeNull();
    expect(textarea().getAttribute('placeholder')).toBe('Write a message... (/ for commands)');
    expect(precedes(textareaEl, tokenWrap)).toBe(true);
    expect(precedes(tokenWrap, actions)).toBe(true);

    // Prompt row owns textarea/token/actions; footer owns overflow/commands/
    // Connection Select/quick replies in canonical order.
    expect(footerRow!.querySelector('[data-composer-textarea]')).toBeNull();
    expect(footerRow!.querySelector('[data-token-meter]')).toBeNull();
    expect(footerRow!.querySelector('[data-composer-actions]')).toBeNull();
    expect(promptRow!.querySelector('[data-composer-footer-row]')).toBeNull();

    const overflow = footerRow!.querySelector('[data-composer-overflow]');
    const commands = footerRow!.querySelector('[data-composer-commands]');
    const picker = footerRow!.querySelector('[data-connection-picker]');
    const quickReplies = footerRow!.querySelector('[data-quick-replies]');
    expect(overflow).not.toBeNull();
    expect(commands).not.toBeNull();
    expect(picker).not.toBeNull();
    expect(quickReplies).not.toBeNull();
    expect(precedes(overflow, commands)).toBe(true);
    expect(precedes(commands, picker)).toBe(true);
    expect(precedes(picker, quickReplies)).toBe(true);

    // No separate row3/pre-textarea chip row: quick replies live in the footer.
    expect(promptRow!.querySelector('[data-quick-replies]')).toBeNull();
    expect(query('[data-composer-hint]')?.textContent).toContain('Enter sends');
  });

  it('keeps the prompt row single-line at narrow widths and wraps footer items', async () => {
    mocks.narrow = true;
    mocks.collections.quickReplies = [nodReply];
    mountComposer();
    await settle();

    const ta = textarea();
    expect(ta.getAttribute('rows')).toBe('1');
    // Narrow placeholder stays within the narrow textarea's single line; the
    // vendor autoresize grows rows only when the placeholder wraps.
    expect(ta.getAttribute('placeholder')).toBe('Write...');
    const promptRow = query('[data-composer-prompt-row]')!;
    expect(promptRow.classList.contains('flex-nowrap')).toBe(true);
    expect(promptRow.classList.contains('min-w-0')).toBe(true);
    const textareaColumn = promptRow.firstElementChild;
    expect(textareaColumn?.classList.contains('flex-1')).toBe(true);
    expect(textareaColumn?.classList.contains('min-w-0')).toBe(true);
    expect(query('[data-composer-actions]')?.classList.contains('shrink-0')).toBe(true);
    expect(plainStopButton().classList.contains('min-w-16')).toBe(true);
    expect(primaryButton().classList.contains('min-w-28')).toBe(true);

    const footerRow = query('[data-composer-footer-row]')!;
    expect(footerRow.classList.contains('flex-wrap')).toBe(true);
    expect(footerRow.classList.contains('min-w-0')).toBe(true);
    // Narrow: quick actions move into the overflow menu, not a separate row.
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
    expect(mocks.chat.setDraft).toHaveBeenCalledWith('You nod slowly.');
    expect(mocks.chat.send).toHaveBeenCalledTimes(1);
  });
});

describe('ChatComposer skeleton parity', () => {
  it('mirrors real composer prompt/footer geometry and order without an h-20 textarea or pre-textarea chip row', async () => {
    mocks.collections.quickReplies = [nodReply];
    mocks.chat.draftText = 'Hello there';
    mocks.chat.sendState = 'text';
    mocks.chat.canSend = true;
    const { app } = mountComposer();
    await settle();
    const { skeleton } = mountSkeleton();
    await settle();

    const realPrompt = app.find('[data-composer-prompt-row]');
    const realFooter = app.find('[data-composer-footer-row]');
    const realActions = app.find('[data-composer-actions]');
    const realStopSlot = app.find('[data-composer-stop-slot]');
    const realPrimarySlot = app.find('[data-composer-primary-slot]');
    const skPrompt = skeleton.find('[data-chat-loading-composer-prompt]');
    const skFooter = skeleton.find('[data-chat-loading-composer-footer]');
    const skActions = skeleton.find('[data-chat-loading-composer-actions]');

    // Shared row/action geometry classes line up between skeleton and real.
    expect(skPrompt.attributes('class')).toBe(realPrompt.attributes('class'));
    expect(skFooter.attributes('class')).toBe(realFooter.attributes('class'));
    expect(skActions.attributes('class')).toBe(realActions.attributes('class'));

    // Shell order mirrors UChatPrompt: prompt row then footer row.
    const shell = skeleton.find('[data-chat-loading-composer-shell]');
    expect(shell.element.children[0]).toBe(skPrompt.element);
    expect(shell.element.children[1]).toBe(skFooter.element);
    expect(precedes(skPrompt.element, skFooter.element)).toBe(true);
    expect(precedes(realPrompt.element, realFooter.element)).toBe(true);

    // Prompt row internal order: textarea, token count, actions cluster.
    const skTextarea = skPrompt.find('[data-chat-loading-composer-textarea]');
    const skTokens = skPrompt.find('[data-chat-loading-composer-tokens]');
    const skStop = skActions.find('[data-chat-loading-composer-stop]');
    const skPrimary = skActions.find('[data-chat-loading-composer-primary]');
    expect(skTextarea.exists()).toBe(true);
    expect(skTokens.exists()).toBe(true);
    expect(skStop.exists()).toBe(true);
    expect(skPrimary.exists()).toBe(true);
    expect(precedes(skTextarea.element, skTokens.element)).toBe(true);
    expect(precedes(skTokens.element, skActions.element)).toBe(true);
    expect(precedes(skStop.element, skPrimary.element)).toBe(true);

    const realTextarea = realPrompt.find('[data-composer-textarea]');
    const realToken = realPrompt.find('[data-composer-token]');
    expect(precedes(realTextarea.element, realToken.element)).toBe(true);
    expect(precedes(realToken.element, realActions.element)).toBe(true);
    expect(precedes(realStopSlot.element, realPrimarySlot.element)).toBe(true);

    // Single-line textarea placeholder (not h-20), no pre-textarea chip row.
    expect(skeleton.findAll('.h-20')).toHaveLength(0);
    expect(skTextarea.classes()).not.toContain('h-20');
    expect(skTextarea.classes()).toContain('flex-1');
    expect(skTextarea.classes()).toContain('min-w-0');
    expect(skeleton.find('[data-quick-replies]').exists()).toBe(false);

    // Footer placeholders follow the canonical order; quick actions stay in the
    // footer and hide at narrow widths where real quick actions overflow.
    const skOverflow = skFooter.find('[data-chat-loading-composer-overflow]');
    const skCommands = skFooter.find('[data-chat-loading-composer-commands]');
    const skConnection = skFooter.find('[data-chat-loading-composer-connection]');
    const skQuick = skFooter.find('[data-chat-loading-composer-quick-replies]');
    for (const item of [skOverflow, skCommands, skConnection, skQuick]) {
      expect(item.exists()).toBe(true);
    }
    expect(precedes(skOverflow.element, skCommands.element)).toBe(true);
    expect(precedes(skCommands.element, skConnection.element)).toBe(true);
    expect(precedes(skConnection.element, skQuick.element)).toBe(true);
    expect(skQuick.classes()).toEqual(expect.arrayContaining(['hidden', 'md:flex']));

    // Reserved slot/primary widths match the real cluster minimums.
    expect(skStop.classes()).toContain('min-w-16');
    expect(app.find('[data-composer-stop]').classes()).toContain('min-w-16');
    expect(skPrimary.classes()).toContain('min-w-28');
    expect(app.find('[data-composer-primary]').classes()).toContain('min-w-28');
  });
});

describe('ChatComposer copy request id timer safety', () => {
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
