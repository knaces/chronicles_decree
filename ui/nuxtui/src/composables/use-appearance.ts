// The appearance settings as the Display menu and Settings > Appearance edit
// them. Each change is a patch of its one value, so two windows or two quick
// changes never undo each other. App.vue applies the result in every window.
import { computed, ref, shallowRef, watch } from 'vue';
import { DEFAULT_APPEARANCE } from '@/shared/appearance';
import type { Appearance } from '@/shared/appearance';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { useUiStateStore } from '@/stores';

type Key = keyof Appearance;

export function useAppearance() {
  const uiState = useUiStateStore();
  // What was just chosen shows before it is stored, so quick presses on a plus
  // count from the last one.
  const pending = shallowRef<Partial<Appearance>>({});
  const appearance = computed<Appearance>(() => ({ ...uiState.prefs.appearance, ...pending.value }));
  const saveError = ref('');
  useOutcomeToasts({ failed: () => saveError.value });

  async function run(write: Promise<boolean>, key: 'appearance' | 'customCss'): Promise<void> {
    saveError.value = '';
    if (await write) return;
    saveError.value =
      uiState.errorFor('ui.prefs', key, 'ui')?.message ?? 'Failed to save the appearance.';
  }

  /** Values sent for a pending key: seeing one of them stored is not news. */
  const sent = new Map<Key, unknown[]>();

  function settle(key: Key): void {
    const { [key]: _, ...rest } = pending.value;
    pending.value = rest;
    sent.delete(key);
  }

  async function set<K extends Key>(key: K, value: Appearance[K]): Promise<void> {
    pending.value = { ...pending.value, [key]: value };
    sent.set(key, [...(sent.get(key) ?? []), value]);
    await run(uiState.patchValue('ui.prefs', 'appearance', 'ui', { [key]: value }), 'appearance');
    if (saveError.value) settle(key);
  }
  watch(
    () => uiState.prefs.appearance,
    (stored, before) => {
      for (const key of Object.keys(pending.value) as Key[]) {
        const arrived = stored[key] === pending.value[key];
        const fromElsewhere = stored[key] !== before[key] && !sent.get(key)?.includes(stored[key]);
        if (arrived || fromElsewhere) settle(key);
      }
    },
  );

  const changed = (keys: readonly Key[]): boolean =>
    keys.some((key) => appearance.value[key] !== DEFAULT_APPEARANCE[key]);

  const reset = (keys: readonly Key[]): Promise<void> =>
    run(
      uiState.patchValue(
        'ui.prefs',
        'appearance',
        'ui',
        Object.fromEntries(keys.map((key) => [key, DEFAULT_APPEARANCE[key]])),
      ),
      'appearance',
    );
  const setCustomCss = (css: string): Promise<void> =>
    run(uiState.setPref('customCss', css), 'customCss');

  return { appearance, set, changed, reset, setCustomCss, saveError };
}
