// The run of a party chat: members reply one after another until something
// pauses them. Pure rules only; `sync/party-conductor.ts` carries them out, and
// windows read the same run to show who writes next.

import type { JsonObject } from '../contracts/common';

/** Why nobody writes: the user, the brakes, or something that went wrong. */
export type PartyPause = 'user' | 'your_turn' | 'limit' | 'quiet' | 'error' | 'elsewhere' | 'restart';

/** Stands for the universe where a member id names who writes. */
export const WORLD_ID = 'world';

export interface PartyNext {
  memberId: string;
  name: string;
  /** The message they answer. */
  afterRowId: string;
  /** Everyone who could write, the likeliest first. */
  line: PartyCandidate[];
}

/** One who could write next, and what speaks most for it. */
export interface PartyCandidate {
  memberId: string;
  reason: string;
  waited: number;
}

/** Why someone stands where they do, for the party panel. */
export function lineText(line: readonly PartyCandidate[], memberId: string): string {
  const index = line.findIndex((one) => one.memberId === memberId);
  const one = line[index];
  if (!one) return '';
  const place = index === 0 ? 'Next' : index === 1 ? '2nd' : index === 2 ? '3rd' : `${index + 1}th`;
  const why: Record<string, string> = {
    named_by_user: 'you named them',
    named: 'was named',
    keyword: 'a keyword came up',
    triggered: 'its trigger fired',
  };
  const waited = one.waited === 0 ? 'just spoke' : `waited ${one.waited} ${one.waited === 1 ? 'message' : 'messages'}`;
  return `${place}: ${why[one.reason] ?? waited}`;
}

export interface PartyRun {
  /** Null while running. */
  paused: PartyPause | null;
  /** Replies since the user wrote or pressed Resume. */
  count: number;
  /** Member id -> the message they had nothing to say to. */
  passed: Record<string, string>;
  next: PartyNext | null;
  /** The reply being read before the next one starts; the user's pause stops the clock. */
  gap: { rowId: string; from: number; words: number; stoppedAt?: number } | null;
  /** The next reply starts without a gap: the user asked for it. */
  go: boolean;
  /** The queued reply; `uncounted` when the user wrote after it was asked for. */
  asked: { key: string; memberId: string; afterRowId: string; uncounted?: boolean } | null;
  error: string | null;
  /** Grows when an answer about who is next, asked for before, no longer counts. */
  picks?: number;
}

/** The line of the story about a new name, as the server words it for prompts. */
export const renameText = ({ from, to }: { from: string; to: string }): string => `${from} is called ${to} from now on.`;

export interface PartyBrakes {
  /** Words a minute the user reads; 0 is no gap. */
  readingSpeed: number;
  waitForMe: boolean;
  replyLimit: number;
  cutOnPause: boolean;
}

export const PARTY_SETTINGS = {
  readingSpeed: 'party.chat.reading_speed',
  waitForMe: 'party.chat.wait_for_me',
  replyLimit: 'party.chat.reply_limit',
  cutOnPause: 'party.chat.cut_on_pause',
} as const;

export const WORLD_SETTINGS = {
  on: 'party.chat.world',
  triggers: 'party.chat.world_triggers',
} as const;

/** What the server uses for a world whose triggers were never set: once per round of the party. */
export const WORLD_DEFAULT_TRIGGERS: readonly string[] = ['turn:party:1'];

export const DEFAULT_REPLY_LIMIT = 10;

export const DEFAULT_READING_SPEED = 240;

export const READING_SPEED_PICKS = [
  { label: '150', value: 150 },
  { label: '240', value: 240 },
  { label: '350', value: 350 },
  { label: '500', value: 500 },
  { label: 'No break', value: 0 },
] as const;

/** A window that shows the chat renews this often that it is being watched. */
export const PARTY_WATCH_MS = 8_000;
/** Without a renewal for this long nobody watches, and nobody writes. */
export const PARTY_UNWATCHED_MS = 20_000;

export function isPartyChat(values: Record<string, unknown> | null | undefined): boolean {
  return values?.chat_type === 'party';
}

export function partyBrakes(values: Record<string, unknown> | null | undefined): PartyBrakes {
  const speed = values?.[PARTY_SETTINGS.readingSpeed];
  const limit = values?.[PARTY_SETTINGS.replyLimit];
  return {
    readingSpeed: typeof speed === 'number' && speed >= 0 ? speed : DEFAULT_READING_SPEED,
    waitForMe: values?.[PARTY_SETTINGS.waitForMe] === true,
    replyLimit: typeof limit === 'number' && limit >= 1 ? limit : DEFAULT_REPLY_LIMIT,
    cutOnPause: values?.[PARTY_SETTINGS.cutOnPause] === true,
  };
}

/** Letters of scripts without spaces that take as long to read as one word. */
const UNSPACED_PER_WORD = 5 / 3;
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/gu;

/** How many words of reading `text` is; scripts without spaces count by letter. */
export function readingWords(text: string): number {
  const letters = text.match(UNSPACED)?.length ?? 0;
  const words = text.replace(UNSPACED, ' ').match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  return words + letters / UNSPACED_PER_WORD;
}

/** How long that takes at `speed` words a minute; 0 leaves no time. */
export const readingMs = (words: number, speed: number): number =>
  speed > 0 ? Math.round((words / speed) * 60_000) : 0;

/** Why nobody can write by themselves, from the switches of the party (`on`) and its members. */
export function whyNobody(
  members: readonly { enabled: boolean; triggers: readonly unknown[]; trigger_mode?: string; present?: boolean }[],
  on = true,
): 'empty' | 'muted' | 'asked_only' | null {
  if (members.length === 0) return 'empty';
  const speaking = on ? members.filter((member) => member.enabled) : [];
  if (speaking.length === 0) return 'muted';
  const byThemselves = speaking.some((member) => member.triggers.length > 0 || (member.trigger_mode === 'sticky' && member.present));
  return byThemselves ? null : 'asked_only';
}

export function idleRun(paused: PartyPause): PartyRun {
  return { paused, count: 0, passed: {}, next: null, gap: null, go: false, asked: null, error: null };
}

/** The user pauses, and the clock of the break stops with it. */
export function pausedRun(run: PartyRun | undefined, now: number): PartyRun {
  const at = run ?? idleRun('user');
  const gap = at.gap && at.gap.stoppedAt === undefined ? { ...at.gap, stoppedAt: now } : at.gap;
  return { ...at, gap, paused: 'user', error: null };
}

/** The user lets the members go on. What is left of a break the user stopped still passes. */
export function resumedRun(run: PartyRun | undefined, now: number): PartyRun {
  const going = runningRun(run);
  const gap = run?.gap;
  if (run?.paused !== 'user' || gap?.stoppedAt === undefined) return going;
  const { stoppedAt, ...rest } = gap;
  return { ...going, go: false, next: run.next, gap: { ...rest, from: rest.from + now - stoppedAt } };
}

/** The user wrote, or lets the members start: everything counts from here. */
export function runningRun(run: PartyRun | undefined): PartyRun {
  const asked = run?.asked ? { ...run.asked, uncounted: true } : null;
  return { ...idleRun('user'), paused: null, go: true, asked, picks: nextPicks(run) };
}

export const nextPicks = (run: PartyRun | undefined): number => (run?.picks ?? 0) + 1;

/** When the next reply may start, or null when nothing has to be read first. */
export function gapEnd(run: PartyRun, speed: number, newestRowId: string | null): number | null {
  if (run.go || !run.gap || run.gap.rowId !== newestRowId) return null;
  return run.gap.from + readingMs(run.gap.words, speed);
}

/** The reply was heard to its end: nothing of its break is left to wait for. */
export function heardRun(run: PartyRun, rowId: string): PartyRun {
  return run.gap?.rowId === rowId ? { ...run, gap: { ...run.gap, from: 0, words: 0 } } : run;
}

/** What is left of a break the user stopped, in ms. */
export function stoppedMs({ gap }: PartyRun, speed: number): number {
  return gap?.stoppedAt === undefined ? 0 : Math.max(0, gap.from + readingMs(gap.words, speed) - gap.stoppedAt);
}

export interface PartyScene {
  run: PartyRun;
  brakes: PartyBrakes;
  /** The newest message; `text` is null when the user wrote it, `shownAt` when its first words appeared. */
  newest: { rowId: string; text: string | null; shownAt?: number } | null;
  /** What the chat's queue does: a failed action waits for the user. */
  lane: 'free' | 'busy' | 'failed';
  /** The reply in `run.asked`; null when its record is gone. */
  asked: { state: 'open' | 'replied' | 'cancelled' | 'failed' | 'overtaken' | 'lost'; error?: string } | null;
  /** The user has text in the message box. */
  typing: boolean;
  watched: boolean;
  /** Until when a voice that reads the replies aloud holds the break, unless it says so again. */
  voiceUntil?: number;
}

export type PartyStep =
  | { do: 'wait'; until?: number }
  | { do: 'save'; run: PartyRun }
  | { do: 'pick' }
  | { do: 'ask'; next: PartyNext };

const WAIT: PartyStep = { do: 'wait' };

/** The one next thing to do for a chat. */
export function partyStep(scene: PartyScene, now: number): PartyStep {
  const { run, brakes, newest } = scene;
  const save = (change: Partial<PartyRun>): PartyStep => ({ do: 'save', run: { ...run, ...change } });
  const pause = (paused: PartyPause, error: string | null = null): PartyStep => save({ paused, error });

  if (run.asked) return scene.asked?.state === 'open' ? WAIT : save(settled(scene));
  // Reading starts with the first words, not when the reply is complete.
  const unread = !run.go && newest && newest.text !== null && run.gap?.rowId !== newest.rowId;
  const gap = unread
    ? { rowId: newest.rowId, from: newest.shownAt ?? now, words: readingWords(newest.text!) }
    : null;
  if (run.paused !== null) {
    if (run.paused === 'user' && scene.lane === 'free' && gap) return save({ gap: { ...gap, stoppedAt: now } });
    // Whoever thinks about an answer meanwhile sees who would be next.
    const known = !newest || run.next?.afterRowId === newest.rowId;
    return run.paused === 'user' && scene.lane === 'free' && !known ? { do: 'pick' } : WAIT;
  }
  if (scene.lane === 'failed') return pause('error', 'An action failed.');
  if (scene.lane === 'busy' || !newest) return WAIT;
  if (gap) return save({ gap });
  if (run.next?.afterRowId !== newest.rowId) return { do: 'pick' };
  // Who would be next is known by now, so the pause can say so.
  if (brakes.waitForMe && run.count >= 1) return pause('your_turn');
  if (run.count >= brakes.replyLimit) return pause('limit');
  if (scene.typing || !scene.watched) return WAIT;
  if (!run.go && scene.voiceUntil !== undefined && scene.voiceUntil > now) return { do: 'wait', until: scene.voiceUntil };
  const until = gapEnd(run, brakes.readingSpeed, newest.rowId);
  if (until !== null && until > now) return { do: 'wait', until };
  return { do: 'ask', next: run.next };
}

/** What the finished reply leaves behind. A pause in the meantime stays. */
function settled({ run, newest, asked }: PartyScene): Partial<PartyRun> {
  const done: Partial<PartyRun> = { asked: null, next: null };
  const last = run.asked!;
  switch (asked?.state) {
    case 'replied':
      if (newest && newest.rowId !== last.afterRowId) {
        return { ...done, count: run.count + (last.uncounted ? 0 : 1) };
      }
      if (asked.error) return { ...done, paused: 'error', error: asked.error };
      // It wrote nothing, so there is nothing new to read either.
      return {
        ...done,
        gap: { rowId: last.afterRowId, from: 0, words: 0 },
        passed: { ...run.passed, [last.memberId]: last.afterRowId },
      };
    // The chat's own note says that the server stopped.
    case 'lost':
    case 'cancelled':
      return { ...done, paused: 'user' };
    case 'overtaken':
      return { ...done, paused: run.paused ?? 'elsewhere' };
    default:
      return { ...done, paused: 'error', error: asked?.error ?? null };
  }
}

/** The answer to `pick`: who is next, or that nobody has anything to add. */
export function picked(run: PartyRun, next: PartyNext | null): PartyRun {
  return next ? { ...run, next } : { ...run, next: null, paused: 'quiet' };
}

/** The party action that has `next` write. */
export function askPayload({ memberId, afterRowId }: PartyNext): JsonObject {
  const who: JsonObject = memberId === WORLD_ID ? { world: true } : { member_ids: [memberId] };
  return { ...who, after_row_id: afterRowId };
}
