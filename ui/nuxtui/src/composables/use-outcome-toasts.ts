// The one way an action says how it ended: a toast. A failure is also kept as
// text beside its control by the caller, so the reason can be read after the
// toast is gone. Standing notices (offline, stale, conflicts) are not outcomes.

import { watch } from 'vue';
import { useToast } from '@nuxt/ui/composables/useToast';
import { icons } from '@/design/icons';

export interface OutcomeToastSources {
  /** Text of the last success; each change from empty to a text is one toast. */
  done?: () => string | null | undefined;
  /** Reason of the last failure, the same text shown beside the control. */
  failed?: () => string | null | undefined;
}

export interface OutcomeToasts {
  done(title: string): void;
  failed(title: string): void;
}

export function useOutcomeToasts(sources: OutcomeToastSources = {}): OutcomeToasts {
  const toast = useToast();

  function done(title: string): void {
    toast.add({ title, color: 'success', icon: icons.check });
  }
  function failed(title: string): void {
    toast.add({ title, color: 'error', icon: icons.alertCircle });
  }

  for (const [source, show] of [[sources.done, done], [sources.failed, failed]] as const) {
    if (!source) continue;
    watch(source, (next) => {
      const text = next?.trim() ?? '';
      if (text) show(text);
    });
  }
  return { done, failed };
}
