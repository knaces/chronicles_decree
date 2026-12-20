import { computed, nextTick, ref } from 'vue';
import type { ComputedRef, Ref } from 'vue';
import type { JsonObject } from '@/contracts/common';
import { useSettingsStore } from '@/stores';
import type { UiError } from '@/stores';
import { isConflictUiError } from './settings-helpers';

// Small composable for profile settings-group saves: tracks saving/conflict
// state, surfaces the settings store's inline error for one group key, and
// provides Reload/Overwrite handling for optimistic-concurrency conflicts.

export interface GroupApi<T> {
  saving: Ref<boolean>;
  reloading: Ref<boolean>;
  conflict: Ref<boolean>;
  error: ComputedRef<UiError | null>;
  submit: (patch: JsonObject) => Promise<T | null>;
  reload: () => Promise<void>;
  overwrite: (patch: JsonObject) => Promise<T | null>;
}

export function useGroupApi<T>(options: {
  errorKey: string;
  apply: (patch: JsonObject) => Promise<T | null>;
  reload: () => Promise<unknown>;
}): GroupApi<T> {
  const settings = useSettingsStore();
  const saving = ref(false);
  const reloading = ref(false);
  const conflict = ref(false);
  const error = computed<UiError | null>(() => settings.errorFor(options.errorKey));

  async function submit(patch: JsonObject): Promise<T | null> {
    if (saving.value) return null;
    saving.value = true;
    conflict.value = false;
    try {
      const res = await options.apply(patch);
      if (res === null && isConflictUiError(settings.errorFor(options.errorKey))) {
        conflict.value = true;
      }
      return res;
    } finally {
      saving.value = false;
    }
  }

  async function reload(): Promise<void> {
    reloading.value = true;
    try {
      await options.reload();
      await nextTick();
      conflict.value = false;
    } finally {
      reloading.value = false;
    }
  }

  async function overwrite(patch: JsonObject): Promise<T | null> {
    conflict.value = false;
    await reload();
    return submit(patch);
  }

  return { saving, reloading, conflict, error, submit, reload, overwrite };
}
