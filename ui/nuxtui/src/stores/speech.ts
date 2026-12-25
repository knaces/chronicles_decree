import { defineStore } from 'pinia';
import { computed, onScopeDispose, shallowRef, watch } from 'vue';
import type { Subscription } from 'rxjs';
import { sync } from '@/sync';
import type { ActionProgress } from '@/sync';
import { routePath } from '../contracts/endpoints';
import { useChatStore } from './chat';
import { chatSettingValue } from './chat-core';
import { useChatRowUiStore } from './chatRowUi';
import { toUiError } from './helpers';
import { useSettingsStore } from './settings';
import { useUiStateStore } from './uiState';

// Reading messages aloud, one at a time per window. The server makes the audio
// in parts through the ordinary action queue; this window follows its own
// request in the mirror and plays the parts in order as they arrive.

export interface SpeechState {
  chatId: string;
  rowId: string;
  /** `blocked`: the browser refuses sound until the user presses play here. */
  status: 'loading' | 'playing' | 'blocked';
}

interface Reading {
  chatId: string;
  rowId: string;
  /** Go on with the rest of the turn's replies. */
  wholeTurn: boolean;
  messageKey?: string;
  watching?: Subscription;
  parts: Map<number, string>;
  /** Next part to play. */
  part: number;
  sounding: boolean;
  /** No more parts will come. */
  complete: boolean;
}

interface JobResult {
  kind?: string;
  error?: string | null;
}

const PLAY_FAILED = 'The browser could not play this audio.';

export const useSpeechStore = defineStore('speech', () => {
  const chat = useChatStore();
  const rowUi = useChatRowUiStore();
  const settings = useSettingsStore();
  const uiState = useUiStateStore();

  const current = shallowRef<SpeechState | null>(null);
  let reading: Reading | null = null;
  // One element for the whole window: once a click let it play, it may go on.
  let audio: HTMLAudioElement | null = null;

  /** A speech connection is set for the open chat, directly or in the profile. */
  const available = computed(() => {
    const own = chatSettingValue(chat.settings, 'speech.connection_id');
    const id =
      (typeof own === 'string' && own.trim()) ||
      settings.defaultConnectionForRole('speech.connection_id');
    return settings.connectionById(id)?.type === 'tts';
  });

  function setStatus(run: Reading, status: SpeechState['status']): void {
    current.value = { chatId: run.chatId, rowId: run.rowId, status };
  }

  function element(): HTMLAudioElement {
    if (audio) return audio;
    audio = new Audio();
    audio.addEventListener('ended', () => {
      if (!reading?.sounding) return;
      reading.sounding = false;
      reading.part += 1;
      advance(reading);
    });
    audio.addEventListener('error', () => {
      if (reading?.sounding) fail(reading, PLAY_FAILED);
    });
    return audio;
  }

  function sound(run: Reading): void {
    element()
      .play()
      .then(
        () => {
          if (reading === run) setStatus(run, 'playing');
        },
        (err: unknown) => {
          // Stopping or changing the source aborts the pending play.
          if (reading !== run || !run.sounding) return;
          const name = (err as { name?: string } | null)?.name;
          if (name === 'NotAllowedError') setStatus(run, 'blocked');
          else if (name !== 'AbortError') fail(run, PLAY_FAILED);
        },
      );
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
      element().src = routePath('chats.audio.bytes', { id: run.chatId, audioID: id });
      sound(run);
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
    audio?.pause();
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
    void sync.stopSpeaking(run.chatId, run.messageKey).catch(() => undefined);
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
        rowUi.setInlineError(run.chatId, run.rowId, 'There is nothing to read aloud in this message.');
      }
    }
    advance(run);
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
    };
    reading = run;
    rowUi.clearInlineError(chatId, rowId);
    setStatus(run, 'loading');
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

  /** Go on after the browser blocked the sound; call it from a click. */
  function resume(): void {
    if (reading?.sounding) sound(reading);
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

  return { current, available, play, resume, stop };
});
