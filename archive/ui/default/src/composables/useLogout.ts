// Shared logout action for header/global menu/spotlight. Success navigation is
// driven by App.vue watching session state so every entry point behaves alike.
import { ref } from 'vue';
import type { Ref } from 'vue';
import { useToast } from 'openvue';
import { useSessionStore } from '@/stores';

export function useLogout(): { logout: () => Promise<boolean>; loggingOut: Ref<boolean> } {
  const session = useSessionStore();
  const toast = useToast();
  const loggingOut = ref(false);

  async function logout(): Promise<boolean> {
    if (loggingOut.value) return false;
    loggingOut.value = true;
    session.clearError();
    try {
      const ok = await session.logout();
      if (!ok) {
        toast.add({
          severity: 'error',
          summary: 'Log out failed',
          detail: session.error?.message ?? 'Unable to log out',
          life: 5000,
        });
      }
      return ok;
    } finally {
      loggingOut.value = false;
    }
  }

  return { logout, loggingOut };
}
