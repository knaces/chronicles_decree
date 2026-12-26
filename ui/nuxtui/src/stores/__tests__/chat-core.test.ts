import { describe, expect, it } from 'vitest';
import type { LiveDoc, OutboxRow } from '@/sync';
import type { ChatRow, ChatSettings } from '../../contracts/wire.generated';
import {
  buildContinuePayload,
  buildGenerateReplyPayload,
  buildPartyPayload,
  buildRegeneratePartyPayload,
  buildRegeneratePrimaryPayload,
  buildRegenerateTurnPayload,
  buildSendPayload,
  canGenerateVariant,
  canContinueTail,
  canGenerateReply,
  canGenerateReplyTurn,
  canRegenerateParty,
  canRegeneratePrimary,
  canRegenerateTurn,
  clampGreetingIndex,
  classifyPendingSendOutbox,
  computeTailState,
  deriveComposerBusy,
  deriveComposerState,
  evaluateDraftAfterSend,
  greetingVariants,
  isGreetingBoundary,
  isPendingTextAction,
  isTextJobKind,
  isTextOperation,
  normalizeChatActionError,
  parseGroupedPartyText,
  unsettledSendText,
  partyActivity,
  projectTurns,
  rowVariants,
  searchQueryParams,
  stepGreetingIndex,
  stepVariantIndex,
} from '../chat-core';

function makeRow(overrides: Partial<ChatRow> & { id: string; position: number }): ChatRow {
  const { id, position, ...rest } = overrides;
  const role = rest.role ?? 'assistant';
  const origin = rest.origin ?? '';
  const phase = rest.meta?.phase ?? 'reply';
  return {
    author: role === 'user' ? 'User' : 'Assistant',
    created_at: 1000,
    id,
    member_id: '',
    meta: { phase },
    origin,
    parent: '',
    position,
    revision: 1,
    role,
    text: `row ${id}`,
    turn_ordinal: role === 'user' ? 1 : 0,
    updated_at: 1000,
    variant_index: 0,
    variants: [],
    ...rest,
  };
}

function makeLive(overrides: Partial<LiveDoc> = {}): LiveDoc {
  return {
    jobId: 'job:1',
    chatId: 'chat:1',
    operation: 'send',
    status: 'running',
    stages: [],
    artifacts: [],
    committedRowIds: [],
    committedRows: [],
    cursors: { job: 0, stages: {} },
    updatedAt: 1,
    createdAt: 1,
    ...overrides,
  };
}

function makeSettings(values: Record<string, unknown>): ChatSettings {
  return { values, revision: 1, updated_at: 1000 };
}

describe('parseGroupedPartyText', () => {
  it('parses complete <turn character> sections', () => {
    const sections = parseGroupedPartyText(
      '<turn character="Alice">Hello there.</turn>\n<turn character="Bob">Hi.</turn>',
    );
    expect(sections).toEqual([
      { character: 'Alice', text: 'Hello there.', complete: true },
      { character: 'Bob', text: 'Hi.', complete: true },
    ]);
  });

  it('keeps an unclosed streaming section incomplete', () => {
    const sections = parseGroupedPartyText('<turn character="Alice">Hello</turn><turn character="Bob">Wat');
    expect(sections).toHaveLength(2);
    expect(sections[0]).toEqual({ character: 'Alice', text: 'Hello', complete: true });
    expect(sections[1]).toEqual({ character: 'Bob', text: 'Wat', complete: false });
  });

  it('falls back to one anonymous section for plain text and [] for empty', () => {
    expect(parseGroupedPartyText('plain text')).toEqual([
      { character: '', text: 'plain text', complete: true },
    ]);
    expect(parseGroupedPartyText('')).toEqual([]);
  });
});

describe('projectTurns + live overlay', () => {
  const greeting = makeRow({ id: 'g1', position: 1, origin: 'greeting', role: 'assistant', turn_ordinal: 0 });
  const user = makeRow({ id: 'u1', position: 2, role: 'user', turn_ordinal: 1 });
  const reply = makeRow({ id: 'a1', position: 3, meta: { phase: 'reply' }, turn_ordinal: 1, parent: 'u1' });

  it('groups rows by boundary and marks the newest turn as tail', () => {
    const turns = projectTurns([reply, user, greeting], []);
    expect(turns).toHaveLength(2);
    expect(turns[0]?.turnOrdinal).toBe(0);
    expect(turns[0]?.boundary?.id).toBe('g1');
    expect(turns[0]?.isTail).toBe(false);
    expect(turns[1]?.turnOrdinal).toBe(1);
    expect(turns[1]?.isTail).toBe(true);
    expect(turns[1]?.tailRows.map((row) => row.id)).toEqual(['a1']);
  });

  it('overlays live stages onto the turn span (pending placeholder + streaming text)', () => {
    const live = makeLive({
      stages: [
        { id: 'main', kind: 'primary', state: 'streaming', role: 'assistant', position: 4, text: 'Hel' },
        { id: 'party:p1', kind: 'party', state: 'start', member_id: 'p1', position: 5, text: '' },
        { id: 'image', kind: 'image', state: 'streaming', text: 'ignored' },
      ],
    });
    const turns = projectTurns([greeting, user, reply], [live]);
    const tail = turns[1];
    expect(tail?.liveStages).toHaveLength(2);
    expect(tail?.hasLive).toBe(true);
    expect(tail?.liveStages[0]).toMatchObject({
      id: 'main',
      provisional: true,
      phase: 'reply',
      author: '',
      text: 'Hel',
      reasoning: '',
    });
    expect(tail?.liveStages[1]).toMatchObject({
      id: 'party:p1',
      origin: 'party',
      phase: 'party',
      state: 'start',
      author: 'p1',
    });
    expect(tail?.liveStages.some((stage) => stage.kind === 'image')).toBe(false);
    expect(turns[0]?.liveStages).toHaveLength(0);
  });

  it('projects live reasoning text and defaults missing reasoning to empty', () => {
    // Wave A adds `reasoning` to LiveStageDoc; the defensive cast keeps this
    // assertion valid before and after the sync field lands.
    const reasoningStage = {
      id: 'main',
      kind: 'primary',
      state: 'streaming',
      position: 3,
      text: 'Hel',
      reasoning: 'considering options',
    } as LiveDoc['stages'][number] & { reasoning: string };
    const withReasoning = projectTurns([greeting, user], [makeLive({ stages: [reasoningStage] })]);
    expect(withReasoning[1]?.liveStages[0]?.reasoning).toBe('considering options');
    const withoutReasoning = projectTurns(
      [greeting, user],
      [makeLive({ stages: [{ id: 'main', kind: 'primary', state: 'streaming', position: 3, text: 'Hel' }] })],
    );
    expect(withoutReasoning[1]?.liveStages[0]?.reasoning).toBe('');
  });

  it('parses grouped party stage text into sections', () => {
    const live = makeLive({
      stages: [
        {
          id: 'party:group',
          kind: 'party_group',
          state: 'streaming',
          position: 4,
          text: '<turn character="Alice">Hi</turn><turn character="Bob">Yo',
        },
      ],
    });
    const turns = projectTurns([greeting, user], [live]);
    const stage = turns[1]?.liveStages[0];
    expect(stage?.sections?.[0]).toEqual({ character: 'Alice', text: 'Hi', complete: true });
    expect(stage?.sections?.[1]).toMatchObject({ character: 'Bob', complete: false });
  });

  it('creates a synthetic live turn when no canonical rows exist yet', () => {
    const live = makeLive({
      stages: [{ id: 'main', kind: 'primary', state: 'start', text: '' }],
    });
    const turns = projectTurns([], [live]);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.key).toBe('live');
    expect(turns[0]?.isTail).toBe(true);
    expect(turns[0]?.liveStages).toHaveLength(1);
  });

  it('drops done/remove stages and attaches position-based stages to their turn span', () => {
    const live = makeLive({
      stages: [
        { id: 'stale', kind: 'primary', state: 'done', position: 6, text: '' },
        { id: 'old', kind: 'primary', state: 'streaming', position: 1, text: 'in greeting span' },
      ],
    });
    const turns = projectTurns([greeting, user], [live]);
    expect(turns[0]?.liveStages.map((stage) => stage.id)).toEqual(['old']);
    expect(turns[1]?.liveStages).toHaveLength(0);
  });
});

describe('tail state and continue/generate eligibility', () => {
  const user = makeRow({ id: 'u1', position: 1, role: 'user' });
  const reply = makeRow({ id: 'a1', position: 2, parent: 'u1' });
  const greeting = makeRow({ id: 'g1', position: 1, origin: 'greeting' });

  it('derives empty/user_ended/assistant/streaming', () => {
    expect(computeTailState([], projectTurns([], []), [])).toBe('empty');
    const userTurns = projectTurns([user], []);
    expect(computeTailState([user], userTurns, [])).toBe('user_ended');
    const replyTurns = projectTurns([user, reply], []);
    expect(computeTailState([user, reply], replyTurns, [])).toBe('assistant');
    const greetTurns = projectTurns([greeting], []);
    expect(computeTailState([greeting], greetTurns, [])).toBe('empty');
    const live = makeLive({ stages: [{ id: 'main', kind: 'primary', state: 'start', text: '' }] });
    const liveTurns = projectTurns([user], [live]);
    expect(computeTailState([user], liveTurns, [live])).toBe('streaming');
  });

  it('gates continue/generate-reply on tail state and busy', () => {
    expect(canContinueTail('assistant', false)).toBe(true);
    expect(canContinueTail('assistant', true)).toBe(false);
    expect(canContinueTail('user_ended', false)).toBe(false);
    expect(canGenerateReply('user_ended', false)).toBe(true);
    expect(canGenerateReply('assistant', false)).toBe(false);
  });
});

describe('variants + greeting helpers', () => {
  it('reads variants from the reply row and steps within them', () => {
    const plain = makeRow({ id: 'a1', position: 2 });
    expect(rowVariants(plain)).toEqual({ index: 0, total: 1 });
    const info = rowVariants({ ...plain, variants: ['first', 'second'], variant_index: 1 });
    expect(info).toEqual({ index: 1, total: 2 });
    expect(stepVariantIndex(info, -1)).toBe(0);
    expect(stepVariantIndex(info, 1)).toBeNull();
    expect(stepVariantIndex({ ...info, index: 0 }, 1)).toBe(1);
    expect(stepVariantIndex({ ...info, index: 0 }, -1)).toBeNull();
  });

  it('allows a swipe only on the last variant of the newest sole primary reply', () => {
    const user = makeRow({ id: 'u1', position: 1, role: 'user' });
    const reply = makeRow({ id: 'a1', position: 2, parent: 'u1' });
    const allowed = (...rows: ChatRow[]) => canGenerateVariant(projectTurns(rows, [])[0]!, 'a1');

    expect(allowed(user, reply)).toBe(true);
    const variants = ['first', 'second'];
    expect(allowed(user, { ...reply, variants, variant_index: 1 })).toBe(true);
    expect(allowed(user, { ...reply, variants, variant_index: 0 })).toBe(false);
    // Regenerate would replace neither a continuation nor a party reply in place.
    expect(allowed(user, { ...reply, meta: { phase: 'continue' } })).toBe(false);
    expect(allowed(user, { ...reply, origin: 'party', member_id: '1' })).toBe(false);
    // Party rows after the reply would be deleted.
    const party = makeRow({ id: 'p1', position: 3, parent: 'u1', origin: 'party', member_id: '1' });
    expect(allowed(user, reply, party)).toBe(false);
    // One the user asked for stays, so nothing is lost.
    expect(allowed(user, reply, { ...party, meta: { phase: 'party', asked: true } })).toBe(true);
    // Older turns keep the confirmed Regenerate path.
    const next = makeRow({ id: 'u2', position: 3, role: 'user', turn_ordinal: 2 });
    expect(allowed(user, reply, next)).toBe(false);
  });

  it('allows a swipe on any reply of a present member on the newest turn', () => {
    const user = makeRow({ id: 'u1', position: 1, role: 'user' });
    const reply = makeRow({ id: 'a1', position: 2, parent: 'u1' });
    const one = makeRow({ id: 'p1', position: 3, parent: 'u1', origin: 'party', member_id: '1' });
    const two = { ...one, id: 'p2', position: 4, member_id: '2' };
    const allowed = (rowId: string, members: string[], ...rows: ChatRow[]) =>
      canGenerateVariant(projectTurns(rows, [])[0]!, rowId, members);

    expect(allowed('p1', ['1', '2'], user, reply, one, two)).toBe(true);
    expect(allowed('p2', ['1', '2'], user, reply, one, two)).toBe(true);
    expect(allowed('p2', ['1'], user, reply, one, two)).toBe(false);
    const variants = ['first', 'second'];
    expect(allowed('p1', ['1'], user, reply, { ...one, variants, variant_index: 0 })).toBe(false);
    const next = makeRow({ id: 'u2', position: 5, role: 'user', turn_ordinal: 2 });
    expect(allowed('p1', ['1'], user, reply, one, next)).toBe(false);
    // A reply after the greeting is no greeting.
    const greeting = makeRow({ id: 'g1', position: 1, origin: 'greeting', role: 'assistant' });
    expect(allowed('p1', ['1'], greeting, one)).toBe(true);
  });

  it('marks the stage that writes a new version of a reply', () => {
    const user = makeRow({ id: 'u1', position: 1, role: 'user' });
    const one = makeRow({ id: 'p1', position: 3, parent: 'u1', origin: 'party', member_id: '1' });
    const stages = [{ id: 'party:1', kind: 'party', state: 'start', text: 'New', position: 3 }] as LiveDoc['stages'];
    const stage = (live: Partial<LiveDoc>) =>
      projectTurns([user, one], [makeLive({ operation: 'regenerate', stages, ...live })])[0]!.liveStages[0]!;
    expect(stage({ rewriteRowId: 'p1' })).toMatchObject({ rewriteRowId: 'p1' });
    expect(stage({ rewriteRowId: 'p1' }).beforeAsked).toBeUndefined();
    expect(stage({}).beforeAsked).toBe(true);
    expect(stage({ operation: 'party' }).beforeAsked).toBeUndefined();
  });

  it('reads greetings from chat settings values and clamps/wraps index', () => {
    expect(greetingVariants(makeSettings({ greetings: ['a', 'b'] }))).toEqual(['a', 'b']);
    expect(greetingVariants(makeSettings({ greetings: ['a', 2, null] }))).toEqual(['a']);
    expect(greetingVariants(null)).toEqual([]);
    expect(clampGreetingIndex(5, 2)).toBe(1);
    expect(clampGreetingIndex(-1, 2)).toBe(0);
    expect(clampGreetingIndex(0, 0)).toBe(0);
    expect(stepGreetingIndex(0, 2, 1)).toBe(1);
    expect(stepGreetingIndex(1, 2, 1)).toBe(0);
    expect(stepGreetingIndex(0, 2, -1)).toBe(1);
  });

  it('never targets greeting turns for regenerate or party actions', () => {
    const greeting = makeRow({
      id: 'g1',
      position: 1,
      origin: 'greeting',
      role: 'assistant',
      turn_ordinal: 0,
    });
    const main = makeRow({ id: 'a1', position: 2, parent: 'g1', meta: { phase: 'reply' } });
    const party = makeRow({
      id: 'p1',
      position: 3,
      parent: 'g1',
      origin: 'party',
      member_id: 'm1',
      meta: { phase: 'party' },
    });
    const greetingTurn = { boundary: greeting, rows: [greeting, main, party], tailRows: [main, party] };
    const greetingOnly = { boundary: greeting, rows: [greeting], tailRows: [] };
    expect(isGreetingBoundary(greetingTurn)).toBe(true);
    expect(buildRegeneratePrimaryPayload(greetingTurn)).toBeNull();
    expect(buildRegeneratePartyPayload(greetingTurn)).toBeNull();
    expect(buildRegenerateTurnPayload(greetingTurn, { hasEnabledParty: true })).toBeNull();
    expect(buildGenerateReplyPayload(greetingOnly)).toBeNull();
    expect(canRegeneratePrimary(greetingTurn)).toBe(false);
    expect(canRegenerateParty(greetingTurn)).toBe(false);
    expect(canRegenerateTurn(greetingTurn)).toBe(false);
    expect(canGenerateReplyTurn(greetingOnly)).toBe(false);

    const user = makeRow({ id: 'u1', position: 4, role: 'user', turn_ordinal: 1 });
    const userOnly = { boundary: user, rows: [user], tailRows: [] };
    expect(isGreetingBoundary(userOnly)).toBe(false);
    expect(canGenerateReplyTurn(userOnly)).toBe(true);
    expect(canRegeneratePrimary(userOnly)).toBe(true);
  });
});

describe('composer state derivation', () => {
  const base = {
    draft: '',
    busy: 'idle' as const,
    blockReason: null,
    offlineBlocked: false,
    connection: 'ok' as const,
  };

  it('empty vs text', () => {
    expect(deriveComposerState(base)).toMatchObject({ sendState: 'empty', canSend: false, canStop: false });
    expect(deriveComposerState({ ...base, draft: '  hi  ' })).toMatchObject({
      sendState: 'text',
      canSend: true,
      canStop: false,
    });
  });

  it('running/running_with_text/queued', () => {
    expect(deriveComposerState({ ...base, busy: 'running' })).toMatchObject({
      sendState: 'running',
      canSend: false,
      canStop: true,
    });
    expect(deriveComposerState({ ...base, busy: 'running', draft: 'typed' })).toMatchObject({
      sendState: 'running_with_text',
      canSend: false,
      canStop: true,
    });
    expect(deriveComposerState({ ...base, busy: 'queued', draft: 'typed' })).toMatchObject({
      sendState: 'queued',
      canSend: false,
      canStop: true,
    });
  });

  it('blocks on an unresolved failed action but keeps Stop for a running job', () => {
    expect(
      deriveComposerState({ ...base, draft: 'x', failedActionBlocked: true }),
    ).toMatchObject({
      sendState: 'blocked',
      canSend: false,
      sendDisabledReason: 'Resolve the failed action above (Retry or Discard) first.',
    });
    expect(
      deriveComposerState({ ...base, busy: 'running', failedActionBlocked: true }),
    ).toMatchObject({ sendState: 'running', canStop: true });
  });

  it('offline, chat block, and missing connection disable send', () => {
    expect(
      deriveComposerState({ ...base, draft: 'x', offlineBlocked: true, blockReason: 'offline!' }),
    ).toMatchObject({ sendState: 'offline', canSend: false, sendDisabledReason: 'offline!' });
    expect(
      deriveComposerState({ ...base, draft: 'x', blockReason: 'chat out of sync' }),
    ).toMatchObject({ sendState: 'blocked', canSend: false, sendDisabledReason: 'chat out of sync' });
    expect(deriveComposerState({ ...base, draft: 'x', connection: 'missing' })).toMatchObject({
      sendState: 'no_connection',
      canSend: false,
    });
    expect(deriveComposerState({ ...base, draft: 'x', connection: 'invalid' })).toMatchObject({
      sendState: 'no_connection',
      canSend: false,
      sendDisabledReason: 'The selected connection no longer exists. Pick another in chat settings.',
    });
    expect(
      deriveComposerState({ ...base, draft: 'x', connection: 'unknown' }),
    ).toMatchObject({ sendState: 'text', canSend: true });
  });

  it('offline still allows Stop when busy', () => {
    expect(
      deriveComposerState({ ...base, busy: 'running', offlineBlocked: true, blockReason: 'offline' }),
    ).toMatchObject({ sendState: 'offline', canStop: true, canSend: false });
  });

  it('deriveComposerBusy prioritizes running then queued/pending', () => {
    expect(deriveComposerBusy({ activeJobState: null, hasPendingAction: false })).toBe('idle');
    expect(deriveComposerBusy({ activeJobState: null, hasPendingAction: true })).toBe('queued');
    expect(deriveComposerBusy({ activeJobState: 'queued', hasPendingAction: false })).toBe('queued');
    expect(deriveComposerBusy({ activeJobState: 'running', hasPendingAction: true })).toBe('running');
  });

  it('isPendingTextAction drops stale send rows bound to a terminal job', () => {
    const terminal = new Set(['j-done']);
    const row = (
      overrides: Partial<Pick<OutboxRow, 'actionType' | 'state' | 'jobId'>>,
    ): Pick<OutboxRow, 'actionType' | 'state' | 'jobId'> => ({
      actionType: 'send',
      state: 'inflight',
      jobId: 'j-live',
      ...overrides,
    });
    expect(isPendingTextAction(row({ jobId: 'j-done' }), terminal)).toBe(false);
    expect(isPendingTextAction(row({ state: 'pending', jobId: 'j-done' }), terminal)).toBe(false);
    expect(isPendingTextAction(row({}), terminal)).toBe(true);
    expect(isPendingTextAction(row({ jobId: undefined }), terminal)).toBe(true);
    expect(isPendingTextAction(row({ actionType: 'cancel' }), terminal)).toBe(false);
    expect(isPendingTextAction(row({ state: 'done' }), terminal)).toBe(false);
  });
});

describe('draft rules and pending send classification', () => {
  it('clears accepted draft only when unchanged', () => {
    expect(evaluateDraftAfterSend('accepted', 'hello', 'hello')).toEqual({ draft: 'clear', restoreChip: null });
    expect(evaluateDraftAfterSend('accepted', 'hello', 'other')).toEqual({ draft: 'keep', restoreChip: null });
  });

  it('drops only the sent prefix when the user kept typing', () => {
    const strip = { draft: 'strip', rest: 'world', restoreChip: null };
    expect(evaluateDraftAfterSend('accepted', 'hello', 'hello\nworld', true)).toEqual(strip);
    expect(evaluateDraftAfterSend('accepted', 'hello', 'hello world')).toEqual(strip);
    // Without knowing the attempt was the draft, never cut inside a word.
    expect(evaluateDraftAfterSend('accepted', 'yes', 'yesterday').draft).toBe('keep');
    expect(evaluateDraftAfterSend('accepted', 'yes', 'yes and', false).draft).toBe('keep');
    expect(evaluateDraftAfterSend('pre-seal-failure', 'hello', 'hello world')).toEqual({
      draft: 'keep',
      restoreChip: null,
    });
  });

  it('restores on pre-seal failure, chips when user typed meanwhile', () => {
    expect(evaluateDraftAfterSend('pre-seal-failure', 'hello', 'hello')).toEqual({ draft: 'keep', restoreChip: null });
    expect(evaluateDraftAfterSend('pre-seal-failure', 'hello', '')).toEqual({ draft: 'restore', restoreChip: null });
    expect(evaluateDraftAfterSend('pre-seal-failure', 'hello', '   ')).toEqual({ draft: 'restore', restoreChip: null });
    expect(evaluateDraftAfterSend('pre-seal-failure', 'hello', 'other')).toEqual({
      draft: 'keep',
      restoreChip: 'hello',
    });
  });

  it('classifies outbox rows for tracked sends', () => {
    expect(classifyPendingSendOutbox(undefined)).toEqual({ kind: 'waiting' });
    expect(classifyPendingSendOutbox({ messageKey: 'k', state: 'pending' })).toEqual({ kind: 'waiting' });
    expect(classifyPendingSendOutbox({ messageKey: 'k', state: 'inflight' })).toEqual({ kind: 'waiting' });
    expect(classifyPendingSendOutbox({ messageKey: 'k', state: 'inflight', jobId: 'j1' })).toEqual({ kind: 'accepted' });
    expect(classifyPendingSendOutbox({ messageKey: 'k', state: 'done' })).toEqual({ kind: 'accepted' });
    const stopped = { messageKey: 'k', state: 'done', result: { kind: 'cancelled' } };
    expect(classifyPendingSendOutbox(stopped)).toEqual({ kind: 'unsent' });
    expect(classifyPendingSendOutbox({ ...stopped, jobId: 'j1' })).toEqual({ kind: 'accepted' });

    const busy = classifyPendingSendOutbox({
      messageKey: 'k',
      state: 'failed',
      error: { name: 'ApiError', status: 409, code: 'busy', message: 'busy generation' },
    });
    expect(busy.kind).toBe('pre-seal-failure');
    if (busy.kind === 'pre-seal-failure') {
      expect(busy.definitive).toBe(true);
      expect(busy.error.code).toBe('busy');
    }

    const retryable = classifyPendingSendOutbox({
      messageKey: 'k',
      state: 'failed',
      error: { name: 'ApiError', status: 503, code: 'upstream', message: 'down' },
    });
    expect(retryable).toMatchObject({ kind: 'pre-seal-failure', definitive: false });

    const sealed = classifyPendingSendOutbox({
      messageKey: 'k',
      state: 'failed',
      jobId: 'j1',
      error: { status: 410, code: 'job_lost', message: 'lost' },
    });
    expect(sealed.kind).toBe('post-seal-failure');
  });

  it('normalizes busy errors to "Generation in progress"', () => {
    const err = normalizeChatActionError({ status: 409, code: 'busy', message: 'already active' });
    expect(err.message).toBe('Generation in progress');
    expect(err.code).toBe('busy');
    const validation = normalizeChatActionError({ status: 400, code: 'validation', message: 'bad text' });
    expect(validation.message).toBe('bad text');
  });

  it('reads the text of unresolved sends only', () => {
    const base = {
      chatId: 'chat:1',
      intentKind: 'action-stream' as const,
      actionType: 'send',
      state: 'pending' as const,
      payload: { text: 'hello' },
    };
    expect(unsettledSendText(base, 'chat:1')).toBe('hello');
    expect(unsettledSendText({ ...base, state: 'failed' }, 'chat:1')).toBe('hello');
    expect(unsettledSendText({ ...base, state: 'done' }, 'chat:1')).toBeNull();
    expect(unsettledSendText(base, 'chat:2')).toBeNull();
    expect(unsettledSendText({ ...base, intentKind: 'request' }, 'chat:1')).toBeNull();
    expect(unsettledSendText({ ...base, actionType: 'cancel' }, 'chat:1')).toBeNull();
    expect(unsettledSendText({ ...base, payload: { text: '   ' } }, 'chat:1')).toBeNull();
    expect(unsettledSendText({ ...base, payload: undefined }, 'chat:1')).toBeNull();
  });

  it('classifies text operations and job kinds', () => {
    expect(isTextOperation(null)).toBe(true);
    expect(isTextOperation('send')).toBe(true);
    expect(isTextOperation('regenerate')).toBe(true);
    expect(isTextOperation('cancel')).toBe(false);
    expect(isTextOperation('image')).toBe(false);
    expect(isTextOperation('guided')).toBe(false);
    expect(isTextJobKind('reply')).toBe(true);
    expect(isTextJobKind('continue')).toBe(true);
    expect(isTextJobKind('regenerate')).toBe(true);
    expect(isTextJobKind('image')).toBe(false);
  });
});

describe('payload builders', () => {
  const user = makeRow({ id: 'u1', position: 1, role: 'user' });
  const main = makeRow({ id: 'a1', position: 2, parent: 'u1', meta: { phase: 'reply' } });
  const party = makeRow({
    id: 'p1',
    position: 3,
    parent: 'u1',
    origin: 'party',
    member_id: 'm1',
    meta: { phase: 'party' },
  });
  const turn = { boundary: user, rows: [user, main, party], tailRows: [main, party] };

  it('builds send/continue/party payloads for the strict server shapes', () => {
    expect(buildSendPayload('hi')).toEqual({ text: 'hi' });
    expect(buildContinuePayload()).toEqual({});
    expect(buildPartyPayload()).toEqual({});
  });

  it('builds regenerate payloads with camelCase keepThrough and stage specs', () => {
    expect(buildRegeneratePrimaryPayload(turn)).toEqual({
      keepThrough: 'u1',
      stages: [{ stage: 'main' }],
    });
    expect(buildRegeneratePartyPayload(turn)).toEqual({
      keepThrough: 'a1',
      stages: [{ stage: 'party', kind: 'party', role: 'assistant', origin: 'party' }],
    });
    expect(buildRegenerateTurnPayload(turn, { hasEnabledParty: false })).toEqual({
      keepThrough: 'u1',
      stages: [
        { stage: 'main' },
        { stage: 'party', kind: 'party', role: 'assistant', origin: 'party' },
      ],
    });
    const noPartyTurn = { boundary: user, rows: [user, main], tailRows: [main] };
    expect(buildRegenerateTurnPayload(noPartyTurn)).toEqual({
      keepThrough: 'u1',
      stages: [{ stage: 'main' }],
    });
    expect(buildGenerateReplyPayload(turn)).toBeNull();
    expect(buildGenerateReplyPayload({ boundary: user, rows: [user], tailRows: [] })).toEqual({
      keepThrough: 'u1',
      stages: [{ stage: 'main' }],
    });
  });

  it('party regenerate keeps the main reply when the universe spoke last', () => {
    const world = makeRow({ id: 'w1', position: 4, parent: 'u1', origin: 'universe' });
    const full = { boundary: user, rows: [user, main, party, world], tailRows: [main, party, world] };
    expect(buildRegeneratePartyPayload(full)).toMatchObject({ keepThrough: 'a1' });
  });

  it('party regenerate needs a main reply', () => {
    const partyOnly = { boundary: user, rows: [user, party], tailRows: [party] };
    expect(buildRegeneratePartyPayload(partyOnly)).toBeNull();
  });
});

describe('searchQueryParams', () => {
  it('passes only the server-supported q/limit query keys', () => {
    expect(searchQueryParams({ q: 'key' })).toEqual({ q: 'key' });
    expect(searchQueryParams({ q: 'key', limit: 25 })).toEqual({ q: 'key', limit: 25 });
    expect(searchQueryParams({ q: '' })).toEqual({ q: '' });
  });
});

describe('what the members of the party are doing', () => {
  const members = [{ id: '1', name: 'Mira' }, { id: '2', name: 'Nolan' }];
  const live = (stages: Record<string, unknown>[], operation = 'send') =>
    [{ jobId: 'j', operation, stages: stages.map((stage) => ({ text: '', ...stage })) }] as unknown as LiveDoc[];

  it('tells who writes from who waits, also when a stage has only its name', () => {
    const docs = live([
      { id: 'main', state: 'done' },
      { id: 'party:1', kind: 'party', member_id: '1', state: 'streaming', text: 'Hi' },
      { id: 'party:2', state: 'start' },
      { id: 'universe:1', kind: 'universe', member_id: '2', state: 'streaming' },
    ]);
    expect(partyActivity(members, docs, [], null)).toEqual({
      '1': { state: 'writing', alone: false },
      '2': { state: 'waiting', alone: false },
    });
    expect(partyActivity(members, live([{ id: 'party:1', state: 'start' }], 'party'), [], null)['1']!.alone).toBe(true);
    expect(partyActivity(members, live([{ id: 'party:1', state: 'done' }]), [], null)).toEqual({});
  });

  it('follows the member a consolidated call is writing', () => {
    const at = (text: string) => partyActivity(members, live([{ id: 'party:group', state: 'streaming', text }]), [], null);
    expect(at('<turn character="Mira">Hel')).toEqual({ '1': { state: 'writing' } });
    expect(at('<turn character="Mira">Hello</turn><turn character="nolan">So')).toEqual({ '2': { state: 'writing' } });
  });

  it('keeps how the last try ended until the member writes again', () => {
    const job = {
      id: 'j1', state: 'done', outcome: { silent: ['2'] },
      attempt_errors: [{ stage: 'party:1', message: 'Rate limited' }],
    };
    expect(partyActivity(members, [], [], job)).toEqual({
      '1': { state: 'failed', message: 'Rate limited' },
      '2': { state: 'silent' },
    });
    const wrote = [{ id: 'r1', member_id: '1', meta: { job_id: 'j1' } }] as unknown as ChatRow[];
    expect(partyActivity(members, [], wrote, job)['1']).toBeUndefined();
    expect(partyActivity(members, [], [], { ...job, state: 'running' })).toEqual({});
  });
});
