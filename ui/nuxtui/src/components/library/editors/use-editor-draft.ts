// Thin library-editor adapter over the shared draft binding: maps the
// entity-id/entity source into the shared target-aware binding and exposes the
// editor binding contract (including the built-in cancel leave guard).

import { computed } from 'vue';
import type { ComputedRef } from 'vue';
import { useDraftBinding } from '@/composables/use-draft-binding';
import type { DraftBindingTarget } from '@/composables/use-draft-binding';
import type {
  DraftConflict,
  DraftEcho,
  DraftSaveResult,
  DraftState,
} from '@/stores';
import type { UiError } from '@/stores/types';

export interface EditorDraftSource<T, E extends { revision: number }> {
  kind: string;
  entityId: ComputedRef<string>;
  entity: ComputedRef<E | null>;
  toValue(entity: E): T;
  adopt(current: unknown): DraftEcho<T> | null;
  save(value: T, expectedRevision: number): Promise<DraftEcho<T>>;
  load?: () => Promise<DraftEcho<T>>;
}

export interface EditorDraftBinding<T> {
  key: ComputedRef<string>;
  state: ComputedRef<DraftState<T> | undefined>;
  value: ComputedRef<T | null>;
  baseline: ComputedRef<T | null>;
  revision: ComputedRef<number>;
  expectedRevision: ComputedRef<number>;
  dirty: ComputedRef<boolean>;
  saving: ComputedRef<boolean>;
  error: ComputedRef<UiError | null>;
  conflict: ComputedRef<DraftConflict | null>;
  stale: ComputedRef<boolean>;
  setValue(next: T | ((prev: T) => T)): void;
  update(mutator: (prev: T) => T): void;
  save(): Promise<DraftSaveResult>;
  overwrite(): Promise<DraftSaveResult>;
  reload(): Promise<DraftSaveResult>;
  discard(): void;
  close(options?: { discard?: boolean }): boolean;
  clearError(): void;
  cancel(): Promise<void>;
  /** Recreate a clean draft from the current entity when the store lacks one. */
  ensureOpen(): void;
  /** Recreate a clean draft from an explicit baseline snapshot when missing. */
  ensureCleanSnapshot(value: T, revision: number): void;
}

export function useEditorDraft<T, E extends { revision: number }>(
  source: EditorDraftSource<T, E>,
): EditorDraftBinding<T> {
  const target = computed<DraftBindingTarget | null>(() => ({
    draftId: source.entityId.value,
    entityId: source.entityId.value,
    creating: false,
  }));
  const binding = useDraftBinding<T, E>({
    kind: source.kind,
    target,
    entity: source.entity,
    toValue: (entity) => source.toValue(entity),
    adopt: (current) => source.adopt(current),
    save: (value, expectedRevision) => source.save(value, expectedRevision),
    ...(source.load ? { load: () => source.load!() } : {}),
  });

  return {
    key: binding.key,
    state: binding.state,
    value: binding.value,
    baseline: binding.baseline,
    revision: binding.revision,
    expectedRevision: binding.expectedRevision,
    dirty: binding.dirty,
    saving: binding.saving,
    error: binding.error,
    conflict: binding.conflict,
    stale: binding.stale,
    setValue: binding.setValue,
    update: binding.update,
    save: binding.save,
    overwrite: binding.overwrite,
    reload: binding.reload,
    discard: binding.discard,
    close: binding.close,
    clearError: binding.clearError,
    cancel: binding.cancel,
    ensureOpen: binding.ensureOpen,
    ensureCleanSnapshot: binding.ensureCleanSnapshot,
  };
}
