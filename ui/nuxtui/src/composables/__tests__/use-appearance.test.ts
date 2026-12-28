// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick } from 'vue';
import { DEFAULT_APPEARANCE } from '@/shared/appearance';

const mocks = vi.hoisted(() => ({ ui: null as any }));
vi.mock('@/composables/use-outcome-toasts', () => ({ useOutcomeToasts: vi.fn() }));
vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  mocks.ui = reactive({
    prefs: { appearance: {} as object },
    patchValue: vi.fn(async () => true),
    setPref: vi.fn(async () => true),
    errorFor: () => ({ message: 'No room.' }),
  });
  return { useUiStateStore: () => mocks.ui };
});

import { useAppearance } from '../use-appearance';

const use = () => effectScope().run(() => useAppearance())!;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.ui.prefs.appearance = { ...DEFAULT_APPEARANCE };
});

describe('useAppearance', () => {
  it('counts quick presses from the last one, before anything is stored', async () => {
    const { appearance, set } = use();
    const writes = [1, 2, 3].map(() => set('chatSize', appearance.value.chatSize + 1));
    expect(appearance.value.chatSize).toBe(19);
    mocks.ui.prefs.appearance = { ...DEFAULT_APPEARANCE, chatSize: 17 };
    await nextTick();
    expect(appearance.value.chatSize).toBe(19);
    await Promise.all(writes);
    // Another preference was stored; these values are not back yet.
    mocks.ui.prefs.appearance = { ...DEFAULT_APPEARANCE, chatSize: 17 };
    await nextTick();
    expect(appearance.value.chatSize).toBe(19);
    mocks.ui.prefs.appearance = { ...DEFAULT_APPEARANCE, chatSize: 19 };
    await nextTick();
    // From here another window's choice shows.
    mocks.ui.prefs.appearance = { ...DEFAULT_APPEARANCE, chatSize: 24 };
    await nextTick();
    expect(appearance.value.chatSize).toBe(24);
  });

  it('goes back to the stored value and says why when saving fails', async () => {
    mocks.ui.patchValue.mockResolvedValueOnce(false);
    const { appearance, set, saveError } = use();
    await set('appSize', 18);
    expect(appearance.value.appSize).toBe(14);
    expect(saveError.value).toBe('No room.');
  });

  it('resets one section and leaves the other values alone', async () => {
    mocks.ui.prefs.appearance = { ...DEFAULT_APPEARANCE, chatSize: 20, chatAvatars: !DEFAULT_APPEARANCE.chatAvatars };
    const { changed, reset } = use();
    expect(changed(['chatAvatars'])).toBe(true);
    expect(changed(['backgrounds'])).toBe(false);
    await reset(['chatAvatars', 'backgrounds']);
    expect(mocks.ui.patchValue).toHaveBeenCalledWith('ui.prefs', 'appearance', 'ui', {
      chatAvatars: DEFAULT_APPEARANCE.chatAvatars,
      backgrounds: DEFAULT_APPEARANCE.backgrounds,
    });
  });
});
