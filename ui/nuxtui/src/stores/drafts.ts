import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { cloneValue, isConflictError, jsonEqual, toUiError } from './helpers';
import { useSessionStore } from './session';
import type { UiError } from './types';
import { ownKey } from '@/shared/ui-id';

// Shared draft controller (one draft per kind:id(:channel) in this window).
// Generic over the edited value: consumers register the save/load/adopt
// transforms; the store owns dirty tracking, in-flight save blocking, server
// echo adoption, edits-during-save retention, inline error/conflict state, and
// the single pending leave guard (Save/Save all, Discard/Discard all, Stay).

export const DEFAULT_DRAFT_CHANNEL = 'main';

/** Draft key: `kind:id` for the default channel, `kind:id:channel` otherwise. */
export function draftKey(
  kind: string,
  id: string,
  channel: string = DEFAULT_DRAFT_CHANNEL,
): string {
  return channel === DEFAULT_DRAFT_CHANNEL ? `${kind}:${id}` : `${kind}:${id}:${channel}`;
}

/** Server echo returned by a bound save/load function. */
export interface DraftEcho<T = unknown> {
  value: T;
  revision: number;
}

/** Captured 409 conflict: server `current` entity plus its revision when present. */
export interface DraftConflict {
  current: unknown;
  message: string;
  code: string;
  requestId?: string;
  revision: number | null;
}

export interface DraftState<T = unknown> {
  key: string;
  kind: string;
  id: string;
  channel: string;
  baseline: T;
  value: T;
  /** Server revision of the baseline snapshot (sent as expected_revision). */
  revision: number;
  /** Revision next normal save will submit (always equals revision today). */
  expectedRevision: number;
  saving: boolean;
  saveSeq: number;
  error: UiError | null;
  conflict: DraftConflict | null;
  stale: boolean;
}

export interface DraftOpenInput<T = unknown> {
  kind: string;
  id: string;
  channel?: string;
  /** Initial server entity value. */
  value: T;
  revision: number;
  /** Persist a snapshot and return the server echo `{value, revision}`. */
  save: (value: T, expectedRevision: number) => Promise<DraftEcho<T>>;
  /** Optional refetch used by reload() when no adopt/current snapshot applies. */
  load?: () => Promise<DraftEcho<T>>;
  /** Optional transform from a conflict/server entity to the draft value. */
  adopt?: (current: unknown) => DraftEcho<T> | null;
  /** Optional meaning-level equality for dirty tracking (default: deep JSON
   * equality), e.g. an unset leaf equals its spelled-out default. */
  equals?: (value: T, baseline: T) => boolean;
  /** What keeps this value from being saved, '' for nothing. The leave guard asks
   * it before a save, also when the form of the draft is closed by then. */
  problem?: (value: T, baseline: T) => string;
  /** The draft saves by itself (`use-auto-save.ts`). */
  auto?: DraftAuto<T>;
}

/**
 * What a draft that saves by itself needs. Nobody is asked about it: a change
 * from elsewhere joins what is edited here, and leaving saves it.
 */
export interface DraftAuto<T = unknown> {
  /** `mine`, edited from `base`, on top of what `base` has become. */
  merge: (base: T, mine: T, theirs: T) => T;
  /** The value without what cannot be saved yet, such as a trigger still empty. */
  savable?: (value: T, baseline: T) => T;
}

export type DraftSaveReason =
  | 'missing'
  | 'saving'
  | 'clean'
  | 'no-save'
  | 'no-conflict'
  | 'no-revision';

export interface DraftSaveResult {
  ok: boolean;
  reason?: DraftSaveReason;
  error?: UiError;
  conflict?: DraftConflict;
}

export interface PendingGuardState {
  keys: string[];
  mode: 'single' | 'multiple';
  /** Saves already running are being waited for; nothing to decide yet. */
  waiting: boolean;
  busy: boolean;
  error: UiError | null;
}

type SaveFn = (value: unknown, expectedRevision: number) => Promise<DraftEcho<unknown>>;
type LoadFn = () => Promise<DraftEcho<unknown>>;
type AdoptFn = (current: unknown) => DraftEcho<unknown> | null;
interface Snapshot {
  value: unknown;
  revision: number;
}

function revisionOf(current: unknown): number | null {
  if (current && typeof current === 'object' && !Array.isArray(current)) {
    const revision = (current as { revision?: unknown }).revision;
    if (typeof revision === 'number' && Number.isFinite(revision)) return revision;
  }
  return null;
}

function failureOf(result: DraftSaveResult): UiError | null {
  if (result.ok) return null;
  if (result.reason === 'saving') {
    return { message: 'A save is already in progress for this draft.', code: 'saving' };
  }
  if (result.conflict) {
    const { message, code, current } = result.conflict;
    return { message, code, current };
  }
  return result.error ?? { message: 'Unable to save changes.', code: 'save_failed' };
}

let globalSaveSeq = 0;

/** Unsaved edits carried over this tab's reload when its session ended. */
const KEPT_EDITS_KEY = ownKey('nuxtui:kept-edits');

interface KeptEdits {
  accountId: string;
  drafts: Record<string, Pick<DraftState, 'baseline' | 'value' | 'revision'>>;
}

function readKeptEdits(accountId: string | undefined): KeptEdits | null {
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEPT_EDITS_KEY) ?? 'null') as KeptEdits | null;
    if (!kept || !accountId) return null;
    if (kept.accountId === accountId) return kept;
    sessionStorage.removeItem(KEPT_EDITS_KEY);
  } catch {
    // No session storage: nothing was kept.
  }
  return null;
}

export const useDraftsStore = defineStore('drafts', () => {
  const drafts = ref<Record<string, DraftState>>({});
  const saveFns = new Map<string, SaveFn>();
  const loadFns = new Map<string, LoadFn>();
  const adoptFns = new Map<string, AdoptFn>();
  /** Running saves by draft key, for the leave guard to wait on. */
  const runningSaves = new Map<string, Promise<DraftSaveResult>>();
  const equalsFns = new Map<string, (value: unknown, baseline: unknown) => boolean>();
  const autos = new Map<string, DraftAuto>();
  /** A change from elsewhere that came while a self-saving draft was being saved. */
  const arrived = new Map<string, Snapshot>();
  /** What a self-saving draft is being saved as, while `saving`. */
  const sent = new Map<string, unknown>();
  const problemFns = new Map<string, (value: unknown, baseline: unknown) => string>();

  function isDraftDirty(draft: DraftState): boolean {
    const differs = (from: unknown): boolean =>
      !jsonEqual(draft.value, from) && !equalsFns.get(draft.key)?.(draft.value, from);
    // Back to what is stored, while something else is on its way there, still has to be saved.
    return differs(draft.baseline) || (draft.saving && sent.has(draft.key) && differs(sent.get(draft.key)));
  }
  const latestSnapshots = new Map<string, Snapshot>();
  const session = useSessionStore();
  /** Dirty drafts are stored, so leaving the page loses nothing. */
  const kept = ref(false);

  /**
   * Store dirty drafts for the page that loads next in this tab; each is taken
   * up when its editor opens for the same account. Secret values are never
   * written to disk, so an unsaved one is lost.
   */
  function keepForReload(): void {
    const accountId = session.account?.id;
    if (!accountId || dirtyKeys.value.length === 0) return;
    const edits: KeptEdits = { accountId, drafts: { ...readKeptEdits(accountId)?.drafts } };
    for (const key of dirtyKeys.value) {
      const { kind, baseline, value, revision } = drafts.value[key]!;
      if (kind !== 'secret') edits.drafts[key] = { baseline, value, revision };
    }
    try {
      sessionStorage.setItem(KEPT_EDITS_KEY, JSON.stringify(edits));
      kept.value = true;
    } catch {
      // Not stored: the browser's own leave prompt still guards the edits.
    }
  }

  /** The profile leaves this browser: unsaved changes neither stay nor hold the page. */
  function letGo(): void {
    kept.value = true;
  }

  function takeKept(key: string): KeptEdits['drafts'][string] | undefined {
    const edits = readKeptEdits(session.account?.id);
    const edit = edits?.drafts[key];
    if (!edits || !edit) return undefined;
    delete edits.drafts[key];
    sessionStorage.setItem(KEPT_EDITS_KEY, JSON.stringify(edits));
    return edit;
  }

  /** Edits of this record, or of its pictures, wait for their editor to open. */
  function hasKeptEdits(id: string): boolean {
    const edits = id ? readKeptEdits(session.account?.id) : null;
    return Object.keys(edits?.drafts ?? {}).some((key) => key.split(':').includes(id));
  }

  const pendingGuard = ref<PendingGuardState | null>(null);
  let guardResolve: ((proceed: boolean) => void) | null = null;
  let guardPromise: Promise<boolean> | null = null;

  /** Typed text a draft cannot hold yet (invalid JSON), by the field showing it. */
  const unfinished = ref<Record<string, { key: string; message: string }>>({});

  /** `message` says what is wrong with the text; empty once it is in the draft. */
  function setUnfinished(field: string, key: string, message: string): void {
    if (!message && !unfinished.value[field]) return;
    const { [field]: _previous, ...rest } = unfinished.value;
    unfinished.value = message ? { ...rest, [field]: { key, message } } : rest;
  }

  const unfinishedText = (key: string): string =>
    Object.values(unfinished.value).find((text) => text.key === key)?.message ?? '';

  /** Why a draft must not be saved as it is; an unchanged one is not sent anyway. */
  function saveProblem(draft: DraftState): string {
    const text = unfinishedText(draft.key);
    if (text || !isDraftDirty(draft)) return text;
    return problemFns.get(draft.key)?.(draft.value, draft.baseline) ?? '';
  }

  /** Drafts that leaving would lose something of: unsaved values or unfinished text. */
  const dirtyKeys = computed<string[]>(() =>
    Object.values(drafts.value)
      .filter((draft) => isDraftDirty(draft) || unfinishedText(draft.key) !== '')
      .map((draft) => draft.key),
  );
  const hasDirty = computed<boolean>(() => dirtyKeys.value.length > 0);

  function updateDraft(key: string, patch: Partial<DraftState>): DraftState | null {
    const current = drafts.value[key];
    if (!current) return null;
    const next = { ...current, ...patch } as DraftState;
    drafts.value = { ...drafts.value, [key]: next };
    return next;
  }

  function externalSnapshot(key: string, value: unknown, revision: number): void {
    const current = drafts.value[key];
    if (!current) return;
    const snapshotValue = cloneValue(value);
    latestSnapshots.set(key, { value: cloneValue(snapshotValue), revision });
    const changed =
      !jsonEqual(snapshotValue, current.baseline) || revision !== current.revision;
    const auto = autos.get(key);
    if (auto) {
      if (current.saving) arrived.set(key, { value: snapshotValue, revision });
      else if (changed) follow(key, auto, current.baseline, snapshotValue, revision);
      return;
    }
    // Unfinished text would go with the values it stands for.
    if (!isDraftDirty(current) && unfinishedText(key) === '') {
      if (!changed) return;
      updateDraft(key, {
        baseline: cloneValue(snapshotValue),
        value: cloneValue(snapshotValue),
        revision,
        expectedRevision: revision,
        stale: false,
        error: null,
        conflict: null,
      });
      return;
    }
    // Dirty drafts hold local value/baseline; a differing server snapshot marks stale.
    if (changed && !current.stale) updateDraft(key, { stale: true });
  }

  /** Take over what the server has, with the edits made here since `base` on top. */
  function follow(key: string, auto: DraftAuto, base: unknown, theirs: unknown, revision: number): void {
    const current = drafts.value[key];
    if (!current) return;
    updateDraft(key, {
      baseline: cloneValue(theirs),
      value: cloneValue(auto.merge(base, current.value, theirs)),
      revision,
      expectedRevision: revision,
      saving: false,
      stale: false,
      error: null,
      conflict: null,
    });
    latestSnapshots.set(key, { value: cloneValue(theirs), revision });
    const newer = arrived.get(key);
    arrived.delete(key);
    if (newer && newer.revision > revision) externalSnapshot(key, newer.value, newer.revision);
  }

  function open<T>(input: DraftOpenInput<T>): string {
    const channel = input.channel ?? DEFAULT_DRAFT_CHANNEL;
    const key = draftKey(input.kind, input.id, channel);
    saveFns.set(key, (value, expectedRevision) =>
      input.save(value as T, expectedRevision),
    );
    if (input.load) {
      const load = input.load;
      loadFns.set(key, () => load() as Promise<DraftEcho<unknown>>);
    }
    if (input.adopt) {
      const adopt = input.adopt;
      adoptFns.set(key, (current) => adopt(current) as DraftEcho<unknown> | null);
    }
    if (input.equals) {
      const equals = input.equals;
      equalsFns.set(key, (value, baseline) => equals(value as T, baseline as T));
    }
    if (input.auto) autos.set(key, input.auto as DraftAuto);
    if (input.problem) {
      const problem = input.problem;
      problemFns.set(key, (value, baseline) => problem(value as T, baseline as T));
    }
    const existing = drafts.value[key];
    if (!existing) {
      const edit = takeKept(key);
      const cleanValue = edit ? edit.baseline : cloneValue(input.value);
      const revision = edit ? edit.revision : input.revision;
      drafts.value = {
        ...drafts.value,
        [key]: {
          key,
          kind: input.kind,
          id: input.id,
          channel,
          baseline: cloneValue(cleanValue),
          value: edit ? edit.value : cleanValue,
          revision,
          expectedRevision: revision,
          saving: false,
          saveSeq: 0,
          error: null,
          conflict: null,
          stale: false,
        } satisfies DraftState as DraftState,
      };
      latestSnapshots.set(key, { value: cloneValue(cleanValue), revision });
      // An entity that changed meanwhile marks the kept edit stale.
      if (edit) externalSnapshot(key, input.value, input.revision);
      return key;
    }
    externalSnapshot(key, input.value, input.revision);
    return key;
  }

  /** Push an external/server snapshot to an open draft (mirror or refetch). */
  function external<T = unknown>(key: string, value: T, revision: number): void {
    externalSnapshot(key, value, revision);
  }

  function setValue<T = unknown>(key: string, next: T | ((prev: T) => T)): void {
    const current = drafts.value[key];
    if (!current) return;
    const prev = current.value as T;
    const resolved = typeof next === 'function' ? (next as (prevValue: T) => T)(prev) : next;
    updateDraft(key, { value: cloneValue(resolved) });
  }

  function isDirty(key: string): boolean {
    const current = drafts.value[key];
    return current !== undefined && isDraftDirty(current);
  }

  function get<T = unknown>(key: string): DraftState<T> | undefined {
    return drafts.value[key] as DraftState<T> | undefined;
  }

  function runSave(key: string, expectedOverride?: number): Promise<DraftSaveResult> {
    if (drafts.value[key]?.saving) return Promise.resolve({ ok: false, reason: 'saving' });
    const run = performSave(key, expectedOverride);
    if (drafts.value[key]?.saving) {
      runningSaves.set(key, run);
      void run.then(() => {
        if (runningSaves.get(key) === run) runningSaves.delete(key);
      });
    }
    return run;
  }

  /** Others kept changing it at the same moment this often: something is wrong. */
  const MAX_JOINS = 3;

  async function performSave(key: string, expectedOverride?: number, joins = 0): Promise<DraftSaveResult> {
    const draft = drafts.value[key];
    if (!draft) return { ok: false, reason: 'missing' };
    const saveFn = saveFns.get(key);
    if (!saveFn) {
      const error: UiError = { message: 'This draft has no save handler.', code: 'no_save_handler' };
      updateDraft(key, { error });
      return { ok: false, reason: 'no-save', error };
    }
    if (expectedOverride === undefined && !isDraftDirty(draft)) {
      return { ok: true, reason: 'clean' };
    }
    const auto = autos.get(key);
    const payload = cloneValue(auto?.savable ? auto.savable(draft.value, draft.baseline) : draft.value);
    if (auto && jsonEqual(payload, draft.baseline)) return { ok: true, reason: 'clean' };
    if (auto) sent.set(key, payload);
    const seq = ++globalSaveSeq;
    const expected = expectedOverride ?? draft.expectedRevision;
    updateDraft(key, { saving: true, saveSeq: seq, error: null, conflict: null });
    try {
      const echo = await saveFn(payload, expected);
      const current = drafts.value[key];
      if (!current || current.saveSeq !== seq) return { ok: true };
      const echoValue = cloneValue(echo.value);
      const revision = echo.revision;
      if (auto) {
        follow(key, auto, payload, echoValue, revision);
        return { ok: true };
      }
      // Edits made while the save was in flight stay local and dirty against the echo.
      const keepLocal = !jsonEqual(current.value, payload);
      const nextValue = keepLocal ? cloneValue(current.value) : cloneValue(echoValue);
      updateDraft(key, {
        baseline: cloneValue(echoValue),
        value: nextValue,
        revision,
        expectedRevision: revision,
        saving: false,
        error: null,
        conflict: null,
        stale: false,
      });
      latestSnapshots.set(key, { value: cloneValue(echoValue), revision });
      return { ok: true };
    } catch (err) {
      const current = drafts.value[key];
      if (!current || current.saveSeq !== seq) {
        const ui = toUiError(err);
        return { ok: false, error: ui };
      }
      const ui = toUiError(err);
      if (isConflictError(err)) {
        const conflict: DraftConflict = {
          current: ui.current,
          message: ui.message,
          code: ui.code,
          ...(ui.requestId ? { requestId: ui.requestId } : {}),
          revision: revisionOf(ui.current),
        };
        const theirs = auto && joins < MAX_JOINS ? adoptConflict(key, conflict) : null;
        if (auto && theirs) {
          follow(key, auto, current.baseline, theirs.value, theirs.revision);
          return performSave(key, undefined, joins + 1);
        }
        updateDraft(key, { saving: false, error: null, conflict });
        return { ok: false, error: ui, conflict };
      }
      updateDraft(key, { saving: false, error: ui, conflict: null });
      return { ok: false, error: ui };
    }
  }

  function save(key: string): Promise<DraftSaveResult> {
    return runSave(key);
  }

  async function overwrite(key: string): Promise<DraftSaveResult> {
    const draft = drafts.value[key];
    if (!draft) return { ok: false, reason: 'missing' };
    if (draft.saving) return { ok: false, reason: 'saving' };
    const conflict = draft.conflict;
    if (!conflict) return { ok: false, reason: 'no-conflict' };
    const revision = conflict.revision ?? revisionOf(conflict.current);
    if (revision === null) {
      const error: UiError = {
        message: 'The conflict response did not include a server revision to overwrite.',
        code: 'conflict',
      };
      updateDraft(key, { error });
      return { ok: false, reason: 'no-revision', error, conflict };
    }
    return runSave(key, revision);
  }

  function adoptConflict(key: string, conflict: DraftConflict): DraftEcho<unknown> | null {
    const adopt = adoptFns.get(key);
    if (adopt) {
      const result = adopt(conflict.current);
      return result ? { value: result.value, revision: result.revision } : null;
    }
    if (conflict.current === undefined || conflict.current === null) return null;
    const revision = conflict.revision ?? revisionOf(conflict.current);
    if (revision === null) return null;
    return { value: conflict.current, revision };
  }

  async function reload(key: string): Promise<DraftSaveResult> {
    const draft = drafts.value[key];
    if (!draft) return { ok: false, reason: 'missing' };
    if (draft.saving) return { ok: false, reason: 'saving' };
    updateDraft(key, { error: null });
    let adopted: DraftEcho<unknown> | null = null;
    try {
      if (draft.conflict) {
        adopted = adoptConflict(key, draft.conflict);
        if (!adopted) {
          const loader = loadFns.get(key);
          if (loader) adopted = await loader();
        }
      } else if (loadFns.has(key)) {
        adopted = await loadFns.get(key)!();
      }
    } catch (err) {
      const error = toUiError(err);
      updateDraft(key, { error });
      return { ok: false, error };
    }
    if (!adopted && !draft.conflict) {
      const cached = latestSnapshots.get(key);
      if (cached) adopted = { value: cached.value, revision: cached.revision };
    }
    if (!adopted) {
      const error: UiError = {
        message: 'Unable to reload the current server version.',
        code: 'reload_failed',
      };
      updateDraft(key, { error });
      return { ok: false, error };
    }
    const current = drafts.value[key];
    if (!current) return { ok: false, reason: 'missing' };
    const cleanValue = cloneValue(adopted.value);
    latestSnapshots.set(key, { value: cloneValue(cleanValue), revision: adopted.revision });
    updateDraft(key, {
      baseline: cloneValue(cleanValue),
      value: cloneValue(cleanValue),
      revision: adopted.revision,
      expectedRevision: adopted.revision,
      stale: false,
      error: null,
      conflict: null,
    });
    return { ok: true };
  }

  function discard(key: string): void {
    const draft = drafts.value[key];
    if (!draft) return;
    const nextSaveSeq = draft.saving ? ++globalSaveSeq : draft.saveSeq;
    updateDraft(key, {
      value: cloneValue(draft.baseline),
      error: null,
      conflict: null,
      stale: false,
      saving: false,
      saveSeq: nextSaveSeq,
    });
  }

  function close(key: string, options: { discard?: boolean } = {}): boolean {
    const draft = drafts.value[key];
    if (!draft) return true;
    if (options.discard !== true && isDraftDirty(draft)) return false;
    const next = { ...drafts.value };
    delete next[key];
    drafts.value = next;
    saveFns.delete(key);
    loadFns.delete(key);
    adoptFns.delete(key);
    equalsFns.delete(key);
    autos.delete(key);
    arrived.delete(key);
    sent.delete(key);
    problemFns.delete(key);
    latestSnapshots.delete(key);
    return true;
  }

  function clearError(key: string): void {
    if (!drafts.value[key]) return;
    updateDraft(key, { error: null });
  }

  // --- Leave guard ----------------------------------------------------------

  function finishGuard(proceed: boolean): void {
    const resolve = guardResolve;
    guardResolve = null;
    guardPromise = null;
    pendingGuard.value = null;
    resolve?.(proceed);
  }

  function showGuard(keys: string[], state: Partial<PendingGuardState> = {}): void {
    pendingGuard.value = {
      keys,
      mode: keys.length === 1 ? 'single' : 'multiple',
      waiting: false,
      busy: false,
      error: null,
      ...state,
    };
  }

  const runningSavesOf = (keys: string[]): Promise<DraftSaveResult>[] =>
    keys.flatMap((key) => {
      const run = drafts.value[key]?.saving ? runningSaves.get(key) : undefined;
      return run ? [run] : [];
    });

  /** How long a save may take before leaving says that it waits. */
  const SETTLE_MS = 600;

  /** Save what saves by itself; what is not complete yet goes with it. */
  async function settle(key: string): Promise<void> {
    await runningSaves.get(key);
    const result = await runSave(key);
    if (result.ok && drafts.value[key]) discard(key);
  }

  /** Leave these drafts, or all: saves what saves by itself and asks about the rest. */
  async function requestLeave(keys?: string[]): Promise<boolean> {
    const own = dirtyKeys.value.filter((key) => autos.has(key) && (keys?.includes(key) ?? true));
    if (own.length > 0) {
      // A slow save is waited for in sight, where the user can also stay.
      const slow = new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
      await Promise.race([Promise.all(own.map(settle)), slow]);
    }
    return askToLeave(keys);
  }

  /**
   * Ask before leaving dirty drafts. No dirty targets resolve true without a
   * guard. A draft whose save is running is waited for first: saved, there is
   * nothing to ask; refused, the guard asks and shows the error. A second
   * request while one is pending shares the same decision.
   */
  function askToLeave(keys?: string[]): Promise<boolean> {
    const dirtyNow = dirtyKeys.value;
    const targets =
      keys === undefined
        ? [...dirtyNow]
        : Array.from(new Set(keys)).filter((key) => dirtyNow.includes(key));
    if (targets.length === 0) return Promise.resolve(true);
    const pending = pendingGuard.value;
    if (pending && guardPromise) {
      if (pending.waiting) {
        showGuard([...new Set([...pending.keys, ...targets])], { waiting: true });
      }
      return guardPromise;
    }
    const waiting = runningSavesOf(targets).length > 0;
    showGuard(targets, { waiting });
    guardPromise = new Promise<boolean>((resolve) => {
      guardResolve = resolve;
    });
    if (waiting) void waitForSaves(guardPromise);
    return guardPromise;
  }

  async function waitForSaves(decision: Promise<boolean>): Promise<void> {
    let error: UiError | null = null;
    for (;;) {
      const running = runningSavesOf(pendingGuard.value?.keys ?? []);
      if (running.length === 0) break;
      const results = await Promise.all(running);
      if (guardPromise !== decision) return; // The user chose to stay.
      error = results.map(failureOf).find((failure) => failure !== null) ?? error;
    }
    const left = (pendingGuard.value?.keys ?? []).filter((key) =>
      dirtyKeys.value.includes(key),
    );
    if (left.length === 0) finishGuard(true);
    else showGuard(left, { error });
  }

  /** Save/Save all: saves sequentially; any failure keeps the guard open inline. */
  async function guardSave(): Promise<boolean> {
    const state = pendingGuard.value;
    if (!state) return true;
    if (state.busy || state.waiting) return false;
    pendingGuard.value = { ...state, busy: true, error: null };
    let failure: UiError | null = null;
    for (const key of state.keys) {
      const draft = drafts.value[key];
      if (!draft) continue;
      const message = saveProblem(draft);
      failure = message ? { message, code: 'unfinished' } : failureOf(await save(key));
      if (failure) break;
    }
    if (failure) {
      const current = pendingGuard.value;
      if (current) pendingGuard.value = { ...current, busy: false, error: failure };
      return false;
    }
    if (pendingGuard.value) finishGuard(true);
    return true;
  }

  /** Discard/Discard all: resets and removes the guarded drafts, then proceeds. */
  function guardDiscard(): void {
    const state = pendingGuard.value;
    if (!state || state.busy || state.waiting) return;
    for (const key of state.keys) {
      discard(key);
      if (drafts.value[key]) close(key, { discard: true });
    }
    finishGuard(true);
  }

  /** Stay: cancel the pending leave and keep drafts untouched. */
  function guardStay(): void {
    const state = pendingGuard.value;
    if (!state || state.busy) return;
    finishGuard(false);
  }

  return {
    kept,
    keepForReload,
    letGo,
    hasKeptEdits,
    // state
    drafts,
    pendingGuard,
    dirtyKeys,
    hasDirty,
    setUnfinished,
    // draft lifecycle
    open,
    external,
    setValue,
    isDirty,
    get,
    save,
    overwrite,
    reload,
    discard,
    close,
    clearError,
    // leave guard
    requestLeave,
    guardSave,
    guardDiscard,
    guardStay,
  };
});
