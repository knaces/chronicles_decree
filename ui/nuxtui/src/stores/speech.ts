import { defineStore } from 'pinia';
import { computed, onScopeDispose, shallowRef, watch } from 'vue';
import type { Subscription } from 'rxjs';
import { sync } from '@/sync';
import type { ActionProgress } from '@/sync';
import { routePath } from '../contracts/endpoints';
import { spokenParts } from '../shared/spoken-text';
import type { SpokenPart } from '../shared/spoken-text';
import { getByPath, toUiError } from './helpers';
import { useBrowserVoicesStore } from './browserVoices';
import { useChatStore } from './chat';
import { chatSettingValue } from './chat-core';
import { useChatRowUiStore } from './chatRowUi';
import { useSettingsStore } from './settings';
import { useSoundStore } from './sound';
import type { SoundStatus, Speaker } from './sound';

// Reading messages aloud, one at a time. The server makes the audio in parts
// through the ordinary action queue; this window follows its own request in the
// mirror and plays the parts in order as they arrive. Without a speech connection
// a voice of the browser reads the text, and the server is not asked for
// anything. Which new replies are read by themselves is up to `autoRead.ts`.

export interface SpeechState {
  chatId: string;
  rowId: string;
  status: SoundStatus;
}

/** How a reading came to its end. `changed`: the message has other words now, or is gone. */
export type ReadingEnd = 'heard' | 'failed' | 'stopped' | 'changed';

/** For a reading nobody pressed a button for. */
export interface AutoReading {
  /** Texts of the first parts, heard before the reply was continued. */
  skip: readonly string[];
  /** `heard` are the texts of the parts that were read, with the skipped ones. */
  done(end: ReadingEnd, heard: string[]): void;
}

interface Reading extends Speaker {
  chatId: string;
  rowId: string;
  auto?: AutoReading;
  messageKey?: string;
  watching?: Subscription;
  /** With the id of its audio, or for a voice of the browser. */
  parts: Map<number, SpokenPart & { audioId?: string }>;
  /** Next part to play. */
  part: number;
  sounding: boolean;
  /** No more parts will come. */
  complete: boolean;
}

interface SpokenRow {
  role: string;
  origin?: string;
  member_id?: string;
  text?: string;
}

interface JobResult {
  kind?: string;
  error?: string | null;
}

export const useSpeechStore = defineStore('speech', () => {
  const chat = useChatStore();
  const rowUi = useChatRowUiStore();
  const sound = useSoundStore();
  const settings = useSettingsStore();
  const browserVoices = useBrowserVoicesStore();

  const current = shallowRef<SpeechState | null>(null);
  let reading: Reading | null = null;

  /** A speech connection is set for the open chat, directly or in the profile. */
  const connected = computed(() => {
    const own = chatSettingValue(chat.settings, 'speech.connection_id');
    const id =
      typeof own === 'string'
        ? own.trim()
        : settings.defaultConnectionForRole('speech.connection_id');
    return settings.connectionById(id)?.type === 'tts';
  });

  /** The browser reads instead, once it is known that no connection is set. */
  const byBrowser = computed(
    () => !connected.value && settings.loaded && chat.settings !== null && browserVoices.available,
  );

  const available = computed(() => connected.value || byBrowser.value);

  /** A speech setting of the chat, empty ones too; the default while it holds none. */
  function settingText(key: string): string {
    const own = chatSettingValue(chat.settings, key);
    if (typeof own === 'string') return own.trim();
    const inherited = getByPath(settings.effectiveValues, key);
    return typeof inherited === 'string' ? inherited.trim() : '';
  }

  /** New replies of the open chat are read by themselves. */
  const auto = computed(() => {
    const own = chatSettingValue(chat.settings, 'speech.auto');
    return (typeof own === 'boolean' ? own : getByPath(settings.effectiveValues, 'speech.auto')) === true;
  });

  function setStatus(run: Reading, status: SpeechState['status']): void {
    current.value = { chatId: run.chatId, rowId: run.rowId, status };
  }

  function advance(run: Reading): void {
    if (reading !== run || run.sounding) return;
    const skip = run.auto?.skip ?? [];
    while (run.part < skip.length && run.parts.get(run.part)?.text === skip[run.part]) run.part += 1;
    const part = run.parts.get(run.part);
    if (part) {
      run.sounding = true;
      if (part.audioId === undefined) sound.say(run, part);
      else sound.play(run, routePath('chats.audio.bytes', { id: run.chatId, audioID: part.audioId }));
    } else if (run.complete) {
      end(run, 'heard');
    } else {
      setStatus(run, 'loading');
    }
  }

  function end(run: Reading, how: ReadingEnd): void {
    run.watching?.unsubscribe();
    if (reading !== run) return;
    reading = null;
    current.value = null;
    run.sounding = false;
    sound.release(run);
    run.auto?.done(how, Array.from({ length: run.part }, (_, i) => run.parts.get(i)?.text ?? ''));
  }

  function fail(run: Reading, message: string): void {
    end(run, 'failed');
    rowUi.setInlineError(run.chatId, run.rowId, message);
    // A sound that cannot play needs no further parts.
    if (!run.complete) cancel(run);
  }

  function cancel(run: Reading): void {
    if (!run.messageKey) return;
    // Best effort: an unstopped job only makes audio that is kept for next time.
    void sync.stopAction(run.chatId, run.messageKey).catch(() => undefined);
  }

  function follow(run: Reading, { row, job }: ActionProgress): void {
    if (reading !== run) return;
    for (const artifact of job?.artifacts ?? []) {
      if (artifact.kind !== 'audio') continue;
      const { part, text, id } = artifact.row;
      run.parts.set(part, { text, voice: '', audioId: id });
    }
    if (row?.state === 'failed') {
      run.complete = true;
      const error = toUiError(row.error);
      fail(run, error.status === 409 ? 'This message is already being read in another window.' : error.message);
      // Shown on the message; left in the queue it would hold up the next one.
      if (row.seq !== undefined) void sync.discardFailed(row.seq);
      return;
    }
    if (!row || row.state === 'done') {
      run.complete = true;
      const result = row?.result as JobResult | null | undefined;
      if (result?.kind === 'error') {
        fail(run, result.error || 'Could not make the audio for this message.');
        return;
      }
      if (row && result?.kind === 'done' && run.parts.size === 0 && !run.auto) {
        noteEmpty(run);
      }
    }
    advance(run);
  }

  function noteEmpty(run: Reading): void {
    rowUi.setInlineError(run.chatId, run.rowId, 'There is nothing to read aloud in this message.');
  }

  // --- Voices of the browser ----------------------------------------------------

  /** Voice of the speaker: the sheet's, else the card's, else the default one. */
  function speakerVoice(row: SpokenRow): string {
    const sheetId =
      row.role === 'user'
        ? chat.party?.user.character_id
        : // A universe reaction names the member it is about, not its speaker.
          row.origin !== 'universe' && row.member_id && chat.party?.members.find((member) => member.id === row.member_id)?.character_id;
    const cardId = row.role === 'user' ? undefined : chatSettingValue(chat.settings, 'universe_id');
    return (
      (sheetId && browserVoices.pickedFor(`character:${sheetId}`)) ||
      (typeof cardId === 'string' && browserVoices.pickedFor(`universe:${cardId}`)) ||
      browserVoices.pickedFor('default')
    );
  }

  function readByBrowser(run: Reading, row: SpokenRow | undefined): void {
    if (reading !== run) return;
    const parts = spokenParts(row?.text ?? '', {
      dialogueOnly: settingText('speech.read') === 'dialogue',
      voice: row ? speakerVoice(row) : '',
      narrator: browserVoices.pickedFor(`chat:${run.chatId}`) || browserVoices.pickedFor('narrator'),
    });
    run.parts = new Map(parts.entries());
    run.complete = true;
    if (parts.length === 0 && !run.auto) noteEmpty(run);
    advance(run);
  }

  function start(chatId: string, rowId: string, auto?: AutoReading): void {
    stop();
    const run: Reading = {
      chatId,
      rowId,
      auto,
      parts: new Map(),
      part: 0,
      sounding: false,
      complete: false,
      show: (status) => setStatus(run, status),
      ended: () => {
        run.sounding = false;
        run.part += 1;
        advance(run);
      },
      fail: (message) => fail(run, message),
      stop,
    };
    sound.claim(run);
    reading = run;
    rowUi.clearInlineError(chatId, rowId);
    setStatus(run, 'loading');
    if (!connected.value) {
      // At once, inside the click: some browsers only then let a page speak.
      readByBrowser(run, chat.rows.find((row) => row.id === rowId));
      return;
    }
    sync.speakRow(chatId, rowId).then(
      ({ messageKey }) => {
        run.messageKey = messageKey;
        if (reading !== run) {
          cancel(run);
          return;
        }
        run.watching = sync.observeAction(messageKey).subscribe((progress) => follow(run, progress));
        if (reading !== run) run.watching.unsubscribe();
      },
      (err: unknown) => {
        if (reading === run) fail(run, toUiError(err).message);
      },
    );
  }

  /** Read one message of the open chat, instead of whatever is being read. */
  function play(rowId: string): void {
    if (chat.activeChatId && sound.allowed(() => play(rowId))) start(chat.activeChatId, rowId);
  }

  /** Read a new reply of the open chat by itself. */
  function readNew(rowId: string, auto: AutoReading): void {
    if (chat.activeChatId && !sound.muted) start(chat.activeChatId, rowId, auto);
  }

  function halt(how: ReadingEnd): void {
    const run = reading;
    if (!run) return;
    end(run, how);
    if (!run.complete) cancel(run);
  }
  const stop = (): void => halt('stopped');

  // The controls are on the chat's messages: leaving it ends the reading.
  watch(() => chat.activeChatId, stop);
  // Nobody goes on with words that are gone: another version, an edit, a deletion.
  watch(
    () => {
      const at = current.value;
      return at && ([at.rowId, chat.rows.find((row) => row.id === at.rowId)?.text] as const);
    },
    (now, before) => {
      if (now && before && now[0] === before[0] && now[1] !== before[1]) halt('changed');
    },
  );

  onScopeDispose(stop);

  return { current, available, connected, auto, play, readNew, resume: sound.resume, stop };
});
