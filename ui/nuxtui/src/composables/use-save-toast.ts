import { watch } from 'vue';
import { useOutcomeToasts } from './use-outcome-toasts';

// Save outcome for form/editor shells: one toast when a real save settles
// (saving true -> false). Dirty/discard/reset changes never toggle saving, so
// they stay silent. The footer keeps the reason of a failure.

export interface SaveToastInput {
  saving: () => boolean;
  error: () => string | null | undefined;
  /** Text of an unresolved conflict; empty when there is none. */
  conflict: () => string | null | undefined;
}

export function useSaveToast(input: SaveToastInput): void {
  const outcome = useOutcomeToasts();
  watch(
    () => Boolean(input.saving()),
    (saving) => {
      if (saving) return;
      const failure = (input.error() ?? '').trim() || (input.conflict() ?? '').trim();
      if (failure) outcome.failed(failure);
      else outcome.done('Saved');
    },
  );
}
