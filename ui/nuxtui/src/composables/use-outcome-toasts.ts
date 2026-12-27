// The one way an action says how it ended: a toast. A failure is also kept as
// text beside its control by the caller. Every failure goes into the window's one
// error notice, which stays until it is closed (`error-notice.ts`). Standing notices (offline, stale, conflicts) are not outcomes.

import { watch } from 'vue';
import { useToast } from '@nuxt/ui/composables/useToast';
import { icons } from '@/design/icons';
import { reportError, type ErrorAction } from './error-notice';

export interface OutcomeToastSources {
  /** Text of the last success; each change from empty to a text is one toast. */
  done?: () => string | null | undefined;
  /** Reason of the last failure, the same text shown beside the control. */
  failed?: () => string | null | undefined;
}

export interface OutcomeToasts {
  done(title: string): void;
  /** The result takes the error out of the notice again. */
  failed(title: string, detail?: string, action?: ErrorAction): () => void;
  /** A worded result that is an error or something milder. */
  notice(notice: OutcomeNotice): void;
}

export interface OutcomeNotice {
  title: string;
  description?: string;
  color: 'warning' | 'error';
}

export function useOutcomeToasts(sources: OutcomeToastSources = {}): OutcomeToasts {
  const toast = useToast();

  function done(title: string): void {
    toast.add({ title, color: 'success', icon: icons.check });
  }
  function failed(title: string, detail?: string, action?: ErrorAction): () => void {
    return reportError(toast, title, detail, action);
  }
  function notice(result: OutcomeNotice): void {
    if (result.color === 'error') failed(result.title, result.description);
    else toast.add(result);
  }

  for (const [source, show] of [[sources.done, done], [sources.failed, failed]] as const) {
    if (!source) continue;
    watch(source, (next) => {
      const text = next?.trim() ?? '';
      if (text) show(text);
    });
  }
  return { done, failed, notice };
}
