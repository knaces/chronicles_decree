import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

interface UiStateMock {
  hydrated: boolean;
  prefs: { tourSeen: boolean };
  setPref: ReturnType<typeof vi.fn>;
}

const mocks = vi.hoisted(() => ({
  setPref: vi.fn(async (_key: string, _value: unknown) => true),
  ui: null as unknown as UiStateMock,
}));

vi.mock('../uiState', async () => {
  const { reactive } = await import('vue');
  const ui = reactive({
    hydrated: false,
    prefs: { tourSeen: false },
    setPref: mocks.setPref,
  });
  mocks.ui = ui;
  return { useUiStateStore: () => ui };
});

import { useTourStore } from '../tour';

describe('tour store', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    mocks.setPref.mockClear();
    mocks.ui.hydrated = false;
    mocks.ui.prefs.tourSeen = false;
  });

  it('waits for UI-state hydration before auto-starting once', () => {
    const tour = useTourStore();
    expect(tour.active).toBe(false);
    expect(tour.maybeAutoStart()).toBe(false);
    expect(tour.active).toBe(false);

    mocks.ui.hydrated = true;
    expect(tour.maybeAutoStart()).toBe(true);
    expect(tour.active).toBe(true);
    expect(tour.stepId).toBeNull();

    tour.goTo('chat-slash');
    expect(tour.maybeAutoStart()).toBe(false);
    expect(tour.stepId).toBe('chat-slash');
  });

  it('does not auto-start when the seen pref is set', () => {
    mocks.ui.hydrated = true;
    mocks.ui.prefs.tourSeen = true;
    const tour = useTourStore();
    expect(tour.maybeAutoStart()).toBe(false);
    expect(tour.active).toBe(false);

    mocks.ui.prefs.tourSeen = false;
    expect(tour.maybeAutoStart()).toBe(true);
  });

  it('starts manually for replay even after seen and marks auto-check done', () => {
    mocks.ui.hydrated = true;
    mocks.ui.prefs.tourSeen = true;
    const tour = useTourStore();
    expect(tour.maybeAutoStart()).toBe(false);
    tour.start();
    expect(tour.active).toBe(true);
    expect(tour.stepId).toBeNull();

    mocks.ui.prefs.tourSeen = false;
    tour.goTo('chat-composer');
    expect(tour.maybeAutoStart()).toBe(false);
    expect(tour.stepId).toBe('chat-composer');

    tour.goTo(null);
    expect(tour.stepId).toBeNull();
  });

  it('persists tourSeen and closes on finish, skip, and dismiss', async () => {
    const tour = useTourStore();
    tour.start();
    tour.goTo('chat-composer');
    await expect(tour.finish()).resolves.toBe(true);
    expect(tour.active).toBe(false);
    expect(tour.stepId).toBeNull();
    expect(mocks.setPref).toHaveBeenLastCalledWith('tourSeen', true);
    expect(mocks.setPref).toHaveBeenCalledTimes(1);

    tour.start();
    tour.goTo('chat-slash');
    await expect(tour.skip()).resolves.toBe(true);
    expect(tour.active).toBe(false);
    expect(tour.stepId).toBeNull();
    expect(mocks.setPref).toHaveBeenLastCalledWith('tourSeen', true);
    expect(mocks.setPref).toHaveBeenCalledTimes(2);

    tour.start();
    tour.goTo('chat-rails');
    await expect(tour.dismiss()).resolves.toBe(true);
    expect(tour.active).toBe(false);
    expect(tour.stepId).toBeNull();
    expect(mocks.setPref).toHaveBeenLastCalledWith('tourSeen', true);
    expect(mocks.setPref).toHaveBeenCalledTimes(3);
  });

  it('returns the pref write result and reset re-enables auto-start without writing', async () => {
    mocks.setPref.mockResolvedValueOnce(false);
    const tour = useTourStore();
    tour.start();
    await expect(tour.finish()).resolves.toBe(false);
    expect(tour.active).toBe(false);

    mocks.ui.hydrated = true;
    mocks.ui.prefs.tourSeen = false;
    expect(tour.maybeAutoStart()).toBe(false);
    tour.reset();
    expect(tour.active).toBe(false);
    expect(tour.stepId).toBeNull();
    expect(mocks.setPref).toHaveBeenCalledTimes(1);
    expect(tour.maybeAutoStart()).toBe(true);

    tour.goTo('chat-settings');
    tour.reset();
    expect(tour.active).toBe(false);
    expect(tour.stepId).toBeNull();
    expect(tour.maybeAutoStart()).toBe(true);

    mocks.ui.prefs.tourSeen = true;
    tour.reset();
    expect(tour.maybeAutoStart()).toBe(false);
  });
});
