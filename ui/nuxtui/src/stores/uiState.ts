import { defineStore } from 'pinia';
import { computed, reactive, ref, watch } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { sync } from '@/sync';
import type { OutboxRow, UiStateAddress, UiStateDoc } from '@/sync';
import type { JsonObject, JsonValue } from '../contracts/common';
import { applyColorMode } from '@/app/color-mode';
import { isConflictError, toJsonValue, toUiError } from './helpers';
import { withStepUp } from './step-up';
import {
  DEFAULT_LAYOUT,
  LAYOUT_ROW_KEY,
  UI_NAMESPACE_NAMES,
  editorStateKey,
  isValidUiKey,
  isValidUiNamespace,
  isValidUiScope,
  mergeLayout,
  mergePrefs,
  normalizeScope,
  parseWindowRecord,
  surfaceStateKey,
  uiAddressKey,
  windowRecordKey,
} from './uistate-core';
import type {
  LayoutState,
  PrefsState,
  WindowCloseIntent,
  WindowRecord,
} from './uistate-core';
import type { UiError } from './types';

// Generic UI-state store over the sync facade: observes all UI-state rows for
// this project's UI owner (`nuxtui`), exposes typed defaults (prefs/layout/
// windows/surfaces/editor) and optimistic writers. Reads never create rows;
// defaults are merged in memory. Writes go through the sync client
// (revision/patch/outbox owned by sync/ui-state). The synced ui.prefs.theme
// row is applied to Nuxt UI's @vueuse color mode through the color-mode bridge.

export type RailSide = 'left' | 'right';

export const useUiStateStore = defineStore('uiState', () => {
  const initialized = ref(false);
  /** Pending optimistic writes keyed by address (namespace|key|scope). */
  const pendingKeys = reactive(new Set<string>());
  const pendingCounts = new Map<string, number>();
  /** Last write error for each address (keyed namespace|key|scope). */
  const errors = ref<Record<string, UiError>>({});
  /** Subset of `errors` that are revision conflicts (409). */
  const conflictErrors = ref<Record<string, UiError>>({});

  const docs = useObservable(sync.observeUiState(), {
    initialValue: [] as UiStateDoc[],
    onError: (err: unknown) => {
      const ui = toUiError(err);
      errors.value = { ...errors.value, _observe: ui };
    },
  });

  const outboxObs = useObservable(sync.observeOutbox(), {
    initialValue: [] as OutboxRow[],
    onError: (err: unknown) => {
      const ui = toUiError(err);
      errors.value = { ...errors.value, _outbox: ui };
    },
  });

  const hydratedObs = useObservable(sync.observeUiStateHydrated(), { initialValue: false });
  /** True once the sync worker's initial UI-state read has completed. */
  const hydrated = computed<boolean>(() => hydratedObs.value ?? false);

  /** Failed UI-state outbox rows (paused group; recover via retry/discard). */
  const failedOutboxRows = computed<OutboxRow[]>(() =>
    (outboxObs.value ?? []).filter(
      (row) =>
        row.state === 'failed' &&
        (row.intentKind === 'uistate-patch' ||
          row.intentKind === 'uistate-put' ||
          row.group?.startsWith('ui:') === true),
    ),
  );

  async function retryFailedWrite(seq: number): Promise<boolean> {
    try {
      const ok = await sync.retryFailed(seq);
      if (ok) clearError('_outbox');
      return ok;
    } catch (err) {
      errors.value = { ...errors.value, _outbox: toUiError(err) };
      return false;
    }
  }

  async function discardFailedWrite(seq: number): Promise<boolean> {
    const ok = await sync.discardFailed(seq);
    if (!ok) return false;
    clearError('_outbox');
    try {
      await withStepUp(() => sync.readUiState({ replace: true }));
    } catch (err) {
      errors.value = { ...errors.value, _outbox: toUiError(err) };
    }
    return ok;
  }

  const rowMap = computed(() => {
    const map = new Map<string, UiStateDoc>();
    for (const doc of docs.value ?? []) {
      map.set(uiAddressKey(doc.namespace, doc.key, doc.scope), doc);
    }
    return map;
  });

  const rows = computed<UiStateDoc[]>(() => docs.value ?? []);

  function getRow(namespace: string, key: string, scope = 'ui'): UiStateDoc | undefined {
    return rowMap.value.get(uiAddressKey(namespace, key, scope));
  }

  function getValue<T>(namespace: string, key: string, scope = 'ui', defaultValue?: T): T | undefined {
    const row = getRow(namespace, key, scope);
    if (!row) return defaultValue;
    return row.value as unknown as T;
  }

  /** Reactive reader for one address (computed over the observed rows). */
  function observeRow<T>(
    namespace: string,
    key: string,
    scope = 'ui',
    defaultValue?: T,
  ) {
    return computed<T | undefined>(() => getValue<T>(namespace, key, scope, defaultValue));
  }

  // --- Typed namespaces ------------------------------------------------------

  const prefRowValues = computed<Record<string, JsonValue | undefined>>(() => {
    const out: Record<string, JsonValue | undefined> = {};
    for (const doc of rows.value) {
      if (doc.namespace === UI_NAMESPACE_NAMES.prefs && doc.scope === 'ui') {
        out[doc.key] = doc.value;
      }
    }
    return out;
  });

  /** Preferences merged over defaults (no rows are ever created by reading). */
  const prefs = computed<PrefsState>(() => mergePrefs(prefRowValues.value));

  const themePrefRow = computed(() =>
    getRow(UI_NAMESPACE_NAMES.prefs, 'theme', 'ui'),
  );

  // The synced ui.prefs.theme row is the single persisted owner; apply it to
  // Nuxt UI's @vueuse color mode whenever the row exists (no row -> OS default).
  watch(
    () => [themePrefRow.value !== undefined, prefs.value.theme] as const,
    ([hasThemePref, preference]) => {
      if (hasThemePref) applyColorMode(preference);
    },
    { immediate: true },
  );

  const layoutRow = computed<UiStateDoc | undefined>(() =>
    getRow(UI_NAMESPACE_NAMES.layout, LAYOUT_ROW_KEY, 'ui'),
  );

  /** Layout state merged over defaults. */
  const layout = computed<LayoutState>(() => mergeLayout(layoutRow.value?.value));

  /** Persisted window/instance records from ui.windows. */
  const windows = computed<WindowRecord[]>(() => {
    const out: WindowRecord[] = [];
    for (const doc of rows.value) {
      if (doc.namespace !== UI_NAMESPACE_NAMES.windows || doc.scope !== 'ui') continue;
      const record = parseWindowRecord(doc.value);
      if (record) out.push(record);
    }
    return out.sort((a, b) => (a.openedAt ?? 0) - (b.openedAt ?? 0));
  });

  const openWindows = computed<WindowRecord[]>(() => windows.value.filter((record) => record.open));

  function getSurfaceState<T>(
    surfaceId: string,
    contextScope = 'ui',
    defaultValue?: T,
  ): T | undefined {
    return getValue<T>(
      UI_NAMESPACE_NAMES.surfaces,
      surfaceStateKey(surfaceId),
      normalizeScope(contextScope),
      defaultValue,
    );
  }

  function getEditorState<T>(
    surfaceId: string,
    contextScope = 'ui',
    defaultValue?: T,
  ): T | undefined {
    return getValue<T>(
      UI_NAMESPACE_NAMES.editor,
      editorStateKey(surfaceId),
      normalizeScope(contextScope),
      defaultValue,
    );
  }

  // --- Generic writers -------------------------------------------------------

  function addressError(
    namespace: string,
    key: string,
    scope: string,
  ): UiError | null {
    if (!isValidUiNamespace(namespace)) {
      return { message: `Invalid UI-state namespace "${namespace}"`, code: 'validation' };
    }
    if (!isValidUiKey(key)) {
      return { message: `Invalid UI-state key "${key}"`, code: 'validation' };
    }
    if (!isValidUiScope(scope)) {
      return { message: `Invalid UI-state scope "${scope}"`, code: 'validation' };
    }
    return null;
  }

  function recordError(address: string, error: UiError): void {
    errors.value = { ...errors.value, [address]: error };
    if (isConflictError(error)) {
      conflictErrors.value = { ...conflictErrors.value, [address]: error };
    }
  }

  function clearAddressError(address: string): void {
    if (address in errors.value) {
      const next = { ...errors.value };
      delete next[address];
      errors.value = next;
    }
    if (address in conflictErrors.value) {
      const next = { ...conflictErrors.value };
      delete next[address];
      conflictErrors.value = next;
    }
  }

  async function runWrite(address: string, op: () => Promise<unknown>): Promise<boolean> {
    const count = pendingCounts.get(address) ?? 0;
    pendingCounts.set(address, count + 1);
    pendingKeys.add(address);
    try {
      await op();
      clearAddressError(address);
      return true;
    } catch (err) {
      recordError(address, toUiError(err));
      return false;
    } finally {
      const remaining = (pendingCounts.get(address) ?? 1) - 1;
      if (remaining <= 0) {
        pendingCounts.delete(address);
        pendingKeys.delete(address);
      } else {
        pendingCounts.set(address, remaining);
      }
    }
  }

  /** Write a whole UI-state value (creates with revision 0 when absent). */
  async function setValue(
    namespace: string,
    key: string,
    scope: string,
    value: unknown,
  ): Promise<boolean> {
    const normalizedScope = normalizeScope(scope);
    const invalid = addressError(namespace, key, normalizedScope);
    if (invalid) {
      recordError(uiAddressKey(namespace, key, normalizedScope), invalid);
      return false;
    }
    const address: UiStateAddress = { namespace, key, scope: normalizedScope };
    const addressKey = uiAddressKey(namespace, key, normalizedScope);
    let json: JsonValue;
    try {
      json = toJsonValue(value);
    } catch (err) {
      recordError(addressKey, toUiError(err));
      return false;
    }
    return runWrite(addressKey, () => sync.writeUiStateValue(address, json));
  }

  /**
   * Merge-patch a UI-state row through the single sync patch writer (creates
   * with a revision-0 put + sourcePatch metadata when the row is absent).
   */
  async function patchValue(
    namespace: string,
    key: string,
    scope: string,
    patch: JsonObject,
  ): Promise<boolean> {
    const normalizedScope = normalizeScope(scope);
    const invalid = addressError(namespace, key, normalizedScope);
    if (invalid) {
      recordError(uiAddressKey(namespace, key, normalizedScope), invalid);
      return false;
    }
    if (Object.keys(patch).length === 0) return true;
    const address: UiStateAddress = { namespace, key, scope: normalizedScope };
    const addressKey = uiAddressKey(namespace, key, normalizedScope);
    return runWrite(addressKey, () => sync.writeUiStatePatch(address, patch));
  }

  /** Delete one UI-state row. */
  async function removeRow(namespace: string, key: string, scope = 'ui'): Promise<boolean> {
    const normalizedScope = normalizeScope(scope);
    const invalid = addressError(namespace, key, normalizedScope);
    if (invalid) {
      recordError(uiAddressKey(namespace, key, normalizedScope), invalid);
      return false;
    }
    const address: UiStateAddress = { namespace, key, scope: normalizedScope };
    const addressKey = uiAddressKey(namespace, key, normalizedScope);
    return runWrite(addressKey, () => sync.deleteUiStateRow(address));
  }

  // --- Prefs -----------------------------------------------------------------

  function setPref(key: keyof PrefsState, value: unknown): Promise<boolean> {
    return setValue(UI_NAMESPACE_NAMES.prefs, String(key), 'ui', value);
  }

  /** Set several prefs (per-key rows); resolves true only when all writes accept. */
  async function setPrefs(patch: Partial<PrefsState>): Promise<boolean> {
    const entries = Object.entries(patch).filter(([, value]) => value !== undefined);
    if (entries.length === 0) return true;
    const results = await Promise.all(
      entries.map(([key, value]) => setPref(key as keyof PrefsState, value)),
    );
    return results.every(Boolean);
  }

  // --- Layout ----------------------------------------------------------------

  async function patchLayout(patch: JsonObject): Promise<boolean> {
    return patchValue(UI_NAMESPACE_NAMES.layout, LAYOUT_ROW_KEY, 'ui', patch);
  }

  function toggleRail(side: RailSide): Promise<boolean> {
    const current = layout.value;
    const open = side === 'left' ? current.leftRailOpen : current.rightRailOpen;
    return setRailOpen(side, !open);
  }

  function setRailOpen(side: RailSide, open: boolean): Promise<boolean> {
    return patchLayout(side === 'left' ? { leftRailOpen: open } : { rightRailOpen: open });
  }

  /** Set (or clear with null) the surface shown in a rail. */
  function setRailSurface(side: RailSide, surfaceId: string | null): Promise<boolean> {
    return patchLayout(
      side === 'left'
        ? { leftRailSurface: surfaceId }
        : { rightRailSurface: surfaceId },
    );
  }

  function setDockCollapsed(collapsed: boolean): Promise<boolean> {
    return patchLayout({ dockCollapsed: collapsed });
  }

  /** Merge a workspace preference key into layout.workspacePrefs (null deletes). */
  function setWorkspacePref(key: string, value: JsonValue): Promise<boolean> {
    return patchLayout({ workspacePrefs: { [key]: value } });
  }

  // --- Surfaces / windows / editor -------------------------------------------

  function setSurfaceState(
    surfaceId: string,
    contextScope: string,
    value: unknown,
  ): Promise<boolean> {
    return setValue(
      UI_NAMESPACE_NAMES.surfaces,
      surfaceStateKey(surfaceId),
      normalizeScope(contextScope),
      value,
    );
  }

  function patchSurfaceState(
    surfaceId: string,
    contextScope: string,
    patch: JsonObject,
  ): Promise<boolean> {
    return patchValue(
      UI_NAMESPACE_NAMES.surfaces,
      surfaceStateKey(surfaceId),
      normalizeScope(contextScope),
      patch,
    );
  }

  /**
   * Ensure a window record exists open. A missing row is created complete with
   * `open: true` and an `openedAt` timestamp; an existing row is merge-patched
   * to `open: true` so pinned `context`/`openedAt` are never rewritten.
   */
  async function recordWindowOpen(
    record: Omit<WindowRecord, 'open' | 'openedAt' | 'closeIntent'> & {
      open?: boolean;
      openedAt?: number;
    },
  ): Promise<boolean> {
    const key = windowRecordKey(record.surface, record.instanceKey);
    const existingRow = getRow(UI_NAMESPACE_NAMES.windows, key, 'ui');
    const existing = existingRow ? parseWindowRecord(existingRow.value) : null;
    if (existing) {
      const patch: JsonObject = { open: true };
      if (existing.host !== record.host) patch.host = record.host;
      return patchValue(UI_NAMESPACE_NAMES.windows, key, 'ui', patch);
    }
    const full: WindowRecord = {
      surface: record.surface,
      instanceKey: record.instanceKey,
      host: record.host,
      open: record.open ?? true,
      openedAt: record.openedAt ?? Date.now(),
    };
    if (record.context !== undefined) full.context = record.context;
    return setValue(UI_NAMESPACE_NAMES.windows, key, 'ui', full);
  }

  /**
   * Patch an existing window record; when absent the patch must include a host
   * so a complete record can be created.
   */
  async function updateWindow(
    surface: string,
    instanceKey: string,
    patch: Partial<WindowRecord>,
  ): Promise<boolean> {
    const key = windowRecordKey(surface, instanceKey);
    const existing = getRow(UI_NAMESPACE_NAMES.windows, key, 'ui');
    if (existing) {
      const cleanPatch: JsonObject = {};
      for (const [patchKey, patchValue] of Object.entries(patch)) {
        if (patchValue !== undefined) cleanPatch[patchKey] = patchValue as JsonValue;
      }
      return patchValue(UI_NAMESPACE_NAMES.windows, key, 'ui', cleanPatch);
    }
    if (typeof patch.host !== 'string' || patch.host.length === 0) {
      recordError(
        uiAddressKey(UI_NAMESPACE_NAMES.windows, key, 'ui'),
        { message: 'Window record requires a host to be created', code: 'validation' },
      );
      return false;
    }
    return recordWindowOpen({
      surface,
      instanceKey,
      host: patch.host,
      context: patch.context,
      open: patch.open ?? true,
      openedAt: patch.openedAt,
    });
  }

  /**
   * Idempotent tombstone close: absent rows are a no-op success; existing
   * rows stay in place with `open:false` (and optional close/dock intent) so
   * peers restore/hydrate skip them without a delete/NotFound race.
   */
  async function recordWindowClosed(
    surface: string,
    instanceKey: string,
    closeIntent?: WindowCloseIntent,
  ): Promise<boolean> {
    const key = windowRecordKey(surface, instanceKey);
    const existing = getRow(UI_NAMESPACE_NAMES.windows, key, 'ui');
    if (!existing) return true;
    return updateWindow(
      surface,
      instanceKey,
      closeIntent === undefined ? { open: false } : { open: false, closeIntent },
    );
  }

  function markWindowOpen(
    surface: string,
    instanceKey: string,
    open = true,
  ): Promise<boolean> {
    return updateWindow(surface, instanceKey, { open });
  }

  function recordEditorState(
    surfaceId: string,
    value: unknown,
    contextScope = 'ui',
  ): Promise<boolean> {
    return setValue(
      UI_NAMESPACE_NAMES.editor,
      editorStateKey(surfaceId),
      normalizeScope(contextScope),
      value,
    );
  }

  // --- Errors / lifecycle ----------------------------------------------------

  function errorFor(namespace: string, key: string, scope = 'ui'): UiError | null {
    return errors.value[uiAddressKey(namespace, key, normalizeScope(scope))] ?? null;
  }

  /** Clear one address error or all UI-state errors when key is omitted. */
  function clearError(key?: string): void {
    if (key === undefined) {
      errors.value = {};
      conflictErrors.value = {};
      return;
    }
    clearAddressError(key);
  }

  /** Subscribe is established at setup via useObservable; init marks readiness. */
  function init(): void {
    initialized.value = true;
  }

  return {
    // state
    initialized,
    hydrated,
    pendingKeys,
    errors,
    conflictErrors,
    // typed views
    rows,
    prefs,
    layout,
    windows,
    openWindows,
    rowMap,
    failedOutboxRows,
    // readers
    getRow,
    getValue,
    observeRow,
    getSurfaceState,
    getEditorState,
    errorFor,
    // generic writers
    init,
    setValue,
    patchValue,
    removeRow,
    clearError,
    retryFailedWrite,
    discardFailedWrite,
    // prefs/layout
    setPref,
    setPrefs,
    toggleRail,
    setRailOpen,
    setRailSurface,
    setDockCollapsed,
    setWorkspacePref,
    // surfaces/windows/editor
    setSurfaceState,
    patchSurfaceState,
    recordWindowOpen,
    updateWindow,
    recordWindowClosed,
    markWindowOpen,
    recordEditorState,
  };
});

export type { LayoutState, PrefsState, WindowRecord };
export { DEFAULT_LAYOUT };
