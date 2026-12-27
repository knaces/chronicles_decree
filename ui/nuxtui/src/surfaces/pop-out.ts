// Pop a surface out of the page it is on: opens (or focuses) its browser window
// and says so when that fails.
import { useToast } from '@nuxt/ui/composables/useToast';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { getSurface } from './registry';
import type { SurfaceContext } from './types';
import { allowOtherScreens, otherScreensNeedPermission } from './window-spots';
import { openSurfaceWindow, windowOpenFailureNotice } from './windows';
import type { OpenSurfaceWindowResult } from './windows';

/** Offer to allow other screens, when a window could not open on its own. */
export function useOtherScreensOffer(): () => Promise<void> {
  const toast = useToast();
  return async () => {
    if (!(await otherScreensNeedPermission())) return;
    toast.add({
      title: 'This window was on another screen',
      description: 'The browser needs your permission to open windows there.',
      color: 'neutral',
      duration: 15_000,
      actions: [{ label: 'Allow', color: 'neutral', variant: 'outline', onClick: () => void allowOtherScreens() }],
    });
  };
}

export function usePopOut(): (id: string, context: SurfaceContext) => OpenSurfaceWindowResult {
  const toasts = useOutcomeToasts();
  const offerOtherScreens = useOtherScreensOffer();
  return (id, context) => {
    const result = openSurfaceWindow(id, context);
    if (result.ok) void offerOtherScreens();
    else toasts.notice(windowOpenFailureNotice(result, getSurface(id)?.title(context) ?? id));
    return result;
  };
}
