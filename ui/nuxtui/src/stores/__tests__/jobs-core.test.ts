import { describe, expect, it } from 'vitest';
import type { JobDoc } from '@/sync';
import type { ActionOwner, ActionResponse } from '../../contracts/wire.generated';
import {
  activityOwnership,
  isActiveAction,
  isTerminalTransition,
  jobActivityOpenTarget,
  jobCategory,
  queuedActionKind,
  selectActiveActivity,
  selectActiveJobs,
  selectCompletedJobs,
  selectQueuedActions,
  selectUnseenFailures,
  shouldToastTerminal,
  toQueuedActionRow,
  toastDurationMs,
} from '../jobs-core';
import type { QueuedActionRow, TerminalToastContext } from '../jobs-core';

let seq = 0;
function makeJob(
  overrides: Partial<JobDoc> & { id: string; state: JobDoc['state'] },
): JobDoc {
  seq += 1;
  const owner: ActionOwner = overrides.owner ?? { kind: 'chat', id: 'chat:1' };
  return {
    action_id: `act:${overrides.id}`,
    kind: 'reply',
    owner,
    priority: 0,
    chat_id: 'chat:1',
    created_at: seq,
    updated_at: seq,
    chatId: 'chat:1',
    localUpdatedAt: seq,
    ...overrides,
  } as JobDoc;
}

describe('job selectors', () => {
  const running = makeJob({ id: 'running', state: 'running' });
  const queued1 = makeJob({ id: 'q1', state: 'queued' });
  const queued2 = makeJob({ id: 'q2', state: 'queued' });
  const done1 = makeJob({
    id: 'done1',
    state: 'done',
    kind: 'image',
    finished_at: 1_000,
  });
  const done2 = makeJob({
    id: 'done2',
    state: 'done',
    finished_at: 5_000,
  });
  const error1 = makeJob({
    id: 'error1',
    state: 'error',
    finished_at: 3_000,
  });
  const jobs = [queued2, done1, running, error1, queued1, done2];

  it('active jobs: running first, queued by priority then created_at', () => {
    expect(selectActiveJobs(jobs).map((job) => job.id)).toEqual(['running', 'q1', 'q2']);
  });

  it('completed newest first and capped', () => {
    expect(selectCompletedJobs(jobs).map((job) => job.id)).toEqual(['done2', 'error1', 'done1']);
    expect(selectCompletedJobs(jobs, 2).map((job) => job.id)).toEqual(['done2', 'error1']);
  });

  it('counts failed work of no chat until it was seen', () => {
    const guided = { kind: 'guided', owner: { kind: 'guided', id: 'g' } as ActionOwner, chat_id: undefined, chatId: null };
    const failed = makeJob({ id: 'g1', state: 'error', finished_at: 4_000, ...guided });
    const list = [...jobs, failed, makeJob({ id: 'g2', state: 'done', finished_at: 4_500, ...guided })];
    expect(selectUnseenFailures(list, 0).map((job) => job.id)).toEqual(['g1']);
    expect(selectUnseenFailures(list, 4_000)).toEqual([]);
    expect(selectUnseenFailures(list, 0, new Set(['g1']))).toEqual([]);
  });

  it('detects live -> terminal transitions only', () => {
    expect(isTerminalTransition('running', done1)).toBe(true);
    expect(isTerminalTransition('queued', error1)).toBe(true);
    expect(isTerminalTransition(undefined, done1)).toBe(false);
    expect(isTerminalTransition('done', done1)).toBe(false);
    expect(isTerminalTransition('running', running)).toBe(false);
  });
});

describe('toast gating', () => {
  const done = makeJob({ id: 'done', state: 'done' });
  const error = makeJob({ id: 'error', state: 'error' });
  const cancelled = makeJob({ id: 'cancelled', state: 'cancelled' });

  it('durations: 5s done/cancelled, persistent error', () => {
    expect(toastDurationMs(done)).toBe(5000);
    expect(toastDurationMs(error)).toBeNull();
    expect(toastDurationMs(cancelled)).toBe(5000);
  });
});

let actSeq = 0;
function makeAction(
  overrides: Partial<ActionResponse> & { id: string },
): ActionResponse {
  actSeq += 1;
  const { id, ...rest } = overrides;
  const owner: ActionOwner = overrides.owner ?? { kind: 'chat', id: 'c1' };
  return {
    owner,
    type: 'send',
    payload: {},
    state: 'queued',
    seq: actSeq,
    job_id: '',
    created_at: actSeq,
    updated_at: actSeq,
    revision: 1,
    ...rest,
    id,
  };
}

const terminalCtx = (
  overrides: Partial<TerminalToastContext> = {},
): TerminalToastContext => ({
  activityVisible: false,
  mediaVisible: false,
  chatVisibleIds: [],
  acknowledged: false,
  ...overrides,
});

describe('job categories', () => {
  it('maps job kinds to categories', () => {
    expect(jobCategory({ kind: 'reply' })).toBe('chat');
    expect(jobCategory({ kind: 'continue' })).toBe('chat');
    expect(jobCategory({ kind: 'regenerate' })).toBe('chat');
    expect(jobCategory({ kind: 'image' })).toBe('images');
    expect(jobCategory({ kind: 'guided' })).toBe('guided');
    expect(jobCategory({ kind: 'entity_image' })).toBe('entity');
    expect(jobCategory({ kind: 'tts' })).toBe('other');
  });
});

describe('queued actions from chat_actions records', () => {
  it('filters live non-cancel actions, derives chatId/kind, and sorts by createdAt/seq', () => {
    const records = [
      {
        id: 'c1',
        data: [
          makeAction({ id: 'a2', type: 'regenerate', state: 'queued', seq: 2, created_at: 20 }),
          makeAction({
            id: 'a1',
            type: 'send',
            state: 'running',
            seq: 1,
            created_at: 10,
            job_id: 'j1',
          }),
          makeAction({ id: 'a3', type: 'cancel', state: 'queued', seq: 3, created_at: 30 }),
          makeAction({ id: 'a4', type: 'send', state: 'done', seq: 4, created_at: 40 }),
          makeAction({ id: 'a5', type: 'image', state: 'cancelled', seq: 5, created_at: 50 }),
          makeAction({ id: 'a6', type: 'send', state: 'error', seq: 6, created_at: 60 }),
          makeAction({
            id: 'a7',
            type: 'image.regenerate',
            state: 'queued',
            seq: 5,
            created_at: 15,
            payload: { image_id: 'img1' },
          }),
          makeAction({ id: 'a8', type: 'party', state: 'queued', seq: 7, created_at: 20 }),
        ],
      },
      {
        id: 'c2',
        data: [
          makeAction({
            id: 'b1',
            type: 'party',
            owner: { kind: 'chat', id: 'c2' },
            state: 'queued',
            seq: 1,
            created_at: 5,
          }),
        ],
      },
    ];

    const rows = selectQueuedActions(records);
    // createdAt asc: b1(5), a1(10), a7(15), a2(20/seq2), a8(20/seq7).
    expect(rows.map((row) => row.id)).toEqual(['b1', 'a1', 'a7', 'a2', 'a8']);
    expect(rows[0]).toMatchObject({
      chatId: 'c2',
      type: 'party',
      kind: 'regenerate',
      state: 'queued',
      seq: 1,
      createdAt: 5,
    });
    expect(rows[1]).toMatchObject({
      chatId: 'c1',
      type: 'send',
      kind: 'reply',
      state: 'running',
      jobId: 'j1',
    });
    expect(rows[2]).toMatchObject({ kind: 'image', payload: { image_id: 'img1' } });
    expect(rows[3]).toMatchObject({ kind: 'regenerate' });

    expect(
      queuedActionKind(makeAction({ id: 'k1', type: 'continue' })),
    ).toBe('continue');
    expect(
      queuedActionKind(
        makeAction({ id: 'k2', type: 'image.generate', owner: { kind: 'universe', id: 'u1' } }),
      ),
    ).toBe('entity_image');
    expect(
      queuedActionKind(makeAction({ id: 'k3', type: 'card', owner: { kind: 'guided', id: '' } })),
    ).toBe('guided');
    expect(isActiveAction(makeAction({ id: 'k4', type: 'cancel', state: 'queued' }))).toBe(false);
    expect(isActiveAction(makeAction({ id: 'k5', type: 'send', state: 'running' }))).toBe(true);
    expect(isActiveAction(makeAction({ id: 'k6', type: 'send', state: 'done' }))).toBe(false);

    // Record id fallback to chat owner id when the record id is blank.
    const fallback = toQueuedActionRow('', makeAction({ id: 'fb', owner: { kind: 'chat', id: 'c9' } }));
    expect(fallback.chatId).toBe('c9');
  });
});

describe('activity active list merge', () => {
  it('orders running jobs, queued jobs, then unshadowed action rows', () => {
    const runLow = makeJob({
      id: 'run-low',
      state: 'running',
      priority: 1,
      created_at: 100,
      action_id: 'act:run-low',
    });
    const runHighLate = makeJob({
      id: 'run-high',
      state: 'running',
      priority: 5,
      created_at: 200,
      action_id: 'act:run-high',
    });
    const runHighEarly = makeJob({
      id: 'run-early',
      state: 'running',
      priority: 5,
      created_at: 100,
      action_id: 'act:run-early',
    });
    const queuedHigh = makeJob({
      id: 'q-high',
      state: 'queued',
      priority: 9,
      created_at: 50,
      action_id: 'act:q-high',
    });
    const queuedLow = makeJob({
      id: 'q-low',
      state: 'queued',
      priority: 0,
      created_at: 10,
      action_id: 'act:q-low',
    });
    const done = makeJob({ id: 'done', state: 'done', action_id: 'act:done' });
    const jobDocs = [queuedLow, runLow, done, queuedHigh, runHighLate, runHighEarly];

    const shadowed = toQueuedActionRow(
      'chat:1',
      makeAction({
        id: 'act:run-high',
        type: 'image',
        state: 'running',
        job_id: 'run-high',
        owner: { kind: 'chat', id: 'chat:1' },
      }),
    );
    const queuedLater = toQueuedActionRow(
      'chat:1',
      makeAction({
        id: 'a-q',
        type: 'send',
        state: 'queued',
        created_at: 50,
        seq: 2,
        owner: { kind: 'chat', id: 'chat:1' },
      }),
    );
    const queuedEarlier = toQueuedActionRow(
      'chat:1',
      makeAction({
        id: 'act:stale',
        type: 'party',
        state: 'queued',
        created_at: 40,
        seq: 5,
        owner: { kind: 'chat', id: 'chat:1' },
      }),
    );

    const finished = toQueuedActionRow(
      'chat:1',
      makeAction({ id: 'act:done', type: 'party', state: 'running', owner: { kind: 'chat', id: 'chat:1' } }),
    );

    const items = selectActiveActivity(jobDocs, [queuedLater, shadowed, queuedEarlier, finished]);
    expect(items.map((item) => item.id)).toEqual([
      'run-early',
      'run-high',
      'run-low',
      'q-high',
      'q-low',
      'act:stale',
      'a-q',
    ]);
    expect(items[0]).toMatchObject({
      source: 'job',
      key: 'job:run-early',
      kind: 'reply',
      owner: { kind: 'chat', id: 'chat:1' },
      chatId: 'chat:1',
      state: 'running',
      phase: null,
      priority: 5,
      createdAt: 100,
    });
    const actionItem = items[5];
    expect(actionItem).toMatchObject({
      source: 'action',
      key: 'action:chat:1:act:stale',
      kind: 'regenerate',
      chatId: 'chat:1',
      state: 'queued',
      phase: null,
      priority: 0,
      createdAt: 40,
    });
    if (actionItem?.source === 'action') {
      expect(actionItem.action.type).toBe('party');
    }
  });
});

describe('activity ownership resolver', () => {
  const ctx = { visibleChatIds: ['chat:1'] };

  it('marks visible chat text generation owned and hides Cancel', () => {
    expect(
      activityOwnership(makeJob({ id: 'j-reply', state: 'running', kind: 'reply' }), ctx),
    ).toBe('owned');
    expect(
      activityOwnership(makeJob({ id: 'j-cont', state: 'queued', kind: 'continue' }), ctx),
    ).toBe('owned');
    expect(
      activityOwnership(makeJob({ id: 'j-regen', state: 'running', kind: 'regenerate' }), ctx),
    ).toBe('owned');
    for (const type of ['send', 'regenerate', 'continue', 'party']) {
      const row = toQueuedActionRow(
        'chat:1',
        makeAction({ id: `a-${type}`, type, state: 'queued', owner: { kind: 'chat', id: 'chat:1' } }),
      );
      expect(activityOwnership(row, ctx)).toBe('owned');
    }
    // ActivityActiveItem wrappers resolve the same way.
    const items = selectActiveActivity(
      [makeJob({ id: 'j-reply', state: 'running', kind: 'reply' })],
      [],
    );
    expect(activityOwnership(items[0]!, ctx)).toBe('owned');
  });

  it('marks non-visible text, images, guided, and entity jobs cancellable', () => {
    expect(
      activityOwnership(
        makeJob({
          id: 'j-other',
          state: 'running',
          kind: 'reply',
          chatId: 'chat:2',
          chat_id: 'chat:2',
          owner: { kind: 'chat', id: 'chat:2' },
        }),
        ctx,
      ),
    ).toBe('cancellable');
    expect(
      activityOwnership(
        makeJob({ id: 'j-image', state: 'running', kind: 'image' }),
        ctx,
      ),
    ).toBe('cancellable');
    expect(
      activityOwnership(
        toQueuedActionRow(
          'chat:1',
          makeAction({ id: 'a-image', type: 'image', state: 'queued' }),
        ),
        ctx,
      ),
    ).toBe('cancellable');
    expect(
      activityOwnership(
        makeJob({
          id: 'j-guided',
          state: 'running',
          kind: 'guided',
          owner: { kind: 'guided', id: '' },
          chatId: null,
          chat_id: undefined,
        }),
        ctx,
      ),
    ).toBe('cancellable');
    expect(
      activityOwnership(
        toQueuedActionRow(
          '',
          makeAction({ id: 'a-guided', type: 'card', owner: { kind: 'guided', id: '' } }),
        ),
        ctx,
      ),
    ).toBe('cancellable');
    expect(
      activityOwnership(
        makeJob({
          id: 'j-entity',
          state: 'running',
          kind: 'entity_image',
          owner: { kind: 'universe', id: 'u1' },
          chatId: null,
          chat_id: undefined,
        }),
        ctx,
      ),
    ).toBe('cancellable');
    expect(
      activityOwnership(
        toQueuedActionRow(
          '',
          makeAction({
            id: 'a-entity',
            type: 'image.generate',
            owner: { kind: 'character', id: 'ch1' },
          }),
        ),
        ctx,
      ),
    ).toBe('cancellable');
  });

  it('marks terminal or ownerless items unavailable', () => {
    expect(activityOwnership(makeJob({ id: 'j-done', state: 'done' }), ctx)).toBe('unavailable');
    expect(activityOwnership(makeJob({ id: 'j-cancel', state: 'cancelled' }), ctx)).toBe('unavailable');
    expect(activityOwnership(makeJob({ id: 'j-error', state: 'error' }), ctx)).toBe('unavailable');
    expect(
      activityOwnership(
        makeJob({
          id: 'j-orphan',
          state: 'running',
          kind: 'custom',
          owner: { kind: 'system', id: 'sys' },
          chatId: null,
          chat_id: undefined,
        }),
        ctx,
      ),
    ).toBe('unavailable');
    const orphanAction: QueuedActionRow = {
      id: 'a-orphan',
      chatId: null,
      owner: { kind: 'system', id: 'sys' },
      type: 'custom',
      kind: 'custom',
      state: 'queued',
      jobId: '',
      seq: 1,
      payload: {},
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
    };
    expect(activityOwnership(orphanAction, ctx)).toBe('unavailable');
  });
});

describe('terminal toast visibility gate', () => {
  const doneReply = makeJob({
    id: 'd1',
    state: 'done',
    kind: 'reply',
    chatId: 'chat:1',
    chat_id: 'chat:1',
  });
  const cancelledReply = makeJob({
    id: 'c1',
    state: 'cancelled',
    kind: 'reply',
    chatId: 'chat:1',
    chat_id: 'chat:1',
  });
  const imageJob = makeJob({
    id: 'i1',
    state: 'done',
    kind: 'image',
    chatId: 'chat:1',
    chat_id: 'chat:1',
  });
  const entityJob = makeJob({
    id: 'e1',
    state: 'done',
    kind: 'entity_image',
    owner: { kind: 'universe', id: 'u1' },
    chatId: null,
    chat_id: undefined,
  });
  const guidedJob = makeJob({
    id: 'g1',
    state: 'error',
    kind: 'guided',
    owner: { kind: 'guided', id: '' },
    chatId: null,
    chat_id: undefined,
  });

  it('toasts only terminal outcomes when owning surfaces are not visible', () => {
    expect(shouldToastTerminal(makeJob({ id: 'live', state: 'running' }), terminalCtx())).toBe(false);
    expect(shouldToastTerminal(doneReply, terminalCtx())).toBe(true);
    expect(shouldToastTerminal(cancelledReply, terminalCtx())).toBe(true);
    expect(shouldToastTerminal(guidedJob, terminalCtx())).toBe(true);
    // A part of a document is quiet unless it failed.
    const part = { ...guidedJob, state: 'done' as const, about: { document: true } };
    expect(shouldToastTerminal(part, terminalCtx())).toBe(false);
    expect(shouldToastTerminal({ ...part, state: 'error' as const }, terminalCtx())).toBe(true);

    expect(shouldToastTerminal(doneReply, terminalCtx({ acknowledged: true }))).toBe(false);
  });

  it('suppresses every terminal when Activity is visible (including cancelled/image)', () => {
    const visible = terminalCtx({ activityVisible: true });
    expect(shouldToastTerminal(doneReply, visible)).toBe(false);
    expect(shouldToastTerminal(cancelledReply, visible)).toBe(false);
    expect(shouldToastTerminal(imageJob, visible)).toBe(false);
    expect(shouldToastTerminal(guidedJob, visible)).toBe(false);
    expect(shouldToastTerminal(entityJob, visible)).toBe(false);
  });

  it('suppresses text jobs when their chat is visible and image jobs when media is visible', () => {
    expect(
      shouldToastTerminal(doneReply, terminalCtx({ chatVisibleIds: ['chat:1'] })),
    ).toBe(false);
    expect(
      shouldToastTerminal(doneReply, terminalCtx({ chatVisibleIds: ['chat:2'] })),
    ).toBe(true);
    // chatId null falls back to chat_id.
    expect(
      shouldToastTerminal(
        makeJob({ id: 'fallback', state: 'done', kind: 'continue', chatId: null, chat_id: 'chat:1' }),
        terminalCtx({ chatVisibleIds: ['chat:1'] }),
      ),
    ).toBe(false);

    expect(shouldToastTerminal(imageJob, terminalCtx({ mediaVisible: true }))).toBe(false);
    expect(shouldToastTerminal(imageJob, terminalCtx({ mediaVisible: false }))).toBe(true);
    // Entity gallery jobs are not owned by the chat Media panel.
    expect(shouldToastTerminal(entityJob, terminalCtx({ mediaVisible: true }))).toBe(true);
    // Guideds have no owning surface yet; only activity visibility suppresses.
    expect(shouldToastTerminal(guidedJob, terminalCtx({ mediaVisible: true }))).toBe(true);
  });
});

describe('job activity open target', () => {
  it('maps chat jobs to chat targets with turn/row/image anchors', () => {
    expect(
      jobActivityOpenTarget(
        makeJob({
          id: 'j-chat',
          state: 'running',
          chat_id: 'c1',
          chatId: 'c1',
          turn_id: 'r9',
          image_id: 'img1',
        }),
      ),
    ).toEqual({
      type: 'chat',
      chatId: 'c1',
      turnId: 'r9',
      row: 'r9',
      imageId: 'img1',
    });
    expect(
      jobActivityOpenTarget(
        makeJob({ id: 'j-plain', state: 'queued', chat_id: 'c2', chatId: 'c2' }),
      ),
    ).toEqual({
      type: 'chat',
      chatId: 'c2',
      turnId: null,
      row: null,
      imageId: null,
    });
    // Chat owner id is a chatId fallback; ctx can supply a fallback too.
    expect(
      jobActivityOpenTarget(
        makeJob({
          id: 'j-owner',
          state: 'running',
          chatId: null,
          chat_id: undefined,
          owner: { kind: 'chat', id: 'c3' },
        }),
      ),
    ).toMatchObject({ type: 'chat', chatId: 'c3' });
    expect(
      jobActivityOpenTarget(
        makeJob({
          id: 'j-ctx',
          state: 'running',
          kind: 'reply',
          chatId: null,
          chat_id: undefined,
          owner: { kind: 'system', id: '' },
        }),
        { chatId: 'c9' },
      ),
    ).toMatchObject({ type: 'chat', chatId: 'c9' });
  });

  it('maps entity_image, guided, and queued action targets', () => {
    expect(
      jobActivityOpenTarget(
        makeJob({
          id: 'j-universe',
          state: 'running',
          kind: 'entity_image',
          owner: { kind: 'universe', id: 'u1' },
          chatId: null,
          chat_id: undefined,
        }),
      ),
    ).toEqual({ type: 'entity', entityKind: 'universe', entityId: 'u1' });
    expect(
      jobActivityOpenTarget(
        makeJob({
          id: 'j-char',
          state: 'running',
          kind: 'entity_image',
          owner: { kind: 'character', id: 'ch1' },
          chatId: null,
          chat_id: undefined,
        }),
      ),
    ).toEqual({ type: 'entity', entityKind: 'character', entityId: 'ch1' });
    expect(
      jobActivityOpenTarget(
        makeJob({
          id: 'j-guided',
          state: 'running',
          kind: 'guided',
          owner: { kind: 'guided', id: '' },
          chatId: null,
          chat_id: undefined,
        }),
      ),
    ).toEqual({ type: 'guided', jobId: 'j-guided' });

    expect(
      jobActivityOpenTarget(
        toQueuedActionRow(
          'c1',
          makeAction({
            id: 'a-anchor',
            type: 'image',
            payload: { anchor_turn_id: 'r7' },
            owner: { kind: 'chat', id: 'c1' },
          }),
        ),
      ),
    ).toEqual({ type: 'chat', chatId: 'c1', turnId: null, row: 'r7', imageId: null });
    expect(
      jobActivityOpenTarget(
        toQueuedActionRow(
          'c1',
          makeAction({
            id: 'a-regen',
            type: 'regenerate',
            payload: { keepThrough: 'r3' },
            owner: { kind: 'chat', id: 'c1' },
          }),
        ),
      ),
    ).toEqual({ type: 'chat', chatId: 'c1', turnId: null, row: 'r3', imageId: null });
    expect(
      jobActivityOpenTarget(
        toQueuedActionRow(
          'c1',
          makeAction({
            id: 'a-img-regen',
            type: 'image.regenerate',
            payload: { image_id: 'img5' },
            owner: { kind: 'chat', id: 'c1' },
          }),
        ),
      ),
    ).toEqual({ type: 'chat', chatId: 'c1', turnId: null, row: null, imageId: 'img5' });
    expect(
      jobActivityOpenTarget(
        toQueuedActionRow(
          '',
          makeAction({ id: 'a-card', type: 'card', owner: { kind: 'guided', id: '' } }),
        ),
      ),
    ).toEqual({ type: 'guided', jobId: null });
    // A voice preview shares the queue of the guided cards, not their dialog.
    const preview = makeAction({ id: 'a-voice', type: 'speech.preview', owner: { kind: 'guided', id: '' } });
    expect(queuedActionKind(preview)).toBe('tts');
    expect(jobActivityOpenTarget(toQueuedActionRow('', preview))).toBeNull();
    expect(
      jobActivityOpenTarget(
        toQueuedActionRow(
          '',
          makeAction({
            id: 'a-entity',
            type: 'image.generate',
            owner: { kind: 'character', id: 'ch1' },
          }),
        ),
      ),
    ).toEqual({ type: 'entity', entityKind: 'character', entityId: 'ch1' });
    expect(
      jobActivityOpenTarget(
        makeJob({
          id: 'j-unknown',
          state: 'running',
          kind: 'custom',
          owner: { kind: 'system', id: 'x' },
          chatId: null,
          chat_id: undefined,
        }),
      ),
    ).toBeNull();
  });
});
