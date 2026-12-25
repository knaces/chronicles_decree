// Pop a surface out of the page it is on: opens (or focuses) its browser window
// and says so when that fails.
import { useToast } from '@nuxt/ui/composables/useToast';
import { getSurface } from './registry';
import type { SurfaceContext } from './types';
import { openSurfaceWindow, windowOpenFailureNotice } from './windows';
import type { OpenSurfaceWindowResult } from './windows';

export function usePopOut(): (id: string, context: SurfaceContext) => OpenSurfaceWindowResult {
  const toast = useToast();
  return (id, context) => {
    const result = openSurfaceWindow(id, context);
    if (!result.ok) {
      toast.add(windowOpenFailureNotice(result, getSurface(id)?.title(context) ?? id));
    }
    return result;
  };
}
