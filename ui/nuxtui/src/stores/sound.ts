import { defineStore } from 'pinia';
import { onScopeDispose, shallowReactive, shallowRef } from 'vue';
import type { Subscription } from 'rxjs';
import { sync } from '@/sync';
import type { ActionProgress } from '@/sync';
import { toUiError } from './helpers';
import { useSettingsStore } from './settings';
import type { StoreResult } from './types';

// The one sound of a window: whoever speaks next ends the speaker before it.
// Reading aloud (`speech.ts`) and the voice previews kept here share it.

/** `blocked`: the browser refuses sound until the user presses play here. */
export type SoundStatus = 'loading' | 'playing' | 'blocked';

export interface Speaker {
  show(status: SoundStatus): void;
  /** The sound came to its end. */
  ended(): void;
  fail(message: string): void;
  /** Another speaker takes over. */
  stop(): void;
}

export interface VoicePreview {
  connectionId: string;
  /** Empty: the connection's own voice. */
  voice: string;
  /** Empty: the server's sample sentence. */
  text?: string;
}

interface Preview extends Speaker {
  key: string;
  messageKey?: string;
  watching?: Subscription;
  /** Answers the click: true once the voice was there, false when stopped. */
  settle(result: StoreResult<boolean>): void;
}

interface PreviewResult {
  kind?: string;
  error?: string | null;
  outcome?: { audio_id?: unknown } | null;
}

const PLAY_FAILED = 'The browser could not play this audio.';

export const useSoundStore = defineStore('sound', () => {
  const settings = useSettingsStore();

  // One element for the whole window: once a click let it play, it may go on.
  let audio: HTMLAudioElement | null = null;
  let speaker: Speaker | null = null;
  let sounding = false;

  function element(): HTMLAudioElement {
    if (audio) return audio;
    audio = new Audio();
    audio.addEventListener('ended', () => {
      if (!sounding) return;
      sounding = false;
      speaker?.ended();
    });
    audio.addEventListener('error', () => {
      if (sounding) speaker?.fail(PLAY_FAILED);
    });
    return audio;
  }

  /** Become the speaker, before there is anything to play. */
  function claim(next: Speaker): void {
    if (speaker !== next) speaker?.stop();
    speaker = next;
  }

  function release(run: Speaker): void {
    if (speaker !== run) return;
    speaker = null;
    if (sounding) audio?.pause();
    sounding = false;
  }

  function play(run: Speaker, url: string): void {
    if (speaker !== run) return;
    sounding = true;
    element().src = url;
    resume();
  }

  /** Play, or go on after the browser blocked it; then call it from a click. */
  function resume(): void {
    const run = speaker;
    if (!run || !sounding) return;
    element()
      .play()
      .then(
        () => {
          if (speaker === run) run.show('playing');
        },
        (err: unknown) => {
          // Stopping or changing the source aborts the pending play.
          if (speaker !== run || !sounding) return;
          const name = (err as { name?: string } | null)?.name;
          if (name === 'NotAllowedError') run.show('blocked');
          else if (name !== 'AbortError') run.fail(PLAY_FAILED);
        },
      );
  }

  // --- Voice previews ---------------------------------------------------------

  /** The preview being made or heard; `key` as in `previewKey`. */
  const previewing = shallowRef<{ key: string; status: SoundStatus } | null>(null);
  let preview: Preview | null = null;
  // Every preview is a paid call and the server soon forgets it: keep the sound.
  const heard = shallowReactive(new Map<string, string>());

  /** Names one sound. A saved change of the connection makes it another. */
  function previewKey({ connectionId, voice, text }: VoicePreview): string {
    const revision = settings.connectionById(connectionId)?.revision ?? 0;
    return JSON.stringify([connectionId, revision, voice.trim(), text?.trim() ?? '']);
  }

  function hasHeard(request: VoicePreview): boolean {
    return heard.has(previewKey(request));
  }

  function endPreview(run: Preview, result: StoreResult<boolean>): void {
    run.watching?.unsubscribe();
    if (preview === run) {
      preview = null;
      previewing.value = null;
    }
    release(run);
    run.settle(result);
  }

  function cancelPreview(run: Preview): void {
    // Best effort, and a no-op once the voice was made.
    if (run.messageKey) void sync.stopSpeaking(null, run.messageKey).catch(() => undefined);
  }

  async function loadPreview(run: Preview, id: string): Promise<void> {
    try {
      const url = URL.createObjectURL(await sync.previewSound(id));
      const previous = heard.get(run.key);
      if (previous) URL.revokeObjectURL(previous);
      heard.set(run.key, url);
      play(run, url);
    } catch (err) {
      if (preview === run) run.fail(toUiError(err).message);
    }
  }

  function followPreview(run: Preview, { row }: ActionProgress): void {
    if (preview !== run) return;
    if (row?.state === 'failed') {
      run.fail(toUiError(row.error).message);
      // Left in the queue it would hold up the next one.
      if (row.seq !== undefined) void sync.discardFailed(row.seq);
      return;
    }
    if (row && row.state !== 'done') return;
    run.watching?.unsubscribe();
    const result = row?.result as PreviewResult | null | undefined;
    const id = result?.outcome?.audio_id;
    if (result?.kind === 'done' && typeof id === 'string') void loadPreview(run, id);
    else if (result?.kind === 'error') run.fail(result.error || 'The voice service gave no sound.');
    else endPreview(run, { ok: true, value: false });
  }

  /**
   * Let a speech connection say a short text. What was heard before plays again
   * for free unless `fresh` asks for a new call. Settles once it sounds: false
   * when it was stopped before that.
   */
  function previewVoice(request: VoicePreview, options: { fresh?: boolean } = {}): Promise<StoreResult<boolean>> {
    return new Promise((settle) => {
      const run: Preview = {
        key: previewKey(request),
        settle,
        show: (status) => {
          previewing.value = { key: run.key, status };
          if (status !== 'loading') settle({ ok: true, value: true });
        },
        ended: () => endPreview(run, { ok: true, value: true }),
        fail: (message) => endPreview(run, { ok: false, error: { message, code: 'speech_preview' } }),
        stop: () => {
          endPreview(run, { ok: true, value: false });
          cancelPreview(run);
        },
      };
      claim(run);
      preview = run;
      run.show('loading');
      const known = options.fresh ? undefined : heard.get(run.key);
      if (known) play(run, known);
      else submitPreview(run, request);
    });
  }

  function submitPreview(run: Preview, { connectionId, voice, text }: VoicePreview): void {
    sync
      .previewVoice({
        connection_id: connectionId,
        ...(voice.trim() ? { voice: voice.trim() } : {}),
        ...(text?.trim() ? { text: text.trim() } : {}),
      })
      .then(
        ({ messageKey }) => {
          run.messageKey = messageKey;
          if (preview !== run) {
            cancelPreview(run);
            return;
          }
          run.watching = sync.observeAction(messageKey).subscribe((progress) => followPreview(run, progress));
          if (preview !== run) run.watching.unsubscribe();
        },
        (err: unknown) => {
          if (preview === run) run.fail(toUiError(err).message);
        },
      );
  }

  function stopPreview(): void {
    preview?.stop();
  }

  onScopeDispose(() => {
    speaker?.stop();
    for (const url of heard.values()) URL.revokeObjectURL(url);
  });

  return { claim, release, play, resume, previewing, previewKey, hasHeard, previewVoice, stopPreview };
});
