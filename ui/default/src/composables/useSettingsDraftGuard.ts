// Shared settings draft registry + composable used by settings pages to
// register local drafts/save/discard handlers with SettingsView's route-leave
// close guard and the browser unload guard. Pure registry helpers are exported
// separately so tests can exercise multi-dirty Save/Discard/Stay logic without
// mounting the settings shell.
import { computed, getCurrentInstance, onBeforeUnmount, ref } from 'vue';
import type { ComputedRef } from 'vue';

export interface SettingsDraftController {
  /** Stable page key (settings tab slug or sub-form id). */
  id: string;
  /** Human label shown in the guard dialog. */
  label: string;
  /** Reactive dirty predicate; read inside computed to track dependencies. */
  dirty: () => boolean;
  /** Persist the draft; resolves true when the draft is clean afterwards. */
  save?: () => Promise<boolean>;
  /** Revert the draft to its baseline. */
  discard?: () => void;
}

export interface SettingsGuardSummary {
  id: string;
  label: string;
}

export interface SettingsSaveFailure {
  id: string;
  label: string;
  message: string;
}

// Module-level registry shared by SettingsView and kept-alive settings pages.
const controllers = new Map<string, SettingsDraftController>();
let snapshot: SettingsDraftController[] = [];
const registryVersion = ref(0);
const versionRef = computed(() => registryVersion.value);

function notify(): void {
  snapshot = [...controllers.values()];
  registryVersion.value += 1;
}

export function registerSettingsDraft(controller: SettingsDraftController): () => void {
  controllers.set(controller.id, controller);
  notify();
  return () => {
    const current = controllers.get(controller.id);
    if (current === controller) {
      controllers.delete(controller.id);
      notify();
    }
  };
}

/** Reactive list of currently dirty settings drafts. */
export const dirtySettingsDrafts: ComputedRef<SettingsDraftController[]> = computed(() => {
  void versionRef.value;
  return snapshot.filter((entry) => entry.dirty());
});

export function hasDirtySettingsDrafts(): boolean {
  return dirtySettingsDrafts.value.length > 0;
}

export function settingsGuardSummaries(): SettingsGuardSummary[] {
  return dirtySettingsDrafts.value.map((entry) => ({ id: entry.id, label: entry.label }));
}

/** Save every dirty draft in registration order; returns failures (empty = clean). */
export async function saveDirtySettingsDrafts(): Promise<SettingsSaveFailure[]> {
  const failed: SettingsSaveFailure[] = [];
  for (const entry of dirtySettingsDrafts.value) {
    if (!entry.save) {
      failed.push({
        id: entry.id,
        label: entry.label,
        message: 'This draft cannot be saved automatically',
      });
      continue;
    }
    try {
      const ok = await entry.save();
      if (!ok) {
        failed.push({ id: entry.id, label: entry.label, message: 'Save failed' });
      }
    } catch (err) {
      failed.push({
        id: entry.id,
        label: entry.label,
        message: err instanceof Error && err.message.length > 0 ? err.message : 'Save failed',
      });
    }
  }
  return failed;
}

/** Discard every dirty draft; returns the number reverted. */
export function discardDirtySettingsDrafts(): number {
  let count = 0;
  for (const entry of dirtySettingsDrafts.value) {
    entry.discard?.();
    count += 1;
  }
  return count;
}

/** Register the calling component's draft for the life of its setup scope. */
export function useSettingsDraftGuard(controller: SettingsDraftController): void {
  const unregister = registerSettingsDraft(controller);
  if (getCurrentInstance()) {
    onBeforeUnmount(unregister);
  }
}
