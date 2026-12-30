import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { Subject } from 'rxjs';

const mocks = vi.hoisted(() => ({
  connection: { id: 's1', type: 'tts', revision: 1 } as any,
  actions: new Map<string, any>(),
  previewVoice: vi.fn(),
  previewSound: vi.fn(async (id: string) => id),
  stopAction: vi.fn(async () => undefined),
  discardFailed: vi.fn(async () => true),
}));

vi.mock('@/sync', () => ({
  sync: {
    previewVoice: mocks.previewVoice,
    previewSound: mocks.previewSound,
    stopAction: mocks.stopAction,
    discardFailed: mocks.discardFailed,
    observeAction: (key: string) => mocks.actions.get(key),
  },
}));
vi.mock('../settings', () => ({ useSettingsStore: () => ({ connectionById: () => mocks.connection }) }));

import { useSoundStore } from '../sound';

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
    FakeAudio.played.push(this.src);
    return Promise.resolve();
  }
}

const flush = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};
const made = (id: string) => ({ row: { state: 'done', result: { kind: 'done', outcome: { audio_id: id } } } });
const sky = { connectionId: 's1', voice: 'sky' };

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  vi.stubGlobal('Audio', FakeAudio);
  URL.createObjectURL = vi.fn((blob) => `blob:${String(blob)}`);
  URL.revokeObjectURL = vi.fn();
  FakeAudio.played = [];
  FakeAudio.refuse = null;
  mocks.connection = { id: 's1', type: 'tts', revision: 1 };
  mocks.actions.clear();
  let count = 0;
  mocks.previewVoice.mockImplementation(async () => {
    const messageKey = `p${(count += 1)}`;
    mocks.actions.set(messageKey, new Subject());
    return { messageKey };
  });
});

describe('mute', () => {
  it('ends the sound, makes no new one, and a press while muted can undo it', async () => {
    const sound = useSoundStore();
    const first = sound.previewVoice(sky);
    await flush();
    sound.muted = true;
    expect(await first).toEqual({ ok: true, value: false });
    expect(mocks.stopAction).toHaveBeenLastCalledWith(null, 'p1');

    expect(await sound.previewVoice(sky)).toEqual({ ok: true, value: false });
    expect(mocks.previewVoice).toHaveBeenCalledTimes(1);
    expect(sound.refused).not.toBeNull();
    sound.unmuteAndPlay();
    expect(sound.muted).toBe(false);
    expect(sound.refused).toBeNull();
    expect(mocks.previewVoice).toHaveBeenCalledTimes(2);
  });

  it('lets one window speak at a time', async () => {
    const sound = useSoundStore();
    void sound.previewVoice(sky);
    await flush();
    expect(sound.speaking).toBe(true);
    const other = new BroadcastChannel('chronicles-voice');
    other.postMessage('speaks');
    await vi.waitFor(() => expect(sound.speaking).toBe(false));
    other.close();
  });
});

describe('voice previews', () => {
  it('pays once for a voice and plays it again from memory', async () => {
    const sound = useSoundStore();
    const first = sound.previewVoice(sky);
    await flush();
    expect(sound.previewing?.status).toBe('loading');
    mocks.actions.get('p1').next(made('a1'));
    expect(await first).toEqual({ ok: true, value: true });
    expect(sound.previewing?.status).toBe('playing');
    FakeAudio.last.dispatchEvent(new Event('ended'));
    expect(sound.previewing).toBeNull();

    expect(sound.hasHeard(sky)).toBe(true);
    await sound.previewVoice(sky);
    expect(FakeAudio.played).toEqual(['blob:a1', 'blob:a1']);
    expect(mocks.previewVoice).toHaveBeenCalledTimes(1);

    // A test asks for a new call, and a saved connection is another sound.
    void sound.previewVoice(sky, { fresh: true });
    expect(mocks.previewVoice).toHaveBeenCalledTimes(2);
    mocks.connection = { ...mocks.connection, revision: 2 };
    expect(sound.hasHeard(sky)).toBe(false);
  });

  it('cancels what is being made when stopped or replaced', async () => {
    const sound = useSoundStore();
    const first = sound.previewVoice(sky);
    await flush();
    const second = sound.previewVoice({ connectionId: 's1', voice: 'bella' });
    expect(await first).toEqual({ ok: true, value: false });
    expect(mocks.stopAction).toHaveBeenLastCalledWith(null, 'p1');
    // Stopped before the queue answered: cancelled as soon as it has a name.
    sound.stopPreview();
    expect(await second).toEqual({ ok: true, value: false });
    await flush();
    expect(mocks.stopAction).toHaveBeenLastCalledWith(null, 'p2');
    expect(FakeAudio.played).toEqual([]);
  });

  it('reports a refusal, frees the queue, and waits for a click when sound is blocked', async () => {
    const sound = useSoundStore();
    const refused = sound.previewVoice(sky);
    await flush();
    mocks.actions.get('p1').next({ row: { state: 'failed', seq: 4, error: { message: 'No such voice.' } } });
    expect(await refused).toMatchObject({ ok: false, error: { message: 'No such voice.' } });
    expect(mocks.discardFailed).toHaveBeenCalledWith(4);

    FakeAudio.refuse = 'NotAllowedError';
    const blocked = sound.previewVoice(sky);
    await flush();
    mocks.actions.get('p2').next(made('a2'));
    expect(await blocked).toEqual({ ok: true, value: true });
    expect(sound.previewing?.status).toBe('blocked');
    FakeAudio.refuse = null;
    sound.resume();
    await flush();
    expect(sound.previewing?.status).toBe('playing');
  });

  it('ends when another speaker starts', async () => {
    const sound = useSoundStore();
    const first = sound.previewVoice(sky);
    const reader = { show: vi.fn(), ended: vi.fn(), fail: vi.fn(), stop: vi.fn() };
    sound.claim(reader);
    expect(await first).toEqual({ ok: true, value: false });
    void sound.previewVoice(sky);
    expect(reader.stop).toHaveBeenCalled();
  });
});
