// Feature-neutral config-form controller over the shared drafts store: one CAS
// draft per kind:id owning dirty/baseline/saving state, snapshot watch with
// external-adopt guard, local errors/sync token, footer error/save-disabled
// derivation, save/reload/overwrite/cancel, key-scoped leave guard request,
// and clean close on unmount. Domain controllers (profile tabs, system
// sections) are thin adapters passing typed hooks for CAS save payloads,
// echo/adopt mapping, loaded state, validation, field mutations, and
// post-save status effects.

import { computed, onBeforeUnmount, ref, watch } from 'vue';
import type { ComputedRef, Ref } from 'vue';
import type { FooterConflict } from '@/components/container/types';
import { useUnfinishedText } from '@/composables/use-unfinished-text';
import { draftKey, useDraftsStore } from '@/stores';
import type { DraftEcho, DraftSaveResult, DraftState, FieldIssue, UiError } from '@/stores';
import { cloneValue, isRecord, jsonEqual, toUiError } from '@/stores/helpers';
import { formatUiErrorText } from '@/shared/errors';

export { formatUiErrorText };

export interface ConfigFormSnapshot<V> {
  value: V;
  revision: number;
}

export interface ConfigFormSaveInput<V> {
  value: V;
  baseline: V;
  expectedRevision: number;
}

export interface ConfigFormSource<V extends Record<string, unknown>> {
  /** Meaning-level equality for dirty tracking; see DraftOpenInput.equals. */
  equals?: (value: V, baseline: V) => boolean;
  /** Draft kind (`draftKey(kind, id)`). */
  kind: string;
  /** Draft id within the kind. */
  id: string;
  /** True once the owning store holds the loaded server snapshot. */
  ready: () => boolean;
  /** Optional narrower gate for the snapshot watch (defaults to `ready`). */
  snapshotReady?: () => boolean;
  /** Load error object formatted through `formatUiErrorText` ('' while clean). */
  loadError: () => UiError | null;
  /** Current server snapshot mapped into draft shape; null when unavailable. */
  snapshot: () => ConfigFormSnapshot<V> | null;
  /** Build the CAS patch/create payload and return the mapped server echo. */
  save: (input: ConfigFormSaveInput<V>) => Promise<DraftEcho<V>>;
  /** Store-backed reload hook used by conflict Reload. */
  load?: () => Promise<DraftEcho<V>>;
  /** Optional revalidation hook: refetch the server snapshot without discarding content; throws on failure. */
  refresh?: () => Promise<void>;
  /** Map a conflict/server entity into the draft echo for Reload. */
  adopt?: (current: unknown) => DraftEcho<V> | null;
  /** Focused validation issues for the current draft vs baseline. */
  validate?: (value: V, baseline: V) => FieldIssue[];
  /** Override field-error grouping when the domain keeps only the first issue. */
  fieldErrors?: (issues: readonly FieldIssue[], value: V) => Record<string, string>;
  /** Custom setField mutation (default: flat cloned key assignment). */
  setField?: (prev: V, path: string, value: unknown) => V;
  /** Custom clearFields mutation (default: flat key deletion). */
  clearFields?: (prev: V, paths: readonly string[]) => V;
  /** Retry the initial store load; generic exposes it as `retryLoad`. */
  retryLoad?: () => Promise<void>;
  /** True when the domain clears local errors/sync token after save too. */
  syncControlsOnSave?: boolean;
  beforeSave?: () => void;
  afterSave?: (result: DraftSaveResult) => void | Promise<void>;
  beforeOverwrite?: () => void;
  afterOverwrite?: (result: DraftSaveResult) => void | Promise<void>;
  afterReload?: (result: DraftSaveResult) => void | Promise<void>;
  afterCancel?: () => void;
}

export interface ConfigFormController<V extends Record<string, unknown>> {
  readonly key: string;
  readonly ready: ComputedRef<boolean>;
  readonly loading: ComputedRef<boolean>;
  readonly loadError: ComputedRef<string>;
  readonly state: ComputedRef<DraftState<V> | undefined>;
  readonly value: ComputedRef<V>;
  readonly baseline: ComputedRef<V>;
  readonly dirty: ComputedRef<boolean>;
  readonly saving: ComputedRef<boolean>;
  readonly error: ComputedRef<UiError | null>;
  readonly conflict: ComputedRef<FooterConflict | null>;
  readonly stale: ComputedRef<boolean>;
  readonly refreshing: Ref<boolean>;
  readonly refreshError: Ref<string>;
  readonly validationIssues: ComputedRef<FieldIssue[]>;
  readonly fieldErrors: ComputedRef<Record<string, string>>;
  readonly footerError: ComputedRef<string>;
  readonly saveDisabled: ComputedRef<boolean>;
  readonly hasLocalErrors: ComputedRef<boolean>;
  readonly syncToken: Ref<number>;
  readonly localErrors: Ref<Record<string, string[]>>;
  retryLoad(): Promise<void>;
  refresh(): Promise<void>;
  save(): Promise<void>;
  reload(): Promise<void>;
  overwrite(): Promise<void>;
  cancel(): void;
  requestLeave(): Promise<boolean>;
  syncControls(): void;
  updateDraft(mutator: (prev: V) => V): void;
  replaceDraft(next: V): void;
  setField(path: string, value: unknown): void;
  resetField(path: string): void;
  clearFields(paths: readonly string[]): void;
  setLocalErrors(keyName: string, errors: readonly string[]): void;
  fieldError(path: string): string;
}

/** What the leave guard says instead of saving. */
const leaveProblem = (messages: readonly string[]): string =>
  messages.length > 0 ? `${[...new Set(messages)].join(' ')} Stay to fix it, or discard it.` : '';

export function useConfigForm<V extends Record<string, unknown>>(
  source: ConfigFormSource<V>,
): ConfigFormController<V> {
  const drafts = useDraftsStore();
  const key = draftKey(source.kind, source.id);
  const load = source.load;
  const adopt = source.adopt;
  const validate = source.validate;

  const ready = computed<boolean>(() => source.ready());
  const loadError = computed<string>(() => formatUiErrorText(source.loadError()));
  const loading = computed<boolean>(() => !ready.value && loadError.value.length === 0);

  const state = computed<DraftState<V> | undefined>(
    () => drafts.drafts[key] as DraftState<V> | undefined,
  );
  const value = computed<V>(() => {
    const current = state.value;
    return current && isRecord(current.value) ? (current.value as V) : ({} as V);
  });
  const baseline = computed<V>(() => {
    const current = state.value;
    return current && isRecord(current.baseline) ? (current.baseline as V) : ({} as V);
  });
  const dirty = computed<boolean>(() => Boolean(drafts.drafts[key]) && drafts.isDirty(key));
  const saving = computed<boolean>(() => state.value?.saving ?? false);
  const error = computed<UiError | null>(() => state.value?.error ?? null);
  const conflict = computed<FooterConflict | null>(() => {
    const current = state.value?.conflict;
    if (!current) return null;
    return { message: current.message, current: current.current };
  });
  const snapshot = computed<ConfigFormSnapshot<V> | null>(() => {
    const snapshotReady = source.snapshotReady ? source.snapshotReady() : ready.value;
    if (!snapshotReady) return null;
    return source.snapshot();
  });

  const stale = computed<boolean>(() => {
    if (!dirty.value) return false;
    const current = state.value;
    if (!current) return false;
    const remote = snapshot.value;
    if (!remote) return current.stale;
    // Truthful against the current server snapshot while dirty: differing
    // values or revision mark stale; reverting to the adopted baseline clears.
    return !jsonEqual(remote.value, current.baseline) || remote.revision !== current.revision;
  });

  const refreshing = ref(false);
  const refreshError = ref('');

  function openDraft(initial: ConfigFormSnapshot<V>): void {
    drafts.open<V>({
      kind: source.kind,
      id: source.id,
      value: initial.value,
      revision: initial.revision,
      save: (next, expectedRevision) =>
        source.save({ value: next, baseline: baseline.value, expectedRevision }),
      ...(load ? { load: () => load() } : {}),
      ...(source.equals ? { equals: source.equals } : {}),
      ...(validate
        ? { problem: (next, before) => leaveProblem(validate(next, before).map(({ message }) => message.trim())) }
        : {}),
      ...(adopt ? { adopt: (current: unknown) => adopt(current) } : {}),
    });
  }

  function syncSnapshot(current: ConfigFormSnapshot<V> | null): void {
    if (!current) return;
    const existing = drafts.drafts[key];
    if (!existing) {
      openDraft(current);
      return;
    }
    // Skip external adopt during an in-flight save so the server echo wins.
    if (existing.saving) return;
    drafts.external<V>(key, current.value, current.revision);
  }

  watch(
    snapshot,
    (current) => {
      syncSnapshot(current);
    },
    { immediate: true },
  );

  const validationIssues = computed<FieldIssue[]>(() =>
    validate ? validate(value.value, baseline.value) : [],
  );

  const fieldErrors = computed<Record<string, string>>(() => {
    if (source.fieldErrors) return source.fieldErrors(validationIssues.value, value.value);
    const out: Record<string, string> = {};
    for (const issue of validationIssues.value) {
      if (!issue.path) continue;
      const existing = out[issue.path];
      out[issue.path] = existing ? `${existing} ${issue.message}` : issue.message;
    }
    return out;
  });

  const localErrors = ref<Record<string, string[]>>({});
  const syncToken = ref(0);

  function syncControls(): void {
    localErrors.value = {};
    syncToken.value += 1;
  }

  function setLocalErrors(keyName: string, errors: readonly string[]): void {
    const filtered = errors
      .filter((entry): entry is string => typeof entry === 'string')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    const current = localErrors.value;
    if (filtered.length === 0) {
      if (!(keyName in current)) return;
      const next = { ...current };
      delete next[keyName];
      localErrors.value = next;
      return;
    }
    const previous = current[keyName];
    if (
      previous &&
      previous.length === filtered.length &&
      previous.every((entry, index) => entry === filtered[index])
    ) {
      return;
    }
    localErrors.value = { ...current, [keyName]: filtered };
  }

  const hasLocalErrors = computed<boolean>(() =>
    Object.values(localErrors.value).some((entries) => entries.length > 0),
  );

  // What a field could not put into the draft is lost with the page.
  useUnfinishedText(
    () => leaveProblem(Object.values(localErrors.value).flat()),
    ref(key),
  );

  function fieldError(path: string): string {
    return localErrors.value[path]?.[0] ?? fieldErrors.value[path] ?? '';
  }

  const footerError = computed<string>(() => {
    const parts: string[] = [];
    const serverMessage = formatUiErrorText(error.value);
    if (serverMessage.length > 0) parts.push(serverMessage);
    for (const issue of validationIssues.value) {
      const message = issue.message.trim();
      if (message.length > 0 && !parts.includes(message)) parts.push(message);
    }
    for (const entries of Object.values(localErrors.value)) {
      for (const message of entries) {
        if (message.length > 0 && !parts.includes(message)) parts.push(message);
      }
    }
    return parts.join(' ');
  });

  const saveDisabled = computed<boolean>(
    () =>
      !dirty.value ||
      saving.value ||
      validationIssues.value.length > 0 ||
      hasLocalErrors.value,
  );

  function updateDraft(mutator: (prev: V) => V): void {
    if (!drafts.drafts[key]) return;
    drafts.setValue<V>(key, (prev) =>
      mutator(isRecord(prev) ? (prev as V) : ({} as V)),
    );
  }

  function replaceDraft(next: V): void {
    if (!drafts.drafts[key]) return;
    drafts.setValue<V>(key, next);
  }

  function setField(path: string, next: unknown): void {
    const patchField = source.setField;
    updateDraft((prev) => {
      const base = isRecord(prev) ? prev : ({} as V);
      if (patchField) return patchField(base, path, next);
      return { ...base, [path]: cloneValue(next) } as V;
    });
  }

  function clearFields(paths: readonly string[]): void {
    const clear = source.clearFields;
    updateDraft((prev) => {
      const base = isRecord(prev) ? prev : ({} as V);
      if (clear) return clear(base, paths);
      if (paths.length === 0) return base;
      const out: Record<string, unknown> = { ...base };
      for (const path of paths) delete out[path];
      return out as V;
    });
  }

  function resetField(path: string): void {
    clearFields([path]);
  }

  async function retryLoad(): Promise<void> {
    if (source.retryLoad) await source.retryLoad();
  }

  let refreshInFlight: Promise<void> | null = null;

  // Manual/mount revalidation: refetch the server snapshot without touching
  // local draft value, local invalid text, or syncToken; clean drafts adopt
  // the refreshed snapshot through the guarded sync, dirty drafts keep local
  // edits and become stale. Failures surface as inline refreshError while the
  // loaded content stays mounted.
  function refresh(): Promise<void> {
    const run = source.refresh;
    if (!run) return Promise.resolve();
    if (refreshInFlight) return refreshInFlight;
    refreshing.value = true;
    refreshError.value = '';
    refreshInFlight = (async () => {
      try {
        await run();
        syncSnapshot(snapshot.value);
      } catch (err) {
        refreshError.value = formatUiErrorText(toUiError(err));
      } finally {
        refreshing.value = false;
        refreshInFlight = null;
      }
    })();
    return refreshInFlight;
  }

  async function save(): Promise<void> {
    if (saveDisabled.value) return;
    source.beforeSave?.();
    const result = await drafts.save(key);
    if (result.ok) refreshError.value = '';
    if (source.syncControlsOnSave) syncControls();
    await source.afterSave?.(result);
  }

  async function overwrite(): Promise<void> {
    if (saving.value || validationIssues.value.length > 0 || hasLocalErrors.value) return;
    source.beforeOverwrite?.();
    const result = await drafts.overwrite(key);
    if (result.ok) {
      refreshError.value = '';
      syncControls();
    }
    await source.afterOverwrite?.(result);
  }

  async function reload(): Promise<void> {
    const result = await drafts.reload(key);
    if (result.ok) {
      refreshError.value = '';
      syncControls();
    }
    await source.afterReload?.(result);
  }

  function cancel(): void {
    if (saving.value) return;
    drafts.discard(key);
    refreshError.value = '';
    source.afterCancel?.();
    syncControls();
  }

  function requestLeave(): Promise<boolean> {
    return drafts.requestLeave([key]);
  }

  onBeforeUnmount(() => {
    if (drafts.drafts[key] && !drafts.isDirty(key)) {
      drafts.close(key);
    }
  });

  return {
    key,
    ready,
    loading,
    loadError,
    state,
    value,
    baseline,
    dirty,
    saving,
    error,
    conflict,
    stale,
    refreshing,
    refreshError,
    validationIssues,
    fieldErrors,
    footerError,
    saveDisabled,
    hasLocalErrors,
    syncToken,
    localErrors,
    retryLoad,
    refresh,
    save,
    reload,
    overwrite,
    cancel,
    requestLeave,
    syncControls,
    updateDraft,
    replaceDraft,
    setField,
    resetField,
    clearFields,
    setLocalErrors,
    fieldError,
  };
}
