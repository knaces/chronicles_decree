// @vitest-environment happy-dom
import { nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

vi.mock('@/sync', () => ({ sync: {} }));
vi.mock('../settings', () => ({ useSettingsStore: () => ({ connectionById: () => undefined }) }));

import { useBrowserVoicesStore } from '../browserVoices';
import { useSoundStore } from '../sound';
import { stubSynthesis } from './speech-synthesis-stub';

beforeEach(() => {
  localStorage.clear();
  setActivePinia(createPinia());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('voices of the browser', () => {
  it('appear when the browser has read them, with or without saying so', () => {
    vi.useFakeTimers();
    const synth = stubSynthesis([]);
    const voices = useBrowserVoicesStore();
    expect(voices.available).toBe(false);
    synth.names = ['David'];
    synth.dispatchEvent(new Event('voiceschanged'));
    expect(voices.available).toBe(true);

    setActivePinia(createPinia());
    const quiet = stubSynthesis([]);
    const later = useBrowserVoicesStore();
    quiet.names = ['Zira'];
    vi.advanceTimersByTime(300);
    expect(later.voices.map((voice) => voice.name)).toEqual(['Zira']);
  });

  it('keeps choices in this browser and falls back to the default voice', async () => {
    stubSynthesis(['David', 'Zira']);
    const voices = useBrowserVoicesStore();
    voices.pick('character:mara', 'Zira');
    voices.pick('narrator', 'Gone');
    await nextTick();
    setActivePinia(createPinia());
    const again = useBrowserVoicesStore();
    expect(again.voiceById(again.pickedFor('character:mara'))?.name).toBe('Zira');
    expect(again.voiceById(again.pickedFor('narrator'))?.name).toBe('David');
    again.pick('character:mara', '');
    expect(again.pickedFor('character:mara')).toBe('');
  });

  it('say a sample, one at a time, and fall silent with the page', async () => {
    const synth = stubSynthesis(['David', 'Zira']);
    const sound = useSoundStore();
    const first = sound.previewBrowserVoice('browser:default', '');
    synth.start();
    expect(await first).toEqual({ ok: true, value: true });
    const second = sound.previewBrowserVoice('browser:narrator', 'Zira');
    expect(synth.cancel).toHaveBeenCalledTimes(1);
    expect(sound.previewing?.key).toBe('browser:narrator');
    window.dispatchEvent(new Event('pagehide'));
    expect(await second).toEqual({ ok: true, value: false });
    expect(synth.cancel).toHaveBeenCalledTimes(2);
    expect(synth.said.map(([, voice]) => voice)).toEqual(['David', 'Zira']);
  });
});
