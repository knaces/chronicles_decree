// Saving, using and deleting named looks (shared/saved-looks.ts). A look in use
// is a copy: changing the app afterwards leaves the saved one as it was.
import { computed, ref } from 'vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { randomToken } from '@/shared/ids';
import { ORIGINAL_LOOK, SAVED_LOOKS_MAX, sameLook } from '@/shared/saved-looks';
import type { LookValues, SavedLook } from '@/shared/saved-looks';
import { useUiStateStore } from '@/stores';

const PREFS = 'ui.prefs';

export function useSavedLooks() {
  const uiState = useUiStateStore();
  const error = ref('');
  useOutcomeToasts({ failed: () => error.value });

  const current = computed<LookValues>(() => {
    const { theme, look, appearance, customCss } = uiState.prefs;
    return { theme, look, appearance, customCss };
  });
  const looks = computed(() =>
    Object.entries(uiState.prefs.savedLooks)
      .map(([id, look]) => ({ id, ...look, inUse: sameLook(look, current.value) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
  const originalInUse = computed(() => sameLook(ORIGINAL_LOOK, current.value));
  /** Using another look would lose how the app looks now. */
  const unsaved = computed(() => !originalInUse.value && !looks.value.some((look) => look.inUse));
  const full = computed(() => looks.value.length >= SAVED_LOOKS_MAX);

  const named = (name: string): (typeof looks.value)[number] | undefined =>
    looks.value.find((look) => look.name.toLowerCase() === name.trim().toLowerCase());

  function failure(key: string): string {
    return uiState.errorFor(PREFS, key, 'ui')?.message ?? 'The look could not be saved.';
  }

  /** A look of the same name is replaced. */
  async function save(look: SavedLook): Promise<boolean> {
    error.value = '';
    const { name, theme, look: colors, appearance, customCss } = look;
    const id = named(name)?.id ?? randomToken();
    const value = { name: name.trim(), theme, look: colors, appearance: { ...appearance }, customCss };
    const saved = await uiState.patchValue(PREFS, 'savedLooks', 'ui', { [id]: value });
    if (!saved) error.value = failure('savedLooks');
    return saved;
  }

  async function remove(id: string): Promise<void> {
    error.value = '';
    if (!(await uiState.patchValue(PREFS, 'savedLooks', 'ui', { [id]: null }))) error.value = failure('savedLooks');
  }

  async function use(look: LookValues): Promise<boolean> {
    error.value = '';
    for (const key of ['theme', 'look', 'appearance', 'customCss'] as const) {
      const value = key === 'appearance' ? { ...look.appearance } : look[key];
      if (await uiState.setPref(key, value)) continue;
      error.value = failure(key);
      return false;
    }
    return true;
  }

  return { current, looks, originalInUse, unsaved, full, named, save, remove, use, error };
}
