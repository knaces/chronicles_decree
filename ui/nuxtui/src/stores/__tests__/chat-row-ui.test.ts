import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { Pinia } from 'pinia';
import { COPY_FEEDBACK_MS, useChatRowUiStore } from '../chatRowUi';

describe('chatRowUi store', () => {
  let pinia: Pinia;

  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps inline edit draft/base revision/error keyed by chat and row', () => {
    const store = useChatRowUiStore();
    store.beginEdit('c1', 'r1', { text: 'one', baseRevision: 3 });
    store.updateEditDraft('c1', 'r1', 'edited');
    store.beginEdit('c1', 'r2', { text: 'two', baseRevision: 4 });
    store.beginEdit('c2', 'r1', { text: 'other chat', baseRevision: 9 });

    expect(store.rowEntry('c1', 'r1')?.edit).toEqual({
      draft: 'edited',
      baseRevision: 3,
      error: null,
    });
    expect(store.rowEntry('c1', 'r2')?.edit?.draft).toBe('two');
    expect(store.rowEntry('c2', 'r1')?.edit?.draft).toBe('other chat');
    expect(store.rowEntry('c1', 'r1')?.edit?.baseRevision).toBe(3);

    store.setEditError('c1', 'r1', 'conflict');
    expect(store.rowEntry('c1', 'r1')?.edit?.error).toBe('conflict');
    expect(store.rowEntry('c1', 'r2')?.edit?.error).toBeNull();

    store.finishEdit('c1', 'r2');
    expect(store.rowEntry('c1', 'r2')).toBeNull();
    expect(store.rowEntry('c1', 'r1')?.edit?.draft).toBe('edited');
  });

  it('does not bump structureVersion for draft typing but does for structural edits', () => {
    const store = useChatRowUiStore();
    const initial = store.structureVersion;
    store.beginEdit('c1', 'r1', { text: 'one', baseRevision: 1 });
    const afterBegin = store.structureVersion;
    expect(afterBegin).toBeGreaterThan(initial);
    store.updateEditDraft('c1', 'r1', 'one!');
    expect(store.structureVersion).toBe(afterBegin);
    store.setEditError('c1', 'r1', 'boom');
    expect(store.structureVersion).toBeGreaterThan(afterBegin);
  });

  it('owns row move/delete confirm open/payload/busy/error and clears on success', () => {
    const store = useChatRowUiStore();
    expect(store.openRowConfirm('c1', 'r1', 'move')).toBe(true);
    expect(store.activeRowConfirm('c1')).toMatchObject({
      rowId: 'r1',
      state: { kind: 'move', destination: '', busy: false, error: null },
    });
    store.setRowConfirmDestination('c1', 'r1', 'before:r2');
    store.setRowConfirmBusy('c1', 'r1', true);
    // Busy confirm blocks opening another row's confirm.
    expect(store.openRowConfirm('c1', 'r2', 'delete')).toBe(false);
    expect(store.activeRowConfirm('c1')?.rowId).toBe('r1');
    store.setRowConfirmBusy('c1', 'r1', false);
    store.setRowConfirmError('c1', 'r1', 'Move failed');
    expect(store.rowConfirm('c1', 'r1')).toMatchObject({
      destination: 'before:r2',
      error: 'Move failed',
    });

    // Opening a confirm on another row replaces the idle one.
    expect(store.openRowConfirm('c1', 'r2', 'delete')).toBe(true);
    expect(store.rowConfirm('c1', 'r1')).toBeNull();
    expect(store.activeRowConfirm('c1')).toMatchObject({
      rowId: 'r2',
      state: { kind: 'delete' },
    });
    store.setRowConfirmBusy('c1', 'r2', true);
    store.setRowConfirmError('c1', 'r2', 'Could not delete message');
    expect(store.rowConfirm('c1', 'r2')).toMatchObject({
      busy: true,
      error: 'Could not delete message',
    });
    store.clearRowConfirm('c1', 'r2');
    expect(store.activeRowConfirm('c1')).toBeNull();
    expect(store.rowEntry('c1', 'r2')).toBeNull();

    // Keyed isolation across chats.
    store.openRowConfirm('c2', 'r1', 'move');
    expect(store.activeRowConfirm('c2')?.rowId).toBe('r1');
    expect(store.activeRowConfirm('c1')).toBeNull();
  });

  it('keeps greeting/action feedback and row inline errors keyed per target', () => {
    const store = useChatRowUiStore();
    store.setGreetingError('c1', 't1', 'Greeting not found');
    store.setGreetingPending('c1', 't2', true);
    store.setTurnActionFeedback('c1', 't1', 'Turn copied');
    store.setTurnActionError('c1', 't3', 'Copy failed');
    store.setInlineError('c1', 'r1', 'Could not branch chat');

    expect(store.turnEntry('c1', 't1')).toMatchObject({
      greetingError: 'Greeting not found',
      actionFeedback: 'Turn copied',
    });
    expect(store.turnEntry('c1', 't2')?.greetingPending).toBe(true);
    expect(store.turnEntry('c1', 't3')?.actionError).toBe('Copy failed');
    expect(store.rowEntry('c1', 'r1')?.inlineError).toBe('Could not branch chat');
    expect(store.turnEntry('c2', 't1')).toBeNull();

    store.clearTurnFeedback('c1', 't1');
    expect(store.turnEntry('c1', 't1')?.actionFeedback).toBe('');
    store.setGreetingError('c1', 't1', '');
    expect(store.turnEntry('c1', 't1')).toBeNull();
    store.clearInlineError('c1', 'r1');
    expect(store.rowEntry('c1', 'r1')).toBeNull();
  });

  it('derives active row/turn pin markers from edit/confirm/popover/focus/copy', () => {
    const store = useChatRowUiStore();
    expect(store.activeRowIds('c1')).toEqual([]);
    expect(store.activeTurnKeys('c1')).toEqual([]);

    store.beginEdit('c1', 'r1', { text: 'one', baseRevision: 1 });
    store.openRowConfirm('c1', 'r2', 'delete');
    store.setRowPopover('c1', 'r3', 'details', true);
    store.setFocus('c1', { rowId: 'r4', turnKey: 't4', field: 'edit-open' });
    expect(store.activeRowIds('c1').sort()).toEqual(['r1', 'r2', 'r3', 'r4']);
    expect(store.activeTurnKeys('c1')).toEqual(['t4']);

    store.setRowPopover('c1', 'r3', 'details', false);
    store.clearFocus('c1');
    store.openRowConfirm('c1', 'r2', 'delete');
    expect(store.activeRowIds('c1').sort()).toEqual(['r1', 'r2', 'r3'].filter((id) => id !== 'r3'));
    expect(store.activeTurnKeys('c1')).toEqual([]);

    store.setTurnPopover('c1', 't1', 'regen', true);
    store.setGreetingPending('c1', 't2', true);
    expect(store.activeTurnKeys('c1').sort()).toEqual(['t1', 't2']);
    store.setTurnPopover('c1', 't1', 'regen', false);
    store.setGreetingPending('c1', 't2', false);
    expect(store.activeTurnKeys('c1')).toEqual([]);

    // Inline error alone does not pin the row.
    store.finishEdit('c1', 'r1');
    store.clearRowConfirm('c1', 'r2');
    store.setInlineError('c1', 'r5', 'error');
    expect(store.activeRowIds('c1')).toEqual([]);
  });

  it('keeps captured focus context + selection and clears without keepContext', () => {
    const store = useChatRowUiStore();
    store.setFocus('c1', {
      rowId: 'r1',
      turnKey: 't1',
      field: 'edit-textarea',
      selectionStart: 2,
      selectionEnd: 4,
    });
    expect(store.focusContext('c1')).toEqual({
      rowId: 'r1',
      turnKey: 't1',
      field: 'edit-textarea',
      selectionStart: 2,
      selectionEnd: 4,
    });
    store.updateFocusSelection('c1', 'r1', null, 5, 5);
    expect(store.focusContext('c1')).toMatchObject({ selectionStart: 5, selectionEnd: 5 });
    store.clearFocus('c1', { keepContext: true });
    expect(store.activeRowIds('c1')).toEqual([]);
    expect(store.focusContext('c1')?.field).toBe('edit-textarea');
    store.clearFocus('c1');
    expect(store.focusContext('c1')).toBeNull();
  });

  it('clears row copy feedback timer on expiry, replacement, unmount cleanup, and removal', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const store = useChatRowUiStore();
    store.setRowCopyFeedback('c1', 'r1', 'Copied');
    expect(store.rowEntry('c1', 'r1')?.copyFeedback).toBe('Copied');
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(COPY_FEEDBACK_MS);
    expect(store.rowEntry('c1', 'r1')).toBeNull();
    expect(store.activeRowIds('c1')).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);

    store.setRowCopyFeedback('c1', 'r1', 'Copied');
    store.clearRowCopyFeedback('c1', 'r1');
    expect(store.rowEntry('c1', 'r1')).toBeNull();
    expect(vi.getTimerCount()).toBe(0);

    store.setRowCopyFeedback('c1', 'r1', 'Copied');
    store.removeRow('c1', 'r1');
    expect(store.rowEntry('c1', 'r1')).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears chat-scoped state and timers on chat switch, clearChat, and store disposal', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const store = useChatRowUiStore();
    store.beginEdit('c1', 'r1', { text: 'one', baseRevision: 1 });
    store.setRowCopyFeedback('c1', 'r1', 'Copied');
    store.setGreetingError('c2', 't1', 'Oops');
    store.setStageCopyFeedback('c2', 's1', 't1', 'Code copied');
    expect(vi.getTimerCount()).toBe(2);

    store.switchChat('c2');
    expect(store.rowEntry('c1', 'r1')).toBeNull();
    expect(store.rowEntry('c2', 'r1')).toBeNull();
    expect(store.turnEntry('c2', 't1')?.greetingError).toBe('Oops');
    expect(store.stageCopyFeedback('c2', 's1')).toBe('Code copied');
    expect(vi.getTimerCount()).toBe(1);

    store.clearChat('c2');
    expect(store.turnEntry('c2', 't1')).toBeNull();
    expect(store.stageCopyFeedback('c2', 's1')).toBe('');
    expect(vi.getTimerCount()).toBe(0);

    store.beginEdit('c1', 'r1', { text: 'one', baseRevision: 1 });
    store.setStageCopyFeedback('c1', 's1', null, 'Copied');
    expect(vi.getTimerCount()).toBe(1);
    store.$dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('prunes removed rows/turns/stages, clears their timers, and drops stale focus context', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const store = useChatRowUiStore();
    store.beginEdit('c1', 'r1', { text: 'one', baseRevision: 1 });
    store.setRowCopyFeedback('c1', 'r2', 'Copied');
    store.setGreetingError('c1', 't1', 'Oops');
    store.beginEdit('c1', 'r3', { text: 'three', baseRevision: 1 });
    store.setFocus('c1', { rowId: 'r3', turnKey: 't3', field: 'edit-textarea' });
    store.setStageCopyFeedback('c1', 's1', 't1', 'Copied');
    expect(vi.getTimerCount()).toBe(2);

    store.pruneScope('c1', {
      rowIds: ['r1'],
      turnKeys: ['t1'],
      stageIds: [],
    });
    expect(store.rowEntry('c1', 'r1')?.edit?.draft).toBe('one');
    expect(store.rowEntry('c1', 'r2')).toBeNull();
    expect(store.rowEntry('c1', 'r3')).toBeNull();
    expect(store.turnEntry('c1', 't1')?.greetingError).toBe('Oops');
    expect(store.stageCopyFeedback('c1', 's1')).toBe('');
    expect(store.focusContext('c1')).toBeNull();
    expect(store.activeRowIds('c1')).toEqual(['r1']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clearLiveMarkers drops popovers/focus/pending markers but keeps durable state', () => {
    const store = useChatRowUiStore();
    store.beginEdit('c1', 'r1', { text: 'one', baseRevision: 1 });
    store.openRowConfirm('c1', 'r2', 'move');
    store.setRowPopover('c1', 'r1', 'details', true);
    store.setFocus('c1', { rowId: 'r1', turnKey: 't1', field: 'edit-open' });
    store.setGreetingPending('c1', 't1', true);
    store.setGreetingError('c1', 't1', 'Oops');
    store.setTurnPopover('c1', 't1', 'regen', true);

    store.clearLiveMarkers('c1');
    expect(store.rowEntry('c1', 'r1')?.edit?.draft).toBe('one');
    expect(store.rowEntry('c1', 'r1')?.popovers).toEqual({});
    expect(store.rowEntry('c1', 'r1')?.focused).toBe(false);
    expect(store.rowEntry('c1', 'r2')?.confirm?.kind).toBe('move');
    expect(store.focusContext('c1')).toBeNull();
    expect(store.turnEntry('c1', 't1')).toMatchObject({
      greetingError: 'Oops',
      greetingPending: false,
      popovers: {},
    });
  });

  it('keeps maps bounded by deleting empty entries', () => {
    const store = useChatRowUiStore();
    store.setInlineError('c1', 'r1', 'boom');
    expect(store.rowEntry('c1', 'r1')?.inlineError).toBe('boom');
    store.clearInlineError('c1', 'r1');
    expect(store.rowEntry('c1', 'r1')).toBeNull();
    expect(store.chats.c1).toBeUndefined();

    store.setTurnActionFeedback('c1', 't1', 'queued');
    store.setTurnActionFeedback('c1', 't1', '');
    expect(store.turnEntry('c1', 't1')).toBeNull();
    store.setStageCopyFeedback('c1', 's1', 't1', 'copied');
    store.clearStageCopyFeedback('c1', 's1');
    expect(store.stageCopyFeedback('c1', 's1')).toBe('');
    expect(store.chats.c1).toBeUndefined();
  });
});
