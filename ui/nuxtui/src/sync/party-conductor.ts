import { liveQuery } from 'dexie';
import type { Subscription } from 'dexie';
import { routePath } from '../contracts/endpoints';
import type { PartyNextResponse } from '../contracts/wire.generated';
import { prefixedId } from '../shared/ids';
import { isSideJobKind } from '../shared/jobs';
import {
  PARTY_UNWATCHED_MS,
  askPayload,
  heardRun,
  idleRun,
  isPartyChat,
  nextPicks,
  partyBrakes,
  partyStep,
  pausedRun,
  picked,
  resumedRun,
  runningRun,
} from '../shared/party-run';
import type { PartyPause, PartyRun, PartyScene, PartyStep } from '../shared/party-run';
import { db, getMeta, isLiveJobState, setMeta } from './db';
import { enqueueIntentWithin } from './outbox';
import type { OutboxRow } from './outbox';

// Runs party chats: decides from the mirror when the next member writes and
// queues that one reply. It lives in the sync worker, so any number of windows
// share one run. The run is a meta row per chat; another device has its own, and
// the server refuses the second of two that go on from the same message.

const RUN_PREFIX = 'partyRun:';
const WATCH_PREFIX = 'partyWatched:';
const VOICE_PREFIX = 'partyVoice:';

export const partyRunKey = (chatId: string): string => `${RUN_PREFIX}${chatId}`;
const watchedKey = (chatId: string): string => `${WATCH_PREFIX}${chatId}`;
export const partyVoiceKey = (chatId: string): string => `${VOICE_PREFIX}${chatId}`;

// --- What windows do ---------------------------------------------------------

function changeRun(chatId: string, change: (run: PartyRun | undefined) => PartyRun): Promise<void> {
  return db.transaction('rw', db.meta, async () => {
    const run = await getMeta<PartyRun>(partyRunKey(chatId));
    const next = change(run);
    if (next !== run) await setMeta(partyRunKey(chatId), next);
  });
}

const goOn = (chatId: string, change: (run: PartyRun | undefined) => PartyRun): Promise<void> =>
  db.transaction('rw', [db.meta, db.outbox], async () => {
    // The members are asked anew, so a refused ask no longer holds the queue.
    await db.outbox
      .where('group')
      .equals(`chat:${chatId}:turn`)
      .filter((row) => row.state === 'failed' && row.actionType === 'party')
      .delete();
    await changeRun(chatId, change);
  });

/** The user wrote. */
export const startPartyRun = (chatId: string): Promise<void> => goOn(chatId, runningRun);

/** The user lets the members go on; a break they stopped passes first. */
export const resumePartyRun = (chatId: string): Promise<void> => goOn(chatId, (run) => resumedRun(run, Date.now()));

export const pausePartyRun = (chatId: string): Promise<void> => changeRun(chatId, (run) => pausedRun(run, Date.now()));

/** Do not wait for the reading time that is left. */
export const skipPartyGap = (chatId: string): Promise<void> =>
  changeRun(chatId, (run) => ({ ...(run ?? idleRun('user')), go: true }));

/** The roster changed: whoever was next may not be any more. */
export const repickPartyNext = (chatId: string): Promise<void> =>
  db.transaction('rw', db.meta, async () => {
    const run = await getMeta<PartyRun>(partyRunKey(chatId));
    if (!run) return;
    // Somebody may have something to say now.
    const paused = run.paused === 'quiet' ? 'user' : run.paused;
    await setMeta(partyRunKey(chatId), { ...run, paused, next: null, picks: nextPicks(run) });
  });

/** A visible window shows the chat. */
export const watchPartyChat = (chatId: string): Promise<void> =>
  setMeta(watchedKey(chatId), Date.now());

/** A voice reads this chat aloud: the break lasts until it is done. Said again every PARTY_WATCH_MS. */
export const holdPartyForVoice = (chatId: string): Promise<void> =>
  setMeta(partyVoiceKey(chatId), Date.now() + PARTY_UNWATCHED_MS);

/** The voice is done. `heard` is the message it read to the end; without one the reading time counts again. */
export const releasePartyVoice = (chatId: string, heard: string | null): Promise<void> =>
  db.transaction('rw', db.meta, async () => {
    await db.meta.delete(partyVoiceKey(chatId));
    const run = await getMeta<PartyRun>(partyRunKey(chatId));
    const next = run && heard ? heardRun(run, heard) : run;
    if (next && next !== run) await setMeta(partyRunKey(chatId), next);
  });

/** What a deleted chat leaves behind in the meta table. */
export const partyMetaKeys = (chatId: string): string[] => [partyRunKey(chatId), watchedKey(chatId), partyVoiceKey(chatId)];

// --- What the worker does ----------------------------------------------------

/** What came of a queued reply. A record that is gone reads as failed. */
function askedState(row: OutboxRow | undefined): PartyScene['asked'] {
  if (!row) return { state: 'failed' };
  if (row.state === 'pending' || row.state === 'inflight') return { state: 'open' };
  const result = (row.result ?? {}) as { kind?: string; code?: string; error?: string; outcome?: { attempt_errors?: { message?: string }[] } | null };
  if (row.state === 'failed' || result.kind === 'error') {
    const code = row.error?.code ?? result.code;
    if (code === 'conflict') return { state: 'overtaken' };
    if (code === 'job_lost') return { state: 'lost' };
    return { state: 'failed', error: row.error?.message ?? result.error };
  }
  if (result.kind === 'cancelled') return { state: 'cancelled' };
  // A reply that failed settles as done, with the reason beside it.
  return { state: 'replied', error: result.outcome?.attempt_errors?.[0]?.message };
}

const newestRow = (chatId: string) =>
  db.rows.where('[chatId+position]').between([chatId, -Infinity], [chatId, Infinity]).last();

async function readScene(chatId: string, now: number): Promise<PartyScene | null> {
  const run = await getMeta<PartyRun>(partyRunKey(chatId));
  if (!run || (run.paused !== null && run.paused !== 'user' && !run.asked)) return null;
  const chat = await db.chats.get(chatId);
  if (!chat || !isPartyChat(chat.settings.values)) return null;
  const turn = await db.outbox.where('group').equals(`chat:${chatId}:turn`).toArray();
  const jobs = await db.jobs.where('chatId').equals(chatId).toArray();
  const newest = await newestRow(chatId);
  const busy =
    turn.some((row) => row.state === 'pending' || row.state === 'inflight') ||
    jobs.some(
      (job) =>
        isLiveJobState(job.state) &&
        // The next member would drop a rewording under way, so the party waits for it.
        (job.kind === 'reword' || !isSideJobKind(job.kind)) &&
        job.kind !== 'image',
    );
  const failed = turn.some((row) => row.state === 'failed' && row.messageKey !== run.asked?.key);
  return {
    run,
    brakes: partyBrakes(chat.settings.values),
    newest: newest ? { rowId: newest.id, text: newest.role === 'user' ? null : newest.text, shownAt: newest.shownAt } : null,
    lane: failed ? 'failed' : busy ? 'busy' : 'free',
    asked: run.asked ? askedState(turn.find((row) => row.messageKey === run.asked?.key)) : null,
    typing: ((await db.drafts.get(`chat:${chatId}`))?.text ?? '').trim() !== '',
    watched: now - ((await getMeta<number>(watchedKey(chatId))) ?? 0) < PARTY_UNWATCHED_MS,
    voiceUntil: await getMeta<number>(partyVoiceKey(chatId)),
  };
}

const sceneTables = () => [db.meta, db.outbox, db.jobs, db.uiState, db.chats, db.rows, db.drafts];

export interface PartyConductorOptions {
  /** Ask the server who writes next. */
  pick: (chatId: string, passed: Record<string, string>) => Promise<PartyNextResponse>;
  /** A reply was queued. */
  queued: () => void;
}

export interface PartyConductor {
  start(): Promise<void>;
  stop(): void;
}

export function createPartyConductor({ pick, queued }: PartyConductorOptions): PartyConductor {
  const createdAt = Date.now();
  let watch: Subscription | null = null;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const working = new Set<string>();
  const again = new Set<string>();

  /** Carry out one step on the state as stored; `pick` is left to the caller. */
  function step(chatId: string): Promise<{ step: PartyStep; run: PartyRun } | null> {
    return db.transaction('rw', sceneTables(), async () => {
      const now = Date.now();
      const scene = await readScene(chatId, now);
      if (!scene) return null;
      const next = partyStep(scene, now);
      if (next.do === 'save') await setMeta(partyRunKey(chatId), next.run);
      if (next.do === 'ask') {
        const { memberId, afterRowId } = next.next;
        const key = prefixedId('party');
        await enqueueIntentWithin({
          messageKey: key,
          group: `chat:${chatId}:turn`,
          chatId,
          intentKind: 'action-stream',
          method: 'POST',
          path: routePath('chats.actions.submit', { id: chatId }),
          actionType: 'party',
          payload: askPayload(next.next),
        });
        await setMeta(partyRunKey(chatId), { ...scene.run, go: false, asked: { key, memberId, afterRowId } });
      }
      return { step: next, run: scene.run };
    });
  }

  async function pickNext(chatId: string, run: PartyRun): Promise<void> {
    const answer = await pick(chatId, run.passed).then(
      (next) => ({ next }),
      (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }),
    );
    const newest = await newestRow(chatId);
    await changeRun(chatId, (current) => {
      const now = current ?? idleRun('user');
      // The user wrote or the roster changed meanwhile; that change looks again.
      if (now.picks !== run.picks) return now;
      if (now.paused !== null && (now.paused !== 'user' || 'error' in answer || !answer.next.member_id)) return now;
      if ('error' in answer) return { ...now, paused: 'error', error: answer.error };
      const { member_id: memberId, name, after_row_id: afterRowId } = answer.next;
      // Nobody answers a message that is no longer the newest.
      if (!memberId && afterRowId && newest && afterRowId !== newest.id) return now;
      // The mirror lacks that message yet: its arrival looks again, a write here would loop.
      if (memberId && now.next?.memberId === memberId && now.next.afterRowId === afterRowId) return now;
      const line = answer.next.line.map((one) => ({ memberId: one.member_id, reason: one.reason, waited: one.waited }));
      return picked(now, memberId ? { memberId, name, afterRowId, line } : null);
    });
  }

  /** One chat at a time; a change meanwhile looks again afterwards. */
  async function advance(chatId: string): Promise<void> {
    if (!watch) return;
    if (working.has(chatId)) {
      again.add(chatId);
      return;
    }
    working.add(chatId);
    clearTimeout(timers.get(chatId));
    timers.delete(chatId);
    try {
      const done = await step(chatId);
      if (done?.step.do === 'pick') await pickNext(chatId, done.run);
      if (done?.step.do === 'ask') queued();
      if (done?.step.do === 'wait' && done.step.until !== undefined) {
        const delay = Math.max(0, done.step.until - Date.now());
        timers.set(chatId, setTimeout(() => void advance(chatId), delay));
      }
    } catch (error) {
      console.warn('[sync] party chat', error);
    } finally {
      working.delete(chatId);
      if (again.delete(chatId)) void advance(chatId);
    }
  }

  return {
    async start() {
      if (watch) return;
      // Runs of an earlier worker stop here: nobody may be there to see them go on.
      await db.transaction('rw', db.meta, async () => {
        for (const row of await db.meta.where('key').startsWith(RUN_PREFIX).toArray()) {
          const run = row.value as PartyRun;
          if (run.paused === null && row.updatedAt < createdAt) {
            await setMeta(row.key, { ...run, paused: 'restart' satisfies PartyPause });
          }
        }
      });
      // Reading the scenes is what makes the query follow everything they use.
      watch = liveQuery(async () => {
        const keys = await db.meta.where('key').startsWith(RUN_PREFIX).primaryKeys();
        const chatIds = keys.map((key) => key.slice(RUN_PREFIX.length));
        for (const chatId of chatIds) await readScene(chatId, Date.now());
        return chatIds;
      }).subscribe({
        next: (chatIds) => {
          for (const chatId of chatIds) void advance(chatId);
        },
        error: (error) => console.warn('[sync] party chats', error),
      });
    },
    stop() {
      watch?.unsubscribe();
      watch = null;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
  };
}
