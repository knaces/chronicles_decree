import { defineStore } from 'pinia';
import { ref } from 'vue';
import { useUiStateStore } from './uiState';

// First-launch guided tour state. `tourSeen` lives in UI prefs (owned by
// uiState); this store only tracks the active session and writes the pref on
// finish/skip/dismiss. Auto-start is gated on UI-state hydration so merged
// defaults are never acted on before the server rows arrive.
export const useTourStore = defineStore('tour', () => {
  const active = ref(false);
  const stepId = ref<string | null>(null);
  let autoChecked = false;

  function maybeAutoStart(): boolean {
    if (autoChecked || active.value) return false;
    const ui = useUiStateStore();
    if (!ui.hydrated || ui.prefs.tourSeen) return false;
    autoChecked = true;
    active.value = true;
    stepId.value = null;
    return true;
  }

  function start(): void {
    autoChecked = true;
    active.value = true;
    stepId.value = null;
  }

  function goTo(id: string | null): void {
    stepId.value = id;
  }

  function finish(): Promise<boolean> {
    active.value = false;
    stepId.value = null;
    return useUiStateStore().setPref('tourSeen', true);
  }

  function skip(): Promise<boolean> {
    return finish();
  }

  function dismiss(): Promise<boolean> {
    return finish();
  }

  function reset(): void {
    active.value = false;
    stepId.value = null;
    autoChecked = false;
  }

  return { active, stepId, maybeAutoStart, start, goTo, finish, skip, dismiss, reset };
});
