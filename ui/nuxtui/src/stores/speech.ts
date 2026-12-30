import { defineStore } from 'pinia';
import { computed, onScopeDispose, shallowRef, watch } from 'vue';
import { firstValueFrom } from 'rxjs';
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
import { useUiStateStore } from './uiState';

// Reading messages aloud, one at a time per window. The server makes the audio
// in parts through the ordinary action queue; this window follows its own
// request in the mirror and plays the parts in order as they arrive. Without a
// speech connection a voice of the browser reads the text, and the server is not
// asked for anything.

export interface SpeechState {
  chatId: string;
  rowId: string;
  status: SoundStatus;
}

interface Reading extends Speaker {
  chatId: string;
  rowId: string;
  /** Go on with the rest of the turn's replies. */
  wholeTurn: boolean;
  messageKey?: string;
  watching?: Subscription;
  /** Audio ids, or texts for a voice of the browser. */
  parts: Map<number, string | SpokenPart>;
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
  const uiState = useUiStateStore();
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

  function setStatus(run: Reading, status: SpeechState['status']): void {
    current.value = { chatId: run.chatId, rowId: run.rowId, status };
  }

  function replyAfter(rowId: string): string | undefined {
    const at = chat.rows.findIndex((row) => row.id === rowId);
    if (at < 0) return undefined;
    const turn = chat.rows[at]?.turn_ordinal;
    return chat.rows.slice(at + 1).find((row) => row.turn_ordinal === turn && row.role !== 'user')?.id;
  }

  function advance(run: Reading): void {
    if (reading !== run || run.sounding) return;
    const id = run.parts.get(run.part);
    if (id) {
      run.sounding = true;
      if (typeof id !== 'string') sound.say(run, id);
      else sound.play(run, routePath('chats.audio.bytes', { id: run.chatId, audioID: id }));
    } else if (run.complete) {
      const following = run.wholeTurn ? replyAfter(run.rowId) : undefined;
      end(run);
      if (following) start(run.chatId, following, true);
    } else {
      setStatus(run, 'loading');
    }
  }

  function end(run: Reading): void {
    run.watching?.unsubscribe();
    if (reading !== run) return;
    reading = null;
    current.value = null;
    run.sounding = false;
    sound.release(run);
  }

  function fail(run: Reading, message: string): void {
    end(run);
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
      if (artifact.kind === 'audio') run.parts.set(artifact.row.part, artifact.row.id);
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
      if (row && result?.kind === 'done' && run.parts.size === 0 && !run.wholeTurn) {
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
    if (parts.length === 0 && !run.wholeTurn) noteEmpty(run);
    advance(run);
  }

  function startByBrowser(run: Reading): void {
    const ofRun = (row: { id: string }): boolean => row.id === run.rowId;
    // At once, inside the click: some browsers only then let a page speak.
    if (!run.wholeTurn) readByBrowser(run, chat.rows.find(ofRun));
    // A reply that just ended may not have reached this window's view yet.
    else {
      firstValueFrom(sync.observeChatRows(run.chatId)).then(
        (rows) => readByBrowser(run, rows.find(ofRun)),
        (err: unknown) => {
          if (reading === run) fail(run, toUiError(err).message);
        },
      );
    }
  }

  function start(chatId: string, rowId: string, wholeTurn = false): void {
    stop();
    const run: Reading = {
      chatId,
      rowId,
      wholeTurn,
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
      startByBrowser(run);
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
    if (chat.activeChatId) start(chat.activeChatId, rowId);
  }

  function stop(): void {
    const run = reading;
    if (!run) return;
    end(run);
    if (!run.complete) cancel(run);
  }

  // The controls are on the chat's messages: leaving it ends the reading.
  watch(() => chat.activeChatId, stop);

  // --- Reading new replies ----------------------------------------------------

  let waiting: Subscription | undefined;

  watch(
    () => chat.lastReplyRequest,
    (request) => {
      waiting?.unsubscribe();
      if (!request || !available.value || !uiState.prefs.readReplies) return;
      waiting = sync.observeAction(request.messageKey).subscribe(({ row }) => {
        if (row && row.state !== 'done') return;
        waiting?.unsubscribe();
        const result = row?.result as { kind?: string; outcome?: { row_id?: unknown } | null } | null | undefined;
        const rowId = result?.outcome?.row_id;
        if (result?.kind !== 'done' || typeof rowId !== 'string') return;
        if (chat.activeChatId === request.chatId) start(request.chatId, rowId, true);
      });
    },
  );

  onScopeDispose(() => {
    waiting?.unsubscribe();
    stop();
  });

  return { current, available, play, resume: sound.resume, stop };
});
