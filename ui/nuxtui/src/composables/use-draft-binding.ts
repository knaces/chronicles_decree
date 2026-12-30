// Shared feature-layer draft binding over the drafts store: target-aware
// opening (create drafts from `emptyValue` at revision 0, existing drafts from
// the loaded entity), optional channel-scoped draft keys, revision-guarded
// snapshot refresh that ignores stale mirrors, reactive state slice with
// immutable setValue/update, save/create/update hooks, built-in cancel leave
// guard (rare clean snapshot / discard), and clean close on target switch or
// unmount. Library and connection editors are thin domain adapters over this
// module; their value/echo/adopt converters stay domain-side. The lifecycle-free
// controller core is reused by `useMultiDraftBinding` for collections of
// channel-scoped draft targets.

import { computed, onBeforeUnmount, watch } from 'vue';
import type { ComputedRef } from 'vue';
import { provideDraftKey } from '@/composables/use-unfinished-text';
import { draftKey, useDraftsStore } from '@/stores';
import type {
  DraftAuto,
  DraftConflict,
  DraftEcho,
  DraftSaveResult,
  DraftState,
  UiError,
} from '@/stores';

export interface DraftBindingTarget {
  /** Draft id: existing record id or synthetic create id; '' when no target. */
  draftId: string;
  /** Existing record id (`''` while creating). */
  entityId: string;
  creating: boolean;
  /** Optional draft channel (`draftKey` channel; omit for the default). */
  channel?: string;
}

export interface DraftBindingSource<T, E extends { revision: number }> {
  kind: string;
  target: ComputedRef<DraftBindingTarget | null>;
  entity: ComputedRef<E | null>;
  toValue(entity: E): T;
  emptyValue?: () => T;
  /** Optional meaning-level equality for dirty tracking. */
  equals?: (value: T, baseline: T) => boolean;
  /** Optional conflict/server entity transform; omit to use the store default. */
  adopt?: (current: unknown) => DraftEcho<T> | null;
  load?: () => Promise<DraftEcho<T>>;
  /** The draft saves by itself; its host runs `useAutoSave`. */
  auto?: DraftAuto<T>;
  /** Save hook for non-create targets (library editors). */
  save?: (value: T, expectedRevision: number) => Promise<DraftEcho<T>>;
  /** Create hook for creating targets; the returned id is passed to onCreated. */
  create?: (value: T) => Promise<{ id: string; echo: DraftEcho<T> }>;
  /** Update hook for existing targets when no save hook is supplied. */
  update?: (id: string, value: T, expectedRevision: number) => Promise<DraftEcho<T>>;
  /** Called after a create save succeeds and its create draft closes. */
  onCreated?: (id: string) => void;
  /** Rejection message used when a save runs without a target. */
  missingTargetMessage?: string;
}

export interface DraftBinding<T> {
  key: ComputedRef<string>;
  target: ComputedRef<DraftBindingTarget | null>;
  creating: ComputedRef<boolean>;
  entityId: ComputedRef<string>;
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

export interface DraftBindingController<T> extends DraftBinding<T> {
  /** Sync the current target/entity snapshot, closing a clean previous target draft on switch. */
  sync(previousTarget: DraftBindingTarget | null): void;
  /** Close the current target's draft when present and clean. */
  closeClean(): void;
}

export function createDraftBindingController<T, E extends { revision: number }>(
  source: DraftBindingSource<T, E>,
): DraftBindingController<T> {
  const drafts = useDraftsStore();
  const target = source.target;

  const key = computed<string>(() =>
    target.value
      ? draftKey(source.kind, target.value.draftId, target.value.channel)
      : '',
  );
  const creating = computed<boolean>(() => target.value?.creating === true);
  const entityId = computed<string>(() =>
    target.value && !target.value.creating ? target.value.entityId : '',
  );

  let lastCreatedId: string | null = null;

  function saveHandler(value: T, expectedRevision: number): Promise<DraftEcho<T>> {
    const current = target.value;
    if (!current) {
      return Promise.reject({
        message: source.missingTargetMessage ?? 'No draft target is selected.',
        code: 'missing',
      });
    }
    if (current.creating) {
      if (!source.create) {
        return Promise.reject({
          message: 'This draft target does not support creation.',
          code: 'no_save_handler',
        });
      }
      return source.create(value).then((created) => {
        lastCreatedId = created.id;
        return created.echo;
      });
    }
    if (source.save) return source.save(value, expectedRevision);
    if (source.update) return source.update(current.entityId, value, expectedRevision);
    return Promise.reject({
      message: 'This draft target does not support saving.',
      code: 'no_save_handler',
    });
  }

  function openTarget(current: DraftBindingTarget, value: T, revision: number): void {
    if (!current.draftId) return;
    drafts.open<T>({
      kind: source.kind,
      id: current.draftId,
      ...(current.channel !== undefined ? { channel: current.channel } : {}),
      value,
      revision,
      save: saveHandler,
      ...(source.equals ? { equals: source.equals } : {}),
      ...(source.adopt ? { adopt: (currentValue) => source.adopt!(currentValue) } : {}),
      ...(source.auto ? { auto: source.auto } : {}),
      ...(source.load ? { load: () => source.load!() } : {}),
    });
  }

  function openEntity(current: DraftBindingTarget, entity: E): void {
    openTarget(current, source.toValue(entity), entity.revision);
  }

  function openCreate(current: DraftBindingTarget): void {
    if (!source.emptyValue) {
      throw new Error('Draft binding create target requires an emptyValue() source hook.');
    }
    openTarget(current, source.emptyValue(), 0);
  }

  function sync(previousTarget: DraftBindingTarget | null): void {
    const current = target.value;
    const currentKey =
      current && current.draftId
        ? draftKey(source.kind, current.draftId, current.channel)
        : '';
    if (previousTarget?.draftId) {
      const previousKey = draftKey(source.kind, previousTarget.draftId, previousTarget.channel);
      if (
        previousKey !== currentKey &&
        drafts.drafts[previousKey] &&
        !drafts.isDirty(previousKey)
      ) {
        drafts.close(previousKey);
      }
    }
    if (!current || !current.draftId) return;
    if (current.creating) {
      openCreate(current);
      return;
    }
    const entity = source.entity.value;
    if (!entity) return;
    const existing = drafts.drafts[currentKey];
    if (!existing) {
      openEntity(current, entity);
      return;
    }
    // Ignore stale mirror snapshots older than the draft's baseline revision.
    // Re-open refreshes the bound save/load/adopt handlers and outside logic
    // adopts clean drafts / holds dirty drafts with a stale marker.
    if (entity.revision >= existing.revision) {
      openEntity(current, entity);
    }
  }

  function closeClean(): void {
    const currentKey = key.value;
    if (currentKey && drafts.drafts[currentKey] && !drafts.isDirty(currentKey)) {
      drafts.close(currentKey);
    }
  }

  const state = computed<DraftState<T> | undefined>(() => {
    const currentKey = key.value;
    if (!currentKey) return undefined;
    return drafts.drafts[currentKey] as DraftState<T> | undefined;
  });
  const value = computed<T | null>(() => (state.value ? state.value.value : null));
  const baseline = computed<T | null>(() => (state.value ? state.value.baseline : null));
  const revision = computed<number>(() => state.value?.revision ?? 0);
  const expectedRevision = computed<number>(() => state.value?.expectedRevision ?? 0);
  const dirty = computed<boolean>(() => Boolean(state.value && drafts.isDirty(key.value)));
  const saving = computed<boolean>(() => state.value?.saving ?? false);
  const error = computed<UiError | null>(() => state.value?.error ?? null);
  const conflict = computed<DraftConflict | null>(() => state.value?.conflict ?? null);
  const stale = computed<boolean>(() => state.value?.stale ?? false);

  function setValue(next: T | ((prev: T) => T)): void {
    const currentKey = key.value;
    if (!currentKey || !drafts.drafts[currentKey]) return;
    drafts.setValue<T>(currentKey, next);
  }

  function update(mutator: (prev: T) => T): void {
    const currentKey = key.value;
    if (!currentKey || !drafts.drafts[currentKey]) return;
    drafts.setValue<T>(currentKey, (prev) => mutator(prev));
  }

  function ensureOpen(): void {
    const currentKey = key.value;
    if (!currentKey || drafts.drafts[currentKey]) return;
    const current = target.value;
    if (!current || !current.draftId) return;
    if (current.creating) {
      openCreate(current);
      return;
    }
    const entity = source.entity.value;
    if (entity) openEntity(current, entity);
  }

  function ensureCleanSnapshot(snapshot: T, snapshotRevision: number): void {
    const currentKey = key.value;
    if (!currentKey || drafts.drafts[currentKey]) return;
    const current = target.value;
    if (!current || !current.draftId) return;
    openTarget(current, snapshot, snapshotRevision);
  }

  async function save(): Promise<DraftSaveResult> {
    const currentKey = key.value;
    if (!currentKey) return { ok: false, reason: 'missing' };
    const wasCreating = creating.value;
    const result = await drafts.save(currentKey);
    if (result.ok && wasCreating && lastCreatedId) {
      const createdId = lastCreatedId;
      lastCreatedId = null;
      if (drafts.drafts[currentKey]) drafts.close(currentKey, { discard: true });
      source.onCreated?.(createdId);
    } else if (!result.ok) {
      lastCreatedId = null;
    }
    return result;
  }

  function discard(): void {
    drafts.discard(key.value);
  }

  function close(options?: { discard?: boolean }): boolean {
    return drafts.close(key.value, options);
  }

  function clearError(): void {
    drafts.clearError(key.value);
  }

  async function cancel(): Promise<void> {
    const currentKey = key.value;
    if (!currentKey || saving.value) return;
    const snapshot = baseline.value;
    const snapshotRevision = revision.value;
    const proceed = await drafts.requestLeave([currentKey]);
    if (!proceed) return;
    if (!drafts.drafts[currentKey]) {
      if (snapshot !== null) ensureCleanSnapshot(snapshot, snapshotRevision);
    } else if (drafts.isDirty(currentKey)) {
      drafts.discard(currentKey);
    }
  }

  return {
    key,
    target,
    creating,
    entityId,
    state,
    value,
    baseline,
    revision,
    expectedRevision,
    dirty,
    saving,
    error,
    conflict,
    stale,
    setValue,
    update,
    save,
    overwrite: () => drafts.overwrite(key.value),
    reload: () => drafts.reload(key.value),
    discard,
    close,
    clearError,
    cancel,
    ensureOpen,
    ensureCleanSnapshot,
    sync,
    closeClean,
  };
}

export function useDraftBinding<T, E extends { revision: number }>(
  source: DraftBindingSource<T, E>,
): DraftBinding<T> {
  const controller = createDraftBindingController(source);
  provideDraftKey(controller.key);
  watch(
    [source.target, source.entity],
    (_current, previous) => {
      controller.sync(previous?.[0] ?? null);
    },
    { immediate: true },
  );
  onBeforeUnmount(() => {
    controller.closeClean();
  });
  return controller;
}
