// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import { BehaviorSubject } from 'rxjs';

const mocks = vi.hoisted(() => ({ record: null as any, chat: null as any, sound: null as any, health: null as any, speech: null as any, music: vi.fn(), make: vi.fn(), keep: vi.fn(), drop: vi.fn(), keepSound: vi.fn() }));

vi.mock('@/sync', () => ({
  sync: {
    observeRecord: () => mocks.record,
    chats: { music: mocks.music, makeMusic: mocks.make, keepTrack: mocks.keep },
    media: { delete: mocks.drop, trackBytes: vi.fn(async () => new ArrayBuffer(1)), trackSound: mocks.keepSound },
  },
}));
vi.mock('../chat', async () => {
  const { reactive } = await import('vue');
  mocks.chat = reactive({ activeChatId: 'c1', settings: { values: {} }, rows: [], runCommand: vi.fn(async () => ({})), updateSettings: vi.fn(async () => ({})) });
  return { useChatStore: () => mocks.chat };
});
vi.mock('../library', () => ({
  useLibraryStore: () => ({ galleryChanges: '', trackJobs: () => [], entityMediaBytesUrl: (kind: string, id: string, asset: string) => `${kind}/${id}/${asset}` }),
}));
vi.mock('../sound', async () => {
  const { reactive } = await import('vue');
  mocks.sound = reactive({ muted: false, allowed: vi.fn(() => !mocks.sound.muted), previewing: null, claim: vi.fn(), release: vi.fn(), play: vi.fn() });
  return { useSoundStore: () => mocks.sound };
});
vi.mock('../speech', async () => {
  const { reactive } = await import('vue');
  mocks.speech = reactive({ current: null });
  return { useSpeechStore: () => mocks.speech };
});

vi.mock('../health', async () => {
  const { reactive } = await import('vue');
  mocks.health = reactive({ connection: 'ok' });
  return { useHealthStore: () => mocks.health };
});
vi.mock('../step-up', () => ({ withStepUp: (run: () => unknown) => run() }));

import { useMusicStore } from '../music';

class FakeAudio extends EventTarget {
  static all: FakeAudio[] = [];
  static refuse: string | null = null;
  src = '';
  volume = 1;
  paused = true;
  currentTime = 0;
  duration = 60;
  constructor() {
    super();
    FakeAudio.all.push(this);
  }
  play(): Promise<void> {
    if (FakeAudio.refuse) return Promise.reject(new DOMException('no', FakeAudio.refuse));
    this.paused = false;
    return Promise.resolve();
  }
  pause(): void {
    this.paused = true;
  }
}

const track = (id: string, mood: string) => ({
  entity_kind: 'profile', entity_id: 'music', id, short_id: id, name: id, moods: [mood], categories: [],
  sound: { seconds: 60, ends: 50, loudness: -20 },
});
const tracks = [track('a', 'calm'), track('b', 'calm'), track('c', 'tense')];
const show = async (ids: string[] | null, mode = 'me') => {
  const now = ids && { play: 'x', at: 1, by_hand: true, track_ids: ids };
  mocks.record.next({ data: { mode, categories: [], tracks, ...(now ? { now } : {}) } });
  await nextTick();
};
const playing = () => FakeAudio.all.filter((audio) => !audio.paused).map((audio) => audio.src);

beforeEach(() => {
  vi.useFakeTimers();
  setActivePinia(createPinia());
  localStorage.clear();
  FakeAudio.all = [];
  FakeAudio.refuse = null;
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('BroadcastChannel', undefined);
  mocks.record = new BehaviorSubject(undefined);
  mocks.speech.current = null;
  mocks.sound.muted = false;
});

describe('music of a chat', () => {
  it('plays what fits and fades over to another mood', async () => {
    const music = useMusicStore();
    await show(['a', 'b']);
    expect(playing()).toEqual(['music/music/a']);
    await vi.advanceTimersByTimeAsync(0);
    expect(music.status).toBe('playing');

    await show(['c']);
    expect(playing().sort()).toEqual(['music/music/a', 'music/music/c']);
    await vi.advanceTimersByTimeAsync(2100);
    expect(playing()).toEqual(['music/music/c']);
    expect(FakeAudio.all.find((audio) => !audio.paused)!.volume).toBeCloseTo(0.5);
  });

  it('goes on when the same mood is named again, and takes turns where a track ends', async () => {
    const music = useMusicStore();
    await show(['a', 'b']);
    await show(['a', 'b']);
    expect(playing()).toEqual(['music/music/a']);
    const audio = FakeAudio.all.find((one) => !one.paused)!;
    audio.currentTime = 48.5;
    audio.dispatchEvent(new Event('timeupdate'));
    expect(music.current?.id).toBe('b');
  });

  it('measures a track nobody has measured when it is first played, and only that one', async () => {
    const samples = new Float32Array(1000).fill(0.5, 0, 500);
    vi.stubGlobal('OfflineAudioContext', class {
      decodeAudioData = async () => ({ numberOfChannels: 1, sampleRate: 100, getChannelData: () => samples });
    });
    useMusicStore();
    const unmeasured = [track('a', 'calm'), track('c', 'tense')].map((one) => ({ ...one, sound: null }));
    mocks.record.next({ data: { mode: 'me', categories: [], tracks: unmeasured, now: { play: 'x', at: 1, by_hand: true, track_ids: ['a'] } } });
    await nextTick();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.keepSound.mock.calls).toEqual([['a', expect.objectContaining({ seconds: 10, ends: 5 })]]);
    vi.stubGlobal('OfflineAudioContext', undefined);
  });

  it('steps back while a voice reads', async () => {
    useMusicStore();
    await show(['c']);
    await vi.advanceTimersByTimeAsync(2100);
    mocks.speech.current = { status: 'playing' };
    await nextTick();
    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeAudio.all.find((audio) => !audio.paused)!.volume).toBeCloseTo(0.125);
    mocks.speech.current = null;
    await nextTick();
    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeAudio.all.find((audio) => !audio.paused)!.volume).toBeCloseTo(0.5);
  });

  it('pauses and goes on with the same track', async () => {
    const music = useMusicStore();
    await show(['c']);
    await vi.advanceTimersByTimeAsync(0);
    music.toggle();
    await nextTick();
    await vi.advanceTimersByTimeAsync(400);
    expect(music.status).toBe('paused');
    expect(playing()).toEqual([]);
    music.toggle();
    await vi.advanceTimersByTimeAsync(0);
    expect(playing()).toEqual(['music/music/c']);
  });

  it('waits where it is while all sound is muted', async () => {
    const music = useMusicStore();
    await show(['c']);
    await vi.advanceTimersByTimeAsync(0);
    mocks.sound.muted = true;
    await nextTick();
    await vi.advanceTimersByTimeAsync(400);
    expect(music.status).toBe('muted');
    expect(playing()).toEqual([]);
    music.toggle();
    expect(mocks.sound.allowed).toHaveBeenCalled();
    expect(playing()).toEqual([]);
    mocks.sound.muted = false;
    await nextTick();
    await vi.advanceTimersByTimeAsync(0);
    expect(playing()).toEqual(['music/music/c']);
  });

  it('waits for a press when the browser refuses sound', async () => {
    FakeAudio.refuse = 'NotAllowedError';
    const music = useMusicStore();
    await show(['c']);
    await vi.advanceTimersByTimeAsync(0);
    expect(music.status).toBe('blocked');
    FakeAudio.refuse = null;
    document.dispatchEvent(new Event('pointerup'));
    await vi.advanceTimersByTimeAsync(0);
    expect(music.status).toBe('playing');
  });

  it('passes over a track the browser cannot play', async () => {
    const music = useMusicStore();
    await show(['a', 'b']);
    FakeAudio.all.find((audio) => !audio.paused)!.dispatchEvent(new Event('error'));
    expect(music.current?.id).toBe('b');
  });

  it('tries a track again once the server is back', async () => {
    const music = useMusicStore();
    await show(['c']);
    mocks.health.connection = 'stale';
    FakeAudio.all.find((audio) => !audio.paused)!.dispatchEvent(new Event('error'));
    await nextTick();
    expect(music.status).toBe('silent');
    mocks.health.connection = 'ok';
    await nextTick();
    await nextTick();
    expect(music.current?.id).toBe('c');
  });

  it('goes on with the next track after a pause, and not while sound is muted', async () => {
    const music = useMusicStore();
    await show(['a', 'b']);
    await vi.advanceTimersByTimeAsync(0);
    music.toggle();
    await vi.advanceTimersByTimeAsync(400);
    music.next();
    await vi.advanceTimersByTimeAsync(400);
    expect([music.status, music.current?.id]).toEqual(['playing', 'b']);
    mocks.sound.muted = true;
    await vi.advanceTimersByTimeAsync(400);
    music.next();
    await vi.advanceTimersByTimeAsync(400);
    expect(playing()).toEqual([]);
  });

  it('asks for a track of a mood, and says why it cannot be made', async () => {
    const music = useMusicStore();
    await music.make('calm', 'soft rain');
    expect(mocks.make).toHaveBeenCalledWith('c1', { moods: ['calm'], words: 'soft rain' });
    mocks.make.mockRejectedValueOnce(new Error('no connection'));
    await music.make('calm');
    expect(music.makeError).toContain('no connection');
  });

  it('plays on at the same place when a track of the chat is kept', async () => {
    const own = { ...track('m', 'calm'), entity_kind: 'chat', entity_id: 'c1', revision: 1 };
    const music = useMusicStore();
    mocks.record.next({ data: { mode: 'create', categories: [], tracks: [own], now: { play: 'calm', at: 1, track_ids: ['m'] } } });
    await nextTick();
    expect(playing()).toEqual(['chat/c1/m']);
    const audio = FakeAudio.all.find((one) => !one.paused)!;
    audio.currentTime = 12;
    mocks.keep.mockResolvedValueOnce({ id: 'k', revision: 1 });
    expect(await music.keep(music.current!, ['Fantasy'])).toBe(true);
    expect(mocks.keep).toHaveBeenCalledWith('c1', 'm', { categories: ['Fantasy'] });
    expect(playing()).toEqual(['music/music/k']);
    expect(audio.currentTime).toBe(12);
  });

  it('is silent when nothing is asked for or music is off', async () => {
    const music = useMusicStore();
    await show(['c']);
    await show(['c'], 'off');
    await vi.advanceTimersByTimeAsync(2100);
    expect(playing()).toEqual([]);
    expect(music.status).toBe('silent');
  });
});
