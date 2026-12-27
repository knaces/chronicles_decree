import { describe, expect, it } from 'vitest';
import type { ActivityActionItem, ActivityJobItem, QueuedActionRow } from '@/stores/jobs-core';
import {
  ACTIVITY_FILTER_TABS,
  actionTitle,
  activityElapsedLabel,
  activityKindLabel,
  activityOpeningWords,
  activityRetryLabel,
  activityStatusColor,
  activityStatusLabel,
  activityTargetLabel,
  chatPanelVisibilityShowsSurface,
  cleanText,
  filterCompletedByTab,
  isImageJob,
  jobChatId,
  jobThumbnailImageId,
  jobTitle,
  panelLayoutShowsSurface,
  popoutOwnsActivity,
  popoutOwnsMedia,
  toastColorForJob,
  toastDescription,
  toastTitle,
  visibleChatIdsForRoute,
} from '../activity-helpers';
import type { ActivityJobDoc } from '../activity-helpers';

const T0 = Date.parse('2026-01-01T00:00:00.000Z');

function makeJob(overrides: Partial<ActivityJobDoc> = {}): ActivityJobDoc {
  const owner = overrides.owner ?? { kind: 'chat', id: 'c1' };
  return {
    action_id: 'act:job-1',
    created_at: T0,
    updated_at: T0,
    owner,
    kind: 'reply',
    priority: 0,
    state: 'running',
    chat_id: 'c1',
    chatId: 'c1',
    localUpdatedAt: T0,
    ...overrides,
    id: overrides.id ?? 'job-1',
  };
}

function jobItem(job: ActivityJobDoc, overrides: Partial<ActivityJobItem> = {}): ActivityJobItem {
  const owner = job.owner ?? null;
  const chatId =
    job.chatId ?? job.chat_id ?? (owner?.kind === 'chat' ? owner.id : null);
  return {
    source: 'job',
    key: `job:${job.id}`,
    id: job.id,
    job,
    kind: job.kind,
    owner,
    chatId: chatId ?? null,
    state: job.state === 'running' ? 'running' : 'queued',
    phase: typeof job.phase === 'string' && job.phase.length > 0 ? job.phase : null,
    priority: typeof job.priority === 'number' ? job.priority : 0,
    createdAt: job.created_at,
    updatedAt: job.updated_at,
    ...overrides,
  };
}

function makeActionRow(overrides: Partial<QueuedActionRow> = {}): QueuedActionRow {
  return {
    id: 'act-1',
    chatId: 'c1',
    owner: { kind: 'chat', id: 'c1' },
    type: 'send',
    kind: 'reply',
    state: 'queued',
    jobId: '',
    seq: 1,
    payload: {},
    revision: 1,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

function actionItem(row: QueuedActionRow, overrides: Partial<ActivityActionItem> = {}): ActivityActionItem {
  return {
    source: 'action',
    key: `action:${row.chatId ?? ''}:${row.id}`,
    id: row.id,
    action: row,
    kind: row.kind,
    owner: row.owner,
    chatId: row.chatId,
    state: row.state,
    phase: null,
    priority: 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...overrides,
  };
}

describe('guided work', () => {
  const about = (host: Record<string, unknown>, extra = {}) => ({
    kind: 'greeting',
    host,
    scenario: 'Harbor at dawn',
    rewrites: null,
    ...extra,
  });
  const names = { universe: (id: string) => (id === 'u1' ? 'Tidewater' : undefined) };

  it('names what was written, for which card, and how it begins', () => {
    const job = makeJob({
      kind: 'guided',
      state: 'done',
      owner: { kind: 'guided', id: '' },
      chat_id: undefined,
      chatId: null,
      about: about({ hostKind: 'universe', hostId: 'u1' }),
      artifacts: [{ kind: 'guided', row: { kind: 'greeting', artifact: { greetings: ['The bell rings.'] } } }],
    } as unknown as Partial<ActivityJobDoc>);
    expect(activityKindLabel(job)).toBe('Guided greeting');
    expect(activityTargetLabel(job, names)).toBe('Tidewater / Harbor at dawn');
    expect(activityOpeningWords(job)).toBe('The bell rings.');
    expect(toastTitle(job)).toBe('Guided greeting completed');
  });

  it('names a lorebook, a new record and a deleted card', () => {
    const target = (host: Record<string, unknown>, extra = {}) =>
      activityTargetLabel(
        makeJob({
          kind: 'guided',
          owner: { kind: 'guided', id: '' },
          chat_id: undefined,
          chatId: null,
          about: about(host, { scenario: null, ...extra }),
        } as unknown as Partial<ActivityJobDoc>),
        names,
      );
    expect(target({ hostKind: 'lore_entry', hostId: 'b1', book: { name: 'Tides' } })).toBe('Lorebook Tides');
    expect(target({ hostKind: 'universe', hostId: 'new:universe' }, { kind: 'universe' })).toBe('New universe');
    expect(target({ hostKind: 'universe', hostId: 'gone' })).toBe('Deleted card');
  });
});

describe('activity titles', () => {
  it('maps job kinds and falls back to raw kinds', () => {
    expect(jobTitle('reply')).toBe('Reply');
    expect(jobTitle('regenerate')).toBe('Regenerate');
    expect(jobTitle('party')).toBe('Party');
    expect(jobTitle('continue')).toBe('Continue');
    expect(jobTitle('image')).toBe('Image');
    expect(jobTitle('entity_image')).toBe('Entity image');
    expect(jobTitle('guided')).toBe('Guided');
    expect(jobTitle('tts')).toBe('Speech');
    expect(jobTitle('cancel')).toBe('Cancel');
    expect(jobTitle('custom-kind')).toBe('custom-kind');
  });

  it('maps queued action types and falls back to raw types', () => {
    expect(actionTitle('send')).toBe('Reply');
    expect(actionTitle('regenerate')).toBe('Regenerate');
    expect(actionTitle('party')).toBe('Party');
    expect(actionTitle('continue')).toBe('Continue');
    expect(actionTitle('image')).toBe('Image');
    expect(actionTitle('image.regenerate')).toBe('Regenerate image');
    expect(actionTitle('image.generate')).toBe('Entity image');
    expect(actionTitle('card')).toBe('Guided');
    expect(actionTitle('tts')).toBe('Speech');
    expect(actionTitle('cancel')).toBe('Cancel');
    expect(actionTitle('mystery')).toBe('mystery');
  });

  it('derives the active row label from the job kind or action type', () => {
    expect(activityKindLabel(jobItem(makeJob({ kind: 'continue' })))).toBe('Continue');
    // Party actions carry the mapped regenerate job kind but title as Party.
    expect(
      activityKindLabel(
        actionItem(makeActionRow({ type: 'party', kind: 'regenerate' })),
      ),
    ).toBe('Party');
    expect(
      activityKindLabel(actionItem(makeActionRow({ type: 'image.regenerate', kind: 'image' }))),
    ).toBe('Regenerate image');
    expect(activityKindLabel(jobItem(makeJob({ kind: 'mystery' })))).toBe('mystery');
    // The same name while it waits and once it runs.
    const party = (payload: object) => activityKindLabel(actionItem(makeActionRow({ type: 'party', kind: 'reply', payload })));
    const work = (name: string) => activityKindLabel(jobItem(makeJob({ kind: 'reply', work: name })));
    expect([party({ world: true }), work('world')]).toEqual(['World reacts', 'World reacts']);
    expect([party({ member_ids: ['1'] }), work('party_reply')]).toEqual(['Party reply', 'Party reply']);
    expect([party({}), work('party')]).toEqual(['Party', 'Party']);
    expect(work('message')).toBe('Message');
  });
});

describe('exported job facts', () => {
  it('derives job chat ids from local/wire/owner fields', () => {
    expect(jobChatId(makeJob({ chatId: 'local-c1', chat_id: 'wire-c1' }))).toBe('local-c1');
    expect(jobChatId(makeJob({ chatId: null, chat_id: 'wire-c1' }))).toBe('wire-c1');
    expect(
      jobChatId(makeJob({ chatId: null, chat_id: undefined, owner: { kind: 'chat', id: 'owner-c1' } })),
    ).toBe('owner-c1');
    expect(
      jobChatId(makeJob({ chatId: null, chat_id: undefined, owner: { kind: 'guided', id: '' } })),
    ).toBeNull();
    expect(jobChatId(makeActionRow({ chatId: 'act-c1' }))).toBe('act-c1');
    expect(jobChatId(makeActionRow({ chatId: null, owner: { kind: 'chat', id: 'act-owner' } }))).toBe(
      'act-owner',
    );
  });

  it('identifies image and entity-image jobs/actions and trims text fields', () => {
    expect(isImageJob(makeJob({ kind: 'image' }))).toBe(true);
    expect(isImageJob(makeJob({ kind: 'entity_image' }))).toBe(true);
    expect(isImageJob(makeJob({ kind: 'reply' }))).toBe(false);
    expect(isImageJob(makeActionRow({ type: 'image', kind: 'image' }))).toBe(true);
    expect(isImageJob(makeActionRow({ type: 'send', kind: 'reply' }))).toBe(false);

    expect(cleanText('  value  ')).toBe('value');
    expect(cleanText('   ')).toBeNull();
    expect(cleanText(undefined)).toBeNull();
    expect(cleanText(42)).toBeNull();
  });
});

describe('activity target labels', () => {
  it('names chat and picture targets without ids', () => {
    const job = makeJob({ chat_id: 'c1', chatId: 'c1', turn_id: 'r9', image_id: 'img1' });
    expect(activityTargetLabel(job)).toBe('Chat / Picture');
    expect(
      activityTargetLabel(makeJob({ chat_id: 'c2', chatId: 'c2' }), { chat: () => 'Harbor' }),
    ).toBe('Harbor');
  });

  it('labels entity, guided, and owner targets when there is no chat id', () => {
    const universe = makeJob({
      kind: 'entity_image',
      owner: { kind: 'universe', id: 'u1' },
      chat_id: undefined,
      chatId: null,
    });
    expect(activityTargetLabel(universe)).toBe('Universe');
    const bundled = makeJob({
      kind: 'entity_image',
      owner: { kind: 'universe', id: 'u1.keeper' },
      chat_id: undefined,
      chatId: null,
    });
    expect(activityTargetLabel(bundled, { universe: (id) => (id === 'u1' ? 'Harbor' : '') })).toBe('Harbor');
    const character = makeJob({
      kind: 'entity_image',
      owner: { kind: 'character', id: 'ch1' },
      chat_id: undefined,
      chatId: null,
    });
    expect(activityTargetLabel(character)).toBe('Character');
    const guided = makeJob({
      kind: 'guided',
      owner: { kind: 'guided', id: '' },
      chat_id: undefined,
      chatId: null,
    });
    expect(activityTargetLabel(guided)).toBe('Guided add');
    const owner = makeJob({
      kind: 'custom',
      owner: { kind: 'system', id: 'sys' },
      chat_id: undefined,
      chatId: null,
    });
    expect(activityTargetLabel(owner)).toBe('No target');
    expect(
      activityTargetLabel(
        makeJob({
          kind: 'custom',
          owner: { kind: '', id: '' },
          chat_id: undefined,
          chatId: null,
        }),
      ),
    ).toBe('No target');
  });

  it('uses action payload ids, target locks, and owner chat fallback', () => {
    const row = makeActionRow({
      chatId: 'c1',
      payload: { turn_id: 't1', image_id: 'i1' },
    });
    expect(activityTargetLabel(actionItem(row))).toBe('Chat / Picture');
    expect(activityTargetLabel(row)).toBe('Chat / Picture');

    const noChatRow = makeActionRow({
      chatId: null,
      owner: { kind: 'player', id: 'p1' },
      payload: {},
    });
    expect(activityTargetLabel(noChatRow)).toBe('No target');

    const locked = makeJob({
      chat_id: undefined,
      chatId: null,
      owner: { kind: 'system', id: 'sys' },
      target_lock: { chat_id: 'c9', turn: 'r9', member: 'm1', type: 'turn' },
    });
    expect(activityTargetLabel(locked)).toBe('Chat / Party member');

    const chatWithLock = makeJob({
      chat_id: 'c1',
      chatId: 'c1',
      target_lock: { member: 'm2', type: 'member' },
    });
    expect(activityTargetLabel(chatWithLock)).toBe('Chat / Party member');
  });
});

describe('activity elapsed labels', () => {
  it('formats live elapsed as M:SS and H:MM:SS', () => {
    const job = makeJob({ started_at: T0, created_at: T0 - 1000 });
    expect(activityElapsedLabel(job, T0)).toBe('0:00');
    expect(activityElapsedLabel(job, T0 + 65_500)).toBe('1:05');
    expect(activityElapsedLabel(job, T0 + 3_725_000)).toBe('1:02:05');
    expect(activityElapsedLabel(job, T0 - 5000)).toBe('0:00');
  });

  it('falls back started_at -> created_at -> localUpdatedAt for live elapsed', () => {
    const queued = makeJob({
      state: 'queued',
      started_at: undefined,
      created_at: T0 - 2000,
      localUpdatedAt: T0 - 9000,
    });
    expect(activityElapsedLabel(queued, T0)).toBe('0:02');

    const localOnly = makeJob({
      state: 'running',
      started_at: undefined,
      created_at: 0,
      updated_at: 0,
      localUpdatedAt: T0,
    });
    expect(activityElapsedLabel(localOnly, T0 + 5000)).toBe('0:05');

    const never = makeJob({
      state: 'queued',
      started_at: undefined,
      created_at: 0,
      updated_at: 0,
      localUpdatedAt: 0,
    });
    expect(activityElapsedLabel(never, T0)).toBe('0:00');
  });

  it('formats completed rows as took from start to finished/updated/localUpdatedAt', () => {
    const done = makeJob({
      state: 'done',
      started_at: T0,
      finished_at: T0 + 12_000,
      updated_at: T0 + 20_000,
    });
    expect(activityElapsedLabel(done, T0 + 9_999_999)).toBe('took 0:12');

    const cancelled = makeJob({
      state: 'cancelled',
      started_at: T0,
      finished_at: undefined,
      updated_at: T0 + 4000,
    });
    expect(activityElapsedLabel(cancelled, T0 + 9_999_999)).toBe('took 0:04');

    const errored = makeJob({
      state: 'error',
      started_at: T0,
      finished_at: undefined,
      created_at: T0,
      updated_at: 0,
      localUpdatedAt: T0 + 3000,
    });
    expect(activityElapsedLabel(errored, T0 + 9_999_999)).toBe('took 0:03');

    const long = makeJob({
      state: 'done',
      started_at: T0,
      finished_at: T0 + 3_725_000,
    });
    expect(activityElapsedLabel(long, T0)).toBe('took 1:02:05');
  });

  it('formats queued action elapsed from its createdAt', () => {
    const item = actionItem(makeActionRow({ createdAt: T0, updatedAt: T0 }));
    expect(activityElapsedLabel(item, T0 + 65_500)).toBe('1:05');
  });
});

describe('activity retry/attempt labels', () => {
  it('labels attempts only above the first retry', () => {
    expect(activityRetryLabel(makeJob({ retry_attempt: 1 }), T0).attemptLabel).toBeNull();
    expect(activityRetryLabel(makeJob({ retry_attempt: 2 }), T0).attemptLabel).toBe('Attempt 2');
    expect(activityRetryLabel(makeJob({ retry_attempt: 4 }), T0).attemptLabel).toBe('Attempt 4');
    expect(activityRetryLabel(makeJob(), T0).attemptLabel).toBeNull();
  });

  it('computes the throttled/retry countdown from retry_after and clamps to Retrying...', () => {
    const job = makeJob({
      state: 'running',
      localUpdatedAt: T0,
      retry_after: 10,
    });
    expect(activityRetryLabel(job, T0 - 500).retryLabel).toBe('Retry in 11s');
    expect(activityRetryLabel(job, T0).retryLabel).toBe('Retry in 10s');
    expect(activityRetryLabel(job, T0 + 2500).retryLabel).toBe('Retry in 8s');
    expect(activityRetryLabel(job, T0 + 10_000).retryLabel).toBe('Retrying...');
    expect(activityRetryLabel(job, T0 + 15_000).retryLabel).toBe('Retrying...');

    const throttled = makeJob({ state: 'queued', throttled: true, retry_after: undefined });
    expect(activityRetryLabel(throttled, T0).retryLabel).toBe('Retrying...');

    const throttledWithRetry = makeJob({
      state: 'running',
      throttled: true,
      retry_after: 5,
      localUpdatedAt: T0,
    });
    expect(activityRetryLabel(throttledWithRetry, T0).retryLabel).toBe('Retry in 5s');

    // Terminal jobs never show a countdown.
    const done = makeJob({
      state: 'done',
      retry_after: 10,
      throttled: true,
      localUpdatedAt: T0,
    });
    expect(activityRetryLabel(done, T0).retryLabel).toBeNull();

    // Actions have no job retry fields.
    expect(activityRetryLabel(actionItem(makeActionRow()), T0)).toEqual({
      attemptLabel: null,
      retryLabel: null,
      errorSummary: null,
    });
  });

  it('summarizes the last attempt error (stage/message/code or count)', () => {
    const one = makeJob({
      attempt_errors: [{ stage: 'stream', message: 'Timed out', code: 'timeout' }],
    });
    expect(activityRetryLabel(one, T0).errorSummary).toBe('stream: Timed out (timeout)');

    const noCode = makeJob({ attempt_errors: [{ stage: 'connect', message: 'Refused' }] });
    expect(activityRetryLabel(noCode, T0).errorSummary).toBe('connect: Refused');

    const stageCode = makeJob({ attempt_errors: [{ stage: 'connect', code: 'refused' }] });
    expect(activityRetryLabel(stageCode, T0).errorSummary).toBe('connect (refused)');

    const two = makeJob({
      attempt_errors: [
        { stage: 'connect', message: 'Refused', code: 'refused' },
        { stage: 'stream', message: 'Closed early', code: 'eof' },
      ],
    });
    expect(activityRetryLabel(two, T0).errorSummary).toBe(
      '2 attempt errors; last: stream: Closed early (eof)',
    );

    expect(activityRetryLabel(makeJob({ attempt_errors: [] }), T0).errorSummary).toBeNull();
    expect(activityRetryLabel(makeJob(), T0).errorSummary).toBeNull();
  });
});

describe('activity status labels', () => {
  it('maps states to human labels and badge colors', () => {
    expect(activityStatusLabel(jobItem(makeJob({ state: 'running' })))).toBe('Working');
    expect(activityStatusLabel(jobItem(makeJob({ state: 'queued' })))).toBe('Queued');
    expect(activityStatusLabel(makeJob({ state: 'done' }))).toBe('Done');
    expect(activityStatusLabel(makeJob({ state: 'cancelled' }))).toBe('Cancelled');
    expect(activityStatusLabel(makeJob({ state: 'error' }))).toBe('Failed');
    expect(activityStatusLabel(makeJob({ state: 'weird' }))).toBe('weird');

    expect(activityStatusColor(jobItem(makeJob({ state: 'running' })))).toBe('info');
    expect(activityStatusColor(jobItem(makeJob({ state: 'queued' })))).toBe('neutral');
    expect(activityStatusColor(makeJob({ state: 'done' }))).toBe('success');
    expect(activityStatusColor(makeJob({ state: 'cancelled' }))).toBe('neutral');
    expect(activityStatusColor(makeJob({ state: 'error' }))).toBe('error');
    expect(activityStatusColor(makeJob({ state: 'weird' }))).toBe('neutral');
  });
});

describe('completed tab filters', () => {
  it('exposes the five tabs and maps job kinds to single categories', () => {
    expect(ACTIVITY_FILTER_TABS.map((tab) => tab.value)).toEqual([
      'all',
      'chat',
      'images',
      'guided',
      'entity',
    ]);
    const jobs = [
      makeJob({ id: 'reply', kind: 'reply', state: 'done' }),
      makeJob({ id: 'cont', kind: 'continue', state: 'done' }),
      makeJob({ id: 'regen', kind: 'regenerate', state: 'done' }),
      makeJob({ id: 'img', kind: 'image', state: 'done' }),
      makeJob({ id: 'guided', kind: 'guided', state: 'error' }),
      makeJob({ id: 'entity', kind: 'entity_image', state: 'done' }),
      makeJob({ id: 'tts', kind: 'tts', state: 'done' }),
      makeJob({ id: 'other', kind: 'weird', state: 'cancelled' }),
    ];
    expect(filterCompletedByTab(jobs, 'all').map((job) => job.id)).toEqual([
      'reply',
      'cont',
      'regen',
      'img',
      'guided',
      'entity',
      'tts',
      'other',
    ]);
    expect(filterCompletedByTab(jobs, 'chat').map((job) => job.id)).toEqual([
      'reply',
      'cont',
      'regen',
    ]);
    expect(filterCompletedByTab(jobs, 'images').map((job) => job.id)).toEqual(['img']);
    expect(filterCompletedByTab(jobs, 'guided').map((job) => job.id)).toEqual(['guided']);
    expect(filterCompletedByTab(jobs, 'entity').map((job) => job.id)).toEqual(['entity']);
  });
});

describe('thumbnail ids and route visibility', () => {
  it('returns image ids for image jobs and actions only', () => {
    const image = makeJob({ kind: 'image', image_id: 'img1', state: 'done' });
    expect(jobThumbnailImageId(image)).toBe('img1');

    const outcome = makeJob({
      kind: 'image',
      image_id: undefined,
      outcome: { image_id: 'img2' },
    });
    expect(jobThumbnailImageId(outcome)).toBe('img2');

    const entity = makeJob({
      kind: 'entity_image',
      image_id: 'img3',
      owner: { kind: 'universe', id: 'u1' },
      chat_id: undefined,
      chatId: null,
    });
    expect(jobThumbnailImageId(entity)).toBe('img3');

    const action = actionItem(
      makeActionRow({ type: 'image', kind: 'image', payload: { image_id: 'img4' } }),
    );
    expect(jobThumbnailImageId(action)).toBe('img4');

    const reply = makeJob({ kind: 'reply', image_id: 'img5' });
    expect(jobThumbnailImageId(reply)).toBeNull();
    expect(jobThumbnailImageId(makeJob({ kind: 'image' }))).toBeNull();
  });

  it('computes visible chat ids from the chat route and chat-context popout hosts', () => {
    expect(visibleChatIdsForRoute({ routeName: 'chat', activeChatId: 'c1' })).toEqual(['c1']);
    expect(visibleChatIdsForRoute({ routeName: 'chats', activeChatId: 'c1' })).toEqual([]);
    expect(visibleChatIdsForRoute({ routeName: 'chat', activeChatId: null })).toEqual([]);
    expect(visibleChatIdsForRoute({ routeName: 'chat', activeChatId: '' })).toEqual([]);
    expect(visibleChatIdsForRoute({ routeName: null, activeChatId: 'c1' })).toEqual([]);

    // Chat-context popout hosts expose their pinned chat timeline ownership;
    // Activity/Media popouts own separate flags and do not mark chat visible.
    expect(
      visibleChatIdsForRoute({
        routeName: 'popout',
        popoutSurface: 'chat.context',
        popoutChatId: 'c1',
      }),
    ).toEqual(['c1']);
    expect(
      visibleChatIdsForRoute({
        routeName: 'popout',
        popoutSurface: 'chat.party',
        popoutChatId: 'c1',
      }),
    ).toEqual(['c1']);
    expect(
      visibleChatIdsForRoute({
        routeName: 'popout',
        popoutSurface: 'chat.activity',
        popoutChatId: 'c1',
      }),
    ).toEqual([]);
    expect(
      visibleChatIdsForRoute({
        routeName: 'popout',
        popoutSurface: 'chat.media',
        popoutChatId: 'c1',
      }),
    ).toEqual([]);
    expect(
      visibleChatIdsForRoute({
        routeName: 'popout',
        popoutSurface: 'library.editor',
        popoutChatId: 'c1',
      }),
    ).toEqual([]);
    expect(
      visibleChatIdsForRoute({ routeName: 'popout', popoutSurface: 'chat.context' }),
    ).toEqual([]);
  });

  it('resolves panel visibility by viewport mode: persisted wide state vs ephemeral narrow drawer', () => {
    const panels = {
      left: { active: 'chat.media', collapsed: false },
      right: { active: 'chat.context', collapsed: true },
    };
    // Wide: persisted collapse/active controls; ephemeral drawer side is ignored.
    expect(chatPanelVisibilityShowsSurface({ panels, surfaceId: 'chat.media', narrow: false })).toBe(true);
    expect(
      chatPanelVisibilityShowsSurface({
        panels,
        surfaceId: 'chat.media',
        narrow: false,
        drawerSide: 'left',
      }),
    ).toBe(true);
    expect(
      chatPanelVisibilityShowsSurface({ panels, surfaceId: 'chat.context', narrow: false }),
    ).toBe(false);

    // Narrow: drawer closed means no panel visible, even if persisted expanded.
    expect(chatPanelVisibilityShowsSurface({ panels, surfaceId: 'chat.media', narrow: true })).toBe(
      false,
    );
    expect(
      chatPanelVisibilityShowsSurface({
        panels,
        surfaceId: 'chat.media',
        narrow: true,
        drawerSide: null,
      }),
    ).toBe(false);
    // Narrow: open drawer side shows only that side's active surface.
    expect(
      chatPanelVisibilityShowsSurface({
        panels,
        surfaceId: 'chat.media',
        narrow: true,
        drawerSide: 'left',
      }),
    ).toBe(true);
    expect(
      chatPanelVisibilityShowsSurface({
        panels,
        surfaceId: 'chat.context',
        narrow: true,
        drawerSide: 'left',
      }),
    ).toBe(false);
    expect(
      chatPanelVisibilityShowsSurface({
        panels,
        surfaceId: 'chat.context',
        narrow: true,
        drawerSide: 'right',
      }),
    ).toBe(true);

    // Narrow ignores the persisted collapsed flag the wide layout does not render.
    const collapsedLeft = {
      left: { active: 'chat.media', collapsed: true },
      right: { active: 'chat.context', collapsed: true },
    };
    expect(
      chatPanelVisibilityShowsSurface({
        panels: collapsedLeft,
        surfaceId: 'chat.media',
        narrow: true,
        drawerSide: 'left',
      }),
    ).toBe(true);
    expect(chatPanelVisibilityShowsSurface({ panels: null, surfaceId: 'chat.media', narrow: true, drawerSide: 'left' })).toBe(false);
  });

  it('identifies popout host surfaces that own Activity or Media visibility', () => {
    expect(popoutOwnsActivity('chat.activity')).toBe(true);
    expect(popoutOwnsActivity('chat.context')).toBe(false);
    expect(popoutOwnsMedia('chat.media')).toBe(true);
    expect(popoutOwnsMedia('media.lightbox')).toBe(true);
    expect(popoutOwnsMedia('media.inspector')).toBe(true);
    expect(popoutOwnsMedia('chat.context')).toBe(false);
    expect(popoutOwnsActivity(undefined)).toBe(false);
    expect(popoutOwnsMedia('')).toBe(false);
  });

  it('detects an expanded panel showing a surface on either side', () => {
    expect(
      panelLayoutShowsSurface(
        {
          left: { active: 'chat.activity', collapsed: false },
          right: { active: 'chat.context', collapsed: false },
        },
        'chat.activity',
      ),
    ).toBe(true);
    expect(
      panelLayoutShowsSurface(
        {
          left: { active: 'chat.activity', collapsed: true },
          right: { active: 'chat.media', collapsed: false },
        },
        'chat.activity',
      ),
    ).toBe(false);
    expect(
      panelLayoutShowsSurface(
        {
          left: { active: 'chat.lore', collapsed: false },
          right: { active: 'chat.media', collapsed: false },
        },
        'chat.media',
      ),
    ).toBe(true);
    expect(panelLayoutShowsSurface(null, 'chat.activity')).toBe(false);
  });
});

describe('terminal toast helpers', () => {
  it('builds title, description, and color per terminal state', () => {
    const done = makeJob({
      kind: 'reply',
      state: 'done',
      chat_id: 'c1',
      chatId: 'c1',
    });
    expect(toastTitle(done)).toBe('Reply completed');
    expect(toastDescription(done)).toBe('Finished - Chat');
    expect(toastColorForJob(done)).toBe('success');

    const cancelled = makeJob({
      kind: 'image',
      state: 'cancelled',
      chat_id: 'c1',
      chatId: 'c1',
    });
    expect(toastTitle(cancelled)).toBe('Image cancelled');
    expect(toastDescription(cancelled)).toBe('Cancelled - Chat');
    expect(toastColorForJob(cancelled)).toBe('neutral');

    const guidedError = makeJob({
      kind: 'guided',
      state: 'error',
      owner: { kind: 'guided', id: '' },
      chat_id: undefined,
      chatId: null,
      error: 'Model failed',
      code: 'upstream',
    });
    expect(toastTitle(guidedError)).toBe('Guided failed');
    expect(toastDescription(guidedError)).toBe('Model failed (upstream) - Guided add');
    expect(toastColorForJob(guidedError)).toBe('error');

    const untypedError = makeJob({
      kind: 'reply',
      state: 'error',
      owner: { kind: '', id: '' },
      chat_id: undefined,
      chatId: null,
      error: undefined,
      code: undefined,
    });
    expect(toastTitle(untypedError)).toBe('Reply failed');
    expect(toastDescription(untypedError)).toBe('Reply failed');
    expect(toastColorForJob(untypedError)).toBe('error');

    const live = makeJob({ kind: 'continue', state: 'running', chat_id: 'c1', chatId: 'c1' });
    expect(toastTitle(live)).toBe('Continue');
    expect(toastDescription(live)).toBe('Chat');
    expect(toastColorForJob(live)).toBe('neutral');
  });

  it('falls back to generic descriptions without a target', () => {
    const doneNoTarget = makeJob({
      kind: 'reply',
      state: 'done',
      owner: { kind: '', id: '' },
      chat_id: undefined,
      chatId: null,
    });
    expect(toastDescription(doneNoTarget)).toBe('Reply completed');

    const cancelledNoTarget = makeJob({
      kind: 'image',
      state: 'cancelled',
      owner: { kind: '', id: '' },
      chat_id: undefined,
      chatId: null,
    });
    expect(toastDescription(cancelledNoTarget)).toBe('Image cancelled');
  });
});
