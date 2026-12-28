// Shared "Use a different account" step-up flow for AuthView and StepUpDialog.
// Logs out through the logout store (which force-cancels any pending step-up
// prompt and resolves waiters false, even when logout fails or verification is
// busy); the page then loads anew at the login. The router is resolved from
// the installed component app so tests/mounts without a router stay inert.
import { getCurrentInstance, ref } from 'vue';
import type { Ref } from 'vue';
import type { Router } from 'vue-router';
import { errorMessage } from '@/shared/errors';
import { useLogoutStore, useSessionStore } from '@/stores';

function installedRouter(): Router | null {
  const instance = getCurrentInstance();
  if (!instance) return null;
  const router = instance.appContext.config.globalProperties.$router as Router | undefined;
  return router ?? null;
}

export interface StepUpAccountSwitch {
  submitting: Ref<boolean>;
  error: Ref<string | null>;
  useDifferentAccount: () => Promise<boolean>;
  clearError: () => void;
}

export function useStepUpAccountSwitch(): StepUpAccountSwitch {
  const session = useSessionStore();
  const logout = useLogoutStore();
  const router = installedRouter();
  const submitting = ref(false);
  const error = ref<string | null>(null);

  function clearError(): void {
    error.value = null;
  }

  async function useDifferentAccount(): Promise<boolean> {
    if (submitting.value) return false;
    submitting.value = true;
    error.value = null;
    try {
      if (!(await logout.logOut())) {
        error.value = session.error?.message ?? null;
        return false;
      }
      error.value = null;
      if (router) await router.replace('/login');
      return true;
    } catch (err) {
      error.value = errorMessage(err, 'Unable to log out.');
      return false;
    } finally {
      submitting.value = false;
    }
  }

  return { submitting, error, useDifferentAccount, clearError };
}
