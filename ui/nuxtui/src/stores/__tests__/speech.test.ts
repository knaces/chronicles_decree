import { nextTick, reactive } from 'vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { Subject } from 'rxjs';

const mocks = vi.hoisted(() => ({
  chat: {} as any,
  connection: { id: 's1', type: 'tts' } as any,
  prefs: { readReplies: false },
  actions: new Map<string, any>(),
  speakRow: vi.fn(),
  stopSpeaking: vi.fn(async () => undefined),
  discardFailed: vi.fn(async () => true),
  setInlineError: vi.fn(),
}));

vi.mock('@/sync', async () => ({
  sync: {
    speakRow: mocks.speakRow,
    stopSpeaking: mocks.stopSpeaking,
    discardFailed: mocks.discardFailed,
    observeAction: (key: string) => subject(key),
  },
}));
vi.mock('../chat', () => ({ useChatStore: () => mocks.chat }));
vi.mock('../chatRowUi', () => ({
  useChatRowUiStore: () => ({ setInlineError: mocks.setInlineError, clearInlineError: vi.fn() }),
}));
vi.mock('../settings', () => ({
  useSettingsStore: () => ({
    defaultConnectionForRole: () => 's1',
    connectionById: () => mocks.connection,
  }),
}));
vi.mock('../uiState', () => ({ useUiStateStore: () => ({ prefs: mocks.prefs }) }));

import { useSpeechStore } from '../speech';

function subject(key: string): Subject<any> {
  if (!mocks.actions.has(key)) mocks.actions.set(key, new Subject());
  return mocks.actions.get(key);
}

/** Stands in for the element: `play` answers what the test says. */
class FakeAudio extends EventTarget {
  static last: FakeAudio;
  static played: string[] = [];
  static refuse: string | null = null;
  src = '';
  pause = vi.fn();
  constructor() {
    super();
    FakeAudio.last = this;
  }
  play(): Promise<void> {
    if (FakeAudio.refuse) return Promise.reject(new DOMException('no', FakeAudio.refuse));
    FakeAudio.played.push(this.src.split('/').at(-2)!);
    return Promise.resolve();
  }
}

const audio = (part: number, parts = 2) => ({
  kind: 'audio',
  row: { id: `a${part}`, row_id: 'r1', part, parts },
});
const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};
const ended = async () => {
  FakeAudio.last.dispatchEvent(new Event('ended'));
  await flush();
};

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  vi.stubGlobal('Audio', FakeAudio);
  FakeAudio.played = [];
  FakeAudio.refuse = null;
  mocks.actions.clear();
  mocks.prefs.readReplies = false;
  mocks.connection = { id: 's1', type: 'tts' };
  mocks.speakRow.mockImplementation(async (_chat: string, row: string) => ({ messageKey: `say:${row}` }));
  mocks.chat = reactive({
    activeChatId: 'c1',
    settings: null,
    lastReplyRequest: null,
    rows: [
      { id: 'u1', role: 'user', turn_ordinal: 1 },
      { id: 'r1', role: 'assistant', turn_ordinal: 1 },
      { id: 'r2', role: 'assistant', turn_ordinal: 1 },
      { id: 'r3', role: 'assistant', turn_ordinal: 2 },
    ],
  });
});

describe('speech store', () => {
  it('is offered only with a speech connection', () => {
    expect(useSpeechStore().available).toBe(true);
    mocks.connection = { id: 's1', type: 'chat' };
    setActivePinia(createPinia());
    expect(useSpeechStore().available).toBe(false);
  });

  it('plays the parts in order and waits for one that is still being made', async () => {
    const speech = useSpeechStore();
    speech.play('r1');
    await flush();
    expect(speech.current?.status).toBe('loading');

    const say = subject('say:r1');
    say.next({ row: { state: 'inflight' }, job: { artifacts: [audio(0)] } });
    await flush();
    expect(speech.current?.status).toBe('playing');
    await ended();
    expect(speech.current?.status).toBe('loading');
    say.next({ row: { state: 'done', result: { kind: 'done' } }, job: { artifacts: [audio(1), audio(0)] } });
    await flush();
    expect(FakeAudio.played).toEqual(['a0', 'a1']);
    await ended();
    expect(speech.current).toBeNull();
    expect(mocks.stopSpeaking).not.toHaveBeenCalled();
  });

  it('stops the sound and the making of more, also when another message starts', async () => {
    const speech = useSpeechStore();
    speech.play('r1');
    await flush();
    subject('say:r1').next({ row: { state: 'inflight' }, job: { artifacts: [audio(0)] } });
    speech.play('r2');
    await flush();
    expect(FakeAudio.last.pause).toHaveBeenCalled();
    expect(mocks.stopSpeaking).toHaveBeenCalledWith('c1', 'say:r1');
    expect(speech.current?.rowId).toBe('r2');

    mocks.chat.activeChatId = 'c2';
    await nextTick();
    expect(speech.current).toBeNull();
    expect(mocks.stopSpeaking).toHaveBeenCalledWith('c1', 'say:r2');
  });

  it('waits for a click when the browser blocks the sound', async () => {
    const speech = useSpeechStore();
    FakeAudio.refuse = 'NotAllowedError';
    speech.play('r1');
    await flush();
    subject('say:r1').next({ row: { state: 'inflight' }, job: { artifacts: [audio(0)] } });
    await flush();
    expect(speech.current?.status).toBe('blocked');
    FakeAudio.refuse = null;
    speech.resume();
    await flush();
    expect(speech.current?.status).toBe('playing');
    expect(FakeAudio.played).toEqual(['a0']);
  });

  it('shows failures and an empty reading on the message', async () => {
    const speech = useSpeechStore();
    speech.play('r1');
    await flush();
    subject('say:r1').next({ row: { seq: 7, state: 'failed', error: { message: 'No such voice', code: 'x' } } });
    expect(mocks.setInlineError).toHaveBeenLastCalledWith('c1', 'r1', 'No such voice');
    expect(mocks.discardFailed).toHaveBeenCalledWith(7);
    expect(speech.current).toBeNull();

    speech.play('r2');
    await flush();
    subject('say:r2').next({ row: { state: 'done', result: { kind: 'done' } } });
    expect(mocks.setInlineError.mock.lastCall?.[2]).toContain('nothing to read');
  });

  it('reads the replies this window asked for, and no other turn', async () => {
    mocks.prefs.readReplies = true;
    const speech = useSpeechStore();
    mocks.chat.lastReplyRequest = { chatId: 'c1', messageKey: 'send:1' };
    await nextTick();
    subject('send:1').next({ row: { state: 'inflight' } });
    expect(mocks.speakRow).not.toHaveBeenCalled();
    subject('send:1').next({ row: { state: 'done', result: { kind: 'done', outcome: { row_id: 'r1' } } } });
    await flush();
    for (const row of ['r1', 'r2']) {
      subject(`say:${row}`).next({
        row: { state: 'done', result: { kind: 'done' } },
        job: { artifacts: [audio(0, 1)] },
      });
      await flush();
      await ended();
    }
    expect(mocks.speakRow.mock.calls).toEqual([['c1', 'r1'], ['c1', 'r2']]);
    expect(speech.current).toBeNull();
  });

  it('stays quiet while the switch is off', async () => {
    useSpeechStore();
    mocks.chat.lastReplyRequest = { chatId: 'c1', messageKey: 'send:1' };
    await nextTick();
    expect(mocks.actions.size).toBe(0);
  });
});
