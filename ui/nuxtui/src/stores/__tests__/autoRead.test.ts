// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, reactive } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { of } from 'rxjs';

const mocks = vi.hoisted(() => ({
  chat: {} as any,
  sound: {} as any,
  speech: {} as any,
  hold: vi.fn(async () => undefined),
  release: vi.fn(async () => undefined),
}));
vi.mock('@/sync', () => ({
  sync: {
    observeChatRows: () => of(mocks.chat.rows),
    partyRun: { holdForVoice: mocks.hold, releaseVoice: mocks.release },
  },
}));
vi.mock('../chat', () => ({ useChatStore: () => mocks.chat }));
vi.mock('../sound', () => ({ useSoundStore: () => mocks.sound }));
vi.mock('../speech', () => ({ useSpeechStore: () => mocks.speech }));

import { useAutoReadStore } from '../autoRead';

/** Every reading that started: the message, and what it passes over. */
let read: { id: string; skip: readonly string[] }[] = [];
let done: ((end: string, parts?: string[]) => void) | null = null;
const ids = () => read.map((one) => one.id);
const settle = (ms = 300) => vi.advanceTimersByTimeAsync(ms);
const finish = async (end = 'heard', parts: string[] = []) => {
  done?.(end, parts);
  await settle(0);
};
const old = { id: 'old', chatId: 'c1', role: 'assistant', text: 'Long ago.' };
/** A reply the worker saw being written. */
const wrote = (id: string, change: Record<string, unknown> = {}) => ({
  id, chatId: 'c1', role: 'assistant', text: id, meta: { job_id: `job-${id}` }, writtenAt: Date.now(), ...change,
});
async function rows(...next: any[]): Promise<void> {
  mocks.chat.rows = next;
  await settle();
}

let store: ReturnType<typeof useAutoReadStore>;
beforeEach(async () => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  localStorage.clear();
  setActivePinia(createPinia());
  vi.stubGlobal('navigator', { userActivation: { hasBeenActive: true } });
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  read = [];
  done = null;
  mocks.chat = reactive({
    activeChatId: 'c1', rows: [old], lastReplyRequest: null, isPartyChat: false,
    activeTextJob: null, chatJobs: [], composerPhase: 'idle', rewordingRows: new Set(),
  });
  mocks.sound = reactive({ muted: false, speaking: false, waitsForPress: false });
  const finishWith = (end: string, parts: string[] = []) => {
    const call = mocks.speech.call;
    mocks.speech.call = null;
    mocks.speech.current = null;
    mocks.sound.speaking = false;
    call?.(end, parts);
  };
  mocks.speech = reactive({
    auto: true, available: true, current: null, call: null,
    readNew: (id: string, auto: any) => {
      read.push({ id, skip: auto.skip });
      mocks.speech.current = { status: 'playing' };
      mocks.sound.speaking = true;
      mocks.speech.call = auto.done;
      done = finishWith;
    },
    stop: () => finishWith('stopped'),
    resume: vi.fn(),
  });
  store = useAutoReadStore();
  await settle(10);
});
afterEach(() => {
  store.$dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('reading new replies by themselves', () => {
  it('reads what is written from now on, one after another in story order', async () => {
    await rows(old);
    expect(read).toEqual([]);
    const [a, b, c] = [wrote('a'), wrote('b'), wrote('c')];
    await rows(old, a);
    await rows(old, a, b, c);
    expect(ids()).toEqual(['a']);
    await finish();
    await finish();
    await finish();
    expect(ids()).toEqual(['a', 'b', 'c']);
  });

  it('leaves alone what an edit, an older swipe or a new read of the history brings', async () => {
    await rows(old, wrote('a'));
    await finish();
    await rows(old, { ...wrote('a'), text: 'Edited', writtenAt: undefined });
    await rows({ ...old, id: 'older' }, old, wrote('late', { writtenAt: Date.now() - 60_000 }));
    expect(ids()).toEqual(['a']);
  });

  it('drops the old version and reads the new one', async () => {
    await rows(old, wrote('a'), wrote('b'));
    mocks.chat.lastReplyRequest = { chatId: 'c1', messageKey: 'regenerate' };
    await settle();
    expect(mocks.speech.current).toBeNull();
    expect(ids()).toEqual(['a']);
    await rows(old, wrote('a', { text: 'Anew' }));
    expect(ids()).toEqual(['a', 'a']);
  });

  it('goes on after what was heard when a reply is continued', async () => {
    await rows(old, wrote('a', { text: 'One. Two' }));
    await finish('heard', ['One.', 'Two']);
    await rows(old, wrote('a', { text: 'One. Two three.' }));
    expect(read[1]).toEqual({ id: 'a', skip: ['One.', 'Two'] });
  });

  it('waits for the new words of a reply that is reworded', async () => {
    await rows(old, wrote('a', { rewording: true }));
    expect(read).toEqual([]);
    await rows(old, wrote('a', { text: 'Better words' }));
    expect(ids()).toEqual(['a']);
    await finish();
    expect(ids()).toEqual(['a']);
  });

  it('does not read a reply the user stopped', async () => {
    mocks.chat.chatJobs = [{ id: 'job-a', state: 'cancelled' }];
    await rows(old, wrote('a'));
    expect(read).toEqual([]);
  });

  it('forgets what waits when the reading is stopped, and starts again with the next reply', async () => {
    await rows(old, wrote('a'), wrote('b'));
    mocks.speech.stop();
    await settle();
    expect(ids()).toEqual(['a']);
    await rows(old, wrote('a', { writtenAt: undefined }), wrote('c'));
    expect(ids()).toEqual(['a', 'c']);
  });

  it('makes nothing while muted and does not catch up', async () => {
    mocks.sound.muted = true;
    await rows(old, wrote('a'));
    mocks.sound.muted = false;
    await settle();
    expect(read).toEqual([]);
    await rows(old, wrote('a', { writtenAt: 1 }), wrote('b'));
    expect(ids()).toEqual(['b']);
  });

  it('waits for a reading by hand', async () => {
    mocks.sound.speaking = true;
    await rows(old, wrote('a'));
    expect(read).toEqual([]);
    mocks.sound.speaking = false;
    await settle(0);
    expect(ids()).toEqual(['a']);
  });

  it('makes no audio before a press the browser asks for, then reads the newest', async () => {
    const activation = { hasBeenActive: false };
    vi.stubGlobal('navigator', { userActivation: activation });
    await rows(old, wrote('a'));
    await rows(old, wrote('a', { writtenAt: 1 }), wrote('b'));
    expect(read).toEqual([]);
    expect(mocks.sound.waitsForPress).toBe(true);
    activation.hasBeenActive = true;
    document.dispatchEvent(new Event('click'));
    await settle();
    expect(ids()).toEqual(['b']);
  });

  it('is done by the window used last', async () => {
    expect(store.reads).toBe(true);
    window.dispatchEvent(new StorageEvent('storage', { key: 'chronicles-reader', newValue: 'another', storageArea: localStorage }));
    await settle();
    expect(store.reads).toBe(false);
    await rows(old, wrote('a'));
    expect(read).toEqual([]);
    window.dispatchEvent(new Event('focus'));
    await settle();
    await rows(old, wrote('a', { writtenAt: 1 }), wrote('b'));
    expect(ids()).toEqual(['b']);
  });
});

describe('the break of a free-form party', () => {
  beforeEach(async () => {
    mocks.chat.isPartyChat = true;
    mocks.chat.activeTextJob = { id: 'job-a' };
    await settle();
  });

  it('is held from the first word written to the last one heard', async () => {
    expect(mocks.hold).toHaveBeenCalledWith('c1');
    mocks.chat.activeTextJob = null;
    await rows(old, wrote('a'));
    expect(ids()).toEqual(['a']);
    await settle(20_000);
    expect(mocks.hold.mock.calls.length).toBeGreaterThan(2);
    expect(mocks.release).not.toHaveBeenCalled();
    await finish();
    expect(mocks.release).toHaveBeenCalledWith('c1', 'a');
  });

  it('is given back to the reading time when the voice is stopped or muted', async () => {
    mocks.chat.activeTextJob = null;
    await rows(old, wrote('a'));
    mocks.speech.stop();
    await settle();
    expect(mocks.release).toHaveBeenLastCalledWith('c1', null);
    await rows(old, wrote('b'));
    mocks.sound.muted = true;
    await settle();
    expect(mocks.release).toHaveBeenLastCalledWith('c1', null);
    expect(mocks.release).toHaveBeenCalledTimes(2);
  });
});
