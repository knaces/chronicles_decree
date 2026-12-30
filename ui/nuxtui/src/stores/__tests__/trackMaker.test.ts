// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import { Subject } from 'rxjs';

const mocks = vi.hoisted(() => ({
  actions: new Map<string, any>(),
  card: vi.fn(),
  prompt: vi.fn(),
  makeTrack: vi.fn(),
  stopAction: vi.fn(async () => ({})),
  discardFailed: vi.fn(async () => undefined),
}));

vi.mock('@/sync', () => ({
  sync: {
    observeAction: (key: string) => mocks.actions.get(key),
    guided: { card: mocks.card },
    media: { musicPrompt: mocks.prompt },
    makeTrack: mocks.makeTrack,
    stopAction: mocks.stopAction,
    discardFailed: mocks.discardFailed,
  },
}));
vi.mock('../settings', () => ({
  useSettingsStore: () => ({
    connections: [],
    defaultConnectionForRole: () => '',
    effectiveValues: { prompting: { music: { style: 'medieval' } } },
  }),
}));
vi.mock('../jobs', () => ({ useJobsStore: () => ({ cancelJob: vi.fn() }) }));

import { promptsOf, trackBrief, useTrackMakerStore } from '../trackMaker';

const options = { categories: ['Fantasy'], seconds: null, connectionId: null };
const tell = (key: string, progress: unknown) => mocks.actions.get(key).next(progress);
const inQueue = (key: string) => {
  mocks.actions.set(key, new Subject());
  return { messageKey: key };
};

beforeEach(() => {
  setActivePinia(createPinia());
  mocks.actions.clear();
  vi.clearAllMocks();
  let made = 0;
  mocks.makeTrack.mockImplementation(async () => inQueue(`t${(made += 1)}`));
  mocks.prompt.mockImplementation(async ({ mood }: { mood: string }) => ({ prompt: `${mood} music` }));
});

describe('making tracks', () => {
  it('puts prompts together without a model, the moods in turn', async () => {
    const maker = useTrackMakerStore();
    await maker.plainPrompts('u1', { words: ' lute ', moods: ['calm', 'battle'], count: 3 });
    expect(maker.workshop('u1').prompts.map(({ name, moods, prompt }) => [name, moods, prompt])).toEqual([
      ['Calm 1', ['calm'], 'calm music'],
      ['Battle', ['battle'], 'battle music'],
      ['Calm 2', ['calm'], 'calm music'],
    ]);
    expect(mocks.prompt).toHaveBeenCalledWith({ mood: 'calm', words: 'lute' });
    expect(maker.workshop(null).prompts).toEqual([]);
  });

  it('takes the prompts the model wrote, and says when it wrote none', async () => {
    const maker = useTrackMakerStore();
    mocks.card.mockImplementation(async () => inQueue('g'));
    const wish = { words: 'taverns', moods: ['calm'], count: 1 };
    maker.writePrompts(null, wish);
    await nextTick();
    expect(mocks.card.mock.calls[0]![0]).toEqual({ kind: 'music', brief: trackBrief(wish, 'medieval') });
    expect(maker.workshop(null).writing).toBe(true);
    const artifact = { tracks: [{ name: 'Hearth', moods: ['calm'], prompt: 'soft lute' }] };
    tell('g', { row: { state: 'done' }, job: { artifacts: [{ kind: 'guided', row: { artifact } }] } });
    expect(maker.workshop(null)).toMatchObject({ writing: false, prompts: [{ name: 'Hearth', prompt: 'soft lute' }] });

    maker.writePrompts(null, wish);
    await nextTick();
    tell('g', { row: { state: 'done', result: { kind: 'error', error: 'no answer' } }, job: null });
    expect(maker.workshop(null).error).toBe('no answer');
  });

  it('follows each track to its end', async () => {
    const maker = useTrackMakerStore();
    maker.addPrompts('u1', [{ name: 'One', moods: ['calm'], prompt: 'a' }, { name: '', moods: [], prompt: 'b' }]);
    await maker.make('u1', options);
    const shop = maker.workshop('u1');
    expect(mocks.makeTrack).toHaveBeenNthCalledWith(1, 'u1', { prompt: 'a', moods: ['calm'], name: 'One', categories: ['Fantasy'] });
    expect(shop.prompts).toEqual([]);

    tell('t1', { row: { state: 'accepted' }, job: { state: 'running' } });
    expect(shop.made.map((track) => track.state)).toEqual(['making', 'waiting']);
    tell('t1', { row: { state: 'done', result: { kind: 'done', outcome: { asset_id: 'ga1' } } }, job: null });
    tell('t2', { row: { state: 'failed', seq: 7, error: { message: 'media is full' } }, job: null });
    expect(shop.made.map(({ state, assetId, error }) => [state, assetId, error])).toEqual([
      ['done', 'ga1', ''],
      ['failed', null, 'media is full'],
    ]);
    expect(mocks.discardFailed).toHaveBeenCalledWith(7);
    maker.settle('u1', shop.made[0]!);
    expect(shop.made).toHaveLength(1);
  });

  it('keeps the prompts that could not be sent', async () => {
    const maker = useTrackMakerStore();
    maker.addPrompts(null, [{ name: 'One', moods: [], prompt: 'a' }]);
    mocks.makeTrack.mockRejectedValueOnce(new Error('offline'));
    await maker.make(null, options);
    expect(maker.workshop(null)).toMatchObject({ prompts: [{ name: 'One' }], made: [] });
    expect(maker.workshop(null).error).toContain('offline');
  });

  it('leaves out what a model answered without a prompt', () => {
    expect(promptsOf({ tracks: [{ name: 'x' }, 'y', { prompt: ' z ', moods: ['calm', 3] }] })).toEqual([{ prompt: 'z', name: '', moods: ['calm'] }]);
    expect(promptsOf(null)).toEqual([]);
  });
});
