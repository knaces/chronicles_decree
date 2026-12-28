import { defineStore } from 'pinia';
import { onScopeDispose, reactive, ref } from 'vue';
import { unrefTimer } from '@/shared/timers';

// Durable per-row / per-turn UI state owner for the chat timeline (store-lift
// half of the row-state survival hybrid): inline edit draft/base revision/error,
// row move/delete confirm open/payload/error/busy, durable inline/action
// feedback, greeting error, copy feedback (with store-owned timers), live
// popover/focus markers, and the captured focus context used to restore focus
// after a row remounts. Keyed by `chatId` plus row id / turn key / stage id;
// chat-scoped state is cleared on chat switch, row/turn removal, and store
// disposal, and empty entries are deleted so the maps stay bounded.
//
// Components read this store only via the `@/stores` facade; the store itself
// imports only pinia, vue, and the pure timer helper.

export const COPY_FEEDBACK_MS = 2000;

export interface RowEditState {
  draft: string;
  /** Row revision captured when editing started (CAS base, not the live row). */
  baseRevision: number;
  error: string | null;
}

export type RowConfirmKind = 'move' | 'delete' | 'deleteAfter' | 'reword';

export interface RowConfirmState {
  kind: RowConfirmKind;
  /** Move destination key (`end` or `before:<rowId>`), empty until chosen. */
  destination: string;
  busy: boolean;
  error: string | null;
}

export interface RowUiState {
  edit: RowEditState | null;
  confirm: RowConfirmState | null;
  copyFeedback: string;
  inlineError: string;
  popovers: Record<string, true>;
  focused: boolean;
}

export interface TurnUiState {
  greetingError: string;
  greetingPending: boolean;
  actionFeedback: string;
  actionError: string;
  popovers: Record<string, true>;
  focused: boolean;
}

export interface StageUiState {
  copyFeedback: string;
  turnKey: string | null;
}

export interface FocusContext {
  rowId: string | null;
  turnKey: string | null;
  field: string | null;
  selectionStart: number | null;
  selectionEnd: number | null;
}

export interface ActiveRowConfirm {
  rowId: string;
  state: RowConfirmState;
}

export interface PruneScope {
  rowIds: readonly string[];
  turnKeys: readonly string[];
  stageIds: readonly string[];
}

interface ChatRowUiBucket {
  rows: Record<string, RowUiState>;
  turns: Record<string, TurnUiState>;
  stages: Record<string, StageUiState>;
  focusContext: FocusContext | null;
}

interface TimerEntry {
  chatId: string;
  handle: ReturnType<typeof setTimeout>;
}

const EMPTY_IDS: string[] = [];

function createRowState(): RowUiState {
  return {
    edit: null,
    confirm: null,
    copyFeedback: '',
    inlineError: '',
    popovers: {},
    focused: false,
  };
}

function createTurnState(): TurnUiState {
  return {
    greetingError: '',
    greetingPending: false,
    actionFeedback: '',
    actionError: '',
    popovers: {},
    focused: false,
  };
}

function hasKeys(record: Record<string, true>): boolean {
  for (const key in record) {
    if (Object.prototype.hasOwnProperty.call(record, key)) return true;
  }
  return false;
}

function rowIsEmpty(row: RowUiState): boolean {
  return (
    row.edit === null &&
    row.confirm === null &&
    row.copyFeedback === '' &&
    row.inlineError === '' &&
    !row.focused &&
    !hasKeys(row.popovers)
  );
}

function turnIsEmpty(turn: TurnUiState): boolean {
  return (
    turn.greetingError === '' &&
    !turn.greetingPending &&
    turn.actionFeedback === '' &&
    turn.actionError === '' &&
    !turn.focused &&
    !hasKeys(turn.popovers)
  );
}

function timerKey(kind: 'row' | 'stage', chatId: string, id: string): string {
  return `${kind}\u0000${chatId}\u0000${id}`;
}

export const useChatRowUiStore = defineStore('chatRowUi', () => {
  // Per-chat buckets created lazily by mutations; getters never create rows.
  const chats = reactive<Record<string, ChatRowUiBucket>>({});
  // Bumped on structural UI changes (not per edit keystroke) so the timeline
  // can refresh virtualizer measurements without per-token churn.
  const structureVersion = ref(0);
  const timers = new Map<string, TimerEntry>();

  function bump(): void {
    structureVersion.value += 1;
  }

  function ensureChat(chatId: string): ChatRowUiBucket {
    let bucket = chats[chatId];
    if (!bucket) {
      bucket = reactive<ChatRowUiBucket>({
        rows: {},
        turns: {},
        stages: {},
        focusContext: null,
      });
      chats[chatId] = bucket;
    }
    return bucket;
  }

  function bucketOf(chatId: string): ChatRowUiBucket | null {
    return chats[chatId] ?? null;
  }

  function clearTimer(key: string): void {
    const entry = timers.get(key);
    if (!entry) return;
    clearTimeout(entry.handle);
    timers.delete(key);
  }

  function scheduleTimer(key: string, chatId: string, handler: () => void): void {
    clearTimer(key);
    const handle = setTimeout(() => {
      timers.delete(key);
      handler();
    }, COPY_FEEDBACK_MS);
    unrefTimer(handle);
    timers.set(key, { chatId, handle });
  }

  function clearChatTimers(chatId: string): boolean {
    let cleared = false;
    for (const [key, entry] of Array.from(timers.entries())) {
      if (entry.chatId !== chatId) continue;
      clearTimeout(entry.handle);
      timers.delete(key);
      cleared = true;
    }
    return cleared;
  }

  function ensureRow(chatId: string, rowId: string): RowUiState {
    const bucket = ensureChat(chatId);
    let row = bucket.rows[rowId];
    if (!row) {
      row = reactive<RowUiState>(createRowState());
      bucket.rows[rowId] = row;
    }
    return row;
  }

  function cleanupRow(chatId: string, rowId: string): void {
    const bucket = bucketOf(chatId);
    if (!bucket) return;
    const row = bucket.rows[rowId];
    if (row && rowIsEmpty(row)) delete bucket.rows[rowId];
  }

  function ensureTurn(chatId: string, turnKey: string): TurnUiState {
    const bucket = ensureChat(chatId);
    let turn = bucket.turns[turnKey];
    if (!turn) {
      turn = reactive<TurnUiState>(createTurnState());
      bucket.turns[turnKey] = turn;
    }
    return turn;
  }

  function cleanupTurn(chatId: string, turnKey: string): void {
    const bucket = bucketOf(chatId);
    if (!bucket) return;
    const turn = bucket.turns[turnKey];
    if (turn && turnIsEmpty(turn)) delete bucket.turns[turnKey];
  }

  function cleanupStage(chatId: string, stageId: string): void {
    const bucket = bucketOf(chatId);
    if (!bucket) return;
    const stage = bucket.stages[stageId];
    if (stage && stage.copyFeedback === '') delete bucket.stages[stageId];
  }

  function cleanupBucket(chatId: string): void {
    const bucket = bucketOf(chatId);
    if (!bucket) return;
    const empty =
      Object.keys(bucket.rows).length === 0 &&
      Object.keys(bucket.turns).length === 0 &&
      Object.keys(bucket.stages).length === 0 &&
      bucket.focusContext === null;
    if (empty) delete chats[chatId];
  }

  // --- Getters --------------------------------------------------------------

  function rowEntry(chatId: string, rowId: string): RowUiState | null {
    return chats[chatId]?.rows[rowId] ?? null;
  }

  function turnEntry(chatId: string, turnKey: string): TurnUiState | null {
    return chats[chatId]?.turns[turnKey] ?? null;
  }

  function stageCopyFeedback(chatId: string, stageId: string): string {
    return chats[chatId]?.stages[stageId]?.copyFeedback ?? '';
  }

  function rowConfirm(chatId: string, rowId: string): RowConfirmState | null {
    return chats[chatId]?.rows[rowId]?.confirm ?? null;
  }

  function activeRowConfirm(chatId: string): ActiveRowConfirm | null {
    const bucket = chats[chatId];
    if (!bucket) return null;
    for (const [rowId, row] of Object.entries(bucket.rows)) {
      if (row.confirm) return { rowId, state: row.confirm };
    }
    return null;
  }

  function focusContext(chatId: string): FocusContext | null {
    return chats[chatId]?.focusContext ?? null;
  }

  /**
   * Row ids that must stay mounted in the virtual window: open inline edit,
   * open row confirm, copy feedback (short pin while the timer runs), open
   * popovers/dropdowns, and the focused row.
   */
  function activeRowIds(chatId: string): string[] {
    const bucket = chats[chatId];
    if (!bucket) return EMPTY_IDS;
    const out: string[] = [];
    for (const [rowId, row] of Object.entries(bucket.rows)) {
      if (
        row.edit !== null ||
        row.confirm !== null ||
        row.copyFeedback !== '' ||
        row.focused ||
        hasKeys(row.popovers)
      ) {
        out.push(rowId);
      }
    }
    return out.length > 0 ? out : EMPTY_IDS;
  }

  /** Turn keys that must stay mounted: live popovers, focus, pending greeting. */
  function activeTurnKeys(chatId: string): string[] {
    const bucket = chats[chatId];
    if (!bucket) return EMPTY_IDS;
    const out: string[] = [];
    for (const [turnKey, turn] of Object.entries(bucket.turns)) {
      if (turn.greetingPending || turn.focused || hasKeys(turn.popovers)) out.push(turnKey);
    }
    for (const stage of Object.values(bucket.stages)) {
      if (stage.copyFeedback !== '' && stage.turnKey && !out.includes(stage.turnKey)) {
        out.push(stage.turnKey);
      }
    }
    return out.length > 0 ? out : EMPTY_IDS;
  }

  // --- Inline edit ----------------------------------------------------------

  function beginEdit(
    chatId: string,
    rowId: string,
    initial: { text: string; baseRevision: number },
  ): void {
    const row = ensureRow(chatId, rowId);
    row.edit = { draft: initial.text, baseRevision: initial.baseRevision, error: null };
    row.inlineError = '';
    bump();
  }

  function updateEditDraft(chatId: string, rowId: string, draft: string): void {
    const row = chats[chatId]?.rows[rowId];
    if (!row?.edit) return;
    row.edit.draft = draft;
  }

  function setEditError(chatId: string, rowId: string, error: string | null): void {
    const row = chats[chatId]?.rows[rowId];
    if (!row?.edit) return;
    if (row.edit.error === error) return;
    row.edit.error = error;
    bump();
  }

  /** Keep the draft after a revision conflict by re-basing it on the current row. */
  function rebaseEdit(chatId: string, rowId: string, baseRevision: number): void {
    const row = chats[chatId]?.rows[rowId];
    if (!row?.edit) return;
    row.edit.baseRevision = baseRevision;
    row.edit.error = null;
    bump();
  }

  function finishEdit(chatId: string, rowId: string): void {
    const bucket = bucketOf(chatId);
    const row = bucket?.rows[rowId];
    if (!bucket || !row?.edit) return;
    row.edit = null;
    cleanupRow(chatId, rowId);
    cleanupBucket(chatId);
    bump();
  }

  // --- Inline feedback ------------------------------------------------------

  function setInlineError(chatId: string, rowId: string, message: string): void {
    const row = chats[chatId]?.rows[rowId];
    if (!message) {
      if (!row || row.inlineError === '') return;
      row.inlineError = '';
      cleanupRow(chatId, rowId);
      cleanupBucket(chatId);
      bump();
      return;
    }
    ensureRow(chatId, rowId).inlineError = message;
    bump();
  }

  function clearInlineError(chatId: string, rowId: string): void {
    setInlineError(chatId, rowId, '');
  }

  function setRowCopyFeedback(chatId: string, rowId: string, text: string): void {
    const key = timerKey('row', chatId, rowId);
    clearTimer(key);
    if (!text) {
      const row = chats[chatId]?.rows[rowId];
      if (!row || row.copyFeedback === '') return;
      row.copyFeedback = '';
      cleanupRow(chatId, rowId);
      cleanupBucket(chatId);
      bump();
      return;
    }
    ensureRow(chatId, rowId).copyFeedback = text;
    bump();
    scheduleTimer(key, chatId, () => {
      const row = chats[chatId]?.rows[rowId];
      if (!row) return;
      row.copyFeedback = '';
      cleanupRow(chatId, rowId);
      cleanupBucket(chatId);
      bump();
    });
  }

  function clearRowCopyFeedback(chatId: string, rowId: string): void {
    clearTimer(timerKey('row', chatId, rowId));
    setRowCopyFeedback(chatId, rowId, '');
  }

  function setStageCopyFeedback(
    chatId: string,
    stageId: string,
    turnKey: string | null,
    text: string,
  ): void {
    const key = timerKey('stage', chatId, stageId);
    clearTimer(key);
    if (!text) {
      const bucket = bucketOf(chatId);
      const stage = bucket?.stages[stageId];
      if (!bucket || !stage || stage.copyFeedback === '') return;
      stage.copyFeedback = '';
      cleanupStage(chatId, stageId);
      cleanupBucket(chatId);
      bump();
      return;
    }
    const bucket = ensureChat(chatId);
    bucket.stages[stageId] = reactive<StageUiState>({ copyFeedback: text, turnKey });
    bump();
    scheduleTimer(key, chatId, () => {
      const stage = chats[chatId]?.stages[stageId];
      if (!stage) return;
      stage.copyFeedback = '';
      cleanupStage(chatId, stageId);
      cleanupBucket(chatId);
      bump();
    });
  }

  function clearStageCopyFeedback(chatId: string, stageId: string): void {
    clearTimer(timerKey('stage', chatId, stageId));
    setStageCopyFeedback(chatId, stageId, null, '');
  }

  // --- Row confirm (move/delete/delete after) --------------------------------------------

  function openRowConfirm(chatId: string, rowId: string, kind: RowConfirmKind): boolean {
    const bucket = ensureChat(chatId);
    for (const [otherId, other] of Object.entries(bucket.rows)) {
      if (!other.confirm) continue;
      if (other.confirm.busy) return false;
      if (otherId !== rowId) {
        other.confirm = null;
        cleanupRow(chatId, otherId);
      }
    }
    const row = ensureRow(chatId, rowId);
    row.confirm = { kind, destination: '', busy: false, error: null };
    bump();
    return true;
  }

  function setRowConfirmDestination(chatId: string, rowId: string, destination: string): void {
    const confirm = chats[chatId]?.rows[rowId]?.confirm;
    if (!confirm || confirm.kind !== 'move') return;
    confirm.destination = destination;
  }

  function setRowConfirmBusy(chatId: string, rowId: string, busy: boolean): void {
    const confirm = chats[chatId]?.rows[rowId]?.confirm;
    if (!confirm || confirm.busy === busy) return;
    confirm.busy = busy;
    bump();
  }

  function setRowConfirmError(chatId: string, rowId: string, error: string | null): void {
    const confirm = chats[chatId]?.rows[rowId]?.confirm;
    if (!confirm || confirm.error === error) return;
    confirm.error = error;
    bump();
  }

  function clearRowConfirm(chatId: string, rowId: string): void {
    const bucket = bucketOf(chatId);
    const row = bucket?.rows[rowId];
    if (!bucket || !row?.confirm) return;
    row.confirm = null;
    cleanupRow(chatId, rowId);
    cleanupBucket(chatId);
    bump();
  }

  // --- Popover markers ------------------------------------------------------

  function setRowPopover(chatId: string, rowId: string, marker: string, open: boolean): void {
    const bucket = bucketOf(chatId);
    const existing = bucket?.rows[rowId];
    if (!open) {
      if (!existing || !existing.popovers[marker]) return;
      delete existing.popovers[marker];
      cleanupRow(chatId, rowId);
      cleanupBucket(chatId);
      bump();
      return;
    }
    ensureRow(chatId, rowId).popovers[marker] = true;
    bump();
  }

  function setTurnPopover(chatId: string, turnKey: string, marker: string, open: boolean): void {
    const bucket = bucketOf(chatId);
    const existing = bucket?.turns[turnKey];
    if (!open) {
      if (!existing || !existing.popovers[marker]) return;
      delete existing.popovers[marker];
      cleanupTurn(chatId, turnKey);
      cleanupBucket(chatId);
      bump();
      return;
    }
    ensureTurn(chatId, turnKey).popovers[marker] = true;
    bump();
  }

  // --- Turn feedback / greeting ---------------------------------------------

  function setGreetingError(chatId: string, turnKey: string, message: string): void {
    if (!message) {
      const turn = chats[chatId]?.turns[turnKey];
      if (!turn || turn.greetingError === '') return;
      turn.greetingError = '';
      cleanupTurn(chatId, turnKey);
      cleanupBucket(chatId);
      bump();
      return;
    }
    ensureTurn(chatId, turnKey).greetingError = message;
    bump();
  }

  function setGreetingPending(chatId: string, turnKey: string, pending: boolean): void {
    const existing = chats[chatId]?.turns[turnKey];
    if (!pending) {
      if (!existing || !existing.greetingPending) return;
      existing.greetingPending = false;
      cleanupTurn(chatId, turnKey);
      cleanupBucket(chatId);
      bump();
      return;
    }
    ensureTurn(chatId, turnKey).greetingPending = true;
    bump();
  }

  function setTurnActionFeedback(chatId: string, turnKey: string, message: string): void {
    if (!message) {
      const turn = chats[chatId]?.turns[turnKey];
      if (!turn || turn.actionFeedback === '') return;
      turn.actionFeedback = '';
      cleanupTurn(chatId, turnKey);
      cleanupBucket(chatId);
      bump();
      return;
    }
    ensureTurn(chatId, turnKey).actionFeedback = message;
    bump();
  }

  function setTurnActionError(chatId: string, turnKey: string, message: string): void {
    if (!message) {
      const turn = chats[chatId]?.turns[turnKey];
      if (!turn || turn.actionError === '') return;
      turn.actionError = '';
      cleanupTurn(chatId, turnKey);
      cleanupBucket(chatId);
      bump();
      return;
    }
    ensureTurn(chatId, turnKey).actionError = message;
    bump();
  }

  function clearTurnFeedback(chatId: string, turnKey: string): void {
    const turn = chats[chatId]?.turns[turnKey];
    if (!turn || (turn.actionFeedback === '' && turn.actionError === '')) return;
    turn.actionFeedback = '';
    turn.actionError = '';
    cleanupTurn(chatId, turnKey);
    cleanupBucket(chatId);
    bump();
  }

  // --- Focus markers + captured context ------------------------------------

  function clearFocusedFlags(bucket: ChatRowUiBucket, chatId: string): boolean {
    let changed = false;
    for (const [rowId, row] of Object.entries(bucket.rows)) {
      if (!row.focused) continue;
      row.focused = false;
      changed = true;
      cleanupRow(chatId, rowId);
    }
    for (const [turnKey, turn] of Object.entries(bucket.turns)) {
      if (!turn.focused) continue;
      turn.focused = false;
      changed = true;
      cleanupTurn(chatId, turnKey);
    }
    return changed;
  }

  function setFocus(
    chatId: string,
    ctx: {
      rowId?: string | null;
      turnKey?: string | null;
      field?: string | null;
      selectionStart?: number | null;
      selectionEnd?: number | null;
    },
  ): void {
    const bucket = ensureChat(chatId);
    clearFocusedFlags(bucket, chatId);
    const next: FocusContext = {
      rowId: ctx.rowId ?? null,
      turnKey: ctx.turnKey ?? null,
      field: ctx.field ?? null,
      selectionStart: ctx.selectionStart ?? null,
      selectionEnd: ctx.selectionEnd ?? null,
    };
    if (next.rowId) ensureRow(chatId, next.rowId).focused = true;
    if (next.turnKey) ensureTurn(chatId, next.turnKey).focused = true;
    const previous = bucket.focusContext;
    const unchanged =
      previous !== null &&
      previous.rowId === next.rowId &&
      previous.turnKey === next.turnKey &&
      previous.field === next.field &&
      previous.selectionStart === next.selectionStart &&
      previous.selectionEnd === next.selectionEnd &&
      bucket.focusContext === previous;
    bucket.focusContext = next;
    if (!unchanged) bump();
  }

  function updateFocusSelection(
    chatId: string,
    rowId: string | null,
    turnKey: string | null,
    selectionStart: number,
    selectionEnd: number,
  ): void {
    const current = chats[chatId]?.focusContext;
    if (!current) return;
    if (rowId && current.rowId !== rowId) return;
    if (turnKey && current.turnKey !== turnKey) return;
    if (current.selectionStart === selectionStart && current.selectionEnd === selectionEnd) return;
    current.selectionStart = selectionStart;
    current.selectionEnd = selectionEnd;
  }

  function clearFocus(chatId: string, options: { keepContext?: boolean } = {}): void {
    const bucket = bucketOf(chatId);
    if (!bucket) return;
    let changed = clearFocusedFlags(bucket, chatId);
    if (!options.keepContext && bucket.focusContext !== null) {
      bucket.focusContext = null;
      changed = true;
    }
    cleanupBucket(chatId);
    if (changed) bump();
  }

  // --- Cleanup --------------------------------------------------------------

  function removeRow(chatId: string, rowId: string): void {
    const bucket = bucketOf(chatId);
    if (!bucket) return;
    const existed = rowId in bucket.rows || timerExists('row', chatId, rowId);
    clearTimer(timerKey('row', chatId, rowId));
    delete bucket.rows[rowId];
    if (bucket.focusContext?.rowId === rowId) {
      bucket.focusContext = null;
      clearFocusedFlags(bucket, chatId);
    }
    cleanupBucket(chatId);
    if (existed) bump();
  }

  function timerExists(kind: 'row' | 'stage', chatId: string, id: string): boolean {
    return timers.has(timerKey(kind, chatId, id));
  }

  function clearChat(chatId: string): void {
    const hadTimers = clearChatTimers(chatId);
    const existed = chatId in chats;
    if (existed) delete chats[chatId];
    if (hadTimers || existed) bump();
  }

  /** Chat switch cleanup: drop every bucket/timer except the active chat. */
  function switchChat(activeChatId: string | null): void {
    let changed = false;
    for (const chatId of Object.keys(chats)) {
      if (activeChatId !== null && chatId === activeChatId) continue;
      clearChatTimers(chatId);
      delete chats[chatId];
      changed = true;
    }
    for (const [key, entry] of Array.from(timers.entries())) {
      if (activeChatId !== null && entry.chatId === activeChatId) continue;
      clearTimeout(entry.handle);
      timers.delete(key);
      changed = true;
    }
    if (changed) bump();
  }

  /** Drop state for removed rows/turns/stages and clear timers for them. */
  function pruneScope(chatId: string, scope: PruneScope): void {
    const bucket = bucketOf(chatId);
    if (!bucket) return;
    let changed = false;
    const rowIds = new Set(scope.rowIds);
    for (const rowId of Object.keys(bucket.rows)) {
      if (rowIds.has(rowId)) continue;
      clearTimer(timerKey('row', chatId, rowId));
      delete bucket.rows[rowId];
      changed = true;
    }
    const turnKeys = new Set(scope.turnKeys);
    for (const turnKey of Object.keys(bucket.turns)) {
      if (turnKeys.has(turnKey)) continue;
      delete bucket.turns[turnKey];
      changed = true;
    }
    const stageIds = new Set(scope.stageIds);
    for (const stageId of Object.keys(bucket.stages)) {
      if (stageIds.has(stageId)) continue;
      clearTimer(timerKey('stage', chatId, stageId));
      delete bucket.stages[stageId];
      changed = true;
    }
    if (bucket.focusContext) {
      const ctx = bucket.focusContext;
      const rowGone = ctx.rowId !== null && !rowIds.has(ctx.rowId);
      const turnGone = ctx.turnKey !== null && !turnKeys.has(ctx.turnKey);
      if (rowGone || turnGone) {
        bucket.focusContext = null;
        clearFocusedFlags(bucket, chatId);
        changed = true;
      }
    }
    cleanupBucket(chatId);
    if (changed) bump();
  }

  /** Clear live DOM-bound markers (popovers, focus pin/context, pending UI). */
  function clearLiveMarkers(chatId: string): void {
    const bucket = bucketOf(chatId);
    if (!bucket) return;
    let changed = false;
    for (const [rowId, row] of Object.entries(bucket.rows)) {
      if (hasKeys(row.popovers)) {
        row.popovers = {};
        changed = true;
      }
      if (row.focused) {
        row.focused = false;
        changed = true;
      }
      cleanupRow(chatId, rowId);
    }
    for (const [turnKey, turn] of Object.entries(bucket.turns)) {
      if (hasKeys(turn.popovers)) {
        turn.popovers = {};
        changed = true;
      }
      if (turn.greetingPending) {
        turn.greetingPending = false;
        changed = true;
      }
      if (turn.focused) {
        turn.focused = false;
        changed = true;
      }
      cleanupTurn(chatId, turnKey);
    }
    if (bucket.focusContext !== null) {
      bucket.focusContext = null;
      changed = true;
    }
    cleanupBucket(chatId);
    if (changed) bump();
  }

  onScopeDispose(() => {
    for (const entry of timers.values()) clearTimeout(entry.handle);
    timers.clear();
  });

  return {
    chats,
    structureVersion,
    COPY_FEEDBACK_MS,
    rowEntry,
    turnEntry,
    stageCopyFeedback,
    rowConfirm,
    activeRowConfirm,
    focusContext,
    activeRowIds,
    activeTurnKeys,
    beginEdit,
    updateEditDraft,
    setEditError,
    rebaseEdit,
    finishEdit,
    setInlineError,
    clearInlineError,
    setRowCopyFeedback,
    clearRowCopyFeedback,
    setStageCopyFeedback,
    clearStageCopyFeedback,
    openRowConfirm,
    setRowConfirmDestination,
    setRowConfirmBusy,
    setRowConfirmError,
    clearRowConfirm,
    setRowPopover,
    setTurnPopover,
    setGreetingError,
    setGreetingPending,
    setTurnActionFeedback,
    setTurnActionError,
    clearTurnFeedback,
    setFocus,
    updateFocusSelection,
    clearFocus,
    removeRow,
    clearChat,
    switchChat,
    pruneScope,
    clearLiveMarkers,
  };
});
