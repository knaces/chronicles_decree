// Shared settings/page leave guard: close/back action with the Save/Discard/
// Stay dialog, route-leave interception, and beforeunload guard over the
// shared settings draft registry. Used by SettingsView (page and overlay
// hosts) and the top-level page scaffold so every settings-like page protects
// drafts the same way.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { onBeforeRouteLeave, useRouter } from 'vue-router';
import type { ComputedRef, Ref } from 'vue';
import {
  discardDirtySettingsDrafts,
  hasDirtySettingsDrafts,
  saveDirtySettingsDrafts,
  settingsGuardSummaries,
} from './useSettingsDraftGuard';
import type { SettingsGuardSummary } from './useSettingsDraftGuard';

export interface PageLeaveGuardOptions {
  /** Runs after a clean close or after Save/Discard resolves the guard. */
  close: () => void | Promise<void>;
  /** Guard dialog label when closing via the page close/back button. */
  closeLabel?: string;
  /** Guard dialog label when leaving via router navigation. */
  leaveLabel?: string;
  /** Overlay hosts are not route owners; skip route-leave interception. */
  skipRouteLeave?: boolean;
}

export interface PageLeaveGuardApi {
  guardOpen: Ref<boolean>;
  guardBusy: Ref<boolean>;
  guardError: Ref<string | null>;
  guardActionLabel: Ref<string>;
  guardSummaries: ComputedRef<SettingsGuardSummary[]>;
  closePage: () => void;
  requestLeave: (action: () => void | Promise<void>, label?: string) => void;
  saveAndContinue: () => Promise<void>;
  discardAndContinue: () => void;
  stay: () => void;
}

export function usePageLeaveGuard(options: PageLeaveGuardOptions): PageLeaveGuardApi {
  const router = useRouter();
  const guardOpen = ref(false);
  const guardBusy = ref(false);
  const guardError = ref<string | null>(null);
  const guardActionLabel = ref(options.leaveLabel ?? 'Leaving page');
  const guardSummaries = computed(() => settingsGuardSummaries());
  let pendingAction: (() => void | Promise<void>) | null = null;
  let bypassLeaveGuard = false;

  function requestLeave(
    action: () => void | Promise<void>,
    label = options.leaveLabel ?? 'Leaving page',
  ): void {
    if (!hasDirtySettingsDrafts()) {
      void action();
      return;
    }
    pendingAction = action;
    guardActionLabel.value = label;
    guardError.value = null;
    guardOpen.value = true;
  }

  async function runPendingAction(): Promise<void> {
    const action = pendingAction;
    pendingAction = null;
    guardOpen.value = false;
    guardBusy.value = false;
    guardError.value = null;
    if (action) await action();
  }

  async function saveAndContinue(): Promise<void> {
    if (guardBusy.value) return;
    guardBusy.value = true;
    guardError.value = null;
    const failures = await saveDirtySettingsDrafts();
    if (failures.length > 0) {
      guardBusy.value = false;
      guardError.value = failures
        .map((entry) => `${entry.label}: ${entry.message}`)
        .join('; ');
      return;
    }
    await runPendingAction();
  }

  function discardAndContinue(): void {
    if (guardBusy.value) return;
    discardDirtySettingsDrafts();
    void runPendingAction();
  }

  function stay(): void {
    pendingAction = null;
    guardOpen.value = false;
    guardError.value = null;
  }

  function closePage(): void {
    requestLeave(options.close, options.closeLabel ?? 'Closing page');
  }

  onBeforeRouteLeave((to) => {
    if (options.skipRouteLeave) return true;
    if (bypassLeaveGuard) return true;
    if (!hasDirtySettingsDrafts()) return true;
    requestLeave(() => {
      bypassLeaveGuard = true;
      void router.push(to.fullPath).finally(() => {
        bypassLeaveGuard = false;
      });
    }, options.leaveLabel ?? 'Leaving page');
    return false;
  });

  function onBeforeUnload(event: BeforeUnloadEvent): void {
    if (!hasDirtySettingsDrafts()) return;
    event.preventDefault();
    event.returnValue = '';
  }

  onMounted(() => {
    if (typeof window !== 'undefined') window.addEventListener('beforeunload', onBeforeUnload);
  });

  onBeforeUnmount(() => {
    if (typeof window !== 'undefined') window.removeEventListener('beforeunload', onBeforeUnload);
  });

  return {
    guardOpen,
    guardBusy,
    guardError,
    guardActionLabel,
    guardSummaries,
    closePage,
    requestLeave,
    saveAndContinue,
    discardAndContinue,
    stay,
  };
}
