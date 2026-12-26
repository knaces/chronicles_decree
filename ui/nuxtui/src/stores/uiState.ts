import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { sync } from '@/sync';
import type { OutboxRow, QueuedMethodId, UiStateAddress, UiStateDoc } from '@/sync';
import type { JsonObject, JsonValue } from '../contracts/common';
import { applyColorMode, applyLook } from '@/app/color-mode';
import { toJsonValue, toUiError } from './helpers';
import { withStepUp } from './step-up';
import {
  UI_NAMESPACE_NAMES,
  isValidUiKey,
  isValidUiNamespace,
  isValidUiScope,
  mergePrefs,
  normalizeScope,
  parseWindowRecord,
  uiAddressKey,
  windowRecordKey,
} from './uistate-core';
import type {
  PrefsState,
  WindowCloseIntent,
  WindowRecord,
} from './uistate-core';
import type { UiError } from './types';

// Generic UI-state store over the sync facade: observes all UI-state rows for
// this project's UI owner (`nuxtui`), exposes typed defaults (prefs/
// windows) and optimistic writers. Reads never create rows;
// defaults are merged in memory. Writes go through the sync client
// (revision/patch/outbox owned by sync/ui-state). The synced ui.prefs.theme
// row is applied to Nuxt UI's @vueuse color mode through the color-mode bridge.

/** What the user was saving, per queued RPC method. */
const SAVE_LABELS: Record<QueuedMethodId, string> = {
  'library.favorite.set': 'Favorite mark',
  'profile.config.patch': 'Profile settings',
  'profile.regex.put': 'Regex rules',
  'library.universes.update': 'Universe',
  'library.universes.delete': 'Deleting a universe',
  'library.characters.update': 'Character',
  'library.characters.delete': 'Deleting a character',
  'library.lorebooks.update': 'Lorebook',
  'library.lorebooks.delete': 'Deleting a lorebook',
  'library.promptbook.update': 'Prompt',
  'library.promptbook.delete': 'Deleting a prompt',
  'library.quickReplies.update': 'Quick reply',
  'library.quickReplies.delete': 'Deleting a quick reply',
  'library.lorebooks.entries.update': 'Lorebook entry',
  'library.lorebooks.entries.delete': 'Deleting a lorebook entry',
  'library.lorebooks.entries.reorder': 'Lorebook entry order',
  'library.quickReplies.reorder': 'Quick reply order',
  'providers.connections.update': 'Connection',
  'providers.connections.delete': 'Deleting a connection',
  'chats.settings.update': 'Chat settings',
  'chats.party.update': 'Party',
  'chats.update': 'Chat name',
  'rows.update': 'Message',
  'rows.delete': 'Deleting a message',
  'rows.deleteRange': 'Deleting messages',
  'rows.move': 'Moving a message',
  'rows.hidden': 'Hiding a message from the prompt',
  'rows.variants.select': 'Message version',
  'rows.variants.remove': 'Deleting a message version',
  'images.update': 'Picture details',
  'images.move': 'Moving a picture',
  'images.anchor': 'Picture message',
  'images.delete': 'Deleting a picture',
  'images.groupDelete': 'Deleting a picture and its versions',
  'chats.lorebooks.update': 'Chat lorebook',
  'chats.lorebooks.delete': 'Deleting a chat lorebook',
  'chats.lorebooks.entries.update': 'Chat lorebook entry',
  'chats.lorebooks.entries.delete': 'Deleting a chat lorebook entry',
  'chats.starred.update': 'Note',
  'chats.starred.write': 'Note text',
  'chats.starred.delete': 'Deleting a starred note',
  'chats.starred.reorder': 'Starred note order',
  'chats.delete': 'Deleting a chat',
};

/** A write the queue gave up on; `save` names it when it was a save of a record. */
export type FailedWrite = OutboxRow & { save?: string };

function describeSave(row: OutboxRow): string | undefined {
  if (row.intentKind !== 'request' || !row.actionType) return undefined;
  const label = SAVE_LABELS[row.actionType as QueuedMethodId] ?? 'Save';
  const name = (row.payload?.body as { name?: unknown } | undefined)?.name;
  return typeof name === 'string' && name !== '' ? `${label}: ${name}` : label;
}

export const useUiStateStore = defineStore('uiState', () => {
  const initialized = ref(false);
  /** Last write error for each address (keyed namespace|key|scope). */
  const errors = ref<Record<string, UiError>>({});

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

  /** Failed UI-state writes, and failed saves no window waited for. */
  const failedOutboxRows = computed<FailedWrite[]>(() =>
    (outboxObs.value ?? [])
      .filter((row) => row.state === 'failed' && row.intentKind !== 'action-stream')
      .map((row) => ({ ...row, save: describeSave(row) })),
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
    const saved = failedOutboxRows.value.find((row) => row.seq === seq && row.save);
    const ok = await sync.discardFailed(seq);
    if (!ok) return false;
    clearError('_outbox');
    try {
      await withStepUp<unknown>(() =>
        saved ? sync.rereadSaved(saved.group) : sync.readUiState({ replace: true }),
      );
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
  // Applied once the saved value is known, so a window keeps its last look until then.
  watch(
    () => (hydrated.value ? prefs.value.look : undefined),
    (look) => {
      if (look) applyLook(look);
    },
    { immediate: true },
  );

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
  }

  function clearAddressError(address: string): void {
    if (address in errors.value) {
      const next = { ...errors.value };
      delete next[address];
      errors.value = next;
    }
  }

  async function runWrite(address: string, op: () => Promise<unknown>): Promise<boolean> {
    try {
      await op();
      clearAddressError(address);
      return true;
    } catch (err) {
      recordError(address, toUiError(err));
      return false;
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

  // --- Prefs -----------------------------------------------------------------

  function setPref(key: keyof PrefsState, value: unknown): Promise<boolean> {
    return setValue(UI_NAMESPACE_NAMES.prefs, String(key), 'ui', value);
  }

  // --- Windows ----------------------------------------------------------------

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
    if (!getRow(UI_NAMESPACE_NAMES.windows, key, 'ui')) return true;
    return patchValue(
      UI_NAMESPACE_NAMES.windows,
      key,
      'ui',
      closeIntent === undefined ? { open: false } : { open: false, closeIntent },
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
    errors,
    // typed views
    rows,
    prefs,
    windows,
    openWindows,
    failedOutboxRows,
    // readers
    getRow,
    getValue,
    errorFor,
    // generic writers
    init,
    setValue,
    patchValue,
    clearError,
    retryFailedWrite,
    discardFailedWrite,
    // prefs
    setPref,
    // windows
    recordWindowOpen,
    recordWindowClosed,
  };
});

export type { PrefsState, WindowRecord };
