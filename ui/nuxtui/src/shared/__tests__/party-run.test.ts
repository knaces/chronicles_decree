import { describe, expect, it } from 'vitest';
import { WORLD_ID, askPayload, heardRun, idleRun, lineText, partyBrakes, partyStep, pausedRun, picked, readingMs, readingWords, resumedRun, runningRun, whyNobody } from '../party-run';
import type { PartyBrakes, PartyNext, PartyPause, PartyRun, PartyScene } from '../party-run';

const LONG = Array.from({ length: 120 }, () => 'word').join(' '); // half a minute to read

/** A chat on a clock of its own: every step is carried out as the worker would. */
function room(brakes: Partial<PartyBrakes> = {}, writeMs = 2_000, firstWordsMs = writeMs) {
  let now = 1_000_000;
  let run: PartyRun = runningRun(undefined);
  let doneAt = 0;
  const rows: { id: string; by: string; text: string; shownAt?: number }[] = [{ id: 'r0', by: 'user', text: 'Hello' }];
  const starts: { by: string; at: number }[] = [];
  const at = {
    typing: false,
    watched: true,
    voiceUntil: undefined as number | undefined,
    says: (): string => LONG,
    next: (): string => (rows.at(-1)!.by === 'a' ? 'b' : 'a'),
    run: () => run,
    starts,
    rows,
    act: (change: Partial<PartyRun>) => (run = { ...run, ...change }),
    pause: () => (run = pausedRun(run, now)),
    resume: () => (run = resumedRun(run, now)),
    write: (text: string) => {
      rows.push({ id: `r${rows.length}`, by: 'user', text });
      run = runningRun(run);
    },
    /** Let the clock run for so long, or until nothing happens any more. */
    pass(ms: number): PartyPause | null {
      const end = now + ms;
      while (now < end) {
        const newest = rows.at(-1)!;
        if (run.asked && doneAt <= now && newest.id === run.asked.afterRowId) {
          const text = at.says();
          if (text) rows.push({ id: `r${rows.length}`, by: run.asked.memberId, text, shownAt: doneAt - writeMs + firstWordsMs });
        }
        const last = rows.at(-1)!;
        const scene: PartyScene = {
          run,
          brakes: { ...partyBrakes({}), ...brakes },
          newest: { rowId: last.id, text: last.by === 'user' ? null : last.text, shownAt: last.shownAt },
          lane: 'free',
          asked: run.asked ? { state: doneAt <= now ? 'replied' : 'open' } : null,
          typing: at.typing,
          watched: at.watched,
          voiceUntil: at.voiceUntil,
        };
        const step = partyStep(scene, now);
        if (step.do === 'save') run = step.run;
        else if (step.do === 'pick') {
          const id = at.next();
          run = picked(run, id ? { memberId: id, name: id.toUpperCase(), afterRowId: last.id, line: [] } : null);
        } else if (step.do === 'ask') {
          starts.push({ by: step.next.memberId, at: now });
          doneAt = now + writeMs;
          run = { ...run, go: false, asked: { key: 'k', memberId: step.next.memberId, afterRowId: step.next.afterRowId } };
        } else now = Math.max(now + 100, Math.min(step.until ?? 0, end));
      }
      return run.paused;
    },
  };
  return at;
}

describe('a party chat', () => {
  it('reads a long reply longer, and languages without spaces by letter', () => {
    const ms = (text: string, speed = 240) => readingMs(readingWords(text), speed);
    expect(ms(LONG)).toBe(30_000);
    expect(ms(LONG, 480)).toBe(15_000);
    expect(ms(LONG, 0)).toBe(0);
    expect(ms('Short.')).toBeLessThan(1_000);
    expect(ms('\u3042'.repeat(400))).toBe(60_000);
  });

  it('answers the user at once and then leaves time to read at the set speed', () => {
    for (const [readingSpeed, ms] of [[480, 15_000], [240, 30_000], [120, 60_000], [0, 0]] as const) {
      const chat = room({ readingSpeed });
      chat.pass(200_000);
      expect(chat.starts[0]!.at).toBe(1_000_000);
      expect(chat.starts[2]!.at - chat.starts[1]!.at).toBeGreaterThanOrEqual(2_000 + ms);
      expect(chat.starts[2]!.at - chat.starts[1]!.at).toBeLessThan(2_500 + ms);
    }
  });

  it('counts reading from the first words, so a slow model costs no extra time', () => {
    // Ten seconds of thinking, then twenty of writing while the user reads along.
    const chat = room({}, 30_000, 10_000);
    chat.pass(200_000);
    expect(chat.starts[1]!.at - chat.starts[0]!.at).toBe(40_000);
    // Written slower than it is read: the next one follows at once.
    const slow = room({}, 60_000, 10_000);
    slow.pass(200_000);
    expect(slow.starts[1]!.at - slow.starts[0]!.at).toBe(60_000);
  });

  it('waits for a voice instead of the reading time, however long either is', () => {
    const chat = room({ readingSpeed: 0 });
    chat.voiceUntil = Infinity;
    chat.pass(100_000);
    expect(chat.starts).toHaveLength(1);
    chat.act(heardRun(chat.run(), chat.rows.at(-1)!.id));
    chat.voiceUntil = undefined;
    chat.pass(1_000);
    expect(chat.starts).toHaveLength(2);

    // Heard before the reading time is over: the rest of it does not count.
    const slow = room({ readingSpeed: 120 });
    slow.pass(10_000);
    slow.act(heardRun(slow.run(), slow.rows.at(-1)!.id));
    slow.pass(1_000);
    expect(slow.starts).toHaveLength(2);
    expect(heardRun(slow.run(), 'older')).toBe(slow.run());

    // "Now" does not wait for the voice.
    const now = room();
    now.voiceUntil = Infinity;
    now.pass(10_000);
    now.act({ go: true });
    now.pass(1_000);
    expect(now.starts).toHaveLength(2);
  });

  it('stops the clock on pause and goes on with what is left', () => {
    const chat = room();
    chat.pass(12_000); // ten seconds into a break of thirty
    chat.pause();
    chat.pass(500_000);
    chat.resume();
    chat.pass(19_000);
    expect(chat.starts).toHaveLength(1);
    chat.pass(2_000);
    expect(chat.starts).toHaveLength(2);
  });

  it('keeps the whole break of a reply that ended during the pause', () => {
    const chat = room();
    chat.pass(1_000);
    chat.pause();
    chat.pass(500_000);
    chat.resume();
    chat.pass(29_000);
    expect(chat.starts).toHaveLength(1);
    chat.pass(2_000);
    expect(chat.starts).toHaveLength(2);
  });

  it('knows an empty party from a muted one', () => {
    expect(whyNobody([])).toBe('empty');
    const triggers = ['turn:any:1'];
    expect(whyNobody([{ enabled: false, triggers }])).toBe('muted');
    expect(whyNobody([{ enabled: false, triggers }, { enabled: true, triggers }])).toBeNull();
    expect(whyNobody([{ enabled: true, triggers }], false)).toBe('muted');
    expect(whyNobody([{ enabled: false, triggers }, { enabled: true, triggers: [] }])).toBe('asked_only');
    expect(whyNobody([{ enabled: true, triggers: [], trigger_mode: 'sticky', present: true }])).toBeNull();
  });

  it('stops at the limit, and a message starts the count again', () => {
    const chat = room({ readingSpeed: 0, replyLimit: 10 });
    expect(chat.pass(100_000)).toBe('limit');
    expect(chat.starts).toHaveLength(10);
    chat.write('Go on');
    expect(chat.pass(100_000)).toBe('limit');
    expect(chat.starts).toHaveLength(20);
  });

  it('waits for the user after each reply when told to', () => {
    const chat = room({ waitForMe: true });
    expect(chat.pass(60_000)).toBe('your_turn');
    expect(chat.run().next?.memberId).toBe('b');
    chat.resume();
    expect(chat.pass(60_000)).toBe('your_turn');
    expect(chat.starts).toHaveLength(2);
  });

  it('lets the reply being written finish on pause and starts no other', () => {
    const chat = room({}, 5_000);
    chat.pass(1_000);
    chat.pause();
    expect(chat.pass(60_000)).toBe('user');
    expect(chat.rows).toHaveLength(2);
    chat.resume();
    chat.pass(31_000);
    expect(chat.starts).toHaveLength(2);
  });

  it('starts nobody while the user writes or nobody looks', () => {
    for (const hold of [{ typing: true }, { watched: false }]) {
      const chat = room();
      chat.pass(5_000);
      Object.assign(chat, hold);
      chat.pass(300_000);
      expect(chat.starts).toHaveLength(1);
      Object.assign(chat, { typing: false, watched: true });
      chat.pass(1_000);
      expect(chat.starts).toHaveLength(2);
    }
  });

  it('asks the next one at once when a member adds nothing', () => {
    const chat = room();
    chat.pass(5_000);
    chat.says = () => '';
    chat.next = () => ['b', 'c'].find((id) => chat.run().passed[id] !== 'r1') ?? '';
    expect(chat.pass(40_000)).toBe('quiet');
    expect(chat.starts.map((start) => start.by)).toEqual(['a', 'b', 'c']);
    expect(chat.starts[2]!.at - chat.starts[1]!.at).toBeLessThan(2_500);
    expect(chat.run().passed).toMatchObject({ b: 'r1' });
  });

  it('pauses when nobody has more to say, and on a failed reply', () => {
    const chat = room();
    chat.next = () => '';
    expect(chat.pass(1_000)).toBe('quiet');
    const next: PartyNext = { memberId: 'a', name: 'A', afterRowId: 'r0', line: [] };
    const step = partyStep(
      {
        run: { ...runningRun(undefined), next, asked: { key: 'k', memberId: 'a', afterRowId: 'r0' } },
        brakes: partyBrakes({}),
        newest: { rowId: 'r0', text: null },
        lane: 'free',
        asked: { state: 'replied', error: 'No credit left' },
        typing: false,
        watched: true,
      },
      0,
    );
    expect(step).toMatchObject({ do: 'save', run: { paused: 'error', error: 'No credit left' } });
  });

  it('leaves time to read a reply the user asked for in between', () => {
    const chat = room();
    chat.pass(5_000);
    chat.rows.push({ id: 'extra', by: WORLD_ID, text: LONG });
    chat.pass(29_000);
    expect(chat.starts).toHaveLength(1);
    chat.pass(2_000);
    expect(chat.starts).toHaveLength(2);
  });

  it('says where a member stands and why', () => {
    const line = [
      { memberId: 'a', reason: 'named_by_user', waited: 1 },
      { memberId: 'b', reason: 'waited', waited: 3 },
      { memberId: 'd', reason: 'waited', waited: 0 },
    ];
    expect(lineText(line, 'a')).toBe('Next: you named them');
    expect(lineText(line, 'b')).toBe('2nd: waited 3 messages');
    expect(lineText(line, 'd')).toBe('3rd: just spoke');
    expect(lineText(line, 'c')).toBe('');
  });

  it('looks up who would be next while the user has paused', () => {
    const chat = room({}, 1_000);
    chat.pass(500);
    chat.act({ paused: 'user' });
    chat.pass(5_000);
    expect(chat.run()).toMatchObject({ paused: 'user', next: { memberId: 'b' } });
    expect(chat.starts).toHaveLength(1);
  });

  it('asks for a member or for the world', () => {
    expect(askPayload({ memberId: 'a', name: 'A', afterRowId: 'r', line: [] })).toEqual({ member_ids: ['a'], after_row_id: 'r' });
    expect(askPayload({ memberId: WORLD_ID, name: '', afterRowId: 'r', line: [] })).toEqual({ world: true, after_row_id: 'r' });
    expect(idleRun('user').paused).toBe('user');
  });
});
