import { computed, inject, ref } from 'vue';
import type { ComputedRef, Ref } from 'vue';
import { WINDOW_CHROME_KEY } from '@/components/container/window-chrome';
import type { WindowChromeDock } from '@/components/container/window-chrome';

// Shared dialog frame for the media self-dialog surfaces (lightbox,
// inspector): owned overlay `open` state, injected window chrome Dock, the
// single close chain (store-managed dialog -> injected popout chrome ->
// script-opened popout OS window), and `update:open` routing. Keeps both
// surfaces on the same 6b Close/Dock intent behavior.

export interface MediaDialogFrameOptions {
  /** True when the media store owns the open dialog (root host). */
  storeManaged: ComputedRef<boolean>;
  /** Close the owning media store dialog (called only when storeManaged). */
  closeStoreDialog: () => void;
}

export interface MediaDialogFrame {
  open: Ref<boolean>;
  chromeDock: ComputedRef<WindowChromeDock | null>;
  closeSurface(): void;
  onOpenChange(value: boolean): void;
}

function closePopoutWindow(): void {
  if (typeof window === 'undefined') return;
  const path = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  if (path.includes('/popout/') || window.opener) {
    try {
      window.close();
    } catch {
      // Script-opened windows may refuse close.
    }
  }
}

export function useMediaDialogFrame(options: MediaDialogFrameOptions): MediaDialogFrame {
  const chrome = inject(WINDOW_CHROME_KEY, null);
  const open = ref(true);
  const chromeDock = computed<WindowChromeDock | null>(() => chrome?.dock ?? null);

  function closeSurface(): void {
    if (!open.value) return;
    open.value = false;
    if (options.storeManaged.value) {
      options.closeStoreDialog();
      return;
    }
    if (chrome?.close) {
      chrome.close();
      return;
    }
    closePopoutWindow();
  }

  function onOpenChange(value: boolean): void {
    if (!value) {
      closeSurface();
      return;
    }
    open.value = true;
  }

  return { open, chromeDock, closeSurface, onOpenChange };
}
